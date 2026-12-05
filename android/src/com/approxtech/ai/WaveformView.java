package com.approxtech.ai;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.RectF;
import android.view.View;

/**
 * Live recording waveform: one rounded bar per reading of the microphone level (newest on the right).
 * It only moves when {@link #push(float)} is called with a real measured level; with no input the bars are flat.
 */
final class WaveformView extends View {
    private final float[] levels = new float[240];
    private int count;
    private boolean paused;
    private final Paint bar = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final RectF r = new RectF();
    private final float density;

    WaveformView(Context c, int color) {
        super(c);
        density = c.getResources().getDisplayMetrics().density;
        bar.setColor(color);
        setContentDescription("Recording level");
    }

    /** Adds a measured RMS level (0…1); quiet speech is ~0.02–0.1, loud ~0.3+. */
    void push(float rms) {
        float v = (float) Math.min(1.0, Math.pow(Math.max(0f, rms) * 4f, 0.7));
        if (count < levels.length) levels[count++] = v;
        else { System.arraycopy(levels, 1, levels, 0, levels.length - 1); levels[levels.length - 1] = v; }
        invalidate();
    }

    void setPaused(boolean p) { paused = p; setAlpha(p ? 0.45f : 1f); }
    void clear() { count = 0; invalidate(); }
    int samples() { return count; }
    float last() { return count == 0 ? 0f : levels[count - 1]; }

    @Override
    protected void onDraw(Canvas c) {
        float w = getWidth(), h = getHeight();
        float step = 5 * density, bw = 3 * density, min = 2 * density, rad = 1.5f * density;
        int n = Math.max(8, (int) (w / step));
        int first = count - n;                       // index of the oldest level shown (negative = empty slots)
        for (int i = 0; i < n; i++) {
            int k = first + i;
            boolean has = k >= 0 && k < count;
            float bh = has ? Math.max(min, levels[k] * (h - 4 * density)) : min;
            bar.setAlpha(has ? 255 : 77);
            float x = i * step, y = (h - bh) / 2f;
            r.set(x, y, x + bw, y + bh);
            c.drawRoundRect(r, rad, rad, bar);
        }
    }
}
