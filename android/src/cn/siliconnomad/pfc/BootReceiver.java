package cn.siliconnomad.pfc;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public final class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        // 持续记录服务不依赖配对令牌：开机后若已开启且已授权则尝试恢复（系统限制时会在下次打开 App 时自动恢复）
        if (AppConfig.locationTrackEnabled(context)) LocationTrackService.start(context);
        if (AppConfig.voiceWakeEnabled(context)) VoiceWakeService.start(context);
        if (!AppConfig.autoCollect(context) || !AppConfig.hasToken(context)) return;
        AppConfig.setNextPeriodic(context, 0L);
        Tasks.ensurePeriodic(context);
        Tasks.executor().execute(() -> Tasks.syncRemindersSync(context.getApplicationContext()));
    }
}