// Read-only configuration status for Plans A, B and C (and outgoing mail): for each environment variable a plan needs,
// only "configured" or "missing". Never a value, a length or any part of a secret. Changes nothing.
const has = (k) => !!(process.env[k] || '').trim();
const state = (k) => (has(k) ? 'configured' : 'missing');
const anyOf = (...ks) => (ks.some(has) ? 'configured' : 'missing');

export function featureConfigStatus() {
  const modelKey = anyOf('GAGA_API_KEY', 'GEMINI_API_KEY');
  const stt = anyOf('STT_KEY', 'GAGA_API_KEY', 'GEMINI_API_KEY');
  const tts = (process.env.VOICE_TTS || '').trim() === 'espeak' ? 'configured' : anyOf('TTS_KEY', 'GAGA_API_KEY', 'GEMINI_API_KEY');
  const plan = (vars, extra = {}) => ({ ready_on_server: Object.values(vars).every((v) => v === 'configured'), variables: vars, ...extra });
  return {
    plan_a_voice_rooms: plan({
      LIVEKIT_URL: state('LIVEKIT_URL'), LIVEKIT_API_KEY: state('LIVEKIT_API_KEY'), LIVEKIT_API_SECRET: state('LIVEKIT_API_SECRET'),
      VOICE_WORKER_KEY: state('VOICE_WORKER_KEY'), 'speech-to-text key (STT_KEY or GAGA_API_KEY or GEMINI_API_KEY)': stt,
      'voice key (TTS_KEY or GAGA_API_KEY or GEMINI_API_KEY)': tts,
    }, { livekit_url_is_wss: has('LIVEKIT_URL') ? /^wss:\/\//i.test(process.env.LIVEKIT_URL.trim()) : null,
      also_needs: 'the voice worker (services/voice-worker) running on an always-on host — not checkable from the server' }),
    plan_b_meet_agent: plan({ MEET_BOT_KEY: state('MEET_BOT_KEY') },
      { also_needs: 'the Meet agent worker (services/meet-agent) running on a machine you control — not checkable from the server' }),
    plan_c_panel_audio_bridge: plan({
      'model key (GAGA_API_KEY or GEMINI_API_KEY)': modelKey,
      'speech-to-text key (STT_KEY or GAGA_API_KEY or GEMINI_API_KEY)': stt,
      'voice key (TTS_KEY or GAGA_API_KEY or GEMINI_API_KEY)': tts,
    }),
    mail: plan({ MAIL_TRANSPORT: state('MAIL_TRANSPORT'), 'MAIL_SMTP_USER or APPROX_BOOTSTRAP_SUPERADMIN_EMAIL': anyOf('MAIL_SMTP_USER', 'APPROX_BOOTSTRAP_SUPERADMIN_EMAIL'),
      MAIL_SMTP_PASS: state('MAIL_SMTP_PASS') }),
  };
}
