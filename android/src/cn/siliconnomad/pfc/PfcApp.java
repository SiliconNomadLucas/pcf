package cn.siliconnomad.pfc;

import android.app.Application;

public final class PfcApp extends Application {
    @Override
    public void onCreate() {
        super.onCreate();
        ReminderScheduler.ensureChannels(this);
        // Forces first-run migration of the build-time provisioning token into Keystore encryption.
        AppConfig.token(this);
        Tasks.ensurePeriodic(this);
    }
}