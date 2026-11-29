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

    /** Plain, state-based greeting: time of day + name. No invented moods or personality lines.
     *  @return {title, subtitle} */
    public static String[] of(String displayName, String email, int hour, boolean returning, long day) {
        String n = firstName(displayName, email);
        String you = n.isEmpty() ? "" : ", " + n;
        String title = hour >= 5 && hour < 12 ? "Good morning" + you : hour >= 12 && hour < 17 ? "Good afternoon" + you : "Good evening" + you;
        return new String[]{title, "How can I help you today?"};
    }

    private static String pick(int k, String... opts) { return opts[k % opts.length]; }

    /** The approved greetings — identical to GREETINGS in web/js/greeting.js. {name} = the person's first name. */
    public static final String[] GREETINGS = {
        "Welcome back, {name}", "Good to see you, {name}", "Ready when you are, {name}", "What can we build today, {name}?",
        "What are we working on today, {name}?", "Let\u2019s get started, {name}", "How can I help today, {name}?",
        "Your workspace is ready, {name}", "Let\u2019s make something great, {name}", "What\u2019s on your mind, {name}?",
    };
    /** Picked once per app start (process), never stored: the greeting may change on the next open, nothing else does. */
    public static final int SESSION_INDEX = new java.util.Random().nextInt(GREETINGS.length);

    /** @return {title, subtitle}; subtitle is empty when the greeting is already a question. */
    public static String[] rotating(String displayName, String email, int index) {
        String n = firstName(displayName, email);
        String tpl = GREETINGS[((index % GREETINGS.length) + GREETINGS.length) % GREETINGS.length];
        String title = n.isEmpty() ? tpl.replaceFirst(",? ?\\{name\\}", "") : tpl.replace("{name}", n);
        return new String[]{title, title.endsWith("?") ? "" : "How can I help you today?"};
    }
}
