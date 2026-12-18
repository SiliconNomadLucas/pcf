package cn.siliconnomad.pfc;

import android.app.AlarmManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import org.json.JSONArray;
import org.json.JSONObject;

import java.time.OffsetDateTime;

/** Schedules Hub reminders via AlarmManager and displays them as notifications. */
final class ReminderScheduler {
    static final String CHANNEL_REMINDERS = "pfc_reminders";
    static final String CHANNEL_STATUS = "pfc_status";
    private static final String ACTION_REMINDER = "cn.siliconnomad.pfc.REMINDER";

    private ReminderScheduler() {}

    static void ensureChannels(Context ctx) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel reminders = new NotificationChannel(
                CHANNEL_REMINDERS, "PFC 提醒", NotificationManager.IMPORTANCE_HIGH);
        reminders.setDescription("待办开始、截止与闹钟提醒");
        nm.createNotificationChannel(reminders);
        NotificationChannel status = new NotificationChannel(
                CHANNEL_STATUS, "PFC 状态", NotificationManager.IMPORTANCE_LOW);
        status.setDescription("后台采集状态");
        nm.createNotificationChannel(status);
    }

    static int apply(Context ctx, JSONObject response) {
        int scheduled = 0;
        try {
            JSONArray items = response.optJSONArray("items");
            if (items == null) return 0;
            long now = System.currentTimeMillis();
            long horizon = now + 7L * 24L * 3600L * 1000L;
            AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return 0;
            for (int i = 0; i < items.length(); i++) {
                JSONObject item = items.optJSONObject(i);
                if (item == null) continue;
                String at = item.optString("at", "");
                if (at.isEmpty()) continue;
                long triggerAt;
                try {
                    triggerAt = OffsetDateTime.parse(at).toInstant().toEpochMilli();
                } catch (Exception e) {
                    continue;
                }
                if (triggerAt < now - 60_000L || triggerAt > horizon) continue;
                String id = item.optString("id", "");
                String taskId = item.optString("task_id", "");
                String kind = item.optString("kind", "start");
                String title = item.optString("title", "待办提醒");
                int requestCode = Math.abs((id + "|" + kind + "|" + at).hashCode()) % 2_000_000_000;
                Intent intent = new Intent(ctx, ReminderReceiver.class)
                        .setAction(ACTION_REMINDER)
                        .putExtra("id", id)
                        .putExtra("task_id", taskId)
                        .putExtra("kind", kind)
                        .putExtra("title", title)
                        .putExtra("at", at);
                PendingIntent pi = PendingIntent.getBroadcast(ctx, requestCode, intent,
                        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
                boolean exact = true;
                if (Build.VERSION.SDK_INT >= 31) {
                    exact = am.canScheduleExactAlarms();
                }
                if (exact) {
                    am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, Math.max(now + 1000L, triggerAt), pi);
                } else {
                    am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, Math.max(now + 1000L, triggerAt), pi);
                }
                scheduled++;
            }
        } catch (Exception ignored) {}
        return scheduled;
    }

    /** User-facing alarm receiver. */
    public static final class Receiver extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            String title = intent.getStringExtra("title");
            String kind = intent.getStringExtra("kind");
            String id = intent.getStringExtra("id");
            if (title == null || title.isEmpty()) title = "待办提醒";
            String prefix = "due".equals(kind) ? "截止" : "alarm".equals(kind) ? "闹钟" : "开始";
            show(context, title, prefix + " · " + title, (id == null ? "" : id).hashCode());
        }
    }

    static void show(Context ctx, String title, String text, int notificationId) {
        if (Build.VERSION.SDK_INT >= 33
                && ctx.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            return;
        }
        ensureChannels(ctx);
        Intent open = new Intent(ctx, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent content = PendingIntent.getActivity(ctx, 0, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        android.app.Notification n = new android.app.Notification.Builder(ctx, CHANNEL_REMINDERS)
                .setSmallIcon(android.R.drawable.ic_popup_reminder)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new android.app.Notification.BigTextStyle().bigText(text))
                .setContentIntent(content)
                .setAutoCancel(true)
                .setDefaults(android.app.Notification.DEFAULT_ALL)
                .build();
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.notify(notificationId, n);
    }
}