package com.approxtech.ai;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Approx home-screen widget (Widgets gallery, Beta). Shows up to three of the person's own widgets from
 * GET /api/widgets/feed — the same live data as the web gallery (usage, recent chats, next scheduled task, project,
 * prompt shortcuts). The session token is read from SecureStore on a background thread; nothing is cached in the widget
 * except what is on screen. A tap opens MainActivity with approxai://widget?route=… (or ?prompt=…), handled there.
 */
public class ApproxWidget extends AppWidgetProvider {
    static final String ACTION_REFRESH = "com.approxtech.ai.WIDGET_REFRESH";
    private static final int[] ROWS = { R.id.w_row1, R.id.w_row2, R.id.w_row3 };
    private static final int[] TITLES = { R.id.w_title1, R.id.w_title2, R.id.w_title3 };
    private static final int[] LINES = { R.id.w_line1, R.id.w_line2, R.id.w_line3 };

    @Override
    public void onUpdate(Context ctx, AppWidgetManager mgr, int[] ids) { refresh(ctx, mgr, ids); }

    @Override
    public void onReceive(Context ctx, Intent intent) {
        super.onReceive(ctx, intent);
        if (ACTION_REFRESH.equals(intent.getAction())) {
            AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
            refresh(ctx, mgr, mgr.getAppWidgetIds(new ComponentName(ctx, ApproxWidget.class)));
        }
    }

    /** Ask every placed Approx widget to reload (called by the app after sign-in or sign-out). */
    public static void requestUpdate(Context ctx) {
        ctx.sendBroadcast(new Intent(ACTION_REFRESH).setComponent(new ComponentName(ctx, ApproxWidget.class)));
    }

    private void refresh(final Context ctx, final AppWidgetManager mgr, final int[] ids) {
        if (ids == null || ids.length == 0) return;
        final PendingResult pending = goAsync();
        new Thread(new Runnable() { public void run() {
            RemoteViews v;
            try { v = render(ctx, load(ctx)); }
            catch (Exception e) { v = message(ctx, "Couldn't load. Tap ↻ to try again."); }
            try { for (int id : ids) mgr.updateAppWidget(id, v); } finally { pending.finish(); }
        } }, "approx-widget").start();
    }

    /** null = signed out. */
    static JSONArray load(Context ctx) throws Exception {
        SecureStore store = new SecureStore(ctx);
        String tok = store.getToken();
        if (tok == null || tok.length() == 0) return null;
        String baked = ctx.getString(R.string.default_server_url);
        String server = ServerConfig.resolve(baked == null ? "" : baked.trim(), store.get("server", ""), store.get("server_for_build", ""))[0];
        if (server == null || server.length() == 0) return null;
        JSONObject r = new Api(server, tok).get("/api/widgets/feed");
        return r.optJSONArray("widgets");
    }

    static String routeUri(JSONObject w) {
        String prompt = w.optString("prompt", "");
        if (prompt.length() > 0) return "approxai://widget?prompt=" + Uri.encode(prompt);
        return "approxai://widget?route=" + Uri.encode(w.optString("route", "#/"));
    }

    private static PendingIntent open(Context ctx, String uri, int req) {
        Intent i = new Intent(ctx, MainActivity.class).setAction(Intent.ACTION_VIEW).setData(Uri.parse(uri))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(ctx, req, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static RemoteViews base(Context ctx) {
        RemoteViews v = new RemoteViews(ctx.getPackageName(), R.layout.widget_approx);
        Intent r = new Intent(ACTION_REFRESH).setComponent(new ComponentName(ctx, ApproxWidget.class));
        v.setOnClickPendingIntent(R.id.w_refresh, PendingIntent.getBroadcast(ctx, 1, r, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        v.setOnClickPendingIntent(R.id.w_ask, open(ctx, "approxai://widget?route=" + Uri.encode("#/"), 2));
        return v;
    }

    static RemoteViews message(Context ctx, String text) {
        RemoteViews v = base(ctx);
        v.setViewVisibility(R.id.w_status, View.VISIBLE);
        v.setTextViewText(R.id.w_status, text);
        for (int row : ROWS) v.setViewVisibility(row, View.GONE);
        return v;
    }

    static RemoteViews render(Context ctx, JSONArray list) {
        if (list == null) return message(ctx, "Sign in to Approx to see your widgets.");
        if (list.length() == 0) return message(ctx, "No widgets yet. Add them in Approx → Settings → Widgets.");
        RemoteViews v = base(ctx);
        v.setViewVisibility(R.id.w_status, View.GONE);
        for (int i = 0; i < ROWS.length; i++) {
            JSONObject w = i < list.length() ? list.optJSONObject(i) : null;
            if (w == null) { v.setViewVisibility(ROWS[i], View.GONE); continue; }
            v.setViewVisibility(ROWS[i], View.VISIBLE);
            String sub = w.optString("sub", ""), title = w.optString("title", ""), line = w.optString("line", "");
            // A shortcut's title is its own words (= the line): show only what a tap does above it.
            String head = title.equals(line) ? sub : title + (sub.length() > 0 ? " · " + sub : "");
            v.setTextViewText(TITLES[i], head);
            v.setTextViewText(LINES[i], w.optString("line", ""));
            v.setOnClickPendingIntent(ROWS[i], open(ctx, routeUri(w), 10 + i));
        }
        return v;
    }
}
