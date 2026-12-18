package cn.siliconnomad.pfc;

import android.app.Notification;
import android.content.Context;
import android.content.pm.PackageManager;
import android.provider.Telephony;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.OffsetDateTime;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/** Collects only WeChat / Feishu / SMS notification summaries, skipping sensitive content. */
public final class NotificationService extends NotificationListenerService {
    private static final Set<String> SMS_PACKAGES = new HashSet<>(Arrays.asList(
            "com.android.mms",
            "com.google.android.apps.messaging",
            "com.samsung.android.messaging",
            "com.android.messaging",
            "com.miui.mms"
    ));
    private static final String[] SENSITIVE = {
            "验证码", "校验码", "动态码", "登录码", "支付", "付款", "转账", "银行", "密码", "取件码"
    };
    private static final DateTimeFormatter ISO = DateTimeFormatter.ISO_OFFSET_DATE_TIME;

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        if (sbn == null) return;
        Context ctx = getApplicationContext();
        if (!AppConfig.hasToken(ctx)) return;
        try {
            String group = groupFor(ctx, sbn.getPackageName());
            if (group == null) return;
            Notification n = sbn.getNotification();
            if (n == null) return;
            if ((n.flags & Notification.FLAG_GROUP_SUMMARY) != 0) return;
            String title = stringExtra(n, Notification.EXTRA_TITLE);
            String body = stringExtra(n, Notification.EXTRA_BIG_TEXT);
            if (body.isEmpty()) body = stringExtra(n, Notification.EXTRA_TEXT);
            if (title.isEmpty() && body.isEmpty()) return;
            String combined = title + " " + body;
            for (String word : SENSITIVE) {
                if (combined.contains(word)) return;
            }
            title = sanitize(title, 80);
            body = sanitize(body, 160);
            if (title.isEmpty() && body.isEmpty()) return;
            String ts = OffsetDateTime.now().truncatedTo(ChronoUnit.SECONDS).format(ISO);
            String seed = sbn.getPackageName() + "|" + sbn.getPostTime() + "|" + title + "|" + body;
            String eventId = "android-notif-" + sha256(seed).substring(0, 24);

            JSONObject payload = new JSONObject();
            payload.put("app_group", group);
            payload.put("app", group);
            payload.put("title", title);
            payload.put("body", body);
            JSONObject event = new JSONObject();
            event.put("event_id", eventId);
            event.put("type", "notification");
            event.put("ts", ts);
            event.put("source", "android");
            event.put("payload", payload);
            JSONArray events = new JSONArray();
            events.put(event);

            Tasks.executor().execute(() -> {
                Uploader.Result result = Uploader.upload(ctx, events);
                if (result.error == null) {
                    AppConfig.putString(ctx, "last_notification",
                            group + " 通知已上报 · " + ts.substring(11, Math.min(16, ts.length())));
                }
            });
        } catch (Exception ignored) {
            // Never crash the listener or log notification content.
        }
    }

    private static String stringExtra(Notification n, String key) {
        CharSequence cs = n.extras == null ? null : n.extras.getCharSequence(key);
        return cs == null ? "" : cs.toString().trim();
    }

    private static String sanitize(String raw, int limit) {
        if (raw == null) return "";
        String text = raw.replaceAll("https?://\\S+", "[链接已脱敏]")
                .replaceAll("\\b\\d{4,8}\\b", "[已脱敏]")
                .replaceAll("\\b\\d{11,}\\b", "[已脱敏]")
                .replaceAll("\\s+", " ")
                .trim();
        if (text.length() > limit) text = text.substring(0, limit) + "…";
        return text;
    }

    private static String groupFor(Context ctx, String pkg) {
        if ("com.tencent.mm".equals(pkg)) return "微信";
        if ("com.ss.android.lark".equals(pkg)) return "飞书";
        if (SMS_PACKAGES.contains(pkg)) return "短信";
        try {
            String def = Telephony.Sms.getDefaultSmsPackage(ctx);
            if (def != null && def.equals(pkg)) return "短信";
        } catch (Exception ignored) {}
        return null;
    }

    private static String sha256(String text) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(text.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (byte b : digest) sb.append(String.format("%02x", b));
            return sb.toString();
        } catch (Exception e) {
            return Integer.toHexString(text.hashCode());
        }
    }
}