// Approx Code → New session (#/code/new). The assistant character and a fresh tagline sit on top. Below them is a compact setup:
// environment and repository · branch chips, an optional title, an optional file, and Start Session.
//
// Everything shown is real:
//   * repositories are the person's Approx Code repositories (GitHub ones only through a connected GitHub account);
//   * branches come from the repository;
//   * environments are the built-in Default plus the ones the person created;
//   * Start Session creates the session on the server (POST /api/work-sessions) and opens its workspace.
// Nothing is created when a step fails: the error is shown and the form stays as it was.
import { api } from './api.js';
import { h, icon, toast, sheet, promptDialog, confirmDialog, fmtBytes } from './ui.js';
import { go, setMain, setHeaderTitle, setHeaderBack, setHeaderActions } from './app.js';
import { pickTagline } from './mascot.js';
import { characterAvatar, characterEvent } from './character.js';

const NET = { none: 'No network', limited: 'Limited', full: 'Full network' };
const netLine = (e) => (e.network === 'limited' ? `Limited · ${e.allowed_domains.length ? `${e.allowed_domains.length} domain${e.allowed_domains.length === 1 ? '' : 's'}` : 'package registries only'}` : NET[e.network]);
const domainSummary = (e) => (e.network === 'full' ? 'Any domain' : e.network === 'none' ? 'Nothing' : e.allowed_domains.length ? e.allowed_domains.slice(0, 3).join(', ') + (e.allowed_domains.length > 3 ? ` +${e.allowed_domains.length - 3}` : '') : 'No extra domains');
const errText = (e) => (e?.body?.error?.errors?.length ? e.body.error.errors : [e?.message || 'Something went wrong.']);
const ACCEPT = '.txt,.md,.pdf,.json,.csv,.yaml,.yml,.toml,.xml,.html,.css,.js,.mjs,.cjs,.ts,.tsx,.jsx,.py,.java,.kt,.go,.rs,.rb,.php,.c,.h,.cpp,.cs,.swift,.sh,.sql,.ini,.env.example,.docx,.xlsx,.pptx,.png,.jpg,.jpeg,.webp';

export async function newCodeSession() {
  setHeaderTitle('New session'); setHeaderBack('#/w/code'); setHeaderActions();
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  // The person's assistant character, following real events only (no random idle drift).
  const bot = characterAvatar({ size: 112, label: true });
  const tagline = h('p', { class: 'ns-tagline' }, pickTagline());
  const envChip = h('button', { class: 'ns-chip', type: 'button', 'aria-haspopup': 'dialog' }, icon('cloud'), h('span', { class: 'ns-chip-t' }, 'Default'));
  const repoChip = h('button', { class: 'ns-chip ns-repo', type: 'button', 'aria-haspopup': 'menu' }, icon('code'), h('span', { class: 'ns-chip-t' }, 'Loading repositories…'));
  const title = h('input', { class: 'ns-input', type: 'text', maxlength: '120', placeholder: 'Name your session (optional)', 'aria-label': 'Session title (optional)', autocomplete: 'off' });
  if (params.get('title')) title.value = params.get('title').slice(0, 120);
  const fileInput = h('input', { type: 'file', class: 'hidden', accept: ACCEPT, 'aria-label': 'Attach a file' });
  const attach = h('div', { class: 'ns-attach' });
  const note = h('p', { class: 'ns-note' });
  const msg = h('div', { class: 'ns-msg', role: 'alert' });
  const start = h('button', { class: 'btn primary ns-start', type: 'button', disabled: true }, icon('play2'), h('span', {}, 'Start Session'));
  setMain(h('div', { class: 'page ns-page' },
    h('section', { class: 'ns-hero' }, bot, tagline),
    h('section', { class: 'ns-card', 'aria-label': 'Session setup' },
      h('div', { class: 'ns-chips' }, envChip, repoChip),
      title, attach, fileInput, note, msg),
    h('div', { class: 'ns-foot' }, start)));

  const st = { projects: [], envs: [], presets: [], runner: null, enforcement: '', project: null, branch: null, env: 'default', file: null, busy: false };
  const drawAttach = () => attach.replaceChildren(st.file
    ? h('span', { class: 'ns-file' }, icon('file'), h('span', { class: 'ns-file-n' }, st.file.name), h('span', { class: 'ns-file-s' }, fmtBytes(st.file.size)),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': `Remove ${st.file.name}`, onclick: () => { st.file = null; fileInput.value = ''; drawAttach(); } }, icon('close')))
    : h('button', { class: 'ns-attach-btn', type: 'button', onclick: () => fileInput.click() }, icon('plus'), 'Attach a file (optional)'));
  fileInput.addEventListener('change', () => {
    const f = fileInput.files[0]; if (!f) return;
    if (f.size > 25 * 1024 * 1024) { toast('Files up to 25 MB'); fileInput.value = ''; return; }
    st.file = f; drawAttach();
  });
  const draw = () => {
    const env = st.envs.find((e) => e.id === st.env) || st.envs[0];
    envChip.querySelector('.ns-chip-t').textContent = env ? env.name : 'Default';
    envChip.setAttribute('aria-label', `Environment: ${env?.name || 'Default'} — change`);
    const p = st.projects.find((x) => x.id === st.project);
    repoChip.querySelector('.ns-chip-t').textContent = p ? `${p.name} · ${st.branch || p.current_branch || 'main'}` : st.projects.length ? 'Choose a repository' : 'Add a repository';
    repoChip.setAttribute('aria-label', p ? `Repository ${p.name}, branch ${st.branch} — change` : 'Choose a repository');
    note.replaceChildren(icon('info'), h('span', {}, env ? `${env.name}: ${netLine(env)}${env.package_managers ? ' · package managers on' : ' · package managers off'}${env.has_setup_script ? ' · setup script' : ''}. ${st.runner?.summary || ''}` : ''));
    start.disabled = st.busy || !p;
  };
  drawAttach();

  try {
    const [o, e] = await Promise.all([api('/api/workspaces/code'), api('/api/code/environments')]);
    st.projects = o.projects; st.envs = e.environments; st.presets = e.presets; st.runner = e.runner; st.enforcement = e.enforcement;
    const pre = params.get('project');
    const p = st.projects.find((x) => x.id === pre) || st.projects[0];
    if (p) { st.project = p.id; st.branch = p.current_branch || 'main'; }
    let last = null; try { last = localStorage.getItem('approx.lastEnv'); } catch { /* storage blocked */ }
    if (last && st.envs.some((x) => x.id === last)) st.env = last;
    draw();
  } catch (err) { msg.replaceChildren(h('div', { class: 'alert error' }, errText(err).join(' '), ' ', h('button', { class: 'btn small', onclick: () => newCodeSession() }, 'Try again'))); return; }

  // ------------------------------------------------------------ repository + branch
  repoChip.addEventListener('click', () => {
    if (!st.projects.length || !st.project) return repoSheet();
    sheet('Repository', (s, close) => s.append(h('div', { class: 'list ns-menu' },
      h('button', { class: 'list-item', onclick: () => { close(); repoSheet(); } }, icon('folder'), h('span', { class: 'grow' }, 'Change repository')),
      h('button', { class: 'list-item', onclick: () => { close(); branchSheet(); } }, icon('branch'), h('span', { class: 'grow' }, 'Change branch')))));
  });
  function selectProject(p) { st.project = p.id; st.branch = p.current_branch || 'main'; draw(); }
  function repoSheet() {
    sheet('Choose a repository', (s, close) => {
      const gh = h('div', { class: 'ns-gh' }, h('p', { class: 'muted small' }, 'Checking your GitHub connection…'));
      const list = h('div', { class: 'list' }, ...(st.projects.length ? st.projects.map((p) => h('button', { class: 'list-item', 'aria-checked': String(p.id === st.project), onclick: () => { selectProject(p); close(); } },
        icon('code'), h('div', { class: 'grow' }, h('div', { class: 'title' }, p.name), h('div', { class: 'sub' }, `${p.current_branch || 'main'} · ${p.session_count} session${p.session_count === 1 ? '' : 's'}`)),
        p.id === st.project ? icon('check') : null)) : [h('p', { class: 'muted small' }, 'No repositories yet.')]));
      s.append(h('h3', {}, 'Your Approx repositories'), list,
        h('button', { class: 'btn block', onclick: async () => {
          const name = await promptDialog('New repository', 'Name'); if (!name) return;
          try { const r = await api('/api/workspaces/code/projects', { method: 'POST', body: { name } }); const p = { ...r.project, session_count: 0 }; st.projects.unshift(p); selectProject(p); close(); toast(`Created ${p.name}`); }
          catch (err) { toast(err.message); }
        } }, icon('plus'), 'New empty repository'),
        h('h3', {}, 'From GitHub'), gh);
      githubSection(gh, close);
    });
  }
  async function githubSection(box, closeParent) {
    let r;
    try { r = await api('/api/code/github/repos'); } catch (err) { box.replaceChildren(h('div', { class: 'alert error' }, err.message)); return; }
    if (r.status === 'setup_required') return box.replaceChildren(h('p', { class: 'muted small' }, 'GitHub is not set up on this server yet, so GitHub repositories can’t be listed. ', h('a', { href: '#/settings/connector?id=github' }, 'What’s needed')));
    if (r.status === 'not_connected') return box.replaceChildren(h('p', { class: 'muted small' }, 'Connect your GitHub account to import a repository.'), h('a', { class: 'btn small', href: '#/settings/connector?id=github' }, icon('link'), 'Connect GitHub'));
    if (r.status === 'error') return box.replaceChildren(h('div', { class: 'alert error' }, 'GitHub no longer accepts the saved sign-in. ', h('a', { href: '#/settings/connector?id=github' }, 'Reconnect GitHub')));
    const q = h('input', { class: 'input', type: 'search', placeholder: `Search ${r.account || 'your'} repositories`, 'aria-label': 'Search GitHub repositories' });
    const out = h('div', { class: 'list' });
    const paint = (repos) => out.replaceChildren(...(repos.length ? repos.map((x) => h('div', { class: 'list-item static' }, icon('globe'),
      h('div', { class: 'grow' }, h('div', { class: 'title' }, x.full_name), h('div', { class: 'sub' }, `${x.private ? 'Private' : 'Public'} · ${x.default_branch}${x.description ? ` · ${x.description.slice(0, 60)}` : ''}`)),
      h('button', { class: 'btn small', onclick: (e) => importRepo(x, e.currentTarget, closeParent) }, 'Import'))) : [h('p', { class: 'muted small' }, 'No repository matches.')]));
    paint(r.repos);
    let t; q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(async () => { try { paint((await api(`/api/code/github/repos?q=${encodeURIComponent(q.value.trim())}`)).repos); } catch (err) { out.replaceChildren(h('div', { class: 'alert error' }, err.message)); } }, 300); });
    box.replaceChildren(h('p', { class: 'muted small' }, `Connected as ${r.account || 'your GitHub account'}. Importing copies the branch’s text files into a new Approx repository (its first commit).`), q, out);
  }
  async function importRepo(x, btn, closeParent) {
    btn.disabled = true; btn.textContent = 'Importing…'; characterEvent('tool:start');
    try {
      const r = await api('/api/code/import/github', { method: 'POST', body: { repo: x.full_name, branch: x.default_branch } });
      const p = { ...r.project, session_count: 0 }; st.projects.unshift(p); selectProject(p); closeParent();
      toast(`Imported ${r.imported} file${r.imported === 1 ? '' : 's'}${r.skipped ? ` · ${r.skipped} skipped (binary or large)` : ''}`, 5000);
      characterEvent('task:completed');
    } catch (err) { characterEvent('task:failed'); toast(err.message, 5000); btn.disabled = false; btn.textContent = 'Import'; }
  }
  function branchSheet() {
    const p = st.projects.find((x) => x.id === st.project); if (!p) return;
    sheet(`Branch · ${p.name}`, async (s, close) => {
      const box = h('div', { class: 'list' }, h('p', { class: 'muted small' }, 'Loading branches…')); s.append(box);
      try {
        const r = await api(`/api/code/${p.id}/branches`);
        box.replaceChildren(...r.branches.map((b) => h('button', { class: 'list-item', 'aria-checked': String(b.name === st.branch), onclick: () => { st.branch = b.name; draw(); close(); } },
          icon('branch'), h('div', { class: 'grow' }, h('div', { class: 'title' }, b.name), h('div', { class: 'sub' }, b.name === r.current ? 'Checked out now' : b.head_commit_id ? 'Has commits' : 'No commits yet')),
          b.name === st.branch ? icon('check') : null)));
        s.append(h('p', { class: 'muted small' }, 'Starting on another branch switches the repository to it; uncommitted changes must be committed first.'));
      } catch (err) { box.replaceChildren(h('div', { class: 'alert error' }, err.message)); }
    });
  }

  // ------------------------------------------------------------ environments
  envChip.addEventListener('click', envSheet);
  function envSheet() {
    sheet('Select environment', (s, close) => {
      const row = (e) => h('div', { class: `ns-env${e.id === st.env ? ' on' : ''}` },
        h('button', { class: 'ns-env-main', type: 'button', 'aria-pressed': String(e.id === st.env), onclick: () => { st.env = e.id; try { localStorage.setItem('approx.lastEnv', e.id); } catch { /* ignore */ } draw(); close(); } },
          icon('cloud'), h('div', { class: 'grow' }, h('div', { class: 'title' }, e.name, e.builtin ? h('span', { class: 'ns-tag' }, 'Built in') : null),
            h('div', { class: 'sub' }, `${e.type} · ${netLine(e)}`), h('div', { class: 'sub' }, `Domains: ${domainSummary(e)} · Package managers ${e.package_managers ? 'on' : 'off'}${e.builtin ? '' : e.has_setup_script ? ' · Setup script' : ''}`),
            h('div', { class: 'sub ns-ok' }, icon('check'), 'Ready')),
          e.id === st.env ? h('span', { class: 'ns-sel' }, icon('check')) : null),
        e.builtin ? null : h('button', { class: 'icon-btn', type: 'button', 'aria-label': `Delete ${e.name}`, onclick: async () => {
          if (!(await confirmDialog(`Delete ${e.name}?`, 'Sessions using it switch to Default. This cannot be undone.', 'Delete', true))) return;
          try { await api(`/api/code/environments/${e.id}`, { method: 'DELETE' }); st.envs = st.envs.filter((x) => x.id !== e.id); if (st.env === e.id) st.env = 'default'; draw(); close(); envSheet(); toast(`Deleted ${e.name}`); } catch (err) { toast(err.message); }
        } }, icon('trash')));
      const presets = st.presets.filter((p) => !p.exists);
      s.append(h('p', { class: 'muted small ns-sub' }, 'Choose where and under which rules this session’s commands run.'),
        h('div', { class: 'ns-envs' }, st.envs.map(row)),
        presets.length ? h('h3', {}, 'Quick add') : null,
        presets.length ? h('div', { class: 'ns-presets' }, presets.map((p) => h('button', { class: 'ns-preset', type: 'button', onclick: () => { close(); createEnvSheet(p); } },
          h('b', {}, p.name), h('span', {}, p.description)))) : null,
        h('p', { class: 'muted small' }, st.runner?.summary || ''), h('p', { class: 'muted small' }, st.enforcement),
        h('button', { class: 'btn primary block ns-create-env', type: 'button', onclick: () => { close(); createEnvSheet(null); } }, icon('plus'), 'Create environment'));
    });
  }
  function createEnvSheet(preset) {
    sheet('Create a new environment', (s, close) => {
      let network = preset?.network || 'limited';
      const name = h('input', { class: 'input', maxlength: '40', placeholder: 'e.g. Approx-AI', value: preset?.name || '', 'aria-label': 'Environment name' });
      const seg = h('div', { class: 'ns-seg', role: 'radiogroup', 'aria-label': 'Network access' });
      const netHelp = h('p', { class: 'muted small' });
      const domains = h('textarea', { class: 'input ns-domains', rows: '4', spellcheck: 'false', placeholder: 'example.com\n*.githubusercontent.com', 'aria-label': 'Allowed domains' });
      domains.value = (preset?.allowed_domains || []).join('\n');
      const pm = h('input', { type: 'checkbox', checked: preset ? preset.package_managers : true, 'aria-label': 'Allow package managers' });
      const confirmFull = h('input', { type: 'checkbox', 'aria-label': 'I understand that commands can reach any site' });
      const fullBox = h('label', { class: 'ns-confirm hidden' }, confirmFull, ' I understand that commands in this environment can reach any site on the internet.');
      const script = h('textarea', { class: 'input ns-script', rows: '4', spellcheck: 'false', placeholder: '# runs once per session on your device, before the first command\nnpm ci', 'aria-label': 'Setup script' });
      const scriptFile = h('input', { type: 'file', class: 'hidden', accept: '.sh,.bash,.txt,text/plain', 'aria-label': 'Choose setup script file' });
      scriptFile.addEventListener('change', async () => { const f = scriptFile.files[0]; if (!f) return; if (f.size > 16_000) { toast('Setup scripts up to 16 KB'); return; } script.value = await f.text(); });
      const errs = h('div', { role: 'alert' });
      const HELP = { none: 'Commands cannot reach the internet at all (package installs fail too).', limited: 'Commands can reach only the domains below, plus package registries when package managers are allowed.', full: 'Commands can reach any site. Use only for code you trust.' };
      const paintNet = () => {
        seg.replaceChildren(...['none', 'limited', 'full'].map((n) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(n === network), class: 'ns-seg-b', onclick: () => { network = n; paintNet(); } }, n === 'none' ? 'None' : n === 'limited' ? 'Limited' : 'Full')));
        netHelp.textContent = HELP[network];
        domains.disabled = network !== 'limited'; fullBox.classList.toggle('hidden', network !== 'full');
      };
      paintNet();
      const create = h('button', { class: 'btn primary block', type: 'button', onclick: async () => {
        create.disabled = true; create.textContent = 'Checking…'; errs.replaceChildren();
        try {
          const r = await api('/api/code/environments', { method: 'POST', body: { name: name.value, network, allowed_domains: network === 'limited' ? domains.value : '', package_managers: pm.checked, setup_script: script.value, preset: preset?.id ?? null, confirm_full: network === 'full' ? confirmFull.checked : undefined } });
          st.envs.push({ ...r.environment, has_setup_script: !!r.environment.setup_script.trim() }); st.env = r.environment.id;
          st.presets = st.presets.map((p) => (p.id === preset?.id ? { ...p, exists: true } : p));
          try { localStorage.setItem('approx.lastEnv', st.env); } catch { /* ignore */ }
          draw(); close(); toast(`Created ${r.environment.name}`); characterEvent('task:completed');
        } catch (err) { errs.replaceChildren(h('div', { class: 'alert error' }, h('ul', { class: 'ns-errs' }, errText(err).map((x) => h('li', {}, x))))); create.disabled = false; create.textContent = 'Create'; }
      } }, 'Create');
      s.append(h('p', { class: 'muted small ns-sub' }, preset ? `${preset.type}. ${preset.description}` : 'An environment is a saved set of rules for the commands a session runs.'),
        h('div', { class: 'field' }, h('label', {}, 'Name'), name),
        h('div', { class: 'field' }, h('label', {}, 'Network access'), seg, netHelp),
        h('div', { class: 'field' }, h('label', {}, 'Allowed domains'), domains, h('p', { class: 'muted small' }, 'One domain per line, not full URLs. Use *.example.com to include subdomains (a leading *. is the only wildcard).')),
        fullBox,
        h('label', { class: 'ns-switch' }, h('span', { class: 'grow' }, h('b', {}, 'Allow package managers'), h('span', { class: 'muted small' }, 'npm, pip, cargo, go and others may download from their official registries.')), pm),
        h('div', { class: 'field' }, h('div', { class: 'row' }, h('label', { class: 'grow' }, 'Setup script'), h('button', { class: 'btn small', type: 'button', onclick: () => scriptFile.click() }, 'Choose file')), script, scriptFile,
          h('p', { class: 'muted small' }, 'Runs once per session on your device before the first command. If it fails, the command is not run.')),
        h('p', { class: 'muted small' }, st.enforcement), errs, create);
      name.focus();
    });
  }

  // ------------------------------------------------------------ start
  start.addEventListener('click', async () => {
    if (st.busy) return;
    const p = st.projects.find((x) => x.id === st.project);
    if (!p) { repoSheet(); return; }
    st.busy = true; draw(); msg.replaceChildren(); characterEvent('tool:start');
    const lbl = start.querySelector('span');
    try {
      let fileId;
      if (st.file) {
        lbl.textContent = 'Uploading file…';
        fileId = (await api('/api/files', { method: 'POST', raw: true, body: st.file, headers: { 'X-Filename': encodeURIComponent(st.file.name), 'Content-Type': 'application/octet-stream' } })).file.id;
      }
      lbl.textContent = 'Starting session…';
      const r = await api('/api/work-sessions', { method: 'POST', body: { workspace: 'code', title: title.value.trim() || undefined, project_id: p.id, branch: st.branch || undefined, file_id: fileId, environment_id: st.env } });
      characterEvent('task:completed'); lbl.textContent = 'Opening…';
      setTimeout(() => go(`#/s/${r.session.id}`), matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 650);
    } catch (err) {
      characterEvent('task:failed'); st.busy = false; lbl.textContent = 'Start Session'; draw();
      msg.replaceChildren(h('div', { class: 'alert error' }, errText(err).join(' ')));
    }
  });
}
