package in.sheetflow.calls;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.telephony.TelephonyManager;
import java.net.URLEncoder;

/** Shows who is calling, and starts a sync when a call ends. */
public class PhoneReceiver extends BroadcastReceiver {
    @SuppressWarnings("deprecation") // The number is still provided to apps that hold READ_CALL_LOG.
    @Override public void onReceive(Context c, Intent i) {
        if (!TelephonyManager.ACTION_PHONE_STATE_CHANGED.equals(i.getAction())) return;
        Store s = new Store(c);
        if (!s.paired()) return;
        String state = i.getStringExtra(TelephonyManager.EXTRA_STATE), number = i.getStringExtra(TelephonyManager.EXTRA_INCOMING_NUMBER);
        if (TelephonyManager.EXTRA_STATE_IDLE.equals(state)) { SyncJob.soon(c); return; }
        if (!TelephonyManager.EXTRA_STATE_RINGING.equals(state) || number == null || number.isEmpty() || s.flag("quiet")) return;
        PendingResult wait = goAsync();
        new Thread(() -> {
            try { Notify.caller(c, Api.call(s.get("site"), s.get("token"), "GET", "/context?number=" + URLEncoder.encode(number, "UTF-8"), null, 7_000)); }
            catch (Exception e) { /* no network: the call itself is not affected */ }
            finally { wait.finish(); }
        }).start();
    }
}
