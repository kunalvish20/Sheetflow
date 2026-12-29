package in.sheetflow.calls;

import java.text.NumberFormat;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.Locale;

final class Text {
    static String nth(int n) { int h = n % 100; if (h >= 11 && h <= 13) return n + "th"; switch (n % 10) { case 1: return n + "st"; case 2: return n + "nd"; case 3: return n + "rd"; default: return n + "th"; } }
    static String talk(int s) { if (s <= 0) return "0 min"; if (s < 60) return s + " sec"; int m = Math.round(s / 60f); return m < 60 ? m + " min" : m / 60 + " h " + m % 60 + " min"; }
    static String stage(String s) { switch (s) { case "new": return "New lead"; case "follow_up": return "Follow-up required"; case "proposal": return "Proposal sent"; case "": case "null": return ""; default: return s.substring(0, 1).toUpperCase(Locale.ROOT) + s.substring(1).replace('_', ' '); } }
    static String money(double v) { NumberFormat f = NumberFormat.getIntegerInstance(new Locale("en", "IN")); return "₹" + f.format(v); }
    static String when(String iso) {
        try {
            ZonedDateTime t = Instant.parse(iso.replaceFirst("\\+00:00$", "Z")).atZone(ZoneId.systemDefault()); LocalDate today = LocalDate.now();
            String time = t.format(DateTimeFormatter.ofPattern("h:mm a", Locale.ENGLISH));
            return t.toLocalDate().equals(today) ? "Today, " + time : t.toLocalDate().equals(today.minusDays(1)) ? "Yesterday, " + time : t.format(DateTimeFormatter.ofPattern("d MMM", Locale.ENGLISH)) + ", " + time;
        } catch (RuntimeException e) { return ""; }
    }
    static String kind(String direction, String result) { switch (result) { case "missed": return "Missed"; case "declined": return "Declined"; case "no_answer": return "Did not answer"; default: return "in".equals(direction) ? "Incoming" : "Outgoing"; } }

    private Text() { }
}
