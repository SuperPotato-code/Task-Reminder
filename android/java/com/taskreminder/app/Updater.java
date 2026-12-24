package com.taskreminder.app;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;

/**
 * Manual updates from this project's GitHub releases. This is the only code in the app that goes online,
 * and it runs only when the person presses a button in Settings.
 */
final class Updater {
    static final String LATEST = "https://api.github.com/repos/SuperPotato-code/Task-Reminder/releases/latest";
    static final String DOWNLOADS = "https://github.com/SuperPotato-code/Task-Reminder/releases/download/";
    private static final String ASSET = "Task-Reminder.apk";

    static final class Release {
        String version;
        String url;
        String sha256;
        String notes;
        long size;
    }

    private Updater() {
    }

    private static HttpURLConnection open(String url) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(20000);
        c.setReadTimeout(60000);
        c.setRequestProperty("User-Agent", "Task-Reminder");
        return c;
    }

    private static int[] numbers(String version) {
        String[] parts = version.split("\\.");
        return new int[]{Integer.parseInt(parts[0]), Integer.parseInt(parts[1]), Integer.parseInt(parts[2])};
    }

    private static boolean higher(String a, String b) {
        int[] x = numbers(a);
        int[] y = numbers(b);
        for (int i = 0; i < 3; i++) if (x[i] != y[i]) return x[i] > y[i];
        return false;
    }

    /** The newer release that has an Android app, or null. */
    static Release check(String api, String current) throws Exception {
        HttpURLConnection c = open(api);
        c.setRequestProperty("Accept", "application/vnd.github+json");
        try {
            if (c.getResponseCode() == 404) return null; // nothing released yet
            if (c.getResponseCode() != 200) throw new IOException("answer " + c.getResponseCode());
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            try (InputStream in = c.getInputStream()) {
                byte[] buffer = new byte[16384];
                for (int n; (n = in.read(buffer)) > 0 && bytes.size() < 2000000; ) bytes.write(buffer, 0, n);
            }
            JSONObject json = new JSONObject(new String(bytes.toByteArray(), StandardCharsets.UTF_8));
            String version = json.getString("tag_name").replaceFirst("^v", "");
            if (!higher(version, current)) return null;
            JSONArray assets = json.getJSONArray("assets");
            for (int i = 0; i < assets.length(); i++) {
                JSONObject a = assets.getJSONObject(i);
                if (!ASSET.equals(a.optString("name"))) continue;
                Release r = new Release();
                r.version = version;
                r.url = a.getString("browser_download_url");
                String digest = a.getString("digest");
                if (!digest.startsWith("sha256:")) throw new IOException("no checksum");
                r.sha256 = digest.substring(7).toLowerCase(Locale.US);
                r.size = a.getLong("size");
                String notes = json.optString("body", "");
                r.notes = notes.substring(0, Math.min(notes.length(), 6000));
                return r;
            }
            return null; // a release without an Android app is nothing to offer here
        } finally {
            c.disconnect();
        }
    }

    /** Downloads the release. Anything that doesn't match the size and checksum is thrown away. */
    static void download(Release r, File to) throws Exception {
        HttpURLConnection c = open(r.url);
        boolean good = false;
        try {
            if (c.getResponseCode() != 200) throw new IOException("answer " + c.getResponseCode());
            MessageDigest hash = MessageDigest.getInstance("SHA-256");
            long total = 0;
            try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(to)) {
                byte[] buffer = new byte[65536];
                for (int n; (n = in.read(buffer)) > 0; ) {
                    total += n;
                    if (total > r.size) break;
                    hash.update(buffer, 0, n);
                    out.write(buffer, 0, n);
                }
            }
            StringBuilder sum = new StringBuilder();
            for (byte b : hash.digest()) sum.append(String.format(Locale.US, "%02x", b & 0xff));
            if (total != r.size || !sum.toString().equals(r.sha256)) throw new IOException("the download is incomplete or damaged");
            good = true;
        } finally {
            c.disconnect();
            if (!good) {
                //noinspection ResultOfMethodCallIgnored
                to.delete();
            }
        }
    }

    /** Hands the file to Android, which installs it over the app and keeps the app's files. */
    static void install(Context context, File apk) throws Exception {
        PackageInstaller installer = context.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(context.getPackageName()); // nothing but an update of this very app
        int id = installer.createSession(params);
        try (PackageInstaller.Session session = installer.openSession(id)) {
            try (OutputStream out = session.openWrite("app.apk", 0, apk.length()); InputStream in = new FileInputStream(apk)) {
                byte[] buffer = new byte[65536];
                for (int n; (n = in.read(buffer)) > 0; ) out.write(buffer, 0, n);
                session.fsync(out);
            }
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
            PendingIntent answer = PendingIntent.getBroadcast(context, id, new Intent(context, InstallReceiver.class), flags);
            session.commit(answer.getIntentSender());
        }
    }

    /** Android closes the app to update it; this is the way back in. */
    static void announceInstalled(Context context) {
        String version;
        try {
            version = context.getPackageManager().getPackageInfo(context.getPackageName(), 0).versionName;
        } catch (Exception e) {
            return;
        }
        boolean arabic = context.getSharedPreferences("app", Context.MODE_PRIVATE).getBoolean("arabic", false);
        Reminders.show(context, 3, arabic ? "تم تحديث مذكّر المهام" : "Task Reminder was updated",
                arabic ? "الإصدار " + version + ". اضغط للفتح." : "Version " + version + ". Tap to open it.", System.currentTimeMillis());
    }
}
