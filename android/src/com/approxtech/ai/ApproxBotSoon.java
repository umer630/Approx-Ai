package com.approxtech.ai;

import android.animation.ObjectAnimator;
import android.animation.ValueAnimator;
import android.app.Dialog;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.view.Gravity;
import android.view.View;
import android.view.animation.OvershootInterpolator;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONObject;

/**
 * Approx Bot: the sidebar button and the "Approx Bot is Coming Soon!" popup (same text as the web app).
 * No address is invented: "Open Approx Bot" appears only when the server reports a configured landing page
 * (APPROX_BOT_LANDING_URL, through GET /api/approx-bot).
 */
final class ApproxBotSoon {
    static final String TITLE = "Approx Bot is Coming Soon!";
    static final String BODY = "Something powerful is on its way. A smarter workspace, intelligent automation, and a whole new way to work. Stay tuned!";

    private ApproxBotSoon() {}

    /** The sidebar row: soft green, the bot mark and a "Coming soon" badge. */
    static View sidebarButton(final MainActivity a, final Runnable beforeOpen) {
        LinearLayout row = a.hbox();
        row.setPadding(a.dp(12), a.dp(12), a.dp(12), a.dp(12));
        GradientDrawable bg = new GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT, new int[]{MainActivity.GREEN_SOFT, MainActivity.SURFACE});
        bg.setCornerRadius(a.dp(14));
        bg.setStroke(a.dp(1), MainActivity.GREEN_SOFT);
        row.setBackground(bg);
        TextView g = a.text("🤖", 18, MainActivity.GREEN_TEXT, true);
        row.addView(g, new LinearLayout.LayoutParams(a.dp(30), -2));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, -2, 1); lp.leftMargin = a.dp(6);
        row.addView(a.text("Approx Bot", 15.5f, MainActivity.TEXT, true), lp);
        TextView badge = a.text("Coming soon", 11, MainActivity.GREEN_TEXT, true);
        badge.setPadding(a.dp(8), a.dp(3), a.dp(8), a.dp(3));
        badge.setBackground(a.bgShape(MainActivity.GREEN_SOFT, 999, Color.TRANSPARENT));
        row.addView(badge);
        row.setContentDescription("Approx Bot, coming soon");
        row.setClickable(true);
        row.setOnClickListener(new View.OnClickListener() { public void onClick(View v) { if (beforeOpen != null) beforeOpen.run(); show(a); } });
        return row;
    }

    /** The popup: animated entrance, breathing rings behind the mark, a pulsing "Coming Soon" dot and a close button. */
    static void show(final MainActivity a) {
        final Dialog d = new Dialog(a, android.R.style.Theme_Translucent_NoTitleBar);
        FrameLayout scrim = new FrameLayout(a);
        scrim.setBackgroundColor(0x73061410);
        final LinearLayout card = a.vbox();
        card.setGravity(Gravity.CENTER_HORIZONTAL);
        card.setPadding(a.dp(22), a.dp(14), a.dp(22), a.dp(20));
        card.setBackground(a.bgShape(MainActivity.SURFACE, 24, Color.TRANSPARENT));
        card.setClickable(true);

        TextView close = a.text("✕", 18, MainActivity.MUTED, false);
        close.setPadding(a.dp(10), a.dp(6), a.dp(4), a.dp(6));
        close.setContentDescription("Close");
        close.setOnClickListener(new View.OnClickListener() { public void onClick(View v) { dismiss(d, card); } });
        LinearLayout top = a.hbox(); top.setGravity(Gravity.END);
        top.addView(close);
        card.addView(top, new LinearLayout.LayoutParams(-1, -2));

        FrameLayout art = new FrameLayout(a);
        for (int i = 0; i < 2; i++) {
            View ring = new View(a);
            ring.setBackground(a.bgShape(Color.TRANSPARENT, 999, MainActivity.GREEN));
            art.addView(ring, new FrameLayout.LayoutParams(a.dp(112), a.dp(112), Gravity.CENTER));
            ObjectAnimator sx = ObjectAnimator.ofFloat(ring, "scaleX", 0.6f, 1.3f); sx.setRepeatCount(ValueAnimator.INFINITE);
            ObjectAnimator sy = ObjectAnimator.ofFloat(ring, "scaleY", 0.6f, 1.3f); sy.setRepeatCount(ValueAnimator.INFINITE);
            ObjectAnimator al = ObjectAnimator.ofFloat(ring, "alpha", 0.55f, 0f); al.setRepeatCount(ValueAnimator.INFINITE);
            for (ObjectAnimator o : new ObjectAnimator[]{sx, sy, al}) { o.setDuration(2800); o.setStartDelay(i * 1400L); o.start(); }
        }
        View mark = a.logo(72);
        art.addView(mark, new FrameLayout.LayoutParams(a.dp(72), a.dp(72), Gravity.CENTER));
        ObjectAnimator fl = ObjectAnimator.ofFloat(mark, "translationY", 0f, -a.dp(6)); fl.setDuration(1600);
        fl.setRepeatMode(ValueAnimator.REVERSE); fl.setRepeatCount(ValueAnimator.INFINITE); fl.start();
        card.addView(art, new LinearLayout.LayoutParams(-1, a.dp(140)));

        LinearLayout tag = a.hbox();
        tag.setPadding(a.dp(10), a.dp(4), a.dp(10), a.dp(4));
        tag.setBackground(a.bgShape(MainActivity.GREEN_SOFT, 999, Color.TRANSPARENT));
        View dot = new View(a);
        dot.setBackground(a.bgShape(MainActivity.GREEN, 999, Color.TRANSPARENT));
        tag.addView(dot, new LinearLayout.LayoutParams(a.dp(8), a.dp(8)));
        ObjectAnimator pulse = ObjectAnimator.ofFloat(dot, "alpha", 1f, 0.3f); pulse.setDuration(700);
        pulse.setRepeatMode(ValueAnimator.REVERSE); pulse.setRepeatCount(ValueAnimator.INFINITE); pulse.start();
        LinearLayout.LayoutParams tl = new LinearLayout.LayoutParams(-2, -2); tl.leftMargin = a.dp(6);
        tag.addView(a.text("COMING SOON", 12, MainActivity.GREEN_TEXT, true), tl);
        card.addView(tag, new LinearLayout.LayoutParams(-2, -2));

        TextView h = a.text(TITLE, 22, MainActivity.TEXT, true);
        h.setGravity(Gravity.CENTER);
        a.add(card, h, 10);
        TextView p = a.text(BODY, 15, MainActivity.MUTED, false);
        p.setGravity(Gravity.CENTER);
        a.add(card, p, 8);
        a.add(card, a.button("Got it", true, new Runnable() { public void run() { dismiss(d, card); } }), 18);
        final TextView open = a.button("Open Approx Bot", false, new Runnable() { public void run() { } });
        open.setVisibility(View.GONE);
        a.add(card, open, 8);

        FrameLayout.LayoutParams cl = new FrameLayout.LayoutParams(Math.min(a.dp(380), (int) (a.getResources().getDisplayMetrics().widthPixels * 0.9f)), -2, Gravity.CENTER);
        scrim.addView(card, cl);
        d.setContentView(scrim);
        d.setOnCancelListener(null);
        d.show();
        card.setAlpha(0f); card.setScaleX(0.92f); card.setScaleY(0.92f); card.setTranslationY(a.dp(18));
        card.animate().alpha(1f).scaleX(1f).scaleY(1f).translationY(0).setDuration(320).setInterpolator(new OvershootInterpolator(1.2f)).start();
        a.track("nav_click");

        // Show "Open Approx Bot" only when the owner configured a real https landing page on the server.
        if (a.api != null) a.pool.execute(new Runnable() { public void run() {
            try {
                JSONObject info = a.api.get("/api/approx-bot");
                final String url = info.isNull("landing_url") ? "" : info.optString("landing_url", "");
                if (url.startsWith("https://")) a.ui.post(new Runnable() { public void run() {
                    open.setVisibility(View.VISIBLE);
                    open.setOnClickListener(new View.OnClickListener() { public void onClick(View v) {
                        dismiss(d, card);
                        a.startActivity(new android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(url)));
                    } });
                } });
            } catch (Exception ignored) { }
        } });
    }

    private static void dismiss(final Dialog d, View card) {
        card.animate().alpha(0f).translationY(card.getResources().getDisplayMetrics().density * 10).setDuration(160)
            .withEndAction(new Runnable() { public void run() { d.dismiss(); } }).start();
    }
}
