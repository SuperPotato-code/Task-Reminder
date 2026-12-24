package com.taskreminder.app;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.OutputStream;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The reminder notifications. The screens work out when each reminder is due, by the same rules as on Windows,
 * and hand over that list (the plan). This class rings them, also when the app is closed. It is the only thing on
 * Android that posts a reminder, so nothing can ring twice.
 *
 * A plan is {events: [{at, title, body, tasks: [{k, t}]}], many, open, channel, sound, truncated, later}.
 */
final class Reminders {
    private static final String PREFS = "reminders";
    private static final int ACCENT = 0xFF2F5BEA;

    private Reminders() {
    }

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static JSONObject plan(Context c) {
        try {
            return new JSONObject(prefs(c).getString("plan", "{}"));
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    /** Takes over a new plan. */
    static synchronized void setPlan(Context c, String json) {
        long now = System.currentTimeMillis();
        // What the old plan had due goes out first: the screens can be a moment ahead of the alarm.
        deliver(c, now + 1500);
        SharedPreferences p = prefs(c);
        // (a clock that was set back must not silence anything)
        p.edit().putString("plan", json).putLong("delivered", Math.min(p.getLong("delivered", 0), now + 1500)).apply();
        channel(c, plan(c));
        schedule(c);
    }

    /** Posts whatever is due by `upTo` and has not been posted yet; several at once become one notification. */
    static synchronized void deliver(Context c, long upTo) {
        JSONObject plan = plan(c);
        JSONArray events = plan.optJSONArray("events");
        if (events == null) return;
        SharedPreferences p = prefs(c);
        long done = p.getLong("delivered", 0);
        List<JSONObject> due = new ArrayList<>();
        long last = done;
        for (int i = 0; i < events.length(); i++) {
            JSONObject e = events.optJSONObject(i);
            long at = e.optLong("at");
            if (at > done && at <= upTo) {
                due.add(e);
                last = Math.max(last, at);
            }
        }
        if (due.isEmpty()) return;
        p.edit().putLong("delivered", last).apply();

        Map<String, String> tasks = new LinkedHashMap<>();
        for (JSONObject e : due) {
            JSONArray list = e.optJSONArray("tasks");
            for (int i = 0; list != null && i < list.length(); i++) {
                JSONObject t = list.optJSONObject(i);
                tasks.put(t.optString("k"), t.optString("t"));
            }
        }
        JSONObject latest = due.get(due.size() - 1);
        String title = latest.optString("title");
        String body = latest.optString("body");
        if (due.size() > 1 && tasks.size() > 1) {
            title = plan.optString("many", "%d").replace("%d", String.valueOf(tasks.size()));
            StringBuilder lines = new StringBuilder();
            for (String line : tasks.values()) lines.append(lines.length() > 0 ? "\n" : "").append(line);
            body = lines.toString();
        }
        show(c, tasks.keySet().toString().hashCode(), title, body, latest.optLong("at"));

        // the list was cut short: say so once it has run out, instead of going quiet without a word
        if (plan.optBoolean("truncated") && last >= events.optJSONObject(events.length() - 1).optLong("at")) {
            show(c, 2, "Task Reminder", plan.optString("later"), last);
        }
    }

    /** Sets the alarm for the next reminder that has not been posted. */
    static synchronized void schedule(Context c) {
        AlarmManager alarms = c.getSystemService(AlarmManager.class);
        PendingIntent ring = PendingIntent.getBroadcast(c, 0, new Intent(c, AlarmReceiver.class),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        alarms.cancel(ring);
        JSONArray events = plan(c).optJSONArray("events");
        long done = prefs(c).getLong("delivered", 0);
        for (int i = 0; events != null && i < events.length(); i++) {
            long at = events.optJSONObject(i).optLong("at");
            if (at <= done) continue;
            if (Build.VERSION.SDK_INT >= 31 && !alarms.canScheduleExactAlarms()) {
                alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, ring);
            } else {
                alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, ring);
            }
            return;
        }
    }

    /** A notification right away (the test button, and "updated"). */
    static void show(Context c, int id, String title, String body, long when) {
        NotificationManager manager = c.getSystemService(NotificationManager.class);
        Intent open = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        Notification.Builder b = new Notification.Builder(c, channel(c, plan(c)))
                .setSmallIcon(R.drawable.ic_stat)
                .setColor(ACCENT)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setCategory(Notification.CATEGORY_REMINDER)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setWhen(when)
                .setShowWhen(true)
                .setAutoCancel(true)
                .setContentIntent(PendingIntent.getActivity(c, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        manager.notify(id, b.build());
    }

    /**
     * Android ties a sound to a "channel" that cannot be changed afterwards, so there is one channel per sound,
     * and only the chosen one is kept.
     */
    static String channel(Context c, JSONObject plan) {
        String sound = plan.optString("sound", "chime");
        String custom = prefs(c).getString("customUri", "");
        String id = "reminders-" + sound + (sound.equals("custom") ? "-" + Integer.toHexString(custom.hashCode()) : "");
        NotificationManager manager = c.getSystemService(NotificationManager.class);
        for (NotificationChannel old : manager.getNotificationChannels()) {
            if (old.getId().startsWith("reminders-") && !old.getId().equals(id)) manager.deleteNotificationChannel(old.getId());
        }
        NotificationChannel channel = new NotificationChannel(id, plan.optString("channel", "Reminders"), NotificationManager.IMPORTANCE_HIGH);
        channel.enableVibration(true);
        channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        if (sound.equals("off")) {
            channel.setSound(null, null);
        } else {
            Uri uri;
            if (sound.equals("custom") && !custom.isEmpty()) {
                uri = Uri.parse(custom);
            } else {
                String file = sound.matches("chime|beep|bell|glass|doorbell|chord|cloud|koto|sonar|polite") ? sound : "chime";
                uri = Uri.parse(ContentResolver.SCHEME_ANDROID_RESOURCE + "://" + c.getPackageName() + "/raw/" + file);
            }
            channel.setSound(uri, new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build());
        }
        manager.createNotificationChannel(channel);
        return id;
    }

    /** Your own sound has to be where the phone's notification system can read it (Android 10 and newer). */
    static synchronized void setCustomSound(Context c, String key, String base64) {
        SharedPreferences p = prefs(c);
        if (key.equals(p.getString("customKey", ""))) return;
        if (Build.VERSION.SDK_INT < 29) return; // older phones use the chime instead
        ContentResolver resolver = c.getContentResolver();
        String old = p.getString("customUri", "");
        try {
            if (!old.isEmpty()) resolver.delete(Uri.parse(old), null, null);
        } catch (Exception ignored) {
            // the file was already removed from the phone
        }
        String kept = "";
        if (!base64.isEmpty()) {
            try {
                ContentValues v = new ContentValues();
                v.put(MediaStore.Audio.Media.DISPLAY_NAME, "Task Reminder " + System.currentTimeMillis() + ".mp3");
                v.put(MediaStore.Audio.Media.MIME_TYPE, "audio/mpeg");
                v.put(MediaStore.Audio.Media.RELATIVE_PATH, "Notifications/Task Reminder");
                v.put(MediaStore.Audio.Media.IS_NOTIFICATION, 1);
                Uri uri = resolver.insert(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, v);
                try (OutputStream out = resolver.openOutputStream(uri)) {
                    out.write(Base64.decode(base64, Base64.DEFAULT));
                }
                kept = uri.toString();
            } catch (Exception e) {
                key = ""; // try again next time
            }
        }
        p.edit().putString("customKey", key).putString("customUri", kept).apply();
    }
}
