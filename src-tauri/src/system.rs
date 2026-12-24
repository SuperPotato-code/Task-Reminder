//! The few things that are particular to Windows: starting with Windows, pop-up notifications,
//! and the version number shown in "Installed apps".

pub const APP_ID: &str = "com.taskreminder.desktop";

#[cfg(windows)]
mod imp {
    use super::APP_ID;
    use std::path::Path;
    use winreg::{enums::*, RegKey};

    const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const UNINSTALL: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Task Reminder";

    pub fn set_autostart(on: bool) {
        let Ok(exe) = std::env::current_exe() else { return };
        let Ok((run, _)) = RegKey::predef(HKEY_CURRENT_USER).create_subkey(RUN) else { return };
        if on {
            let _ = run.set_value("Task Reminder", &format!("\"{}\"", exe.display()));      // "Start minimized" decides how
            let _ = run.delete_value(APP_ID); // the entry 1.0 made, so that only one copy starts
        } else {
            // leave the entry of another copy alone
            let ours: String = run.get_value("Task Reminder").unwrap_or_default();
            if ours.to_lowercase().contains(&exe.display().to_string().to_lowercase()) {
                let _ = run.delete_value("Task Reminder");
            }
        }
    }

    /// Windows shows pop-ups only for programs it knows by name. This also covers a copy that was never installed.
    pub fn register_app() {
        let path = format!(r"Software\Classes\AppUserModelId\{APP_ID}");
        if let Ok((key, _)) = RegKey::predef(HKEY_CURRENT_USER).create_subkey(path) {
            let _ = key.set_value("DisplayName", &"Task Reminder");
        }
    }

    pub fn toast(title: &str, body: &str, silent: bool, clicked: impl Fn() + Send + 'static) {
        use tauri_winrt_notification::Toast;
        let mut pop_up = Toast::new(APP_ID);
        if silent {
            pop_up = pop_up.sound(None); // without this Windows plays its own sound
        }
        let _ = pop_up
            .title(title)
            .text1(body)
            .on_activated(move |_| {
                clicked();
                Ok(())
            })
            .show();
    }

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(window: isize, attribute: u32, value: *const u32, size: u32) -> i32;
    }

    /// Windows 11 paints the title bar in these colours; Windows 10 ignores the request.
    pub fn caption_colors(window: isize, back: Option<&str>, text: Option<&str>) {
        for (attribute, colour) in [(35, back), (36, text)] {
            let value = colour.and_then(super::colorref).unwrap_or(0xFFFF_FFFF); // Windows' own colour
            unsafe { DwmSetWindowAttribute(window, attribute, &value, 4) };
        }
    }

    /// After an in-app update, keep the version in "Installed apps" right.
    pub fn record_version(exe_dir: &Path, version: &str) {
        let Ok(key) = RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(UNINSTALL, KEY_READ | KEY_WRITE) else { return };
        let location: String = key.get_value("InstallLocation").unwrap_or_default();
        if location.trim_matches('"').eq_ignore_ascii_case(&exe_dir.display().to_string()) {
            let _ = key.set_value("DisplayVersion", &version);
        }
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn set_autostart(_on: bool) {}
    pub fn register_app() {}
    pub fn toast(_title: &str, _body: &str, _silent: bool, _clicked: impl Fn() + Send + 'static) {}
    pub fn record_version(_exe_dir: &std::path::Path, _version: &str) {}
}

pub use imp::*;

/// "#rrggbb" as Windows wants it: 0x00bbggrr.
#[cfg_attr(not(windows), allow(dead_code))]
fn colorref(hex: &str) -> Option<u32> {
    let rgb = hex.strip_prefix('#').filter(|h| h.len() == 6).and_then(|h| u32::from_str_radix(h, 16).ok())?;
    Some((rgb & 0xFF) << 16 | (rgb & 0xFF00) | (rgb >> 16))
}

#[cfg(test)]
mod tests {
    #[test]
    fn colours_are_turned_round_for_windows() {
        assert_eq!(super::colorref("#112233"), Some(0x0033_2211));
        assert_eq!(super::colorref("rgb(1,2,3)"), None);
    }
}
