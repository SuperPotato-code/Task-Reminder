package com.taskreminder.app;


import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

/**
 * Looks for a newer version in this project's GitHub releases. This is the only code in the app that goes online,
 * and it runs only when the person presses a button in Settings. It installs nothing: every release is signed with
 * a new key of its own, so Android takes a newer version only after the old app has been uninstalled.
 */
final class Updater {
    static final String LATEST = "https://api.github.com/repos/SuperPotato-code/Task-Reminder/releases/latest";
    static final String PAGE = "https://github.com/SuperPotato-code/Task-Reminder/releases/latest";
    private static final String ASSET = "Task-Reminder.apk";

    static final class Release {
        String version;
        String notes;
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
                String notes = json.optString("body", "");
                r.notes = notes.substring(0, Math.min(notes.length(), 6000));
                return r;
            }
            return null; // a release without an Android app is nothing to offer here
        } finally {
            c.disconnect();
        }
    }
}
