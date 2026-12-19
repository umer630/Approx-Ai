package com.approxtech.ai;

/**
 * Approx's welcome line for an empty chat — warm, brief, professional. Mirrors web/js/greeting.js.
 * Pure Java (no Android APIs) so it is unit-tested on the JVM.
 */
public final class Greeting {
    private Greeting() {}

    /** A first name to greet by: the display name, or a name-like email local part ("umer.khan" → "Umer"). */
    public static String firstName(String displayName, String email) {
        String d = displayName == null ? "" : displayName.trim();
        if (d.length() > 0) { String f = d.split("\\s+")[0]; return cap(f.length() > 24 ? f.substring(0, 24) : f); }
        String local = email == null ? "" : email.split("@")[0].split("[._+-]")[0];
        // Only letters, 2–20 long: "umer" yes, "uq866108" no — a random handle is worse than no name.
        return local.matches("^\\p{L}{2,20}$") ? cap(local) : "";
    }

    private static String cap(String s) { return s.isEmpty() ? s : s.substring(0, 1).toUpperCase() + s.substring(1); }

    /** The home greeting: neutral, based ONLY on the local time, with the signed-in person's own first name.
     *  No religious, cultural or ethnicity-based phrases. Same rules as web/js/greeting.js.
     *  05–11 Good morning · 12–16 Good afternoon · 17–21 Good evening · 22–04 Hello.
     *  @return {title, subtitle} */
    public static String[] of(String displayName, String email, int hour) {
        String n = firstName(displayName, email);
        return new String[]{timeGreeting(hour) + (n.isEmpty() ? "" : ", " + n), "How can I help you today?"};
    }

    public static String timeGreeting(int hour) {
        int h = ((hour % 24) + 24) % 24;
        return h >= 5 && h < 12 ? "Good morning" : h >= 12 && h < 17 ? "Good afternoon" : h >= 17 && h < 22 ? "Good evening" : "Hello";
    }
}
