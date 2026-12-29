package in.sheetflow.calls;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import java.util.Arrays;
import org.junit.Test;

public class MatchTest {
    private static final long T = 1_800_000_000_000L;
    private static Match.Call call(String key, String number, long at, int seconds) { return new Match.Call(key, number, T + at * 1000, seconds); }
    private static String owner(String file, long at, Match.Call... calls) { return Match.owner(file, T + at * 1000, Arrays.asList(calls)); }

    @Test public void matchesByEndTimeIncludingRinging() { assertEquals("a", owner("rec.m4a", 85, call("a", "+919876543210", 0, 60))); }
    @Test public void ignoresOldFilesAndUnansweredCalls() { assertNull(owner("rec.m4a", 600, call("a", "9876543210", 0, 60))); assertNull(owner("rec.m4a", 5, call("a", "9876543210", 0, 0))); }
    @Test public void numberInTheNameWins() { assertEquals("a", owner("Call 98765 43210_2701.amr", 140, call("a", "+919876543210", 0, 60), call("b", "9811199999", 100, 40))); }
    @Test public void privateCallKeepsItsOwnFile() { assertEquals("private", owner("rec.m4a", 131, call("lead", "9876543210", 0, 60), call("private", "9811199999", 90, 40))); }
    @Test public void sendsNothingWhenUnclear() { assertNull(owner("rec.m4a", 62, call("a", "9876543210", 0, 60), call("b", "9811199999", 2, 60))); }
}
