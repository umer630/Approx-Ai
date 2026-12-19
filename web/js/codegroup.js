// Code screen ⋮ menu → Group by. Pure (no DOM), so it is unit-tested in web/test/codegroup.test.mjs.
/** Group Code sessions for the ⋮ menu: Date (Today, Yesterday…), Status (Running, Waiting for you…), Folder (the
 *  repository / project, else the device), None. Order inside a group stays the server's (most recent first). */
export function groupSessions(list, by, stateOf = () => 'idle', today = new Date()) {
  if (by === 'none' || !by) return [[null, list]];
  const day = (ts) => { const d = new Date(ts); const t0 = new Date(today); t0.setHours(0, 0, 0, 0);
    const diff = Math.floor((t0 - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86_400_000);
    return diff <= 0 ? 'Today' : diff === 1 ? 'Yesterday' : diff < 7 ? 'Previous 7 days' : diff < 30 ? 'Previous 30 days' : 'Older'; };
  const key = by === 'date' ? (s) => day(s.last_activity || s.created_at)
    : by === 'status' ? (s) => ({ running: 'Running', waiting: 'Waiting for you', stopped: 'Stopped', archived: 'Archived', idle: 'Idle' })[stateOf(s)]
      : (s) => s.project?.name || s.device?.name || 'No folder';
  const order = by === 'status' ? ['Running', 'Waiting for you', 'Stopped', 'Idle', 'Archived'] : null;
  const m = new Map();
  for (const s of list) { const k = key(s); if (!m.has(k)) m.set(k, []); m.get(k).push(s); }
  const out = [...m.entries()];
  if (order) out.sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
  else if (by === 'folder') out.sort((a, b) => (a[0] === 'No folder') - (b[0] === 'No folder') || a[0].localeCompare(b[0]));
  return out;
}

