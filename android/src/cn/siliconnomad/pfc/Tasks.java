package cn.siliconnomad.pfc;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Handler;
import android.os.Looper;
import org.json.JSONArray;
import org.json.JSONObject;

import java.time.OffsetDateTime;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Foreground/background task orchestration for collection, sync, and periodic alarms. */
final class Tasks {
    static final String ACTION_PERIODIC = "cn.siliconnomad.pfc.PERIODIC";
    private static final long PERIOD_MS = 15L * 60L * 1000L;
    private static final DateTimeFormatter CLOCK = DateTimeFormatter.ofPattern("MM-dd HH:mm:ss");
    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    interface Callback {
        void onDone(JSONObject result);
    }

    private Tasks() {}

    static ExecutorService executor() {
        return EXECUTOR;
    }

    static void postMain(Runnable runnable) {
        MAIN.post(runnable);
    }

    static JSONObject checkConnectionSync(Context ctx) {
        JSONObject out = new JSONObject();
        try {
            JSONObject res = ApiClient.get(ctx, "/api/v1/auth/me");
            JSONObject auth = res.optJSONObject("auth");
            if (auth == null) auth = new JSONObject();
            out.put("ok", true);
            out.put("role", auth.optString("role", "device"));
            out.put("device_id", auth.optString("device_id", AppConfig.deviceId(ctx)));
            out.put("device_name", auth.optString("device_name", AppConfig.deviceName(ctx)));
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("error", ApiClient.friendlyMessage(e));
            } catch (Exception ignored) {}
        }
        return out;
    }

    static JSONObject collectAndUploadSync(Context ctx) {
        JSONObject out = new JSONObject();
        String stamp = OffsetDateTime.now().truncatedTo(ChronoUnit.SECONDS).format(CLOCK);
        try {
            if (!AppConfig.hasToken(ctx)) {
                out.put("ok", false);
                out.put("error", "设备尚未配对");
                AppConfig.setLastCollect(ctx, "未配对 · " + stamp);
                return out;
            }
            JSONArray usage = Collector.collectUsage(ctx);
            JSONObject location = Collector.collectLocation(ctx);
            JSONArray events = new JSONArray();
            for (int i = 0; i < usage.length(); i++) events.put(usage.opt(i));
            if (location != null) events.put(location);
            Uploader.Result r = Uploader.upload(ctx, events);
            out.put("events", events.length());
            out.put("usage_events", usage.length());
            out.put("location", location != null);
            out.put("accepted", r.accepted);
            out.put("flushed", r.flushed);
            out.put("queued", r.queued);
            if (r.error != null) {
                out.put("ok", false);
                out.put("error", r.error);
                AppConfig.setLastCollect(ctx, "上报失败：" + r.error + " · 队列 " + r.queued + " · " + stamp);
            } else {
                out.put("ok", true);
                String summary = events.length() == 0 && r.flushed == 0
                        ? "暂无新事件"
                        : "上报 " + events.length() + " 条（接收 " + (r.accepted + r.flushed) + "）";
                if (r.queued > 0) summary += " · 队列 " + r.queued;
                summary += " · " + stamp;
                AppConfig.setLastCollect(ctx, summary);
                AppConfig.setLastSync(ctx, stamp);
            }
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("error", ApiClient.friendlyMessage(e));
                AppConfig.setLastCollect(ctx, "采集失败：" + out.optString("error") + " · " + stamp);
            } catch (Exception ignored) {}
        }
        return out;
    }

    static JSONObject syncRemindersSync(Context ctx) {
        JSONObject out = new JSONObject();
        try {
            if (!AppConfig.hasToken(ctx)) {
                out.put("ok", false);
                out.put("error", "设备尚未配对");
                return out;
            }
            JSONObject res = ApiClient.get(ctx, "/api/v1/reminders");
            int count = ReminderScheduler.apply(ctx, res);
            out.put("ok", true);
            out.put("scheduled", count);
            String stamp = OffsetDateTime.now().truncatedTo(ChronoUnit.SECONDS).format(CLOCK);
            AppConfig.setLastReminderSync(ctx, "已安排 " + count + " 项 · " + stamp);
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("error", ApiClient.friendlyMessage(e));
            } catch (Exception ignored) {}
        }
        return out;
    }

    static void collectNow(Context ctx, Callback cb) {
        Context app = ctx.getApplicationContext();
        EXECUTOR.execute(() -> {
            JSONObject result = collectAndUploadSync(app);
            if (cb != null) MAIN.post(() -> cb.onDone(result));
        });
    }

    static void syncReminders(Context ctx, Callback cb) {
        Context app = ctx.getApplicationContext();
        EXECUTOR.execute(() -> {
            JSONObject result = syncRemindersSync(app);
            if (cb != null) MAIN.post(() -> cb.onDone(result));
        });
    }

    static void checkConnection(Context ctx, Callback cb) {
        Context app = ctx.getApplicationContext();
        EXECUTOR.execute(() -> {
            JSONObject result = checkConnectionSync(app);
            if (cb != null) MAIN.post(() -> cb.onDone(result));
        });
    }

    static void periodicSync(Context ctx) {
        Context app = ctx.getApplicationContext();
        EXECUTOR.execute(() -> {
            try {
                if (AppConfig.autoCollect(app) && AppConfig.hasToken(app)) {
                    collectAndUploadSync(app);
                    syncRemindersSync(app);
                }
            } finally {
                AppConfig.setNextPeriodic(app, System.currentTimeMillis() + PERIOD_MS);
                ensurePeriodic(app);
            }
        });
    }

    static void ensurePeriodic(Context ctx) {
        Context app = ctx.getApplicationContext();
        AlarmManager am = (AlarmManager) app.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        Intent intent = new Intent(app, PeriodicReceiver.class).setAction(ACTION_PERIODIC);
        PendingIntent pi = PendingIntent.getBroadcast(app, 4301, intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        if (!AppConfig.autoCollect(app) || !AppConfig.hasToken(app)) {
            am.cancel(pi);
            AppConfig.setNextPeriodic(app, 0L);
            return;
        }
        long now = System.currentTimeMillis();
        long next = AppConfig.nextPeriodic(app);
        if (next <= now || next > now + 30L * 60L * 1000L) {
            next = now + PERIOD_MS;
            AppConfig.setNextPeriodic(app, next);
        }
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, pi);
    }
}