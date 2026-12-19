package cn.siliconnomad.pfc;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.Looper;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 持续足迹服务（参考「一生足迹」类 App 的自动停留/出行分段记录）：
 * - 前台服务持续监听 GPS / 网络定位（20–60 秒、30–80 米阈值）；
 * - 停留：同一位置（150 米内）每 5 分钟上报一段 `location` 事件（含地名/经纬度/分钟数）；
 * - 出行：离开 150 米判定为出行，按平均速度推断 步行 / 骑行 / 驾车；
 *   停车/静止 5 分钟视为到达，上报 `mode` 出行段（含 from/to 坐标与距离）；
 * - 只上报位置与地名，不上传原始轨迹点文件；状态持久化，服务重启后自动续接。
 */
public final class LocationTrackService extends Service implements LocationListener {
    static final String ACTION_NOTIFY = "cn.siliconnomad.pfc.LOCATION_TRACK_NOTIFY";
    private static final String CHANNEL = "pfc_location_track";
    private static final int NOTIF_ID = 4331;

    private static final double STAY_RADIUS_M = 150.0;
    private static final long STAY_HEARTBEAT_MS = 5L * 60L * 1000L;
    private static final long TRIP_STILL_MS = 5L * 60L * 1000L;
    private static final long TRIP_CHUNK_MS = 10L * 60L * 1000L;
    private static final long MIN_EVENT_MS = 60L * 1000L;

    private static final DateTimeFormatter ISO = DateTimeFormatter.ISO_OFFSET_DATE_TIME;
    private static final ExecutorService UPLOAD_EXEC = Executors.newSingleThreadExecutor();

    private static volatile boolean running = false;

    private SharedPreferences sp;
    private LocationManager lm;
    private HandlerThread thread;
    private NotificationManager nm;

    private String mode = "";
    private double anchorLat;
    private double anchorLon;
    private String anchorPlace = "";
    private long segStart;
    private long lastEmit;
    private double lastLat;
    private double lastLon;
    private long lastFixMs;
    private double tripDist;
    private double tripFromLat;
    private double tripFromLon;
    private double stillMs;
    private long lastNotifyMs;

    static boolean isRunning() {
        return running;
    }

    static void start(Context ctx) {
        if (Collector.isEmulator()) return;
        Context app = ctx.getApplicationContext();
        if (app.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED
                && app.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        try {
            Intent i = new Intent(app, LocationTrackService.class);
            if (Build.VERSION.SDK_INT >= 26) app.startForegroundService(i);
            else app.startService(i);
        } catch (Exception ignored) {
            // Android 12+ 后台启动前台服务可能被系统限制：下次进入 App 前台时会再次尝试
        }
    }

    static void stop(Context ctx) {
        try {
            ctx.getApplicationContext().stopService(new Intent(ctx.getApplicationContext(), LocationTrackService.class));
        } catch (Exception ignored) {}
    }

    @Override
    public void onCreate() {
        super.onCreate();
        if (Collector.isEmulator()) {
            AppConfig.setTrackStatus(this, "模拟器不采集位置");
            stopSelf();
            return;
        }
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED
                && checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            stopSelf();
            return;
        }
        sp = getSharedPreferences("pfc_track_v1", MODE_PRIVATE);
        loadState();
        createChannel();
        Notification n = buildNotification("");
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        } else {
            startForeground(NOTIF_ID, n);
        }
        lm = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        thread = new HandlerThread("pfc-track");
        thread.start();
        Looper looper = thread.getLooper();
        boolean any = false;
        if (lm != null) {
            // 只使用 GPS 定位：避免手机 VPN / 网络定位把出口城市误当成手机位置。
            try {
                if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                    lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 20_000L, 25f, this, looper);
                    any = true;
                }
            } catch (Exception ignored) {}
        }
        if (!any) {
            running = false;
            AppConfig.setTrackStatus(this, "定位不可用（请检查 GPS / 定位权限）");
            stopSelf();
            return;
        }
        running = true;
        if (mode.isEmpty()) AppConfig.setTrackStatus(this, "足迹记录已开启 · 等待首次定位");
        else AppConfig.setTrackStatus(this, latestStatus() + " · " + nowClock());
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_NOTIFY.equals(intent.getAction())) {
            updateNotification(latestStatus());
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        try {
            if (lm != null) lm.removeUpdates(this);
        } catch (Exception ignored) {}
        try {
            if (thread != null) thread.quitSafely();
        } catch (Exception ignored) {}
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    // ------------------------------------------------------------ state

    private void loadState() {
        mode = sp.getString("mode", "");
        anchorLat = Double.longBitsToDouble(sp.getLong("anchor_lat", Double.doubleToLongBits(0)));
        anchorLon = Double.longBitsToDouble(sp.getLong("anchor_lon", Double.doubleToLongBits(0)));
        anchorPlace = sp.getString("anchor_place", "");
        segStart = sp.getLong("seg_start", 0L);
        lastEmit = sp.getLong("last_emit", 0L);
        lastLat = Double.longBitsToDouble(sp.getLong("last_lat", Double.doubleToLongBits(0)));
        lastLon = Double.longBitsToDouble(sp.getLong("last_lon", Double.doubleToLongBits(0)));
        lastFixMs = sp.getLong("last_fix", 0L);
        tripDist = Double.longBitsToDouble(sp.getLong("trip_dist", Double.doubleToLongBits(0)));
        tripFromLat = Double.longBitsToDouble(sp.getLong("trip_from_lat", Double.doubleToLongBits(0)));
        tripFromLon = Double.longBitsToDouble(sp.getLong("trip_from_lon", Double.doubleToLongBits(0)));
        stillMs = Double.longBitsToDouble(sp.getLong("still_ms", Double.doubleToLongBits(0)));
        // 超过 6 小时没有定位则视为新一段，避免把一天前的停留算到现在
        if (lastFixMs > 0 && System.currentTimeMillis() - lastFixMs > 6L * 60L * 60L * 1000L) {
            mode = "";
            stillMs = 0;
        }
    }

    private void saveState() {
        if (sp == null) return;
        sp.edit()
                .putString("mode", mode)
                .putLong("anchor_lat", Double.doubleToLongBits(anchorLat))
                .putLong("anchor_lon", Double.doubleToLongBits(anchorLon))
                .putString("anchor_place", anchorPlace)
                .putLong("seg_start", segStart)
                .putLong("last_emit", lastEmit)
                .putLong("last_lat", Double.doubleToLongBits(lastLat))
                .putLong("last_lon", Double.doubleToLongBits(lastLon))
                .putLong("last_fix", lastFixMs)
                .putLong("trip_dist", Double.doubleToLongBits(tripDist))
                .putLong("trip_from_lat", Double.doubleToLongBits(tripFromLat))
                .putLong("trip_from_lon", Double.doubleToLongBits(tripFromLon))
                .putLong("still_ms", Double.doubleToLongBits(stillMs))
                .apply();
    }

    private String latestStatus() {
        if ("trip".equals(mode)) return "出行中 · 已移动约 " + Math.round(tripDist) + " 米";
        if ("stay".equals(mode)) return "停留 · " + (anchorPlace.isEmpty() ? "当前位置" : anchorPlace);
        return "足迹记录已开启 · 等待首次定位";
    }

    // ------------------------------------------------------------ location callbacks

    @Override
    public void onLocationChanged(Location loc) {
        try {
            handleFix(loc);
        } catch (Exception ignored) {}
    }

    private void handleFix(Location loc) {
        if (loc == null) return;
        if (loc.getAccuracy() > 150f) return;
        long now = loc.getTime() > 0 ? Math.min(loc.getTime(), System.currentTimeMillis()) : System.currentTimeMillis();
        double lat = loc.getLatitude();
        double lon = loc.getLongitude();
        if (mode.isEmpty()) {
            startStay(lat, lon, now, true);
            return;
        }
        if ("stay".equals(mode)) {
            double dist = distanceM(anchorLat, anchorLon, lat, lon);
            if (dist > STAY_RADIUS_M) {
                // 离开停留点：结算剩余停留，开始出行段
                flushStayRemainder(now);
                lastFixMs = now;
                startTrip(lat, lon, now);
                return;
            }
            lastFixMs = now;
            if (now - lastEmit >= STAY_HEARTBEAT_MS) {
                emitStay(lastEmit, now, anchorLat, anchorLon, anchorPlace);
                lastEmit = now;
                saveState();
                updateStatus(latestStatus());
            } else {
                saveState();
            }
            return;
        }
        // trip 模式
        long gap = lastFixMs > 0 ? Math.max(0L, Math.min(now - lastFixMs, 10L * 60L * 1000L)) : 0L;
        double d = lastFixMs > 0 ? distanceM(lastLat, lastLon, lat, lon) : 0.0;
        tripDist += d;
        lastLat = lat;
        lastLon = lon;
        lastFixMs = now;
        if (d < 60.0) stillMs += gap;
        else stillMs = 0;
        if (stillMs >= TRIP_STILL_MS) {
            long arriveMs = now - (long) stillMs;
            String dest = Collector.reversePlace(this, lat, lon);
            if (arriveMs - segStart >= MIN_EVENT_MS) {
                emitTrip(segStart, arriveMs, tripFromLat, tripFromLon, lat, lon, dest, tripDist);
            }
            mode = "stay";
            anchorLat = lat;
            anchorLon = lon;
            anchorPlace = dest;
            segStart = arriveMs;
            lastEmit = Math.max(arriveMs, now);
            tripDist = 0;
            stillMs = 0;
            saveState();
            updateStatus(latestStatus());
            return;
        }
        if (now - lastEmit >= TRIP_CHUNK_MS && now - segStart >= MIN_EVENT_MS) {
            emitTrip(segStart, now, tripFromLat, tripFromLon, lat, lon, "途中", tripDist);
            segStart = now;
            lastEmit = now;
            tripFromLat = lat;
            tripFromLon = lon;
            tripDist = 0;
            saveState();
            updateStatus(latestStatus());
            return;
        }
        saveState();
    }

    private void startStay(double lat, double lon, long now, boolean announce) {
        mode = "stay";
        anchorLat = lat;
        anchorLon = lon;
        anchorPlace = Collector.reversePlace(this, lat, lon);
        segStart = now;
        lastEmit = now;
        lastLat = lat;
        lastLon = lon;
        lastFixMs = now;
        tripDist = 0;
        stillMs = 0;
        saveState();
        updateStatus(latestStatus());
        if (announce) updateNotification(latestStatus());
    }

    private void flushStayRemainder(long now) {
        if (now - lastEmit >= MIN_EVENT_MS) {
            emitStay(lastEmit, now, anchorLat, anchorLon, anchorPlace);
            lastEmit = now;
        }
    }

    private void startTrip(double lat, double lon, long now) {
        mode = "trip";
        segStart = now;
        lastEmit = now;
        tripFromLat = anchorLat;
        tripFromLon = anchorLon;
        tripDist = distanceM(anchorLat, anchorLon, lat, lon);
        lastLat = lat;
        lastLon = lon;
        lastFixMs = now;
        stillMs = 0;
        saveState();
        updateStatus(latestStatus());
        updateNotification(latestStatus());
    }

    private void emitStay(long tsMs, long endMs, double lat, double lon, String place) {
        String eventId = "android-stay-" + (tsMs / 1000L) + "-" + (endMs / 1000L);
        emitLocation(eventId, tsMs, endMs, place == null || place.isEmpty() ? "当前位置" : place,
                lat, lon, null, 0.0, 0.0, 0.0);
    }

    private void emitTrip(long tsMs, long endMs, double fromLat, double fromLon, double toLat, double toLon,
                          String place, double distanceM) {
        long durMs = Math.max(1000L, endMs - tsMs);
        String modeLabel = tripMode(distanceM, durMs);
        String eventId = "android-trip-" + (tsMs / 1000L) + "-" + (endMs / 1000L);
        emitLocation(eventId, tsMs, endMs, place == null || place.isEmpty() ? "途中" : place,
                toLat, toLon, modeLabel, distanceM, fromLat, fromLon);
    }

    private static String tripMode(double distanceM, long durationMs) {
        double hours = Math.max(durationMs / 3_600_000.0, 0.001);
        double kmh = (distanceM / 1000.0) / hours;
        if (kmh < 9.0) return "步行";
        if (kmh < 28.0) return "骑行";
        return "驾车";
    }

    private void emitLocation(String eventId, long tsMs, long endMs, String place,
                              double lat, double lon, String modeLabel, double distanceM,
                              double fromLat, double fromLon) {
        try {
            int minutes = (int) Math.max(1L, Math.round((endMs - tsMs) / 60000.0));
            JSONObject payload = new JSONObject();
            payload.put("place", place);
            payload.put("lat", round5(lat));
            payload.put("lon", round5(lon));
            payload.put("minutes", minutes);
            payload.put("source_type", "android");
            payload.put("provider", "gps");
            payload.put("emulator", false);
            payload.put("distance_m", Math.round(distanceM));
            if (modeLabel != null && !modeLabel.isEmpty()) payload.put("mode", modeLabel);
            if (fromLat != 0.0 || fromLon != 0.0) {
                payload.put("from_lat", round5(fromLat));
                payload.put("from_lon", round5(fromLon));
            }
            JSONObject ev = new JSONObject();
            ev.put("event_id", eventId);
            ev.put("type", "location");
            ev.put("ts", isoOf(tsMs));
            ev.put("end_ts", isoOf(endMs));
            ev.put("source", "android");
            ev.put("payload", payload);
            final JSONArray batch = new JSONArray();
            batch.put(ev);
            final Context app = getApplicationContext();
            UPLOAD_EXEC.execute(() -> {
                try {
                    Uploader.upload(app, batch);
                } catch (Exception ignored) {}
            });
            long now = System.currentTimeMillis();
            String tail = " · " + OffsetDateTime.now().format(DateTimeFormatter.ofPattern("HH:mm"));
            AppConfig.setTrackStatus(app, (modeLabel != null ? "已记录出行 · " + place + "（" + modeLabel + "）"
                    : "已记录停留 · " + place) + tail);
        } catch (Exception ignored) {}
    }

    private static double round5(double v) {
        return Math.round(v * 100000.0) / 100000.0;
    }

    private static String isoOf(long epochMs) {
        return OffsetDateTime.ofInstant(Instant.ofEpochMilli(epochMs), ZoneId.systemDefault())
                .truncatedTo(ChronoUnit.SECONDS).format(ISO);
    }

    /** Haversine 距离（米）。 */
    static double distanceM(double lat1, double lon1, double lat2, double lon2) {
        double r = 6371008.8;
        double dLat = Math.toRadians(lat2 - lat1);
        double dLon = Math.toRadians(lon2 - lon1);
        double a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
                + Math.cos(Math.toRadians(lat1)) * Math.cos(Math.toRadians(lat2))
                * Math.sin(dLon / 2) * Math.sin(dLon / 2);
        return 2 * r * Math.asin(Math.min(1.0, Math.sqrt(a)));
    }

    // ------------------------------------------------------------ notification

    private void createChannel() {
        nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL, "PFC 足迹记录", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("持续记录停留与出行（仅上报地名与位置，不上传原始轨迹文件）");
        nm.createNotificationChannel(ch);
    }

    private Notification buildNotification(String text) {
        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        b.setSmallIcon(android.R.drawable.ic_menu_mylocation)
                .setContentTitle("PFC 足迹记录")
                .setContentText(text == null || text.isEmpty() ? "正在自动记录停留与出行" : text)
                .setOngoing(true);
        return b.build();
    }

    private void updateNotification(String text) {
        try {
            if (nm != null) nm.notify(NOTIF_ID, buildNotification(text));
        } catch (Exception ignored) {}
    }

    private void updateStatus(String text) {
        AppConfig.setTrackStatus(this, (text == null ? "" : text) + " · " + nowClock());
        long now = System.currentTimeMillis();
        if (now - lastNotifyMs > 60_000L) {
            lastNotifyMs = now;
            updateNotification(text);
        }
    }

    private static String nowClock() {
        return OffsetDateTime.now().format(DateTimeFormatter.ofPattern("HH:mm"));
    }

    // ------------------------------------------------------------ listener boilerplate

    @Override
    public void onProviderEnabled(String provider) {}

    @Override
    public void onProviderDisabled(String provider) {}

    @Override
    public void onStatusChanged(String provider, int status, Bundle extras) {}
}