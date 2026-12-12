// Person-to-person messages. Two Approx accounts share one conversation (one per pair). Both participants are stored in
// dm_participants, and every read and write checks that the signed-in person is one of them: anyone else gets "not found",
// so a conversation's existence is never revealed. A message is stored once and shown to both people. New messages
// reach the other person by polling (the app asks every few seconds), not push. client_id makes a resend idempotent.
import { one, all, run, now, tx, audit } from '../db.js';
import { readJson, sendJson, bad, notFound, newId, isEmail, str, clientIp } from '../http.js';
import { requireUser, requireVerified, rateLimit } from '../security.js';

const HOUR = 3600_000;

async function nameOf(uid) {
  const r = await one('SELECT u.email, p.display_name FROM users u LEFT JOIN profiles p ON p.user_id = u.id WHERE u.id = ?', uid);
  return { name: r?.display_name || (r?.email || '').split('@')[0] || 'Approx user', email: r?.email || '' };
}

/** The conversation, only if `uid` takes part in it. */
async function memberConversation(uid, id) {
  const c = await one(`SELECT c.*, p.last_read_at FROM dm_conversations c JOIN dm_participants p ON p.conversation_id = c.id AND p.user_id = ?
    WHERE c.id = ?`, uid, String(id));
  if (!c) throw notFound('Conversation not found');
  return c;
}

async function conversationView(uid, c) {
  const other = await one('SELECT user_id FROM dm_participants WHERE conversation_id = ? AND user_id != ?', c.id, uid);
  const last = await one('SELECT sender_id, content, created_at FROM dm_messages WHERE conversation_id = ? ORDER BY created_at DESC, id DESC LIMIT 1', c.id);
  const unread = await one('SELECT COUNT(*) n FROM dm_messages WHERE conversation_id = ? AND sender_id != ? AND created_at > ?', c.id, uid, c.last_read_at || 0);
  return { id: c.id, with: other ? { id: other.user_id, ...(await nameOf(other.user_id)) } : null,
    last_message: last ? { from_me: last.sender_id === uid, preview: last.content.slice(0, 140), created_at: last.created_at } : null,
    unread: Number(unread?.n || 0), last_message_at: c.last_message_at || c.created_at };
}

const msgView = (uid, m) => ({ id: m.id, from_me: m.sender_id === uid, sender_id: m.sender_id, content: m.content, client_id: m.client_id, created_at: m.created_at });

export function registerDmRoutes(r) {
  r.get('/api/dm/conversations', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const rows = await all(`SELECT c.*, p.last_read_at FROM dm_conversations c JOIN dm_participants p ON p.conversation_id = c.id AND p.user_id = ?
      ORDER BY COALESCE(c.last_message_at, c.created_at) DESC LIMIT 200`, u.id);
    sendJson(res, 200, { conversations: await Promise.all(rows.map((c) => conversationView(u.id, c))) });
  });

  r.get('/api/dm/unread', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const n = await one(`SELECT COUNT(*) n FROM dm_messages m JOIN dm_participants p ON p.conversation_id = m.conversation_id AND p.user_id = ?
      WHERE m.sender_id != ? AND m.created_at > p.last_read_at`, u.id, u.id);
    sendJson(res, 200, { unread: Number(n?.n || 0) });
  });

  // Start (or reopen) the conversation with another person, found by their exact account email.
  r.post('/api/dm/conversations', async (req, res, ctx) => {
    const u = requireUser(ctx); requireVerified(u);
    await rateLimit(`dm-start:${u.id}`, 30, HOUR);
    const b = await readJson(req);
    const email = str(b.email, 'email', { max: 254 }).toLowerCase();
    if (!isEmail(email)) throw bad('Enter a valid email address.');
    if (email === String(u.email).toLowerCase()) throw bad('You can’t start a conversation with yourself.');
    const target = await one("SELECT id FROM users WHERE email = ? AND status = 'active'", email);
    if (!target) throw notFound('No Approx AI account uses that email address.');
    const pair = [u.id, target.id].sort().join('|');
    let c = await one('SELECT * FROM dm_conversations WHERE pair_key = ?', pair);
    if (!c) {
      const id = newId('dmc_'); const t = now();
      await tx(async () => {
        await run('INSERT OR IGNORE INTO dm_conversations (id, pair_key, created_by, created_at) VALUES (?,?,?,?)', id, pair, u.id, t);
        const cur = await one('SELECT id FROM dm_conversations WHERE pair_key = ?', pair);
        for (const uid of [u.id, target.id]) await run('INSERT OR IGNORE INTO dm_participants (conversation_id, user_id, joined_at) VALUES (?,?,?)', cur.id, uid, t);
      });
      c = await one('SELECT * FROM dm_conversations WHERE pair_key = ?', pair);
      await audit(u.id, u.id, 'dm.conversation_started', c.id, clientIp(req));
    }
    sendJson(res, 200, { conversation: await conversationView(u.id, await memberConversation(u.id, c.id)) });
  });

  // Messages, oldest first. ?after=<ms> returns only newer ones (polling). Reading marks the conversation read.
  r.get('/api/dm/conversations/:id/messages', async (req, res, ctx, p, url) => {
    const u = requireUser(ctx);
    const c = await memberConversation(u.id, p.id);
    const after = Number(url.searchParams.get('after') || 0) || 0;
    const rows = after
      ? await all('SELECT * FROM dm_messages WHERE conversation_id = ? AND created_at > ? ORDER BY created_at, id LIMIT 200', c.id, after)
      : (await all('SELECT * FROM dm_messages WHERE conversation_id = ? ORDER BY created_at DESC, id DESC LIMIT 200', c.id)).reverse();
    await run('UPDATE dm_participants SET last_read_at = ? WHERE conversation_id = ? AND user_id = ?', now(), c.id, u.id);
    sendJson(res, 200, { conversation: await conversationView(u.id, { ...c, last_read_at: now() }), messages: rows.map((m) => msgView(u.id, m)), now: now() });
  });

  r.post('/api/dm/conversations/:id/messages', async (req, res, ctx, p) => {
    const u = requireUser(ctx); requireVerified(u);
    const c = await memberConversation(u.id, p.id);
    await rateLimit(`dm-send:${u.id}`, 600, HOUR);
    const b = await readJson(req);
    const content = str(b.content, 'content', { min: 1, max: 4000 });
    const clientId = str(b.client_id ?? newId('cid_'), 'client_id', { min: 6, max: 64 });
    if (!/^[A-Za-z0-9_-]+$/.test(clientId)) throw bad('Invalid client_id');
    const dup = await one('SELECT * FROM dm_messages WHERE conversation_id = ? AND sender_id = ? AND client_id = ?', c.id, u.id, clientId);
    if (dup) return sendJson(res, 200, { message: msgView(u.id, dup), duplicate: true });   // a retry after a lost reply
    const id = newId('dmm_'); const t = now();
    await run('INSERT OR IGNORE INTO dm_messages (id, conversation_id, sender_id, content, client_id, created_at) VALUES (?,?,?,?,?,?)', id, c.id, u.id, content, clientId, t);
    await run('UPDATE dm_conversations SET last_message_at = ? WHERE id = ?', t, c.id);
    await run('UPDATE dm_participants SET last_read_at = ? WHERE conversation_id = ? AND user_id = ?', t, c.id, u.id);
    const m = await one('SELECT * FROM dm_messages WHERE conversation_id = ? AND sender_id = ? AND client_id = ?', c.id, u.id, clientId);
    sendJson(res, 201, { message: msgView(u.id, m) });
  });
}
