package cn.siliconnomad.pfc;

import android.content.Context;
import android.content.SharedPreferences;

/** Local configuration. Tokens are never stored in plaintext SharedPreferences. */
final class AppConfig {
    private static final String PREFS = "pfc_prefs_v1";
    private static final String KEY_HUB = "hub_url";
    private static final String KEY_TOKEN_ENC = "token_enc";
    private static final String KEY_TOKEN_LEGACY = "token";
    private static final String KEY_DEVICE_ID = "device_id";
    private static final String KEY_DEVICE_NAME = "device_name";
    private static final String KEY_AUTO_COLLECT = "auto_collect";
    private static final String KEY_LAST_COLLECT = "last_collect";
    private static final String KEY_LAST_SYNC = "last_sync";
    private static final String KEY_NEXT_PERIODIC = "next_periodic_at";
    private static final String KEY_LAST_REMINDER_SYNC = "last_reminder_sync";
    private static final String KEY_PREPROVISION_CLEARED = "preprovision_cleared";
    private static final String KEY_SCHEDULED_REMINDERS = "scheduled_reminder_codes";
    private static final String KEY_VOICE_WAKE = "voice_wake_enabled";
    private static final String KEY_LOCATION_TRACK = "location_track_enabled";
    private static final String KEY_VOICE_STATUS = "voice_status";
    private static final String KEY_TRACK_STATUS = "track_status";

    private AppConfig() {}

    static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static String normalizeHubUrl(String raw) {
        String value = raw == null ? "" : raw.trim();
        while (value.endsWith("/")) value = value.substring(0, value.length() - 1);
        if (value.isEmpty()) value = BuildDefaults.HUB_URL;
        if (value.isEmpty()) value = "https://siliconnomad.cn/pfc";
        return value;
    }

    static String hubUrl(Context ctx) {
        String stored = prefs(ctx).getString(KEY_HUB, null);
        return normalizeHubUrl(stored);
    }

    static void setHubUrl(Context ctx, String raw) {
        prefs(ctx).edit().putString(KEY_HUB, normalizeHubUrl(raw)).apply();
    }

    /** Read the token; migrates a pre-provisioned token into Keystore encryption on first run. */
    static String token(Context ctx) {
        SharedPreferences p = prefs(ctx);
        String enc = p.getString(KEY_TOKEN_ENC, "");
        if (enc != null && !enc.isEmpty()) {
            try {
                return KeystoreCrypto.decrypt(enc);
            } catch (Exception ignored) {
                return "";
            }
        }
        String legacy = p.getString(KEY_TOKEN_LEGACY, "");
        if (legacy != null && !legacy.isEmpty()) {
            savePair(ctx, legacy, p.getString(KEY_DEVICE_ID, "android"), p.getString(KEY_DEVICE_NAME, "Android 手机"));
            p.edit().remove(KEY_TOKEN_LEGACY).apply();
            return legacy;
        }
        if (BuildDefaults.TOKEN != null && !BuildDefaults.TOKEN.isEmpty()
                && !p.getBoolean(KEY_PREPROVISION_CLEARED, false)) {
            String deviceId = BuildDefaults.DEVICE_ID == null || BuildDefaults.DEVICE_ID.isEmpty()
                    ? "android" : BuildDefaults.DEVICE_ID;
            savePair(ctx, BuildDefaults.TOKEN, deviceId, "Lucas 手机");
            return BuildDefaults.TOKEN;
        }
        return "";
    }

    static void savePair(Context ctx, String token, String deviceId, String deviceName) {
        SharedPreferences.Editor editor = prefs(ctx).edit();
        try {
            editor.putString(KEY_TOKEN_ENC, KeystoreCrypto.encrypt(token));
            editor.remove(KEY_TOKEN_LEGACY);
        } catch (Exception e) {
            // Local fallback keeps the app functional if a device Keystore is unavailable.
            editor.putString(KEY_TOKEN_LEGACY, token);
        }
        editor.putString(KEY_DEVICE_ID, deviceId == null ? "" : deviceId);
        editor.putString(KEY_DEVICE_NAME, deviceName == null || deviceName.isEmpty() ? "Android 手机" : deviceName);
        editor.apply();
    }

    static void clearPair(Context ctx) {
        prefs(ctx).edit()
                .remove(KEY_TOKEN_ENC)
                .remove(KEY_TOKEN_LEGACY)
                .remove(KEY_DEVICE_ID)
                .remove(KEY_DEVICE_NAME)
                .putBoolean(KEY_PREPROVISION_CLEARED, true)
                .apply();
    }

    static String deviceId(Context ctx) {
        String v = prefs(ctx).getString(KEY_DEVICE_ID, "");
        return v == null || v.isEmpty() ? "android" : v;
    }

    static String deviceName(Context ctx) {
        String v = prefs(ctx).getString(KEY_DEVICE_NAME, "");
        return v == null || v.isEmpty() ? "Lucas 手机" : v;
    }

    static boolean hasToken(Context ctx) {
        return token(ctx) != null && !token(ctx).isEmpty();
    }

    static boolean autoCollect(Context ctx) {
        return prefs(ctx).getBoolean(KEY_AUTO_COLLECT, true);
    }

    static void setAutoCollect(Context ctx, boolean enabled) {
        prefs(ctx).edit().putBoolean(KEY_AUTO_COLLECT, enabled).apply();
    }

    static String getString(Context ctx, String key, String def) {
        String value = prefs(ctx).getString(key, def);
        return value == null ? def : value;
    }

    static void putString(Context ctx, String key, String value) {
        prefs(ctx).edit().putString(key, value).apply();
    }

    static long getLong(Context ctx, String key, long def) {
        return prefs(ctx).getLong(key, def);
    }

    static void putLong(Context ctx, String key, long value) {
        prefs(ctx).edit().putLong(key, value).apply();
    }

    static String lastCollect(Context ctx) { return getString(ctx, KEY_LAST_COLLECT, ""); }
    static void setLastCollect(Context ctx, String value) { putString(ctx, KEY_LAST_COLLECT, value); }
    static String lastSync(Context ctx) { return getString(ctx, KEY_LAST_SYNC, ""); }
    static void setLastSync(Context ctx, String value) { putString(ctx, KEY_LAST_SYNC, value); }
    static long nextPeriodic(Context ctx) { return getLong(ctx, KEY_NEXT_PERIODIC, 0L); }
    static void setNextPeriodic(Context ctx, long value) { putLong(ctx, KEY_NEXT_PERIODIC, value); }
    static String lastReminderSync(Context ctx) { return getString(ctx, KEY_LAST_REMINDER_SYNC, ""); }
    static void setLastReminderSync(Context ctx, String value) { putString(ctx, KEY_LAST_REMINDER_SYNC, value); }
    static String scheduledReminderCodes(Context ctx) { return getString(ctx, KEY_SCHEDULED_REMINDERS, "[]"); }
    static void setScheduledReminderCodes(Context ctx, String value) { putString(ctx, KEY_SCHEDULED_REMINDERS, value); }
    static boolean voiceWakeEnabled(Context ctx) { return prefs(ctx).getBoolean(KEY_VOICE_WAKE, false); }
    static void setVoiceWakeEnabled(Context ctx, boolean enabled) { prefs(ctx).edit().putBoolean(KEY_VOICE_WAKE, enabled).apply(); }
    /** 持续足迹记录默认开启（定位权限授予后由 App 前台启动服务）；可在采集页关闭。 */
    static boolean locationTrackEnabled(Context ctx) { return prefs(ctx).getBoolean(KEY_LOCATION_TRACK, true); }
    static void setLocationTrackEnabled(Context ctx, boolean enabled) { prefs(ctx).edit().putBoolean(KEY_LOCATION_TRACK, enabled).apply(); }
    static String voiceStatus(Context ctx) { return getString(ctx, KEY_VOICE_STATUS, ""); }
    static void setVoiceStatus(Context ctx, String value) { putString(ctx, KEY_VOICE_STATUS, value); }
    static String trackStatus(Context ctx) { return getString(ctx, KEY_TRACK_STATUS, ""); }
    static void setTrackStatus(Context ctx, String value) { putString(ctx, KEY_TRACK_STATUS, value); }
}