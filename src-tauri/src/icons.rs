//! The icons in each theme's colours: the taskbar button and title bar (an .ico with several sizes) and the tray.
//! The pictures are drawn by scripts/make_icons.py.

pub struct Icons {
    pub window: &'static [u8],
    pub tray: &'static [u8],
    pub tray_alert: &'static [u8],
}

macro_rules! icons {
    ($name:literal) => {
        Icons {
            window: include_bytes!(concat!("../icons/themes/", $name, ".ico")),
            tray: include_bytes!(concat!("../icons/themes/", $name, "-tray.png")),
            tray_alert: include_bytes!(concat!("../icons/themes/", $name, "-tray-alert.png")),
        }
    };
}

/// The names the settings use. Anything else counts as "system".
const NAMES: [&str; 10] = ["system", "white", "grey", "darkgrey", "nearblack", "black", "purple", "pink", "sky", "darkblue"];

/// `theme` as one of the known names, which is safe to use in a file name.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn name_of(theme: &str) -> &'static str {
    NAMES.iter().copied().find(|n| *n == theme).unwrap_or(NAMES[0])
}

/// `theme` as the settings name it. "system" (Match Windows) and anything unknown get the app's own blue icon.
pub fn of(theme: &str) -> Icons {
    match theme {
        "white" => icons!("white"),
        "grey" => icons!("grey"),
        "darkgrey" => icons!("darkgrey"),
        "nearblack" => icons!("nearblack"),
        "black" => icons!("black"),
        "purple" => icons!("purple"),
        "pink" => icons!("pink"),
        "sky" => icons!("sky"),
        "darkblue" => icons!("darkblue"),
        _ => icons!("system"),
    }
}

/// The picture in an .ico that suits a `side`-pixel icon: the smallest that is at least that big, or else the biggest.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn picture_for(ico: &[u8], side: u32) -> Option<&[u8]> {
    let count = u16::from_le_bytes([*ico.get(4)?, *ico.get(5)?]) as usize;
    let mut best: Option<(u32, &[u8])> = None;
    for i in 0..count {
        let entry = ico.get(6 + 16 * i..22 + 16 * i)?;
        let width = if entry[0] == 0 { 256 } else { u32::from(entry[0]) };
        let length = u32::from_le_bytes(entry[8..12].try_into().ok()?) as usize;
        let start = u32::from_le_bytes(entry[12..16].try_into().ok()?) as usize;
        let picture = ico.get(start..start.checked_add(length)?)?;
        let better = match best {
            None => true,
            Some((have, _)) if have < side => width > have,
            Some((have, _)) => width >= side && width < have,
        };
        if better {
            best = Some((width, picture));
        }
    }
    best.map(|b| b.1)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn width(png: &[u8]) -> u32 {
        u32::from_be_bytes(png[16..20].try_into().unwrap())
    }

    #[test]
    fn every_theme_has_its_own_icon_in_the_sizes_windows_asks_for() {
        let mut seen = std::collections::HashSet::new();
        for theme in NAMES {
            let icons = of(theme);
            for side in [16, 20, 24, 32, 40, 48, 64] {
                assert_eq!(width(picture_for(icons.window, side).unwrap()), side, "{theme}");
            }
            assert_eq!(width(icons.tray), 32);
            assert_ne!(icons.tray, icons.tray_alert);
            assert!(seen.insert(icons.window), "{theme} looks like another theme");
        }
        assert_eq!(of("something else").window, of("system").window);
        assert_eq!(name_of("..\\elsewhere"), "system");
        assert_eq!(name_of("pink"), "pink");
    }

    #[test]
    fn an_odd_size_gets_the_next_one_up_and_a_broken_file_gets_nothing() {
        let ico = of("system").window;
        assert_eq!(width(picture_for(ico, 28).unwrap()), 32);
        assert_eq!(width(picture_for(ico, 500).unwrap()), 256);
        assert!(picture_for(&ico[..40], 32).is_none());
    }
}
