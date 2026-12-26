// Task Reminder: the small shell around the screens in ../src.
// It owns the window, the tray icon, the two files next to the .exe, notifications and manual updates.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod icons;
mod shortcuts;
mod store;
mod system;
mod update;

use serde_json::{json, Value};
use std::sync::{atomic::{AtomicBool, AtomicU32, Ordering}, Mutex};
use store::Store;
use tauri::{
    image::Image,
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, LogicalSize, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_dialog::DialogExt;

/// Everything the web engine might do on its own is switched off, and its only way out is a proxy that doesn't exist
/// (the update check is made by update.rs, not by the web engine). Timers keep running while hidden.
const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
--disable-background-networking --disable-component-update --disable-domain-reliability --no-pings --proxy-server=127.0.0.1:1 \
--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows \
--autoplay-policy=no-user-gesture-required";

struct Shell {
    store: Store,
    /// the whole settings file: {"settings": {...from the screens}, "window": {...}}
    file: Mutex<Value>,
    restored: AtomicBool,
    attention: AtomicU32,
    quitting: AtomicBool,
    /// the theme of the profile in use: the icons take its colours
    theme: Mutex<String>,
    /// where a new theme is sent, for the shortcuts
    shortcuts: std::sync::mpsc::Sender<String>,
    found: Mutex<Option<update::Release>>,
    /// the first appearance of the window has been dealt with
    started: AtomicBool,
    /// it was maximized last time: applied when it first shows, because maximizing earlier would show it
    maximize_next: AtomicBool,
}

impl Shell {
    fn flag(&self, name: &str, default: bool) -> bool {
        self.file.lock().unwrap()["settings"][name].as_bool().unwrap_or(default)
    }
    fn arabic(&self) -> bool {
        self.file.lock().unwrap()["settings"]["lang"] == "ar"
    }
    fn close_to_tray(&self) -> bool {
        self.flag("closeToTray", true)
    }
    fn write_settings(&self) -> bool {
        let file = self.file.lock().unwrap();
        // nothing to say until the screens have handed over the settings
        !file["settings"].is_object() || self.store.write_settings(&file).is_ok()
    }
}

/* ───────── window ───────── */
fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        maximize_if_due(app);
        let _ = w.set_focus();
    }
}

/// The screens are told, so that a profile with a PIN asks for it again the next time the window opens.
fn hide_to_tray(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        if w.is_visible().unwrap_or(false) {
            let _ = w.hide();
            let _ = app.emit("hidden", ());
        }
    }
}

fn maximize_if_due(app: &AppHandle) {
    let Some(w) = app.get_webview_window("main") else { return };
    if w.is_minimized().unwrap_or(false) || !w.is_visible().unwrap_or(false) {
        return;
    }
    if app.state::<Shell>().maximize_next.swap(false, Ordering::SeqCst) {
        let _ = w.maximize();
    }
}

/// How the program first appears. "Start minimized" means every start: in the tray, or on the taskbar when
/// the tray option is off. "--show" is the restart after an update, when the window was just in use.
fn first_show(app: &AppHandle) {
    let shell = app.state::<Shell>();
    if shell.started.swap(true, Ordering::SeqCst) {
        return;
    }
    if !shell.flag("startMinimized", false) || std::env::args().any(|a| a == "--show") {
        show_main(app);
    } else if !shell.close_to_tray() {
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.minimize();
            let _ = w.show();
        }
    }
}

fn remember_window(app: &AppHandle) {
    let Some(w) = app.get_webview_window("main") else { return };
    let shell = app.state::<Shell>();
    if w.is_minimized().unwrap_or(false) || !w.is_visible().unwrap_or(false) {
        return;
    }
    let maximized = w.is_maximized().unwrap_or(false);
    let size = w.inner_size().ok().zip(w.scale_factor().ok()).map(|(s, f)| s.to_logical::<f64>(f));
    {
        let mut file = shell.file.lock().unwrap();
        if !file.is_object() {
            *file = json!({});
        }
        file["window"]["maximized"] = json!(maximized);
        if let (false, Some(size)) = (maximized, size) {
            file["window"]["width"] = json!(size.width.round());
            file["window"]["height"] = json!(size.height.round());
        }
    }
    shell.write_settings();
}

fn create_window(app: &AppHandle) -> tauri::Result<()> {
    let saved = app.state::<Shell>().file.lock().unwrap()["window"].clone();
    let mut width = saved["width"].as_f64().unwrap_or(1100.0).max(380.0);
    let mut height = saved["height"].as_f64().unwrap_or(900.0).max(480.0);
    if let Ok(Some(monitor)) = app.primary_monitor() {
        let screen = monitor.size().to_logical::<f64>(monitor.scale_factor());
        width = width.min(screen.width - 40.0).max(380.0);
        height = height.min(screen.height - 80.0).max(480.0);
    }
    let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("Task Reminder")
        .inner_size(width, height)
        .min_inner_size(380.0, 480.0)
        .center()
        .visible(false) // shown once the screens are drawn
        .zoom_hotkeys_enabled(false)
        .additional_browser_args(BROWSER_ARGS)
        .on_navigation(|url| url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost"))
        .build()?;
    let _ = window.set_size(LogicalSize::new(width, height));
    colour_window_icons(app); // before it is ever on screen
    app.state::<Shell>().maximize_next.store(saved["maximized"].as_bool().unwrap_or(false), Ordering::SeqCst);

    let handle = app.clone();
    window.on_window_event(move |event| {
        let shell = handle.state::<Shell>();
        match event {
            WindowEvent::CloseRequested { api, .. } => {
                remember_window(&handle);
                if shell.close_to_tray() && !shell.quitting.load(Ordering::SeqCst) {
                    api.prevent_close();
                    hide_to_tray(&handle);
                } else {
                    handle.exit(0);
                }
            }
            WindowEvent::Focused(true) => maximize_if_due(&handle),
            WindowEvent::Resized(_) => {
                if let Some(w) = handle.get_webview_window("main") {
                    if w.is_minimized().unwrap_or(false) && shell.close_to_tray() {
                        hide_to_tray(&handle);
                    }
                }
            }
            _ => {}
        }
    });
    Ok(())
}

/// The taskbar button and the title bar, in the theme's colours.
fn colour_window_icons(app: &AppHandle) {
    #[cfg(windows)]
    if let Some(Ok(window)) = app.get_webview_window("main").map(|w| w.hwnd()) {
        let theme = app.state::<Shell>().theme.lock().unwrap().clone();
        system::window_icons(window.0 as isize, icons::of(&theme).window);
    }
    #[cfg(not(windows))]
    let _ = app;
}

/* ───────── tray ───────── */
fn tray_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let shell = app.state::<Shell>();
    let ar = shell.arabic();
    let t = |en: &'static str, arabic: &'static str| if ar { arabic } else { en };
    let open = MenuItem::with_id(app, "open", t("Open Task Reminder", "فتح مذكّر المهام"), true, None::<&str>)?;
    let login = CheckMenuItem::with_id(app, "login", t("Start with Windows", "التشغيل مع ويندوز"), true, shell.flag("openAtLogin", false), None::<&str>)?;
    let keep = CheckMenuItem::with_id(app, "keep", t("Keep running in the tray when closed", "البقاء في منطقة الأيقونات عند الإغلاق"), true, shell.close_to_tray(), None::<&str>)?;
    let small = CheckMenuItem::with_id(app, "minimized", t("Start minimized", "البدء مصغّرًا"), true, shell.flag("startMinimized", false), None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", t("Quit", "خروج"), true, None::<&str>)?;
    Menu::with_items(app, &[&open, &PredefinedMenuItem::separator(app)?, &login, &keep, &small, &PredefinedMenuItem::separator(app)?, &quit])
}

fn refresh_tray(app: &AppHandle) {
    let shell = app.state::<Shell>();
    let Some(tray) = app.tray_by_id("main") else { return };
    let (n, ar) = (shell.attention.load(Ordering::SeqCst), shell.arabic());
    let look = icons::of(&shell.theme.lock().unwrap());
    let bytes = if n > 0 { look.tray_alert } else { look.tray };
    let _ = tray.set_icon(Image::from_bytes(bytes).ok());
    let name = if ar { "مذكّر المهام" } else { "Task Reminder" };
    let tip = match (n, ar) {
        (0, _) => name.to_string(),
        (1, true) => format!("{name} — مهمة واحدة تحتاج إلى انتباه"),
        (_, true) => format!("{name} — المهام التي تحتاج إلى انتباه: {n}"),
        (1, false) => format!("{name} — 1 needs attention"),
        (_, false) => format!("{name} — {n} need attention"),
    };
    let _ = tray.set_tooltip(Some(tip));
    if let Ok(menu) = tray_menu(app) {
        let _ = tray.set_menu(Some(menu));
    }
}

fn toggle_from_tray(app: &AppHandle, name: &str, default: bool) {
    let shell = app.state::<Shell>();
    let value = !shell.flag(name, default);
    {
        let mut file = shell.file.lock().unwrap();
        if !file["settings"].is_object() {
            return;
        }
        file["settings"][name] = json!(value);
    }
    shell.write_settings();
    if name == "openAtLogin" {
        system::set_autostart(value);
    }
    let _ = app.emit("settings-changed", json!({ name: value }));
    refresh_tray(app);
}

fn create_tray(app: &AppHandle) -> tauri::Result<()> {
    let look = icons::of(&app.state::<Shell>().theme.lock().unwrap());
    TrayIconBuilder::with_id("main")
        .icon(Image::from_bytes(look.tray)?)
        .menu(&tray_menu(app)?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main(app),
            "login" => toggle_from_tray(app, "openAtLogin", false),
            "keep" => toggle_from_tray(app, "closeToTray", true),
            "minimized" => toggle_from_tray(app, "startMinimized", false),
            "quit" => {
                app.state::<Shell>().quitting.store(true, Ordering::SeqCst);
                remember_window(app);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        })
        .build(app)?;
    refresh_tray(app);
    Ok(())
}

/* ───────── what the screens may ask for ───────── */
#[tauri::command]
fn boot(app: AppHandle, shell: tauri::State<Shell>) -> Value {
    let (data, data_restored) = shell.store.read_data();
    let settings = shell.file.lock().unwrap()["settings"].clone();
    json!({
        "data": data,
        "settings": settings,
        "restored": data_restored || shell.restored.load(Ordering::SeqCst),
        "fallback": shell.store.fallback,
        "dataPath": shell.store.data_path(),
        "settingsPath": shell.store.settings_path(),
        "version": app.package_info().version.to_string(),
    })
}

#[tauri::command]
fn ready(app: AppHandle) {
    first_show(&app);
}

#[tauri::command]
fn save_data(app: AppHandle, shell: tauri::State<Shell>, json: String) -> bool {
    let ok = shell.store.write_data(&json).is_ok();
    if !ok {
        let ar = shell.arabic();
        // unlike a reminder, this keeps Windows' own sound: the app plays none for it
        let title = if ar { "⚠ تعذّر الحفظ في مذكّر المهام" } else { "⚠ Task Reminder could not save" };
        system::toast(title, &shell.store.data_path().display().to_string(), false, move || show_main(&app));
    }
    ok
}

#[tauri::command]
fn save_settings(app: AppHandle, shell: tauri::State<Shell>, settings: Value) -> bool {
    if !settings.is_object() {
        return false;
    }
    let tray_shows = |s: &Shell| (s.flag("openAtLogin", false), s.close_to_tray(), s.flag("startMinimized", false), s.arabic());
    let before = tray_shows(&shell);
    let first = {
        let mut file = shell.file.lock().unwrap();
        if !file.is_object() {
            *file = json!({});
        }
        let first = !file["settings"].is_object();
        file["app"] = json!("task-reminder");
        file["kind"] = json!("settings");
        file["format"] = json!(2);
        file["settings"] = settings;
        first
    };
    let ok = shell.write_settings();
    let after = tray_shows(&shell);
    if first || before.0 != after.0 {
        system::set_autostart(after.0);
    }
    if first || before != after {
        refresh_tray(&app);
    }
    ok
}

#[tauri::command]
fn set_attention(app: AppHandle, shell: tauri::State<Shell>, n: u32) {
    shell.attention.store(n, Ordering::SeqCst);
    refresh_tray(&app);
}

#[tauri::command]
fn notify(app: AppHandle, title: String, body: String) {
    let cut = |s: String, n: usize| s.chars().take(n).collect::<String>();
    // silent: the screens play the chosen sound themselves (or none), and Windows must not add its own
    system::toast(&cut(title, 200), &cut(body, 400), true, move || show_main(&app));
}

/// Title bar and icons to match the theme. The colours being `None` means: the title bar as Windows has it.
#[tauri::command]
fn set_theme(app: AppHandle, name: String, dark: Option<bool>, caption: Option<String>, text: Option<String>) {
    let changed = {
        let shell = app.state::<Shell>();
        let mut theme = shell.theme.lock().unwrap();
        let changed = *theme != name;
        *theme = name;
        changed
    };
    if changed {
        let shell = app.state::<Shell>();
        let _ = shell.shortcuts.send(shell.theme.lock().unwrap().clone());
        colour_window_icons(&app);
        refresh_tray(&app);
    }
    let Some(w) = app.get_webview_window("main") else { return };
    let _ = w.set_theme(dark.map(|d| if d { tauri::Theme::Dark } else { tauri::Theme::Light }));
    #[cfg(windows)]
    if let Ok(window) = w.hwnd() {
        system::caption_colors(window.0 as isize, caption.as_deref(), text.as_deref());
    }
    #[cfg(not(windows))]
    let _ = (caption, text);
}

#[tauri::command]
fn set_zoom(app: AppHandle, factor: f64) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.set_zoom(factor.clamp(1.0, 2.0));
    }
}

#[tauri::command]
async fn export_file(app: AppHandle, name: String, contents: String) -> Result<bool, String> {
    let Some(path) = app.dialog().file().set_file_name(name).add_filter("Task Reminder", &["json"]).blocking_save_file() else {
        return Ok(false);
    };
    let path = path.into_path().map_err(|e| e.to_string())?;
    std::fs::write(path, contents).map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
async fn check_update(app: AppHandle) -> Result<Value, String> {
    let current = app.package_info().version.to_string();
    let version = current.clone();
    let found = tauri::async_runtime::spawn_blocking(move || update::check(update::LATEST, &version))
        .await
        .map_err(|e| e.to_string())??
        .filter(|r| r.url.starts_with(update::DOWNLOADS));
    let newer = found.as_ref().map(|r| r.version.clone());
    let notes = found.as_ref().map(|r| r.notes.clone());
    *app.state::<Shell>().found.lock().unwrap() = found;
    Ok(json!({ "current": current, "newer": newer, "notes": notes }))
}

/// Replaces the .exe and starts it again. The data and settings files are not touched.
#[tauri::command]
async fn install_update(app: AppHandle) -> Result<(), String> {
    let release = app.state::<Shell>().found.lock().unwrap().clone().ok_or("check for updates first")?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let new = exe.with_extension("new.exe");
    let (from, to) = (exe.clone(), new.clone());
    tauri::async_runtime::spawn_blocking(move || {
        update::download(&release, &to)?;
        update::swap(&from, &to)
    })
    .await
    .map_err(|e| e.to_string())??;

    app.state::<Shell>().quitting.store(true, Ordering::SeqCst);
    remember_window(&app);
    tauri_plugin_single_instance::destroy(&app); // or the new copy would just hand over to this one
    std::process::Command::new(&exe).arg("--show").spawn().map_err(|e| e.to_string())?;
    app.exit(0);
    Ok(())
}

fn main() {
    let exe = std::env::current_exe().expect("where am I?");
    let exe_dir = exe.parent().expect("a folder").to_path_buf();
    let _ = std::fs::remove_file(update::old_copy(&exe)); // left over from an update

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _folder| show_main(app)))
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            boot, ready, save_data, save_settings, set_attention, notify, set_zoom, set_theme, export_file, check_update, install_update
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            let otherwise = app.path().config_dir()?.join("Task Reminder");
            let store = Store::open(exe_dir.clone(), otherwise);
            let (settings, restored) = store.read_settings();
            let theme = settings.as_ref().and_then(|s| s["settings"]["theme"].as_str()).unwrap_or("system").to_string();
            // an update or a new install may have made the shortcuts afresh, so they are looked at at every start
            let shortcuts = shortcuts::start(app.path().app_local_data_dir()?.join("icons"));
            let _ = shortcuts.send(theme.clone());
            app.manage(Shell {
                shortcuts,
                theme: Mutex::new(theme),
                store,
                file: Mutex::new(settings.unwrap_or(Value::Null)),
                restored: AtomicBool::new(restored),
                attention: AtomicU32::new(0),
                quitting: AtomicBool::new(false),
                found: Mutex::new(None),
                started: AtomicBool::new(false),
                maximize_next: AtomicBool::new(false),
            });
            system::register_app();
            system::record_version(&exe_dir, &app.package_info().version.to_string());
            create_window(&handle)?;
            create_tray(&handle)?;

            // Reminders must not depend on how the web engine treats a hidden window.
            let ticker = handle.clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(std::time::Duration::from_secs(20));
                let _ = ticker.emit("tick", ());
            });
            // If the screens fail to start, still show the window rather than nothing.
            let late = handle.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(8));
                first_show(&late);
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Task Reminder could not start");
}
