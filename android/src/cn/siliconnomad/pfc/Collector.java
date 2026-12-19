package cn.siliconnomad.pfc;

import android.Manifest;
import android.app.AppOpsManager;
import android.app.usage.UsageEvents;
import android.app.usage.UsageStatsManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.location.Address;
import android.location.Geocoder;
import android.location.Location;
import android.location.LocationManager;
import android.os.Build;
import android.os.Process;
import android.provider.Telephony;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/** Collects real Android usage stats and last-known location; no mock data. */
final class Collector {
    private static final DateTimeFormatter ISO = DateTimeFormatter.ISO_OFFSET_DATE_TIME;
    private static final DateTimeFormatter BUCKET = DateTimeFormatter.ofPattern("yyyyMMddHHmm");
    private static final long WINDOW_MS = 15L * 60L * 1000L;

    private Collector() {}

    static boolean hasUsageAccess(Context ctx) {
        try {
            AppOpsManager ops = (AppOpsManager) ctx.getSystemService(Context.APP_OPS_SERVICE);
            int mode;
            if (Build.VERSION.SDK_INT >= 29) {
                mode = ops.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS,
                        Process.myUid(), ctx.getPackageName());
            } else {
                mode = ops.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS,
                        Process.myUid(), ctx.getPackageName());
            }
            if (mode == AppOpsManager.MODE_DEFAULT) {
                return ctx.checkCallingOrSelfPermission(Manifest.permission.PACKAGE_USAGE_STATS)
                        == PackageManager.PERMISSION_GRANTED;
            }
            return mode == AppOpsManager.MODE_ALLOWED;
        } catch (Exception e) {
            return false;
        }
    }

    static boolean hasLocationAccess(Context ctx) {
        return ctx.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || ctx.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private static String bucketId(OffsetDateTime time) {
        LocalDateTime t = time.toLocalDateTime().truncatedTo(ChronoUnit.MINUTES);
        int minute = (t.getMinute() / 15) * 15;
        return t.withMinute(minute).withSecond(0).withNano(0).format(BUCKET);
    }

    private static String iso(OffsetDateTime time) {
        return time.truncatedTo(ChronoUnit.SECONDS).format(ISO);
    }

    static JSONArray collectUsage(Context ctx) {
        JSONArray events = new JSONArray();
        if (!hasUsageAccess(ctx)) return events;
        try {
            UsageStatsManager usm = (UsageStatsManager) ctx.getSystemService(Context.USAGE_STATS_SERVICE);
            if (usm == null) return events;
            OffsetDateTime end = OffsetDateTime.now();
            long endMs = end.toInstant().toEpochMilli();
            long startMs = endMs - WINDOW_MS;
            UsageEvents usageEvents = usm.queryEvents(startMs, endMs);
            if (usageEvents == null) return events;

            Map<String, Long> starts = new HashMap<>();
            Map<String, Long> totals = new HashMap<>();
            UsageEvents.Event ev = new UsageEvents.Event();
            while (usageEvents.hasNextEvent()) {
                usageEvents.getNextEvent(ev);
                String pkg = ev.getPackageName();
                if (pkg == null || pkg.isEmpty()) continue;
                int type = ev.getEventType();
                long ts = Math.max(startMs, Math.min(endMs, ev.getTimeStamp()));
                boolean resumed = Build.VERSION.SDK_INT >= 29
                        ? type == UsageEvents.Event.ACTIVITY_RESUMED
                        : type == UsageEvents.Event.MOVE_TO_FOREGROUND;
                boolean paused = Build.VERSION.SDK_INT >= 29
                        ? (type == UsageEvents.Event.ACTIVITY_PAUSED || type == UsageEvents.Event.ACTIVITY_STOPPED)
                        : type == UsageEvents.Event.MOVE_TO_BACKGROUND;
                if (resumed) {
                    Long prev = starts.get(pkg);
                    if (prev != null) addDuration(totals, pkg, prev, ts);
                    starts.put(pkg, ts);
                } else if (paused) {
                    Long prev = starts.remove(pkg);
                    if (prev != null) addDuration(totals, pkg, prev, ts);
                }
            }
            for (Map.Entry<String, Long> e : starts.entrySet()) {
                addDuration(totals, e.getKey(), e.getValue(), endMs);
            }

            PackageManager pm = ctx.getPackageManager();
            String self = ctx.getPackageName();
            List<Map.Entry<String, Long>> ranked = new ArrayList<>(totals.entrySet());
            ranked.removeIf(e -> e.getKey().equals(self)
                    || e.getKey().startsWith("com.android.systemui")
                    || e.getValue() < 45_000L);
            Collections.sort(ranked, (a, b) -> Long.compare(b.getValue(), a.getValue()));

            String bucket = bucketId(end);
            String startIso = iso(end.minusMinutes(15));
            String endIso = iso(end);
            int count = 0;
            for (Map.Entry<String, Long> e : ranked) {
                if (count >= 10) break;
                String label = appLabel(pm, e.getKey());
                if (label.isEmpty()) continue;
                int minutes = (int) Math.max(1, Math.round(e.getValue() / 60000.0));
                JSONObject payload = new JSONObject();
                payload.put("app", label);
                payload.put("package", e.getKey());
                payload.put("minutes", minutes);
                payload.put("source_type", "android");
                JSONObject obj = new JSONObject();
                obj.put("event_id", "android-usage-" + bucket + "-" + Integer.toHexString(e.getKey().hashCode()));
                obj.put("type", "usage");
                obj.put("ts", startIso);
                obj.put("end_ts", endIso);
                obj.put("source", "android");
                obj.put("payload", payload);
                events.put(obj);
                count++;
            }
        } catch (Exception ignored) {
            // Permission or OEM-specific failure: report nothing rather than invent data.
        }
        return events;
    }

    private static void addDuration(Map<String, Long> totals, String pkg, long start, long end) {
        long d = Math.max(0, Math.min(end - start, WINDOW_MS));
        if (d <= 0) return;
        Long prev = totals.get(pkg);
        totals.put(pkg, (prev == null ? 0L : prev) + d);
    }

    private static String appLabel(PackageManager pm, String pkg) {
        try {
            CharSequence label = pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0));
            String value = label == null ? "" : label.toString().trim();
            return value.length() > 60 ? value.substring(0, 60) : value;
        } catch (Exception e) {
            return "";
        }
    }

    /** 模拟器（运行在电脑上）不采集定位，避免把电脑 VPN 出口当成手机轨迹。 */
    static boolean isEmulator() {
        String fp = String.valueOf(Build.FINGERPRINT).toLowerCase();
        String model = String.valueOf(Build.MODEL).toLowerCase();
        String product = String.valueOf(Build.PRODUCT).toLowerCase();
        String hardware = String.valueOf(Build.HARDWARE).toLowerCase();
        String brand = String.valueOf(Build.BRAND).toLowerCase();
        String device = String.valueOf(Build.DEVICE).toLowerCase();
        String manufacturer = String.valueOf(Build.MANUFACTURER).toLowerCase();
        return fp.startsWith("generic") || fp.contains("emulator") || fp.contains("unknown")
                || model.contains("google_sdk") || model.contains("emulator") || model.contains("android sdk built for")
                || product.contains("sdk") || product.contains("emulator") || product.contains("simulator")
                || hardware.contains("goldfish") || hardware.contains("ranchu") || hardware.contains("vbox")
                || manufacturer.contains("genymotion")
                || (brand.startsWith("generic") && device.startsWith("generic"));
    }

    static JSONObject collectLocation(Context ctx) {
        if (isEmulator()) return null;
        if (!hasLocationAccess(ctx)) return null;
        try {
            LocationManager lm = (LocationManager) ctx.getSystemService(Context.LOCATION_SERVICE);
            if (lm == null) return null;
            Location best = null;
            try {
                if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                    best = lm.getLastKnownLocation(LocationManager.GPS_PROVIDER);
                }
            } catch (Exception ignored) {}
            if (best == null || System.currentTimeMillis() - best.getTime() > 5L * 60L * 1000L) {
                Location fresh = currentLocation(ctx, lm);
                if (fresh != null && (best == null || fresh.getTime() >= best.getTime())) best = fresh;
            }
            if (best == null) {
                android.util.Log.i("PFC", "collectLocation: no fix from " + lm.getProviders(true));
                return null;
            }
            long ageMs = System.currentTimeMillis() - best.getTime();
            if (ageMs > 6L * 60L * 60L * 1000L) {
                android.util.Log.i("PFC", "collectLocation: stale fix ageMs=" + ageMs);
                return null;
            }

            String place = reversePlace(ctx, best.getLatitude(), best.getLongitude());
            OffsetDateTime end = OffsetDateTime.now();
            OffsetDateTime start = end.minusMinutes(10);
            if (!start.toLocalDate().equals(end.toLocalDate())) start = end;

            JSONObject payload = new JSONObject();
            payload.put("place", place);
            payload.put("lat", Math.round(best.getLatitude() * 100000.0) / 100000.0);
            payload.put("lon", Math.round(best.getLongitude() * 100000.0) / 100000.0);
            payload.put("minutes", 10);
            payload.put("source_type", "android");
            payload.put("provider", "gps");
            payload.put("emulator", false);
            JSONObject obj = new JSONObject();
            obj.put("event_id", "android-loc-" + bucketId(end));
            obj.put("type", "location");
            obj.put("ts", iso(start));
            obj.put("end_ts", iso(end));
            obj.put("source", "android");
            obj.put("payload", payload);
            return obj;
        } catch (Exception e) {
            android.util.Log.w("PFC", "collectLocation failed", e);
            return null;
        }
    }

    /** When no recent last-known fix exists, request one bounded fresh fix (API 30+). */
    private static Location currentLocation(Context ctx, LocationManager lm) {
        if (Build.VERSION.SDK_INT < 30) return null;
        try {
            if (!lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) return null;
            CountDownLatch latch = new CountDownLatch(1);
            AtomicReference<Location> result = new AtomicReference<>();
            lm.getCurrentLocation(LocationManager.GPS_PROVIDER, null, ctx.getMainExecutor(), loc -> {
                if (loc != null) result.set(loc);
                latch.countDown();
            });
            latch.await(4, TimeUnit.SECONDS);
            return result.get();
        } catch (Exception ignored) {
            return null;
        }
    }

    static String reversePlace(Context ctx, double lat, double lon) {
        try {
            if (!Geocoder.isPresent()) return "手机定位";
            Geocoder geocoder = new Geocoder(ctx, Locale.CHINA);
            List<Address> list = geocoder.getFromLocation(lat, lon, 1);
            if (list == null || list.isEmpty()) return "手机定位";
            Address a = list.get(0);
            String sub = a.getSubLocality();
            String locality = a.getLocality();
            String feature = a.getFeatureName();
            StringBuilder sb = new StringBuilder();
            if (locality != null && !locality.isEmpty()) sb.append(locality);
            if (sub != null && !sub.isEmpty() && !sub.equals(locality)) sb.append(" ").append(sub);
            if (sb.length() == 0 && feature != null && !feature.isEmpty()) sb.append(feature);
            String result = sb.toString().trim();
            if (result.length() > 40) result = result.substring(0, 40);
            return result.isEmpty() ? "手机定位" : result;
        } catch (Exception e) {
            return "手机定位";
        }
    }

    static String describePermissionState(Context ctx) {
        StringBuilder sb = new StringBuilder();
        sb.append("使用情况").append(hasUsageAccess(ctx) ? "开" : "关");
        sb.append(" · 定位").append(hasLocationAccess(ctx) ? "开" : "关");
        sb.append(" · 通知监听").append(isNotificationListenerEnabled(ctx) ? "开" : "关");
        return sb.toString();
    }

    static boolean isNotificationListenerEnabled(Context ctx) {
        try {
            String enabled = android.provider.Settings.Secure.getString(
                    ctx.getContentResolver(), "enabled_notification_listeners");
            if (enabled == null) return false;
            String component = ctx.getPackageName() + "/" + NotificationService.class.getName();
            return enabled.contains(component) || enabled.contains(ctx.getPackageName());
        } catch (Exception e) {
            return false;
        }
    }

    static boolean isDefaultSmsPackage(Context ctx, String pkg) {
        try {
            String def = Telephony.Sms.getDefaultSmsPackage(ctx);
            return def != null && def.equals(pkg);
        } catch (Exception e) {
            return false;
        }
    }
}