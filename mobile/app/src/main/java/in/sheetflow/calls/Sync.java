package in.sheetflow.calls;

import android.Manifest;
import android.content.ContentResolver;
import android.content.Context;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.ConnectivityManager;
import android.net.Uri;
import android.os.Build;
import android.provider.CallLog;
import android.provider.DocumentsContract;
import java.io.IOException;
import java.io.InputStream;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Sends new calls, then their recordings. Safe to run again at any time. */
final class Sync {
    private static final long DAY = 86_400_000L;

    static final class Entry {
        final Match.Call call; final String direction, result, account;
        Entry(Match.Call call, String direction, String result, String account) { this.call = call; this.direction = direction; this.result = result; this.account = account; }
    }
    private static final class Recording {
        final Uri uri; final String name; final long saved, size;
        Recording(Uri uri, String name, long saved, long size) { this.uri = uri; this.name = name; this.saved = saved; this.size = size; }
    }

    static boolean allowed(Context c) { return c.checkSelfPermission(Manifest.permission.READ_CALL_LOG) == PackageManager.PERMISSION_GRANTED; }

    static synchronized void run(Context c) throws IOException {
        Store s = new Store(c);
        if (!s.paired() || !allowed(c)) return;
        try { calls(c, s); recordings(c, s); s.time("synced", System.currentTimeMillis()); s.set("problem", ""); }
        catch (Api.Failure e) { if (e.status == 401) { s.set("token", ""); Notify.disconnected(c); } s.set("problem", String.valueOf(e.getMessage())); throw e; }
        catch (JSONException e) { throw new IOException(e); }
    }

    private static void calls(Context c, Store s) throws IOException, JSONException {
        JSONObject known = s.calls(); JSONArray batch = new JSONArray(); List<Entry> sent = new ArrayList<>(); String sim = s.get("sim");
        for (Entry e : log(c, since(s))) {
            if (known.has(e.call.key) || (!sim.isEmpty() && !sim.equals(e.account)) || batch.length() >= 200) continue;
            batch.put(new JSONObject().put("key", e.call.key).put("number", e.call.number).put("direction", e.direction).put("result", e.result).put("started_at", Instant.ofEpochMilli(e.call.start).toString()).put("duration", e.call.seconds));
            sent.add(e);
        }
        // An empty request still tells the CRM that this phone is working.
        JSONObject r = Api.call(s, "POST", "/calls", new JSONObject().put("calls", batch).put("app_version", BuildConfig.VERSION_NAME).put("recording_ready", !s.get("folder").isEmpty()));
        s.flag("recording", r.optBoolean("recording"));
        JSONArray results = r.getJSONArray("results");
        for (int i = 0; i < results.length(); i++) {
            JSONObject x = results.getJSONObject(i);
            for (Entry e : sent) if (e.call.key.equals(x.getString("key"))) known.put(e.call.key, new JSONObject().put("id", x.optString("id")).put("status", x.getString("status")).put("rec", x.optString("recording")).put("number", e.call.number).put("at", e.call.start).put("seconds", e.call.seconds).put("result", e.result));
        }
        for (Iterator<String> i = known.keys(); i.hasNext(); ) if (known.getJSONObject(i.next()).getLong("at") < System.currentTimeMillis() - 9 * DAY) i.remove();
        s.calls(known);
    }

    /** From the day the phone was connected, at most a week back. Older history is never read. */
    private static long since(Store s) { return Math.max(s.time("paired"), System.currentTimeMillis() - 7 * DAY); }

    static List<Entry> log(Context c, long from) {
        List<Entry> out = new ArrayList<>();
        String[] cols = {CallLog.Calls.NUMBER, CallLog.Calls.TYPE, CallLog.Calls.DATE, CallLog.Calls.DURATION, CallLog.Calls.PHONE_ACCOUNT_ID};
        try (Cursor q = c.getContentResolver().query(CallLog.Calls.CONTENT_URI, cols, CallLog.Calls.DATE + ">=?", new String[]{String.valueOf(from)}, CallLog.Calls.DATE + " ASC")) {
            while (q != null && q.moveToNext()) {
                String number = q.getString(0); long at = q.getLong(2); int seconds = q.getInt(3); String direction, result;
                switch (q.getInt(1)) {
                    case CallLog.Calls.OUTGOING_TYPE: direction = "out"; result = seconds > 0 ? "answered" : "no_answer"; break;
                    case CallLog.Calls.INCOMING_TYPE: direction = "in"; result = "answered"; break;
                    case CallLog.Calls.MISSED_TYPE: direction = "in"; result = "missed"; seconds = 0; break;
                    case CallLog.Calls.REJECTED_TYPE: direction = "in"; result = "declined"; seconds = 0; break;
                    default: continue;
                }
                if (number == null || Match.tail(number).length() < 7) continue;
                String account = q.getString(4);
                out.add(new Entry(new Match.Call(at + "_" + Match.tail(number), number, at, seconds), direction, result, account == null ? "" : account));
            }
        }
        return out;
    }

    private static void recordings(Context c, Store s) throws IOException, JSONException {
        String folder = s.get("folder");
        if (folder.isEmpty() || !s.flag("recording")) return;
        ConnectivityManager net = c.getSystemService(ConnectivityManager.class);
        if (s.flag("wifi") && net.isActiveNetworkMetered()) return;
        JSONObject known = s.calls(); boolean any = false;
        for (Iterator<String> i = known.keys(); i.hasNext(); ) any |= "waiting".equals(known.getJSONObject(i.next()).optString("rec"));
        if (any) {
            List<Match.Call> all = new ArrayList<>();
            for (Entry e : log(c, since(s) - DAY)) all.add(e.call);
            List<Recording> files = new ArrayList<>();
            Uri tree = Uri.parse(folder);
            try { list(c.getContentResolver(), tree, DocumentsContract.getTreeDocumentId(tree), since(s), 0, files); }
            catch (SecurityException e) { s.set("folder", ""); s.set("problem", "Choose the recordings folder again."); return; }
            List<String> open = new ArrayList<>();
            for (Iterator<String> i = known.keys(); i.hasNext(); ) { String k = i.next(); if ("waiting".equals(known.getJSONObject(k).optString("rec"))) open.add(k); }
            for (String key : open) {
                JSONObject call = known.getJSONObject(key); Recording found = null;
                for (Recording f : files) if (key.equals(Match.owner(f.name, f.saved, all)) && (found == null || f.size > found.size)) found = f;
                try {
                    if (found != null) { send(c, s, call.getString("id"), found); call.put("rec", "uploaded"); }
                    else if (System.currentTimeMillis() - call.getLong("at") > DAY / 4) { Api.call(s, "POST", "/calls/" + call.getString("id") + "/not-found", new JSONObject()); call.put("rec", "not_found"); }
                } catch (Api.Failure e) {
                    if (e.status == 409) call.put("rec", "uploaded"); else if (e.status == 400 || e.status == 404) call.put("rec", "rejected"); else throw e;
                }
                s.calls(known);
            }
        }
        // Moves summaries forward even when nobody has the website open.
        try { Api.call(s, "POST", "/process", new JSONObject()); } catch (IOException e) { /* tried again next time */ }
    }

    private static void send(Context c, Store s, String id, Recording f) throws IOException, JSONException {
        // A file that is still growing is not finished yet.
        if (System.currentTimeMillis() - f.saved < 4_000) throw new IOException("Recording is still being saved");
        JSONObject u = Api.call(s, "POST", "/calls/" + id + "/upload", new JSONObject().put("filename", f.name).put("size", f.size));
        try (InputStream in = c.getContentResolver().openInputStream(f.uri)) { if (in == null) throw new IOException("Recording could not be opened"); Api.upload(u.getString("url"), u.getString("mime"), in, f.size); }
        Api.call(s, "POST", "/calls/" + id + "/uploaded", new JSONObject().put("path", u.getString("path")));
    }

    private static void list(ContentResolver r, Uri tree, String parent, long from, int depth, List<Recording> out) {
        String[] cols = {DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_MIME_TYPE, DocumentsContract.Document.COLUMN_LAST_MODIFIED, DocumentsContract.Document.COLUMN_SIZE};
        try (Cursor q = r.query(DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent), cols, null, null, null)) {
            while (q != null && q.moveToNext()) {
                String id = q.getString(0), name = q.getString(1);
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(q.getString(2))) { if (depth < 3) list(r, tree, id, from, depth + 1, out); }
                else if (name != null && name.toLowerCase().matches(".*\\.(mp3|m4a|mp4|aac|amr|ogg|opus|wav|3gp|3gpp|flac)$") && q.getLong(3) >= from && q.getLong(4) > 0) out.add(new Recording(DocumentsContract.buildDocumentUriUsingTree(tree, id), name, q.getLong(3), q.getLong(4)));
            }
        }
    }

    static String phoneName() { String m = Build.MANUFACTURER, n = Build.MODEL; return n.toLowerCase().startsWith(m.toLowerCase()) ? n : m + " " + n; }

    private Sync() { }
}
