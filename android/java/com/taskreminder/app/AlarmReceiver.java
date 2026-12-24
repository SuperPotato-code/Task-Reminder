package com.taskreminder.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** A reminder is due. */
public class AlarmReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        Reminders.deliver(context, System.currentTimeMillis() + 1000);
        Reminders.schedule(context);
    }
}
