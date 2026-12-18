package cn.siliconnomad.pfc;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONArray;
import org.json.JSONObject;

/** Encrypted offline queue, capped at 300 events. */
final class QueueStore {
    private static final String KEY_QUEUE_ENC = "queue_enc";
    private static final String KEY_QUEUE_PLAIN = "queue_plain";
    private static final int MAX_EVENTS = 300;

    private QueueStore() {}

    private static JSONArray read(Context ctx) {
        SharedPreferences p = AppConfig.prefs(ctx);
        String raw = null;
        String enc = p.getString(KEY_QUEUE_ENC, "");
        if (enc != null && !enc.isEmpty()) {
            try {
                raw = KeystoreCrypto.decrypt(enc);
            } catch (Exception ignored) {
                raw = null;
            }
        }
        if (raw == null) raw = p.getString(KEY_QUEUE_PLAIN, "[]");
        try {
            JSONArray array = new JSONArray(raw == null ? "[]" : raw);
            // Dedupe by event_id while preserving order.
            JSONArray clean = new JSONArray();
            java.util.HashSet<String> seen = new java.util.HashSet<>();
            for (int i = 0; i < array.length(); i++) {
                JSONObject ev = array.optJSONObject(i);
                if (ev == null) continue;
                String id = ev.optString("event_id", "");
                if (id.isEmpty() || seen.contains(id)) continue;
                seen.add(id);
                clean.put(ev);
            }
            return clean;
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    private static void write(Context ctx, JSONArray array) {
        SharedPreferences.Editor editor = AppConfig.prefs(ctx).edit();
        try {
            editor.putString(KEY_QUEUE_ENC, KeystoreCrypto.encrypt(array.toString()));
            editor.remove(KEY_QUEUE_PLAIN);
        } catch (Exception e) {
            editor.putString(KEY_QUEUE_PLAIN, array.toString());
        }
        editor.apply();
    }

    static int size(Context ctx) {
        return read(ctx).length();
    }

    static void enqueue(Context ctx, JSONArray events) {
        if (events == null || events.length() == 0) return;
        JSONArray current = read(ctx);
        java.util.HashSet<String> seen = new java.util.HashSet<>();
        for (int i = 0; i < current.length(); i++) {
            JSONObject ev = current.optJSONObject(i);
            if (ev != null) seen.add(ev.optString("event_id", ""));
        }
        for (int i = 0; i < events.length(); i++) {
            JSONObject ev = events.optJSONObject(i);
            if (ev == null) continue;
            String id = ev.optString("event_id", "");
            if (seen.contains(id)) continue;
            seen.add(id);
            current.put(ev);
        }
        while (current.length() > MAX_EVENTS) {
            current = sliceFrom(current, 1);
        }
        write(ctx, current);
    }

    private static JSONArray sliceFrom(JSONArray src, int start) {
        JSONArray out = new JSONArray();
        for (int i = start; i < src.length(); i++) out.put(src.opt(i));
        return out;
    }

    static int flush(Context ctx) throws Exception {
        JSONArray pending = read(ctx);
        if (pending.length() == 0) return 0;
        int sent = 0;
        while (pending.length() > 0) {
            int take = Math.min(100, pending.length());
            JSONArray chunk = new JSONArray();
            for (int i = 0; i < take; i++) chunk.put(pending.opt(i));
            JSONObject body = new JSONObject();
            body.put("device_id", AppConfig.deviceId(ctx));
            body.put("events", chunk);
            JSONObject res = ApiClient.post(ctx, "/api/v1/ingest/batch", body);
            sent += res.optInt("accepted", 0);
            pending = sliceFrom(pending, take);
            write(ctx, pending);
        }
        return sent;
    }
}