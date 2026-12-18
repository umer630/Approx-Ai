// Social content studio: write post drafts for several networks at once. Drafts only; Approx never posts.
import { api } from './api.js';
import { h, icon, toast } from './ui.js';
import { setHeaderTitle, setHeaderActions, setMain, go } from './app.js';

let meta = null;

function countLabel(p) { return `${p.length.toLocaleString()} / ${p.limit.toLocaleString()}`; }

function postCard(p) {
  const body = h('div', { class: 'social-text' }, p.text);
  const copy = h('button', { class: 'btn small', onclick: async () => {
    try { await navigator.clipboard.writeText(p.text); toast('Copied'); } catch { toast('Copy did not work in this browser. Select the text instead.'); }
  } }, icon('copy'), 'Copy');
  return h('article', { class: `social-card${p.over_limit ? ' over' : ''}` },
    h('header', { class: 'row' }, h('b', { class: 'grow' }, p.label + (p.variant > 1 ? ` · version ${p.variant}` : '')),
      h('span', { class: `small ${p.over_limit ? 'danger-text' : 'muted'}`, title: 'Characters, as the network counts them' }, countLabel(p))),
    body,
    p.over_limit ? h('p', { class: 'small danger-text' }, `This is ${p.length - p.limit} characters over ${p.label}'s limit. Shorten it before posting.`) : null,
    p.too_many_hashtags ? h('p', { class: 'small muted' }, 'More hashtags than this network usually rewards.') : null,
    p.alt_text ? h('p', { class: 'small' }, h('b', {}, 'Image alt text: '), p.alt_text) : null,
    p.script ? h('div', { class: 'small' }, h('b', {}, 'Video script idea'), h('div', { class: 'social-text' }, p.script)) : null,
    h('div', { class: 'row' }, copy));
}

export async function socialPage() {
  setHeaderTitle('Social posts');
  setHeaderActions();
  const results = h('div', { class: 'social-results' });
  const page = h('div', { class: 'page social' },
    h('div', { class: 'page-head' }, h('h1', {}, 'Social posts'),
      h('p', { class: 'muted' }, 'Describe what you want to share. Approx writes a draft for each network, checks the length, and saves them in Approx Doc. Nothing is posted for you.')),
    h('p', { class: 'muted' }, 'Loading…'), results);
  setMain(page);
  try { meta = meta || await api('/api/social/platforms'); } catch (e) { page.children[1].replaceWith(h('div', { class: 'alert error' }, e.message)); return; }

  const topic = h('textarea', { class: 'input', rows: 4, maxlength: 4000, placeholder: 'For example: we launched a new sidebar with sections and a cleaner layout. Invite people to try it.', 'aria-label': 'What do you want to post about?' });
  const picked = new Set(['x', 'linkedin']);
  const chips = h('div', { class: 'chip-row', role: 'group', 'aria-label': 'Networks' }, meta.platforms.map((p) => {
    const b = h('button', { type: 'button', class: `chip${picked.has(p.id) ? ' on' : ''}`, 'aria-pressed': String(picked.has(p.id)) }, p.label);
    b.onclick = () => { picked.has(p.id) ? picked.delete(p.id) : picked.add(p.id); b.classList.toggle('on', picked.has(p.id)); b.setAttribute('aria-pressed', String(picked.has(p.id))); };
    return b;
  }));
  const select = (label, options, value) => {
    const s = h('select', { class: 'input', 'aria-label': label }, options.map(([v, t]) => h('option', { value: v, ...(v === value ? { selected: 'selected' } : {}) }, t)));
    return [h('label', { class: 'small muted' }, label), s];
  };
  const [toneL, tone] = select('Tone', meta.tones.map((t) => [t, t[0].toUpperCase() + t.slice(1)]), 'friendly');
  const [langL, lang] = select('Language', meta.languages.map((l) => [l.id, l.label]), 'en');
  const [varL, variants] = select('Versions per network', [['1', '1'], ['2', '2'], ['3', '3']], '1');
  const cta = h('input', { class: 'input', maxlength: 200, placeholder: 'Optional call to action, e.g. "Try it at approx.ai"', 'aria-label': 'Call to action' });
  const go1 = h('button', { class: 'btn primary' }, icon('spark'), 'Write drafts');

  go1.onclick = async () => {
    if (topic.value.trim().length < 5) { toast('Write a few words about the post first'); topic.focus(); return; }
    if (!picked.size) { toast('Pick at least one network'); return; }
    go1.disabled = true; go1.lastChild.textContent = 'Writing…';
    results.replaceChildren(h('p', { class: 'muted' }, 'Writing drafts…'));
    try {
      const r = await api('/api/social/drafts', { method: 'POST', body: { topic: topic.value.trim(), platforms: [...picked], tone: tone.value, language: lang.value, variants: Number(variants.value), ...(cta.value.trim() ? { cta: cta.value.trim() } : {}) } });
      if (r.refused) { results.replaceChildren(h('div', { class: 'alert' }, r.message)); return; }
      results.replaceChildren(
        r.simulated ? h('div', { class: 'alert' }, 'These drafts came from the development simulator, not a real model.') : null,
        ...r.posts.map(postCard),
        r.missing?.length ? h('p', { class: 'small muted' }, `No draft came back for: ${r.missing.join(', ')}. Try again for those.`) : null,
        r.doc_id ? h('div', { class: 'row' }, h('span', { class: 'small muted grow' }, 'Saved in Approx Doc.'), h('button', { class: 'btn small', onclick: () => go(`#/docs/${r.doc_id}`) }, icon('doc'), 'Open document')) : null);
    } catch (e) { results.replaceChildren(h('div', { class: 'alert error' }, e.message)); }
    finally { go1.disabled = false; go1.lastChild.textContent = 'Write drafts'; }
  };

  page.children[1].replaceWith(h('div', { class: 'social-form' },
    topic, h('div', { class: 'small muted' }, 'Networks'), chips,
    h('div', { class: 'social-opts' }, h('div', {}, toneL, tone), h('div', {}, langL, lang), h('div', {}, varL, variants)),
    cta, h('div', { class: 'row' }, h('span', { class: 'small muted grow' }, meta.note), go1)));
}
