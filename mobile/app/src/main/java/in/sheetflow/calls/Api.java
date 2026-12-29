package in.sheetflow.calls;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONException;
import org.json.JSONObject;

/** Talks to the CRM website. The app holds no Supabase, Sarvam or Claude key. */
final class Api {
    static final class Failure extends IOException { final int status; Failure(int status, String message) { super(message); this.status = status; } }

    static JSONObject call(Store s, String method, String path, JSONObject body) throws IOException { return call(s.get("site"), s.get("token"), method, path, body, 25_000); }

    static JSONObject call(String site, String token, String method, String path, JSONObject body, int timeout) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(site + "/api/phone" + path).openConnection();
        try {
            c.setRequestMethod(method); c.setConnectTimeout(Math.min(timeout, 15_000)); c.setReadTimeout(timeout); c.setInstanceFollowRedirects(false);
            c.setRequestProperty("Accept", "application/json");
            if (!token.isEmpty()) c.setRequestProperty("Authorization", "Bearer " + token);
            if (body != null) { c.setDoOutput(true); c.setRequestProperty("Content-Type", "application/json"); try (OutputStream o = c.getOutputStream()) { o.write(body.toString().getBytes(StandardCharsets.UTF_8)); } }
            int status = c.getResponseCode();
            String text = read(status < 400 ? c.getInputStream() : c.getErrorStream());
            JSONObject json;
            try { json = new JSONObject(text); } catch (JSONException e) { throw new Failure(status < 400 ? 502 : status, "This address did not answer like SheetFlow. Check the site address."); }
            if (status >= 300) throw new Failure(status, json.optString("error", "Request failed"));
            return json;
        } finally { c.disconnect(); }
    }

    static void upload(String url, String mime, InputStream file, long size) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        try {
            c.setRequestMethod("PUT"); c.setDoOutput(true); c.setConnectTimeout(15_000); c.setReadTimeout(60_000); c.setFixedLengthStreamingMode(size); c.setRequestProperty("Content-Type", mime);
            try (OutputStream o = c.getOutputStream()) { byte[] b = new byte[32_768]; int n; while ((n = file.read(b)) > 0) o.write(b, 0, n); }
            int status = c.getResponseCode();
            if (status >= 300) throw new Failure(status, "The recording could not be uploaded");
        } finally { c.disconnect(); }
    }

    private static String read(InputStream in) throws IOException {
        if (in == null) return "";
        try (InputStream i = in) { ByteArrayOutputStream o = new ByteArrayOutputStream(); byte[] b = new byte[8192]; int n; while ((n = i.read(b)) > 0) o.write(b, 0, n); return new String(o.toByteArray(), StandardCharsets.UTF_8); }
    }

    private Api() { }
}
