package com.taskreminder.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** The phone restarted, the app was updated or the clock changed: alarms have to be set again. */
public class SystemReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        // whatever came due while the phone was off goes out now, as one notification
        Reminders.deliver(context, System.currentTimeMillis());
        Reminders.schedule(context);
        if (Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) Updater.announceInstalled(context);
    }
}
