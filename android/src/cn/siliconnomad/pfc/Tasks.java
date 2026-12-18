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
            // 持续足迹服务运行时由其负责停留/出行分段上报，周期任务不再重复上报单点位置
            JSONObject location = LocationTrackService.isRunning() ? null : Collector.collectLocation(ctx);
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

    private static JSONObject deviceSlot(String key, String label, String activity, String state, String detail) {
        JSONObject o = new JSONObject();
        try {
            o.put("key", key);
            o.put("label", label);
            o.put("activity", activity);
            o.put("state", state);
            o.put("detail", detail);
        } catch (Exception ignored) {}
        return o;
    }

    private static String relativeSeen(String value, long nowMs) {
        if (value == null || value.isEmpty()) return "从未上线";
        try {
            long then = OffsetDateTime.parse(value.replace("Z", "+00:00")).toInstant().toEpochMilli();
            long diff = Math.max(0L, nowMs - then);
            long minutes = diff / 60000L;
            if (minutes < 1) return "刚刚活跃";
            if (minutes < 60) return minutes + " 分钟前活跃";
            long hours = minutes / 60;
            if (hours < 24) return hours + " 小时前活跃";
            return (hours / 24) + " 天前活跃";
        } catch (Exception e) {
            return "时间未知";
        }
    }

    private static JSONObject pickPoolDevice(JSONArray pool, String desired) {
        if (pool == null || pool.length() == 0) return null;
        JSONObject best = null;
        int bestScore = -1;
        long bestTs = -1L;
        for (int i = 0; i < pool.length(); i++) {
            JSONObject d = pool.optJSONObject(i);
            if (d == null) continue;
            String activity = d.optBoolean("online", false) ? "online" : d.optString("activity", "");
            int score = "online".equals(activity) ? 300 : "recent".equals(activity) ? 200 : "offline".equals(activity) ? 100 : 0;
            if (desired.equals(d.optString("category", ""))) score += 50;
            if (d.optBoolean("is_current", false)) score += 20;
            if (d.optBoolean("online", false)) score += 5;
            long ts = -1L;
            try {
                ts = OffsetDateTime.parse(d.optString("last_seen_at", "").replace("Z", "+00:00"))
                        .toInstant().toEpochMilli();
            } catch (Exception ignored) {}
            if (score > bestScore || (score == bestScore && ts > bestTs)) {
                best = d;
                bestScore = score;
                bestTs = ts;
            }
        }
        return best;
    }

    static JSONArray summarizeDeviceStatus(JSONObject data, boolean failed, boolean unconfigured) {
        JSONArray out = new JSONArray();
        if (unconfigured) {
            out.put(deviceSlot("server", "服务器", "unknown", "未连接", "请先在设置中配对设备"));
            out.put(deviceSlot("computer", "电脑", "unknown", "未连接", "请先在设置中配对设备"));
            out.put(deviceSlot("phone", "手机", "unknown", "未连接", "请先在设置中配对设备"));
            return out;
        }
        JSONObject server = data == null ? null : data.optJSONObject("server");
        if (failed || server == null || !"online".equals(server.optString("status", ""))) {
            out.put(deviceSlot("server", "服务器", "offline", "离线", "无法连接 Hub"));
            out.put(deviceSlot("computer", "电脑", "unknown", "未知", "无法连接 Hub"));
            out.put(deviceSlot("phone", "手机", "unknown", "未知", "无法连接 Hub"));
            return out;
        }
        String apiVersion = server.optString("api_version", "");
        out.put(deviceSlot("server", "服务器", "online", "在线",
                apiVersion.isEmpty() ? "Hub 服务正常" : "Hub 服务正常 · API " + apiVersion));

        JSONArray devices = data.optJSONArray("devices");
        JSONArray computerPool = new JSONArray();
        JSONArray phonePool = new JSONArray();
        if (devices != null) {
            for (int i = 0; i < devices.length(); i++) {
                JSONObject d = devices.optJSONObject(i);
                if (d == null) continue;
                String category = d.optString("category", "");
                if ("computer".equals(category) || "plugin".equals(category)) computerPool.put(d);
                else if ("phone".equals(category)) phonePool.put(d);
            }
        }
        out.put(statusRow("computer", "电脑", "computer", computerPool));
        out.put(statusRow("phone", "手机", "phone", phonePool));
        return out;
    }

    private static JSONObject statusRow(String key, String label, String desired, JSONArray pool) {
        JSONObject dev = pickPoolDevice(pool, desired);
        if (dev == null) return deviceSlot(key, label, "unknown", "未绑定", "未找到已配对设备");
        String activity = dev.optBoolean("online", false) || "online".equals(dev.optString("activity", ""))
                ? "online" : ("recent".equals(dev.optString("activity", "")) ? "recent" : "offline");
        String state = "online".equals(activity) ? "在线" : ("recent".equals(activity) ? "最近在线" : "离线");
        String seen = "online".equals(activity) ? "当前在线" : relativeSeen(dev.optString("last_seen_at", ""), System.currentTimeMillis());
        String origin = "plugin".equals(dev.optString("category", "")) ? "Obsidian 插件" : dev.optString("name", label);
        String suffix = dev.optBoolean("is_current", false) ? " · 本机" : "";
        return deviceSlot(key, label, activity, state, origin + suffix + " · " + seen);
    }

    static JSONObject deviceStatusSync(Context ctx) {
        JSONObject out = new JSONObject();
        try {
            if (!AppConfig.hasToken(ctx)) {
                out.put("ok", false);
                out.put("unconfigured", true);
                out.put("slots", summarizeDeviceStatus(null, false, true));
                return out;
            }
            JSONObject data = ApiClient.get(ctx, "/api/v1/status", 6000);
            out.put("ok", true);
            out.put("slots", summarizeDeviceStatus(data, false, false));
        } catch (Exception e) {
            try {
                out = new JSONObject();
                out.put("ok", false);
                out.put("error", ApiClient.friendlyMessage(e));
                out.put("slots", summarizeDeviceStatus(null, true, false));
            } catch (Exception ignored) {}
        }
        return out;
    }

    static void deviceStatus(Context ctx, Callback cb) {
        Context app = ctx.getApplicationContext();
        EXECUTOR.execute(() -> {
            JSONObject result = deviceStatusSync(app);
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