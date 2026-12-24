package com.taskreminder.app;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * The two files and their safety copies, kept the way the Windows program keeps them (src-tauri/src/store.rs),
 * in the app's private folder.
 */
final class Store {
    static final String DATA = "Task-Reminder-data.json";
    static final String SETTINGS = "Task-Reminder-settings.json";

    private final File dir;
    private final File backups;
    /** set when a damaged file was replaced by a safety copy */
    boolean restored = false;

    Store(File dir) {
        this.dir = dir;
        this.backups = new File(dir, "Task-Reminder-backups");
    }

    private static boolean valid(String text, boolean settings) {
        try {
            JSONObject o = new JSONObject(text);
            return settings ? o.optJSONObject("settings") != null : o.optJSONArray("tasks") != null;
        } catch (Exception e) {
            return false;
        }
    }

    private static String readText(File file) {
        if (!file.isFile()) return null;
        try (InputStream in = new FileInputStream(file)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[65536];
            for (int n; (n = in.read(buffer)) > 0; ) out.write(buffer, 0, n);
            String text = new String(out.toByteArray(), StandardCharsets.UTF_8);
            return text.startsWith("\uFEFF") ? text.substring(1) : text;
        } catch (IOException e) {
            return null;
        }
    }

    private static String readValid(File file, boolean settings) {
        String text = readText(file);
        return text != null && valid(text, settings) ? text : null;
    }

    /** Write completely first, then swap in, so a crash never leaves half a file. */
    private static boolean write(File file, String text) {
        File tmp = new File(file.getPath() + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(text.getBytes(StandardCharsets.UTF_8));
            out.getFD().sync();
        } catch (IOException e) {
            return false;
        }
        return tmp.renameTo(file);
    }

    private List<File> dailyCopies() {
        File[] files = backups.listFiles();
        List<File> found = new ArrayList<>();
        if (files != null) {
            for (File f : files) if (f.getName().startsWith("tasks-") && f.getName().endsWith(".json")) found.add(f);
        }
        Collections.sort(found);
        Collections.reverse(found); // newest first
        return found;
    }

    /** A damaged file is never overwritten: it is set aside and the newest good copy takes its place. */
    private String read(File file, boolean settings, List<File> copies) {
        String text = readValid(file, settings);
        if (text != null || !file.exists()) return text;
        String stem = file.getName().replace(".json", "");
        String stamp = new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(new Date());
        //noinspection ResultOfMethodCallIgnored
        file.renameTo(new File(dir, stem + ".damaged-" + stamp + ".json"));
        restored = true;
        for (File copy : copies) {
            String good = readValid(copy, settings);
            if (good != null) {
                write(file, good);
                return good;
            }
        }
        return null;
    }

    synchronized String readData() {
        List<File> copies = new ArrayList<>(Arrays.asList(new File(backups, "previous.json")));
        copies.addAll(dailyCopies());
        return read(new File(dir, DATA), false, copies);
    }

    /** The settings object itself, or null. */
    synchronized JSONObject readSettings() {
        String text = read(new File(dir, SETTINGS), true, Arrays.asList(new File(backups, "settings-previous.json")));
        try {
            return text == null ? null : new JSONObject(text).getJSONObject("settings");
        } catch (Exception e) {
            return null;
        }
    }

    synchronized boolean writeData(String text) {
        if (!valid(text, false)) return false;
        File file = new File(dir, DATA);
        String old = readValid(file, false);
        if (old != null && !old.equals(text) && (backups.isDirectory() || backups.mkdirs())) {
            write(new File(backups, "previous.json"), old);
        }
        if (!write(file, text)) return false;
        if (backups.isDirectory() || backups.mkdirs()) {
            String day = new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
            write(new File(backups, "tasks-" + day + ".json"), text);
            List<File> copies = dailyCopies();
            for (int i = 21; i < copies.size(); i++) {
                //noinspection ResultOfMethodCallIgnored
                copies.get(i).delete();
            }
        }
        return true;
    }

    synchronized boolean writeSettings(String settingsJson) {
        String text;
        try {
            JSONObject whole = new JSONObject();
            whole.put("app", "task-reminder");
            whole.put("kind", "settings");
            whole.put("format", 2);
            whole.put("settings", new JSONObject(settingsJson));
            text = whole.toString(2);
        } catch (Exception e) {
            return false;
        }
        File file = new File(dir, SETTINGS);
        String old = readValid(file, true);
        if (text.equals(old)) return true;
        if (old != null && (backups.isDirectory() || backups.mkdirs())) {
            write(new File(backups, "settings-previous.json"), old);
        }
        return write(file, text);
    }
}
