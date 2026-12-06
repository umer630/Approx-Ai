// Suite connectors: ONE sign-in for a whole productivity suite. "Google Workspace" covers Gmail, Drive, Docs, Sheets,
// Slides, Calendar, Contacts and Tasks with one Google consent; "Microsoft 365" covers Outlook mail, OneDrive (incl.
// Excel workbooks), Calendar, People, Contacts, To Do, Planner, OneNote, Teams and SharePoint with one Microsoft
// consent. Every scope is read-only. The single-service connectors stay available for people who want narrower access.
// Tools are the same implementations as the single-service connectors, renamed <service>_<tool> so names stay unique.
import { call, enc, textOf, apiBase } from './connectorkit.js';
import { GOOGLE, MSFT, msScopes, T, S, need, words, isoOr, htmlText, idFromUrl, graph, msFile, GPROBE } from './connectors2.js';

const G = (s) => `https://www.googleapis.com/auth/${s}`;
export const SUITE_DEFS = [
  { ...GOOGLE, id: 'google-workspace', suite: true, probes: ['gmail', 'drive', 'docs', 'sheets', 'slides', 'calendar', 'people', 'tasks'].map((k) => GPROBE[k]), name: 'Google Workspace', icon: 'blocks', category: 'Google Workspace',
    description: 'Gmail, Drive, Docs, Sheets, Slides, Calendar, Contacts and Tasks — one sign-in',
    includes: ['Gmail', 'Google Drive', 'Google Docs', 'Google Sheets', 'Google Slides', 'Google Calendar', 'Google Contacts', 'Google Tasks'],
    access: ['See your email address', 'Read your email (read only — cannot send, delete or change email)', 'Read your Drive files, Docs, Sheets and Slides (read only)',
      'Read your calendars and contacts (read only)', 'Read your task lists (read only)', 'Approx cannot change, share or delete anything with this connection'],
    scopes: ['openid', 'email', G('gmail.readonly'), G('drive.readonly'), G('documents.readonly'), G('spreadsheets.readonly'), G('presentations.readonly'),
      G('calendar.readonly'), G('contacts.readonly'), G('tasks.readonly')] },
  { ...MSFT, id: 'microsoft-365-suite', suite: true, name: 'Microsoft 365', icon: 'blocks', category: 'Microsoft 365',
    description: 'Outlook, OneDrive, Excel, Calendar, Contacts, To Do, Planner, OneNote, Teams and SharePoint — one sign-in',
    includes: ['Outlook Mail', 'OneDrive', 'Word / Excel / PowerPoint files', 'Excel workbooks', 'Outlook Calendar', 'People & Contacts', 'Microsoft To Do', 'Planner', 'OneNote', 'Teams (teams and channels)', 'SharePoint'],
    access: ['See your profile and email address', 'Read your email, calendar and contacts (read only)', 'Read your OneDrive files and Excel workbooks (read only)',
      'Read your To Do lists, Planner tasks and OneNote notebooks (read only)', 'List your Teams teams and channels; read SharePoint sites you can access',
      'Work or school accounts: Planner, Teams and SharePoint; personal Microsoft accounts don’t have them', 'Approx cannot send, change or delete anything with this connection'],
    scopes: msScopes('Mail.Read', 'Files.Read', 'Calendars.Read', 'People.Read', 'Contacts.Read', 'Tasks.Read', 'Notes.Read', 'Team.ReadBasic.All', 'Channel.ReadBasic.All', 'Sites.Read.All') },
];

// ---------------------------------------------------------------- tools only the suites have
const people = (def) => apiBase(def, 'https://people.googleapis.com', 'PEOPLE');
const tasksApi = (def) => apiBase(def, 'https://tasks.googleapis.com', 'TASKS');
const person = (p) => ({ name: p.names?.[0]?.displayName || null, emails: (p.emailAddresses || []).map((e) => e.value), phones: (p.phoneNumbers || []).map((x) => x.value), organization: p.organizations?.[0]?.name || null });
const GOOGLE_EXTRA = {
  contacts: [
    T('search', 'Find people in your Google Contacts by name, email or phone. Argument: query.', { query: S }, ['query'], async (def, tok, a) =>
      ((await call(def, tok, `${people(def)}/v1/people:searchContacts?pageSize=15&readMask=names,emailAddresses,phoneNumbers,organizations&query=${enc(words(a.query, 100))}`)).results || []).map((r) => person(r.person || {}))),
    T('list', 'Your Google Contacts (up to 100), sorted by last name.', {}, [], async (def, tok) =>
      ((await call(def, tok, `${people(def)}/v1/people/me/connections?pageSize=100&sortOrder=LAST_NAME_ASCENDING&personFields=names,emailAddresses,phoneNumbers,organizations`)).connections || []).map(person)),
  ],
  tasks: [
    T('lists', 'Your Google Tasks lists.', {}, [], async (def, tok) =>
      ((await call(def, tok, `${tasksApi(def)}/tasks/v1/users/@me/lists?maxResults=100`)).items || []).map((l) => ({ id: l.id, title: l.title, updated: l.updated }))),
    T('list_tasks', 'Open tasks in a Google Tasks list. Arguments: list_id (from tasks_lists; default: your first list), include_completed (true/false).', { list_id: S, include_completed: { type: 'boolean' } }, [], async (def, tok, a) => {
      const id = a.list_id ? need(a.list_id, 'list id', /^[\w-]{1,200}$/) : ((await call(def, tok, `${tasksApi(def)}/tasks/v1/users/@me/lists?maxResults=1`)).items || [])[0]?.id;
      if (!id) return [];
      return ((await call(def, tok, `${tasksApi(def)}/tasks/v1/lists/${enc(id)}/tasks?maxResults=100&showCompleted=${a.include_completed ? 'true' : 'false'}&showHidden=${a.include_completed ? 'true' : 'false'}`)).items || [])
        .map((t) => ({ title: t.title, notes: textOf(t.notes || '', 500) || null, due: t.due || null, status: t.status, completed: t.completed || null }));
    }),
  ],
};

const itemId = (v) => need(v, 'item id', /^[\w!.-]{1,200}$/);
const MS_EXTRA = {
  contacts: [
    T('search', 'Find people in your Outlook contacts by name or email. Argument: query.', { query: S }, ['query'], async (def, tok, a) => {
      const q = words(a.query, 80).replace(/'/g, "''");
      const j = await call(def, tok, `${graph(def)}/me/contacts?$top=15&$select=displayName,emailAddresses,mobilePhone,businessPhones,companyName,jobTitle&$filter=${enc(`startswith(displayName,'${q}') or startswith(givenName,'${q}') or startswith(surname,'${q}')`)}`);
      return (j.value || []).map((c) => ({ name: c.displayName, emails: (c.emailAddresses || []).map((e) => e.address), phones: [c.mobilePhone, ...(c.businessPhones || [])].filter(Boolean), company: c.companyName, title: c.jobTitle }));
    }),
  ],
  todo: [
    T('lists', 'Your Microsoft To Do lists.', {}, [], async (def, tok) =>
      ((await call(def, tok, `${graph(def)}/me/todo/lists?$top=50`)).value || []).map((l) => ({ id: l.id, name: l.displayName, default: l.wellknownListName === 'defaultList' }))),
    T('tasks', 'Open tasks in a To Do list. Argument: list_id (from todo_lists; default: your Tasks list).', { list_id: S }, [], async (def, tok, a) => {
      let id = a.list_id ? need(a.list_id, 'list id', /^[\w=+/-]{5,400}$/) : null;
      if (!id) { const ls = (await call(def, tok, `${graph(def)}/me/todo/lists?$top=50`)).value || []; id = (ls.find((l) => l.wellknownListName === 'defaultList') || ls[0])?.id; }
      if (!id) return [];
      return ((await call(def, tok, `${graph(def)}/me/todo/lists/${enc(id)}/tasks?$top=50&$filter=${enc("status ne 'completed'")}`)).value || [])
        .map((t) => ({ title: t.title, due: t.dueDateTime?.dateTime || null, importance: t.importance, status: t.status, notes: textOf(t.body?.content || '', 400) || null }));
    }),
  ],
  planner: [
    T('my_tasks', 'Planner tasks assigned to you (work or school accounts).', {}, [], async (def, tok) =>
      ((await call(def, tok, `${graph(def)}/me/planner/tasks?$top=50`)).value || [])
        .map((t) => ({ id: t.id, title: t.title, plan_id: t.planId, due: t.dueDateTime || null, percent_complete: t.percentComplete, priority: t.priority }))),
  ],
  onenote: [
    T('recent_pages', 'Your most recently changed OneNote pages.', {}, [], async (def, tok) =>
      ((await call(def, tok, `${graph(def)}/me/onenote/pages?$top=20&$orderby=lastModifiedDateTime desc&$select=id,title,lastModifiedDateTime,links&$expand=parentSection($select=displayName)`)).value || [])
        .map((p) => ({ id: p.id, title: p.title, section: p.parentSection?.displayName, modified: p.lastModifiedDateTime, link: p.links?.oneNoteWebUrl?.href }))),
    T('read_page', 'Read the text of a OneNote page. Argument: page_id (from onenote_recent_pages).', { page_id: S }, ['page_id'], async (def, tok, a) =>
      ({ text: htmlText(await call(def, tok, `${graph(def)}/me/onenote/pages/${enc(need(a.page_id, 'page id', /^[\w!.-]{5,300}$/))}/content`, { raw: true }), 20_000) })),
  ],
  excel: [
    T('list_worksheets', 'The worksheets of an Excel workbook in OneDrive. Argument: item_id (from onedrive_search_files).', { item_id: S }, ['item_id'], async (def, tok, a) =>
      ((await call(def, tok, `${graph(def)}/me/drive/items/${enc(itemId(a.item_id))}/workbook/worksheets`)).value || []).map((w) => ({ name: w.name, position: w.position, visible: w.visibility === 'Visible' }))),
    T('read_range', 'Read cell values from an Excel workbook in OneDrive. Arguments: item_id, worksheet (name), range like "A1:F50" (default: the used range, first 200 rows).', { item_id: S, worksheet: S, range: S }, ['item_id', 'worksheet'], async (def, tok, a) => {
      const ws = enc(words(a.worksheet, 31).replace(/'/g, "''"));
      const range = a.range ? need(a.range, 'cell range', /^\$?[A-Z]{1,3}\$?\d{1,7}(:\$?[A-Z]{1,3}\$?\d{1,7})?$/i) : null;
      const r = await call(def, tok, `${graph(def)}/me/drive/items/${enc(itemId(a.item_id))}/workbook/worksheets('${ws}')/${range ? `range(address='${enc(range)}')` : 'usedRange(valuesOnly=true)'}?$select=address,values`);
      const rows = (r.values || []).slice(0, 200);
      return { address: r.address, rows, truncated: (r.values || []).length > rows.length };
    }),
  ],
};

/** Suite tools = the single-service tools (renamed <service>_<tool>) + the suite-only tools above. */
export function suiteTools(BUILTIN) {
  const take = (key, prefix, label, skip = []) => (BUILTIN[key] || []).filter((t) => !skip.includes(t.name))
    .map((t) => ({ ...t, name: `${prefix}_${t.name}`, description: `${label}: ${t.description}` }));
  const extra = (group, prefix, label) => group.map((t) => ({ ...t, name: `${prefix}_${t.name}`, description: `${label}: ${t.description}` }));
  return {
    'google-workspace': [
      ...take('gmail', 'gmail', 'Gmail'), ...take('google-drive', 'drive', 'Google Drive'), ...take('google-docs', 'docs', 'Google Docs'),
      ...take('google-sheets', 'sheets', 'Google Sheets'), ...take('google-slides', 'slides', 'Google Slides'), ...take('google-calendar', 'calendar', 'Google Calendar'),
      ...extra(GOOGLE_EXTRA.contacts, 'contacts', 'Google Contacts'), ...extra(GOOGLE_EXTRA.tasks, 'tasks', 'Google Tasks'),
    ],
    'microsoft-365-suite': [
      ...take('outlook', 'outlook', 'Outlook'), ...take('onedrive', 'onedrive', 'OneDrive'), ...extra(MS_EXTRA.excel, 'excel', 'Excel'),
      ...take('microsoft-365', 'calendar', 'Outlook Calendar', ['find_people']),
      ...(BUILTIN['microsoft-365'] || []).filter((t) => t.name === 'find_people').map((t) => ({ ...t, name: 'people_find', description: `People: ${t.description}` })), ...extra(MS_EXTRA.contacts, 'contacts', 'Outlook contacts'),
      ...extra(MS_EXTRA.todo, 'todo', 'Microsoft To Do'), ...extra(MS_EXTRA.planner, 'planner', 'Planner'), ...extra(MS_EXTRA.onenote, 'onenote', 'OneNote'),
      // Channel messages need ChannelMessage.Read.All (admin consent), which the suite deliberately doesn't request.
      ...take('teams', 'teams', 'Microsoft Teams', ['read_channel']), ...take('sharepoint', 'sharepoint', 'SharePoint'),
    ],
  };
}
// Unused-import guard for linters: idFromUrl/isoOr/msFile are re-exported helpers other suites may need.
void idFromUrl; void isoOr; void msFile;
