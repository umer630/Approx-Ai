package com.approxtech.ai;

import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;

import java.io.ByteArrayOutputStream;

/**
 * Records the microphone as 16 kHz mono 16-bit PCM on its own thread and hands back a WAV file for
 * /api/voice/transcribe. Nothing touches the main thread except the start/stop calls, which only flip flags.
 */
final class VoiceRecorder {
    static final int RATE = 16000;
    static final int MAX_MS = 100_000;               // the server accepts up to ~3.5 MB; 100 s of 16 kHz PCM is 3.2 MB
    private static final int MAX_BYTES = RATE * 2 * (MAX_MS / 1000);

    interface Listener { void limitReached(); }

    private AudioRecord rec;
    private Thread thread;
    private volatile boolean running;
    private volatile boolean paused;
    private volatile int peak;
    private volatile float level;                    // RMS of the newest 100 ms of microphone input, 0…1
    private final ByteArrayOutputStream pcm = new ByteArrayOutputStream(RATE * 2 * 10);

    /** Opens the microphone and starts recording. false: the microphone could not be opened (busy, missing, no permission). */
    boolean start(final Listener listener) {
        int min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        if (min <= 0) return false;
        int size = Math.max(min, RATE);              // ≥ 0.5 s of buffer
        rec = open(MediaRecorder.AudioSource.VOICE_RECOGNITION, size);
        if (rec == null) rec = open(MediaRecorder.AudioSource.MIC, size);
        if (rec == null) return false;
        try { rec.startRecording(); } catch (Exception e) { release(); return false; }
        if (rec.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) { release(); return false; }
        running = true;
        thread = new Thread(new Runnable() { public void run() {
            short[] buf = new short[RATE / 10];      // 100 ms
            byte[] out = new byte[buf.length * 2];
            while (running) {
                int n = rec.read(buf, 0, buf.length);
                if (n <= 0) { if (n < 0) break; continue; }
                if (paused) { level = 0f; continue; }
                int p = peak;
                double sq = 0;
                for (int i = 0; i < n; i++) {
                    short s = buf[i];
                    sq += (double) s * s;
                    out[2 * i] = (byte) (s & 0xff); out[2 * i + 1] = (byte) ((s >> 8) & 0xff);
                    int a = s == Short.MIN_VALUE ? Short.MAX_VALUE : Math.abs(s);
                    if (a > p) p = a;
                }
                peak = p;
                level = (float) (Math.sqrt(sq / n) / 32768.0);
                synchronized (pcm) { pcm.write(out, 0, n * 2); if (pcm.size() >= MAX_BYTES) { running = false; if (listener != null) listener.limitReached(); } }
            }
        } }, "approx-voice");
        thread.start();
        return true;
    }

    private static AudioRecord open(int source, int size) {
        try {
            AudioRecord r = new AudioRecord(source, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, size);
            if (r.getState() == AudioRecord.STATE_INITIALIZED) return r;
            r.release();
        } catch (Exception ignored) { }
        return null;
    }

    void pause() { paused = true; }
    void resume() { paused = false; }
    boolean isPaused() { return paused; }

    /** Stops, releases the microphone and returns the recording as WAV. */
    byte[] stop() {
        halt();
        synchronized (pcm) { return wav(pcm.toByteArray()); }
    }

    /** Stops and releases the microphone, discarding the audio. */
    void cancel() { halt(); synchronized (pcm) { pcm.reset(); } }

    long durationMs() { synchronized (pcm) { return pcm.size() * 1000L / (RATE * 2); } }
    /** Loudest sample so far (0…32767): near 0 means the microphone delivered silence. */
    int peak() { return peak; }
    /** Loudness of the newest 100 ms block (RMS, 0…1); 0 while paused. Drives the live waveform. */
    float level() { return level; }

    private void halt() {
        running = false;
        if (thread != null) { try { thread.join(1500); } catch (InterruptedException ignored) { } thread = null; }
        release();
    }

    private void release() {
        if (rec != null) {
            try { rec.stop(); } catch (Exception ignored) { }
            rec.release();
            rec = null;
        }
    }

    /** 44-byte RIFF/WAVE header + 16-bit little-endian mono PCM at {@link #RATE}. */
    static byte[] wav(byte[] data) {
        byte[] w = new byte[44 + data.length];
        int byteRate = RATE * 2;
        put(w, 0, "RIFF"); le32(w, 4, 36 + data.length); put(w, 8, "WAVE");
        put(w, 12, "fmt "); le32(w, 16, 16); le16(w, 20, 1); le16(w, 22, 1); le32(w, 24, RATE); le32(w, 28, byteRate); le16(w, 32, 2); le16(w, 34, 16);
        put(w, 36, "data"); le32(w, 40, data.length);
        System.arraycopy(data, 0, w, 44, data.length);
        return w;
    }
    private static void put(byte[] b, int o, String s) { for (int i = 0; i < 4; i++) b[o + i] = (byte) s.charAt(i); }
    private static void le32(byte[] b, int o, int v) { b[o] = (byte) v; b[o + 1] = (byte) (v >> 8); b[o + 2] = (byte) (v >> 16); b[o + 3] = (byte) (v >> 24); }
    private static void le16(byte[] b, int o, int v) { b[o] = (byte) v; b[o + 1] = (byte) (v >> 8); }
}
