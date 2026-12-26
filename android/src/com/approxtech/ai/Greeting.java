package com.approxtech.ai;

import java.util.Calendar;

/**
 * The home welcome: a time-aware greeting with the signed-in profile's own first name, in the phone's local time.
 * Mirrors web/js/greeting.js. Pure Java (no Android APIs) so it is unit-tested on the JVM.
 *
 * Owner requirement (26 Dec 2026): only Good Morning / Good Afternoon / Good Evening, <name>, and
 * "Your Daily Briefing, <name>". No religious, cultural or identity-based greeting anywhere.
 */
public final class Greeting {
    private Greeting() {}

    /** A first name to greet by: the display name, or a name-like email local part ("maria.lopez" → "Maria"). */
    public static String firstName(String displayName, String email) {
        String d = displayName == null ? "" : displayName.trim();
        if (d.length() > 0) { String f = d.split("\\s+")[0]; return cap(f.length() > 24 ? f.substring(0, 24) : f); }
        String local = email == null ? "" : email.split("@")[0].split("[._+-]")[0];
        // Only letters, 2–20 long: "maria" yes, "ab123456" no — a random handle is worse than no name.
        return local.matches("^\\p{L}{2,20}$") ? cap(local) : "";
    }

    private static String cap(String s) { return s.isEmpty() ? s : s.substring(0, 1).toUpperCase() + s.substring(1); }

    /** morning 05:00–11:59, afternoon 12:00–16:59, evening 17:00–04:59 (same as the web app). */
    public static String partOfDay(int hour) {
        int h = ((hour % 24) + 24) % 24;
        return h >= 5 && h < 12 ? "morning" : h >= 12 && h < 17 ? "afternoon" : "evening";
    }

    /** {title, subtitle} for the given local hour. */
    public static String[] of(String displayName, String email, int hour) {
        String n = firstName(displayName, email);
        String part = partOfDay(hour);
        String hello = "morning".equals(part) ? "Good Morning" : "afternoon".equals(part) ? "Good Afternoon" : "Good Evening";
        String sub = "morning".equals(part) ? "Your day is ready. What would you like to work on?"
            : "afternoon".equals(part) ? "Let\u2019s make some progress today." : "Ready to continue where you left off?";
        return new String[]{n.isEmpty() ? hello : hello + ", " + n, sub};
    }

    /** {title, subtitle} for the phone's current local hour. */
    public static String[] of(String displayName, String email) {
        return of(displayName, email, Calendar.getInstance().get(Calendar.HOUR_OF_DAY));
    }

    /** "Your Daily Briefing, <name>", or without the name when there is none. */
    public static String briefingTitle(String displayName, String email) {
        String n = firstName(displayName, email);
        return n.isEmpty() ? "Your Daily Briefing" : "Your Daily Briefing, " + n;
    }
}
