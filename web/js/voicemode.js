// Voice mode: a hands-free conversation with a round, breathing orb. Tap the voice button in an empty composer and
// Approx listens; when you stop talking it sends what you said, reads the answer aloud and listens again.
// It uses the composer's own recorder (real microphone, real transcription) and the device voice for the answer, so
// nothing here invents text, levels or speech: the orb grows only with the real microphone level.
import { h, icon } from './ui.js';

let open = null;   // the one voice-mode overlay, if showing

/**
 * @param {{ mic: HTMLElement, isStreaming: () => boolean, stopReply: () => void }} deps
 *   mic: the composer's microphone button (startVoiceTurn / finishTurn / cancelTurn / voicePhase)
 * Reference voice screen: "Let's talk, <name>", the model at the top (tap to change), and three controls at the
 * bottom: microphone (pause / resume listening), speaker (read answers aloud or not) and close.
 * @param {{ name?: string, models?: {id: string, name: string, usable: boolean}[], model?: string,
 *           onModel?: (id: string) => void, speaker?: boolean, onSpeaker?: (on: boolean) => void }} deps
 */
export function openVoiceMode({ mic, isStreaming, stopReply, name = '', models = [], model = 'auto', onModel, speaker = true, onSpeaker }) {
  if (open || !mic?.startVoiceTurn) return;
  let muted = false; let ended = false; let raf = 0; let last = '';
  const orb = h('button', { class: 'vm-orb', type: 'button', 'aria-label': 'Talk' }, h('span', { class: 'vm-core' }));
  const status = h('p', { class: 'vm-status', 'aria-live': 'polite' }, 'Starting…');
  const hint = h('p', { class: 'vm-hint' }, '');
  const muteBtn = h('button', { class: 'round vm-mute', type: 'button', 'aria-label': 'Pause listening', 'aria-pressed': 'false' }, icon('mic'));
  const endBtn = h('button', { class: 'round vm-end', type: 'button', 'aria-label': 'End voice mode' }, icon('close'));
  let speakerOn = speaker !== false;
  const spkBtn = h('button', { class: 'round vm-speaker', type: 'button' });
  const syncSpk = () => { spkBtn.classList.toggle('off', !speakerOn); spkBtn.setAttribute('aria-pressed', String(speakerOn)); spkBtn.setAttribute('aria-label', speakerOn ? 'Turn off reading answers aloud' : 'Read answers aloud');
    spkBtn.title = speakerOn ? 'Answers are read aloud' : 'Answers are shown, not read aloud'; spkBtn.replaceChildren(icon(speakerOn ? 'speaker' : 'speakeroff')); };
  syncSpk();
  spkBtn.addEventListener('click', () => { speakerOn = !speakerOn; syncSpk(); if (!speakerOn && 'speechSynthesis' in window && speechSynthesis.speaking) { speechSynthesis.cancel(); window.dispatchEvent(new CustomEvent('approx:spoken')); } onSpeaker?.(speakerOn); });
  // Model at the top (reference: the model chip above the title). Only models the server lists as usable are offered.
  const label = () => (models.find((m) => m.id === model)?.name) || 'Auto';
  const modelBtn = h('button', { class: 'vm-model', type: 'button', 'aria-haspopup': 'listbox', 'aria-expanded': 'false' }, h('span', { class: 'vm-model-t' }, label()), icon('chevron'));
  const modelList = h('div', { class: 'vm-model-list hidden', role: 'listbox', 'aria-label': 'Model' });
  const drawModels = () => modelList.replaceChildren(...[{ id: 'auto', name: 'Auto', usable: true }, ...models].map((m) => h('button', { class: 'vm-model-opt', type: 'button', role: 'option',
    'aria-selected': String(m.id === model), disabled: !m.usable, onclick: () => { model = m.id; onModel?.(m.id); modelBtn.firstChild.textContent = label(); toggleModels(false); } },
    h('span', { class: 'grow' }, m.name), m.id === model ? icon('check') : null)));
  const toggleModels = (show = modelList.classList.contains('hidden')) => { if (show) drawModels(); modelList.classList.toggle('hidden', !show); modelBtn.setAttribute('aria-expanded', String(show)); };
  modelBtn.addEventListener('click', () => toggleModels());
  const title = h('h2', { class: 'vm-hello' }, name ? `Let’s talk, ${name}` : 'Let’s talk');
  const box = h('div', { class: 'vmode', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Voice mode' },
    h('div', { class: 'vm-top' }, h('div', { class: 'vm-model-wrap' }, modelBtn, modelList)),
    h('div', { class: 'vm-stage' }, title, orb, status, hint),
    h('div', { class: 'vm-controls' }, muteBtn, spkBtn, endBtn));

  const phase = () => {
    const p = mic.voicePhase?.() || 'idle';
    if (p === 'recording') return 'listening';
    if (p === 'transcribing') return 'transcribing';
    if (p === 'error') return 'error';
    if (isStreaming()) return 'thinking';
    if ('speechSynthesis' in window && speechSynthesis.speaking) return 'speaking';
    return 'idle';
  };
  const TEXT = { listening: 'Listening…', transcribing: 'Got it…', thinking: 'Thinking…', speaking: 'Speaking… tap to interrupt', error: 'Something went wrong. Tap the orb to try again.' };
  const listen = () => { if (!ended && !muted && phase() === 'idle') mic.startVoiceTurn(); };

  function frame() {
    raf = requestAnimationFrame(frame);
    const p = phase();
    if (p !== last) {
      last = p; box.dataset.phase = p;
      status.textContent = p === 'idle' ? (muted ? 'Paused. Tap the orb to talk.' : 'Tap the orb to talk') : TEXT[p];
      hint.textContent = p === 'listening' ? 'Stop talking and I’ll answer.' : '';
      orb.setAttribute('aria-label', p === 'listening' ? 'Send now' : p === 'speaking' ? 'Interrupt' : 'Talk');
    }
    // The orb follows the real microphone level only (the recorder's analyser); otherwise it rests.
    const lv = p === 'listening' ? Number(document.querySelector('.composer .rec-wave')?.dataset.level || 0) : 0;
    orb.style.setProperty('--vm-level', String(Math.min(1, Math.pow(lv * 6, 0.7)).toFixed(3)));
  }
  orb.addEventListener('click', () => {
    const p = phase();
    if (p === 'listening') mic.finishTurn();
    else if (p === 'speaking') { speechSynthesis.cancel(); muted = false; setTimeout(listen, 150); }
    else if (p === 'thinking') { stopReply(); }
    else if (p === 'idle' || p === 'error') { mic.cancelTurn?.(); muted = false; syncMute(); setTimeout(listen, 50); }
  });
  const syncMute = () => { muteBtn.classList.toggle('on', muted); muteBtn.setAttribute('aria-pressed', String(muted)); muteBtn.replaceChildren(icon(muted ? 'micoff' : 'mic')); muteBtn.setAttribute('aria-label', muted ? 'Resume listening' : 'Pause listening'); };
  muteBtn.addEventListener('click', () => {
    muted = !muted; syncMute();
    if (muted && phase() === 'listening') mic.cancelTurn();
    if (!muted) listen();
  });
  // After the answer has been read aloud, listen again.
  const onSpoken = () => { if (!ended) setTimeout(listen, 350); };
  window.addEventListener('approx:spoken', onSpoken);
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
  document.addEventListener('keydown', onKey);
  function close() {
    if (ended) return;
    ended = true; open = null; cancelAnimationFrame(raf);
    window.removeEventListener('approx:spoken', onSpoken); document.removeEventListener('keydown', onKey);
    mic.cancelTurn?.();
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    box.classList.add('closing'); setTimeout(() => box.remove(), 180);
  }
  endBtn.addEventListener('click', close);
  document.body.append(box);
  open = { close };
  raf = requestAnimationFrame(frame);
  endBtn.focus({ preventScroll: true });
  listen();
  return open;
}

export const voiceModeOpen = () => !!open;
export const closeVoiceMode = () => open?.close();
