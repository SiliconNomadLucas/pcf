package cn.siliconnomad.pfc;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public final class PeriodicReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        AppConfig.setNextPeriodic(context, System.currentTimeMillis() + 15L * 60L * 1000L);
        Tasks.ensurePeriodic(context);
        Tasks.periodicSync(context);
    }
}