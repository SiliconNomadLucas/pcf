package cn.siliconnomad.pfc;

import android.content.Context;
import org.json.JSONArray;
import org.json.JSONObject;

/** Uploads events, falling back to the encrypted offline queue on failure. */
final class Uploader {
    static final class Result {
        int accepted;
        int flushed;
        int queued;
        String error;
    }

    private Uploader() {}

    static Result upload(Context ctx, JSONArray events) {
        Result r = new Result();
        if (!AppConfig.hasToken(ctx)) {
            if (!AppConfig.hasToken(ctx)) {
                if (events != null && events.length() > 0) QueueStore.enqueue(ctx, events);
                r.queued = QueueStore.size(ctx);
                r.error = "设备尚未配对";
                return r;
            }
        }
        try {
            r.flushed = QueueStore.flush(ctx);
            if (events != null && events.length() > 0) {
                JSONObject body = new JSONObject();
                body.put("device_id", AppConfig.deviceId(ctx));
                body.put("events", events);
                JSONObject res = ApiClient.post(ctx, "/api/v1/ingest/batch", body);
                r.accepted = res.optInt("accepted", 0);
            }
            r.queued = QueueStore.size(ctx);
            return r;
        } catch (Exception e) {
            if (events != null && events.length() > 0) QueueStore.enqueue(ctx, events);
            r.queued = QueueStore.size(ctx);
            r.error = ApiClient.friendlyMessage(e);
            return r;
        }
    }
}