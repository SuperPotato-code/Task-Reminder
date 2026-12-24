//! The two files the app keeps next to its .exe, and the safety copies of them.
//!
//!   Task-Reminder-data.json       every profile: tasks, notes, day colours, your own holidays
//!   Task-Reminder-settings.json   every setting, including your reminder sound
//!   Task-Reminder-backups/        previous version of each, plus one copy of the data per day (3 weeks)

use serde_json::Value;
use std::{fs, io, path::{Path, PathBuf}};

pub const DATA: &str = "Task-Reminder-data.json";
pub const SETTINGS: &str = "Task-Reminder-settings.json";
pub const BACKUPS: &str = "Task-Reminder-backups";

pub struct Store {
    pub dir: PathBuf,
    /// true when the .exe's folder can't be written to and another folder is used instead
    pub fallback: bool,
}

fn writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".write-test-{}", std::process::id()));
    let ok = fs::create_dir_all(dir).is_ok() && fs::write(&probe, "x").is_ok();
    let _ = fs::remove_file(probe);
    ok
}

/// A data file from any version: an object with a list of tasks (since 2.2 that is the first profile's).
fn is_data(text: &str) -> bool {
    serde_json::from_str::<Value>(text).map(|v| v["tasks"].is_array()).unwrap_or(false)
}

fn is_settings(text: &str) -> bool {
    serde_json::from_str::<Value>(text).map(|v| v["settings"].is_object()).unwrap_or(false)
}

fn read_valid(path: &Path, valid: fn(&str) -> bool) -> Option<String> {
    let text = fs::read_to_string(path).ok()?;
    let text = text.trim_start_matches('\u{feff}').to_string(); // Notepad may add a byte-order mark
    valid(&text).then_some(text)
}

/// Write completely first, then swap in, so a crash never leaves half a file.
fn write_atomic(path: &Path, text: &str) -> io::Result<()> {
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, text)?;
    if fs::rename(&tmp, path).is_err() {
        // some antivirus tools briefly lock the target
        fs::copy(&tmp, path)?;
        let _ = fs::remove_file(&tmp);
    }
    Ok(())
}

fn stamp() -> String {
    chrono::Local::now().format("%Y%m%d-%H%M%S").to_string()
}

impl Store {
    pub fn open(wanted: PathBuf, otherwise: PathBuf) -> Store {
        if writable(&wanted) {
            Store { dir: wanted, fallback: false }
        } else {
            let _ = fs::create_dir_all(&otherwise);
            Store { dir: otherwise, fallback: true }
        }
    }

    pub fn data_path(&self) -> PathBuf { self.dir.join(DATA) }
    pub fn settings_path(&self) -> PathBuf { self.dir.join(SETTINGS) }
    fn backups(&self) -> PathBuf { self.dir.join(BACKUPS) }

    fn daily_copies(&self) -> Vec<PathBuf> {
        let mut files: Vec<PathBuf> = fs::read_dir(self.backups())
            .into_iter()
            .flatten()
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("tasks-") && n.ends_with(".json")))
            .collect();
        files.sort();
        files.reverse(); // newest first
        files
    }

    /// Reads a file. A damaged one is never overwritten: it is set aside and the newest good copy takes its place.
    /// The flag says that this happened.
    fn read(&self, path: PathBuf, valid: fn(&str) -> bool, copies: Vec<PathBuf>) -> (Option<String>, bool) {
        if let Some(text) = read_valid(&path, valid) {
            return (Some(text), false);
        }
        if !path.exists() {
            return (None, false);
        }
        let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("file");
        let _ = fs::rename(&path, self.dir.join(format!("{stem}.damaged-{}.json", stamp())));
        for copy in copies {
            if let Some(text) = read_valid(&copy, valid) {
                let _ = fs::write(&path, &text);
                return (Some(text), true);
            }
        }
        (None, true)
    }

    pub fn read_data(&self) -> (Option<String>, bool) {
        let mut copies = vec![self.backups().join("previous.json")];
        copies.extend(self.daily_copies());
        self.read(self.data_path(), is_data, copies)
    }

    pub fn read_settings(&self) -> (Option<Value>, bool) {
        let copies = vec![self.backups().join("settings-previous.json")];
        let (text, restored) = self.read(self.settings_path(), is_settings, copies);
        (text.and_then(|t| serde_json::from_str(&t).ok()), restored)
    }

    pub fn write_data(&self, text: &str) -> io::Result<()> {
        if !is_data(text) {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "not a data file"));
        }
        let path = self.data_path();
        if let Some(old) = read_valid(&path, is_data) {
            if old != text && fs::create_dir_all(self.backups()).is_ok() {
                let _ = fs::write(self.backups().join("previous.json"), old);
            }
        }
        write_atomic(&path, text)?;
        let _ = self.daily_copy(text); // a failed extra copy must not make a good save look failed
        Ok(())
    }

    fn daily_copy(&self, text: &str) -> io::Result<()> {
        fs::create_dir_all(self.backups())?;
        let name = format!("tasks-{}.json", chrono::Local::now().format("%Y-%m-%d"));
        write_atomic(&self.backups().join(name), text)?;
        for old in self.daily_copies().into_iter().skip(21) {
            let _ = fs::remove_file(old);
        }
        Ok(())
    }

    pub fn write_settings(&self, value: &Value) -> io::Result<()> {
        let text = serde_json::to_string_pretty(value)?;
        let path = self.settings_path();
        if let Some(old) = read_valid(&path, is_settings) {
            if old == text {
                return Ok(());
            }
            if fs::create_dir_all(self.backups()).is_ok() {
                let _ = fs::write(self.backups().join("settings-previous.json"), old);
            }
        }
        write_atomic(&path, &text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> Store {
        let dir = std::env::temp_dir().join(format!("tr-store-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        Store::open(dir.clone(), dir.join("unused"))
    }

    #[test]
    fn keeps_the_two_files_apart() {
        let s = temp("apart");
        s.write_data(r#"{"tasks":[],"notes":[]}"#).unwrap();
        s.write_settings(&serde_json::json!({"settings":{"lang":"ar"}})).unwrap();
        assert!(!fs::read_to_string(s.data_path()).unwrap().contains("lang"));
        assert_eq!(s.read_settings().0.unwrap()["settings"]["lang"], "ar");
    }

    #[test]
    fn reads_a_1_0_file_with_a_byte_order_mark() {
        let s = temp("bom");
        fs::write(s.data_path(), "\u{feff}{\"v\":2,\"tasks\":[],\"settings\":{}}").unwrap();
        assert!(s.read_data().0.is_some());
    }

    #[test]
    fn restores_a_damaged_data_file_without_destroying_it() {
        let s = temp("damaged");
        s.write_data(r#"{"tasks":[1]}"#).unwrap();
        s.write_data(r#"{"tasks":[1,2]}"#).unwrap();
        fs::write(s.data_path(), "{ broken").unwrap();
        let (text, restored) = s.read_data();
        assert!(restored);
        assert_eq!(text.unwrap(), r#"{"tasks":[1]}"#);
        assert!(fs::read_dir(&s.dir).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().contains(".damaged-")));
    }

    #[test]
    fn refuses_to_save_rubbish() {
        let s = temp("rubbish");
        assert!(s.write_data("[]").is_err());
        assert!(!s.data_path().exists());
    }
}
