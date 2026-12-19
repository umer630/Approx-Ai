package com.approxtech.ai;

import static org.junit.Assert.*;

import android.content.Context;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.RemoteViews;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;

/** Home-screen widget (Widgets gallery, Beta): renders the server's widget feed; signed-out and empty states. */
@RunWith(RobolectricTestRunner.class)
@org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
@org.robolectric.annotation.Config(sdk = 33, qualifiers = "w411dp-h891dp-xxhdpi")
public class ApproxWidgetTest {
    static void shot(View v, String name) throws Exception {
        String dir = System.getProperty("shots"); if (dir == null || dir.isEmpty()) return;
        int w = (int) (320 * 3), hgt = (int) (250 * 3);
        v.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(hgt, View.MeasureSpec.EXACTLY));
        v.layout(0, 0, w, hgt);
        android.graphics.Bitmap b = android.graphics.Bitmap.createBitmap(w, hgt, android.graphics.Bitmap.Config.ARGB_8888);
        android.graphics.Canvas c = new android.graphics.Canvas(b); c.drawColor(0xFF3A6B55); v.draw(c);
        try (java.io.FileOutputStream o = new java.io.FileOutputStream(new java.io.File(dir, name))) { b.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, o); }
    }
    static View apply(RemoteViews rv) {
        Context ctx = RuntimeEnvironment.getApplication();
        return rv.apply(ctx, new FrameLayout(ctx));
    }
    static String text(View root, int id) { return ((TextView) root.findViewById(id)).getText().toString(); }

    @Test public void signedOutAndEmpty() {
        Context ctx = RuntimeEnvironment.getApplication();
        View v = apply(ApproxWidget.render(ctx, null));
        assertEquals("Sign in to Approx to see your widgets.", text(v, R.id.w_status));
        assertEquals(View.GONE, v.findViewById(R.id.w_row1).getVisibility());
        v = apply(ApproxWidget.render(ctx, new JSONArray()));
        assertTrue(text(v, R.id.w_status).startsWith("No widgets yet"));
    }

    @Test public void rendersFeedRows() throws Exception {
        Context ctx = RuntimeEnvironment.getApplication();
        JSONArray feed = new JSONArray()
            .put(new JSONObject().put("kind", "usage").put("title", "Usage").put("line", "12% of hourly limit").put("sub", "12 of 100 requests").put("route", "#/settings/usage"))
            .put(new JSONObject().put("kind", "recent_chats").put("title", "Recent chats").put("line", "Supplier email").put("route", "#/c/chat_abc"))
            .put(new JSONObject().put("kind", "prompt").put("title", "Plan my day").put("line", "Plan my day").put("sub", "Tap to start").put("route", "#/").put("prompt", "Plan my day"))
            .put(new JSONObject().put("kind", "quick_ask").put("title", "Ask Approx").put("line", "Ask Approx").put("route", "#/"));
        View v = apply(ApproxWidget.render(ctx, feed));
        assertEquals(View.GONE, v.findViewById(R.id.w_status).getVisibility());
        assertEquals("Usage · 12 of 100 requests", text(v, R.id.w_title1));
        assertEquals("12% of hourly limit", text(v, R.id.w_line1));
        assertEquals("Supplier email", text(v, R.id.w_line2));
        assertEquals("Plan my day", text(v, R.id.w_line3));
        assertEquals("shortcut: only what a tap does", "Tap to start", text(v, R.id.w_title3));
        assertEquals("Only three rows fit", View.VISIBLE, v.findViewById(R.id.w_row3).getVisibility());
        assertEquals("approxai://widget?route=%23%2Fc%2Fchat_abc", ApproxWidget.routeUri(feed.getJSONObject(1)));
        assertEquals("approxai://widget?prompt=Plan%20my%20day", ApproxWidget.routeUri(feed.getJSONObject(2)));
        shot(v, "android-widget.png");
    }
}
