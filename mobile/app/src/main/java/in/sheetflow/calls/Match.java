package in.sheetflow.calls;

import java.util.List;

/** Pairs a recording file with the call it belongs to. Every call on the phone competes, so a private call's recording is never sent as a customer's. */
final class Match {
    static final class Call {
        final String key, number; final long start; final int seconds;
        Call(String key, String number, long start, int seconds) { this.key = key; this.number = number; this.start = start; this.seconds = seconds; }
    }

    /** Ringing time is not part of the length, so a file can be saved a little after start + length. */
    static final long EARLY = 15_000, LATE = 150_000;

    static String tail(String number) { String d = number == null ? "" : number.replaceAll("\\D", ""); return d.length() > 10 ? d.substring(d.length() - 10) : d; }

    /** The key of the call that made this file, or null when it is not clear. */
    static String owner(String file, long saved, List<Call> calls) {
        String digits = file.replaceAll("[\\s()+-]", "");
        Call best = null; long bestGap = Long.MAX_VALUE, secondGap = Long.MAX_VALUE; boolean named = false;
        for (Call c : calls) {
            if (c.seconds <= 0) continue;
            long gap = saved - (c.start + c.seconds * 1000L);
            if (gap < -EARLY || gap > LATE) continue;
            String t = tail(c.number);
            boolean hit = t.length() == 10 && digits.contains(t);
            if (named && !hit) continue;
            if (hit && !named) { named = true; best = null; bestGap = secondGap = Long.MAX_VALUE; }
            long size = Math.abs(gap);
            if (size < bestGap) { secondGap = bestGap; bestGap = size; best = c; } else if (size < secondGap) secondGap = size;
        }
        // Two calls that fit almost equally well: send nothing rather than guess.
        return best == null || secondGap - bestGap < 5_000 ? null : best.key;
    }

    private Match() { }
}
