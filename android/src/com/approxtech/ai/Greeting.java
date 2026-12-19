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

    /** The home greeting, the same at every hour: HOME plus ", <first name>", or HOME alone when
     *  the profile has no usable name. Owner-approved on 18 Dec 2026. Same text as web/js/greeting.js.
     *  @return {title, subtitle} */
    public static final String HOME = "Peace be upon you"; // greeting-guard: rule (owner-approved home greeting, 18 Dec 2026)

    public static String[] of(String displayName, String email) {
        String n = firstName(displayName, email);
        return new String[]{n.isEmpty() ? HOME : HOME + ", " + n, "How can I help you today?"};
    }

    /** Kept for older callers: the hour no longer changes the greeting. */
    public static String[] of(String displayName, String email, int hour) { return of(displayName, email); }
}
