//! Cached Windows taskbar appearance, refreshed only on the sentinel's system broadcasts.
//! No preference is persisted: SystemUsesLightTheme deliberately follows the shell, not apps.

use once_cell::sync::Lazy;
use parking_lot::RwLock;
use serde::Serialize;
use windows::core::{BOOL, PCWSTR, w};
use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND};
use windows::Win32::Graphics::Dwm::DwmGetColorizationColor;
use windows::Win32::Graphics::Gdi::{COLOR_HIGHLIGHT, COLOR_HIGHLIGHTTEXT, COLOR_WINDOW, COLOR_WINDOWTEXT, GetSysColor};
use windows::Win32::System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RegGetValueW};
use windows::Win32::UI::Accessibility::{HCF_HIGHCONTRASTON, HIGHCONTRASTW};
use windows::Win32::UI::WindowsAndMessaging::{SPI_GETHIGHCONTRAST, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS, SystemParametersInfoW};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HighContrast {
    pub background: [u8; 3],
    pub foreground: [u8; 3],
    pub highlight: [u8; 3],
    pub highlight_text: [u8; 3],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskbarAppearance {
    pub revision: u64,
    pub light: bool,
    pub accent: [u8; 3],
    pub color_prevalence: bool,
    pub transparency: bool,
    pub high_contrast: Option<HighContrast>,
}

impl Default for TaskbarAppearance {
    fn default() -> Self {
        Self { revision: 0, light: true, accent: [0, 120, 215], color_prevalence: false, transparency: true, high_contrast: None }
    }
}

impl TaskbarAppearance {
    fn allows_transparency(self) -> bool {
        self.transparency && self.high_contrast.is_none()
    }
}

static LATEST: Lazy<RwLock<TaskbarAppearance>> = Lazy::new(|| RwLock::new(TaskbarAppearance::default()));

/// IPC and the capture hot path only copy this small snapshot; never read the registry here.
pub fn latest() -> TaskbarAppearance {
    *LATEST.read()
}

pub fn allows_transparency() -> bool {
    LATEST.read().allows_transparency()
}

/// Before building any webviews. A second refresh after the sentinel HWND exists closes the
/// startup broadcast gap. Both use the same change-only revision logic.
pub fn init() {
    let _ = refresh();
}

// Err means transient/unreadable: retain the known value. A missing registry value is different:
// Windows uses its default, so deleting an override must also reset our effective appearance.
#[derive(Default)]
struct Readings {
    light: Option<bool>,
    accent: Option<[u8; 3]>,
    color_prevalence: Option<bool>,
    transparency: Option<bool>,
    high_contrast: Option<Option<HighContrast>>,
}

fn apply(current: &mut TaskbarAppearance, read: Readings) -> Option<TaskbarAppearance> {
    let mut next = *current;
    if let Some(value) = read.light { next.light = value; }
    if let Some(value) = read.accent { next.accent = value; }
    if let Some(value) = read.color_prevalence { next.color_prevalence = value; }
    if let Some(value) = read.transparency { next.transparency = value; }
    if let Some(value) = read.high_contrast { next.high_contrast = value; }
    if next == *current {
        return None;
    }
    next.revision = current.revision.saturating_add(1);
    *current = next;
    Some(next)
}

/// Returns a changed snapshot with the cache lock already released. The caller reconfigures
/// native capture before emitting taskbar:appearance-changed to every webview.
pub fn refresh() -> Option<TaskbarAppearance> {
    let defaults = TaskbarAppearance::default();
    let personalize = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize");
    let readings = Readings {
        light: bool_value(read_dword(personalize, w!("SystemUsesLightTheme")), defaults.light),
        accent: read_accent(
            || read_dword(w!("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Accent"), w!("AccentColorMenu")),
            || read_dword(w!("Software\\Microsoft\\Windows\\DWM"), w!("AccentColor")),
            || {
                let mut color = 0u32;
                let mut opaque = BOOL(0);
                unsafe { DwmGetColorizationColor(&mut color, &mut opaque) }.map_err(|_| ())?;
                Ok(color)
            },
        ).ok(),
        color_prevalence: bool_value(read_dword(personalize, w!("ColorPrevalence")), defaults.color_prevalence),
        transparency: bool_value(read_dword(personalize, w!("EnableTransparency")), defaults.transparency),
        high_contrast: read_high_contrast().ok(),
    };
    apply(&mut LATEST.write(), readings)
}

fn bool_value(read: Result<Option<u32>, ()>, default: bool) -> Option<bool> {
    read.ok().map(|value| value.map(|v| v != 0).unwrap_or(default))
}

fn read_dword(key: PCWSTR, name: PCWSTR) -> Result<Option<u32>, ()> {
    let mut value = 0u32;
    let mut bytes = size_of::<u32>() as u32;
    let result = unsafe {
        RegGetValueW(HKEY_CURRENT_USER, key, name, RRF_RT_REG_DWORD, None, Some((&mut value as *mut u32).cast()), Some(&mut bytes))
    };
    if result == ERROR_FILE_NOT_FOUND || result == ERROR_PATH_NOT_FOUND {
        Ok(None)
    } else if result.is_ok() && bytes == size_of::<u32>() as u32 {
        Ok(Some(value))
    } else {
        Err(())
    }
}

/// Explorer's AccentColorMenu, DWM's registry AccentColor and COLORREF use low-byte red (ABGR).
fn abgr_rgb(color: u32) -> [u8; 3] {
    [color as u8, (color >> 8) as u8, (color >> 16) as u8]
}

/// DwmGetColorizationColor instead returns ARGB (red in bits 16..23).
fn argb_rgb(color: u32) -> [u8; 3] {
    [(color >> 16) as u8, (color >> 8) as u8, color as u8]
}

fn read_accent(
    explorer: impl FnOnce() -> Result<Option<u32>, ()>,
    dwm_registry: impl FnOnce() -> Result<Option<u32>, ()>,
    dwm_api: impl FnOnce() -> Result<u32, ()>,
) -> Result<[u8; 3], ()> {
    // Do not replace a known higher-priority color with a fallback on a transient read failure.
    if let Some(color) = explorer()? { return Ok(abgr_rgb(color)); }
    if let Some(color) = dwm_registry()? { return Ok(abgr_rgb(color)); }
    dwm_api().map(argb_rgb)
}

fn read_high_contrast() -> Result<Option<HighContrast>, ()> {
    let mut high = HIGHCONTRASTW { cbSize: size_of::<HIGHCONTRASTW>() as u32, ..Default::default() };
    unsafe {
        SystemParametersInfoW(SPI_GETHIGHCONTRAST, high.cbSize, Some((&mut high as *mut HIGHCONTRASTW).cast()), SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0)).map_err(|_| ())?;
        if high.dwFlags.0 & HCF_HIGHCONTRASTON.0 == 0 {
            return Ok(None);
        }
        Ok(Some(HighContrast {
            background: abgr_rgb(GetSysColor(COLOR_WINDOW)),
            foreground: abgr_rgb(GetSysColor(COLOR_WINDOWTEXT)),
            highlight: abgr_rgb(GetSysColor(COLOR_HIGHLIGHT)),
            highlight_text: abgr_rgb(GetSysColor(COLOR_HIGHLIGHTTEXT)),
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HIGH: HighContrast = HighContrast { background: [0; 3], foreground: [255; 3], highlight: [0, 120, 215], highlight_text: [255; 3] };

    #[test]
    fn taskbar_appearance_color_byte_formats_ignore_alpha() {
        assert_eq!(abgr_rgb(0xAA563412), [0x12, 0x34, 0x56]);
        assert_eq!(abgr_rgb(0x00563412), [0x12, 0x34, 0x56]);
        assert_eq!(argb_rgb(0xAA123456), [0x12, 0x34, 0x56]);
    }

    #[test]
    fn taskbar_appearance_missing_flags_use_defaults_but_errors_keep_known_values() {
        assert_eq!(bool_value(Ok(None), true), Some(true));
        assert_eq!(bool_value(Ok(None), false), Some(false));
        assert_eq!(bool_value(Ok(Some(0)), true), Some(false));
        assert_eq!(bool_value(Ok(Some(1)), false), Some(true));
        assert_eq!(bool_value(Err(()), true), None);
        let mut current = TaskbarAppearance { light: false, high_contrast: Some(HIGH), revision: 9, ..Default::default() };
        let before = current;
        assert_eq!(apply(&mut current, Readings::default()), None);
        assert_eq!(current, before);
        assert!(!current.allows_transparency());
    }

    #[test]
    fn taskbar_appearance_accent_fallbacks_are_lazy_and_failures_are_not_defaults() {
        assert_eq!(read_accent(|| Ok(Some(0xFF563412)), || panic!("unused"), || panic!("unused")), Ok([0x12, 0x34, 0x56]));
        assert_eq!(read_accent(|| Ok(None), || Ok(Some(0xFF563412)), || panic!("unused")), Ok([0x12, 0x34, 0x56]));
        assert_eq!(read_accent(|| Ok(None), || Ok(None), || Ok(0xFF123456)), Ok([0x12, 0x34, 0x56]));
        assert_eq!(read_accent(|| Err(()), || panic!("retain known"), || panic!("retain known")), Err(()));
        assert_eq!(read_accent(|| Ok(None), || Err(()), || panic!("retain known")), Err(()));
        assert_eq!(read_accent(|| Ok(None), || Ok(None), || Err(())), Err(()));
    }

    #[test]
    fn taskbar_appearance_only_effective_changes_increment_revision() {
        let mut current = TaskbarAppearance::default();
        assert_eq!(apply(&mut current, Readings { light: Some(true), ..Default::default() }), None);
        let changed = apply(&mut current, Readings { light: Some(false), accent: Some([1, 2, 3]), ..Default::default() }).unwrap();
        assert_eq!(changed.revision, 1);
        assert_eq!(apply(&mut current, Readings { light: Some(false), accent: Some([1, 2, 3]), ..Default::default() }), None);
        assert_eq!(current.revision, 1);
        assert_eq!(apply(&mut current, Readings { high_contrast: Some(Some(HIGH)), ..Default::default() }).unwrap().revision, 2);
        assert!(!current.allows_transparency());
        assert_eq!(apply(&mut current, Readings { high_contrast: Some(None), ..Default::default() }).unwrap().revision, 3);
        assert!(current.allows_transparency());
        apply(&mut current, Readings { transparency: Some(false), ..Default::default() });
        assert!(!current.allows_transparency());
    }

    #[test]
    fn taskbar_appearance_wire_contract_is_camel_case_with_nullable_high_contrast() {
        let mut current = TaskbarAppearance::default();
        let json = serde_json::to_value(current).unwrap();
        assert_eq!(json["revision"], 0);
        assert_eq!(json["accent"], serde_json::json!([0, 120, 215]));
        assert_eq!(json["colorPrevalence"], false);
        assert!(json["highContrast"].is_null());
        current.high_contrast = Some(HIGH);
        assert_eq!(serde_json::to_value(current).unwrap()["highContrast"]["highlightText"], serde_json::json!([255, 255, 255]));
    }
}
