package in.sheetflow.calls;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONException;
import org.json.JSONObject;

/** What the app remembers on this phone. */
final class Store {
    private final SharedPreferences p;
    Store(Context c) { p = c.getApplicationContext().getSharedPreferences("sheetflow", Context.MODE_PRIVATE); }

    String get(String k) { return p.getString(k, ""); }
    void set(String k, String v) { p.edit().putString(k, v).apply(); }
    boolean flag(String k) { return p.getBoolean(k, false); }
    void flag(String k, boolean v) { p.edit().putBoolean(k, v).apply(); }
    long time(String k) { return p.getLong(k, 0); }
    void time(String k, long v) { p.edit().putLong(k, v).apply(); }
    boolean paired() { return !get("token").isEmpty(); }
    void clear() { p.edit().clear().apply(); }

    /** Calls already handled: key to {id, status, rec, number, at}. */
    JSONObject calls() { try { return new JSONObject(p.getString("calls", "{}")); } catch (JSONException e) { return new JSONObject(); } }
    void calls(JSONObject o) { p.edit().putString("calls", o.toString()).commit(); }
}
