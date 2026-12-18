package cn.siliconnomad.pfc;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public final class ReminderReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        String title = intent.getStringExtra("title");
        String kind = intent.getStringExtra("kind");
        String id = intent.getStringExtra("id");
        if (title == null || title.isEmpty()) title = "待办提醒";
        String prefix = "due".equals(kind) ? "截止" : "alarm".equals(kind) ? "闹钟" : "开始";
        ReminderScheduler.show(context, title, prefix + " · " + title,
                (id == null ? title : id).hashCode());
    }
}