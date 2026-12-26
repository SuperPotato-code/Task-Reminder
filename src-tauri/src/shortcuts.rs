//! Windows draws the taskbar button, pinned or running, with the icon of the program's shortcut and not with
//! the window's. So the shortcuts that start this .exe (Start menu, desktop, taskbar pin) take the theme's colours too.
//! Shortcuts that start something else, or that the person gave an icon of their own, are left alone.

use std::path::PathBuf;
use std::sync::mpsc::{channel, Sender};
use std::time::Duration;

/// Send the name of a theme; a thread of its own puts it on the shortcuts. `icon_folder` is where the .ico files go.
pub fn start(icon_folder: PathBuf) -> Sender<String> {
    let (send, themes) = channel::<String>();
    std::thread::spawn(move || {
        #[cfg(windows)]
        imp::init();
        while let Ok(mut theme) = themes.recv() {
            // someone trying one theme after another: wait until they stop, only the last one matters
            while let Ok(newer) = themes.recv_timeout(Duration::from_millis(1500)) {
                theme = newer;
            }
            #[cfg(windows)]
            imp::dress(&icon_folder, &theme);
            #[cfg(not(windows))]
            let _ = (&icon_folder, theme);
        }
    });
    send
}

#[cfg(windows)]
mod imp {
    use crate::icons;
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::time::Duration;
    use windows::core::{Interface, GUID, HSTRING};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, IPersistFile, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READ,
    };
    use windows::Win32::UI::Shell::{
        FOLDERID_Desktop, FOLDERID_Programs, FOLDERID_RoamingAppData, IShellLinkW, SHChangeNotify, SHGetKnownFolderPath,
        ShellLink, KF_FLAG_DEFAULT, SHCNE_ASSOCCHANGED, SHCNE_UPDATEITEM, SHCNF_FLUSH, SHCNF_IDLIST, SHCNF_PATHW,
    };

    pub fn init() {
        let _ = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    }

    fn known(id: &GUID) -> Option<PathBuf> {
        unsafe {
            let text = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None).ok()?;
            let path = text.to_string().ok().map(PathBuf::from);
            CoTaskMemFree(Some(text.0 as *const _));
            path
        }
    }

    /// Every shortcut in the places a person starts a program from.
    fn all_shortcuts() -> Vec<PathBuf> {
        let pinned = known(&FOLDERID_RoamingAppData).map(|p| p.join(r"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"));
        [known(&FOLDERID_Programs), known(&FOLDERID_Desktop), pinned]
            .into_iter()
            .flatten()
            .filter_map(|folder| fs::read_dir(folder).ok())
            .flatten()
            .filter_map(|entry| entry.ok().map(|e| e.path()))
            .filter(|path| path.extension().is_some_and(|x| x.eq_ignore_ascii_case("lnk")))
            .collect()
    }

    fn same_file(a: &Path, b: &Path) -> bool {
        // the names first: looking up a file on a network drive that is gone can take a long time
        a.file_name().zip(b.file_name()).is_some_and(|(x, y)| x.eq_ignore_ascii_case(y))
            && matches!((fs::canonicalize(a), fs::canonicalize(b)), (Ok(x), Ok(y)) if x == y)
    }

    fn text_of(wide: &[u16]) -> String {
        String::from_utf16_lossy(&wide[..wide.iter().position(|&c| c == 0).unwrap_or(wide.len())])
    }

    /// A shortcut that starts `exe` and whose icon is still the normal one or one of ours, with the icon it has now.
    fn ours(path: &Path, exe: &Path, icon_folder: &Path) -> Option<(IShellLinkW, IPersistFile, String)> {
        unsafe {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
            let file: IPersistFile = link.cast().ok()?;
            file.Load(&HSTRING::from(path), STGM_READ).ok()?;
            let mut buffer = [0u16; 1024];
            link.GetPath(&mut buffer, std::ptr::null_mut(), 0).ok()?;
            if !same_file(Path::new(&text_of(&buffer)), exe) {
                return None;
            }
            let (mut buffer, mut index) = ([0u16; 1024], 0);
            link.GetIconLocation(&mut buffer, &mut index).ok()?;
            let icon = text_of(&buffer);
            let folder = format!("{}\\", icon_folder.display()).to_lowercase();
            let usual = icon.is_empty() || icon.to_lowercase().starts_with(&folder) || same_file(Path::new(&icon), exe);
            usual.then_some((link, file, icon))
        }
    }

    /// Puts the theme's icon on the shortcuts; "system" (Match Windows) gives them back the program's own.
    pub fn dress(icon_folder: &Path, theme: &str) {
        let Ok(exe) = std::env::current_exe() else { return };
        let (name, look) = (icons::name_of(theme), icons::of(theme));
        let wanted = if name == "system" { PathBuf::new() } else { icon_folder.join(format!("{name}.ico")) };
        let wanted_text = wanted.display().to_string();

        let found: Vec<_> = all_shortcuts()
            .into_iter()
            .filter_map(|path| ours(&path, &exe, icon_folder).map(|o| (path, o)))
            .filter(|(_, (_, _, icon))| {
                // already as it should be?
                if wanted_text.is_empty() {
                    !(icon.is_empty() || same_file(Path::new(icon), &exe))
                } else {
                    !icon.eq_ignore_ascii_case(&wanted_text)
                }
            })
            .collect();
        if found.is_empty() {
            return;
        }
        if !wanted_text.is_empty() && fs::read(&wanted).ok().as_deref() != Some(look.window) {
            if fs::create_dir_all(icon_folder).and_then(|_| fs::write(&wanted, look.window)).is_err() {
                return;
            }
        }
        // Explorer redraws a changed shortcut reliably only after being told to read icons afresh; without
        // this the taskbar follows the first change and ignores the ones after it.
        unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST | SHCNF_FLUSH, None, None) };
        std::thread::sleep(Duration::from_secs(1));
        for (path, (link, file, _)) in found {
            unsafe {
                let name = HSTRING::from(path.as_path());
                if link.SetIconLocation(&HSTRING::from(wanted_text.as_str()), 0).is_ok() && file.Save(&name, true).is_ok() {
                    SHChangeNotify(SHCNE_UPDATEITEM, SHCNF_PATHW | SHCNF_FLUSH, Some(name.as_ptr().cast()), None);
                }
            }
        }
    }
}
