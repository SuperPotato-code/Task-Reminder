package com.taskreminder.app;

import android.Manifest;
import android.app.Activity;
import android.app.AlarmManager;
import android.app.NotificationManager;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.View;
import android.view.Window;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

/**
 * The Android app: one web view showing the same screens as the Windows program (src/index.html), and the few
 * things those screens may ask the phone for (see src/bridge.js).
 */
public class MainActivity extends Activity {
    /** A made-up address for the screens. Nothing is fetched from anywhere: every file comes out of the app. */
    private static final String HOST = "app.taskreminder.local";
    private static final String CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "
            + "img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'none'";
    private static final int PICK_FILE = 1;
    private static final int SAVE_FILE = 2;
    private static final int ASK_NOTIFICATIONS = 3;

    private static MainActivity current;
    /** Android's "update this app?" question, waiting until the app is in front: it can't be opened from behind */
    private static Intent question;

    private WebView web;
    private Store store;
    private ValueCallback<Uri[]> picking;
    private int saveRequest;
    private String saveContents;
    private int installRequest;
    private volatile Updater.Release found;
    private boolean inFront;
    /** true while another screen that the app itself opened is in front (file picker, permission, installer) */
    private boolean expectingReturn;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        current = this;
        store = new Store(getFilesDir());
        web = new WebView(this);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportZoom(false);
        if (debuggable()) WebView.setWebContentsDebuggingEnabled(true);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return serve(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !HOST.equals(request.getUrl().getHost()); // the screens never leave
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (picking != null) picking.onReceiveValue(null);
                picking = callback;
                String wanted = String.join(",", params.getAcceptTypes());
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                        // backups stay selectable whatever type the phone thinks a .json file is
                        .setType(wanted.contains("image") ? "image/*" : wanted.contains("audio") ? "audio/*" : "*/*");
                if (!open(intent, PICK_FILE)) {
                    picking = null;
                    return false;
                }
                return true;
            }
        });
        web.addJavascriptInterface(new Bridge(), "AndroidBridge");
        web.loadUrl("https://" + HOST + "/index.html");
    }

    private boolean debuggable() {
        return (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
    }

    private WebResourceResponse serve(Uri url) {
        String path = url.getPath() == null ? "" : url.getPath().replaceFirst("^/", "");
        if (HOST.equals(url.getHost()) && !path.isEmpty()) {
            String type = path.endsWith(".html") ? "text/html" : path.endsWith(".js") ? "text/javascript"
                    : path.endsWith(".mp3") ? "audio/mpeg" : "application/octet-stream";
            try {
                Map<String, String> headers = new HashMap<>();
                headers.put("Content-Security-Policy", CSP);
                return new WebResourceResponse(type, "utf-8", 200, "OK", headers, getAssets().open(path));
            } catch (IOException ignored) {
                // no such file in the app
            }
        }
        if ("data".equals(url.getScheme()) || "blob".equals(url.getScheme())) return null;
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not here", new HashMap<String, String>(),
                new ByteArrayInputStream(new byte[0]));
    }

    private boolean open(Intent intent, int request) {
        try {
            expectingReturn = true;
            startActivityForResult(intent, request);
            return true;
        } catch (ActivityNotFoundException e) {
            expectingReturn = false;
            return false;
        }
    }

    private void js(final String code) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                web.evaluateJavascript(code, null);
            }
        });
    }

    private void done(int id, boolean ok, String json) {
        js("window.__android.done(" + id + "," + ok + "," + json + ")");
    }

    private void emit(String name) {
        js("window.__android && window.__android.emit('" + name + "')");
    }

    static void confirmInstall(Intent confirm) {
        question = confirm;
        MainActivity a = current;
        if (a != null && a.inFront) a.askQuestion();
    }

    private void askQuestion() {
        Intent ask = question;
        question = null;
        if (ask == null) return;
        try {
            expectingReturn = true;
            startActivity(ask);
        } catch (ActivityNotFoundException e) {
            expectingReturn = false;
            installFailed();
        }
    }

    static void installFailed() {
        MainActivity a = current;
        if (a != null && a.installRequest != 0) {
            a.done(a.installRequest, false, "\"not installed\"");
            a.installRequest = 0;
        }
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        expectingReturn = false;
        if (request == PICK_FILE && picking != null) {
            picking.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
            picking = null;
        } else if (request == SAVE_FILE) {
            boolean written = false;
            boolean failed = false;
            if (result == RESULT_OK && data != null && data.getData() != null && saveContents != null) {
                try (OutputStream out = getContentResolver().openOutputStream(data.getData(), "wt")) {
                    out.write(saveContents.getBytes(StandardCharsets.UTF_8));
                    written = true;
                } catch (Exception e) {
                    failed = true;
                }
            }
            saveContents = null;
            done(saveRequest, !failed, String.valueOf(written));
        }
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        expectingReturn = false;
        emit("status");
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
    }

    @Override
    protected void onResume() {
        super.onResume();
        expectingReturn = false;
        web.onResume();
        web.resumeTimers();
        emit("resumed");
        inFront = true;
        askQuestion();
    }

    @Override
    protected void onPause() {
        inFront = false;
        super.onPause();
    }

    @Override
    protected void onStop() {
        // leaving the app: a profile with a PIN asks for it again
        if (!expectingReturn) emit("hidden");
        web.onPause();
        web.pauseTimers();
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        if (current == this) current = null;
        super.onDestroy();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        // first whatever is open inside the app; only then leave it (still running, like the tray on Windows)
        web.evaluateJavascript("!!(window.__android && window.__android.back && window.__android.back())",
                new ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String handled) {
                        if (!"true".equals(handled)) moveTaskToBack(true);
                    }
                });
    }

    private boolean notificationsOn() {
        return getSystemService(NotificationManager.class).areNotificationsEnabled();
    }

    private void askForNotifications() {
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            expectingReturn = true;
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, ASK_NOTIFICATIONS);
        }
    }

    private void openSystemScreen(String action, boolean forThisApp) {
        Intent intent = new Intent(action);
        if (forThisApp) intent.setData(Uri.parse("package:" + getPackageName()));
        else intent.putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
        try {
            expectingReturn = true;
            startActivity(intent);
        } catch (ActivityNotFoundException e) {
            expectingReturn = false;
        }
    }

    @SuppressWarnings("deprecation")
    private void paint(String caption, boolean dark) {
        Window window = getWindow();
        int colour = Color.parseColor(caption);
        window.setStatusBarColor(colour);
        window.setNavigationBarColor(colour);
        web.setBackgroundColor(colour);
        if (Build.VERSION.SDK_INT >= 30) {
            int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            WindowInsetsController bars = window.getDecorView().getWindowInsetsController();
            if (bars != null) bars.setSystemBarsAppearance(dark ? 0 : light, light);
        } else {
            window.getDecorView().setSystemUiVisibility(dark ? 0
                    : View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        }
    }

    /** Everything the screens may ask for. These run off the main thread. */
    private final class Bridge {
        @JavascriptInterface
        public String boot() {
            try {
                String data = store.readData();
                JSONObject settings = store.readSettings();
                JSONObject o = new JSONObject();
                o.put("data", data == null ? JSONObject.NULL : data);
                o.put("settings", settings == null ? JSONObject.NULL : settings);
                o.put("restored", store.restored);
                o.put("fallback", false);
                o.put("dataPath", Store.DATA);
                o.put("settingsPath", Store.SETTINGS);
                o.put("version", getPackageManager().getPackageInfo(getPackageName(), 0).versionName);
                return o.toString();
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        }

        @JavascriptInterface
        public boolean saveData(String json) {
            return store.writeData(json);
        }

        @JavascriptInterface
        public boolean saveSettings(String json) {
            try {
                getSharedPreferences("app", MODE_PRIVATE).edit()
                        .putBoolean("arabic", "ar".equals(new JSONObject(json).optString("lang"))).apply();
            } catch (Exception ignored) {
                // writeSettings below says whether the settings were understood
            }
            return store.writeSettings(json);
        }

        @JavascriptInterface
        public void plan(String json) {
            Reminders.setPlan(MainActivity.this, json);
        }

        @JavascriptInterface
        public void customSound(String key, String base64) {
            Reminders.setCustomSound(MainActivity.this, key, base64);
        }

        @JavascriptInterface
        public void notify(String title, String body) {
            Reminders.show(MainActivity.this, 1, title, body, System.currentTimeMillis());
        }

        @JavascriptInterface
        public void ready() {
            final SharedPreferences prefs = getSharedPreferences("app", MODE_PRIVATE);
            if (prefs.getBoolean("askedNotifications", false)) return;
            prefs.edit().putBoolean("askedNotifications", true).apply();
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    askForNotifications(); // once, at the first start; later from Settings
                }
            });
        }

        @JavascriptInterface
        public String status() {
            boolean exact = Build.VERSION.SDK_INT < 31 || getSystemService(AlarmManager.class).canScheduleExactAlarms();
            return "{\"notifications\":" + notificationsOn() + ",\"exact\":" + exact + "}";
        }

        @JavascriptInterface
        public void openSettings(final String what) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if ("notifications".equals(what)) openSystemScreen(Settings.ACTION_APP_NOTIFICATION_SETTINGS, false);
                    else if ("alarms".equals(what) && Build.VERSION.SDK_INT >= 31) openSystemScreen(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, true);
                    else openSystemScreen(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, true);
                }
            });
        }

        @JavascriptInterface
        public void setTheme(final String caption, final boolean dark) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    paint(caption, dark);
                }
            });
        }

        @JavascriptInterface
        public void exportFile(final int id, final String name, final String contents) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    saveRequest = id;
                    saveContents = contents;
                    Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                            .setType("application/json").putExtra(Intent.EXTRA_TITLE, name);
                    if (!open(intent, SAVE_FILE)) done(id, false, "\"no file app\"");
                }
            });
        }

        @JavascriptInterface
        public void checkUpdate(final int id) {
            new Thread(new Runnable() {
                @Override
                public void run() {
                    try {
                        String current = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
                        // test builds can be pointed at a stand-in server on the test machine
                        String stand = debuggable() ? getIntent().getStringExtra("updateApi") : null;
                        Updater.Release r = Updater.check(stand != null ? stand : Updater.LATEST, current);
                        if (r != null && stand == null && !r.url.startsWith(Updater.DOWNLOADS)) r = null;
                        found = r;
                        JSONObject answer = new JSONObject();
                        answer.put("current", current);
                        answer.put("newer", r == null ? JSONObject.NULL : r.version);
                        answer.put("notes", r == null ? JSONObject.NULL : r.notes);
                        done(id, true, answer.toString());
                    } catch (Exception e) {
                        done(id, false, "\"check failed\"");
                    }
                }
            }).start();
        }

        @JavascriptInterface
        public void installUpdate(final int id) {
            final Updater.Release release = found;
            if (release == null) {
                done(id, false, "\"check for updates first\"");
                return;
            }
            // Android wants the person to allow this app to install updates, once
            if (!getPackageManager().canRequestPackageInstalls()) {
                done(id, false, "\"allow\"");
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        openSystemScreen(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, true);
                    }
                });
                return;
            }
            new Thread(new Runnable() {
                @Override
                public void run() {
                    try {
                        File apk = new File(getCacheDir(), "update.apk");
                        Updater.download(release, apk);
                        installRequest = id;
                        Updater.install(MainActivity.this, apk);
                    } catch (Exception e) {
                        installRequest = 0;
                        done(id, false, "\"download failed\"");
                    }
                }
            }).start();
        }
    }
}
