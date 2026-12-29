package in.sheetflow.calls;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import org.json.JSONArray;
import org.json.JSONObject;

final class Notify {
    private static void show(Context c, int id, String channel, String name, int importance, String title, String text, String number) {
        NotificationManager m = c.getSystemService(NotificationManager.class);
        m.createNotificationChannel(new NotificationChannel(channel, name, importance));
        PendingIntent open = PendingIntent.getActivity(c, id, new Intent(c, MainActivity.class).putExtra("number", number), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        m.notify(id, new Notification.Builder(c, channel).setSmallIcon(R.drawable.ic_call).setContentTitle(title).setContentText(text).setStyle(new Notification.BigTextStyle().bigText(text)).setContentIntent(open).setAutoCancel(true).setVisibility(Notification.VISIBILITY_PRIVATE).build());
    }

    static void caller(Context c, JSONObject r) {
        JSONObject l = r.optJSONObject("lead");
        if (l == null) return;
        String company = l.optString("company"), last = "";
        JSONArray calls = r.optJSONArray("calls");
        for (int i = 0; calls != null && i < calls.length() && last.isEmpty(); i++) last = calls.optJSONObject(i).optString("summary");
        String text = Text.nth(r.optInt("conversations") + 1) + " conversation · " + Text.stage(l.optString("stage")) + (last.isEmpty() ? "" : "\nLast time: " + last);
        show(c, 1, "callers", "Who is calling", NotificationManager.IMPORTANCE_HIGH, l.optString("name") + (company.isEmpty() ? "" : " · " + company), text, r.optString("number"));
    }
    static void disconnected(Context c) { show(c, 2, "status", "App status", NotificationManager.IMPORTANCE_DEFAULT, "Phone disconnected", "Calls are not being saved. Open the app and connect it again.", null); }

    private Notify() { }
}
