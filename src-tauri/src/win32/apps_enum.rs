//! Live top-level windows (EnumWindows) + taskbar pinned shortcuts + HICON -> PNG icons.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, RPC_E_CHANGED_MODE, WPARAM};
use windows::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
use windows::Win32::Graphics::Gdi::{
    BI_RGB, BITMAP, BITMAPINFO, BITMAPINFOHEADER, CreateCompatibleDC, CreateDIBSection, DIB_RGB_COLORS,
    DeleteDC, DeleteObject, GetDC, GetObjectW, HBITMAP, HGDIOBJ, ReleaseDC, SelectObject,
};
use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_NORMAL;
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize, IPersistFile,
    STGM_READ,
};
use windows::Win32::System::Threading::{
    GetCurrentProcessId, OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    QueryFullProcessImageNameW,
};
use windows::Win32::UI::Shell::Common::ITEMIDLIST;
use windows::Win32::UI::Shell::{
    ILFree, IShellLinkW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON, SHGFI_PIDL, SHGetFileInfoW, SHParseDisplayName,
    SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW, ShellExecuteExW, ShellLink,
};
use windows::Win32::UI::WindowsAndMessaging::{
    ASFW_ANY, AllowSetForegroundWindow, DI_MASK, DI_NORMAL, DestroyIcon, DrawIconEx, EnumChildWindows, EnumWindows, GCLP_HICON, GW_OWNER,
    GWL_EXSTYLE, GetClassLongPtrW, GetForegroundWindow, GetIconInfo, GetWindow, GetWindowLongPtrW,
    GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, HICON, ICON_BIG, ICONINFO, IsIconic,
    IsWindowVisible, SMTO_ABORTIFHUNG, SHOW_WINDOW_CMD, SW_RESTORE, SW_SHOWNORMAL, SendMessageTimeoutW,
    SetForegroundWindow, ShowWindow, SwitchToThisWindow, WM_GETICON, WS_EX_APPWINDOW, WS_EX_NOACTIVATE,
    WS_EX_TOOLWINDOW,
};
use windows::core::{BOOL, PCWSTR};

use super::{from_wide, sentinel, wide};
use crate::lru::LruCache;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppEntry {
    pub id: String,
    pub name: String,
    pub exe_path: Option<String>,
    pub icon_key: String,
    pub pinned_path: Option<String>,
    pub browser_profile: Option<BrowserProfile>,
    pub windows: Vec<AppWindow>,
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppWindow {
    pub hwnd: i64,
    pub title: String,
    pub is_minimized: bool,
    pub is_active: bool,
}

pub(crate) struct RawWindow {
    pub hwnd: HWND,
    pub title: String,
    pub exe: String,
    /// AUMID of a packaged (Store / MSIX) process: its exe carries no usable icon, the AppsFolder entry does.
    pub aumid: Option<String>,
    browser: Option<BrowserWindow>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BrowserProfile {
    pub directory: String,
    pub user_data_dir: Option<String>,
    pub app_id: Option<String>,
}

impl BrowserProfile {
    pub fn validate(&self) -> Result<(), String> {
        if self.directory.is_empty() || matches!(self.directory.as_str(), "." | "..")
            || self.directory.contains(['/', '\\', '"']) || self.directory.chars().any(char::is_control)
        {
            return Err("invalid Chrome profile directory".into());
        }
        if self.user_data_dir.as_ref().is_some_and(|dir| {
            !super::app_search::is_local_path(dir) || dir.contains('"') || dir.chars().any(char::is_control)
        }) {
            return Err("invalid Chrome user data directory".into());
        }
        if self.app_id.as_ref().is_some_and(|id| id.len() != 32 || !id.bytes().all(|c| (b'a'..=b'p').contains(&c))) {
            return Err("invalid Chrome app id".into());
        }
        Ok(())
    }

    fn args(&self) -> Vec<String> {
        let mut args = vec![format!("--profile-directory={}", self.directory)];
        if let Some(dir) = &self.user_data_dir {
            args.push(format!("--user-data-dir={dir}"));
        }
        if let Some(id) = &self.app_id {
            args.push(format!("--app-id={id}"));
        }
        args
    }

    fn key(&self) -> String {
        serde_json::to_string(self).unwrap().to_lowercase()
    }
}

struct BrowserWindow {
    profile: BrowserProfile,
    name: Option<String>,
    icon: Option<String>,
}

/// One WinGlass pin, in dock order. Persisted as JSON in `kv.pinned_apps`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pin {
    /// Launch target (.lnk / .exe / `shell:AppsFolder\<AUMID>`); also the dock id.
    pub target: String,
    pub name: String,
    pub icon_key: String,
    /// Executable matched against open windows. None for packaged AUMIDs: their windows stay unpinned entries.
    pub exe: Option<String>,
    #[serde(default)]
    pub browser_profile: Option<BrowserProfile>,
}

impl Pin {
    pub fn id(&self) -> String {
        match &self.browser_profile {
            Some(profile) => format!("{}#chrome:{}", self.target, profile.key()),
            None => self.target.clone(),
        }
    }

    pub fn same_app(&self, other: &Self) -> bool {
        self.browser_profile.as_ref().map(BrowserProfile::key) == other.browser_profile.as_ref().map(BrowserProfile::key)
            && (self.target.eq_ignore_ascii_case(&other.target)
                || matches!((&self.exe, &other.exe), (Some(a), Some(b)) if exe_identity(a) == exe_identity(b)))
    }
}

/// None until loaded from SQLite or seeded once from the Windows taskbar pins.
static PINS: Lazy<Mutex<Option<Vec<Pin>>>> = Lazy::new(|| Mutex::new(None));
/// Unpinned app keys in the order they first appeared, so focus (EnumWindows z-order) never reorders the dock.
static LAUNCH_ORDER: Lazy<Mutex<Vec<String>>> = Lazy::new(|| Mutex::new(Vec::new()));

pub fn set_pins(mut pins: Vec<Pin>) {
    for pin in &mut pins {
        if pin.browser_profile.is_none() {
            pin.browser_profile = target_browser_profile(&pin.target);
        }
    }
    let mut unique: Vec<Pin> = Vec::new();
    for pin in pins {
        if !unique.iter().any(|p| p.same_app(&pin)) {
            unique.push(pin);
        }
    }
    *PINS.lock() = Some(unique);
}

pub fn pins() -> Vec<Pin> {
    if let Some(p) = PINS.lock().as_ref() {
        return p.clone();
    }
    let seed: Vec<Pin> = pinned_shortcuts()
        .into_iter()
        .map(|s| Pin {
            browser_profile: target_browser_profile(&s.path),
            target: s.path.clone(), name: s.name, icon_key: s.path, exe: s.target,
        })
        .collect();
    PINS.lock().get_or_insert(seed).clone()
}

/// Executable behind a launch target, for matching its windows.
pub fn target_exe(target: &str) -> Option<String> {
    let target = target.to_string();
    with_com(move || {
        if let Some(aumid) = target.strip_prefix(super::app_search::APPS_FOLDER_PREFIX) {
            known_folder_exe(aumid)
        } else if is_shortcut(&target) {
            resolve_shortcut(Path::new(&target))
        } else if target.to_ascii_lowercase().ends_with(".exe") {
            Some(target)
        } else {
            None
        }
    })
    .flatten()
}

struct PinnedShortcut {
    path: String,
    name: String,
    target: Option<String>,
}

/// Successful icon extractions only — failures are retried on the next request. Bounded: a long
/// session sees many short-lived windows, and each PNG data URL is several KB.
pub const ICON_CACHE_CAPACITY: usize = 64;
static ICON_CACHE: Lazy<Mutex<LruCache<String>>> = Lazy::new(|| Mutex::new(LruCache::new(ICON_CACHE_CAPACITY)));
static PINNED_CACHE: Lazy<Mutex<Option<(Instant, Vec<(String, String, Option<String>)>)>>> =
    Lazy::new(|| Mutex::new(None));

type StaJob = Box<dyn FnOnce() + Send>;

/// Dedicated single-threaded-apartment worker. Shell APIs (SHGetFileInfoW, IShellLinkW) require
/// an STA; Tauri's blocking pool threads may already be MTA, where those calls fail.
static STA: Lazy<Mutex<std::sync::mpsc::Sender<StaJob>>> = Lazy::new(|| {
    let (tx, rx) = std::sync::mpsc::channel::<StaJob>();
    std::thread::Builder::new()
        .name("winglass-shell-sta".into())
        .spawn(move || {
            let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
            if hr.is_err() && hr != RPC_E_CHANGED_MODE {
                eprintln!("[winglass] shell STA init failed: {hr:?}");
            }
            for job in rx {
                job();
            }
            unsafe { CoUninitialize() };
        })
        .expect("spawn shell STA thread");
    Mutex::new(tx)
});

/// Run `f` on the shell STA thread and wait for its result.
pub(crate) fn with_com<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    let (tx, rx) = std::sync::mpsc::channel();
    let job: StaJob = Box::new(move || {
        let _ = tx.send(f());
    });
    STA.lock().send(job).ok()?;
    rx.recv_timeout(Duration::from_secs(10)).ok()
}

pub fn process_image_path(pid: u32) -> Option<String> {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = vec![0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, windows::core::PWSTR(buf.as_mut_ptr()), &mut len);
        let _ = CloseHandle(handle);
        ok.ok()?;
        Some(String::from_utf16_lossy(&buf[..len as usize]))
    }
}

pub fn window_pid(hwnd: HWND) -> u32 {
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    pid
}

pub fn window_title(hwnd: HWND) -> String {
    unsafe {
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 {
            return String::new();
        }
        let mut buf = vec![0u16; len as usize + 1];
        let copied = GetWindowTextW(hwnd, &mut buf);
        String::from_utf16_lossy(&buf[..copied.max(0) as usize])
    }
}

fn is_cloaked(hwnd: HWND) -> bool {
    let mut cloaked: u32 = 0;
    unsafe {
        DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &mut cloaked as *mut u32 as *mut _, std::mem::size_of::<u32>() as u32)
            .is_ok()
            && cloaked != 0
    }
}

/// Taskbar-eligible: visible, unowned (or WS_EX_APPWINDOW), not a tool window, not cloaked, titled.
fn is_taskbar_window(hwnd: HWND) -> bool {
    unsafe {
        if !IsWindowVisible(hwnd).as_bool() || is_cloaked(hwnd) {
            return false;
        }
        let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        if ex_style & WS_EX_TOOLWINDOW.0 != 0 {
            return false;
        }
        let owner = GetWindow(hwnd, GW_OWNER).unwrap_or_default();
        if !owner.is_invalid() && ex_style & WS_EX_APPWINDOW.0 == 0 {
            return false;
        }
        if ex_style & WS_EX_NOACTIVATE.0 != 0 && ex_style & WS_EX_APPWINDOW.0 == 0 {
            return false;
        }
        GetWindowTextLengthW(hwnd) > 0
    }
}

unsafe extern "system" fn enum_child_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let state = unsafe { &mut *(lparam.0 as *mut (u32, Option<u32>)) };
    let pid = window_pid(hwnd);
    if pid != state.0 {
        state.1 = Some(pid);
        return BOOL(0);
    }
    BOOL(1)
}

/// UWP apps are hosted by ApplicationFrameHost.exe; the real process owns a child CoreWindow.
fn resolve_uwp_pid(hwnd: HWND, host_pid: u32) -> Option<u32> {
    let mut state: (u32, Option<u32>) = (host_pid, None);
    unsafe {
        let _ = EnumChildWindows(Some(hwnd), Some(enum_child_proc), LPARAM(&mut state as *mut _ as isize));
    }
    state.1
}

/// Application User Model ID of a packaged process (None for classic desktop apps). Windows 8+.
fn process_aumid(pid: u32) -> Option<String> {
    use windows::Win32::Foundation::ERROR_INSUFFICIENT_BUFFER;
    use windows::Win32::Storage::Packaging::Appx::GetApplicationUserModelId;
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut len = 0u32;
        let first = GetApplicationUserModelId(handle, &mut len, None);
        let out = if first == ERROR_INSUFFICIENT_BUFFER && len > 0 {
            let mut buf = vec![0u16; len as usize];
            if GetApplicationUserModelId(handle, &mut len, Some(windows::core::PWSTR(buf.as_mut_ptr()))).is_ok() {
                Some(from_wide(&buf))
            } else {
                None
            }
        } else {
            None
        };
        let _ = CloseHandle(handle);
        out.filter(|s| !s.is_empty())
    }
}

unsafe extern "system" fn enum_windows_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let out = unsafe { &mut *(lparam.0 as *mut Vec<RawWindow>) };
    if !is_taskbar_window(hwnd) {
        return BOOL(1);
    }
    let pid = window_pid(hwnd);
    if pid == unsafe { GetCurrentProcessId() } {
        return BOOL(1);
    }
    let mut pid = pid;
    let mut exe = process_image_path(pid).unwrap_or_default();
    if exe.to_ascii_lowercase().ends_with("applicationframehost.exe") {
        if let Some(real_pid) = resolve_uwp_pid(hwnd, pid) {
            if let Some(real) = process_image_path(real_pid) {
                exe = real;
                pid = real_pid;
            }
        }
    }
    out.push(RawWindow { hwnd, title: window_title(hwnd), exe, aumid: process_aumid(pid), browser: None });
    BOOL(1)
}

pub(crate) fn enumerate_windows() -> Vec<RawWindow> {
    let mut out: Vec<RawWindow> = Vec::new();
    unsafe {
        let _ = EnumWindows(Some(enum_windows_proc), LPARAM(&mut out as *mut _ as isize));
    }
    for window in &mut out {
        if is_chrome(&window.exe) {
            let hwnd = window.hwnd.0 as isize;
            let exe = window.exe.clone();
            window.browser = with_com(move || browser_window(HWND(hwnd as *mut _), &exe)).flatten();
        }
    }
    out
}

fn is_chrome(exe: &str) -> bool {
    Path::new(exe).file_name().is_some_and(|name| name.eq_ignore_ascii_case("chrome.exe") || name.eq_ignore_ascii_case("chrome_proxy.exe"))
}

fn exe_identity(exe: &str) -> String {
    let path = Path::new(exe);
    if is_chrome(exe) {
        return path.with_file_name("chrome.exe").to_string_lossy().to_lowercase();
    }
    if path.file_name().is_some_and(|name| name.eq_ignore_ascii_case("Zalo.exe")) {
        if let Some(parent) = path.parent() {
            let version = parent.file_name().map(|name| name.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
            if version.strip_prefix("zalo-").is_some_and(|v| !v.is_empty() && v.bytes().all(|c| c.is_ascii_digit() || c == b'.')) {
                if let Some(root) = parent.parent() {
                    return root.join("Zalo.exe").to_string_lossy().to_lowercase();
                }
            }
        }
    }
    exe.to_lowercase()
}

fn command_args(command: &str) -> Vec<String> {
    use windows::Win32::Foundation::{HLOCAL, LocalFree};
    use windows::Win32::UI::Shell::CommandLineToArgvW;
    let command = wide(command);
    let mut count = 0;
    unsafe {
        let args = CommandLineToArgvW(PCWSTR(command.as_ptr()), &mut count);
        if args.is_null() {
            return Vec::new();
        }
        let out = std::slice::from_raw_parts(args, count as usize).iter().filter_map(|arg| arg.to_string().ok()).collect();
        let _ = LocalFree(Some(HLOCAL(args as *mut _)));
        out
    }
}

fn profile_from_args(args: &[String]) -> Option<BrowserProfile> {
    let flag = |name: &str| {
        args.iter().enumerate().find_map(|(i, arg)| {
            arg.strip_prefix(&format!("{name}=")).map(str::to_string)
                .or_else(|| (arg == name).then(|| args.get(i + 1).cloned()).flatten())
        })
    };
    let profile = BrowserProfile {
        directory: flag("--profile-directory")?,
        user_data_dir: flag("--user-data-dir"),
        app_id: flag("--app-id"),
    };
    profile.validate().ok()?;
    Some(profile)
}

pub fn target_browser_profile(target: &str) -> Option<BrowserProfile> {
    if !is_shortcut(target) {
        return None;
    }
    let target = target.to_string();
    with_com(move || unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        let persist: IPersistFile = windows::core::Interface::cast(&link).ok()?;
        let path = wide(&target);
        persist.Load(PCWSTR(path.as_ptr()), STGM_READ).ok()?;
        let mut exe = vec![0u16; 1024];
        link.GetPath(&mut exe, std::ptr::null_mut(), 0).ok()?;
        if !is_chrome(&from_wide(&exe)) {
            return None;
        }
        let mut args = vec![0u16; 32768];
        link.GetArguments(&mut args).ok()?;
        profile_from_args(&command_args(&format!("chrome.exe {}", from_wide(&args))))
    }).flatten()
}

fn shell_property(store: &windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore, pid: u32) -> Option<String> {
    use windows::Win32::Foundation::PROPERTYKEY;
    use windows::Win32::System::Com::{CoTaskMemFree, StructuredStorage::{PropVariantClear, PropVariantToStringAlloc}};
    let key = PROPERTYKEY { fmtid: windows::core::GUID::from_u128(0x9f4c2855_9f79_4b39_a8d0_e1d42de1d5f3), pid };
    unsafe {
        let mut value = store.GetValue(&key).ok()?;
        let text = PropVariantToStringAlloc(&value).ok().and_then(|ptr| {
            let text = ptr.to_string().ok();
            CoTaskMemFree(Some(ptr.0 as *const _));
            text
        });
        let _ = PropVariantClear(&mut value);
        text.filter(|text| !text.is_empty())
    }
}

fn browser_window(hwnd: HWND, exe: &str) -> Option<BrowserWindow> {
    use windows::Win32::UI::Shell::PropertiesSystem::{IPropertyStore, SHGetPropertyStoreForWindow};
    let store: IPropertyStore = unsafe { SHGetPropertyStoreForWindow(hwnd) }.ok()?;
    let args = command_args(&shell_property(&store, 2)?);
    if !args.first().is_some_and(|target| exe_identity(target) == exe_identity(exe)) {
        return None;
    }
    let icon = shell_property(&store, 3).and_then(|resource| {
        let path = resource.rsplit_once(',').map(|(path, _)| path).unwrap_or(&resource).trim_matches('"');
        Path::new(path).is_file().then(|| path.to_string())
    });
    Some(BrowserWindow { profile: profile_from_args(&args)?, name: shell_property(&store, 4), icon })
}

fn pinned_dir() -> Option<PathBuf> {
    // APPDATA may point at an isolated WinGlass profile, not the Windows taskbar's shortcuts.
    super::app_search::known_folder(&windows::Win32::UI::Shell::FOLDERID_UserPinned).map(|dir| dir.join("TaskBar"))
}

pub(crate) fn resolve_shortcut(path: &Path) -> Option<String> {
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        let persist: IPersistFile = windows::core::Interface::cast(&link).ok()?;
        let wpath = wide(&path.to_string_lossy());
        persist.Load(PCWSTR(wpath.as_ptr()), STGM_READ).ok()?;
        let mut buf = vec![0u16; 1024];
        link.GetPath(&mut buf, std::ptr::null_mut(), 0).ok()?;
        let target = from_wide(&buf);
        if target.is_empty() { None } else { Some(target) }
    }
}

fn pinned_shortcuts() -> Vec<PinnedShortcut> {
    {
        let cache = PINNED_CACHE.lock();
        if let Some((at, items)) = cache.as_ref() {
            if at.elapsed() < Duration::from_secs(30) {
                return items
                    .iter()
                    .map(|(p, n, t)| PinnedShortcut { path: p.clone(), name: n.clone(), target: t.clone() })
                    .collect();
            }
        }
    }
    let mut items: Vec<(String, String, Option<String>)> = Vec::new();
    if let Some(dir) = pinned_dir() {
        if let Ok(entries) = std::fs::read_dir(dir) {
            let mut paths: Vec<PathBuf> = entries
                .filter_map(|e| e.ok().map(|e| e.path()))
                .filter(|p| p.extension().map(|x| x.eq_ignore_ascii_case("lnk")).unwrap_or(false))
                .collect();
            paths.sort();
            let resolved = with_com(move || {
                paths
                    .into_iter()
                    .map(|path| {
                        let name = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
                        let target = resolve_shortcut(&path);
                        (path.to_string_lossy().to_string(), name, target)
                    })
                    .collect::<Vec<_>>()
            });
            items = resolved.unwrap_or_default();
        }
    }
    *PINNED_CACHE.lock() = Some((Instant::now(), items.clone()));
    items.into_iter().map(|(path, name, target)| PinnedShortcut { path, name, target }).collect()
}

pub(crate) fn display_name(exe: &str, fallback_title: &str) -> String {
    Path::new(exe)
        .file_stem()
        .map(|s| {
            let mut name = s.to_string_lossy().to_string();
            if let Some(first) = name.get_mut(0..1) {
                first.make_ascii_uppercase();
            }
            name
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| fallback_title.to_string())
}

static FRIENDLY_CACHE: Lazy<Mutex<LruCache<String>>> = Lazy::new(|| Mutex::new(LruCache::new(ICON_CACHE_CAPACITY)));

/// The executable's own product name (version-info `FileDescription`, e.g. "Google Chrome"), falling
/// back to the capitalized file stem. Cached in a bounded LRU.
pub fn friendly_name(exe: &str) -> String {
    if let Some(hit) = FRIENDLY_CACHE.lock().get(exe) {
        return hit;
    }
    let name = version_description(exe).unwrap_or_else(|| display_name(exe, ""));
    FRIENDLY_CACHE.lock().insert(exe.to_string(), name.clone());
    name
}

fn version_description(exe: &str) -> Option<String> {
    use windows::Win32::Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW};
    if exe.is_empty() {
        return None;
    }
    let wexe = wide(exe);
    unsafe {
        let size = GetFileVersionInfoSizeW(PCWSTR(wexe.as_ptr()), None);
        if size == 0 {
            return None;
        }
        let mut data = vec![0u8; size as usize];
        GetFileVersionInfoW(PCWSTR(wexe.as_ptr()), None, size, data.as_mut_ptr() as *mut _).ok()?;
        // First language/codepage pair, then that block's FileDescription.
        let mut ptr: *mut core::ffi::c_void = std::ptr::null_mut();
        let mut len = 0u32;
        let translation = wide(r"\VarFileInfo\Translation");
        let mut pairs: Vec<(u16, u16)> = Vec::new();
        if VerQueryValueW(data.as_ptr() as *const _, PCWSTR(translation.as_ptr()), &mut ptr, &mut len).as_bool() && len >= 4 {
            let words = std::slice::from_raw_parts(ptr as *const u16, (len / 2) as usize);
            pairs.extend(words.chunks_exact(2).map(|w| (w[0], w[1])));
        }
        pairs.extend([(0x0409, 0x04B0), (0x0409, 0x04E4), (0x040C, 0x04B0)]);
        for (lang, cp) in pairs {
            let key = wide(&format!(r"\StringFileInfo\{lang:04x}{cp:04x}\FileDescription"));
            if VerQueryValueW(data.as_ptr() as *const _, PCWSTR(key.as_ptr()), &mut ptr, &mut len).as_bool() && len > 1 {
                let text = from_wide(std::slice::from_raw_parts(ptr as *const u16, len as usize)).trim().to_string();
                if !text.is_empty() {
                    return Some(text);
                }
            }
        }
    }
    None
}

/// Pinned shortcuts first (with any matching running windows), then unpinned running apps grouped by exe.
/// Sorts `groups` by first appearance: closed apps leave `order`, new ones join at the end.
fn stable_order<T>(order: &mut Vec<String>, groups: &mut [(String, T)]) {
    order.retain(|k| groups.iter().any(|(g, _)| g == k));
    for (k, _) in groups.iter() {
        if !order.contains(k) {
            order.push(k.clone());
        }
    }
    groups.sort_by_key(|(k, _)| order.iter().position(|o| o == k));
}

#[cfg(test)]
mod order_tests {
    use super::stable_order;

    fn keys(g: &[(String, ())]) -> Vec<&str> {
        g.iter().map(|(k, _)| k.as_str()).collect()
    }

    #[test]
    fn focus_never_reorders_and_new_apps_append() {
        let mut order = Vec::new();
        let mut g: Vec<(String, ())> = vec![("a".into(), ()), ("b".into(), ())];
        stable_order(&mut order, &mut g);
        assert_eq!(keys(&g), ["a", "b"]);
        // b focused -> first in z-order; c launched.
        let mut g: Vec<(String, ())> = vec![("c".into(), ()), ("b".into(), ()), ("a".into(), ())];
        stable_order(&mut order, &mut g);
        assert_eq!(keys(&g), ["a", "b", "c"]);
        // a closed and reopened -> goes to the end.
        let mut g: Vec<(String, ())> = vec![("b".into(), ()), ("c".into(), ())];
        stable_order(&mut order, &mut g);
        let mut g: Vec<(String, ())> = vec![("a".into(), ()), ("c".into(), ()), ("b".into(), ())];
        stable_order(&mut order, &mut g);
        assert_eq!(keys(&g), ["b", "c", "a"]);
    }
}

fn pin_matches(pin: &Pin, window: &RawWindow) -> bool {
    if !pin.exe.as_ref().is_some_and(|exe| exe_identity(exe) == exe_identity(&window.exe)) {
        return false;
    }
    if is_chrome(&window.exe) {
        return matches!((&pin.browser_profile, &window.browser), (Some(pin), Some(window)) if pin.key() == window.profile.key());
    }
    true
}

fn window_key(window: &RawWindow) -> String {
    let exe = exe_identity(&window.exe);
    if is_chrome(&window.exe) {
        return format!("{exe}#chrome:{}", window.browser.as_ref().map(|b| b.profile.key()).unwrap_or_default());
    }
    if exe.is_empty() { format!("hwnd:{}", window.hwnd.0 as i64) } else { exe }
}

pub fn list_apps() -> Vec<AppEntry> {
    let raw = enumerate_windows();
    let tracked = sentinel::last_external_foreground();
    let foreground = unsafe { GetForegroundWindow() };
    let fg_raw = if window_pid(foreground) == unsafe { GetCurrentProcessId() } { tracked } else { foreground.0 as isize };
    group_apps(&raw, pins(), fg_raw, &mut LAUNCH_ORDER.lock())
}

fn group_apps(raw: &[RawWindow], pins: Vec<Pin>, fg_raw: isize, order: &mut Vec<String>) -> Vec<AppEntry> {
    let to_window = |w: &RawWindow| AppWindow {
        hwnd: w.hwnd.0 as i64,
        title: w.title.clone(),
        is_minimized: unsafe { IsIconic(w.hwnd).as_bool() },
        is_active: w.hwnd.0 as isize == fg_raw,
    };

    let mut used = vec![false; raw.len()];
    let mut out = Vec::new();

    for pin in pins {
        let mut windows = Vec::new();
        for (i, w) in raw.iter().enumerate() {
            if !used[i] && pin_matches(&pin, w) {
                used[i] = true;
                windows.push(to_window(w));
            }
        }
        let is_active = windows.iter().any(|w| w.is_active);
        out.push(AppEntry {
            id: pin.id(),
            name: pin.name,
            exe_path: pin.exe,
            icon_key: pin.icon_key,
            pinned_path: Some(pin.target),
            browser_profile: pin.browser_profile,
            windows,
            is_active,
        });
    }

    let mut groups: Vec<(String, Vec<usize>)> = Vec::new();
    for (i, w) in raw.iter().enumerate() {
        if used[i] {
            continue;
        }
        let key = window_key(w);
        match groups.iter_mut().find(|(k, _)| *k == key) {
            Some((_, idx)) => idx.push(i),
            None => groups.push((key, vec![i])),
        }
    }
    stable_order(order, &mut groups);
    for (key, indices) in groups {
        let first = &raw[indices[0]];
        let windows: Vec<AppWindow> = indices.iter().map(|&i| to_window(&raw[i])).collect();
        let is_active = windows.iter().any(|w| w.is_active);
        out.push(AppEntry {
            id: key,
            name: first.browser.as_ref().and_then(|b| b.name.clone()).unwrap_or_else(|| display_name(&first.exe, &first.title)),
            exe_path: if first.exe.is_empty() { None } else { Some(first.exe.clone()) },
            icon_key: if let Some(browser) = &first.browser {
                browser.icon.clone().unwrap_or_else(|| format!("hwnd:{}", first.hwnd.0 as i64))
            } else {
                match (&first.aumid, first.exe.is_empty()) {
                    (Some(aumid), _) => format!("{}{aumid}", super::app_search::APPS_FOLDER_PREFIX),
                    (None, true) => format!("hwnd:{}", first.hwnd.0 as i64),
                    (None, false) => first.exe.clone(),
                }
            },
            browser_profile: first.browser.as_ref().map(|b| b.profile.clone()),
            pinned_path: None,
            windows,
            is_active,
        });
    }
    out
}

// ---------------------------------------------------------------------------------------------
// Icons
// ---------------------------------------------------------------------------------------------

struct DibCanvas {
    dc: windows::Win32::Graphics::Gdi::HDC,
    bitmap: HBITMAP,
    old: HGDIOBJ,
    bits: *mut u8,
    size: i32,
}

impl DibCanvas {
    unsafe fn new(size: i32) -> Option<DibCanvas> {
        unsafe {
            let screen = GetDC(None);
            let dc = CreateCompatibleDC(Some(screen));
            ReleaseDC(None, screen);
            let bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: size,
                    biHeight: -size,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
            let bitmap = match CreateDIBSection(Some(dc), &bmi, DIB_RGB_COLORS, &mut bits, None, 0) {
                Ok(b) => b,
                Err(_) => {
                    let _ = DeleteDC(dc);
                    return None;
                }
            };
            let old = SelectObject(dc, bitmap.into());
            std::ptr::write_bytes(bits as *mut u8, 0, (size * size * 4) as usize);
            Some(DibCanvas { dc, bitmap, old, bits: bits as *mut u8, size })
        }
    }

    fn pixels(&self) -> &[u8] {
        unsafe { std::slice::from_raw_parts(self.bits, (self.size * self.size * 4) as usize) }
    }
}

impl Drop for DibCanvas {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.dc, self.old);
            let _ = DeleteObject(self.bitmap.into());
            let _ = DeleteDC(self.dc);
        }
    }
}

/// Native icon size from GetIconInfo (falls back to 32).
fn icon_size(icon: HICON) -> i32 {
    unsafe {
        let mut info = ICONINFO::default();
        if GetIconInfo(icon, &mut info).is_err() {
            return 32;
        }
        let source = if !info.hbmColor.is_invalid() { info.hbmColor } else { info.hbmMask };
        let mut bm = BITMAP::default();
        let got = GetObjectW(source.into(), std::mem::size_of::<BITMAP>() as i32, Some(&mut bm as *mut _ as *mut _));
        let mut size = if got > 0 { bm.bmWidth } else { 32 };
        if info.hbmColor.is_invalid() {
            // Monochrome icon: mask holds AND + XOR halves stacked vertically.
            size = bm.bmWidth;
        }
        if !info.hbmColor.is_invalid() {
            let _ = DeleteObject(info.hbmColor.into());
        }
        if !info.hbmMask.is_invalid() {
            let _ = DeleteObject(info.hbmMask.into());
        }
        size.clamp(16, 256)
    }
}

/// Render an HICON into straight-alpha RGBA and encode as PNG.
pub fn hicon_to_png(icon: HICON) -> Option<Vec<u8>> {
    let size = icon_size(icon).min(64).max(32);
    unsafe {
        let color = DibCanvas::new(size)?;
        DrawIconEx(color.dc, 0, 0, icon, size, size, 0, None, DI_NORMAL).ok()?;
        let mut rgba = Vec::with_capacity((size * size * 4) as usize);
        let px = color.pixels();
        let has_alpha = px.chunks_exact(4).any(|p| p[3] != 0);

        let mask_pixels = if has_alpha {
            None
        } else {
            let mask = DibCanvas::new(size)?;
            DrawIconEx(mask.dc, 0, 0, icon, size, size, 0, None, DI_MASK).ok()?;
            Some(mask.pixels().to_vec())
        };

        for (i, p) in px.chunks_exact(4).enumerate() {
            let (b, g, r) = (p[0], p[1], p[2]);
            let a = match &mask_pixels {
                None => p[3],
                // Mask: black = opaque, white = transparent.
                Some(m) => if m[i * 4] == 0 { 255 } else { 0 },
            };
            if has_alpha && a > 0 && a < 255 {
                // DIB from DrawIconEx is premultiplied; un-premultiply for PNG.
                let un = |c: u8| ((c as u32 * 255 + a as u32 / 2) / a as u32).min(255) as u8;
                rgba.extend_from_slice(&[un(r), un(g), un(b), a]);
            } else {
                rgba.extend_from_slice(&[r, g, b, a]);
            }
        }

        let img = image::RgbaImage::from_raw(size as u32, size as u32, rgba)?;
        let mut png = Vec::new();
        img.write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).ok()?;
        Some(png)
    }
}

fn file_icon(path: &str) -> Option<HICON> {
    let wpath = wide(path);
    let mut info = SHFILEINFOW::default();
    let ok = unsafe {
        SHGetFileInfoW(
            PCWSTR(wpath.as_ptr()),
            FILE_ATTRIBUTE_NORMAL,
            Some(&mut info),
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON,
        )
    };
    if ok != 0 && !info.hIcon.is_invalid() { Some(info.hIcon) } else { None }
}

/// Icon of a shell namespace item that has no file path, e.g. `shell:AppsFolder\<AUMID>` for a
/// packaged (MSIX / Store) app. Must run on the STA thread.
fn shell_item_icon(parsing_name: &str) -> Option<HICON> {
    let wname = wide(parsing_name);
    unsafe {
        let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
        SHParseDisplayName(PCWSTR(wname.as_ptr()), None, &mut pidl, 0, None).ok()?;
        if pidl.is_null() {
            return None;
        }
        let icon = pidl_icon(pidl);
        ILFree(Some(pidl as *const ITEMIDLIST));
        icon
    }
}

unsafe fn pidl_icon(pidl: *const ITEMIDLIST) -> Option<HICON> {
    let mut info = SHFILEINFOW::default();
    let ok = unsafe {
        SHGetFileInfoW(
            PCWSTR(pidl as *const u16),
            FILE_ATTRIBUTE_NORMAL,
            Some(&mut info),
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_PIDL | SHGFI_ICON | SHGFI_LARGEICON,
        )
    };
    if ok != 0 && !info.hIcon.is_invalid() { Some(info.hIcon) } else { None }
}

/// The app's own icon for a `.lnk`, without Windows' shortcut-arrow overlay: the shortcut's custom
/// icon location if it has one, else the icon of the item it points to (an exe, File Explorer, a
/// packaged app's AppsFolder entry). Asking the shell for the `.lnk` itself is what adds the arrow.
/// Must run on the STA thread.
fn shortcut_target_icon(path: &str) -> Option<HICON> {
    use windows::Win32::System::Environment::ExpandEnvironmentStringsW;
    use windows::Win32::UI::Shell::SHDefExtractIconW;
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        let persist: IPersistFile = windows::core::Interface::cast(&link).ok()?;
        let wpath = wide(path);
        persist.Load(PCWSTR(wpath.as_ptr()), STGM_READ).ok()?;

        let mut raw = vec![0u16; 1024];
        let mut index = 0i32;
        if link.GetIconLocation(&mut raw, &mut index).is_ok() && raw[0] != 0 {
            let mut expanded = vec![0u16; 1024];
            let n = ExpandEnvironmentStringsW(PCWSTR(raw.as_ptr()), Some(&mut expanded));
            let file = if n > 0 && (n as usize) <= expanded.len() { expanded } else { raw };
            let mut icon = HICON::default();
            if SHDefExtractIconW(PCWSTR(file.as_ptr()), index, 0, Some(&mut icon), None, 64).is_ok() && !icon.is_invalid() {
                return Some(icon);
            }
        }

        let pidl = link.GetIDList().ok()?;
        if pidl.is_null() {
            return None;
        }
        let icon = pidl_icon(pidl);
        ILFree(Some(pidl as *const ITEMIDLIST));
        icon
    }
}

fn is_shortcut(path: &str) -> bool {
    Path::new(path).extension().is_some_and(|x| x.eq_ignore_ascii_case("lnk"))
}

fn window_icon(hwnd: HWND) -> Option<HICON> {
    unsafe {
        let mut result: usize = 0;
        SendMessageTimeoutW(hwnd, WM_GETICON, WPARAM(ICON_BIG as usize), LPARAM(0), SMTO_ABORTIFHUNG, 60, Some(&mut result));
        if result == 0 {
            result = GetClassLongPtrW(hwnd, GCLP_HICON);
        }
        if result == 0 { None } else { Some(HICON(result as *mut core::ffi::c_void)) }
    }
}

/// 64x64 PNG of a shell item (`shell:AppsFolder\<AUMID>`, an `.exe`) via IShellItemImageFactory:
/// packaged apps' real tile artwork instead of SHGetFileInfo's 32 px icon. Must run on the STA thread.
fn shell_image_png(parsing_name: &str) -> Option<Vec<u8>> {
    use windows::Win32::Foundation::SIZE;
    use windows::Win32::Graphics::Gdi::GetDIBits;
    use windows::Win32::System::Com::IBindCtx;
    use windows::Win32::UI::Shell::{IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_ICONONLY};
    let wname = wide(parsing_name);
    unsafe {
        let factory: IShellItemImageFactory = SHCreateItemFromParsingName(PCWSTR(wname.as_ptr()), None::<&IBindCtx>).ok()?;
        let bmp = factory.GetImage(SIZE { cx: 64, cy: 64 }, SIIGBF_ICONONLY).ok()?;
        let mut bm = BITMAP::default();
        let got = GetObjectW(bmp.into(), std::mem::size_of::<BITMAP>() as i32, Some(&mut bm as *mut _ as *mut _));
        let (w, h) = (bm.bmWidth, bm.bmHeight.abs());
        let mut px = vec![0u8; (w.max(0) * h * 4) as usize];
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h, // top-down
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let dc = GetDC(None);
        let lines = if got > 0 && w > 0 && h > 0 {
            GetDIBits(dc, bmp, 0, h as u32, Some(px.as_mut_ptr() as *mut _), &mut info, DIB_RGB_COLORS)
        } else {
            0
        };
        ReleaseDC(None, dc);
        let _ = DeleteObject(bmp.into());
        if lines == 0 {
            return None;
        }
        // Premultiplied BGRA -> straight RGBA.
        for p in px.chunks_exact_mut(4) {
            let a = p[3] as u32;
            let un = |c: u8| if a == 0 { 0 } else { ((c as u32 * 255 + a / 2) / a).min(255) as u8 };
            let (b, g, r) = (un(p[0]), un(p[1]), un(p[2]));
            p[0] = r;
            p[1] = g;
            p[2] = b;
        }
        let img = image::RgbaImage::from_raw(w as u32, h as u32, px)?;
        let mut png = Vec::new();
        img.write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).ok()?;
        Some(png)
    }
}

/// `%APPDATA%\winglass\icon_cache\<fnv64(key + mtime)>.png`: launcher icons survive restarts. A file
/// key includes its modification time, so a reinstalled app's new icon is picked up.
fn disk_icon_path(key: &str) -> Option<PathBuf> {
    let mtime = std::fs::metadata(key)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in key.to_ascii_lowercase().bytes().chain(mtime.to_le_bytes()) {
        hash = (hash ^ byte as u64).wrapping_mul(0x0100_0000_01b3);
    }
    let dir = crate::storage::db::data_dir().join("icon_cache");
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join(format!("{hash:016x}.png")))
}

/// Data URL for an icon key (file path, or `hwnd:<n>`), served from the bounded LRU cache.
pub fn icon_data_url(key: &str) -> Option<String> {
    if let Some(hit) = ICON_CACHE.lock().get(key) {
        return Some(hit);
    }
    let png = if let Some(raw) = key.strip_prefix("hwnd:") {
        raw.parse::<i64>().ok().and_then(|h| {
            // Window icons are owned by the window; never destroy them.
            window_icon(HWND(h as isize as *mut core::ffi::c_void)).and_then(hicon_to_png)
        })
    } else if let Some(bytes) = disk_icon_path(key).and_then(|p| std::fs::read(p).ok()) {
        Some(bytes)
    } else {
        let path = key.to_string();
        let png = with_com(move || {
            let packaged = path.starts_with(super::app_search::APPS_FOLDER_PREFIX);
            if packaged || path.to_ascii_lowercase().ends_with(".exe") {
                if let Some(png) = shell_image_png(&path) {
                    return Some(png);
                }
            }
            let icon = if packaged {
                shell_item_icon(&path)
            } else if is_shortcut(&path) {
                shortcut_target_icon(&path).or_else(|| file_icon(&path))
            } else {
                file_icon(&path)
            };
            icon.and_then(|icon| {
                let png = hicon_to_png(icon);
                unsafe {
                    let _ = DestroyIcon(icon);
                }
                png
            })
        })
        .flatten();
        if let (Some(bytes), Some(file)) = (&png, disk_icon_path(key)) {
            let _ = std::fs::write(file, bytes);
        }
        png
    };
    let url = png.map(|bytes| format!("data:image/png;base64,{}", STANDARD.encode(bytes)))?;
    ICON_CACHE.lock().insert(key.to_string(), url.clone());
    Some(url)
}

// ---------------------------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------------------------

/// Pointer down on a dock icon: when the click will minimize (the window is the foreground one),
/// the genie snapshot starts now instead of on release.
pub fn genie_prepare(hwnd_raw: i64) {
    let hwnd = HWND(hwnd_raw as isize as *mut core::ffi::c_void);
    if sentinel::last_external_foreground() == hwnd.0 as isize && unsafe { !IsIconic(hwnd).as_bool() } {
        super::genie::prepare(hwnd);
    }
}

/// Taskbar semantics: focused -> minimize, minimized -> restore + focus, background -> focus.
/// With `icon` (the dock icon's screen rect), minimize / restore run the genie animation.
pub fn activate_window(hwnd_raw: i64, icon: Option<[i32; 4]>) -> Result<(), String> {
    use windows::Win32::Foundation::RECT;
    let hwnd = HWND(hwnd_raw as isize as *mut core::ffi::c_void);
    let icon = icon.map(|[left, top, right, bottom]| RECT { left, top, right, bottom }).filter(|r| r.right > r.left && r.bottom > r.top);
    unsafe {
        if !IsWindowVisible(hwnd).as_bool() {
            return Err("window no longer exists".into());
        }
        let last_external = sentinel::last_external_foreground();
        if IsIconic(hwnd).as_bool() {
            let _ = AllowSetForegroundWindow(ASFW_ANY);
            match icon {
                Some(r) => super::genie::restore(hwnd, r, focus),
                None => {
                    super::genie::restore_window(hwnd);
                    focus(hwnd);
                }
            }
        } else if last_external == hwnd.0 as isize {
            match icon {
                Some(r) => super::genie::minimize(hwnd, r),
                None => super::genie::minimize_window(hwnd),
            }
        } else {
            focus(hwnd);
        }
    }
    Ok(())
}

pub fn focus(hwnd: HWND) {
    unsafe {
        if !SetForegroundWindow(hwnd).as_bool() {
            SwitchToThisWindow(hwnd, true);
        }
    }
}

/// Launcher / pinned-app click. Order: an existing window of the same executable is restored and
/// focused (single-instance apps: Task Manager, Discord, Steam…); a packaged app is activated by
/// AUMID; anything else goes through `ShellExecuteExW`, which runs `.lnk` targets and shows the UAC
/// prompt for elevated binaries (`taskmgr.exe`) instead of failing with ERROR_ELEVATION_REQUIRED.
/// `target` must already be validated by the caller (`commands::launch_app`).
pub fn launch(target: &str, profile: Option<BrowserProfile>) -> Result<(), String> {
    let target = target.to_string();
    on_launch_thread(move || launch_on_sta(&target, profile.as_ref()))
}

pub fn validate_browser_profile(target: &str, profile: Option<&BrowserProfile>) -> Result<(), String> {
    if let Some(profile) = profile {
        profile.validate()?;
        if !target_exe(target).as_deref().is_some_and(is_chrome) {
            return Err("profile target must be Chrome".into());
        }
    }
    Ok(())
}

fn browser_command(target: &str, profile: Option<&BrowserProfile>) -> Option<(String, Vec<String>)> {
    let exe = if is_shortcut(target) { resolve_shortcut(Path::new(target))? } else { target.to_string() };
    if !is_chrome(&exe) {
        return None;
    }
    let profile = profile.cloned().or_else(|| target_browser_profile(target));
    let mut args = profile.as_ref().map(BrowserProfile::args).unwrap_or_else(|| vec!["--profile-picker".into()]);
    if profile.as_ref().is_some_and(|p| p.app_id.is_none()) {
        args.push("--new-window".into());
    }
    Some((exe, args))
}

/// « Exécuter en tant qu'administrateur »: the `runas` verb (Windows shows its UAC prompt). Desktop
/// `.exe` / `.lnk` targets only, validated by the caller; packaged apps cannot be elevated this way.
pub fn launch_elevated(target: &str, profile: Option<BrowserProfile>) -> Result<(), String> {
    if target.starts_with(super::app_search::APPS_FOLDER_PREFIX) {
        return Err("Store apps cannot run as administrator".into());
    }
    let target = target.to_string();
    on_launch_thread(move || {
        unsafe {
            let _ = AllowSetForegroundWindow(ASFW_ANY);
        }
        if let Some((exe, args)) = browser_command(&target, profile.as_ref()) {
            return shell_exec("runas", &exe, Some(&quote_args(&args)), SW_SHOWNORMAL);
        }
        shell_exec("runas", &target, None, SW_SHOWNORMAL)
    })
}

/// Files dropped on a dock icon: open them with that app (macOS dock semantics). `target` and
/// `files` must already be validated by the caller (`commands::open_files_with`). Never surfaces an
/// existing window instead: single-instance apps get the paths through their own relaunch hand-off.
pub fn open_files_with(target: &str, files: Vec<String>, profile: Option<BrowserProfile>) -> Result<(), String> {
    let target = target.to_string();
    on_launch_thread(move || {
        unsafe {
            let _ = AllowSetForegroundWindow(ASFW_ANY);
        }
        if let Some(aumid) = target.strip_prefix(super::app_search::APPS_FOLDER_PREFIX) {
            if let Some(exe) = known_folder_exe(aumid) {
                return shell_open(&exe, Some(&quote_args(&files)));
            }
            return files.iter().try_for_each(|f| activate_packaged_for_file(aumid, f).map(drop).map_err(|e| format!("ActivateForFile failed ({e})")));
        }
        if let Some((exe, mut args)) = browser_command(&target, profile.as_ref()) {
            args.retain(|arg| arg != "--profile-picker");
            args.extend(files);
            return shell_open(&exe, Some(&quote_args(&args)));
        }
        let exe = if is_shortcut(&target) { resolve_shortcut(Path::new(&target)).ok_or("shortcut has no target")? } else { target.clone() };
        shell_open(&exe, Some(&quote_args(&files)))
    })
}

fn quote_args(args: &[String]) -> String {
    args.iter().map(|arg| {
        let mut quoted = String::from("\"");
        let mut slashes = 0;
        for c in arg.chars() {
            if c == '\\' {
                slashes += 1;
            } else {
                quoted.extend(std::iter::repeat_n('\\', slashes * if c == '"' { 2 } else { 1 }));
                slashes = 0;
                if c == '"' { quoted.push('\\'); }
                quoted.push(c);
            }
        }
        quoted.extend(std::iter::repeat_n('\\', slashes * 2));
        quoted.push('"');
        quoted
    }).collect::<Vec<_>>().join(" ")
}

fn activate_packaged_for_file(aumid: &str, file: &str) -> windows::core::Result<u32> {
    use windows::Win32::System::Com::CLSCTX_LOCAL_SERVER;
    use windows::Win32::UI::Shell::{
        ApplicationActivationManager, IApplicationActivationManager, IShellItem, SHCreateItemFromParsingName,
        SHCreateShellItemArrayFromShellItem,
    };
    let id = wide(aumid);
    let path = wide(file);
    let verb = wide("open");
    unsafe {
        let item: IShellItem = SHCreateItemFromParsingName(PCWSTR(path.as_ptr()), None)?;
        let items: windows::Win32::UI::Shell::IShellItemArray = SHCreateShellItemArrayFromShellItem(&item)?;
        let manager: IApplicationActivationManager = CoCreateInstance(&ApplicationActivationManager, None, CLSCTX_LOCAL_SERVER)?;
        manager.ActivateForFile(PCWSTR(id.as_ptr()), &items, PCWSTR(verb.as_ptr()))
    }
}

fn on_launch_thread(job: impl FnOnce() -> Result<(), String> + Send + 'static) -> Result<(), String> {
    use std::sync::mpsc::{RecvTimeoutError, sync_channel};
    let (tx, rx) = sync_channel(1);
    // Own STA thread: ShellExecute wants an STA, and a UAC prompt can hold the call for as long as
    // the user takes (the shared shell STA would time out and block icon extraction meanwhile).
    std::thread::Builder::new()
        .name("winglass-launch".into())
        .spawn(move || {
            let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
            let out = job();
            if hr.is_ok() {
                unsafe { CoUninitialize() };
            }
            let _ = tx.send(out);
        })
        .map_err(|e| e.to_string())?;
    // A hung shell verb or a broken Store activation never holds the caller: after the timeout the
    // thread is left to finish (or wait on a UAC prompt) on its own and cleans up after itself.
    match rx.recv_timeout(LAUNCH_TIMEOUT) {
        Ok(out) => out,
        Err(RecvTimeoutError::Timeout) => Err("The app did not answer within 3 s (it may still open).".into()),
        Err(RecvTimeoutError::Disconnected) => Err("launch thread panicked".into()),
    }
}

const LAUNCH_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);

fn launch_on_sta(target: &str, profile: Option<&BrowserProfile>) -> Result<(), String> {
    // The click on the dock was the last input, so this process may set the foreground: pass that
    // right on. The dock is never activated, and a consent prompt or window requested from the
    // background only flashes a button on the (hidden) taskbar — the "nothing happens" launch bug.
    unsafe {
        let _ = AllowSetForegroundWindow(ASFW_ANY);
    }
    if let Some((exe, args)) = browser_command(target, profile) {
        return shell_open(&exe, Some(&quote_args(&args)));
    }
    if let Some(aumid) = target.strip_prefix(super::app_search::APPS_FOLDER_PREFIX) {
        // Desktop apps listed by path (`{FOLDERID}\Taskmgr.exe`) are plain executables.
        if let Some(exe) = known_folder_exe(aumid) {
            return if surface_existing(&exe) { Ok(()) } else { shell_open(&exe, None) };
        }
        if activate_packaged(aumid).is_ok() {
            return Ok(());
        }
        return shell_open("explorer.exe", Some(target));
    }
    let exe = if is_shortcut(target) {
        resolve_shortcut(Path::new(target))
    } else if target.to_ascii_lowercase().ends_with(".exe") {
        Some(target.to_string())
    } else {
        None
    };
    if exe.as_deref().is_some_and(surface_existing) {
        return Ok(());
    }
    shell_open(target, None)
}

/// `{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\Taskmgr.exe` -> `C:\Windows\System32\Taskmgr.exe`.
fn known_folder_exe(aumid: &str) -> Option<String> {
    use windows::Win32::UI::Shell::{KF_FLAG_DEFAULT, SHGetKnownFolderPath};
    let (guid, rest) = aumid.strip_prefix('{')?.split_once("}\\")?;
    let id = windows::core::GUID::try_from(guid).ok()?;
    let base = unsafe {
        let p = SHGetKnownFolderPath(&id, KF_FLAG_DEFAULT, None).ok()?;
        let s = p.to_string().ok();
        windows::Win32::System::Com::CoTaskMemFree(Some(p.0 as *const core::ffi::c_void));
        s?
    };
    let exe = Path::new(&base).join(rest);
    let is_exe = exe.extension().is_some_and(|x| x.eq_ignore_ascii_case("exe"));
    (is_exe && exe.exists()).then(|| exe.to_string_lossy().into_owned())
}

/// MSIX / Store app by AUMID (also brings a running instance to the front).
fn activate_packaged(aumid: &str) -> windows::core::Result<u32> {
    use windows::Win32::System::Com::CLSCTX_LOCAL_SERVER;
    use windows::Win32::UI::Shell::{AO_NONE, ApplicationActivationManager, IApplicationActivationManager};
    let id = wide(aumid);
    unsafe {
        let manager: IApplicationActivationManager = CoCreateInstance(&ApplicationActivationManager, None, CLSCTX_LOCAL_SERVER)?;
        manager.ActivateApplication(PCWSTR(id.as_ptr()), PCWSTR::null(), AO_NONE)
    }
}

/// Restore + focus a visible top-level window whose process is `exe`. False when there is none, or
/// when Windows refused to restore it (an elevated window): the caller then relaunches, and the
/// app's own single-instance logic surfaces it.
fn surface_existing(exe: &str) -> bool {
    // Every folder window is explorer.exe: "open File Explorer" must not just focus one of them.
    if Path::new(exe).file_name().is_some_and(|n| n.eq_ignore_ascii_case("explorer.exe")) {
        return false;
    }
    let Some(window) = enumerate_windows().into_iter().find(|w| exe_identity(&w.exe) == exe_identity(exe)) else {
        return false;
    };
    unsafe {
        if IsIconic(window.hwnd).as_bool() {
            let _ = ShowWindow(window.hwnd, SW_RESTORE);
            if IsIconic(window.hwnd).as_bool() {
                return false;
            }
        }
    }
    focus(window.hwnd);
    true
}

pub fn shell_open(target: &str, args: Option<&str>) -> Result<(), String> {
    shell_exec("open", target, args, SW_SHOWNORMAL)
}

/// Win+X style launch on its own STA thread (same reasons as `launch`): `verb` is "open" or
/// "runas" (UAC prompt), `show` is SW_HIDE for console tools such as shutdown.exe.
pub fn shell_exec_sta(verb: &'static str, target: &'static str, args: Option<&'static str>, show: SHOW_WINDOW_CMD) -> Result<(), String> {
    std::thread::Builder::new()
        .name("winglass-winx".into())
        .spawn(move || {
            unsafe {
                let _ = AllowSetForegroundWindow(ASFW_ANY);
            }
            let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
            let out = shell_exec(verb, target, args, show);
            if hr.is_ok() {
                unsafe { CoUninitialize() };
            }
            out
        })
        .map_err(|e| e.to_string())?
        .join()
        .map_err(|_| "launch thread panicked".to_string())?
}

fn shell_exec(verb: &str, target: &str, args: Option<&str>, show: SHOW_WINDOW_CMD) -> Result<(), String> {
    let wverb = wide(verb);
    let wtarget = wide(target);
    let wargs = args.map(wide);
    // FLAG_NO_UI: a missing target returns an error instead of a modal "Windows cannot find…" box that
    // stays hidden behind the (hidden) taskbar and pins this thread. The UAC prompt still shows.
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC,
        lpVerb: PCWSTR(wverb.as_ptr()),
        lpFile: PCWSTR(wtarget.as_ptr()),
        lpParameters: wargs.as_ref().map(|a| PCWSTR(a.as_ptr())).unwrap_or(PCWSTR::null()),
        nShow: show.0,
        ..Default::default()
    };
    unsafe { ShellExecuteExW(&mut info) }.map_err(|e| format!("ShellExecuteExW failed ({e})"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(directory: &str) -> BrowserProfile {
        BrowserProfile { directory: directory.into(), user_data_dir: None, app_id: None }
    }

    fn pin(exe: &str, profile: Option<BrowserProfile>) -> Pin {
        Pin { target: exe.into(), exe: Some(exe.into()), name: "App".into(), icon_key: exe.into(), browser_profile: profile }
    }

    fn window(exe: &str, hwnd: isize, profile: Option<BrowserProfile>) -> RawWindow {
        RawWindow {
            hwnd: HWND(hwnd as *mut _), title: "Window".into(), exe: exe.into(), aumid: None,
            browser: profile.map(|profile| BrowserWindow { profile, name: None, icon: None }),
        }
    }

    #[test]
    fn chrome_profiles_keep_main_launcher_and_group_only_their_own_windows() {
        let exe = r"C:\Chrome\chrome.exe";
        let raw = vec![window(exe, 1, Some(profile("Default"))), window(exe, 2, Some(profile("Profile 5"))), window(exe, 3, Some(profile("Default")))];
        let apps = group_apps(&raw, vec![pin(exe, None)], 2, &mut Vec::new());
        assert_eq!(apps.len(), 3);
        assert!(apps[0].windows.is_empty());
        assert_eq!(apps[1].windows.iter().map(|w| w.hwnd).collect::<Vec<_>>(), [1, 3]);
        assert_eq!(apps[2].windows[0].hwnd, 2);
        assert!(!apps[0].is_active && !apps[1].is_active && apps[2].is_active);
        let ids: std::collections::HashSet<_> = apps.iter().map(|a| &a.id).collect();
        assert_eq!(ids.len(), apps.len());
    }

    #[test]
    fn chrome_profile_pins_have_distinct_ids_and_survive_without_windows() {
        let exe = r"C:\Chrome\chrome.exe";
        let main = pin(exe, None);
        let first = pin(exe, Some(profile("Default")));
        let second = pin(exe, Some(profile("Profile 5")));
        assert!(!main.same_app(&first));
        assert!(!first.same_app(&second));
        assert_ne!(first.id(), second.id());
        assert!(first.same_app(&pin(r"c:\chrome\CHROME.EXE", Some(profile("default")))));
        let raw = vec![window(exe, 1, Some(profile("Profile 5")))];
        let apps = group_apps(&raw, vec![main, first, second], 1, &mut Vec::new());
        assert_eq!(apps.len(), 3);
        assert!(apps[0].windows.is_empty() && apps[1].windows.is_empty());
        assert_eq!(apps[2].windows.len(), 1);
    }

    #[test]
    fn chrome_pwas_and_user_data_roots_stay_separate() {
        let exe = r"C:\Chrome\chrome.exe";
        let normal = profile("Default");
        let mut pwa = normal.clone();
        pwa.app_id = Some("abcdefghijklmnopabcdefghijklmnop".into());
        let mut custom = normal.clone();
        custom.user_data_dir = Some(r"C:\Other Data".into());
        let raw = vec![window(exe, 1, Some(normal)), window(exe, 2, Some(pwa.clone())), window(exe, 3, Some(custom))];
        let apps = group_apps(&raw, vec![pin(r"C:\Chrome\chrome_proxy.exe", Some(pwa))], 1, &mut Vec::new());
        assert_eq!(apps.len(), 3);
        assert_eq!(apps[0].windows[0].hwnd, 2);
        assert!(apps.iter().all(|a| a.windows.len() == 1));
    }

    #[test]
    fn zalo_launcher_and_versioned_process_share_a_single_entry() {
        let launcher = r"C:\Apps\Zalo\Zalo.exe";
        let current = r"C:\Apps\Zalo\Zalo-26.11.20\Zalo.exe";
        let previous = r"C:\Apps\Zalo\Zalo-26.10.1\Zalo.exe";
        assert!(pin(launcher, None).same_app(&pin(current, None)));
        let raw = vec![window(current, 1, None), window(previous, 2, None)];
        let apps = group_apps(&raw, vec![pin(launcher, None)], 1, &mut Vec::new());
        assert_eq!(apps.len(), 1);
        assert_eq!(apps[0].windows.len(), 2);
        assert_eq!(group_apps(&raw, vec![], 1, &mut Vec::new()).len(), 1);
        assert_ne!(exe_identity(current), exe_identity(r"D:\Other\Zalo\Zalo.exe"));
        assert_ne!(exe_identity(current), exe_identity(r"C:\Apps\Zalo\Zalo-26.11.20\plugins\ZaloCall.exe"));
    }

    #[test]
    fn chrome_launches_picker_or_the_selected_profile_not_an_arbitrary_window() {
        let exe = r"C:\Chrome\chrome.exe";
        assert_eq!(browser_command(exe, None).unwrap().1, ["--profile-picker"]);
        assert_eq!(browser_command(exe, Some(&profile("Profile 5"))).unwrap().1, ["--profile-directory=Profile 5", "--new-window"]);
        assert!(browser_command(r"C:\Apps\Zalo.exe", None).is_none());
    }

    #[test]
    fn chrome_profile_arguments_round_trip_with_spaces_and_trailing_backslashes() {
        let args = vec!["chrome.exe".into(), "--profile-directory=Profile 5".into(), "--user-data-dir=C:\\Browser Data\\".into(), "a\"b".into()];
        assert_eq!(command_args(&quote_args(&args)), args);
        let parsed = profile_from_args(&args).unwrap();
        assert_eq!(parsed.directory, "Profile 5");
        assert_eq!(parsed.user_data_dir.as_deref(), Some("C:\\Browser Data\\"));
        assert!(profile("../Other").validate().is_err());
        assert!(BrowserProfile { user_data_dir: Some(r"\\server\share".into()), ..profile("Default") }.validate().is_err());
    }

    #[test]
    fn old_saved_pins_load_without_browser_metadata() {
        let pin: Pin = serde_json::from_str(r#"{"target":"chrome.exe","name":"Chrome","iconKey":"chrome.exe","exe":"chrome.exe"}"#).unwrap();
        assert!(pin.browser_profile.is_none());
        assert_eq!(pin.id(), "chrome.exe");
    }

    #[test]
    #[ignore]
    fn live_dock_browser_and_zalo_identity() {
        let apps = list_apps();
        let chrome: Vec<_> = apps.iter().filter(|a| a.exe_path.as_deref().is_some_and(is_chrome)).collect();
        assert!(chrome.iter().any(|a| a.pinned_path.is_some() && a.browser_profile.is_none() && a.windows.is_empty()), "no main Chrome launcher");
        assert!(chrome.iter().any(|a| a.browser_profile.is_some() && !a.windows.is_empty()), "no running Chrome profile");
        let zalo: Vec<_> = apps.iter().filter(|a| a.exe_path.as_ref().is_some_and(|exe| exe_identity(exe).ends_with(r"\zalo.exe"))).collect();
        assert_eq!(zalo.len(), 1, "Zalo should appear once");
        assert!(!zalo[0].windows.is_empty());
        println!("Chrome: {} entries; Zalo: {} entry, {} windows", chrome.len(), zalo.len(), zalo[0].windows.len());
        for app in chrome.iter().filter(|a| a.browser_profile.is_some()) {
            assert!(icon_data_url(&app.icon_key).is_some(), "Chrome profile icon unavailable");
        }
    }

    #[test]
    fn taskbar_pins_ignore_isolated_appdata() {
        const CHILD: &str = "WINGLASS_TEST_PINNED_PROFILE";
        if std::env::var_os(CHILD).is_some() {
            let expected = super::super::app_search::known_folder(&windows::Win32::UI::Shell::FOLDERID_UserPinned)
                .expect("Windows pinned folder")
                .join("TaskBar");
            assert_eq!(pinned_dir().expect("taskbar pin folder"), expected);
            return;
        }
        let output = std::process::Command::new(std::env::current_exe().expect("test executable"))
            .args(["--exact", "win32::apps_enum::tests::taskbar_pins_ignore_isolated_appdata"])
            .env("APPDATA", std::env::temp_dir().join("winglass-isolated-pins-test"))
            .env(CHILD, "1")
            .output()
            .expect("isolated profile test process");
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(output.status.success(), "{stdout}\n{}", String::from_utf8_lossy(&output.stderr));
        assert!(stdout.contains("1 passed"), "{stdout}");
    }

    #[test]
    fn path_style_aumids_resolve_to_their_exe() {
        // FOLDERID_System, as the AppsFolder lists Task Manager.
        let exe = known_folder_exe(r"{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\Taskmgr.exe").expect("taskmgr resolves");
        assert!(exe.to_ascii_lowercase().ends_with(r"\system32\taskmgr.exe"), "{exe}");
        assert_eq!(known_folder_exe("Microsoft.WindowsCalculator_8wekyb3d8bbwe!App"), None);
        assert_eq!(known_folder_exe(r"{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\drivers"), None);
    }
}

#[cfg(test)]
mod aumid_tests {
    /// Hand check: open Calculator / Photos first. `cargo test --lib live_packaged_aumid -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn live_packaged_aumid() {
        let wins = super::enumerate_windows();
        for w in &wins {
            println!("{:<40} {:?}", w.exe.rsplit('\\').next().unwrap_or(""), w.aumid);
        }
        assert!(wins.iter().any(|w| w.aumid.is_some()), "no packaged window open");
    }

    #[test]
    fn desktop_process_has_no_aumid() {
        assert_eq!(super::process_aumid(std::process::id()), None);
    }
}
