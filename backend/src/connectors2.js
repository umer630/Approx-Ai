// Connectors Universe: the additional services beyond the original Google / GitHub / Slack set. Each entry is a real
// integration: provider OAuth (or a provider-issued token for services without OAuth), a "prove it works" call that
// runs before anything is shown as Connected, and read tools; tools that change something are write: true (Needs
// approval by default, never run when Blocked). Nothing here stores or returns a token: connectors.js seals them.
import { HttpError } from './http.js';
import { call, gql, cred, enc, textOf, apiBase } from './connectorkit.js';

const GW = 'Google Workspace'; const MS = 'Microsoft 365'; const COMM = 'Communication'; const DEV = 'Development';
const PM = 'Productivity'; const DESIGN = 'Design & Content'; const CRM = 'CRM & Business'; const FILES = 'Storage & Files';

const env = process.env;
const GOOGLE = { env: 'GOOGLE_OAUTH', authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', pkce: true,
  revoke: 'https://oauth2.googleapis.com/revoke', extra: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false' },
  test: { url: 'https://openidconnect.googleapis.com/v1/userinfo', label: (j) => j.email } };
const MS_TENANT = (env.MICROSOFT_OAUTH_TENANT || 'common').trim();
const MSFT = { env: 'MICROSOFT_OAUTH', authorize: `https://login.microsoftonline.com/${MS_TENANT}/oauth2/v2.0/authorize`, token: `https://login.microsoftonline.com/${MS_TENANT}/oauth2/v2.0/token`, pkce: true,
  extra: { prompt: 'select_account' }, test: { url: 'https://graph.microsoft.com/v1.0/me', label: (j) => j.mail || j.userPrincipalName } };
const msScopes = (...s) => ['openid', 'email', 'offline_access', 'User.Read', ...s];
const GITLAB = (env.GITLAB_OAUTH_BASE_URL || 'https://gitlab.com').replace(/\/$/, '');
const SF_LOGIN = (env.SALESFORCE_OAUTH_LOGIN_URL || 'https://login.salesforce.com').replace(/\/$/, '');

// Google API checks (see connectorkit.probeApis): which Cloud APIs each Google connector needs switched on.
const gb = (def, dflt, name) => apiBase(def, dflt, name);
export const GPROBE = {
  drive: { api: 'Google Drive API', url: (d) => `${gb(d, 'https://www.googleapis.com')}/drive/v3/about?fields=user` },
  gmail: { api: 'Gmail API', url: (d) => `${gb(d, 'https://gmail.googleapis.com')}/gmail/v1/users/me/profile` },
  calendar: { api: 'Google Calendar API', url: (d) => `${gb(d, 'https://www.googleapis.com')}/calendar/v3/users/me/calendarList?maxResults=1` },
  docs: { api: 'Google Docs API', url: (d) => `${gb(d, 'https://docs.googleapis.com', 'DOCS')}/v1/documents/approx-api-check` },
  sheets: { api: 'Google Sheets API', url: (d) => `${gb(d, 'https://sheets.googleapis.com', 'SHEETS')}/v4/spreadsheets/approx-api-check` },
  slides: { api: 'Google Slides API', url: (d) => `${gb(d, 'https://slides.googleapis.com', 'SLIDES')}/v1/presentations/approx-api-check` },
  meet: { api: 'Google Meet REST API', url: () => `${(env.MEET_API_URL || 'https://meet.googleapis.com/v2').replace(/\/$/, '')}/conferenceRecords?pageSize=1` },
  people: { api: 'People API', url: (d) => `${gb(d, 'https://people.googleapis.com', 'PEOPLE')}/v1/people/me/connections?pageSize=1&personFields=names` },
  tasks: { api: 'Google Tasks API', url: (d) => `${gb(d, 'https://tasks.googleapis.com', 'TASKS')}/tasks/v1/users/@me/lists?maxResults=1` },
};

// ---------------------------------------------------------------- small helpers for tool arguments
const need = (v, name, re = /^[\w.:@~+=-]{1,200}$/) => { const s = String(v ?? '').trim(); if (!re.test(s)) throw new HttpError(400, 'bad_argument', `Give a valid ${name}.`); return s; };
const idFromUrl = (v, name, re) => { const s = String(v ?? '').trim(); const m = re.exec(s); return need(m ? m[1] : s, name, /^[\w-]{5,200}$/); };
const words = (v, max = 200) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);
const T = (name, description, props, required, run, write = false) =>
  ({ name, description, write, input_schema: { type: 'object', properties: props, ...(required.length ? { required } : {}) }, run });
const S = { type: 'string' };
const isoOr = (v, days = 0) => { const d = v ? new Date(v) : new Date(Date.now() + days * 86_400_000); return Number.isNaN(d.getTime()) ? new Date(Date.now() + days * 86_400_000).toISOString() : d.toISOString(); };
const htmlText = (s, max = 4000) => textOf(String(s || '').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim(), max);
const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|xml|html?|ya?ml|log|ini|toml|js|ts|py|java|c|cpp|cs|go|rb|php|sql|sh)$/i;
/** Atlassian Document Format → plain text. */
const adfText = (n) => (!n ? '' : n.type === 'text' ? n.text || '' : (n.content || []).map(adfText).join(n.type === 'paragraph' || n.type === 'heading' ? '' : '\n') + (['paragraph', 'heading', 'listItem'].includes(n.type) ? '\n' : ''));
/** Notion rich text → plain text. */
const rt = (a) => (a || []).map((x) => x.plain_text || '').join('');

// ---------------------------------------------------------------- the registry
export const CONNECTORS2 = [
  // ---- Google Workspace (same Google OAuth client as Drive / Gmail / Calendar / Meet) ----
  { ...GOOGLE, id: 'google-docs', probes: [GPROBE.docs], name: 'Google Docs', description: 'Read the text of your Google Docs', icon: 'file', category: GW,
    access: ['See your email address', 'Read your Google Docs documents (read only)', 'Cannot edit, share or delete documents'],
    scopes: ['openid', 'email', 'https://www.googleapis.com/auth/documents.readonly'] },
  { ...GOOGLE, id: 'google-sheets', probes: [GPROBE.sheets], name: 'Google Sheets', description: 'Read tabs and cell ranges of your spreadsheets', icon: 'chart', category: GW,
    access: ['See your email address', 'Read your Google Sheets spreadsheets (read only)', 'Cannot edit, share or delete spreadsheets'],
    scopes: ['openid', 'email', 'https://www.googleapis.com/auth/spreadsheets.readonly'] },
  { ...GOOGLE, id: 'google-slides', probes: [GPROBE.slides], name: 'Google Slides', description: 'Read the text of your presentations', icon: 'layers', category: GW,
    access: ['See your email address', 'Read your Google Slides presentations (read only)', 'Cannot edit, share or delete presentations'],
    scopes: ['openid', 'email', 'https://www.googleapis.com/auth/presentations.readonly'] },

  // ---- Microsoft 365 (one Microsoft Entra app registration for all five) ----
  { ...MSFT, id: 'outlook', name: 'Outlook Mail', description: 'Search and read your Outlook email', icon: 'mail', category: MS,
    access: ['See your profile and email address', 'Read your email (read only)', 'Cannot send, delete or move email'], scopes: msScopes('Mail.Read') },
  { ...MSFT, id: 'onedrive', name: 'OneDrive', description: 'Search and read your OneDrive files', icon: 'folder', category: MS,
    access: ['See your profile and email address', 'Read your OneDrive files (read only)', 'Cannot upload, change or delete files'], scopes: msScopes('Files.Read') },
  { ...MSFT, id: 'teams', name: 'Microsoft Teams', description: 'Your teams, channels and channel messages', icon: 'people', category: MS,
    access: ['See your profile and email address', 'List the teams you belong to and their channels', 'Read channel messages (your organization’s admin must approve this permission once)', 'Cannot post messages'],
    scopes: msScopes('Team.ReadBasic.All', 'Channel.ReadBasic.All', 'ChannelMessage.Read.All') },
  { ...MSFT, id: 'sharepoint', name: 'SharePoint', description: 'Find sites and read their document libraries', icon: 'blocks', category: MS,
    access: ['See your profile and email address', 'Read SharePoint sites and files you can access (read only; your admin may need to approve)', 'Cannot change sites or files'],
    scopes: msScopes('Sites.Read.All') },
  { ...MSFT, id: 'microsoft-365', name: 'Microsoft 365 Calendar & People', description: 'Your Outlook calendar and the people you work with', icon: 'calendar', category: MS,
    access: ['See your profile and email address', 'Read your calendar (read only)', 'Find people you work with', 'Cannot create or change events'],
    scopes: msScopes('Calendars.Read', 'People.Read') },

  // ---- Communication ----
  { id: 'discord', name: 'Discord', description: 'Your Discord profile and servers', icon: 'chat', category: COMM, env: 'DISCORD_OAUTH',
    access: ['See your username and avatar', 'List the servers you are in', 'Cannot read or send messages (Discord only allows that for bots)'],
    authorize: 'https://discord.com/oauth2/authorize', token: 'https://discord.com/api/oauth2/token', pkce: false, scopes: ['identify', 'guilds'],
    test: { url: 'https://discord.com/api/v10/users/@me', label: (j) => j.global_name || j.username } },
  { id: 'zoom', name: 'Zoom', description: 'Your upcoming meetings and cloud recordings', icon: 'meet', category: COMM, env: 'ZOOM_OAUTH',
    access: ['See your Zoom profile', 'List your meetings and their details', 'List your cloud recordings', 'Cannot create, change or join meetings'],
    authorize: 'https://zoom.us/oauth/authorize', token: 'https://zoom.us/oauth/token', tokenAuth: 'basic', pkce: true, scopes: [],
    test: { url: 'https://api.zoom.us/v2/users/me', label: (j) => j.email } },
  { id: 'telegram', name: 'Telegram Bot', description: 'Messages your Telegram bot receives, and replies with approval', icon: 'chat', category: COMM, env: 'TELEGRAM_TOKEN', mode: 'token',
    access: ['Read the messages people send to your bot', 'Send a message as your bot (asks you first by default)', 'Uses a bot token from @BotFather; never your personal account'],
    fields: [{ name: 'token', label: 'Bot token (from @BotFather)', secret: true, pattern: '^\\d{5,15}:[A-Za-z0-9_-]{30,60}$' }], scopes: [],
    test: { build: (c) => ({ url: `${(env.TELEGRAM_TOKEN_API_URL || 'https://api.telegram.org').replace(/\/$/, '')}/bot${c.token}/getMe` }), label: (j) => (j.result?.username ? `@${j.result.username}` : null) } },

  // ---- Development ----
  { id: 'gitlab', name: 'GitLab', description: 'Projects, issues, merge requests and files', icon: 'code', category: DEV, env: 'GITLAB_OAUTH',
    access: ['See your profile', 'Read your projects, issues, merge requests and repository files (read only)', 'Cannot push, merge or change anything'],
    authorize: `${GITLAB}/oauth/authorize`, token: `${GITLAB}/oauth/token`, pkce: true, scopes: ['read_user', 'read_api'],
    test: { url: `${GITLAB}/api/v4/user`, label: (j) => j.username } },
  { id: 'bitbucket', name: 'Bitbucket', description: 'Repositories, pull requests and files', icon: 'code', category: DEV, env: 'BITBUCKET_OAUTH',
    access: ['See your account', 'Read your repositories and pull requests (read only; the permissions are chosen on the OAuth consumer)', 'Cannot push or merge'],
    authorize: 'https://bitbucket.org/site/oauth2/authorize', token: 'https://bitbucket.org/site/oauth2/access_token', tokenAuth: 'basic', pkce: false, scopes: [],
    test: { url: 'https://api.bitbucket.org/2.0/user', label: (j) => j.username || j.display_name } },
  { id: 'jira', name: 'Jira', description: 'Search and read issues; comment with approval', icon: 'kanban', category: DEV, env: 'ATLASSIAN_OAUTH',
    access: ['See your Atlassian account and sites', 'Search and read Jira projects and issues', 'Add a comment to an issue (asks you first by default)', 'Cannot delete or transition issues'],
    authorize: 'https://auth.atlassian.com/authorize', token: 'https://auth.atlassian.com/oauth/token', tokenFormat: 'json', pkce: false,
    extra: { audience: 'api.atlassian.com', prompt: 'consent' }, scopes: ['read:jira-work', 'read:jira-user', 'write:jira-work', 'offline_access'],
    test: { url: 'https://api.atlassian.com/oauth/token/accessible-resources', label: (j) => (Array.isArray(j) && j[0] ? j[0].name : null) } },
  { id: 'linear', name: 'Linear', description: 'Your issues and teams; create issues with approval', icon: 'kanban', category: DEV, env: 'LINEAR_OAUTH',
    access: ['See your Linear profile', 'Read issues and teams', 'Create an issue (asks you first by default)', 'Cannot delete issues'],
    authorize: 'https://linear.app/oauth/authorize', token: 'https://api.linear.app/oauth/token', pkce: true, scopes: ['read', 'issues:create'], scopeSep: ',',
    test: { url: 'https://api.linear.app/graphql', method: 'POST', body: { query: '{ viewer { name email } }' }, label: (j) => j.data?.viewer?.email } },

  // ---- Productivity & project management ----
  { id: 'notion', name: 'Notion', description: 'Search and read pages; append notes with approval', icon: 'file', category: PM, env: 'NOTION_OAUTH',
    access: ['Only the pages and databases you choose on Notion’s consent screen', 'Search and read those pages', 'Append text to a page (asks you first by default)'],
    authorize: 'https://api.notion.com/v1/oauth/authorize', token: 'https://api.notion.com/v1/oauth/token', tokenAuth: 'basic', tokenFormat: 'json', pkce: false,
    extra: { owner: 'user' }, scopes: [], apiHeaders: { 'notion-version': '2022-06-28' },
    test: { url: 'https://api.notion.com/v1/users/me', label: (j) => j.bot?.workspace_name || j.name } },
  { id: 'trello', name: 'Trello', description: 'Boards and cards; add cards with approval', icon: 'kanban', category: PM, env: 'TRELLO_TOKEN', mode: 'token',
    access: ['Read your boards, lists and cards', 'Add a card (asks you first by default)', 'Uses your Trello API key and a token you generate for it'],
    fields: [{ name: 'key', label: 'API key', secret: false, pattern: '^[a-f0-9]{32}$' }, { name: 'token', label: 'Token', secret: true, pattern: '^[A-Za-z0-9]{40,100}$' }], scopes: [],
    authHeaders: (tok) => { const c = cred(tok); return { authorization: `OAuth oauth_consumer_key="${c.key}", oauth_token="${c.token}"` }; },
    test: { url: 'https://api.trello.com/1/members/me?fields=username,fullName', label: (j) => j.username } },
  { id: 'asana', name: 'Asana', description: 'Your tasks and projects', icon: 'kanban', category: PM, env: 'ASANA_OAUTH',
    access: ['See your Asana profile and workspaces', 'Read your tasks and projects (read only)', 'Cannot create or change tasks'],
    authorize: 'https://app.asana.com/-/oauth_authorize', token: 'https://app.asana.com/-/oauth_token', pkce: true,
    scopes: ['users:read', 'workspaces:read', 'projects:read', 'tasks:read'],
    test: { url: 'https://app.asana.com/api/1.0/users/me', label: (j) => j.data?.email } },
  { id: 'monday', name: 'monday.com', description: 'Your boards and their items', icon: 'kanban', category: PM, env: 'MONDAY_OAUTH',
    access: ['See your monday.com profile', 'Read your boards and items (read only)', 'Cannot change boards or items'],
    authorize: 'https://auth.monday.com/oauth2/authorize', token: 'https://auth.monday.com/oauth2/token', pkce: false, scopes: ['me:read', 'boards:read'],
    authScheme: '', apiHeaders: { 'api-version': '2024-10' },
    test: { url: 'https://api.monday.com/v2', method: 'POST', body: { query: '{ me { name email } }' }, label: (j) => j.data?.me?.email } },
  { id: 'clickup', name: 'ClickUp', description: 'Workspaces, lists and your tasks', icon: 'kanban', category: PM, env: 'CLICKUP_OAUTH',
    access: ['See your ClickUp profile', 'Read the workspaces you authorize, their spaces, lists and tasks (read only)', 'Cannot create or change tasks'],
    authorize: 'https://app.clickup.com/api', token: 'https://api.clickup.com/api/v2/oauth/token', tokenFormat: 'json', pkce: false, scopes: [], authScheme: '',
    test: { url: 'https://api.clickup.com/api/v2/user', label: (j) => j.user?.email } },
  { id: 'airtable', name: 'Airtable', description: 'Bases, tables and records', icon: 'data', category: PM, env: 'AIRTABLE_OAUTH',
    access: ['See your email address', 'Read the bases you choose on Airtable’s consent screen: tables and records (read only)', 'Cannot change records'],
    authorize: 'https://airtable.com/oauth2/v1/authorize', token: 'https://airtable.com/oauth2/v1/token', tokenAuth: 'basic', pkce: true,
    scopes: ['data.records:read', 'schema.bases:read', 'user.email:read'],
    test: { url: 'https://api.airtable.com/v0/meta/whoami', label: (j) => j.email || j.id } },

  // ---- Design & content ----
  { id: 'figma', name: 'Figma', description: 'Read design files and comments', icon: 'image', category: DESIGN, env: 'FIGMA_OAUTH',
    access: ['See your Figma profile', 'Read the structure of design files you can open', 'Read file comments', 'Cannot edit files'],
    authorize: 'https://www.figma.com/oauth', token: 'https://api.figma.com/v1/oauth/token', tokenAuth: 'basic', pkce: true,
    scopes: ['current_user:read', 'file_content:read', 'file_comments:read'],
    test: { url: 'https://api.figma.com/v1/me', label: (j) => j.email || j.handle } },
  { id: 'canva', name: 'Canva', description: 'Find your Canva designs', icon: 'image', category: DESIGN, env: 'CANVA_OAUTH',
    access: ['See your Canva profile name', 'List and search your designs (titles and links only)', 'Cannot edit or export designs'],
    authorize: 'https://www.canva.com/api/oauth/authorize', token: 'https://api.canva.com/rest/v1/oauth/token', tokenAuth: 'basic', pkce: true,
    scopes: ['profile:read', 'design:meta:read'],
    test: { url: 'https://api.canva.com/rest/v1/users/me/profile', label: (j) => j.profile?.display_name } },
  { id: 'wordpress', name: 'WordPress.com', description: 'Your sites and posts; create drafts with approval', icon: 'file', category: DESIGN, env: 'WORDPRESS_OAUTH',
    access: ['See your WordPress.com profile and sites (including Jetpack-connected sites)', 'Read posts', 'Create a draft post (asks you first by default; never publishes)'],
    authorize: 'https://public-api.wordpress.com/oauth2/authorize', token: 'https://public-api.wordpress.com/oauth2/token', pkce: false, scopes: ['global'],
    test: { url: 'https://public-api.wordpress.com/rest/v1.1/me', label: (j) => j.username } },

  // ---- CRM & business ----
  { id: 'hubspot', name: 'HubSpot', description: 'Search contacts and companies; list deals', icon: 'people', category: CRM, env: 'HUBSPOT_OAUTH',
    access: ['Read contacts, companies and deals in your HubSpot account (read only)', 'Cannot change CRM records'],
    authorize: 'https://app.hubspot.com/oauth/authorize', token: 'https://api.hubapi.com/oauth/v1/token', pkce: false,
    scopes: ['oauth', 'crm.objects.contacts.read', 'crm.objects.companies.read', 'crm.objects.deals.read'],
    test: { url: 'https://api.hubapi.com/account-info/v3/details', label: (j) => (j.portalId ? `HubSpot ${j.portalId}` : null) } },
  { id: 'salesforce', name: 'Salesforce', description: 'Search records and run read-only SOQL queries', icon: 'people', category: CRM, env: 'SALESFORCE_OAUTH',
    access: ['See your Salesforce identity', 'Search and read records you can see (read only: only SELECT queries run)', 'Cannot create, change or delete records'],
    authorize: `${SF_LOGIN}/services/oauth2/authorize`, token: `${SF_LOGIN}/services/oauth2/token`, pkce: true, defaultTtl: 3600,
    scopes: ['api', 'refresh_token', 'openid', 'email', 'profile'],
    test: { url: `${SF_LOGIN}/services/oauth2/userinfo`, label: (j) => j.email || j.preferred_username } },
  { id: 'pipedrive', name: 'Pipedrive', description: 'Search deals and people', icon: 'people', category: CRM, env: 'PIPEDRIVE_OAUTH',
    access: ['See your Pipedrive user', 'Read deals and people (read only; the permissions are chosen on the Pipedrive app)', 'Cannot change records'],
    authorize: 'https://oauth.pipedrive.com/oauth/authorize', token: 'https://oauth.pipedrive.com/oauth/token', tokenAuth: 'basic', pkce: false, scopes: [],
    test: { url: 'https://api.pipedrive.com/v1/users/me', label: (j) => j.data?.email } },
  { id: 'shopify', name: 'Shopify', description: 'Store details, recent orders and products', icon: 'chart', category: CRM, env: 'SHOPIFY_TOKEN', mode: 'token',
    access: ['Read your store details, orders and products (read only; the access is chosen on your custom app)', 'Uses an Admin API access token from a custom app in your store'],
    fields: [{ name: 'shop', label: 'Store domain (your-store.myshopify.com)', secret: false, pattern: '^[a-z0-9][a-z0-9-]{0,60}\\.myshopify\\.com$' },
      { name: 'token', label: 'Admin API access token', secret: true, pattern: '^shpat_[A-Za-z0-9]{20,80}$' }], scopes: [],
    authHeaders: (tok) => ({ 'x-shopify-access-token': cred(tok).token }),
    test: { build: (c) => ({ url: `${shopBase(c)}/shop.json`, headers: { 'x-shopify-access-token': c.token } }), label: (j) => j.shop?.name } },

  // ---- Storage & files ----
  { id: 'dropbox', name: 'Dropbox', description: 'Search, browse and read your Dropbox files', icon: 'folder', category: FILES, env: 'DROPBOX_OAUTH',
    access: ['See your Dropbox account', 'Search and read your files (read only)', 'Cannot upload, change or delete files'],
    authorize: 'https://www.dropbox.com/oauth2/authorize', token: 'https://api.dropboxapi.com/oauth2/token', pkce: true,
    extra: { token_access_type: 'offline' }, scopes: ['account_info.read', 'files.metadata.read', 'files.content.read'],
    revoke: 'https://api.dropboxapi.com/2/auth/token/revoke', revokeMode: 'bearer',
    test: { url: 'https://api.dropboxapi.com/2/users/get_current_account', method: 'POST', body: 'null', label: (j) => j.email } },
  { id: 'box', name: 'Box', description: 'Search, browse and read your Box files', icon: 'folder', category: FILES, env: 'BOX_OAUTH',
    access: ['See your Box account', 'Search and read your files (read only; the permissions are chosen on the Box app)', 'Cannot upload, change or delete files'],
    authorize: 'https://account.box.com/api/oauth2/authorize', token: 'https://api.box.com/oauth2/token', pkce: false, scopes: [],
    test: { url: 'https://api.box.com/2.0/users/me', label: (j) => j.login } },
];
function shopBase(c) {
  const shop = need(c.shop, 'store domain', /^[a-z0-9][a-z0-9-]{0,60}\.myshopify\.com$/);
  return (env.SHOPIFY_TOKEN_API_URL || `https://${shop}/admin/api/${env.SHOPIFY_API_VERSION || '2024-10'}`).replace(/\/$/, '');
}

// ---------------------------------------------------------------- server setup (shown to administrators; names only)
const oauthSteps = (where, extra = []) => [`${where}`, 'Add the redirect URI shown here exactly.', ...extra, 'In Vercel → Project → Settings → Environment Variables, add the variables listed (Production), then redeploy.'];
export const SETUP2 = {
  MICROSOFT_OAUTH: { provider: 'Microsoft Entra', console: 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade', env: ['MICROSOFT_OAUTH_CLIENT_ID', 'MICROSOFT_OAUTH_CLIENT_SECRET', 'APPROX_CONNECTOR_KEY'],
    steps: oauthSteps('Entra admin center → App registrations → New registration (accounts in any organizational directory and personal Microsoft accounts) → platform Web.',
      ['API permissions → Microsoft Graph → Delegated: the permissions listed below. Teams channel messages and SharePoint need an admin to grant consent.', 'Certificates & secrets → New client secret.', 'Optional: MICROSOFT_OAUTH_TENANT for a single-tenant app.']) },
  DISCORD_OAUTH: { provider: 'Discord', console: 'https://discord.com/developers/applications', env: ['DISCORD_OAUTH_CLIENT_ID', 'DISCORD_OAUTH_CLIENT_SECRET', 'APPROX_CONNECTOR_KEY'],
    steps: oauthSteps('Discord Developer Portal → New Application → OAuth2.', ['Copy the Client ID and reset/copy the Client Secret.']) },
  ZOOM_OAUTH: { provider: 'Zoom', console: 'https://marketplace.zoom.us/develop/create', env: ['ZOOM_OAUTH_CLIENT_ID', 'ZOOM_OAUTH_CLIENT_SECRET', 'APPROX_CONNECTOR_KEY'],
    steps: oauthSteps('Zoom App Marketplace → Develop → Build App → General App (user-managed).', ['Scopes: user:read:user, meeting:read:list_meetings, meeting:read:meeting, cloud_recording:read:list_user_recordings.']) },
  GITLAB_OAUTH: { provider: 'GitLab', console: 'https://gitlab.com/-/user_settings/applications', env: ['GITLAB_OAUTH_CLIENT_ID', 'GITLAB_OAUTH_CLIENT_SECRET', 'APPROX_CONNECTOR_KEY'],
    steps: oauthSteps('GitLab → Preferences → Applications → Add new application (confidential).', ['Scopes: read_user, read_api.', 'Self-managed GitLab: also set GITLAB_OAUTH_BASE_URL.']) },
  BITBUCKET_OAUTH: { provider: 'Bitbucket', console: 'https://bitbucket.org/account/settings/', env: ['BITBUCKET_OAUTH_CLIENT_ID', 'BITBUCKET_OAUTH_CLIENT_SECRET', 'APPROX_CONNECTOR_KEY'],
    steps: oauthSteps('Bitbucket → Workspace settings → OAuth consumers → Add consumer (Key = client ID, Secret = client secret).', ['Permissions: Account Read, Repositories Read, Pull requests Read.']) },
  ATLASSIAN_OAUTH: { provider: 'Atlassian', console: 'https://developer.atlassian.com/console/myapps/', env: ['ATLASSIAN_OAUTH_CLIENT_ID', 'ATLASSIAN_OAUTH_CLIENT_SECRET', 'APPROX_CONNECTOR_KEY'],
    steps: oauthSteps('Atlassian Developer Console → Create → OAuth 2.0 integration → Authorization: OAuth 2.0 (3LO).', ['Permissions → Jira API: read:jira-work, read:jira-user, write:jira-work.']) },
  LINEAR_OAUTH: { provider: 'Linear', console: 'https://linear.app/settings/api/applications/new', env: ['LINEAR_OAUTH_CLIENT_ID', 'LINEAR_OAUTH_CLIENT_SECRET', 'APPROX_CONNECTOR_KEY'],
    steps: oauthSteps('Linear → Settings → API → OAuth applications → New.') },
  NOTION_OAUTH: { provider: 'Notion', console: 'https://www.notion.so/profile/integrations', env: ['NOTION_OAUTH_CLIENT_ID', 'NOTION_OAUTH_CLIENT_SECRET', 'APPROX_CONNECTOR_KEY'],
    steps: oauthSteps('Notion → Integrations → New integration → type Public.', ['Capabilities: Read content, Insert content, Read user information without email.']) },
  ASANA_OAUTH: { provider: 'Asana', console: 'https://app.asana.com/0/my-apps', env: ['ASANA_OAUTH_CLIENT_ID', 'ASANA_OAUTH_CLIENT_SECRET', 'APPROX_CONNECTOR_KEY'],
    steps: oauthSteps('Asana Developer Console → Create new app → OAuth.', ['Permission scopes: users:read, workspaces:read, projects:read, tasks:read.']) },
  MONDAY_OAUTH: { provider: 'monday.com', console: 'https://auth.monday.com/developers', env: ['MONDAY_OAUTH_CLIENT_ID', 'MONDAY_OAUTH_CLIENT_SECRET', 'APPROX_CONNECTOR_KEY'],
    steps: oauthSteps('monday.com Developer Center → Create app → OAuth & Permissions.', ['Scopes: me:read, boards:read.']) },
  CLICKUP_OAUTH: { provider: 'ClickUp', console: 'https://app.clickup.com/settings/apps', env: ['CLICKUP_OAUTH_CLIENT_ID', 'CLICKUP_OAUTH_CLIENT_SECRET', 'APPROX_CONNECTOR_KEY'],
    steps: oauthSteps('ClickUp → Settings → Apps → Create new app (redirect URL = the host of the redirect URI).') },
  AIRTABLE_OAUTH: { provider: 'Airtable', console: 'https://airtable.com/create/oauth', env: ['AIRTABLE_OAUTH_CLIENT_ID', 'AIRTABLE_OAUTH_CLIENT_SECRET', 'APPROX_CONNECTOR_KEY'],
    steps: oauthSteps('Airtable → Builder hub → OAuth integrations → Register new integration; generate a client secret.', ['Scopes: data.records:read, schema.bases:read, user.email:read.']) },
  FIGMA_OAUTH: { provider: 'Figma', console: 'https://www.figma.com/developers/apps', env: ['FIGMA_OAUTH_CLIENT_ID', 'FIGMA_OAUTH_CLIENT_SECRET', 'APPROX_CONNECTOR_KEY'],
    steps: oauthSteps('Figma → Developers → My apps → Create a new app.', ['OAuth scopes: current_user:read, file_content:read, file_comments:read.']) },
  CANVA_OAUTH: { provider: 'Canva', console: 'https://www.canva.com/developers/integrations/connect-api', env: ['CANVA_OAUTH_CLIENT_ID', 'CANVA_OAUTH_CLIENT_SECRET', 'APPROX_CONNECTOR_KEY'],
    steps: oauthSteps('Canva Developer Portal → Your integrations → Create an integration (Connect API).', ['Scopes: profile:read, design:meta:read.', 'Canva reviews public integrations before other people can use them.']) },
  WORDPRESS_OAUTH: { provider: 'WordPress.com', console: 'https://developer.wordpress.com/apps/', env: ['WORDPRESS_OAUTH_CLIENT_ID', 'WORDPRESS_OAUTH_CLIENT_SECRET', 'APPROX_CONNECTOR_KEY'],
    steps: oauthSteps('developer.wordpress.com → My Applications → Create New Application (type Web).') },
  HUBSPOT_OAUTH: { provider: 'HubSpot', console: 'https://developers.hubspot.com/', env: ['HUBSPOT_OAUTH_CLIENT_ID', 'HUBSPOT_OAUTH_CLIENT_SECRET', 'APPROX_CONNECTOR_KEY'],
    steps: oauthSteps('HubSpot developer account → Apps → Create app → Auth.', ['Scopes: oauth, crm.objects.contacts.read, crm.objects.companies.read, crm.objects.deals.read.']) },
  SALESFORCE_OAUTH: { provider: 'Salesforce', console: 'https://login.salesforce.com/lightning/setup/NavigationMenus/home', env: ['SALESFORCE_OAUTH_CLIENT_ID', 'SALESFORCE_OAUTH_CLIENT_SECRET', 'APPROX_CONNECTOR_KEY'],
    steps: oauthSteps('Salesforce Setup → App Manager → New Connected App (or External Client App) → Enable OAuth settings.', ['OAuth scopes: api, refresh_token, openid, email, profile; require PKCE.', 'Sandbox: set SALESFORCE_OAUTH_LOGIN_URL to https://test.salesforce.com.']) },
  PIPEDRIVE_OAUTH: { provider: 'Pipedrive', console: 'https://developers.pipedrive.com/', env: ['PIPEDRIVE_OAUTH_CLIENT_ID', 'PIPEDRIVE_OAUTH_CLIENT_SECRET', 'APPROX_CONNECTOR_KEY'],
    steps: oauthSteps('Pipedrive Developer Hub → Create an app (private or public) → OAuth & access scopes.', ['Scopes: Deals read only, Contacts read only, Search.']) },
  DROPBOX_OAUTH: { provider: 'Dropbox', console: 'https://www.dropbox.com/developers/apps', env: ['DROPBOX_OAUTH_CLIENT_ID', 'DROPBOX_OAUTH_CLIENT_SECRET', 'APPROX_CONNECTOR_KEY'],
    steps: oauthSteps('Dropbox App Console → Create app → Scoped access → Full Dropbox.', ['Permissions tab: account_info.read, files.metadata.read, files.content.read.', 'App key = client ID, App secret = client secret.']) },
  BOX_OAUTH: { provider: 'Box', console: 'https://app.box.com/developers/console', env: ['BOX_OAUTH_CLIENT_ID', 'BOX_OAUTH_CLIENT_SECRET', 'APPROX_CONNECTOR_KEY'],
    steps: oauthSteps('Box Developer Console → Create Platform App → Custom App → User Authentication (OAuth 2.0).', ['Application scopes: Read all files and folders.']) },
  TELEGRAM_TOKEN: { provider: 'Telegram', console: 'https://t.me/BotFather', env: ['APPROX_CONNECTOR_KEY'], token: true,
    steps: ['In Telegram, open @BotFather → /newbot (or /token for an existing bot) and copy the bot token.', 'Paste it in the Connect form here. It is checked with Telegram and stored encrypted.', 'Approx checks it with one real request before saving it; it is stored encrypted and never shown again.'] },
  TRELLO_TOKEN: { provider: 'Trello', console: 'https://trello.com/power-ups/admin', env: ['APPROX_CONNECTOR_KEY'], token: true,
    steps: ['trello.com/power-ups/admin → New → create a Power-Up (any workspace) → API key → Generate a new API key.', 'Next to the key, follow the “Token” link and allow access; copy the token.', 'Paste the API key and token in the Connect form here.', 'Approx checks it with one real request before saving it; it is stored encrypted and never shown again.'] },
  SHOPIFY_TOKEN: { provider: 'Shopify', console: 'https://help.shopify.com/en/manual/apps/app-types/custom-apps', env: ['APPROX_CONNECTOR_KEY'], token: true,
    steps: ['Shopify admin → Settings → Apps and sales channels → Develop apps → Create an app.', 'Configure Admin API scopes: read_orders, read_products; Install app.', 'Copy the Admin API access token (shpat_…) and paste it with your store domain in the Connect form here.', 'Approx checks it with one real request before saving it; it is stored encrypted and never shown again.'] },
};

// ---------------------------------------------------------------- tools
const graph = (def) => apiBase(def, 'https://graph.microsoft.com/v1.0');
const gq = (s) => String(s || '').replace(/'/g, "''").slice(0, 200);    // OData single-quoted string literal
async function msText(def, tok, url) {   // a OneDrive / SharePoint item → its text when it is a small text file
  const m = await call(def, tok, url);
  if (m.folder) return { name: m.name, folder: true, children: m.folder.childCount };
  if (!TEXT_EXT.test(m.name || '') || Number(m.size || 0) > 2_000_000) return { name: m.name, size: m.size, web_url: m.webUrl, supported: false, note: 'Approx reads plain-text files (txt, md, csv, json, code…) up to 2 MB; open other files with the link.' };
  return { name: m.name, size: m.size, web_url: m.webUrl, text: await call(def, tok, `${url}/content`, { raw: true }) };
}
const msFile = (x) => ({ id: x.id, name: x.name, folder: !!x.folder, size: x.size, modified: x.lastModifiedDateTime, web_url: x.webUrl });

async function jiraBase(def, tok) {
  const api = apiBase(def, 'https://api.atlassian.com');
  const sites = await call(def, tok, `${api}/oauth/token/accessible-resources`);
  const site = (Array.isArray(sites) ? sites : []).find((s) => (s.scopes || []).some((x) => x.includes('jira'))) || (Array.isArray(sites) ? sites[0] : null);
  if (!site) throw new HttpError(404, 'connector_not_found', 'No Jira site is available to this account.');
  return { base: `${api}/ex/jira/${enc(site.id)}/rest/api/3`, site: site.url };
}
const JIRA_KEY = /^[A-Z][A-Z0-9_]{0,20}-\d{1,9}$/;
async function sfRest(def, tok) {
  const u = await call(def, tok, apiBase(def, `${SF_LOGIN}/services/oauth2/userinfo`, 'USERINFO'));
  const rest = u.urls?.rest;
  if (!rest) throw new HttpError(502, 'connector_error', 'Salesforce did not return the API address for this account.');
  return String(rest).replace('{version}', env.SALESFORCE_API_VERSION || '60.0').replace(/\/$/, '');
}
const glPath = (v) => { const s = need(v, 'project path', /^[\w.-]+(\/[\w.-]+){1,5}$/); if (s.split('/').some((x) => /^\.+$/.test(x))) throw new HttpError(400, 'bad_argument', 'Give a valid project path.'); return s; };
const bbRepo = (v) => { const s = need(v, 'repository (workspace/name)', /^[\w.-]{1,62}\/[\w.-]{1,62}$/); if (s.split('/').some((x) => /^\.+$/.test(x))) throw new HttpError(400, 'bad_argument', 'Give a valid repository (workspace/name).'); return s; };
const ws = (def) => apiBase(def, 'https://api.bitbucket.org/2.0');
async function asanaWorkspace(def, tok, given) {
  if (given) return need(given, 'workspace id', /^\d{1,30}$/);
  const me = await call(def, tok, `${apiBase(def, 'https://app.asana.com/api/1.0')}/users/me?opt_fields=workspaces.gid`);
  const w = me.data?.workspaces?.[0]?.gid; if (!w) throw new HttpError(404, 'connector_not_found', 'This Asana account has no workspace.');
  return w;
}
const dbxArg = (o) => JSON.stringify(o).replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
const dbxPath = (p) => { const s = String(p ?? '').trim(); if (s === '' || s === '/') return ''; if (!s.startsWith('/') && !s.startsWith('id:')) throw new HttpError(400, 'bad_argument', 'Give a Dropbox path starting with / (or an id:…).'); return s.slice(0, 1000); };

export const TOOLS2 = {
  'google-docs': [
    T('read_document', 'Read the title and text of a Google Doc. Argument: document (its ID or link).', { document: S }, ['document'], async (def, tok, a) => {
      const id = idFromUrl(a.document, 'document ID or link', /\/document\/d\/([\w-]+)/);
      const d = await call(def, tok, `${apiBase(def, 'https://docs.googleapis.com', 'DOCS')}/v1/documents/${enc(id)}`);
      const para = (c) => (c.paragraph?.elements || []).map((e) => e.textRun?.content || '').join('');
      const walk = (content) => (content || []).map((c) => (c.paragraph ? para(c) : c.table ? c.table.tableRows.map((r) => r.tableCells.map((x) => walk(x.content).trim()).join(' | ')).join('\n') + '\n' : '')).join('');
      return { title: d.title, text: textOf(walk(d.body?.content), 30_000), link: `https://docs.google.com/document/d/${id}/edit` };
    }),
  ],
  'google-sheets': [
    T('list_sheets', 'List the tabs of a spreadsheet with their sizes. Argument: spreadsheet (ID or link).', { spreadsheet: S }, ['spreadsheet'], async (def, tok, a) => {
      const id = idFromUrl(a.spreadsheet, 'spreadsheet ID or link', /\/spreadsheets\/d\/([\w-]+)/);
      const s = await call(def, tok, `${apiBase(def, 'https://sheets.googleapis.com', 'SHEETS')}/v4/spreadsheets/${enc(id)}?fields=properties.title,sheets.properties(title,gridProperties)`);
      return { title: s.properties?.title, sheets: (s.sheets || []).map((x) => ({ name: x.properties.title, rows: x.properties.gridProperties?.rowCount, columns: x.properties.gridProperties?.columnCount })) };
    }),
    T('read_range', 'Read cell values. Arguments: spreadsheet (ID or link), range in A1 notation such as "Sheet1!A1:F50" (default: the first 200 rows of the first tab).', { spreadsheet: S, range: S }, ['spreadsheet'], async (def, tok, a) => {
      const id = idFromUrl(a.spreadsheet, 'spreadsheet ID or link', /\/spreadsheets\/d\/([\w-]+)/);
      const range = words(a.range, 120) || 'A1:Z200';
      const v = await call(def, tok, `${apiBase(def, 'https://sheets.googleapis.com', 'SHEETS')}/v4/spreadsheets/${enc(id)}/values/${enc(range)}?majorDimension=ROWS`);
      const rows = (v.values || []).slice(0, 200);
      return { range: v.range, rows, truncated: (v.values || []).length > rows.length };
    }),
  ],
  'google-slides': [
    T('read_presentation', 'Read the text of each slide of a presentation. Argument: presentation (ID or link).', { presentation: S }, ['presentation'], async (def, tok, a) => {
      const id = idFromUrl(a.presentation, 'presentation ID or link', /\/presentation\/d\/([\w-]+)/);
      const p = await call(def, tok, `${apiBase(def, 'https://slides.googleapis.com', 'SLIDES')}/v1/presentations/${enc(id)}`);
      const txt = (els) => (els || []).map((e) => (e.shape?.text?.textElements || []).map((t) => t.textRun?.content || '').join('') + (e.table ? e.table.tableRows.map((r) => r.tableCells.map((c) => (c.text?.textElements || []).map((t) => t.textRun?.content || '').join('').trim()).join(' | ')).join('\n') : '')).join('\n');
      return { title: p.title, slides: (p.slides || []).slice(0, 100).map((s, i) => ({ slide: i + 1, text: textOf(txt(s.pageElements).replace(/\n{2,}/g, '\n').trim(), 3000) })) };
    }),
  ],

  outlook: [
    T('search_email', 'Search your Outlook mailbox by words; returns sender, subject, date, preview and message id.', { query: S }, ['query'], async (def, tok, a) => {
      const q = words(a.query).replace(/"/g, ' ');
      const j = await call(def, tok, `${graph(def)}/me/messages?$search=${enc(`"${q}"`)}&$top=10&$select=id,subject,from,receivedDateTime,bodyPreview,webLink`);
      return (j.value || []).map((m) => ({ id: m.id, subject: m.subject, from: m.from?.emailAddress?.address, date: m.receivedDateTime, preview: m.bodyPreview, link: m.webLink }));
    }),
    T('recent_email', 'The latest messages in your Outlook inbox.', {}, [], async (def, tok) => {
      const j = await call(def, tok, `${graph(def)}/me/mailFolders/inbox/messages?$top=10&$orderby=receivedDateTime desc&$select=id,subject,from,receivedDateTime,bodyPreview,isRead`);
      return (j.value || []).map((m) => ({ id: m.id, subject: m.subject, from: m.from?.emailAddress?.address, date: m.receivedDateTime, preview: m.bodyPreview, unread: !m.isRead }));
    }),
    T('read_email', 'Read one Outlook message as text. Argument: message_id (from search_email or recent_email).', { message_id: S }, ['message_id'], async (def, tok, a) => {
      const m = await call(def, tok, `${graph(def)}/me/messages/${enc(need(a.message_id, 'message id', /^[\w=+/-]{10,400}$/))}?$select=subject,from,toRecipients,ccRecipients,receivedDateTime,body,webLink`, { headers: { prefer: 'outlook.body-content-type="text"' } });
      return { subject: m.subject, from: m.from?.emailAddress?.address, to: (m.toRecipients || []).map((x) => x.emailAddress?.address), date: m.receivedDateTime, text: textOf(m.body?.content, 8000), link: m.webLink };
    }),
  ],
  onedrive: [
    T('search_files', 'Search your OneDrive by file name or contents.', { query: S }, ['query'], async (def, tok, a) =>
      ((await call(def, tok, `${graph(def)}/me/drive/root/search(q='${enc(gq(a.query))}')?$top=15&$select=id,name,size,lastModifiedDateTime,webUrl,file,folder`)).value || []).map(msFile)),
    T('recent_files', 'Files you used recently in OneDrive.', {}, [], async (def, tok) =>
      ((await call(def, tok, `${graph(def)}/me/drive/recent?$top=15`)).value || []).map(msFile)),
    T('list_folder', 'List a OneDrive folder. Argument: item_id (omit for the root folder).', { item_id: S }, [], async (def, tok, a) =>
      ((await call(def, tok, `${graph(def)}/me/drive/${a.item_id ? `items/${enc(need(a.item_id, 'item id', /^[\w!.-]{1,200}$/))}` : 'root'}/children?$top=50&$select=id,name,size,lastModifiedDateTime,webUrl,file,folder`)).value || []).map(msFile)),
    T('read_file', 'Read a OneDrive text file (txt, md, csv, json, code…). Argument: item_id.', { item_id: S }, ['item_id'], async (def, tok, a) =>
      msText(def, tok, `${graph(def)}/me/drive/items/${enc(need(a.item_id, 'item id', /^[\w!.-]{1,200}$/))}`)),
  ],
  teams: [
    T('list_teams', 'The Microsoft Teams teams you belong to.', {}, [], async (def, tok) =>
      ((await call(def, tok, `${graph(def)}/me/joinedTeams?$select=id,displayName,description`)).value || []).map((t) => ({ id: t.id, name: t.displayName, description: t.description }))),
    T('list_channels', 'Channels of a team. Argument: team_id (from list_teams).', { team_id: S }, ['team_id'], async (def, tok, a) =>
      ((await call(def, tok, `${graph(def)}/teams/${enc(need(a.team_id, 'team id', /^[\w-]{10,80}$/))}/channels?$select=id,displayName,description`)).value || []).map((c) => ({ id: c.id, name: c.displayName, description: c.description }))),
    T('read_channel', 'The latest messages of a channel. Arguments: team_id, channel_id.', { team_id: S, channel_id: S }, ['team_id', 'channel_id'], async (def, tok, a) =>
      ((await call(def, tok, `${graph(def)}/teams/${enc(need(a.team_id, 'team id', /^[\w-]{10,80}$/))}/channels/${enc(need(a.channel_id, 'channel id', /^[\w:@.-]{5,200}$/))}/messages?$top=20`)).value || [])
        .filter((m) => m.messageType === 'message').map((m) => ({ from: m.from?.user?.displayName, at: m.createdDateTime, subject: m.subject, text: htmlText(m.body?.content, 1500) }))),
  ],
  sharepoint: [
    T('search_sites', 'Find SharePoint sites by name.', { query: S }, ['query'], async (def, tok, a) =>
      ((await call(def, tok, `${graph(def)}/sites?search=${enc(words(a.query, 100))}&$select=id,displayName,webUrl,description`)).value || []).map((s) => ({ id: s.id, name: s.displayName, url: s.webUrl, description: s.description }))),
    T('list_files', 'Files in a site’s document library. Arguments: site_id (from search_sites), item_id (optional folder).', { site_id: S, item_id: S }, ['site_id'], async (def, tok, a) =>
      ((await call(def, tok, `${graph(def)}/sites/${enc(need(a.site_id, 'site id', /^[\w.,:-]{5,300}$/))}/drive/${a.item_id ? `items/${enc(need(a.item_id, 'item id', /^[\w!.-]{1,200}$/))}` : 'root'}/children?$top=50`)).value || []).map(msFile)),
    T('search_files', 'Search files in a site. Arguments: site_id, query.', { site_id: S, query: S }, ['site_id', 'query'], async (def, tok, a) =>
      ((await call(def, tok, `${graph(def)}/sites/${enc(need(a.site_id, 'site id', /^[\w.,:-]{5,300}$/))}/drive/root/search(q='${enc(gq(a.query))}')?$top=15`)).value || []).map(msFile)),
    T('read_file', 'Read a text file from a site. Arguments: site_id, item_id.', { site_id: S, item_id: S }, ['site_id', 'item_id'], async (def, tok, a) =>
      msText(def, tok, `${graph(def)}/sites/${enc(need(a.site_id, 'site id', /^[\w.,:-]{5,300}$/))}/drive/items/${enc(need(a.item_id, 'item id', /^[\w!.-]{1,200}$/))}`)),
  ],
  'microsoft-365': [
    T('upcoming_events', 'Events in your Outlook calendar between two ISO dates (default: the next 7 days). Arguments: from, to.', { from: S, to: S }, [], async (def, tok, a) =>
      ((await call(def, tok, `${graph(def)}/me/calendarView?startDateTime=${enc(isoOr(a.from))}&endDateTime=${enc(isoOr(a.to, 7))}&$top=30&$orderby=start/dateTime&$select=subject,start,end,location,organizer,isOnlineMeeting,onlineMeeting`, { headers: { prefer: 'outlook.timezone="UTC"' } })).value || [])
        .map((e) => ({ subject: e.subject, start: e.start?.dateTime, end: e.end?.dateTime, location: e.location?.displayName, organizer: e.organizer?.emailAddress?.address, online: !!e.isOnlineMeeting, join_url: e.onlineMeeting?.joinUrl }))),
    T('find_people', 'Find people you work with by name. Argument: query.', { query: S }, ['query'], async (def, tok, a) =>
      ((await call(def, tok, `${graph(def)}/me/people?$search=${enc(`"${words(a.query, 80).replace(/"/g, ' ')}"`)}&$top=10&$select=displayName,scoredEmailAddresses,jobTitle,department`)).value || [])
        .map((p) => ({ name: p.displayName, email: p.scoredEmailAddresses?.[0]?.address, title: p.jobTitle, department: p.department }))),
  ],

  discord: [
    T('my_servers', 'The Discord servers you are in.', {}, [], async (def, tok) =>
      (await call(def, tok, `${apiBase(def, 'https://discord.com/api/v10')}/users/@me/guilds`)).map((g) => ({ id: g.id, name: g.name, owner: !!g.owner }))),
  ],
  zoom: [
    T('upcoming_meetings', 'Your upcoming Zoom meetings.', {}, [], async (def, tok) =>
      ((await call(def, tok, `${apiBase(def, 'https://api.zoom.us/v2')}/users/me/meetings?type=upcoming&page_size=30`)).meetings || []).map((m) => ({ id: m.id, topic: m.topic, start: m.start_time, duration_min: m.duration, join_url: m.join_url }))),
    T('meeting_details', 'Details of one Zoom meeting. Argument: meeting_id.', { meeting_id: S }, ['meeting_id'], async (def, tok, a) => {
      const m = await call(def, tok, `${apiBase(def, 'https://api.zoom.us/v2')}/meetings/${enc(need(a.meeting_id, 'meeting id', /^\d{9,12}$/))}`);
      return { id: m.id, topic: m.topic, start: m.start_time, duration_min: m.duration, timezone: m.timezone, agenda: textOf(m.agenda, 2000), join_url: m.join_url, host: m.host_email };
    }),
    T('list_recordings', 'Your cloud recordings between two dates (YYYY-MM-DD; default the last 30 days). Arguments: from, to.', { from: S, to: S }, [], async (def, tok, a) => {
      const d = (v, days) => isoOr(v, days).slice(0, 10);
      return ((await call(def, tok, `${apiBase(def, 'https://api.zoom.us/v2')}/users/me/recordings?page_size=30&from=${d(a.from, -30)}&to=${d(a.to, 0)}`)).meetings || [])
        .map((m) => ({ topic: m.topic, start: m.start_time, duration_min: m.duration, share_url: m.share_url, files: (m.recording_files || []).map((f) => f.recording_type || f.file_type) }));
    }),
  ],
  telegram: [
    T('recent_messages', 'The latest messages people sent to your bot (works when the bot has no webhook).', {}, [], async (def, tok) => {
      const j = await call(def, null, `${(env.TELEGRAM_TOKEN_API_URL || 'https://api.telegram.org').replace(/\/$/, '')}/bot${cred(tok).token}/getUpdates?limit=30&allowed_updates=${enc('["message","channel_post"]')}`);
      return (j.result || []).map((u) => u.message || u.channel_post).filter(Boolean)
        .map((m) => ({ chat_id: m.chat?.id, chat: m.chat?.title || m.chat?.username || [m.chat?.first_name, m.chat?.last_name].filter(Boolean).join(' '), from: m.from?.username || m.from?.first_name, text: textOf(m.text || m.caption || '', 1500), at: m.date ? new Date(m.date * 1000).toISOString() : null }));
    }),
    T('send_message', 'Send a text message as your bot. Arguments: chat_id (from recent_messages), text.', { chat_id: S, text: S }, ['chat_id', 'text'], async (def, tok, a) => {
      const text = String(a.text || '').trim().slice(0, 4000); if (!text) throw new HttpError(400, 'bad_argument', 'The message is empty.');
      const j = await call(def, null, `${(env.TELEGRAM_TOKEN_API_URL || 'https://api.telegram.org').replace(/\/$/, '')}/bot${cred(tok).token}/sendMessage`, { method: 'POST', body: { chat_id: need(a.chat_id, 'chat id', /^-?\d{1,20}$|^@[A-Za-z0-9_]{5,32}$/), text } });
      return { sent: !!j.ok, message_id: j.result?.message_id };
    }, true),
  ],

  gitlab: [
    T('list_projects', 'Your GitLab projects (most recently active first).', {}, [], async (def, tok) =>
      (await call(def, tok, `${apiBase(def, `${GITLAB}/api/v4`)}/projects?membership=true&order_by=last_activity_at&per_page=20&simple=true`)).map((p) => ({ id: p.id, path: p.path_with_namespace, description: p.description, url: p.web_url, last_activity: p.last_activity_at }))),
    T('search_issues', 'Search issues you can see. Argument: query.', { query: S }, ['query'], async (def, tok, a) =>
      (await call(def, tok, `${apiBase(def, `${GITLAB}/api/v4`)}/issues?scope=all&per_page=15&search=${enc(words(a.query))}`)).map((i) => ({ project_id: i.project_id, iid: i.iid, title: i.title, state: i.state, author: i.author?.username, url: i.web_url }))),
    T('list_merge_requests', 'Open merge requests you can see, or of one project. Argument: project (path like group/name, optional).', { project: S }, [], async (def, tok, a) => {
      const base = apiBase(def, `${GITLAB}/api/v4`);
      const url = a.project ? `${base}/projects/${enc(glPath(a.project))}/merge_requests?state=opened&per_page=20` : `${base}/merge_requests?state=opened&scope=all&per_page=20`;
      return (await call(def, tok, url)).map((m) => ({ iid: m.iid, title: m.title, author: m.author?.username, source: m.source_branch, target: m.target_branch, url: m.web_url, draft: !!m.draft }));
    }),
    T('read_file', 'Read a text file from a project. Arguments: project (group/name), path, ref (optional branch).', { project: S, path: S, ref: S }, ['project', 'path'], async (def, tok, a) => {
      const base = apiBase(def, `${GITLAB}/api/v4`); const project = enc(glPath(a.project));
      const ref = a.ref ? need(a.ref, 'branch', /^[\w./-]{1,200}$/) : (await call(def, tok, `${base}/projects/${project}`)).default_branch;
      return { path: a.path, ref, content: await call(def, tok, `${base}/projects/${project}/repository/files/${enc(String(a.path || '').slice(0, 500))}/raw?ref=${enc(ref)}`, { raw: true }) };
    }),
  ],
  bitbucket: [
    T('list_repositories', 'Repositories you are a member of (most recently updated first).', {}, [], async (def, tok) =>
      ((await call(def, tok, `${ws(def)}/repositories?role=member&sort=-updated_on&pagelen=20`)).values || []).map((r) => ({ repo: r.full_name, private: r.is_private, description: r.description, url: r.links?.html?.href, updated: r.updated_on }))),
    T('list_pull_requests', 'Open pull requests of a repository. Argument: repo (workspace/name).', { repo: S }, ['repo'], async (def, tok, a) =>
      ((await call(def, tok, `${ws(def)}/repositories/${bbRepo(a.repo)}/pullrequests?state=OPEN&pagelen=20`)).values || [])
        .map((p) => ({ id: p.id, title: p.title, author: p.author?.display_name, source: p.source?.branch?.name, target: p.destination?.branch?.name, url: p.links?.html?.href }))),
    T('read_file', 'Read a text file from a repository. Arguments: repo (workspace/name), path, ref (optional branch).', { repo: S, path: S, ref: S }, ['repo', 'path'], async (def, tok, a) => {
      const repo = bbRepo(a.repo);
      const ref = a.ref ? need(a.ref, 'branch', /^[\w./-]{1,200}$/) : (await call(def, tok, `${ws(def)}/repositories/${repo}`)).mainbranch?.name || 'main';
      return { path: a.path, ref, content: await call(def, tok, `${ws(def)}/repositories/${repo}/src/${enc(ref)}/${String(a.path || '').split('/').map(enc).join('/')}`, { raw: true }) };
    }),
  ],
  jira: [
    T('search_issues', 'Search Jira issues with JQL, e.g. "assignee = currentUser() AND resolution = Unresolved". Argument: jql.', { jql: S }, ['jql'], async (def, tok, a) => {
      const { base, site } = await jiraBase(def, tok);
      const j = await call(def, tok, `${base}/search/jql?maxResults=15&fields=summary,status,assignee,updated,priority&jql=${enc(String(a.jql || 'assignee = currentUser() AND resolution = Unresolved ORDER BY updated DESC').slice(0, 500))}`);
      return (j.issues || []).map((i) => ({ key: i.key, summary: i.fields?.summary, status: i.fields?.status?.name, assignee: i.fields?.assignee?.displayName, priority: i.fields?.priority?.name, updated: i.fields?.updated, url: `${site}/browse/${i.key}` }));
    }),
    T('read_issue', 'Read an issue with its description and latest comments. Argument: key (e.g. PROJ-123).', { key: S }, ['key'], async (def, tok, a) => {
      const { base, site } = await jiraBase(def, tok); const key = need(String(a.key || '').toUpperCase(), 'issue key', JIRA_KEY);
      const i = await call(def, tok, `${base}/issue/${key}?fields=summary,status,assignee,reporter,description,comment,priority,created,updated`);
      const f = i.fields || {};
      return { key, summary: f.summary, status: f.status?.name, assignee: f.assignee?.displayName, reporter: f.reporter?.displayName, priority: f.priority?.name, description: textOf(adfText(f.description), 6000),
        comments: (f.comment?.comments || []).slice(-10).map((c) => ({ author: c.author?.displayName, at: c.created, text: textOf(adfText(c.body), 1500) })), url: `${site}/browse/${key}` };
    }),
    T('list_projects', 'Jira projects you can see.', {}, [], async (def, tok) => {
      const { base } = await jiraBase(def, tok);
      return ((await call(def, tok, `${base}/project/search?maxResults=30`)).values || []).map((p) => ({ key: p.key, name: p.name, type: p.projectTypeKey }));
    }),
    T('add_comment', 'Add a comment to a Jira issue. Arguments: key, text.', { key: S, text: S }, ['key', 'text'], async (def, tok, a) => {
      const { base, site } = await jiraBase(def, tok); const key = need(String(a.key || '').toUpperCase(), 'issue key', JIRA_KEY);
      const text = String(a.text || '').trim().slice(0, 5000); if (!text) throw new HttpError(400, 'bad_argument', 'The comment is empty.');
      const c = await call(def, tok, `${base}/issue/${key}/comment`, { method: 'POST', body: { body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } } });
      return { added: true, id: c.id, url: `${site}/browse/${key}` };
    }, true),
  ],
  linear: [
    T('my_issues', 'Your open Linear issues.', {}, [], async (def, tok) => {
      const d = await gql(def, tok, apiBase(def, 'https://api.linear.app/graphql'), '{ viewer { assignedIssues(first: 25, filter: { state: { type: { nin: ["completed", "canceled"] } } }) { nodes { identifier title url priority state { name } team { key } } } } }');
      return (d.viewer?.assignedIssues?.nodes || []).map((i) => ({ id: i.identifier, title: i.title, state: i.state?.name, team: i.team?.key, priority: i.priority, url: i.url }));
    }),
    T('search_issues', 'Find Linear issues whose title contains words. Argument: query.', { query: S }, ['query'], async (def, tok, a) => {
      const d = await gql(def, tok, apiBase(def, 'https://api.linear.app/graphql'), 'query($q: String!) { issues(first: 15, filter: { title: { containsIgnoreCase: $q } }) { nodes { identifier title url state { name } assignee { name } } } }', { q: words(a.query, 100) });
      return (d.issues?.nodes || []).map((i) => ({ id: i.identifier, title: i.title, state: i.state?.name, assignee: i.assignee?.name, url: i.url }));
    }),
    T('list_teams', 'Linear teams (their IDs are needed to create issues).', {}, [], async (def, tok) =>
      ((await gql(def, tok, apiBase(def, 'https://api.linear.app/graphql'), '{ teams(first: 50) { nodes { id key name } } }')).teams?.nodes || []).map((t) => ({ id: t.id, key: t.key, name: t.name }))),
    T('create_issue', 'Create a Linear issue. Arguments: team_id (from list_teams), title, description (optional, Markdown).', { team_id: S, title: S, description: S }, ['team_id', 'title'], async (def, tok, a) => {
      const title = words(a.title, 250); if (!title) throw new HttpError(400, 'bad_argument', 'The issue needs a title.');
      const d = await gql(def, tok, apiBase(def, 'https://api.linear.app/graphql'), 'mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { identifier url } } }',
        { input: { teamId: need(a.team_id, 'team id', /^[\w-]{8,64}$/), title, ...(a.description ? { description: String(a.description).slice(0, 10_000) } : {}) } });
      return { created: !!d.issueCreate?.success, id: d.issueCreate?.issue?.identifier, url: d.issueCreate?.issue?.url };
    }, true),
  ],

  notion: [
    T('search', 'Search the Notion pages and databases shared with Approx. Argument: query.', { query: S }, ['query'], async (def, tok, a) => {
      const j = await call(def, tok, `${apiBase(def, 'https://api.notion.com/v1')}/search`, { method: 'POST', body: { query: words(a.query, 200), page_size: 15 } });
      return (j.results || []).map((r) => ({ id: r.id, type: r.object, title: r.object === 'database' ? rt(r.title) : rt(Object.values(r.properties || {}).find((p) => p.type === 'title')?.title), url: r.url, edited: r.last_edited_time }));
    }),
    T('read_page', 'Read the text of a Notion page. Argument: page_id (from search, or the page link).', { page_id: S }, ['page_id'], async (def, tok, a) => {
      const id = idFromUrl(a.page_id, 'page id or link', /([0-9a-f]{32}|[0-9a-f-]{36})(?:\?|$)/i);
      const base = apiBase(def, 'https://api.notion.com/v1');
      const [p, kids] = await Promise.all([call(def, tok, `${base}/pages/${enc(id)}`), call(def, tok, `${base}/blocks/${enc(id)}/children?page_size=100`)]);
      const lines = (kids.results || []).map((b) => { const v = b[b.type] || {}; const t = rt(v.rich_text); return b.type === 'to_do' ? `[${v.checked ? 'x' : ' '}] ${t}` : b.type.startsWith('heading') ? `# ${t}` : b.type === 'bulleted_list_item' ? `• ${t}` : b.type === 'child_page' ? `(page) ${v.title}` : t; }).filter(Boolean);
      return { title: rt(Object.values(p.properties || {}).find((x) => x.type === 'title')?.title), url: p.url, text: textOf(lines.join('\n'), 20_000), more: !!kids.has_more };
    }),
    T('append_text', 'Append a paragraph of text to the end of a Notion page. Arguments: page_id, text.', { page_id: S, text: S }, ['page_id', 'text'], async (def, tok, a) => {
      const id = idFromUrl(a.page_id, 'page id or link', /([0-9a-f]{32}|[0-9a-f-]{36})(?:\?|$)/i);
      const text = String(a.text || '').trim().slice(0, 2000); if (!text) throw new HttpError(400, 'bad_argument', 'The text is empty.');
      await call(def, tok, `${apiBase(def, 'https://api.notion.com/v1')}/blocks/${enc(id)}/children`, { method: 'PATCH', body: { children: [{ object: 'block', type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: text } }] } }] } });
      return { appended: true };
    }, true),
  ],
  trello: [
    T('list_boards', 'Your open Trello boards.', {}, [], async (def, tok) =>
      (await call(def, tok, `${apiBase(def, 'https://api.trello.com/1')}/members/me/boards?filter=open&fields=name,url,dateLastActivity`)).map((b) => ({ id: b.id, name: b.name, url: b.url, last_activity: b.dateLastActivity }))),
    T('list_cards', 'Lists and open cards of a board. Argument: board_id (from list_boards).', { board_id: S }, ['board_id'], async (def, tok, a) => {
      const base = apiBase(def, 'https://api.trello.com/1'); const id = need(a.board_id, 'board id', /^[a-zA-Z0-9]{8,32}$/);
      const [lists, cards] = await Promise.all([call(def, tok, `${base}/boards/${id}/lists?fields=name`), call(def, tok, `${base}/boards/${id}/cards?fields=name,due,url,idList,dateLastActivity`)]);
      const ln = new Map(lists.map((l) => [l.id, l.name]));
      return { lists: lists.map((l) => ({ id: l.id, name: l.name })), cards: cards.slice(0, 100).map((c) => ({ id: c.id, name: c.name, list: ln.get(c.idList), due: c.due, url: c.url })) };
    }),
    T('search', 'Search Trello cards and boards. Argument: query.', { query: S }, ['query'], async (def, tok, a) => {
      const j = await call(def, tok, `${apiBase(def, 'https://api.trello.com/1')}/search?modelTypes=cards,boards&cards_limit=15&card_fields=name,url,due&query=${enc(words(a.query))}`);
      return { cards: (j.cards || []).map((c) => ({ id: c.id, name: c.name, url: c.url, due: c.due })), boards: (j.boards || []).map((b) => ({ id: b.id, name: b.name })) };
    }),
    T('add_card', 'Add a card to a Trello list. Arguments: list_id (from list_cards), name, description (optional).', { list_id: S, name: S, description: S }, ['list_id', 'name'], async (def, tok, a) => {
      const name = words(a.name, 300); if (!name) throw new HttpError(400, 'bad_argument', 'The card needs a name.');
      const c = await call(def, tok, `${apiBase(def, 'https://api.trello.com/1')}/cards`, { method: 'POST', body: { idList: need(a.list_id, 'list id', /^[a-zA-Z0-9]{8,32}$/), name, desc: String(a.description || '').slice(0, 5000) } });
      return { created: true, id: c.id, url: c.url };
    }, true),
  ],
  asana: [
    T('my_tasks', 'Your incomplete Asana tasks. Argument: workspace_id (optional; default your first workspace).', { workspace_id: S }, [], async (def, tok, a) => {
      const base = apiBase(def, 'https://app.asana.com/api/1.0'); const w = await asanaWorkspace(def, tok, a.workspace_id);
      return ((await call(def, tok, `${base}/tasks?assignee=me&workspace=${w}&completed_since=now&limit=30&opt_fields=name,due_on,permalink_url,projects.name`)).data || [])
        .map((t) => ({ id: t.gid, name: t.name, due: t.due_on, projects: (t.projects || []).map((p) => p.name), url: t.permalink_url }));
    }),
    T('list_projects', 'Projects in a workspace. Argument: workspace_id (optional).', { workspace_id: S }, [], async (def, tok, a) => {
      const base = apiBase(def, 'https://app.asana.com/api/1.0'); const w = await asanaWorkspace(def, tok, a.workspace_id);
      return ((await call(def, tok, `${base}/projects?workspace=${w}&archived=false&limit=50&opt_fields=name,permalink_url`)).data || []).map((p) => ({ id: p.gid, name: p.name, url: p.permalink_url }));
    }),
    T('read_task', 'Read an Asana task. Argument: task_id.', { task_id: S }, ['task_id'], async (def, tok, a) => {
      const t = (await call(def, tok, `${apiBase(def, 'https://app.asana.com/api/1.0')}/tasks/${need(a.task_id, 'task id', /^\d{1,30}$/)}?opt_fields=name,notes,due_on,completed,assignee.name,permalink_url,projects.name`)).data || {};
      return { name: t.name, notes: textOf(t.notes, 6000), due: t.due_on, completed: t.completed, assignee: t.assignee?.name, projects: (t.projects || []).map((p) => p.name), url: t.permalink_url };
    }),
  ],
  monday: [
    T('list_boards', 'Your monday.com boards.', {}, [], async (def, tok) =>
      ((await gql(def, tok, apiBase(def, 'https://api.monday.com/v2'), '{ boards(limit: 30, state: active) { id name url items_count } }')).boards || []).map((b) => ({ id: b.id, name: b.name, items: b.items_count, url: b.url }))),
    T('board_items', 'Items of a board with their column values. Argument: board_id.', { board_id: S }, ['board_id'], async (def, tok, a) => {
      const d = await gql(def, tok, apiBase(def, 'https://api.monday.com/v2'), 'query($id: [ID!]) { boards(ids: $id) { name items_page(limit: 40) { items { id name column_values { text column { title } } } } } }', { id: [need(a.board_id, 'board id', /^\d{1,20}$/)] });
      const b = d.boards?.[0] || {};
      return { board: b.name, items: (b.items_page?.items || []).map((i) => ({ id: i.id, name: i.name, columns: Object.fromEntries((i.column_values || []).filter((c) => c.text).map((c) => [c.column?.title, c.text])) })) };
    }),
  ],
  clickup: [
    T('list_workspaces', 'The ClickUp workspaces you authorized.', {}, [], async (def, tok) =>
      ((await call(def, tok, `${apiBase(def, 'https://api.clickup.com/api/v2')}/team`)).teams || []).map((t) => ({ id: t.id, name: t.name, members: (t.members || []).length }))),
    T('list_spaces', 'Spaces of a workspace and their lists. Argument: workspace_id.', { workspace_id: S }, ['workspace_id'], async (def, tok, a) => {
      const base = apiBase(def, 'https://api.clickup.com/api/v2');
      const spaces = (await call(def, tok, `${base}/team/${need(a.workspace_id, 'workspace id', /^\d{1,20}$/)}/space?archived=false`)).spaces || [];
      return Promise.all(spaces.slice(0, 15).map(async (s) => ({ id: s.id, name: s.name, lists: ((await call(def, tok, `${base}/space/${s.id}/list?archived=false`)).lists || []).map((l) => ({ id: l.id, name: l.name })) })));
    }),
    T('list_tasks', 'Open tasks of a list. Argument: list_id.', { list_id: S }, ['list_id'], async (def, tok, a) =>
      ((await call(def, tok, `${apiBase(def, 'https://api.clickup.com/api/v2')}/list/${need(a.list_id, 'list id', /^\d{1,20}$/)}/task?archived=false&subtasks=true`)).tasks || [])
        .slice(0, 50).map((t) => ({ id: t.id, name: t.name, status: t.status?.status, due: t.due_date ? new Date(Number(t.due_date)).toISOString() : null, assignees: (t.assignees || []).map((x) => x.username), url: t.url }))),
    T('my_tasks', 'Open tasks assigned to you in a workspace. Argument: workspace_id.', { workspace_id: S }, ['workspace_id'], async (def, tok, a) => {
      const base = apiBase(def, 'https://api.clickup.com/api/v2'); const me = (await call(def, tok, `${base}/user`)).user?.id;
      return ((await call(def, tok, `${base}/team/${need(a.workspace_id, 'workspace id', /^\d{1,20}$/)}/task?assignees[]=${enc(me)}&subtasks=true`)).tasks || [])
        .slice(0, 50).map((t) => ({ id: t.id, name: t.name, status: t.status?.status, list: t.list?.name, url: t.url }));
    }),
  ],
  airtable: [
    T('list_bases', 'The Airtable bases you shared with Approx.', {}, [], async (def, tok) =>
      ((await call(def, tok, `${apiBase(def, 'https://api.airtable.com/v0')}/meta/bases`)).bases || []).map((b) => ({ id: b.id, name: b.name, permission: b.permissionLevel }))),
    T('list_tables', 'Tables of a base with their fields. Argument: base_id (app…).', { base_id: S }, ['base_id'], async (def, tok, a) =>
      ((await call(def, tok, `${apiBase(def, 'https://api.airtable.com/v0')}/meta/bases/${need(a.base_id, 'base id', /^app[A-Za-z0-9]{14}$/)}/tables`)).tables || [])
        .map((t) => ({ id: t.id, name: t.name, fields: (t.fields || []).map((f) => `${f.name} (${f.type})`) }))),
    T('list_records', 'Records of a table. Arguments: base_id, table (name or id), max (optional, up to 50).', { base_id: S, table: S, max: { type: 'integer' } }, ['base_id', 'table'], async (def, tok, a) => {
      const n = Math.min(50, Math.max(1, Number(a.max) || 20));
      return ((await call(def, tok, `${apiBase(def, 'https://api.airtable.com/v0')}/${need(a.base_id, 'base id', /^app[A-Za-z0-9]{14}$/)}/${enc(words(a.table, 100))}?maxRecords=${n}`)).records || []).map((r) => ({ id: r.id, fields: r.fields }));
    }),
  ],

  figma: [
    T('read_file', 'Pages and top-level frames of a Figma design file. Argument: file (its key or link).', { file: S }, ['file'], async (def, tok, a) => {
      const key = idFromUrl(a.file, 'file key or link', /figma\.com\/(?:file|design|board|proto)\/([A-Za-z0-9]{10,})/);
      const f = await call(def, tok, `${apiBase(def, 'https://api.figma.com/v1')}/files/${enc(key)}?depth=2`, { timeout: 30_000 });
      return { name: f.name, last_modified: f.lastModified, pages: (f.document?.children || []).map((p) => ({ name: p.name, frames: (p.children || []).slice(0, 60).map((c) => `${c.name} (${c.type.toLowerCase()})`) })) };
    }),
    T('file_comments', 'Comments on a Figma file. Argument: file (key or link).', { file: S }, ['file'], async (def, tok, a) => {
      const key = idFromUrl(a.file, 'file key or link', /figma\.com\/(?:file|design|board|proto)\/([A-Za-z0-9]{10,})/);
      return ((await call(def, tok, `${apiBase(def, 'https://api.figma.com/v1')}/files/${enc(key)}/comments`)).comments || []).slice(0, 50)
        .map((c) => ({ author: c.user?.handle, at: c.created_at, text: textOf(c.message, 1500), resolved: !!c.resolved_at }));
    }),
  ],
  canva: [
    T('list_designs', 'Your Canva designs, optionally filtered by words in the title. Argument: query (optional).', { query: S }, [], async (def, tok, a) =>
      ((await call(def, tok, `${apiBase(def, 'https://api.canva.com/rest/v1')}/designs?limit=25${a.query ? `&query=${enc(words(a.query, 100))}` : ''}`)).items || [])
        .map((d) => ({ id: d.id, title: d.title, view_url: d.urls?.view_url, edit_url: d.urls?.edit_url, updated: d.updated_at ? new Date(d.updated_at * 1000).toISOString() : null, pages: d.page_count }))),
  ],
  wordpress: [
    T('list_sites', 'Your WordPress.com (and Jetpack) sites.', {}, [], async (def, tok) =>
      ((await call(def, tok, `${apiBase(def, 'https://public-api.wordpress.com/rest/v1.1')}/me/sites?fields=ID,name,URL`)).sites || []).map((s) => ({ id: s.ID, name: s.name, url: s.URL }))),
    T('list_posts', 'Recent posts of a site (any status). Argument: site (ID or domain).', { site: S }, ['site'], async (def, tok, a) =>
      ((await call(def, tok, `${apiBase(def, 'https://public-api.wordpress.com/rest/v1.1')}/sites/${enc(need(a.site, 'site ID or domain', /^[A-Za-z0-9.-]{1,120}$/))}/posts?number=15&status=any&fields=ID,title,URL,status,date`)).posts || [])
        .map((p) => ({ id: p.ID, title: htmlText(p.title, 300), status: p.status, date: p.date, url: p.URL }))),
    T('create_draft', 'Create a draft post (never published). Arguments: site, title, content (HTML or text).', { site: S, title: S, content: S }, ['site', 'title', 'content'], async (def, tok, a) => {
      const p = await call(def, tok, `${apiBase(def, 'https://public-api.wordpress.com/rest/v1.1')}/sites/${enc(need(a.site, 'site ID or domain', /^[A-Za-z0-9.-]{1,120}$/))}/posts/new`, { method: 'POST', body: { title: words(a.title, 300), content: String(a.content || '').slice(0, 100_000), status: 'draft' } });
      return { created: true, status: p.status, id: p.ID, edit_url: p.URL };
    }, true),
  ],

  hubspot: [
    T('search_contacts', 'Search HubSpot contacts by name, email or company. Argument: query.', { query: S }, ['query'], async (def, tok, a) =>
      ((await call(def, tok, `${apiBase(def, 'https://api.hubapi.com')}/crm/v3/objects/contacts/search`, { method: 'POST', body: { query: words(a.query, 100), limit: 15, properties: ['firstname', 'lastname', 'email', 'company', 'jobtitle', 'lifecyclestage'] } })).results || [])
        .map((c) => ({ id: c.id, ...c.properties }))),
    T('search_companies', 'Search HubSpot companies. Argument: query.', { query: S }, ['query'], async (def, tok, a) =>
      ((await call(def, tok, `${apiBase(def, 'https://api.hubapi.com')}/crm/v3/objects/companies/search`, { method: 'POST', body: { query: words(a.query, 100), limit: 15, properties: ['name', 'domain', 'industry', 'city', 'country'] } })).results || [])
        .map((c) => ({ id: c.id, ...c.properties }))),
    T('list_deals', 'Recent HubSpot deals.', {}, [], async (def, tok) =>
      ((await call(def, tok, `${apiBase(def, 'https://api.hubapi.com')}/crm/v3/objects/deals?limit=25&properties=dealname,amount,dealstage,closedate,pipeline`)).results || []).map((d) => ({ id: d.id, ...d.properties }))),
  ],
  salesforce: [
    T('search', 'Search accounts, contacts, leads and opportunities by words. Argument: term.', { term: S }, ['term'], async (def, tok, a) => {
      const rest = await sfRest(def, tok); const term = words(a.term, 100).replace(/[?&|!{}[\]()^~*:\\"'+-]/g, ' ').trim();
      if (term.length < 2) throw new HttpError(400, 'bad_argument', 'Give at least two characters to search for.');
      const q = `FIND {${term}} IN ALL FIELDS RETURNING Account(Id, Name), Contact(Id, Name, Email), Lead(Id, Name, Company), Opportunity(Id, Name, StageName, Amount) LIMIT 20`;
      return ((await call(def, tok, `${rest}/search?q=${enc(q)}`)).searchRecords || []).map((r) => ({ type: r.attributes?.type, ...Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'attributes')) }));
    }),
    T('soql_query', 'Run a read-only SOQL query (must start with SELECT), e.g. "SELECT Name, StageName FROM Opportunity ORDER BY CloseDate DESC LIMIT 10". Argument: query.', { query: S }, ['query'], async (def, tok, a) => {
      const q = String(a.query || '').trim().slice(0, 2000);
      if (!/^select\s/i.test(q)) throw new HttpError(400, 'bad_argument', 'Only SELECT queries are allowed.');
      const j = await call(def, tok, `${await sfRest(def, tok)}/query?q=${enc(q)}`);
      return { total: j.totalSize, records: (j.records || []).slice(0, 50).map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'attributes'))) };
    }),
    T('recent_records', 'Records you viewed or changed recently.', {}, [], async (def, tok) =>
      (await call(def, tok, `${await sfRest(def, tok)}/recent?limit=20`)).map((r) => ({ type: r.attributes?.type, id: r.Id, name: r.Name }))),
  ],
  pipedrive: [
    T('search_deals', 'Search Pipedrive deals. Argument: term (2+ characters).', { term: S }, ['term'], async (def, tok, a) =>
      ((await call(def, tok, `${apiBase(def, 'https://api.pipedrive.com/v1')}/deals/search?limit=15&term=${enc(words(a.term, 100))}`)).data?.items || [])
        .map((x) => ({ id: x.item?.id, title: x.item?.title, value: x.item?.value, currency: x.item?.currency, status: x.item?.status, stage: x.item?.stage?.name, organization: x.item?.organization?.name, person: x.item?.person?.name }))),
    T('search_people', 'Search Pipedrive people. Argument: term (2+ characters).', { term: S }, ['term'], async (def, tok, a) =>
      ((await call(def, tok, `${apiBase(def, 'https://api.pipedrive.com/v1')}/persons/search?limit=15&term=${enc(words(a.term, 100))}`)).data?.items || [])
        .map((x) => ({ id: x.item?.id, name: x.item?.name, emails: x.item?.emails, organization: x.item?.organization?.name }))),
    T('open_deals', 'Open Pipedrive deals.', {}, [], async (def, tok) =>
      ((await call(def, tok, `${apiBase(def, 'https://api.pipedrive.com/v1')}/deals?status=open&limit=25`)).data || []).map((d) => ({ id: d.id, title: d.title, value: d.value, currency: d.currency, stage_id: d.stage_id, expected_close: d.expected_close_date, organization: d.org_name, person: d.person_name }))),
  ],
  shopify: [
    T('shop_info', 'Your store’s details.', {}, [], async (def, tok) => {
      const s = (await call(def, tok, `${shopBase(cred(tok))}/shop.json`)).shop || {};
      return { name: s.name, domain: s.domain, currency: s.currency, plan: s.plan_display_name, country: s.country_name, created: s.created_at };
    }),
    T('recent_orders', 'The latest orders.', {}, [], async (def, tok) =>
      ((await call(def, tok, `${shopBase(cred(tok))}/orders.json?status=any&limit=20&fields=id,name,created_at,total_price,currency,financial_status,fulfillment_status`)).orders || [])
        .map((o) => ({ id: o.id, order: o.name, at: o.created_at, total: `${o.total_price} ${o.currency}`, paid: o.financial_status, fulfilled: o.fulfillment_status || 'unfulfilled' }))),
    T('search_products', 'Products whose title contains words (latest 250 scanned). Argument: query.', { query: S }, ['query'], async (def, tok, a) => {
      const q = words(a.query, 100).toLowerCase();
      return ((await call(def, tok, `${shopBase(cred(tok))}/products.json?limit=250&fields=id,title,status,vendor,product_type,variants`)).products || [])
        .filter((p) => !q || String(p.title).toLowerCase().includes(q)).slice(0, 25)
        .map((p) => ({ id: p.id, title: p.title, status: p.status, vendor: p.vendor, type: p.product_type, variants: (p.variants || []).slice(0, 10).map((v) => ({ title: v.title, price: v.price, sku: v.sku, inventory: v.inventory_quantity })) }));
    }),
  ],

  dropbox: [
    T('search_files', 'Search your Dropbox by file name or contents. Argument: query.', { query: S }, ['query'], async (def, tok, a) =>
      ((await call(def, tok, `${apiBase(def, 'https://api.dropboxapi.com/2')}/files/search_v2`, { method: 'POST', body: { query: words(a.query, 200), options: { max_results: 15 } } })).matches || [])
        .map((m) => m.metadata?.metadata || {}).map((x) => ({ type: x['.tag'], name: x.name, path: x.path_display, size: x.size, modified: x.server_modified }))),
    T('list_folder', 'List a Dropbox folder. Argument: path (default the root, e.g. "/Projects").', { path: S }, [], async (def, tok, a) =>
      ((await call(def, tok, `${apiBase(def, 'https://api.dropboxapi.com/2')}/files/list_folder`, { method: 'POST', body: { path: dbxPath(a.path), limit: 100 } })).entries || [])
        .map((x) => ({ type: x['.tag'], name: x.name, path: x.path_display, size: x.size, modified: x.server_modified }))),
    T('read_file', 'Read a Dropbox text file (txt, md, csv, json, code…, up to 2 MB). Argument: path.', { path: S }, ['path'], async (def, tok, a) => {
      const path = dbxPath(a.path); if (!path) throw new HttpError(400, 'bad_argument', 'Give the path of a file.');
      const m = await call(def, tok, `${apiBase(def, 'https://api.dropboxapi.com/2')}/files/get_metadata`, { method: 'POST', body: { path } });
      if (m['.tag'] !== 'file' || !TEXT_EXT.test(m.name || '') || Number(m.size || 0) > 2_000_000) return { name: m.name, path: m.path_display, supported: false, note: 'Approx reads plain-text files up to 2 MB.' };
      return { name: m.name, path: m.path_display, text: await call(def, tok, `${apiBase(def, 'https://content.dropboxapi.com/2', 'CONTENT')}/files/download`, { method: 'POST', raw: true, headers: { 'dropbox-api-arg': dbxArg({ path }) } }) };
    }),
  ],
  box: [
    T('search', 'Search your Box files and folders. Argument: query.', { query: S }, ['query'], async (def, tok, a) =>
      ((await call(def, tok, `${apiBase(def, 'https://api.box.com/2.0')}/search?limit=15&fields=name,type,size,modified_at,path_collection&query=${enc(words(a.query, 200))}`)).entries || [])
        .map((x) => ({ id: x.id, type: x.type, name: x.name, size: x.size, modified: x.modified_at, folder: (x.path_collection?.entries || []).map((p) => p.name).join('/') }))),
    T('list_folder', 'List a Box folder. Argument: folder_id (default 0, the root).', { folder_id: S }, [], async (def, tok, a) =>
      ((await call(def, tok, `${apiBase(def, 'https://api.box.com/2.0')}/folders/${need(a.folder_id ?? '0', 'folder id', /^\d{1,20}$/)}/items?limit=100&fields=name,type,size,modified_at`)).entries || [])
        .map((x) => ({ id: x.id, type: x.type, name: x.name, size: x.size, modified: x.modified_at }))),
    T('read_file', 'Read a Box text file (txt, md, csv, json, code…, up to 2 MB). Argument: file_id.', { file_id: S }, ['file_id'], async (def, tok, a) => {
      const base = apiBase(def, 'https://api.box.com/2.0'); const id = need(a.file_id, 'file id', /^\d{1,20}$/);
      const m = await call(def, tok, `${base}/files/${id}?fields=name,size,extension`);
      if (!TEXT_EXT.test(m.name || '') || Number(m.size || 0) > 2_000_000) return { name: m.name, size: m.size, supported: false, note: 'Approx reads plain-text files up to 2 MB.' };
      return { name: m.name, size: m.size, text: await call(def, tok, `${base}/files/${id}/content`, { raw: true }) };
    }),
  ],
};

// Public, sign-in-free remote MCP servers offered as one-tap presets in "Add custom connector". Each is still checked
// with a real MCP handshake before it is saved, exactly like a server the person types in.
export const MCP_PRESETS = [
  { id: 'deepwiki', name: 'DeepWiki', url: 'https://mcp.deepwiki.com/mcp', description: 'Ask questions about public GitHub repositories (documentation generated from the code).', auth: 'none' },
  { id: 'context7', name: 'Context7', url: 'https://mcp.context7.com/mcp', description: 'Up-to-date documentation and code examples for programming libraries.', auth: 'none' },
  { id: 'huggingface', name: 'Hugging Face', url: 'https://huggingface.co/mcp', description: 'Search models, datasets, Spaces and papers on the Hugging Face Hub (a token is optional).', auth: 'optional_bearer' },
];

// Shared with the suite connectors (connectorsuites.js): provider bases and the tool helpers.
export { GOOGLE, MSFT, msScopes, T, S, need, words, isoOr, htmlText, idFromUrl, graph, msFile, msText };
