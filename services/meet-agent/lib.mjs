// Pure helpers for the Meet agent (unit tested in test/lib.test.mjs).

// Default page selectors. Google Meet's markup changes over time, so they rely on accessible names and roles and can be
// overridden with MEET_SELECTORS (a JSON object with the same keys).
export const SELECTORS = {
  nameInput: 'input[aria-label="Your name"]',
  micOff: 'button[aria-label^="Turn off microphone"], [role="button"][aria-label^="Turn off microphone"]',
  camOff: 'button[aria-label^="Turn off camera"], [role="button"][aria-label^="Turn off camera"]',
  join: 'button:has-text("Ask to join"), button:has-text("Join now")',
  inCall: 'button[aria-label="Leave call"]',
  leave: 'button[aria-label="Leave call"]',
  captionsOn: 'button[aria-label^="Turn on captions"]',
  captionsRegion: '[role="region"][aria-label="Captions"]',
  chatOpen: 'button[aria-label^="Chat with everyone"]',
  chatInput: 'textarea[aria-label^="Send a message"]',
  denied: 'text=/denied your request|can.t join this (video )?call|You.ve been removed|removed you from the (meeting|call)/i',
};

export function selectors(env = process.env) {
  if (!env.MEET_SELECTORS) return { ...SELECTORS };
  return { ...SELECTORS, ...JSON.parse(env.MEET_SELECTORS) };
}

/** Splits one caption block's text ("Speaker\ncaption…") into speaker and text. */
export function parseCaption(block) {
  const lines = String(block || '').split('\n').map((x) => x.trim()).filter(Boolean);
  if (lines.length < 2) return null;
  return { speaker: lines[0].slice(0, 80), text: lines.slice(1).join(' ').replace(/\s+/g, ' ').trim() };
}

/**
 * Turns the live caption blocks Meet keeps rewriting into finished lines. Meet grows the newest block while a person
 * talks; a block counts as finished once its text has not changed for `stableMs`, or once a newer block exists. Text
 * added to a block after it was sent is sent again as only the new part.
 */
export function createCaptionTracker({ stableMs = 1500 } = {}) {
  const seen = new Map();      // id → { speaker, text, changedAt, sentLen }
  return {
    /** blocks: [{ id, speaker, text }] in page order. Returns the finished lines to send now. */
    update(blocks, t = Date.now()) {
      const out = [];
      blocks.forEach((b, i) => {
        if (!b?.id || !b.text) return;
        const s = seen.get(b.id);
        if (!s) seen.set(b.id, { speaker: b.speaker, text: b.text, changedAt: t, sentLen: 0 });
        else if (s.text !== b.text) { s.text = b.text; s.speaker = b.speaker; s.changedAt = t; if (!b.text.startsWith(s.sentText || '')) s.sentLen = 0; }
      });
      const latest = blocks.length ? blocks[blocks.length - 1].id : null;
      for (const [id, s] of seen) {
        const pending = s.text.slice(s.sentLen).trim();
        if (!pending) continue;
        if (id !== latest || t - s.changedAt >= stableMs) {
          out.push({ speaker: s.speaker, text: pending });
          s.sentLen = s.text.length; s.sentText = s.text;
        }
      }
      // Forget blocks Meet removed, once fully sent.
      const live = new Set(blocks.map((b) => b.id));
      for (const [id, s] of seen) if (!live.has(id) && s.sentLen >= s.text.length) seen.delete(id);
      return out;
    },
  };
}

/** One agent reply as Meet chat messages: "Name: text", split at sentence boundaries under the chat length limit. */
export function chatLines(agentName, text, max = 480) {
  const full = `${agentName}: ${String(text || '').replace(/\s+/g, ' ').trim()}`;
  if (full.length <= max) return [full];
  const parts = full.match(/[^.!?]+[.!?]+\s*|[^.!?]+$/g) || [full];
  const out = []; let cur = '';
  for (const p of parts) {
    if ((cur + p).length > max && cur) { out.push(cur.trim()); cur = ''; }
    if (p.length > max) { for (let i = 0; i < p.length; i += max) out.push(p.slice(i, i + max).trim()); continue; }
    cur += p;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Exponential backoff with a cap (ms). */
export const backoff = (attempt, base = 2000, cap = 60_000) => Math.min(cap, base * 2 ** Math.max(0, attempt));
