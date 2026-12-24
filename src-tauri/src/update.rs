//! Manual updates from this project's GitHub releases. This is the only code in the app that goes online,
//! and it runs only when the user presses a button in Settings.

use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{fs, io::{Read, Write}, path::{Path, PathBuf}, time::Duration};
use ureq::tls::{TlsConfig, TlsProvider};

pub const LATEST: &str = "https://api.github.com/repos/SuperPotato-code/Task-Reminder/releases/latest";
pub const DOWNLOADS: &str = "https://github.com/SuperPotato-code/Task-Reminder/releases/download/";
/// The file in a release that replaces the running program.
pub const ASSET: &str = "Task-Reminder.exe";

#[derive(Clone)]
pub struct Release {
    pub version: String,
    pub url: String,
    pub sha256: String,
    pub size: u64,
    /// the text of the release, which says what is new
    pub notes: String,
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .tls_config(TlsConfig::builder().provider(TlsProvider::NativeTls).build())
        .timeout_global(Some(Duration::from_secs(300)))
        .timeout_connect(Some(Duration::from_secs(20)))
        .build()
        .into()
}

/// The newer release, if there is one.
pub fn check(api: &str, current: &str) -> Result<Option<Release>, String> {
    let response = agent()
        .get(api)
        .header("User-Agent", "Task-Reminder")
        .header("Accept", "application/vnd.github+json")
        .call();
    let mut response = match response {
        Ok(r) => r,
        Err(ureq::Error::StatusCode(404)) => return Ok(None), // nothing released yet
        Err(e) => return Err(e.to_string()),
    };
    let text = response.body_mut().read_to_string().map_err(|e| e.to_string())?;
    let json: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    newer(&json, current)
}

fn newer(release: &Value, current: &str) -> Result<Option<Release>, String> {
    let tag = release["tag_name"].as_str().unwrap_or_default().trim_start_matches('v');
    let latest = semver::Version::parse(tag).map_err(|_| "the latest release has no version number")?;
    if latest <= semver::Version::parse(current).map_err(|e| e.to_string())? {
        return Ok(None);
    }
    let asset = release["assets"]
        .as_array()
        .and_then(|a| a.iter().find(|a| a["name"] == ASSET))
        .ok_or("the latest release has no program file")?;
    Ok(Some(Release {
        version: latest.to_string(),
        url: asset["browser_download_url"].as_str().ok_or("no download address")?.to_string(),
        sha256: asset["digest"].as_str().and_then(|d| d.strip_prefix("sha256:")).ok_or("no checksum")?.to_lowercase(),
        size: asset["size"].as_u64().ok_or("no size")?,
        notes: release["body"].as_str().unwrap_or_default().chars().take(6000).collect(),
    }))
}

/// Downloads to `to`. Anything that doesn't match the size and checksum is thrown away.
pub fn download(release: &Release, to: &Path) -> Result<(), String> {
    let result = (|| -> Result<(), String> {
        let mut response = agent().get(&release.url).header("User-Agent", "Task-Reminder").call().map_err(|e| e.to_string())?;
        let mut reader = response.body_mut().with_config().limit(200_000_000).reader();
        let mut file = fs::File::create(to).map_err(|e| e.to_string())?;
        let (mut hash, mut total, mut buf) = (Sha256::new(), 0u64, vec![0u8; 64 * 1024]);
        loop {
            let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            hash.update(&buf[..n]);
            file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
            total += n as u64;
        }
        let sum: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
        if total != release.size || sum != release.sha256 {
            return Err("the download is incomplete or damaged".into());
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(to);
    }
    result
}

pub fn old_copy(exe: &Path) -> PathBuf {
    exe.with_extension("old.exe")
}

/// Windows lets a running program be renamed (not overwritten), so: move it aside, move the new one in.
pub fn swap(exe: &Path, new: &Path) -> Result<(), String> {
    let old = old_copy(exe);
    let _ = fs::remove_file(&old);
    fs::rename(exe, &old).map_err(|e| e.to_string())?;
    if let Err(e) = fs::rename(new, exe) {
        let _ = fs::rename(&old, exe); // put the working program back
        return Err(e.to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    /// Answers each request on this computer with the next of the given bodies.
    fn serve(bodies: Vec<Vec<u8>>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for (stream, body) in listener.incoming().zip(bodies) {
                let mut stream = stream.unwrap();
                let _ = stream.read(&mut [0u8; 4096]);
                let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                let _ = stream.write_all(&body);
            }
        });
        address
    }

    fn sha(data: &[u8]) -> String {
        Sha256::digest(data).iter().map(|b| format!("{b:02x}")).collect()
    }

    fn release_json(tag: &str, url: &str, data: &[u8]) -> Vec<u8> {
        serde_json::json!({"tag_name": tag, "assets": [{"name": ASSET, "browser_download_url": url,
            "digest": format!("sha256:{}", sha(data)), "size": data.len()}]}).to_string().into_bytes()
    }

    #[test]
    fn only_a_higher_version_counts() {
        for (tag, expected) in [("v1.0.0", false), ("v2.0.0", false), ("v2.0.1", true), ("v10.0.0", true)] {
            let api = serve(vec![release_json(tag, "http://x", b"abc")]);
            assert_eq!(check(&api, "2.0.0").unwrap().is_some(), expected, "{tag}");
        }
    }

    #[test]
    fn downloads_checks_and_swaps() {
        let dir = std::env::temp_dir().join(format!("tr-update-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let (exe, new) = (dir.join("App.exe"), dir.join("App.new"));
        fs::write(&exe, "old program").unwrap();
        let data = b"new program".to_vec();
        let url = serve(vec![data.clone()]);
        let good = Release { version: "2.0.1".into(), url, sha256: sha(&data), size: data.len() as u64, notes: String::new() };
        download(&good, &new).unwrap();
        swap(&exe, &new).unwrap();
        assert_eq!(fs::read(&exe).unwrap(), data);
        assert_eq!(fs::read(old_copy(&exe)).unwrap(), b"old program");

        let url = serve(vec![b"tampered!!!".to_vec()]);
        let bad = Release { url, ..good };
        assert!(download(&bad, &new).is_err());
        assert!(!new.exists());
    }

    #[cfg(windows)]
    #[test]
    fn swaps_a_program_while_it_is_running() {
        let dir = std::env::temp_dir().join(format!("tr-running-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let (exe, new) = (dir.join("Running.exe"), dir.join("Running.new"));
        fs::copy(r"C:\Windows\System32\PING.EXE", &exe).unwrap();
        fs::write(&new, "replacement").unwrap();
        let mut child = std::process::Command::new(&exe).args(["-n", "5", "127.0.0.1"]).stdout(std::process::Stdio::null()).spawn().unwrap();
        let swapped = swap(&exe, &new);
        let _ = child.kill();
        let _ = child.wait();
        swapped.unwrap();
        assert_eq!(fs::read(&exe).unwrap(), b"replacement");
    }
}
