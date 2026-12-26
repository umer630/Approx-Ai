import com.approxtech.ai.Api;
import com.approxtech.ai.Greeting;
import com.approxtech.ai.ServerConfig;

/**
 * Startup configuration + greeting, using the exact classes shipped in the APK.
 * Usage: java StartupJvmTest <default_server_url read from the built APK>
 */
public class StartupJvmTest {
    static int fails = 0;
    static void check(boolean ok, String n) { System.out.println((ok ? "PASS " : "FAIL ") + n); if (!ok) fails++; }
    static void eq(String a, String b, String n) { check(a.equals(b), n + (a.equals(b) ? "" : "  — got '" + a + "' want '" + b + "'")); }

    public static void main(String[] a) throws Exception {
        String baked = a[0];
        eq(baked, "https://approx-ai.vercel.app", "APK bakes the production origin");
        String[] r = ServerConfig.resolve(baked, "", "");
        eq(r[0], "https://approx-ai.vercel.app", "fresh install → production server, no URL screen");
        eq(r[1], "0", "fresh install keeps nothing to discard");
        r = ServerConfig.resolve(baked, "https://old-server.example", "");
        eq(r[0], baked, "update over an old build's saved server → production");
        eq(r[1], "1", "stale override (and its session) discarded");
        r = ServerConfig.resolve(baked, "https://staging.approx.example", baked);
        eq(r[0], "https://staging.approx.example", "admin override saved on this build is kept");
        r = ServerConfig.resolve(baked, "https://approx-ai.vercel.app/#/login", baked);
        eq(r[0], "https://approx-ai.vercel.app", "a web route (/#/login) never becomes the API base");
        eq(Api.normalizeServer("https://Approx-AI.vercel.app/#/login"), "https://approx-ai.vercel.app", "normalizeServer → origin only");
        r = ServerConfig.resolve("", "", "");
        eq(r[0], "", "unconfigured build has no server (build.sh refuses to produce one)");

        // Time-aware home greeting with the profile first name (owner, 26 Dec 2026).
        eq(Greeting.of("Umer Khan", "u@x.com", 9)[0], "Good Morning, Umer", "morning + profile first name");
        eq(Greeting.of("Umer Khan", "u@x.com", 9)[1], "Your day is ready. What would you like to work on?", "morning line");
        eq(Greeting.of("Sara Ali", "", 14)[0], "Good Afternoon, Sara", "afternoon, any name, none hardcoded");
        eq(Greeting.of("Sara Ali", "", 14)[1], "Let\u2019s make some progress today.", "afternoon line");
        eq(Greeting.of("", "maria.lopez@example.com", 20)[0], "Good Evening, Maria", "evening, name-like email");
        eq(Greeting.of("", "maria.lopez@example.com", 20)[1], "Ready to continue where you left off?", "evening line");
        eq(Greeting.of("", "", 9)[0], "Good Morning", "no name: no empty comma");
        eq(Greeting.of("", "ab123456@example.com", 2)[0], "Good Evening", "random handle is not used as a name; 02:00 is evening");
        eq(Greeting.of("Leo", "", 5)[0], "Good Morning, Leo", "05:00 is morning");
        eq(Greeting.of("Leo", "", 12)[0], "Good Afternoon, Leo", "12:00 is afternoon");
        eq(Greeting.of("Leo", "", 17)[0], "Good Evening, Leo", "17:00 is evening");
        eq(Greeting.briefingTitle("Umer Khan", ""), "Your Daily Briefing, Umer", "briefing title");
        eq(Greeting.briefingTitle("", ""), "Your Daily Briefing", "briefing title without a name");
        for (int hr = 0; hr < 24; hr++) {
            String t = Greeting.of("Umer", "", hr)[0];
            if (!t.matches("Good (Morning|Afternoon|Evening), Umer")) throw new AssertionError("hour " + hr + ": " + t);
        }
        System.out.println(fails == 0 ? "ALL PASS" : fails + " FAILED");
        System.exit(fails == 0 ? 0 : 1);
    }
}
