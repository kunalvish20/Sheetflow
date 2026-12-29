package in.sheetflow.calls;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.telecom.PhoneAccount;
import android.telecom.PhoneAccountHandle;
import android.telecom.TelecomManager;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import java.net.URLEncoder;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

public class MainActivity extends Activity {
    private static final int PERMISSIONS = 1, FOLDER = 2;
    private static final String[][] TABS = {{"home", "Today"}, {"missed", "Call back"}, {"calls", "Calls"}, {"settings", "Settings"}};
    private final ExecutorService work = Executors.newSingleThreadExecutor();
    private Store store; private LinearLayout page; private String screen = "home", number = "", linkSite = "", linkCode = ""; private JSONObject home;

    private interface Job { JSONObject run() throws Exception; }
    private interface Done { void with(JSONObject r) throws JSONException; }

    @Override protected void onCreate(Bundle b) { super.onCreate(b); store = new Store(this); if (b != null) { screen = b.getString("screen", "home"); number = b.getString("number", ""); } read(getIntent()); }
    @Override protected void onSaveInstanceState(Bundle b) { super.onSaveInstanceState(b); b.putString("screen", screen); b.putString("number", number); }
    @Override protected void onNewIntent(Intent i) { super.onNewIntent(i); setIntent(i); read(i); }
    @Override protected void onResume() { super.onResume(); show(); if (store.paired() && Sync.allowed(this)) { SyncJob.regular(this); sync(false); } }
    @Override protected void onDestroy() { super.onDestroy(); work.shutdown(); }
    @SuppressWarnings("deprecation") @Override public void onBackPressed() { if (screen.equals("home")) super.onBackPressed(); else go(screen.equals("lead") ? "calls" : "home"); }

    private void read(Intent i) {
        String n = i.getStringExtra("number"); if (n != null && !n.isEmpty()) { number = n; screen = "lead"; i.removeExtra("number"); }
        Uri u = i.getData();
        // A link only fills in the form. The person still checks the address and presses Connect.
        if (u != null && "sheetflow".equals(u.getScheme()) && !store.paired()) { linkSite = text(u.getQueryParameter("site")); linkCode = text(u.getQueryParameter("code")); }
    }
    private static String text(String s) { return s == null ? "" : s; }
    private void go(String to) { screen = to; show(); }

    // ── Work off the main thread ──
    private void run(Job job, Done done, Done failed) {
        work.execute(() -> {
            JSONObject r = null; String error = null; boolean out = false;
            try { r = job.run(); } catch (Api.Failure e) { error = e.getMessage(); out = e.status == 401; } catch (java.io.IOException e) { error = "No connection. Check the internet and try again."; } catch (Exception e) { error = "Something went wrong. Try again."; }
            JSONObject result = r; String message = error; boolean signedOut = out;
            runOnUiThread(() -> {
                if (isDestroyed()) return;
                if (signedOut && store.paired()) { store.set("token", ""); toast(message); go("home"); return; }
                try { if (message == null) done.with(result); else if (failed != null) failed.with(new JSONObject().put("error", message)); else toast(message); } catch (JSONException e) { toast("Something went wrong. Try again."); }
            });
        });
    }
    private void sync(boolean say) { run(() -> { Sync.run(this); return Api.call(store, "GET", "/home", null); }, r -> { home = r; store.flag("recording", r.optBoolean("recording")); if (!screen.equals("lead") && !screen.equals("settings")) show(); if (say) toast("Up to date"); }, r -> { if (say) toast(r.getString("error")); else if (home == null && !screen.equals("lead") && !screen.equals("settings")) { page.removeAllViews(); note(r.getString("error"), true); button("Try again", true, v -> sync(true)); } }); }
    private void toast(String s) { Toast.makeText(this, s, Toast.LENGTH_LONG).show(); }

    // ── Small view helpers ──
    private int dp(float v) { return Math.round(v * getResources().getDisplayMetrics().density); }
    private TextView label(String s, float size, int color, boolean bold) { TextView t = new TextView(this); t.setText(s); t.setTextSize(size); t.setTextColor(getColor(color)); if (bold) t.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL)); t.setLineSpacing(0, 1.15f); return t; }
    private LinearLayout column() { LinearLayout l = new LinearLayout(this); l.setOrientation(LinearLayout.VERTICAL); return l; }
    private LinearLayout.LayoutParams space(int top) { LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(-1, -2); p.topMargin = dp(top); return p; }
    private GradientDrawable shape(int fill, int radius, boolean line) { GradientDrawable d = new GradientDrawable(); d.setColor(getColor(fill)); d.setCornerRadius(dp(radius)); if (line) d.setStroke(dp(1), getColor(R.color.line)); return d; }
    private LinearLayout card() { LinearLayout l = column(); l.setPadding(dp(16), dp(14), dp(16), dp(14)); l.setBackground(shape(R.color.card, 12, true)); page.addView(l, space(12)); return l; }
    private void tap(View v, View.OnClickListener f) { v.setForeground(new RippleDrawable(ColorStateList.valueOf(getColor(R.color.line)), null, shape(R.color.card, 12, false))); v.setClickable(true); v.setFocusable(true); v.setOnClickListener(f); }
    private void title(String s) { TextView t = label(s, 24, R.color.ink, true); if (Build.VERSION.SDK_INT >= 28) t.setAccessibilityHeading(true); page.addView(t, space(8)); }
    private void note(String s, boolean late) { page.addView(label(s, 15, late ? R.color.late : R.color.muted, false), space(12)); }
    private Button make(String s, boolean primary, View.OnClickListener f) { Button b = new Button(this); b.setText(s); b.setAllCaps(false); b.setTextSize(15); b.setMinHeight(dp(48)); b.setStateListAnimator(null); b.setTextColor(getColor(primary ? R.color.onbrand : R.color.ink)); b.setBackground(new RippleDrawable(ColorStateList.valueOf(getColor(R.color.line)), shape(primary ? R.color.brand : R.color.card, 10, !primary), null)); b.setOnClickListener(f); return b; }
    private Button button(String s, boolean primary, View.OnClickListener f) { Button b = make(s, primary, f); page.addView(b, space(12)); return b; }
    private EditText input(LinearLayout to, String name, String value, int type) { to.addView(label(name, 14, R.color.muted, false), space(12)); EditText e = new EditText(this); e.setText(value); e.setInputType(type); e.setSingleLine(true); e.setTextColor(getColor(R.color.ink)); e.setContentDescription(name); to.addView(e, space(0)); return e; }
    private void loading() { ProgressBar p = new ProgressBar(this); page.addView(p, space(40)); }

    // ── Screens ──
    private void show() {
        LinearLayout root = column(); root.setFitsSystemWindows(true); ScrollView scroll = new ScrollView(this); scroll.setFillViewport(true);
        page = column(); page.setPadding(dp(18), dp(12), dp(18), dp(28)); scroll.addView(page); root.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
        if (!store.paired()) { setContentView(root); connect(); return; }
        LinearLayout bar = new LinearLayout(this); bar.setBackgroundColor(getColor(R.color.card));
        for (String[] t : TABS) {
            boolean on = t[0].equals(screen) || (screen.equals("lead") && t[0].equals("calls")); int waiting = t[0].equals("missed") && home != null ? home.optJSONArray("missed").length() : 0;
            TextView v = label(t[1] + (waiting > 0 ? " (" + waiting + ")" : ""), 13.5f, on ? R.color.brand : R.color.muted, on); v.setGravity(Gravity.CENTER); v.setMinHeight(dp(56)); v.setSelected(on); tap(v, x -> go(t[0])); bar.addView(v, new LinearLayout.LayoutParams(0, -2, 1));
        }
        root.addView(bar); setContentView(root);
        if (!Sync.allowed(this) && !screen.equals("settings")) { permission(); return; }
        switch (screen) { case "missed": missed(); break; case "calls": calls(); break; case "lead": lead(); break; case "settings": settings(); break; default: today(); }
    }

    private void connect() {
        title("Connect to SheetFlow");
        note("In the CRM website open Calls → Phones and press Get a code.", false);
        EditText site = input(page, "Site address", linkSite.isEmpty() ? store.get("site") : linkSite, InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI), code = input(page, "Code", linkCode, InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS);
        LinearLayout c = card(); c.addView(label("What this app sends to your company", 15, R.color.ink, true));
        c.addView(label("• Numbers, times and lengths of new calls on this phone. The CRM saves only calls with its own leads.\n• Recordings of calls with leads, only if your admin turns this on and you choose the folder.\n\nCalls from before today are not read. You can stop at any time in Settings.", 14, R.color.muted, false), space(6));
        Button b = button("Agree and connect", true, null);
        b.setOnClickListener(v -> {
            String address = site.getText().toString().trim().replaceAll("/+$", ""); if (!address.contains("://")) address = "https://" + address;
            Uri u = Uri.parse(address); if (!"https".equals(u.getScheme()) || u.getHost() == null) { toast("Enter the site address, for example https://crm.example.com"); return; }
            String base = "https://" + u.getEncodedAuthority(); b.setEnabled(false); b.setText("Connecting…");
            run(() -> Api.call(base, "", "POST", "/pair", new JSONObject().put("code", code.getText().toString()).put("name", Sync.phoneName()).put("android", Build.VERSION.RELEASE).put("app_version", BuildConfig.VERSION_NAME), 25_000),
                r -> { store.clear(); store.set("site", base); store.set("token", r.getString("token")); store.set("name", r.getString("name")); store.time("paired", java.time.LocalDate.now().atStartOfDay(java.time.ZoneId.systemDefault()).toInstant().toEpochMilli()); linkSite = linkCode = ""; home = null; screen = "home"; show(); ask(); },
                r -> { b.setEnabled(true); b.setText("Agree and connect"); toast(r.getString("error")); });
        });
    }
    private void ask() { List<String> p = new ArrayList<>(); p.add(Manifest.permission.READ_CALL_LOG); p.add(Manifest.permission.READ_PHONE_STATE); if (Build.VERSION.SDK_INT >= 33) p.add(Manifest.permission.POST_NOTIFICATIONS); requestPermissions(p.toArray(new String[0]), PERMISSIONS); }
    private void permission() {
        title("Allow call history"); note("The app needs Call logs and Phone access to save your calls in the CRM.", false); button("Allow", true, v -> ask());
        note("If Android shows no question, open the app settings → Permissions and allow Call logs and Phone. On some phones you must first press the three dots → Allow restricted settings.", false); button("Open app settings", false, v -> open(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()))));
    }
    @Override public void onRequestPermissionsResult(int code, String[] names, int[] results) { super.onRequestPermissionsResult(code, names, results); show(); }

    private void today() {
        title("Hello, " + store.get("name").split("[ @]")[0]);
        if (!store.get("problem").isEmpty()) note(store.get("problem"), true);
        if (home == null) { loading(); return; }
        if (home.optBoolean("recording") && store.get("folder").isEmpty()) { LinearLayout c = card(); c.addView(label("Choose the recordings folder", 16, R.color.ink, true)); c.addView(label("Turn on automatic call recording in your phone's own Phone app, then choose the folder where it saves the files.", 14, R.color.muted, false), space(4)); c.addView(make("Choose folder", true, v -> folder()), space(10)); }
        JSONObject t = home.optJSONObject("today"), m = home.optJSONObject("month"); LinearLayout c = card();
        c.addView(label(t.optInt("answered") + " conversations today", 20, R.color.ink, true)); c.addView(label(Text.talk(t.optInt("talk")) + " talk time · " + t.optInt("calls") + " calls · " + t.optInt("missed") + " missed", 14, R.color.muted, false), space(2));
        double won = m.optDouble("revenue"), target = m.optDouble("target"); LinearLayout g = card();
        g.addView(label(Text.money(won) + " won this month", 20, R.color.ink, true));
        if (target > 0) { ProgressBar p = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal); p.setMax(100); p.setProgress((int) Math.min(100, won / target * 100)); p.setProgressTintList(ColorStateList.valueOf(getColor(R.color.brand))); g.addView(p, space(8)); g.addView(label(Math.round(won / target * 100) + "% of " + Text.money(target) + " target", 14, R.color.muted, false), space(2)); }
        else g.addView(label(m.optInt("won") + " deals won", 14, R.color.muted, false), space(2));
        int waiting = home.optJSONArray("missed").length(); if (waiting > 0) button("Call back " + waiting + (waiting == 1 ? " person" : " people"), true, v -> go("missed"));
        page.addView(label("Latest calls", 16, R.color.ink, true), space(22)); rows(home.optJSONArray("recent"), 6);
    }
    private void missed() { title("Call back"); if (home == null) { loading(); return; } JSONArray a = home.optJSONArray("missed"); if (a.length() == 0) note("Nobody is waiting for a call back.", false); rows(a, 50); }
    private void calls() {
        title("Calls"); if (home == null) { loading(); return; }
        JSONObject known = store.calls(); List<String> seen = new ArrayList<>();
        for (Iterator<String> i = known.keys(); i.hasNext(); ) { JSONObject x = known.optJSONObject(i.next()); String n = x.optString("number"); if (!"unknown".equals(x.optString("status")) || seen.contains(Match.tail(n)) || seen.size() >= 5 || x.optLong("at") < System.currentTimeMillis() - 86_400_000L) continue; seen.add(Match.tail(n)); if (seen.size() == 1) page.addView(label("Not in the CRM. Only you can see these here.", 14, R.color.muted, false), space(14)); LinearLayout c = card(); c.addView(label(n, 16, R.color.ink, true)); c.addView(make("Add as lead", false, v -> add(n)), space(8)); }
        page.addView(label("With your leads", 16, R.color.ink, true), space(22)); JSONArray a = home.optJSONArray("recent"); if (a.length() == 0) note("Calls with your leads appear here after they end.", false); rows(a, 60);
    }
    private void rows(JSONArray a, int max) {
        for (int i = 0; i < Math.min(max, a.length()); i++) {
            JSONObject x = a.optJSONObject(i); boolean late = x.optBoolean("needs_callback"); LinearLayout c = card(); String company = text(x.isNull("company") ? "" : x.optString("company"));
            c.addView(label(x.optString("lead_name") + (company.isEmpty() ? "" : " · " + company), 16, R.color.ink, true));
            c.addView(label(Text.kind(x.optString("direction"), x.optString("result")) + " · " + Text.when(x.optString("started_at")) + (x.optInt("duration") > 0 ? " · " + Text.talk(x.optInt("duration")) : ""), 14, late ? R.color.late : R.color.muted, false), space(2));
            String extra = (x.optInt("conversation_no") > 0 ? Text.nth(x.optInt("conversation_no")) + " conversation" : "") + (x.isNull("stage") ? "" : (x.optInt("conversation_no") > 0 ? " · " : "") + Text.stage(x.optString("stage"))); if (!extra.isEmpty()) c.addView(label(extra, 14, R.color.muted, false), space(2));
            if (!x.optString("summary").isEmpty()) c.addView(label(x.optString("summary"), 15, R.color.ink, false), space(6));
            String n = x.optString("phone"); tap(c, v -> { number = n; go("lead"); });
        }
    }
    private void lead() {
        button("Back", false, v -> go("calls")); loading(); String n = number;
        run(() -> Api.call(store, "GET", "/context?number=" + URLEncoder.encode(n, "UTF-8"), null), r -> {
            if (!screen.equals("lead") || !n.equals(number)) return; page.removeAllViews(); button("Back", false, v -> go("calls")); JSONObject l = r.optJSONObject("lead");
            if (l == null) { title(n); note(r.optBoolean("limited") ? "This lead belongs to another person." : "This number is not in the CRM.", false); dial(n); if (!r.optBoolean("known")) button("Add as lead", false, v -> add(n)); return; }
            title(l.optString("name")); String company = l.isNull("company") ? "" : l.optString("company"), value = l.isNull("deal_value") || l.optDouble("deal_value") <= 0 ? "" : " · " + Text.money(l.optDouble("deal_value"));
            if (!company.isEmpty()) note(company, false); LinearLayout c = card(); int k = r.optInt("conversations");
            c.addView(label(Text.stage(l.optString("stage")) + value, 17, R.color.ink, true)); c.addView(label(k == 0 ? "No conversation yet" : k + (k == 1 ? " conversation · " : " conversations · ") + Text.talk(r.optInt("talk")) + " in total", 14, R.color.muted, false), space(2));
            JSONArray a = r.getJSONArray("calls"); String next = ""; for (int i = 0; i < a.length() && next.isEmpty(); i++) next = a.getJSONObject(i).optString("next_step"); if (!next.isEmpty()) c.addView(label("Next step: " + next, 15, R.color.ink, false), space(8));
            dial(n); page.addView(label("History", 16, R.color.ink, true), space(22)); if (a.length() == 0) note("No calls yet.", false);
            for (int i = 0; i < a.length(); i++) {
                JSONObject x = a.getJSONObject(i); LinearLayout h = card(); h.addView(label(Text.when(x.optString("started_at")), 15, R.color.ink, true)); h.addView(label(Text.kind(x.optString("direction"), x.optString("result")) + (x.optInt("duration") > 0 ? " · " + Text.talk(x.optInt("duration")) : "") + " · " + x.optString("member_name"), 14, R.color.muted, false), space(2));
                if (!x.optString("summary").isEmpty()) h.addView(label(x.optString("summary"), 15, R.color.ink, false), space(6)); if (!x.optString("note").isEmpty()) h.addView(label("Note: " + x.optString("note"), 15, R.color.ink, false), space(6));
                if (own(x.optString("id"))) { String id = x.optString("id"), old = x.optString("note"); h.addView(make(old.isEmpty() ? "Add note" : "Change note", false, v -> note(id, old)), space(8)); }
            }
        }, r -> { if (!screen.equals("lead")) return; page.removeAllViews(); button("Back", false, v -> go("calls")); note(r.getString("error"), true); button("Try again", true, v -> show()); });
    }
    /** Notes can be written only on calls made with this account. */
    private boolean own(String id) { JSONArray a = home == null ? null : home.optJSONArray("recent"); for (int i = 0; a != null && i < a.length(); i++) if (id.equals(a.optJSONObject(i).optString("id"))) return true; return false; }
    private void dial(String n) { LinearLayout r = new LinearLayout(this); r.addView(make("Call", true, v -> open(new Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", n, null)))), new LinearLayout.LayoutParams(0, -2, 1)); LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1); p.leftMargin = dp(10); r.addView(make("WhatsApp", false, v -> open(new Intent(Intent.ACTION_VIEW, Uri.parse("https://wa.me/" + n.replaceAll("\\D", ""))))), p); page.addView(r, space(12)); }
    private void open(Intent i) { try { startActivity(i); } catch (ActivityNotFoundException e) { toast("No app can open this."); } }
    private LinearLayout form() { LinearLayout l = column(); l.setPadding(dp(24), dp(4), dp(24), 0); return l; }
    private void note(String id, String old) { LinearLayout l = form(); EditText e = input(l, "What was said", old, InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES | InputType.TYPE_TEXT_FLAG_MULTI_LINE); e.setSingleLine(false); e.setMinLines(3); new AlertDialog.Builder(this).setTitle("Call note").setView(l).setNegativeButton("Cancel", null).setPositiveButton("Save", (d, w) -> run(() -> Api.call(store, "POST", "/calls/" + id + "/note", new JSONObject().put("note", e.getText().toString())), r -> { toast("Note saved"); show(); }, null)).show(); }
    private void add(String n) {
        LinearLayout l = form(); EditText name = input(l, "Name", "", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_WORDS), company = input(l, "Company", "", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_WORDS);
        new AlertDialog.Builder(this).setTitle("Add " + n).setView(l).setNegativeButton("Cancel", null).setPositiveButton("Add lead", (d, w) -> run(() -> {
            Api.call(store, "POST", "/leads", new JSONObject().put("name", name.getText().toString()).put("company", company.getText().toString()).put("number", n));
            // Forget the "unknown" answer, so the calls with this number are sent now.
            synchronized (Sync.class) { JSONObject known = store.calls(); for (Iterator<String> i = known.keys(); i.hasNext(); ) { JSONObject x = known.getJSONObject(i.next()); if ("unknown".equals(x.optString("status")) && Match.tail(x.optString("number")).equals(Match.tail(n))) i.remove(); } store.calls(known); }
            Sync.run(this); return Api.call(store, "GET", "/home", null);
        }, r -> { home = r; toast("Lead added"); show(); }, null)).show();
    }

    private void settings() {
        title("Settings"); long synced = store.time("synced"); note(store.get("name") + "\n" + store.get("site") + "\n" + (synced == 0 ? "Not synced yet" : "Last sync " + Text.when(java.time.Instant.ofEpochMilli(synced).toString())), false); if (!store.get("problem").isEmpty()) note(store.get("problem"), true);
        button("Sync now", true, v -> { toast("Syncing…"); sync(true); });
        LinearLayout c = card(); c.addView(label("Recordings", 16, R.color.ink, true)); String f = store.get("folder");
        c.addView(label(!store.flag("recording") ? "Your admin has not turned on call recording." : f.isEmpty() ? "No folder chosen." : "Folder: " + Uri.decode(Uri.parse(f).getLastPathSegment()), 14, R.color.muted, false), space(4)); if (store.flag("recording")) { c.addView(make(f.isEmpty() ? "Choose folder" : "Change folder", false, v -> folder()), space(8)); check(c, "Send recordings on Wi-Fi only", "wifi"); }
        sims(); LinearLayout n = card(); n.addView(label("Incoming calls", 16, R.color.ink, true)); check(n, "Do not show who is calling", "quiet");
        LinearLayout b = card(); b.addView(label("If calls arrive late", 16, R.color.ink, true)); b.addView(label("Set the battery use of SheetFlow Calls to Unrestricted, so the phone does not stop it.", 14, R.color.muted, false), space(4)); b.addView(make("Battery settings", false, v -> open(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))), space(8));
        button("Disconnect this phone", false, v -> new AlertDialog.Builder(this).setTitle("Disconnect this phone?").setMessage("New calls are no longer sent to the CRM. Calls already saved stay there.").setNegativeButton("Cancel", null).setPositiveButton("Disconnect", (d, w) -> run(() -> { Api.call(store, "DELETE", "", null); return new JSONObject(); }, r -> { SyncJob.stop(this); store.clear(); home = null; go("home"); }, null)).show());
    }
    private void check(LinearLayout to, String name, String key) { CheckBox b = new CheckBox(this); b.setText(name); b.setTextSize(15); b.setTextColor(getColor(R.color.ink)); b.setMinHeight(dp(48)); b.setChecked(store.flag(key)); b.setOnCheckedChangeListener((v, on) -> store.flag(key, on)); to.addView(b, space(4)); }
    /** With two SIMs, only the work SIM should reach the CRM. */
    private void sims() {
        if (checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) return;
        TelecomManager t = getSystemService(TelecomManager.class); List<PhoneAccountHandle> list = t.getCallCapablePhoneAccounts(); if (list.size() < 2) return;
        List<String> ids = new ArrayList<>(), names = new ArrayList<>(); ids.add(""); names.add("All SIMs"); for (PhoneAccountHandle h : list) { PhoneAccount a = t.getPhoneAccount(h); ids.add(h.getId()); names.add(a == null || a.getLabel() == null ? "SIM " + ids.size() : a.getLabel().toString()); }
        int now = Math.max(0, ids.indexOf(store.get("sim"))); LinearLayout c = card(); c.addView(label("Work SIM", 16, R.color.ink, true)); c.addView(label("Calls are sent from: " + names.get(now), 14, R.color.muted, false), space(4));
        c.addView(make("Change", false, v -> new AlertDialog.Builder(this).setTitle("Work SIM").setSingleChoiceItems(names.toArray(new String[0]), now, (d, i) -> { store.set("sim", ids.get(i)); d.dismiss(); show(); }).show()), space(8));
    }
    @SuppressWarnings("deprecation") private void folder() { try { startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION), FOLDER); } catch (ActivityNotFoundException e) { toast("This phone cannot choose folders."); } }
    @SuppressWarnings("deprecation") @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data); if (code != FOLDER || result != RESULT_OK || data == null || data.getData() == null) return;
        getContentResolver().takePersistableUriPermission(data.getData(), Intent.FLAG_GRANT_READ_URI_PERMISSION); store.set("folder", data.getData().toString()); store.set("problem", ""); toast("Folder saved");
    }
}
