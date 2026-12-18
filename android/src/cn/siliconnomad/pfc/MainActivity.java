package cn.siliconnomad.pfc;

import android.Manifest;
import android.app.AlarmManager;
import android.app.AppOpsManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.format.TextStyle;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Single-activity native Android client for PFC Hub. */
public final class MainActivity extends android.app.Activity {
    // 与 Obsidian 插件统一的设计 token（浅色主题）
    private static final int C_BG = Color.parseColor("#F8F7FC");
    private static final int C_CARD = Color.WHITE;
    private static final int C_TEXT = Color.parseColor("#1D1B2C");
    private static final int C_MUTED = Color.parseColor("#77738A");
    private static final int C_GREEN = Color.parseColor("#17945B");
    private static final int C_GREEN_SOFT = Color.parseColor("#E8F7EE");
    private static final int C_ORANGE = Color.parseColor("#C27A1A");
    private static final int C_ORANGE_SOFT = Color.parseColor("#FCF1E4");
    private static final int C_BORDER = Color.parseColor("#E8E5F0");
    private static final int C_DIVIDER = Color.parseColor("#EFECF5");
    private static final int C_SUBTLE = Color.parseColor("#F5F3FA");
    private static final int C_PURPLE = Color.parseColor("#6D5BD0");
    private static final int C_PURPLE_SOFT = Color.parseColor("#EFEAFF");
    private static final int C_DANGER = Color.parseColor("#C24156");
    private static final int C_DANGER_SOFT = Color.parseColor("#FDECEE");
    private static final int C_BLUE = Color.parseColor("#4A78E6");
    private static final int C_TEAL = Color.parseColor("#158F84");
    private static final int C_FAINT = Color.parseColor("#A29EB3");
    private static final int REQ_LOCATION = 1001;
    private static final int REQ_NOTIFICATION = 1002;
    private static final int REQ_AUDIO = 1003;
    private static final int REQ_BG_LOCATION = 1004;
    private static final DateTimeFormatter HHMM = DateTimeFormatter.ofPattern("HH:mm");
    private static final DateTimeFormatter FULL_DATE = DateTimeFormatter.ofPattern("M月d日", Locale.CHINA);
    private static final DateTimeFormatter ISO = DateTimeFormatter.ISO_OFFSET_DATE_TIME;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService netExecutor = Executors.newSingleThreadExecutor();
    private LocalDate currentDate = LocalDate.now();
    private int currentTab = 0;
    private boolean bindingAuto = false;
    private boolean timelineLoading = false;
    private int connectionState = 0; // 0 unknown (paired), 1 connected, -1 failed

    private FrameLayout contentHost;
    private final ScrollView[] scrollViews = new ScrollView[3];
    private final TextView[] tabViews = new TextView[3];

    private TextView todayPill;
    private TextView todayStatusSub;
    private TextView todayStatusDetail;
    private TextView dateLabel;
    private TextView genLabel;
    private TextView tlMeta;
    private TextView tlBrief;
    private TextView tlGaps;
    private LinearLayout statsContainer;
    private LinearLayout timelineList;
    private final View[] deviceDots = new View[3];
    private final TextView[] deviceStates = new TextView[3];
    private final TextView[] deviceDetails = new TextView[3];
    private boolean deviceStatusBusy = false;

    private Switch autoSwitch;
    private Switch trackSwitch;
    private Switch voiceSwitch;
    private TextView trackStatusText;
    private TextView voiceStatusText;
    private boolean bindingContinuous = false;
    private TextView autostartHint;
    private TextView collectStatusText;
    private TextView collectResultText;
    private TextView lastCollectText;
    private TextView lastReminderText;
    private TextView permSummary;
    private LinearLayout permList;
    private TextView notifyStatusText;

    private TextView settingsPill;
    private TextView settingsStatusSub;
    private TextView settingsStatusDetail;
    private EditText hubInput;
    private EditText codeInput;
    private EditText nameInput;
    private LinearLayout pairFormContainer;
    private TextView pairSummary;
    private TextView pairToggle;
    private boolean pairExpanded = false;

    private final Runnable autoRefreshRunnable = new Runnable() {
        @Override
        public void run() {
            if (currentDate.equals(LocalDate.now()) && currentTab == 0) loadTimeline(false);
        }
    };

    /** 前台每 15 秒刷新设备在线状态，同时作为手机端心跳；退到后台即停止。 */
    private final Runnable deviceStatusRunnable = new Runnable() {
        @Override
        public void run() {
            refreshDeviceStatus();
            refreshCollectPanel();
            handler.postDelayed(this, 15000L);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Window window = getWindow();
        window.setStatusBarColor(C_BG);
        window.setNavigationBarColor(Color.WHITE);
        if (Build.VERSION.SDK_INT >= 26) {
            View decor = window.getDecorView();
            int flags = decor.getSystemUiVisibility();
            flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            decor.setSystemUiVisibility(flags);
        }
        setContentView(buildRoot());
        switchTab(0);
        refreshStatusView();
        refreshPermissions();
        refreshCollectPanel();
        loadTimeline(false);
        Tasks.checkConnection(this, result -> {
            if (result.optBoolean("ok", false)) {
                AppConfig.setLastSync(this, OffsetDateTime.now().format(HHMM));
                setConnectionUi(true, "已连接", "Hub " + AppConfig.hubUrl(this));
            } else {
                setConnectionUi(false, "未连接", result.optString("error", "检查网络或配对状态"));
            }
        });
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumeContinuousServices();
        refreshPermissions();
        refreshCollectPanel();
        refreshStatusView();
        handler.removeCallbacks(deviceStatusRunnable);
        refreshDeviceStatus();
        handler.postDelayed(deviceStatusRunnable, 15000L);
        handler.postDelayed(() -> {
            refreshPermissions();
            refreshCollectPanel();
        }, 350);
    }

    @Override
    protected void onPause() {
        handler.removeCallbacks(deviceStatusRunnable);
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (currentTab != 0) {
            switchTab(0);
        } else {
            super.onBackPressed();
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        refreshPermissions();
        if (requestCode == REQ_LOCATION) {
            Toast.makeText(this, "定位权限已更新", Toast.LENGTH_SHORT).show();
            resumeContinuousServices();
        } else if (requestCode == REQ_NOTIFICATION) {
            Toast.makeText(this, "通知权限已更新", Toast.LENGTH_SHORT).show();
        } else if (requestCode == REQ_AUDIO) {
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                if (AppConfig.voiceWakeEnabled(this)) VoiceWakeService.start(this);
                Toast.makeText(this, "麦克风权限已开启", Toast.LENGTH_SHORT).show();
            } else {
                AppConfig.setVoiceWakeEnabled(this, false);
                Toast.makeText(this, "未授予麦克风权限，人声唤醒已关闭", Toast.LENGTH_SHORT).show();
            }
        } else if (requestCode == REQ_BG_LOCATION) {
            Toast.makeText(this, "后台定位权限已更新", Toast.LENGTH_SHORT).show();
            resumeContinuousServices();
        }
        refreshCollectPanel();
    }

    private void resumeContinuousServices() {
        if (AppConfig.locationTrackEnabled(this) && Collector.hasLocationAccess(this)
                && !LocationTrackService.isRunning()) {
            LocationTrackService.start(this);
        }
        if (AppConfig.voiceWakeEnabled(this)
                && checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
                && !VoiceWakeService.isRunning()) {
            VoiceWakeService.start(this);
        }
    }

    private boolean hasBackgroundLocation() {
        if (Build.VERSION.SDK_INT < 29) return true;
        return checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    // ---------------- layout helpers ----------------

    private int dp(float value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private GradientDrawable rounded(int color, float radiusDp, int strokeColor, float strokeDp) {
        GradientDrawable g = new GradientDrawable();
        g.setShape(GradientDrawable.RECTANGLE);
        g.setColor(color);
        g.setCornerRadius(dp(radiusDp));
        if (strokeColor != 0 && strokeDp > 0) g.setStroke(dp(strokeDp), strokeColor);
        return g;
    }

    private GradientDrawable circle(int color) {
        GradientDrawable g = new GradientDrawable();
        g.setShape(GradientDrawable.OVAL);
        g.setColor(color);
        return g;
    }

    private TextView text(String value, float sp, int color, boolean bold) {
        TextView tv = new TextView(this);
        tv.setText(value);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        tv.setTextColor(color);
        tv.setTypeface(Typeface.create("sans-serif", bold ? Typeface.BOLD : Typeface.NORMAL));
        tv.setLineSpacing(0f, 1.16f);
        return tv;
    }

    private LinearLayout.LayoutParams matchWrap() {
        return new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
    }

    private LinearLayout.LayoutParams weightParams(float weight) {
        return new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, weight);
    }

    private LinearLayout.LayoutParams wrapParams() {
        return new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
    }

    private void setMargins(View v, int left, int top, int right, int bottom) {
        ViewGroup.LayoutParams raw = v.getLayoutParams();
        if (raw instanceof LinearLayout.LayoutParams) {
            ((LinearLayout.LayoutParams) raw).setMargins(dp(left), dp(top), dp(right), dp(bottom));
            v.setLayoutParams(raw);
        }
    }

    private TextView pill(String value, boolean ok) {
        TextView tv = text(value, 11.5f, ok ? C_GREEN : C_ORANGE, true);
        tv.setPadding(dp(10), dp(5), dp(10), dp(5));
        tv.setBackground(rounded(ok ? C_GREEN_SOFT : C_ORANGE_SOFT, 999f, 0, 0));
        return tv;
    }

    private TextView button(String label, boolean primary) {
        return button(label, primary ? "primary" : "secondary");
    }

    private TextView button(String label, String kind) {
        int bg;
        int fg;
        int stroke;
        if ("primary".equals(kind)) {
            bg = C_PURPLE;
            fg = Color.WHITE;
            stroke = 0;
        } else if ("outline".equals(kind)) {
            bg = Color.WHITE;
            fg = C_PURPLE;
            stroke = C_PURPLE;
        } else if ("danger".equals(kind)) {
            bg = C_DANGER_SOFT;
            fg = C_DANGER;
            stroke = 0;
        } else {
            bg = Color.WHITE;
            fg = C_TEXT;
            stroke = C_BORDER;
        }
        TextView tv = text(label, 13f, fg, true);
        tv.setGravity(Gravity.CENTER);
        tv.setPadding(dp(13), dp(9), dp(13), dp(9));
        tv.setMinHeight(dp(40));
        tv.setBackground(stroke != 0 ? rounded(bg, 10f, stroke, 1f) : rounded(bg, 10f, 0, 0));
        tv.setClickable(true);
        tv.setFocusable(true);
        return tv;
    }

    private StateListDrawable inputBackground() {
        StateListDrawable states = new StateListDrawable();
        states.addState(new int[]{android.R.attr.state_focused}, rounded(Color.WHITE, 10f, C_PURPLE, 1.5f));
        states.addState(new int[]{}, rounded(Color.WHITE, 10f, C_BORDER, 1f));
        return states;
    }

    private LinearLayout card() {
        LinearLayout c = new LinearLayout(this);
        c.setOrientation(LinearLayout.VERTICAL);
        c.setPadding(dp(16), dp(15), dp(16), dp(15));
        c.setBackground(rounded(C_CARD, 14f, C_BORDER, 1f));
        c.setElevation(dp(0.5f));
        LinearLayout.LayoutParams lp = matchWrap();
        lp.setMargins(dp(12), dp(7), dp(12), dp(2));
        c.setLayoutParams(lp);
        return c;
    }

    private View divider() {
        View v = new View(this);
        v.setBackgroundColor(C_DIVIDER);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1));
        lp.setMargins(0, dp(8), 0, dp(8));
        v.setLayoutParams(lp);
        return v;
    }

    /** 与插件时间轴顶部图标一致的淡紫脉冲图标块。 */
    private final class PulseIconView extends View {
        private final Paint bgPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint linePaint = new Paint(Paint.ANTI_ALIAS_FLAG);

        PulseIconView() {
            super(MainActivity.this);
            bgPaint.setColor(C_PURPLE_SOFT);
            bgPaint.setStyle(Paint.Style.FILL);
            linePaint.setColor(C_PURPLE);
            linePaint.setStyle(Paint.Style.STROKE);
            linePaint.setStrokeWidth(dp(2.1f));
            linePaint.setStrokeCap(Paint.Cap.ROUND);
            linePaint.setStrokeJoin(Paint.Join.ROUND);
        }

        @Override
        protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
            int size = dp(42);
            setMeasuredDimension(size, size);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            float w = getWidth();
            float h = getHeight();
            canvas.drawRoundRect(0, 0, w, h, dp(12), dp(12), bgPaint);
            float[][] pts = {{0.20f, 0.52f}, {0.36f, 0.52f}, {0.44f, 0.32f},
                    {0.55f, 0.70f}, {0.64f, 0.46f}, {0.80f, 0.46f}};
            Path p = new Path();
            for (int i = 0; i < pts.length; i++) {
                float x = pts[i][0] * w;
                float y = pts[i][1] * h;
                if (i == 0) p.moveTo(x, y); else p.lineTo(x, y);
            }
            canvas.drawPath(p, linePaint);
        }
    }

    private LinearLayout buildRoot() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(C_BG);

        // Header：浅色背景 + 淡紫图标块 + 标题/副标题 + 版本胶囊（对齐插件顶部）
        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setBackgroundColor(C_BG);
        header.setPadding(dp(18), dp(12), dp(18), dp(10));
        header.addView(new PulseIconView());
        LinearLayout titleCol = new LinearLayout(this);
        titleCol.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams titleLp = weightParams(1f);
        titleLp.setMargins(dp(12), 0, dp(8), 0);
        titleCol.setLayoutParams(titleLp);
        titleCol.addView(text("PFC", 21f, C_TEXT, true));
        titleCol.addView(text("外置前额叶 · Android 客户端", 11.5f, C_MUTED, false));
        header.addView(titleCol);
        TextView ver = text("v0.2.0", 10.5f, C_PURPLE, true);
        ver.setPadding(dp(9), dp(4), dp(9), dp(4));
        ver.setBackground(rounded(C_PURPLE_SOFT, 999f, 0, 0));
        header.addView(ver);
        root.addView(header);

        contentHost = new FrameLayout(this);
        LinearLayout.LayoutParams hostLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f);
        contentHost.setLayoutParams(hostLp);
        root.addView(contentHost);

        scrollViews[0] = buildTodayTab();
        scrollViews[1] = buildCollectTab();
        scrollViews[2] = buildSettingsTab();
        for (ScrollView sv : scrollViews) {
            sv.setVisibility(View.GONE);
            contentHost.addView(sv);
        }

        // Bottom tabs（白色底 + 顶部细分隔线 + 淡紫激活胶囊）
        View tabLine = new View(this);
        tabLine.setBackgroundColor(C_DIVIDER);
        root.addView(tabLine, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)));
        LinearLayout tabs = new LinearLayout(this);
        tabs.setOrientation(LinearLayout.HORIZONTAL);
        tabs.setBackgroundColor(Color.WHITE);
        tabs.setElevation(dp(6));
        tabs.setPadding(dp(10), dp(7), dp(10), dp(8));
        String[] labels = {"今日", "采集", "设置"};
        for (int i = 0; i < 3; i++) {
            final int index = i;
            TextView tab = text(labels[i], 13f, C_MUTED, true);
            tab.setGravity(Gravity.CENTER);
            tab.setPadding(0, dp(12), 0, dp(12));
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, dp(46), 1f);
            lp.setMargins(dp(3), 0, dp(3), 0);
            tab.setLayoutParams(lp);
            tab.setOnClickListener(v -> switchTab(index));
            tabs.addView(tab);
            tabViews[i] = tab;
        }
        root.addView(tabs);
        return root;
    }

    private ScrollView buildTodayTab() {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setClipToPadding(false);
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(0, dp(4), 0, dp(20));
        scroll.addView(col);

        // Status card
        LinearLayout statusCard = card();
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        todayPill = pill("已配对", true);
        row.addView(todayPill);
        todayStatusSub = text("设备 " + AppConfig.deviceId(this), 11.5f, C_MUTED, false);
        LinearLayout.LayoutParams subLp = weightParams(1f);
        subLp.setMargins(dp(10), 0, dp(6), 0);
        todayStatusSub.setLayoutParams(subLp);
        todayStatusSub.setMaxLines(2);
        row.addView(todayStatusSub);
        TextView check = button("检查", false);
        check.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f);
        check.setOnClickListener(v -> refreshConnection());
        row.addView(check);
        statusCard.addView(row);
        todayStatusDetail = text("正在检查连接…", 11.5f, C_MUTED, false);
        LinearLayout.LayoutParams detailLp = matchWrap();
        detailLp.setMargins(0, dp(8), 0, 0);
        todayStatusDetail.setLayoutParams(detailLp);
        statusCard.addView(todayStatusDetail);
        col.addView(statusCard);

        col.addView(buildDeviceStatusCard());

        // Date + summary card
        LinearLayout summaryCard = card();
        LinearLayout nav = new LinearLayout(this);
        nav.setOrientation(LinearLayout.HORIZONTAL);
        nav.setGravity(Gravity.CENTER_VERTICAL);
        TextView prev = button("‹", false);
        prev.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f);
        prev.setPadding(dp(12), dp(2), dp(12), dp(4));
        prev.setOnClickListener(v -> shiftDate(-1));
        nav.addView(prev);
        LinearLayout dateCol = new LinearLayout(this);
        dateCol.setOrientation(LinearLayout.VERTICAL);
        dateCol.setGravity(Gravity.CENTER_HORIZONTAL);
        dateCol.setLayoutParams(weightParams(1f));
        dateLabel = text("—", 15f, C_TEXT, true);
        dateLabel.setGravity(Gravity.CENTER);
        genLabel = text("—", 11f, C_MUTED, false);
        genLabel.setGravity(Gravity.CENTER);
        dateCol.addView(dateLabel);
        dateCol.addView(genLabel);
        nav.addView(dateCol);
        TextView next = button("›", false);
        next.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f);
        next.setPadding(dp(12), dp(2), dp(12), dp(4));
        next.setOnClickListener(v -> shiftDate(1));
        nav.addView(next);
        summaryCard.addView(nav);

        statsContainer = new LinearLayout(this);
        statsContainer.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams statsLp = matchWrap();
        statsLp.setMargins(0, dp(12), 0, 0);
        statsContainer.setLayoutParams(statsLp);
        summaryCard.addView(statsContainer);
        col.addView(summaryCard);

        // Timeline card
        LinearLayout tlCard = card();
        LinearLayout tlHead = new LinearLayout(this);
        tlHead.setOrientation(LinearLayout.HORIZONTAL);
        tlHead.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout tlTitleCol = new LinearLayout(this);
        tlTitleCol.setOrientation(LinearLayout.VERTICAL);
        tlTitleCol.setLayoutParams(weightParams(1f));
        tlTitleCol.addView(text("行程时间轴", 15f, C_TEXT, true));
        tlMeta = text("加载中…", 11f, C_MUTED, false);
        tlTitleCol.addView(tlMeta);
        tlHead.addView(tlTitleCol);
        TextView refresh = button("刷新", "outline");
        refresh.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f);
        refresh.setPadding(dp(12), dp(7), dp(12), dp(7));
        refresh.setOnClickListener(v -> loadTimeline(true));
        tlHead.addView(refresh);
        tlCard.addView(tlHead);

        tlBrief = text("", 12f, C_TEXT, false);
        tlBrief.setPadding(dp(10), dp(8), dp(10), dp(8));
        tlBrief.setBackground(rounded(C_PURPLE_SOFT, 9f, 0, 0));
        LinearLayout.LayoutParams briefLp = matchWrap();
        briefLp.setMargins(0, dp(8), 0, 0);
        tlBrief.setLayoutParams(briefLp);
        tlBrief.setVisibility(View.GONE);
        tlCard.addView(tlBrief);

        tlGaps = text("", 11.5f, C_ORANGE, false);
        tlGaps.setPadding(dp(10), dp(6), dp(10), dp(6));
        tlGaps.setBackground(rounded(C_ORANGE_SOFT, 9f, 0, 0));
        LinearLayout.LayoutParams gapsLp = matchWrap();
        gapsLp.setMargins(0, dp(8), 0, 0);
        tlGaps.setLayoutParams(gapsLp);
        tlGaps.setVisibility(View.GONE);
        tlCard.addView(tlGaps);

        timelineList = new LinearLayout(this);
        timelineList.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams listLp = matchWrap();
        listLp.setMargins(0, dp(8), 0, 0);
        timelineList.setLayoutParams(listLp);
        tlCard.addView(timelineList);
        col.addView(tlCard);

        return scroll;
    }

    private ScrollView buildCollectTab() {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setClipToPadding(false);
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(0, dp(4), 0, dp(20));
        scroll.addView(col);

        // Auto collect card
        LinearLayout autoCard = card();
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout titleCol = new LinearLayout(this);
        titleCol.setOrientation(LinearLayout.VERTICAL);
        titleCol.setLayoutParams(weightParams(1f));
        titleCol.addView(text("自动采集", 15f, C_TEXT, true));
        collectStatusText = text("每 15 分钟采集并同步提醒", 11f, C_MUTED, false);
        titleCol.addView(collectStatusText);
        row.addView(titleCol);
        autoSwitch = new Switch(this);
        autoSwitch.setThumbTintList(new ColorStateList(
                new int[][]{new int[]{android.R.attr.state_checked}, new int[]{}},
                new int[]{C_PURPLE, Color.parseColor("#C9C3DA")}));
        autoSwitch.setTrackTintList(new ColorStateList(
                new int[][]{new int[]{android.R.attr.state_checked}, new int[]{}},
                new int[]{C_PURPLE_SOFT, Color.parseColor("#E5E1EE")}));
        autoSwitch.setChecked(AppConfig.autoCollect(this));
        autoSwitch.setOnCheckedChangeListener((buttonView, isChecked) -> {
            if (bindingAuto) return;
            AppConfig.setAutoCollect(this, isChecked);
            if (isChecked) {
                AppConfig.setNextPeriodic(this, 0L);
                Tasks.ensurePeriodic(this);
                Tasks.periodicSync(this);
                Toast.makeText(this, "自动采集已开启", Toast.LENGTH_SHORT).show();
            } else {
                Tasks.ensurePeriodic(this);
                Toast.makeText(this, "自动采集已关闭", Toast.LENGTH_SHORT).show();
            }
            refreshCollectPanel();
        });
        row.addView(autoSwitch);
        autoCard.addView(row);

        autostartHint = text("开机自启动：重启后自动恢复采集与提醒 · 前往系统设置", 11f, C_PURPLE, false);
        LinearLayout.LayoutParams autoLp = matchWrap();
        autoLp.setMargins(0, dp(8), 0, 0);
        autostartHint.setLayoutParams(autoLp);
        autostartHint.setOnClickListener(v -> openAutostartSettings());
        autoCard.addView(autostartHint);

        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams actionsLp = matchWrap();
        actionsLp.setMargins(0, dp(12), 0, 0);
        actions.setLayoutParams(actionsLp);
        TextView collectBtn = button("立即采集并上报", true);
        collectBtn.setLayoutParams(weightParams(1f));
        collectBtn.setOnClickListener(v -> runCollectNow());
        actions.addView(collectBtn);
        TextView syncBtn = button("同步提醒", false);
        LinearLayout.LayoutParams syncLp = wrapParams();
        syncLp.setMargins(dp(8), 0, 0, 0);
        syncBtn.setLayoutParams(syncLp);
        syncBtn.setOnClickListener(v -> runSyncReminders());
        actions.addView(syncBtn);
        autoCard.addView(actions);

        collectResultText = text("", 12f, C_TEXT, false);
        LinearLayout.LayoutParams resultLp = matchWrap();
        resultLp.setMargins(0, dp(10), 0, 0);
        collectResultText.setLayoutParams(resultLp);
        collectResultText.setVisibility(View.GONE);
        autoCard.addView(collectResultText);

        lastCollectText = text("", 11.5f, C_MUTED, false);
        LinearLayout.LayoutParams lastLp = matchWrap();
        lastLp.setMargins(0, dp(8), 0, 0);
        lastCollectText.setLayoutParams(lastLp);
        autoCard.addView(lastCollectText);
        lastReminderText = text("", 11.5f, C_MUTED, false);
        LinearLayout.LayoutParams remLp = matchWrap();
        remLp.setMargins(0, dp(4), 0, 0);
        lastReminderText.setLayoutParams(remLp);
        autoCard.addView(lastReminderText);
        col.addView(autoCard);

        // Continuous recording card: location track + voice wake
        LinearLayout contCard = card();
        contCard.addView(text("持续记录", 15f, C_TEXT, true));
        TextView contSub = text("足迹与语音都在本机处理；只上传位置/地名与转写文字，不上传音频与原始轨迹文件。",
                11f, C_MUTED, false);
        LinearLayout.LayoutParams contSubLp = matchWrap();
        contSubLp.setMargins(0, dp(4), 0, dp(8));
        contSub.setLayoutParams(contSubLp);
        contCard.addView(contSub);

        LinearLayout trackRow = new LinearLayout(this);
        trackRow.setOrientation(LinearLayout.HORIZONTAL);
        trackRow.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout trackCol = new LinearLayout(this);
        trackCol.setOrientation(LinearLayout.VERTICAL);
        trackCol.setLayoutParams(weightParams(1f));
        trackCol.addView(text("持续记录足迹", 13.5f, C_TEXT, true));
        trackCol.addView(text("自动识别停留与出行（步行 / 骑行 / 驾车）", 11f, C_MUTED, false));
        trackRow.addView(trackCol);
        trackSwitch = new Switch(this);
        trackSwitch.setThumbTintList(new ColorStateList(
                new int[][]{new int[]{android.R.attr.state_checked}, new int[]{}},
                new int[]{C_PURPLE, Color.parseColor("#C9C3DA")}));
        trackSwitch.setTrackTintList(new ColorStateList(
                new int[][]{new int[]{android.R.attr.state_checked}, new int[]{}},
                new int[]{C_PURPLE_SOFT, Color.parseColor("#E5E1EE")}));
        trackSwitch.setChecked(AppConfig.locationTrackEnabled(this));
        trackSwitch.setOnCheckedChangeListener((buttonView, isChecked) -> {
            if (bindingContinuous) return;
            AppConfig.setLocationTrackEnabled(this, isChecked);
            if (isChecked) {
                if (!Collector.hasLocationAccess(this)) {
                    requestPermissions(new String[]{
                            Manifest.permission.ACCESS_FINE_LOCATION,
                            Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_LOCATION);
                } else {
                    if (AppConfig.trackStatus(this).isEmpty()) {
                        AppConfig.setTrackStatus(this, "足迹记录已开启 · 等待首次定位");
                    }
                    LocationTrackService.start(this);
                    Toast.makeText(this, "足迹记录已开启", Toast.LENGTH_SHORT).show();
                }
            } else {
                LocationTrackService.stop(this);
                Toast.makeText(this, "足迹记录已关闭", Toast.LENGTH_SHORT).show();
            }
            refreshCollectPanel();
        });
        trackRow.addView(trackSwitch);
        contCard.addView(trackRow);
        trackStatusText = text("", 11f, C_MUTED, false);
        LinearLayout.LayoutParams trackLp = matchWrap();
        trackLp.setMargins(0, dp(6), 0, 0);
        trackStatusText.setLayoutParams(trackLp);
        contCard.addView(trackStatusText);

        LinearLayout.LayoutParams divLp = matchWrap();
        divLp.setMargins(0, dp(10), 0, dp(10));
        LinearLayout divWrap = new LinearLayout(this);
        divWrap.setLayoutParams(divLp);
        View divLine = new View(this);
        divLine.setBackgroundColor(Color.parseColor("#ECE8F5"));
        divLine.setLayoutParams(new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(1)));
        divWrap.addView(divLine);
        contCard.addView(divWrap);

        LinearLayout voiceRow = new LinearLayout(this);
        voiceRow.setOrientation(LinearLayout.HORIZONTAL);
        voiceRow.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout voiceCol = new LinearLayout(this);
        voiceCol.setOrientation(LinearLayout.VERTICAL);
        voiceCol.setLayoutParams(weightParams(1f));
        voiceCol.addView(text("人声唤醒自动转写", 13.5f, C_TEXT, true));
        voiceCol.addView(text("默认关闭 · 检测到人声后本机识别为文字", 11f, C_MUTED, false));
        voiceRow.addView(voiceCol);
        voiceSwitch = new Switch(this);
        voiceSwitch.setThumbTintList(new ColorStateList(
                new int[][]{new int[]{android.R.attr.state_checked}, new int[]{}},
                new int[]{C_PURPLE, Color.parseColor("#C9C3DA")}));
        voiceSwitch.setTrackTintList(new ColorStateList(
                new int[][]{new int[]{android.R.attr.state_checked}, new int[]{}},
                new int[]{C_PURPLE_SOFT, Color.parseColor("#E5E1EE")}));
        voiceSwitch.setChecked(AppConfig.voiceWakeEnabled(this));
        voiceSwitch.setOnCheckedChangeListener((buttonView, isChecked) -> {
            if (bindingContinuous) return;
            if (isChecked) {
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                    AppConfig.setVoiceWakeEnabled(this, true);
                    requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_AUDIO);
                } else {
                    AppConfig.setVoiceWakeEnabled(this, true);
                    AppConfig.setVoiceStatus(this, "待机中 · 检测到人声后自动转写");
                    VoiceWakeService.start(this);
                    Toast.makeText(this, "人声唤醒已开启", Toast.LENGTH_SHORT).show();
                }
            } else {
                AppConfig.setVoiceWakeEnabled(this, false);
                VoiceWakeService.stop(this);
                Toast.makeText(this, "人声唤醒已关闭", Toast.LENGTH_SHORT).show();
            }
            refreshCollectPanel();
        });
        voiceRow.addView(voiceSwitch);
        contCard.addView(voiceRow);
        voiceStatusText = text("", 11f, C_MUTED, false);
        LinearLayout.LayoutParams voiceLp = matchWrap();
        voiceLp.setMargins(0, dp(6), 0, 0);
        voiceStatusText.setLayoutParams(voiceLp);
        contCard.addView(voiceStatusText);

        TextView contHint = text(
                "足迹：20–60 秒定位采样；150 米内停留每 5 分钟记一段，离开后按速度识别步行 / 骑行 / 驾车，静止 5 分钟视为到达并保留地名。\n"
                        + "人声：持续人声能量触发，系统离线语音识别（zh-CN，最长 20 秒）转成文字后上传。\n"
                        + "锁屏持续记录需在权限体检里开启「后台定位」与「电池优化」。",
                11f, C_MUTED, false);
        LinearLayout.LayoutParams contHintLp = matchWrap();
        contHintLp.setMargins(0, dp(8), 0, 0);
        contHint.setLayoutParams(contHintLp);
        contCard.addView(contHint);
        col.addView(contCard);

        // Permissions card
        LinearLayout permCard = card();
        LinearLayout permHead = new LinearLayout(this);
        permHead.setOrientation(LinearLayout.HORIZONTAL);
        permHead.setGravity(Gravity.CENTER_VERTICAL);
        TextView permTitle = text("权限体检", 15f, C_TEXT, true);
        permTitle.setLayoutParams(weightParams(1f));
        permHead.addView(permTitle);
        permSummary = pill("0/8", false);
        permHead.addView(permSummary);
        permCard.addView(permHead);
        TextView permHint = text("点击每一项可跳到对应的系统设置页，返回后自动复查。", 11f, C_MUTED, false);
        LinearLayout.LayoutParams hintLp = matchWrap();
        hintLp.setMargins(0, dp(6), 0, 0);
        permHint.setLayoutParams(hintLp);
        permCard.addView(permHint);
        permList = new LinearLayout(this);
        permList.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams permListLp = matchWrap();
        permListLp.setMargins(0, dp(6), 0, 0);
        permList.setLayoutParams(permListLp);
        permCard.addView(permList);
        col.addView(permCard);

        // Notification info card
        LinearLayout infoCard = card();
        infoCard.addView(text("采集范围与隐私", 15f, C_TEXT, true));
        TextView info = text(
                "使用情况：仅聚合最近 15 分钟各应用前台时长，不读取输入内容。\n"
                        + "定位：持续足迹记录 20–60 秒采样，按停留 / 出行分段上报地名与坐标（距离开车步行等），不上传原始轨迹文件。\n"
                        + "语音：仅在开启「人声唤醒」后使用麦克风，系统离线识别为中文文字后上传摘要与转写文本，音频不保存、不上传。\n"
                        + "通知：仅微信、飞书、短信；验证码、支付、银行等敏感通知直接跳过，标题与正文在设备与 Hub 双重脱敏。\n"
                        + "离线队列：网络失败时事件加密排队（最多 300 条），恢复后自动补传。",
                12f, C_MUTED, false);
        LinearLayout.LayoutParams infoLp = matchWrap();
        infoLp.setMargins(0, dp(8), 0, 0);
        info.setLayoutParams(infoLp);
        infoCard.addView(info);
        notifyStatusText = text("", 11.5f, C_MUTED, false);
        LinearLayout.LayoutParams notifyLp = matchWrap();
        notifyLp.setMargins(0, dp(8), 0, 0);
        notifyStatusText.setLayoutParams(notifyLp);
        infoCard.addView(notifyStatusText);
        col.addView(infoCard);

        return scroll;
    }

    private ScrollView buildSettingsTab() {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setClipToPadding(false);
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(0, dp(4), 0, dp(20));
        scroll.addView(col);

        LinearLayout statusCard = card();
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        settingsPill = pill("已配对", true);
        row.addView(settingsPill);
        settingsStatusSub = text("", 11.5f, C_MUTED, false);
        LinearLayout.LayoutParams subLp = weightParams(1f);
        subLp.setMargins(dp(10), 0, 0, 0);
        settingsStatusSub.setLayoutParams(subLp);
        row.addView(settingsStatusSub);
        statusCard.addView(row);
        settingsStatusDetail = text("", 11.5f, C_MUTED, false);
        LinearLayout.LayoutParams detailLp = matchWrap();
        detailLp.setMargins(0, dp(8), 0, 0);
        settingsStatusDetail.setLayoutParams(detailLp);
        statusCard.addView(settingsStatusDetail);

        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams actionsLp = matchWrap();
        actionsLp.setMargins(0, dp(12), 0, 0);
        actions.setLayoutParams(actionsLp);
        TextView check = button("检查连接", true);
        check.setLayoutParams(weightParams(1f));
        check.setOnClickListener(v -> refreshConnection());
        actions.addView(check);
        TextView sync = button("同步提醒", false);
        LinearLayout.LayoutParams syncLp = weightParams(1f);
        syncLp.setMargins(dp(8), 0, 0, 0);
        sync.setLayoutParams(syncLp);
        sync.setOnClickListener(v -> runSyncReminders());
        actions.addView(sync);
        statusCard.addView(actions);
        col.addView(statusCard);

        LinearLayout pairCard = card();
        LinearLayout pairHead = new LinearLayout(this);
        pairHead.setOrientation(LinearLayout.HORIZONTAL);
        pairHead.setGravity(Gravity.CENTER_VERTICAL);
        TextView pairTitle = text("设备配对", 15f, C_TEXT, true);
        pairTitle.setLayoutParams(weightParams(1f));
        pairHead.addView(pairTitle);
        pairToggle = text("重新配对 / 更换设备 ›", 12f, C_PURPLE, true);
        pairToggle.setPadding(dp(10), dp(6), dp(10), dp(6));
        pairToggle.setBackground(rounded(C_PURPLE_SOFT, 999f, 0, 0));
        pairToggle.setClickable(true);
        pairToggle.setFocusable(true);
        pairToggle.setOnClickListener(v -> {
            pairExpanded = !pairExpanded;
            refreshPairingSection();
        });
        pairHead.addView(pairToggle);
        pairCard.addView(pairHead);

        pairSummary = text("", 12f, C_MUTED, false);
        LinearLayout.LayoutParams pairSummaryLp = matchWrap();
        pairSummaryLp.setMargins(0, dp(8), 0, 0);
        pairSummary.setLayoutParams(pairSummaryLp);
        pairCard.addView(pairSummary);

        pairFormContainer = new LinearLayout(this);
        pairFormContainer.setOrientation(LinearLayout.VERTICAL);
        pairCard.addView(pairFormContainer);

        TextView pairDesc = text("输入 6 位配对码即可绑定。令牌使用 Android Keystore AES-GCM 加密保存在本机，不写入日志。",
                11.5f, C_MUTED, false);
        LinearLayout.LayoutParams descLp = matchWrap();
        descLp.setMargins(0, dp(6), 0, dp(10));
        pairDesc.setLayoutParams(descLp);
        pairFormContainer.addView(pairDesc);
        hubInput = editText("Hub 地址", AppConfig.hubUrl(this), InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        pairFormContainer.addView(inputBlock("Hub 地址", hubInput));
        codeInput = editText("6 位配对码", "", InputType.TYPE_CLASS_NUMBER);
        codeInput.setMaxLines(1);
        pairFormContainer.addView(inputBlock("6 位配对码", codeInput));
        nameInput = editText("设备名", AppConfig.deviceName(this), InputType.TYPE_CLASS_TEXT);
        pairFormContainer.addView(inputBlock("设备名", nameInput));

        LinearLayout pairActions = new LinearLayout(this);
        pairActions.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams pairActionsLp = matchWrap();
        pairActionsLp.setMargins(0, dp(12), 0, 0);
        pairActions.setLayoutParams(pairActionsLp);
        TextView pairBtn = button("配对并保存", true);
        pairBtn.setLayoutParams(weightParams(1f));
        pairBtn.setOnClickListener(v -> doPair());
        pairActions.addView(pairBtn);
        TextView clearBtn = button("清除令牌", "danger");
        LinearLayout.LayoutParams clearLp = weightParams(1f);
        clearLp.setMargins(dp(8), 0, 0, 0);
        clearBtn.setLayoutParams(clearLp);
        clearBtn.setOnClickListener(v -> clearPairing());
        pairActions.addView(clearBtn);
        pairFormContainer.addView(pairActions);
        col.addView(pairCard);

        LinearLayout aboutCard = card();
        aboutCard.addView(text("关于", 15f, C_TEXT, true));
        TextView about = text("PFC Android 0.2.0\n原生采集 · 离线队列 · 行程时间轴 · 提醒同步 · 无 GMS 依赖",
                12f, C_MUTED, false);
        LinearLayout.LayoutParams aboutLp = matchWrap();
        aboutLp.setMargins(0, dp(6), 0, 0);
        about.setLayoutParams(aboutLp);
        aboutCard.addView(about);
        col.addView(aboutCard);
        return scroll;
    }

    private EditText editText(String hint, String value, int inputType) {
        EditText e = new EditText(this);
        e.setHint(hint);
        e.setText(value);
        e.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f);
        e.setTextColor(C_TEXT);
        e.setHintTextColor(Color.parseColor("#9CA3AF"));
        e.setInputType(inputType);
        e.setSingleLine(true);
        e.setMinHeight(dp(44));
        e.setPadding(dp(12), dp(9), dp(12), dp(9));
        e.setBackground(inputBackground());
        return e;
    }

    private View inputBlock(String label, EditText editText) {
        LinearLayout block = new LinearLayout(this);
        block.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams lp = matchWrap();
        lp.setMargins(0, dp(8), 0, 0);
        block.setLayoutParams(lp);
        block.addView(text(label, 11f, C_MUTED, false));
        LinearLayout.LayoutParams editLp = matchWrap();
        editLp.setMargins(0, dp(4), 0, 0);
        editText.setLayoutParams(editLp);
        block.addView(editText);
        return block;
    }

    // ---------------- tab and status ----------------

    private LinearLayout buildDeviceStatusCard() {
        LinearLayout card = card();
        LinearLayout head = new LinearLayout(this);
        head.setOrientation(LinearLayout.HORIZONTAL);
        head.setGravity(Gravity.CENTER_VERTICAL);
        TextView title = text("设备在线", 15f, C_TEXT, true);
        title.setLayoutParams(weightParams(1f));
        head.addView(title);
        TextView refresh = button("刷新", "outline");
        refresh.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f);
        refresh.setPadding(dp(12), dp(7), dp(12), dp(7));
        refresh.setOnClickListener(v -> refreshDeviceStatus());
        head.addView(refresh);
        card.addView(head);

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams rowLp = matchWrap();
        rowLp.setMargins(0, dp(10), 0, 0);
        row.setLayoutParams(rowLp);
        String[] keys = {"server", "computer", "phone"};
        String[] labels = {"服务器", "电脑", "手机"};
        for (int i = 0; i < keys.length; i++) {
            LinearLayout cell = new LinearLayout(this);
            cell.setOrientation(LinearLayout.VERTICAL);
            cell.setPadding(dp(8), dp(8), dp(8), dp(8));
            cell.setBackground(rounded(C_SUBTLE, 10f, 0, 0));
            LinearLayout.LayoutParams cellLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            cellLp.setMargins(dp(i == 0 ? 0 : 4), 0, dp(i == 2 ? 0 : 4), 0);
            cell.setLayoutParams(cellLp);
            LinearLayout top = new LinearLayout(this);
            top.setOrientation(LinearLayout.HORIZONTAL);
            top.setGravity(Gravity.CENTER_VERTICAL);
            View dot = new View(this);
            dot.setLayoutParams(new LinearLayout.LayoutParams(dp(7), dp(7)));
            dot.setBackground(circle(C_FAINT));
            top.addView(dot);
            TextView label = text(labels[i], 11.5f, C_TEXT, true);
            LinearLayout.LayoutParams labelLp = wrapParams();
            labelLp.setMargins(dp(5), 0, 0, 0);
            label.setLayoutParams(labelLp);
            top.addView(label);
            cell.addView(top);
            TextView state = text("读取中…", 12.5f, C_MUTED, true);
            LinearLayout.LayoutParams stateLp = matchWrap();
            stateLp.setMargins(0, dp(5), 0, 0);
            state.setLayoutParams(stateLp);
            state.setMaxLines(1);
            cell.addView(state);
            TextView detail = text("等待 Hub 状态", 10.5f, C_FAINT, false);
            LinearLayout.LayoutParams detailLp = matchWrap();
            detailLp.setMargins(0, dp(2), 0, 0);
            detail.setLayoutParams(detailLp);
            detail.setMaxLines(2);
            detail.setEllipsize(android.text.TextUtils.TruncateAt.END);
            cell.addView(detail);
            deviceDots[i] = dot;
            deviceStates[i] = state;
            deviceDetails[i] = detail;
            row.addView(cell);
        }
        card.addView(row);
        return card;
    }

    private int activityColor(String activity) {
        if ("online".equals(activity)) return C_GREEN;
        if ("recent".equals(activity)) return C_ORANGE;
        if ("offline".equals(activity)) return C_DANGER;
        return C_FAINT;
    }

    private void applyDeviceSlots(JSONArray slots) {
        if (slots == null) return;
        for (int i = 0; i < slots.length(); i++) {
            JSONObject slot = slots.optJSONObject(i);
            if (slot == null) continue;
            String key = slot.optString("key", "");
            int idx = "server".equals(key) ? 0 : "computer".equals(key) ? 1 : "phone".equals(key) ? 2 : -1;
            if (idx < 0 || deviceDots[idx] == null) continue;
            String activity = slot.optString("activity", "unknown");
            int color = activityColor(activity);
            deviceDots[idx].setBackground(circle(color));
            deviceStates[idx].setText(slot.optString("state", "未知"));
            deviceStates[idx].setTextColor(color);
            deviceDetails[idx].setText(slot.optString("detail", ""));
        }
    }

    private void refreshDeviceStatus() {
        if (deviceStatusBusy) return;
        if (!AppConfig.hasToken(this)) {
            applyDeviceSlots(Tasks.summarizeDeviceStatus(null, false, true));
            return;
        }
        deviceStatusBusy = true;
        Tasks.deviceStatus(this, result -> {
            deviceStatusBusy = false;
            applyDeviceSlots(result.optJSONArray("slots"));
        });
    }

    private void switchTab(int index) {
        currentTab = index;
        for (int i = 0; i < 3; i++) {
            scrollViews[i].setVisibility(i == index ? View.VISIBLE : View.GONE);
            tabViews[i].setBackground(i == index
                    ? rounded(C_PURPLE_SOFT, 12f, 0, 0)
                    : rounded(Color.TRANSPARENT, 12f, 0, 0));
            tabViews[i].setTextColor(i == index ? C_PURPLE : C_MUTED);
        }
        if (index == 0) {
            if (!timelineLoading) loadTimeline(false);
        } else if (index == 1) {
            refreshPermissions();
            refreshCollectPanel();
        } else if (index == 2) {
            refreshStatusView();
        }
    }

    private void refreshStatusView() {
        boolean paired = AppConfig.hasToken(this);
        String pillText = !paired ? "未配对" : connectionState > 0 ? "已连接" : connectionState < 0 ? "未连接" : "已配对";
        boolean good = paired && connectionState >= 0;
        if (todayPill != null) {
            todayPill.setText(pillText);
            todayPill.setTextColor(good ? C_GREEN : C_ORANGE);
            todayPill.setBackground(rounded(good ? C_GREEN_SOFT : C_ORANGE_SOFT, 999f, 0, 0));
            todayStatusSub.setText(paired
                    ? "设备 " + AppConfig.deviceId(this) + " · " + AppConfig.deviceName(this)
                    : "在“设置”中输入配对码");
            if (settingsPill != null) {
                settingsPill.setText(pillText);
                settingsPill.setTextColor(good ? C_GREEN : C_ORANGE);
                settingsPill.setBackground(rounded(good ? C_GREEN_SOFT : C_ORANGE_SOFT, 999f, 0, 0));
                settingsStatusSub.setText(paired ? AppConfig.deviceName(this) : "尚未配对");
            }
        }
        String detail = "Hub " + AppConfig.hubUrl(this);
        String last = AppConfig.lastSync(this);
        if (last != null && !last.isEmpty()) detail += " · 最近同步 " + last;
        if (todayStatusDetail != null) todayStatusDetail.setText(detail);
        if (settingsStatusDetail != null) settingsStatusDetail.setText(detail);
        if (hubInput != null && !hubInput.hasFocus()) hubInput.setText(AppConfig.hubUrl(this));
        if (nameInput != null && !nameInput.hasFocus()) nameInput.setText(AppConfig.deviceName(this));
        refreshPairingSection();
    }

    /** 已配对时默认收起配对表单，只保留状态摘要与“重新配对 / 更换设备”入口。 */
    private void refreshPairingSection() {
        if (pairFormContainer == null || pairSummary == null || pairToggle == null) return;
        boolean paired = AppConfig.hasToken(this);
        boolean showForm = !paired || pairExpanded;
        pairFormContainer.setVisibility(showForm ? View.VISIBLE : View.GONE);
        pairSummary.setVisibility(paired && !pairExpanded ? View.VISIBLE : View.GONE);
        pairToggle.setVisibility(paired ? View.VISIBLE : View.GONE);
        if (paired && !pairExpanded) {
            pairSummary.setText("已配对 · " + AppConfig.deviceName(this) + " · Hub " + AppConfig.hubUrl(this));
            pairToggle.setText("重新配对 / 更换设备 ›");
        } else if (paired) {
            pairSummary.setText("已配对 · " + AppConfig.deviceName(this) + " · Hub " + AppConfig.hubUrl(this));
            pairToggle.setText("收起 ›");
        }
    }

    private void setConnectionUi(boolean online, String pillText, String detail) {
        connectionState = online ? 1 : ("未配对".equals(pillText) ? 0 : -1);
        if (online) {
            todayPill.setText(pillText);
            todayPill.setTextColor(C_GREEN);
            todayPill.setBackground(rounded(C_GREEN_SOFT, 999f, 0, 0));
            todayStatusSub.setText("设备 " + AppConfig.deviceId(this) + " · " + AppConfig.deviceName(this));
            todayStatusDetail.setText(detail);
            if (settingsPill != null) {
                settingsPill.setText(pillText);
                settingsPill.setTextColor(C_GREEN);
                settingsPill.setBackground(rounded(C_GREEN_SOFT, 999f, 0, 0));
                settingsStatusSub.setText(AppConfig.deviceName(this));
                settingsStatusDetail.setText(detail);
            }
        } else {
            todayPill.setText(pillText);
            todayPill.setTextColor(C_ORANGE);
            todayPill.setBackground(rounded(C_ORANGE_SOFT, 999f, 0, 0));
            todayStatusDetail.setText(detail);
            if (settingsPill != null) {
                settingsPill.setText(pillText);
                settingsPill.setTextColor(C_ORANGE);
                settingsPill.setBackground(rounded(C_ORANGE_SOFT, 999f, 0, 0));
                settingsStatusDetail.setText(detail);
            }
        }
    }

    private void refreshConnection() {
        if (!AppConfig.hasToken(this)) {
            Toast.makeText(this, "请先在“设置”中配对设备", Toast.LENGTH_SHORT).show();
            switchTab(2);
            return;
        }
        todayStatusDetail.setText("正在检查连接…");
        Tasks.checkConnection(this, result -> {
            if (result.optBoolean("ok", false)) {
                String stamp = OffsetDateTime.now().format(HHMM);
                AppConfig.setLastSync(this, stamp);
                setConnectionUi(true, "已连接", "Hub " + AppConfig.hubUrl(this));
                Toast.makeText(this, "连接正常", Toast.LENGTH_SHORT).show();
                refreshDeviceStatus();
                loadTimeline(false);
            } else {
                setConnectionUi(false, "未连接", result.optString("error", "检查网络或配对状态"));
                Toast.makeText(this, "连接失败：" + result.optString("error", "未知错误"), Toast.LENGTH_SHORT).show();
            }
        });
    }

    private void openAutostartSettings() {
        // MIUI / HyperOS 自启动管理页；其他 ROM 回退到应用详情页，由用户允许自启动/后台运行。
        Intent miui = new Intent();
        miui.setClassName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity");
        try {
            startActivity(miui);
            return;
        } catch (Exception ignored) {
            // fall through
        }
        try {
            Intent details = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.parse("package:" + getPackageName()));
            startActivity(details);
        } catch (Exception e) {
            Toast.makeText(this, "请在系统设置中允许 PFC 自启动", Toast.LENGTH_SHORT).show();
        }
    }

    private void refreshCollectPanel() {
        if (autoSwitch != null) {
            bindingAuto = true;
            autoSwitch.setChecked(AppConfig.autoCollect(this));
            bindingAuto = false;
        }
        if (trackSwitch != null && voiceSwitch != null) {
            bindingContinuous = true;
            trackSwitch.setChecked(AppConfig.locationTrackEnabled(this));
            voiceSwitch.setChecked(AppConfig.voiceWakeEnabled(this));
            bindingContinuous = false;
        }
        if (trackStatusText != null) {
            boolean on = AppConfig.locationTrackEnabled(this);
            String st = AppConfig.trackStatus(this);
            if (!on) trackStatusText.setText("足迹记录：已关闭");
            else if (!Collector.hasLocationAccess(this)) trackStatusText.setText("足迹记录：等待定位权限（点击上方权限体检开启）");
            else if (!LocationTrackService.isRunning() && (st == null || st.isEmpty()))
                trackStatusText.setText("足迹记录：已开启，进入前台后启动服务");
            else trackStatusText.setText((st == null || st.isEmpty() ? "服务运行中"
                    : (st.startsWith("足迹记录") ? st : "足迹记录：" + st)));
        }
        if (voiceStatusText != null) {
            boolean on = AppConfig.voiceWakeEnabled(this);
            String st = AppConfig.voiceStatus(this);
            if (!on) voiceStatusText.setText("人声唤醒：已关闭");
            else if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED)
                voiceStatusText.setText("人声唤醒：等待麦克风权限");
            else voiceStatusText.setText("人声唤醒：" + (st == null || st.isEmpty() ? "服务运行中" : st));
        }
        if (collectStatusText != null) {
            long next = AppConfig.nextPeriodic(this);
            String suffix = "";
            if (AppConfig.autoCollect(this) && next > System.currentTimeMillis()) {
                long mins = Math.max(1, (next - System.currentTimeMillis() + 59999) / 60000);
                suffix = " · 约 " + mins + " 分钟后";
            }
            collectStatusText.setText(AppConfig.autoCollect(this) ? "每 15 分钟采集并同步提醒" + suffix : "自动采集已关闭");
        }
        if (autostartHint != null) {
            autostartHint.setText(AppConfig.autoCollect(this)
                    ? "开机自启动：重启后自动恢复采集与提醒 · 前往系统设置"
                    : "开机自启动：开启自动采集后生效 · 前往系统设置");
        }
        if (lastCollectText != null) {
            String last = AppConfig.lastCollect(this);
            lastCollectText.setText(last == null || last.isEmpty() ? "尚未采集" : "最近：" + last);
        }
        if (lastReminderText != null) {
            String rem = AppConfig.lastReminderSync(this);
            lastReminderText.setTextColor(C_MUTED);
            lastReminderText.setText(rem == null || rem.isEmpty() ? "提醒同步：尚未同步" : "提醒同步：" + rem);
        }
        if (notifyStatusText != null) {
            String n = AppConfig.getString(this, "last_notification", "");
            notifyStatusText.setText(n.isEmpty() ? "通知监听：等待授权或新通知" : "最近：" + n);
        }
    }

    private void runCollectNow() {
        if (!AppConfig.hasToken(this)) {
            Toast.makeText(this, "请先在“设置”中配对设备", Toast.LENGTH_SHORT).show();
            return;
        }
        collectResultText.setVisibility(View.VISIBLE);
        collectResultText.setText("正在采集…");
        Tasks.collectNow(this, result -> {
            refreshCollectPanel();
            if (result.optBoolean("ok", false)) {
                connectionState = 1;
                refreshStatusView();
                String summary = "本次事件 " + result.optInt("events", 0)
                        + " 条（应用 " + result.optInt("usage_events", 0)
                        + "，定位 " + (result.optBoolean("location", false) ? "1" : "无") + "）\n"
                        + "新接收 " + result.optInt("accepted", 0)
                        + " · 队列补传 " + result.optInt("flushed", 0)
                        + " · 待补传 " + result.optInt("queued", 0);
                collectResultText.setText(summary);
                collectResultText.setTextColor(C_TEXT);
                if (currentDate.equals(LocalDate.now()) && currentTab == 0) loadTimeline(true);
            } else {
                connectionState = -1;
                refreshStatusView();
                String err = result.optString("error", "上报失败");
                collectResultText.setText("上报失败：" + err + "\n已加密排队 " + result.optInt("queued", 0) + " 条");
                collectResultText.setTextColor(C_ORANGE);
            }
        });
    }

    private void runSyncReminders() {
        if (!AppConfig.hasToken(this)) {
            Toast.makeText(this, "请先在“设置”中配对设备", Toast.LENGTH_SHORT).show();
            return;
        }
        Toast.makeText(this, "正在同步提醒…", Toast.LENGTH_SHORT).show();
        Tasks.syncReminders(this, result -> {
            if (result.optBoolean("ok", false)) {
                connectionState = 1;
                refreshCollectPanel();
                refreshStatusView();
                Toast.makeText(this, "已同步提醒，安排 " + result.optInt("scheduled", 0) + " 项", Toast.LENGTH_SHORT).show();
            } else {
                String err = result.optString("error", "未知错误");
                connectionState = -1;
                refreshStatusView();
                if (lastReminderText != null) {
                    lastReminderText.setTextColor(C_ORANGE);
                    lastReminderText.setText("提醒同步失败：" + err);
                }
                Toast.makeText(this, "同步失败：" + err, Toast.LENGTH_SHORT).show();
            }
        });
    }

    // ---------------- permissions ----------------

    private static final class PermItem {
        final String title;
        final String desc;
        final boolean ok;
        final Runnable action;
        PermItem(String title, String desc, boolean ok, Runnable action) {
            this.title = title;
            this.desc = desc;
            this.ok = ok;
            this.action = action;
        }
    }

    private void refreshPermissions() {
        if (permList == null) return;
        boolean usage = Collector.hasUsageAccess(this);
        boolean location = Collector.hasLocationAccess(this);
        boolean notif = Build.VERSION.SDK_INT < 33
                || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
        boolean listener = Collector.isNotificationListenerEnabled(this);
        boolean exact;
        if (Build.VERSION.SDK_INT >= 31) {
            AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
            exact = am != null && am.canScheduleExactAlarms();
        } else {
            exact = true;
        }
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        boolean battery = pm == null || pm.isIgnoringBatteryOptimizations(getPackageName());

        List<PermItem> items = new ArrayList<>();
        items.add(new PermItem("使用情况访问", "采集手机各应用前台使用时长", usage, () -> {
            try {
                startActivity(new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS));
            } catch (Exception e) {
                openAppDetails();
            }
        }));
        items.add(new PermItem("定位权限", "记录位置与停留 / 出行分段；太旧或缺失时尝试获取当前定位", location, () -> {
            if (!Collector.hasLocationAccess(this)) {
                requestPermissions(new String[]{
                        Manifest.permission.ACCESS_FINE_LOCATION,
                        Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_LOCATION);
            } else {
                openAppDetails();
            }
        }));
        items.add(new PermItem("后台定位", "锁屏 / 切后台时继续记录足迹；Android 11+ 需在应用详情里选择「始终允许」", hasBackgroundLocation(), () -> {
            if (Build.VERSION.SDK_INT >= 30) {
                openAppDetails();
            } else if (Build.VERSION.SDK_INT == 29) {
                requestPermissions(new String[]{Manifest.permission.ACCESS_BACKGROUND_LOCATION}, REQ_BG_LOCATION);
            } else {
                openAppDetails();
            }
        }));
        items.add(new PermItem("麦克风权限", "人声唤醒时本机转写为文字（不保存、不上传音频）",
                checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED, () -> {
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_AUDIO);
            } else {
                openAppDetails();
            }
        }));
        items.add(new PermItem("通知权限", "提醒到时在通知栏显示", notif, () -> {
            if (Build.VERSION.SDK_INT >= 33
                    && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIFICATION);
            } else {
                openNotificationSettings();
            }
        }));
        items.add(new PermItem("通知监听", "仅采集微信 / 飞书 / 短信，敏感通知跳过", listener, () -> {
            try {
                startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS));
            } catch (Exception e) {
                openAppDetails();
            }
        }));
        items.add(new PermItem("精确闹钟", "提醒准点触发；未开启时使用近似时间", exact, () -> {
            if (Build.VERSION.SDK_INT >= 31) {
                try {
                    Intent intent = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                            Uri.parse("package:" + getPackageName()));
                    startActivity(intent);
                } catch (Exception e) {
                    openAppDetails();
                }
            }
        }));
        items.add(new PermItem("电池优化", "避免系统在后台停止定时采集与提醒", battery, () -> {
            try {
                Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                        Uri.parse("package:" + getPackageName()));
                startActivity(intent);
            } catch (Exception e) {
                try {
                    startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
                } catch (Exception ignored) {}
            }
        }));

        int okCount = 0;
        for (PermItem item : items) if (item.ok) okCount++;
        permSummary.setText(okCount + "/" + items.size());
        permSummary.setTextColor(okCount == items.size() ? C_GREEN : C_ORANGE);
        permSummary.setBackground(rounded(okCount == items.size() ? C_GREEN_SOFT : C_ORANGE_SOFT, 999f, 0, 0));

        permList.removeAllViews();
        for (int i = 0; i < items.size(); i++) {
            PermItem item = items.get(i);
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(0, dp(10), 0, dp(10));
            row.setClickable(true);
            row.setOnClickListener(v -> item.action.run());
            LinearLayout textCol = new LinearLayout(this);
            textCol.setOrientation(LinearLayout.VERTICAL);
            textCol.setLayoutParams(weightParams(1f));
            textCol.addView(text(item.title, 13.5f, C_TEXT, true));
            TextView desc = text(item.desc, 11f, C_MUTED, false);
            textCol.addView(desc);
            row.addView(textCol);
            TextView chip = pill(item.ok ? "已开启" : "待开启", item.ok);
            row.addView(chip);
            TextView arrow = text("  ›", 16f, Color.parseColor("#9CA3AF"), false);
            row.addView(arrow);
            permList.addView(row);
            if (i < items.size() - 1) permList.addView(divider());
        }
        refreshCollectPanel();
    }

    private void openAppDetails() {
        try {
            startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.parse("package:" + getPackageName())));
        } catch (Exception ignored) {}
    }

    private void openNotificationSettings() {
        try {
            Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
            intent.putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
            startActivity(intent);
        } catch (Exception e) {
            openAppDetails();
        }
    }

    // ---------------- pairing ----------------

    private void doPair() {
        final String hub = AppConfig.normalizeHubUrl(hubInput.getText().toString());
        final String code = codeInput.getText().toString().trim();
        final String name = nameInput.getText().toString().trim().isEmpty()
                ? "Android 手机" : nameInput.getText().toString().trim();
        if (!code.matches("\\d{6}")) {
            Toast.makeText(this, "请输入 6 位数字配对码", Toast.LENGTH_SHORT).show();
            return;
        }
        Toast.makeText(this, "正在配对…", Toast.LENGTH_SHORT).show();
        Tasks.executor().execute(() -> {
            try {
                JSONObject res = ApiClient.pair(this, hub, code, name);
                String token = res.optString("device_token", "");
                String deviceId = res.optString("device_id", "");
                if (token.isEmpty()) throw new Exception("Hub 未返回设备令牌");
                Tasks.postMain(() -> {
                    AppConfig.setHubUrl(this, hub);
                    AppConfig.savePair(this, token, deviceId, name);
                    codeInput.setText("");
                    pairExpanded = false;
                    AppConfig.setNextPeriodic(this, 0L);
                    Tasks.ensurePeriodic(this);
                    refreshStatusView();
                    refreshConnection();
                    refreshDeviceStatus();
                    switchTab(0);
                    Toast.makeText(this, "配对成功", Toast.LENGTH_SHORT).show();
                    Tasks.syncReminders(this, null);
                    loadTimeline(true);
                });
            } catch (Exception e) {
                Tasks.postMain(() -> Toast.makeText(this,
                        "配对失败：" + ApiClient.friendlyMessage(e),
                        Toast.LENGTH_SHORT).show());
            }
        });
    }

    private void clearPairing() {
        AppConfig.clearPair(this);
        ReminderScheduler.cancelAll(this);
        Tasks.ensurePeriodic(this);
        pairExpanded = false;
        if (codeInput != null) codeInput.setText("");
        refreshStatusView();
        setConnectionUi(false, "未配对", "在“设置”中输入配对码完成配对");
        timelineList.removeAllViews();
        tlMeta.setText("尚未配对");
        statsContainer.removeAllViews();
        genLabel.setText("—");
        refreshDeviceStatus();
        Toast.makeText(this, "已清除本机设备令牌", Toast.LENGTH_SHORT).show();
    }

    // ---------------- timeline ----------------

    private void shiftDate(int delta) {
        LocalDate next = currentDate.plusDays(delta);
        if (next.isAfter(LocalDate.now())) {
            Toast.makeText(this, "不能查看未来日期", Toast.LENGTH_SHORT).show();
            return;
        }
        currentDate = next;
        loadTimeline(false);
    }

    private void loadTimeline(boolean force) {
        if (timelineList == null) return;
        if (!AppConfig.hasToken(this)) {
            tlMeta.setText("尚未配对");
            timelineList.removeAllViews();
            timelineList.addView(centeredMuted("请在“设置”中配对设备"));
            statsContainer.removeAllViews();
            dateLabel.setText(dateTitle(currentDate));
            genLabel.setText("—");
            return;
        }
        if (timelineLoading) return;
        timelineLoading = true;
        handler.removeCallbacks(autoRefreshRunnable);
        final LocalDate requested = currentDate;
        dateLabel.setText(dateTitle(requested));
        tlMeta.setText("正在加载…");
        if (timelineList.getChildCount() == 0) {
            timelineList.addView(centeredMuted("加载中…"));
        }
        netExecutor.execute(() -> {
            try {
                String path = "/api/v1/timeline/" + requested + (force ? "?refresh=1" : "");
                JSONObject json = ApiClient.get(this, path);
                Tasks.postMain(() -> {
                    timelineLoading = false;
                    if (!requested.equals(currentDate)) {
                        loadTimeline(false);
                        return;
                    }
                    connectionState = 1;
                    refreshStatusView();
                    renderTimeline(requested, json);
                });
            } catch (Exception e) {
                final String message = ApiClient.friendlyMessage(e);
                Tasks.postMain(() -> {
                    timelineLoading = false;
                    if (requested.equals(currentDate)) {
                        connectionState = -1;
                        refreshStatusView();
                        tlMeta.setText("加载失败");
                        genLabel.setText("离线或连接失败");
                        timelineList.removeAllViews();
                        timelineList.addView(centeredMuted("加载失败：" + message));
                    }
                });
            }
        });
    }

    private String dateTitle(LocalDate date) {
        String suffix = date.equals(LocalDate.now()) ? " · 今天" : "";
        return date.format(FULL_DATE) + " " + date.getDayOfWeek().getDisplayName(TextStyle.SHORT, Locale.CHINA) + suffix;
    }

    private TextView centeredMuted(String value) {
        TextView tv = text(value, 12f, C_MUTED, false);
        tv.setGravity(Gravity.CENTER);
        tv.setPadding(dp(8), dp(22), dp(8), dp(18));
        return tv;
    }

    private void renderTimeline(LocalDate date, JSONObject tl) {
        timelineList.removeAllViews();
        statsContainer.removeAllViews();
        String generated = tl.optString("generated_at", "");
        String next = tl.optString("next_refresh_at", "");
        genLabel.setText("生成 " + safeTime(generated) + " · 下次 " + safeTime(next)
                + (tl.optBoolean("stale", false) ? " · stale" : ""));

        JSONObject summary = tl.optJSONObject("summary");
        if (summary == null) summary = new JSONObject();
        JSONArray items = tl.optJSONArray("items");
        int itemCount = items == null ? 0 : items.length();
        tlMeta.setText(itemCount == 0 ? "0 条行程记录"
                : "共 " + itemCount + " 条行程记录" + (summary.optInt("aggregation_version", 0) >= 2 ? "（同类连续采样已合并）" : ""));
        String headline = summary.optString("headline", "").trim();
        if (tlBrief != null) {
            if (headline.isEmpty()) {
                tlBrief.setVisibility(View.GONE);
            } else {
                tlBrief.setText(headline);
                tlBrief.setVisibility(View.VISIBLE);
            }
        }
        buildStats(summary);

        JSONArray gaps = tl.optJSONArray("gaps");
        Set<String> missing = new HashSet<>();
        if (gaps != null) {
            for (int i = 0; i < gaps.length(); i++) {
                JSONObject gap = gaps.optJSONObject(i);
                if (gap == null) continue;
                String source = gap.optString("source", "");
                if ("health".equals(source)) missing.add("睡眠/健康");
                else if ("location".equals(source)) missing.add("位置");
                else if ("usage".equals(source)) missing.add("使用");
            }
        }
        if (missing.isEmpty()) {
            tlGaps.setVisibility(View.GONE);
        } else {
            StringBuilder sb = new StringBuilder("缺失数据源：");
            int i = 0;
            for (String s : missing) {
                if (i++ > 0) sb.append("、");
                sb.append(s);
            }
            tlGaps.setText(sb.toString());
            tlGaps.setVisibility(View.VISIBLE);
        }

        if (items == null || items.length() == 0) {
            timelineList.addView(centeredMuted("当天暂无事件"));
        } else {
            for (int i = 0; i < items.length(); i++) {
                JSONObject item = items.optJSONObject(i);
                if (item != null) {
                    timelineList.addView(timelineRow(item));
                    if (i < items.length() - 1) timelineList.addView(divider());
                }
            }
        }

        if (date.equals(LocalDate.now())) {
            long delay = 15L * 60L * 1000L;
            try {
                if (!next.isEmpty()) {
                    long nextMs = OffsetDateTime.parse(next).toInstant().toEpochMilli();
                    delay = nextMs - System.currentTimeMillis() + 3000L;
                }
            } catch (Exception ignored) {}
            delay = Math.max(10_000L, Math.min(delay, 15L * 60L * 1000L));
            handler.removeCallbacks(autoRefreshRunnable);
            handler.postDelayed(autoRefreshRunnable, delay);
        }
    }

    private void buildStats(JSONObject summary) {
        int sleep = summary.has("sleep_minutes") && !summary.isNull("sleep_minutes")
                ? summary.optInt("sleep_minutes", -1) : -1;
        int phone = summary.optInt("phone_minutes", 0);
        int tasksTotal = summary.has("tasks_total") && !summary.isNull("tasks_total")
                ? summary.optInt("tasks_total", 0) : -1;
        int tasksDone = summary.optInt("tasks_done", 0);
        int voice = summary.optInt("voice_count", 0);

        LinearLayout row1 = new LinearLayout(this);
        row1.setOrientation(LinearLayout.HORIZONTAL);
        row1.addView(statBox("睡眠", sleep < 0 ? "无数据" : duration(sleep), C_BLUE, halfStat(true)));
        row1.addView(statBox("手机使用", phone <= 0 ? "无数据" : duration(phone), C_PURPLE, halfStat(false)));
        statsContainer.addView(row1);

        LinearLayout row2 = new LinearLayout(this);
        row2.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams lp2 = matchWrap();
        lp2.setMargins(0, dp(8), 0, 0);
        row2.setLayoutParams(lp2);
        row2.addView(statBox("待办完成", tasksTotal < 0 ? "无数据" : tasksDone + "/" + tasksTotal, C_ORANGE, halfStat(true)));
        row2.addView(statBox("录音", voice + " 条", C_GREEN, halfStat(false)));
        statsContainer.addView(row2);
    }

    private LinearLayout.LayoutParams halfStat(boolean left) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        lp.setMargins(dp(left ? 0 : 4), 0, dp(left ? 4 : 0), 0);
        return lp;
    }

    private LinearLayout statBox(String label, String value, int valueColor, LinearLayout.LayoutParams lp) {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(12), dp(11), dp(12), dp(11));
        box.setBackground(rounded(C_SUBTLE, 12f, 0, 0));
        box.setLayoutParams(lp);
        box.addView(text(label, 11f, C_MUTED, false));
        TextView v = text(value, 16f, valueColor, true);
        LinearLayout.LayoutParams vLp = matchWrap();
        vLp.setMargins(0, dp(3), 0, 0);
        v.setLayoutParams(vLp);
        box.addView(v);
        return box;
    }

    private View timelineRow(JSONObject item) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setPadding(0, dp(8), 0, dp(8));

        String start = item.optString("start", "");
        String end = item.optString("end", "");
        TextView time = text(safeTime(start), 10.5f, C_MUTED, false);
        time.setGravity(Gravity.RIGHT);
        LinearLayout.LayoutParams timeLp = new LinearLayout.LayoutParams(dp(40), ViewGroup.LayoutParams.WRAP_CONTENT);
        timeLp.setMargins(0, dp(2), dp(6), 0);
        time.setLayoutParams(timeLp);
        if (!end.isEmpty() && !safeTime(end).equals(safeTime(start))) {
            time.setText(safeTime(start) + "\n" + safeTime(end));
        }
        row.addView(time);

        View dot = new View(this);
        LinearLayout.LayoutParams dotLp = new LinearLayout.LayoutParams(dp(8), dp(8));
        dotLp.setMargins(0, dp(6), dp(8), 0);
        dot.setLayoutParams(dotLp);
        dot.setBackground(circle(kindColor(item.optString("kind", ""))));
        row.addView(dot);

        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setLayoutParams(weightParams(1f));
        String titleText = item.optString("title", "事件");
        int durationMin = item.optInt("duration_minutes", 0);
        if (durationMin > 0) titleText += " · " + duration(durationMin);
        TextView title = text(titleText, 13f, C_TEXT, true);
        body.addView(title);
        String summary = item.optString("summary", "");
        int occurrences = item.optInt("occurrences", 0);
        if (occurrences > 1) {
            summary = (summary.isEmpty() ? "" : summary + " · ") + "合并 " + occurrences + " 段";
        }
        if ("low".equals(item.optString("confidence", ""))) {
            summary = (summary.isEmpty() ? "" : summary + " · ") + "待确认";
        }
        if (!summary.isEmpty()) {
            TextView s = text(summary, 11.5f, C_MUTED, false);
            LinearLayout.LayoutParams sLp = matchWrap();
            sLp.setMargins(0, dp(2), 0, 0);
            s.setLayoutParams(sLp);
            body.addView(s);
        }
        row.addView(body);
        return row;
    }

    private int kindColor(String kind) {
        switch (kind) {
            case "voice": return C_PURPLE;
            case "trip": return C_BLUE;
            case "stay": return C_GREEN;
            case "task": return C_ORANGE;
            case "window_focus": return C_TEAL;
            case "sleep": return C_BLUE;
            case "notification": return Color.parseColor("#64748B");
            default: return Color.parseColor("#94A3B8");
        }
    }

    private String safeTime(String iso) {
        if (iso == null || iso.isEmpty()) return "—";
        try {
            return OffsetDateTime.parse(iso).atZoneSameInstant(ZoneId.systemDefault()).format(HHMM);
        } catch (Exception e) {
            return iso.length() >= 16 ? iso.substring(11, 16) : "—";
        }
    }

    private String duration(int minutes) {
        if (minutes < 60) return minutes + " 分钟";
        int h = minutes / 60;
        int m = minutes % 60;
        return m == 0 ? h + " 小时" : h + " 小时 " + m + " 分";
    }
}