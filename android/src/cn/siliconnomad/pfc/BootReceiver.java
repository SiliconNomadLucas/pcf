package cn.siliconnomad.pfc;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public final class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (!AppConfig.autoCollect(context) || !AppConfig.hasToken(context)) return;
        AppConfig.setNextPeriodic(context, 0L);
        Tasks.ensurePeriodic(context);
        Tasks.executor().execute(() -> Tasks.syncRemindersSync(context.getApplicationContext()));
    }
}