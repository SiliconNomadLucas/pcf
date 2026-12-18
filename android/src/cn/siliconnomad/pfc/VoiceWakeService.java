package cn.siliconnomad.pfc;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 人声唤醒自动转文字服务（默认关闭）：
 * - 麦克风低功耗监听：16kHz PCM 能量自适应阈值检测（约 300ms 连续人声能量触发，非特定唤醒词）；
 * - 触发后调用系统语音识别（优先 Android 12+ 设备端离线识别，否则系统识别并声明离线优先），
 *   识别语言 zh-CN，最长 20 秒；
 * - 识别到文字后生成 `voice.segment` 事件（只包含文字摘要/转写文本，不上传任何音频数据），
 *   经 Uploader 上传 Hub；随后冷却 2 秒继续监听。
 * 仅前台服务运行期间工作（通知栏常驻「PFC 人声唤醒」）；关闭开关立即释放麦克风。
 */
public final class VoiceWakeService extends Service {
    private static final String CHANNEL = "pfc_voice_wake";
    private static final int NOTIF_ID = 4332;
    private static final int SAMPLE_RATE = 16000;
    private static final int FRAME_SAMPLES = SAMPLE_RATE / 10; // 100ms
    private static final long RECOGNIZE_TIMEOUT_MS = 20_000L;

    private static final DateTimeFormatter ISO = DateTimeFormatter.ISO_OFFSET_DATE_TIME;
    private static final ExecutorService UPLOAD_EXEC = Executors.newSingleThreadExecutor();

    private static volatile boolean running = false;

    private final Handler main = new Handler(Looper.getMainLooper());
    private NotificationManager nm;
    private SpeechRecognizer recognizer;
    private String engine = "system";
    private boolean listening = false;
    private boolean monitoring = false;
    private long listenStartMs = 0L;
    private long lastResultMs = 0L;
    private String lastStatusText = "待机中 · 检测到人声后自动转写";

    private final Runnable timeoutRunnable = new Runnable() {
        @Override
        public void run() {
            if (!listening) return;
            finishWithError("识别超时");
        }
    };

    static boolean isRunning() {
        return running;
    }

    static void start(Context ctx) {
        Context app = ctx.getApplicationContext();
        if (app.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        try {
            Intent i = new Intent(app, VoiceWakeService.class);
            if (Build.VERSION.SDK_INT >= 26) app.startForegroundService(i);
            else app.startService(i);
        } catch (Exception ignored) {}
    }

    static void stop(Context ctx) {
        try {
            ctx.getApplicationContext().stopService(new Intent(ctx.getApplicationContext(), VoiceWakeService.class));
        } catch (Exception ignored) {}
    }

    @Override
    public void onCreate() {
        super.onCreate();
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            stopSelf();
            return;
        }
        createChannel();
        Notification n = buildNotification(lastStatusText);
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
            } else {
                startForeground(NOTIF_ID, n);
            }
        } catch (Exception e) {
            stopSelf();
            return;
        }
        running = true;
        lastStatusText = "待机中 · 检测到人声后自动转写";
        AppConfig.setVoiceStatus(this, lastStatusText);
        startMonitor();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        monitoring = false;
        listening = false;
        main.removeCallbacksAndMessages(null);
        destroyRecognizer();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    // ------------------------------------------------------------ monitor (VAD)

    private void startMonitor() {
        if (!running || monitoring || listening) return;
        monitoring = true;
        Thread t = new Thread(() -> {
            AudioRecord rec = null;
            try {
                int minBuf = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO,
                        AudioFormat.ENCODING_PCM_16BIT);
                if (minBuf <= 0) minBuf = SAMPLE_RATE * 2;
                int bufBytes = Math.max(minBuf, FRAME_SAMPLES * 2 * 4);
                if (Build.VERSION.SDK_INT >= 23
                        && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                    return;
                }
                rec = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, SAMPLE_RATE,
                        AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bufBytes);
                if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
                    postStatus("麦克风初始化失败", "麦克风不可用");
                    return;
                }
                rec.startRecording();
                short[] frame = new short[FRAME_SAMPLES];
                double noise = 300.0;
                int consecutive = 0;
                int quietAfterVoice = 0;
                while (running && monitoring && !listening) {
                    int n = rec.read(frame, 0, frame.length);
                    if (n <= 0) {
                        try { Thread.sleep(40); } catch (InterruptedException ignored) {}
                        continue;
                    }
                    double sum = 0.0;
                    for (int i = 0; i < n; i++) {
                        double v = frame[i];
                        sum += v * v;
                    }
                    double rms = Math.sqrt(sum / Math.max(1, n));
                    double threshold = Math.max(650.0, noise * 2.8);
                    if (rms > threshold) {
                        consecutive++;
                        quietAfterVoice = 0;
                    } else {
                        consecutive = Math.max(0, consecutive - 1);
                        noise = noise * 0.95 + rms * 0.05;
                    }
                    if (consecutive >= 3) {
                        // 检测到持续人声能量：交给语音识别（识别器自己开启麦克风）
                        monitoring = false;
                        main.post(this::beginListening);
                        break;
                    }
                    quietAfterVoice++;
                }
            } catch (Exception e) {
                postStatus("监听异常：" + e.getClass().getSimpleName(), "监听异常");
            } finally {
                if (rec != null) {
                    try { rec.stop(); } catch (Exception ignored) {}
                    try { rec.release(); } catch (Exception ignored) {}
                }
                monitoring = false;
            }
        }, "pfc-voice-vad");
        t.setDaemon(true);
        t.start();
    }

    private void postStatus(String status, String notification) {
        main.post(() -> {
            lastStatusText = notification;
            AppConfig.setVoiceStatus(this, status + " · " + nowClock());
            updateNotification(notification);
        });
    }

    // ------------------------------------------------------------ speech recognizer

    private void beginListening() {
        if (!running || listening) return;
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            lastStatusText = "缺少麦克风权限";
            AppConfig.setVoiceStatus(this, lastStatusText);
            stopSelf();
            return;
        }
        destroyRecognizer();
        recognizer = createRecognizer();
        if (recognizer == null) {
            postStatus("系统语音识别不可用", "系统语音识别不可用");
            scheduleResume(15_000L);
            return;
        }
        listening = true;
        listenStartMs = System.currentTimeMillis();
        lastStatusText = "正在转写…";
        AppConfig.setVoiceStatus(this, lastStatusText + " · " + nowClock());
        updateNotification("正在转写刚刚的语音…");
        try {
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN");
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "zh-CN");
            intent.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1500L);
            recognizer.setRecognitionListener(listener);
            recognizer.startListening(intent);
            main.postDelayed(timeoutRunnable, RECOGNIZE_TIMEOUT_MS);
        } catch (Exception e) {
            finishWithError("无法启动识别");
        }
    }

    private SpeechRecognizer createRecognizer() {
        try {
            if (Build.VERSION.SDK_INT >= 31
                    && SpeechRecognizer.isOnDeviceRecognitionAvailable(this)) {
                engine = "on_device";
                return SpeechRecognizer.createOnDeviceSpeechRecognizer(this);
            }
            if (SpeechRecognizer.isRecognitionAvailable(this)) {
                engine = "system";
                return SpeechRecognizer.createSpeechRecognizer(this);
            }
        } catch (Exception ignored) {}
        return null;
    }

    private void destroyRecognizer() {
        if (recognizer != null) {
            try { recognizer.cancel(); } catch (Exception ignored) {}
            try { recognizer.destroy(); } catch (Exception ignored) {}
            recognizer = null;
        }
    }

    private final RecognitionListener listener = new RecognitionListener() {
        @Override public void onReadyForSpeech(Bundle params) {}
        @Override public void onBeginningOfSpeech() {}
        @Override public void onRmsChanged(float rmsdB) {}
        @Override public void onBufferReceived(byte[] buffer) {}
        @Override public void onEndOfSpeech() {}
        @Override public void onEvent(int eventType, Bundle params) {}
        @Override public void onPartialResults(Bundle partialResults) {}

        @Override
        public void onResults(Bundle results) {
            ArrayList<String> list = results == null ? null
                    : results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
            String text = "";
            if (list != null) {
                for (String s : list) {
                    if (s != null && !s.trim().isEmpty()) {
                        text = s.trim();
                        break;
                    }
                }
            }
            if (!listening) return;
            if (text.isEmpty()) {
                finishWithError("未识别到文字");
                return;
            }
            finishWithText(text);
        }

        @Override
        public void onError(int error) {
            String label;
            switch (error) {
                case SpeechRecognizer.ERROR_NO_MATCH: label = "未识别到清晰语音"; break;
                case SpeechRecognizer.ERROR_SPEECH_TIMEOUT: label = "未检测到后续语音"; break;
                case SpeechRecognizer.ERROR_AUDIO: label = "录音错误"; break;
                case SpeechRecognizer.ERROR_NETWORK:
                case SpeechRecognizer.ERROR_NETWORK_TIMEOUT: label = "语音识别离线资源不可用"; break;
                case SpeechRecognizer.ERROR_RECOGNIZER_BUSY: label = "识别器忙"; break;
                case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS: label = "缺少麦克风权限"; break;
                default: label = "识别失败（" + error + "）"; break;
            }
            finishWithError(label);
        }
    };

    private void finishWithText(String text) {
        long now = System.currentTimeMillis();
        long durationSec = Math.max(1L, Math.round((now - listenStartMs) / 1000.0));
        cleanupRecognition();
        try {
            String summary = text.length() > 120 ? text.substring(0, 120) : text;
            String transcript = text.length() > 1000 ? text.substring(0, 1000) : text;
            JSONObject payload = new JSONObject();
            payload.put("summary", summary);
            payload.put("transcript", transcript);
            payload.put("duration_sec", durationSec);
            payload.put("language", "zh-CN");
            payload.put("engine", engine);
            payload.put("source_type", "android");
            JSONObject ev = new JSONObject();
            ev.put("event_id", "android-voice-" + (listenStartMs / 1000L));
            ev.put("type", "voice.segment");
            ev.put("ts", isoOf(listenStartMs));
            ev.put("end_ts", isoOf(now));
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
            lastResultMs = now;
            String teaser = summary.length() > 18 ? summary.substring(0, 18) + "…" : summary;
            lastStatusText = "已转写：" + teaser;
            AppConfig.setVoiceStatus(this, lastStatusText + " · " + nowClock());
            updateNotification("已转写并上传：" + teaser);
        } catch (Exception ignored) {}
        scheduleResume(2000L);
    }

    private void finishWithError(String label) {
        cleanupRecognition();
        lastStatusText = label;
        AppConfig.setVoiceStatus(this, label + " · " + nowClock());
        updateNotification(label + "，继续监听…");
        scheduleResume(3000L);
    }

    private void cleanupRecognition() {
        listening = false;
        main.removeCallbacks(timeoutRunnable);
        destroyRecognizer();
    }

    private void scheduleResume(long delayMs) {
        main.postDelayed(() -> {
            if (running && !listening && !monitoring) startMonitor();
        }, delayMs);
    }

    // ------------------------------------------------------------ helpers

    private static String isoOf(long epochMs) {
        return OffsetDateTime.ofInstant(Instant.ofEpochMilli(epochMs), ZoneId.systemDefault())
                .truncatedTo(ChronoUnit.SECONDS).format(ISO);
    }

    private static String nowClock() {
        return OffsetDateTime.now().format(DateTimeFormatter.ofPattern("HH:mm"));
    }

    private void createChannel() {
        nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL, "PFC 人声唤醒", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("待机检测人声并本地转写为文字（不保存、不上传音频）");
        nm.createNotificationChannel(ch);
    }

    private Notification buildNotification(String text) {
        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        b.setSmallIcon(android.R.drawable.ic_btn_speak_now)
                .setContentTitle("PFC 人声唤醒")
                .setContentText(text == null || text.isEmpty() ? "待机中" : text)
                .setOngoing(true);
        return b.build();
    }

    private void updateNotification(String text) {
        try {
            if (nm != null) nm.notify(NOTIF_ID, buildNotification(text));
        } catch (Exception ignored) {}
    }
}