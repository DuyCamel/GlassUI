//! Hidden top-level "sentinel" window running its own message loop.
//!
//! It owns everything that must react even when the webviews are wedged:
//! * global emergency hotkey Ctrl+Alt+Shift+R (RegisterHotKey)
//! * WM_QUERYENDSESSION / WM_ENDSESSION (logoff / shutdown) -> restore taskbar
//! * "TaskbarCreated" broadcast (Explorer restart) -> re-apply taskbar mode
//! * EVENT_SYSTEM_FOREGROUND WinEvent hook -> last external foreground window

use std::cell::RefCell;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU32, Ordering};

use once_cell::sync::OnceCell;
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Accessibility::{HWINEVENTHOOK, SetWinEventHook, UnhookWinEvent};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT, RegisterHotKey, UnregisterHotKey,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, EVENT_SYSTEM_FOREGROUND, GetMessageW,
    MSG, RegisterClassW, RegisterWindowMessageW, TranslateMessage, WINEVENT_OUTOFCONTEXT,
    WM_ENDSESSION, WM_HOTKEY, WM_QUERYENDSESSION, WNDCLASSW,
    WM_CLOSE, WS_EX_TOOLWINDOW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TRANSPARENT, WS_POPUP, LWA_ALPHA,
    SetLayeredWindowAttributes, ShowWindow, SW_SHOWNOACTIVATE, DestroyWindow, PostThreadMessageW, WM_QUIT, WM_DEVICECHANGE,
    DEVICE_NOTIFY_WINDOW_HANDLE, PBT_POWERSETTINGCHANGE, WM_POWERBROADCAST,
    KillTimer, SetTimer, WM_TIMER, WM_SETTINGCHANGE, WM_THEMECHANGED, WM_DWMCOLORIZATIONCOLORCHANGED, WM_SYSCOLORCHANGE,
    EVENT_OBJECT_DESTROY, EVENT_OBJECT_REORDER, EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_CLOAKED, EVENT_OBJECT_UNCLOAKED,
    EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MINIMIZEEND, EVENT_SYSTEM_MOVESIZEEND, EVENT_SYSTEM_DESKTOPSWITCH,
    GWL_STYLE, GetWindowLongPtrW, GetWindowThreadProcessId, PostMessageW, WS_CHILD,
    PBT_APMPOWERSTATUSCHANGE, PBT_APMSUSPEND, PBT_APMRESUMEAUTOMATIC, PBT_APMRESUMESUSPEND,
    WM_DISPLAYCHANGE, WM_WTSSESSION_CHANGE, WM_APP,
};
use windows::Win32::Foundation::HANDLE;
use windows::Win32::System::Power::{POWERBROADCAST_SETTING, RegisterPowerSettingNotification, UnregisterPowerSettingNotification};
use windows::Win32::System::RemoteDesktop::{
    NOTIFY_FOR_THIS_SESSION, WTSRegisterSessionNotification, WTSUnRegisterSessionNotification,
    WTSQuerySessionInformationW, WTSFreeMemory, WTSSessionInfoEx, WTSINFOEXW, WTS_CURRENT_SESSION,
};

// winnt.h power-setting GUIDs: no device handles, recurring timers or WMI polling needed.
const CONSOLE_DISPLAY_STATE: windows::core::GUID = windows::core::GUID::from_u128(0x6fe69556_704a_47a0_8f24_c28d936fda47);
const ACDC_POWER_SOURCE: windows::core::GUID = windows::core::GUID::from_u128(0x5d3e9a59_e9d5_4b00_a6bd_ff34ff516548);
const WTS_SESSION_LOCK: usize = 7;
const WTS_SESSION_UNLOCK: usize = 8;

use super::brightness;

/// `dbt.h`: a device (here a volume, broadcast to every top-level window) arrived / was removed.
const DBT_DEVICEARRIVAL: u32 = 0x8000;
const DBT_DEVICEREMOVECOMPLETE: u32 = 0x8004;
use windows::core::w;

use super::taskbar;

pub const HOTKEY_RESTORE_ID: i32 = 0x4C42; // "LB"

#[derive(Debug, Clone, Copy)]
pub enum SentinelEvent {
    EmergencyRestore,
    SessionEnding,
    /// WM_CLOSE (e.g. a graceful `taskkill`): restore and quit the whole app.
    CloseRequested,
    TaskbarRecreated,
    /// Coalesced shell theme/color/accessibility broadcast (also once after the HWND is ready).
    AppearanceRefresh,
    /// A volume arrived or left (WM_DEVICECHANGE): the USB widget re-lists its drives.
    DevicesChanged,
    /// The laptop panel's brightness changed outside WinGlass (Fn keys, Windows' slider), in percent.
    BrightnessChanged(u32),
    ForegroundChanged(isize),
    /// Top-level show/hide/reorder/resize/minimize, coalesced only while wallpaper is enabled.
    WallpaperVisibilityChanged,
    SessionLocked(bool),
    DisplayPowerChanged(bool),
    Suspended(bool),
    PowerChanged,
    DisplayChanged,
}

type Callback = Box<dyn Fn(SentinelEvent) + Send + Sync>;

static CALLBACK: OnceCell<Callback> = OnceCell::new();
static TASKBAR_CREATED_MSG: AtomicU32 = AtomicU32::new(0);
static LAST_EXTERNAL_FOREGROUND: AtomicIsize = AtomicIsize::new(0);
/// Sentinel thread id (0 = not running), for `stop`.
static THREAD_ID: AtomicU32 = AtomicU32::new(0);
const APPEARANCE_TIMER: usize = 0x5747;
static APPEARANCE_TIMER_ARMED: AtomicBool = AtomicBool::new(false);
const WALLPAPER_TIMER: usize = 0x5748;
const WALLPAPER_SETTLE_TIMER: usize = 0x5749;
const WALLPAPER_DIRTY: u32 = WM_APP + 7;
const WALLPAPER_DEMAND_CHANGED: u32 = WM_APP + 8;
static SENTINEL_HWND: AtomicIsize = AtomicIsize::new(0);
static WALLPAPER_TIMER_ARMED: AtomicBool = AtomicBool::new(false);
static WALLPAPER_SETTLE_ARMED: AtomicBool = AtomicBool::new(false);
static WALLPAPER_DEMAND: AtomicBool = AtomicBool::new(false);
static WALLPAPER_HOOKS_READY: AtomicBool = AtomicBool::new(false);

pub fn wallpaper_visibility_reliable() -> bool {
    WALLPAPER_DEMAND.load(Ordering::SeqCst) && WALLPAPER_HOOKS_READY.load(Ordering::SeqCst)
}
// Claimed in the WinEvent callback BEFORE posting; held until the one-shot timer is consumed.
static WALLPAPER_PENDING: AtomicBool = AtomicBool::new(false);
thread_local! {
    // WinEvent out-of-context hooks must be uninstalled on the thread that installed them.
    static WALLPAPER_HOOKS: RefCell<Vec<HWINEVENTHOOK>> = const { RefCell::new(Vec::new()) };
}

pub fn set_wallpaper_demand(enabled: bool) {
    if WALLPAPER_DEMAND.swap(enabled, Ordering::SeqCst) == enabled { return; }
    let raw = SENTINEL_HWND.load(Ordering::SeqCst);
    if raw != 0 {
        let _ = unsafe { PostMessageW(Some(HWND(raw as *mut _)), WALLPAPER_DEMAND_CHANGED, WPARAM(0), LPARAM(0)) };
    }
}

fn cancel_wallpaper_visibility(hwnd: HWND) {
    unsafe {
        let _ = KillTimer(Some(hwnd), WALLPAPER_TIMER);
        let _ = KillTimer(Some(hwnd), WALLPAPER_SETTLE_TIMER);
    }
    WALLPAPER_TIMER_ARMED.store(false, Ordering::SeqCst);
    WALLPAPER_SETTLE_ARMED.store(false, Ordering::SeqCst);
    WALLPAPER_PENDING.store(false, Ordering::SeqCst);
}

const WALLPAPER_HOOK_RANGES: &[(u32, u32)] = &[
    (EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_LOCATIONCHANGE),
    (EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MINIMIZEEND),
    (EVENT_OBJECT_DESTROY, EVENT_OBJECT_REORDER),
    (EVENT_OBJECT_CLOAKED, EVENT_OBJECT_UNCLOAKED),
    (EVENT_SYSTEM_MOVESIZEEND, EVENT_SYSTEM_MOVESIZEEND),
    (EVENT_SYSTEM_DESKTOPSWITCH, EVENT_SYSTEM_DESKTOPSWITCH),
];

fn configure_wallpaper_hooks(hwnd: HWND, enabled: bool, hooks: &mut Vec<HWINEVENTHOOK>) {
    if !enabled {
        WALLPAPER_HOOKS_READY.store(false, Ordering::SeqCst);
        for hook in hooks.drain(..) { unsafe { let _ = UnhookWinEvent(hook); } }
        cancel_wallpaper_visibility(hwnd);
    } else if hooks.is_empty() {
        // Own transparent windows still invalidate Z order; child-control noise is filtered out.
        for &(first, last) in WALLPAPER_HOOK_RANGES {
            let hook = unsafe { SetWinEventHook(first, last, None, Some(visibility_hook), 0, 0, WINEVENT_OUTOFCONTEXT) };
            if !hook.is_invalid() { hooks.push(hook); }
        }
        let complete = hooks.len() == WALLPAPER_HOOK_RANGES.len();
        WALLPAPER_HOOKS_READY.store(complete, Ordering::SeqCst);
        if !complete { eprintln!("[winglass] wallpaper visibility hooks incomplete; occlusion pause disabled"); }
    }
}

fn update_wallpaper_demand(hwnd: HWND) {
    let enabled = WALLPAPER_DEMAND.load(Ordering::SeqCst);
    WALLPAPER_HOOKS.with(|hooks| configure_wallpaper_hooks(hwnd, enabled, &mut hooks.borrow_mut()));
    if enabled { post_wallpaper_visibility(); }
}

fn claim_visibility_post(enabled: bool, pending: &AtomicBool) -> bool {
    enabled && !pending.swap(true, Ordering::SeqCst)
}

fn post_wallpaper_visibility() {
    let raw = SENTINEL_HWND.load(Ordering::SeqCst);
    if raw != 0 && claim_visibility_post(WALLPAPER_DEMAND.load(Ordering::SeqCst), &WALLPAPER_PENDING) {
        if unsafe { PostMessageW(Some(HWND(raw as *mut _)), WALLPAPER_DIRTY, WPARAM(0), LPARAM(0)) }.is_err() {
            WALLPAPER_PENDING.store(false, Ordering::SeqCst);
        }
    }
}

fn schedule_wallpaper_visibility(hwnd: HWND) {
    if !WALLPAPER_DEMAND.load(Ordering::SeqCst) { cancel_wallpaper_visibility(hwnd); return; }
    if !WALLPAPER_TIMER_ARMED.swap(true, Ordering::SeqCst) {
        if unsafe { SetTimer(Some(hwnd), WALLPAPER_TIMER, 120, None) } == 0 {
            WALLPAPER_TIMER_ARMED.store(false, Ordering::SeqCst);
            WALLPAPER_PENDING.store(false, Ordering::SeqCst);
            dispatch(SentinelEvent::WallpaperVisibilityChanged);
        }
    }
    // DWM bounds/cloaking can settle after the WinEvent; one trailing sample, never a poll.
    WALLPAPER_SETTLE_ARMED.store(unsafe { SetTimer(Some(hwnd), WALLPAPER_SETTLE_TIMER, 350, None) } != 0, Ordering::SeqCst);
}

/// Seed the lock state once, after notification registration and before the message loop. Any
/// lock/unlock racing the query is then replayed in queue order. No polling or desktop changes.
fn initial_session_locked() -> Option<bool> {
    unsafe {
        let mut buffer = windows::core::PWSTR::null();
        let mut bytes = 0;
        if WTSQuerySessionInformationW(None, WTS_CURRENT_SESSION, WTSSessionInfoEx, &mut buffer, &mut bytes).is_err() { return None; }
        let result = if !buffer.is_null() && bytes as usize >= std::mem::size_of::<WTSINFOEXW>() {
            let info = &*(buffer.0 as *const WTSINFOEXW);
            if info.Level == 1 {
                match info.Data.WTSInfoExLevel1.SessionFlags { 0 => Some(true), 1 => Some(false), _ => None }
            } else { None }
        } else { None };
        if !buffer.is_null() { WTSFreeMemory(buffer.0 as *mut _); }
        result
    }
}

/// One outstanding window timer, never a polling timer or a new watcher thread.
fn schedule_appearance_refresh(hwnd: HWND) {
    if !APPEARANCE_TIMER_ARMED.swap(true, Ordering::SeqCst) {
        if unsafe { SetTimer(Some(hwnd), APPEARANCE_TIMER, 80, None) } == 0 {
            APPEARANCE_TIMER_ARMED.store(false, Ordering::SeqCst);
            dispatch(SentinelEvent::AppearanceRefresh);
        }
    }
}

/// Last foreground window that does not belong to winglass.
pub fn last_external_foreground() -> isize {
    LAST_EXTERNAL_FOREGROUND.load(Ordering::SeqCst)
}

fn dispatch(event: SentinelEvent) {
    if let Some(cb) = CALLBACK.get() {
        cb(event);
    }
}

unsafe extern "system" fn wnd_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match msg {
        WALLPAPER_DEMAND_CHANGED => {
            update_wallpaper_demand(hwnd);
            LRESULT(0)
        }
        WALLPAPER_DIRTY => {
            schedule_wallpaper_visibility(hwnd);
            LRESULT(0)
        }
        WM_TIMER if wparam.0 == WALLPAPER_TIMER => {
            let _ = unsafe { KillTimer(Some(hwnd), WALLPAPER_TIMER) };
            let armed = WALLPAPER_TIMER_ARMED.swap(false, Ordering::SeqCst);
            WALLPAPER_PENDING.store(false, Ordering::SeqCst);
            if armed && WALLPAPER_DEMAND.load(Ordering::SeqCst) { dispatch(SentinelEvent::WallpaperVisibilityChanged); }
            LRESULT(0)
        }
        WM_TIMER if wparam.0 == WALLPAPER_SETTLE_TIMER => {
            let _ = unsafe { KillTimer(Some(hwnd), WALLPAPER_SETTLE_TIMER) };
            let armed = WALLPAPER_SETTLE_ARMED.swap(false, Ordering::SeqCst);
            if armed && WALLPAPER_DEMAND.load(Ordering::SeqCst) { dispatch(SentinelEvent::WallpaperVisibilityChanged); }
            LRESULT(0)
        }
        WM_DISPLAYCHANGE => {
            dispatch(SentinelEvent::DisplayChanged);
            LRESULT(0)
        }
        WM_WTSSESSION_CHANGE if matches!(wparam.0, WTS_SESSION_LOCK | WTS_SESSION_UNLOCK) => {
            dispatch(SentinelEvent::SessionLocked(wparam.0 == WTS_SESSION_LOCK));
            LRESULT(0)
        }
        WM_POWERBROADCAST if wparam.0 as u32 == PBT_APMPOWERSTATUSCHANGE => {
            dispatch(SentinelEvent::PowerChanged);
            LRESULT(1)
        }
        WM_POWERBROADCAST if wparam.0 as u32 == PBT_APMSUSPEND => {
            dispatch(SentinelEvent::Suspended(true));
            LRESULT(1)
        }
        WM_POWERBROADCAST if matches!(wparam.0 as u32, PBT_APMRESUMEAUTOMATIC | PBT_APMRESUMESUSPEND) => {
            dispatch(SentinelEvent::Suspended(false));
            dispatch(SentinelEvent::PowerChanged);
            LRESULT(1)
        }
        WM_SETTINGCHANGE | WM_THEMECHANGED | WM_DWMCOLORIZATIONCOLORCHANGED | WM_SYSCOLORCHANGE => {
            if msg == WM_SETTINGCHANGE && wparam.0 == 0x002f { dispatch(SentinelEvent::DisplayChanged); } // SPI_SETWORKAREA
            // Do not dereference broadcast lParam: values are re-read from Windows after the burst.
            schedule_appearance_refresh(hwnd);
            LRESULT(0)
        }
        WM_TIMER if wparam.0 == APPEARANCE_TIMER => {
            // SetTimer repeats by default: kill BEFORE reading or invoking any callback.
            let _ = unsafe { KillTimer(Some(hwnd), APPEARANCE_TIMER) };
            if APPEARANCE_TIMER_ARMED.swap(false, Ordering::SeqCst) {
                dispatch(SentinelEvent::AppearanceRefresh);
            }
            LRESULT(0)
        }
        WM_HOTKEY if wparam.0 as i32 == HOTKEY_RESTORE_ID => {
            taskbar::restore();
            dispatch(SentinelEvent::EmergencyRestore);
            LRESULT(0)
        }
        WM_QUERYENDSESSION => {
            taskbar::restore();
            dispatch(SentinelEvent::SessionEnding);
            LRESULT(1)
        }
        WM_ENDSESSION => {
            taskbar::restore();
            LRESULT(0)
        }
        WM_DEVICECHANGE if matches!(wparam.0 as u32, DBT_DEVICEARRIVAL | DBT_DEVICEREMOVECOMPLETE) => {
            dispatch(SentinelEvent::DevicesChanged);
            LRESULT(1)
        }
        WM_POWERBROADCAST if wparam.0 as u32 == PBT_POWERSETTINGCHANGE && lparam.0 != 0 => {
            let setting = unsafe { &*(lparam.0 as *const POWERBROADCAST_SETTING) };
            if setting.PowerSetting == brightness::VIDEO_CURRENT_BRIGHTNESS && setting.DataLength >= 4 {
                let value = unsafe { std::ptr::read_unaligned(setting.Data.as_ptr() as *const u32) };
                dispatch(SentinelEvent::BrightnessChanged(value.min(100)));
            } else if setting.PowerSetting == CONSOLE_DISPLAY_STATE && setting.DataLength >= 4 {
                let value = unsafe { std::ptr::read_unaligned(setting.Data.as_ptr() as *const u32) };
                dispatch(SentinelEvent::DisplayPowerChanged(value != 0));
            } else if setting.PowerSetting == ACDC_POWER_SOURCE {
                dispatch(SentinelEvent::PowerChanged);
            }
            LRESULT(1)
        }
        WM_CLOSE => {
            taskbar::restore();
            dispatch(SentinelEvent::CloseRequested);
            LRESULT(0)
        }
        _ => {
            let created = TASKBAR_CREATED_MSG.load(Ordering::SeqCst);
            if created != 0 && msg == created {
                dispatch(SentinelEvent::TaskbarRecreated);
                schedule_appearance_refresh(hwnd);
                return LRESULT(0);
            }
            unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
        }
    }
}

unsafe extern "system" fn foreground_hook(
    _hook: HWINEVENTHOOK,
    _event: u32,
    hwnd: HWND,
    id_object: i32,
    _id_child: i32,
    _thread: u32,
    _time: u32,
) {
    // Own windows still affect wallpaper coverage, but must not replace the last external app
    // used by dock gestures. Do the old skip-own-process filtering explicitly for that one value.
    if id_object == 0 && !hwnd.is_invalid() {
        let mut pid = 0;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)); }
        if pid != std::process::id() {
            LAST_EXTERNAL_FOREGROUND.store(hwnd.0 as isize, Ordering::SeqCst);
            dispatch(SentinelEvent::ForegroundChanged(hwnd.0 as isize));
        }
        post_wallpaper_visibility();
    }
}

fn visibility_candidate(hwnd: HWND, id_object: i32, id_child: i32) -> bool {
    id_object == 0 && id_child == 0 && !hwnd.is_invalid()
        && unsafe { GetWindowLongPtrW(hwnd, GWL_STYLE) } & WS_CHILD.0 as isize == 0
}

fn wallpaper_visibility_candidate(event: u32, hwnd: HWND, id_object: i32, id_child: i32) -> bool {
    // Desktop-switch notifications have no HWND; their cloaking changes still affect coverage.
    event == EVENT_SYSTEM_DESKTOPSWITCH || visibility_candidate(hwnd, id_object, id_child)
}

unsafe extern "system" fn visibility_hook(
    _hook: HWINEVENTHOOK, event: u32, hwnd: HWND, id_object: i32, id_child: i32, _thread: u32, _time: u32,
) {
    if !WALLPAPER_DEMAND.load(Ordering::SeqCst) || !wallpaper_visibility_candidate(event, hwnd, id_object, id_child) { return; }
    // No foreground restriction: snapped/background apps and another monitor affect the UNION.
    // Cheap style filtering rejects noisy child controls/WebView2 movement before any post/lock.
    post_wallpaper_visibility();
}

/// End the sentinel's message loop (app exit). Restoration never depends on it: every exit path
/// restores the taskbar itself.
pub fn stop() {
    let tid = THREAD_ID.swap(0, Ordering::SeqCst);
    if tid != 0 {
        unsafe {
            let _ = PostThreadMessageW(tid, WM_QUIT, WPARAM(0), LPARAM(0));
        }
    }
}

/// Spawn the sentinel thread. If the hotkey is already owned by another program the failure is
/// logged and the rest of the sentinel (session-end + Explorer restart handling) still runs.
pub fn start(callback: Callback) {
    let _ = CALLBACK.set(callback);
    std::thread::Builder::new()
        .name("winglass-sentinel".into())
        .spawn(|| unsafe {
            let instance = GetModuleHandleW(None).unwrap_or_default();
            let class_name = w!("WinGlassSentinelWindow");
            let wc = WNDCLASSW {
                lpfnWndProc: Some(wnd_proc),
                hInstance: instance.into(),
                lpszClassName: class_name,
                ..Default::default()
            };
            RegisterClassW(&wc);
            TASKBAR_CREATED_MSG.store(RegisterWindowMessageW(w!("TaskbarCreated")), Ordering::SeqCst);

            // A real top-level window: HWND_MESSAGE windows do not receive WM_QUERYENDSESSION or
            // broadcast messages such as TaskbarCreated. It is *visible* (1x1, fully transparent,
            // off-screen, click-through, never activated) so a graceful `taskkill` still has a
            // window to send WM_CLOSE to while the dock and toast are hidden behind a fullscreen app.
            let hwnd = match CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE,
                class_name,
                w!("winglass sentinel"),
                WS_POPUP,
                -32000,
                -32000,
                1,
                1,
                None,
                None,
                Some(instance.into()),
                None,
            ) {
                Ok(h) => h,
                Err(err) => {
                    eprintln!("[winglass] sentinel window creation failed: {err}");
                    return;
                }
            };

            SENTINEL_HWND.store(hwnd.0 as isize, Ordering::SeqCst);
            let _ = SetLayeredWindowAttributes(hwnd, COLORREF(0), 0, LWA_ALPHA);
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            dispatch(SentinelEvent::AppearanceRefresh);

            if let Err(err) = RegisterHotKey(
                Some(hwnd),
                HOTKEY_RESTORE_ID,
                MOD_CONTROL | MOD_ALT | MOD_SHIFT | MOD_NOREPEAT,
                u32::from(b'R'),
            ) {
                eprintln!("[winglass] could not register Ctrl+Alt+Shift+R: {err}");
            }

            // Out of context: Windows posts the event to this thread's queue, nothing is loaded
            // into other processes.
            let hook = SetWinEventHook(
                EVENT_SYSTEM_FOREGROUND,
                EVENT_SYSTEM_FOREGROUND,
                None,
                Some(foreground_hook),
                0,
                0,
                WINEVENT_OUTOFCONTEXT,
            );
            THREAD_ID.store(GetCurrentThreadId(), Ordering::SeqCst);
            update_wallpaper_demand(hwnd);
            // Laptop panel brightness pushed by Windows (Fn keys): no polling. Desktops never send it.
            let brightness_note = RegisterPowerSettingNotification(HANDLE(hwnd.0), &brightness::VIDEO_CURRENT_BRIGHTNESS, DEVICE_NOTIFY_WINDOW_HANDLE).ok();
            let display_note = RegisterPowerSettingNotification(HANDLE(hwnd.0), &CONSOLE_DISPLAY_STATE, DEVICE_NOTIFY_WINDOW_HANDLE).ok();
            let power_note = RegisterPowerSettingNotification(HANDLE(hwnd.0), &ACDC_POWER_SOURCE, DEVICE_NOTIFY_WINDOW_HANDLE).ok();
            if let Err(error) = WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION) {
                eprintln!("[winglass] could not register wallpaper session notifications: {error}");
            }
            if let Some(locked) = initial_session_locked() { dispatch(SentinelEvent::SessionLocked(locked)); }

            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            // `stop` (app exit): the hook, the hotkey and the window are released on this thread.
            for note in [brightness_note, display_note, power_note].into_iter().flatten() {
                let _ = UnregisterPowerSettingNotification(note);
            }
            let _ = WTSUnRegisterSessionNotification(hwnd);
            if !hook.is_invalid() { let _ = UnhookWinEvent(hook); }
            WALLPAPER_HOOKS.with(|hooks| configure_wallpaper_hooks(hwnd, false, &mut hooks.borrow_mut()));
            SENTINEL_HWND.store(0, Ordering::SeqCst);
            let _ = KillTimer(Some(hwnd), APPEARANCE_TIMER);
            APPEARANCE_TIMER_ARMED.store(false, Ordering::SeqCst);
            let _ = UnregisterHotKey(Some(hwnd), HOTKEY_RESTORE_ID);
            let _ = DestroyWindow(hwnd);
        })
        .expect("spawn sentinel thread");
}

#[cfg(test)]
mod tests {
    use super::*;
    static WALLPAPER_TEST: parking_lot::Mutex<()> = parking_lot::Mutex::new(());

    #[test]
    fn wallpaper_visibility_coalesces_before_post_and_disabled_demand_does_no_work() {
        let pending = AtomicBool::new(false);
        for _ in 0..1000 { assert!(!claim_visibility_post(false, &pending)); }
        assert!(!pending.load(Ordering::SeqCst));
        assert!(claim_visibility_post(true, &pending));
        for _ in 0..1000 { assert!(!claim_visibility_post(true, &pending)); }
        pending.store(false, Ordering::SeqCst); // consumed one-shot timer
        assert!(claim_visibility_post(true, &pending));
    }

    #[test]
    fn wallpaper_hooks_are_demand_owned_and_disable_cancels_pending_timer() {
        let _serial = WALLPAPER_TEST.lock();
        unsafe {
            // Test-owned, hidden window; no sentinel/app launch and no desktop/taskbar mutation.
            let hwnd = CreateWindowExW(Default::default(), w!("STATIC"), w!("wallpaper-demand-test"), WS_POPUP, 0, 0, 1, 1, None, None, None, None).unwrap();
            let mut hooks = Vec::new();
            configure_wallpaper_hooks(hwnd, false, &mut hooks);
            assert!(hooks.is_empty());
            configure_wallpaper_hooks(hwnd, true, &mut hooks);
            assert_eq!(hooks.len(), WALLPAPER_HOOK_RANGES.len());
            assert!(WALLPAPER_HOOKS_READY.load(Ordering::SeqCst));
            configure_wallpaper_hooks(hwnd, true, &mut hooks);
            assert_eq!(hooks.len(), WALLPAPER_HOOK_RANGES.len()); // no duplicate hooks
            WALLPAPER_TIMER_ARMED.store(true, Ordering::SeqCst);
            WALLPAPER_SETTLE_ARMED.store(true, Ordering::SeqCst);
            WALLPAPER_PENDING.store(true, Ordering::SeqCst);
            assert_ne!(SetTimer(Some(hwnd), WALLPAPER_TIMER, 120, None), 0);
            assert_ne!(SetTimer(Some(hwnd), WALLPAPER_SETTLE_TIMER, 350, None), 0);
            configure_wallpaper_hooks(hwnd, false, &mut hooks);
            assert!(hooks.is_empty());
            assert!(!WALLPAPER_HOOKS_READY.load(Ordering::SeqCst));
            assert!(!WALLPAPER_TIMER_ARMED.load(Ordering::SeqCst));
            assert!(!WALLPAPER_SETTLE_ARMED.load(Ordering::SeqCst));
            assert!(!WALLPAPER_PENDING.load(Ordering::SeqCst));
            assert!(KillTimer(Some(hwnd), WALLPAPER_TIMER).is_err());
            assert!(KillTimer(Some(hwnd), WALLPAPER_SETTLE_TIMER).is_err());
            // Already queued DIRTY/TIMER cannot re-arm while demand is false.
            wnd_proc(hwnd, WALLPAPER_DIRTY, WPARAM(0), LPARAM(0));
            wnd_proc(hwnd, WM_TIMER, WPARAM(WALLPAPER_TIMER), LPARAM(0));
            wnd_proc(hwnd, WM_TIMER, WPARAM(WALLPAPER_SETTLE_TIMER), LPARAM(0));
            assert!(!WALLPAPER_TIMER_ARMED.load(Ordering::SeqCst));
            assert!(!WALLPAPER_SETTLE_ARMED.load(Ordering::SeqCst));
            DestroyWindow(hwnd).unwrap();
        }
    }

    #[test]
    fn wallpaper_event_burst_has_one_prompt_sample_and_one_bounded_settle_sample() {
        let _serial = WALLPAPER_TEST.lock();
        unsafe {
            let hwnd = CreateWindowExW(Default::default(), w!("STATIC"), w!("wallpaper-settle-test"), WS_POPUP, 0, 0, 1, 1, None, None, None, None).unwrap();
            WALLPAPER_DEMAND.store(true, Ordering::SeqCst);
            for _ in 0..1000 { schedule_wallpaper_visibility(hwnd); }
            assert!(WALLPAPER_TIMER_ARMED.load(Ordering::SeqCst));
            assert!(WALLPAPER_SETTLE_ARMED.load(Ordering::SeqCst));
            wnd_proc(hwnd, WM_TIMER, WPARAM(WALLPAPER_TIMER), LPARAM(0));
            assert!(!WALLPAPER_TIMER_ARMED.load(Ordering::SeqCst));
            assert!(WALLPAPER_SETTLE_ARMED.load(Ordering::SeqCst));
            assert!(KillTimer(Some(hwnd), WALLPAPER_TIMER).is_err());
            wnd_proc(hwnd, WM_TIMER, WPARAM(WALLPAPER_SETTLE_TIMER), LPARAM(0));
            assert!(!WALLPAPER_SETTLE_ARMED.load(Ordering::SeqCst));
            assert!(KillTimer(Some(hwnd), WALLPAPER_SETTLE_TIMER).is_err());
            for timer in [WALLPAPER_TIMER, WALLPAPER_SETTLE_TIMER] {
                wnd_proc(hwnd, WM_TIMER, WPARAM(timer), LPARAM(0));
            }
            assert!(!WALLPAPER_TIMER_ARMED.load(Ordering::SeqCst));
            assert!(!WALLPAPER_SETTLE_ARMED.load(Ordering::SeqCst));
            WALLPAPER_DEMAND.store(false, Ordering::SeqCst);
            cancel_wallpaper_visibility(hwnd);
            DestroyWindow(hwnd).unwrap();
        }
    }

    #[test]
    fn wallpaper_tracks_cloaking_desktop_switch_and_completed_moves_without_polling() {
        for event in [EVENT_OBJECT_CLOAKED, EVENT_OBJECT_UNCLOAKED, EVENT_SYSTEM_DESKTOPSWITCH, EVENT_SYSTEM_MOVESIZEEND] {
            assert!(WALLPAPER_HOOK_RANGES.iter().any(|&(first, last)| (first..=last).contains(&event)));
        }
        assert!(wallpaper_visibility_candidate(EVENT_SYSTEM_DESKTOPSWITCH, HWND::default(), 0, 0));
        for event in [EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_CLOAKED, EVENT_OBJECT_UNCLOAKED, EVENT_SYSTEM_MOVESIZEEND] {
            assert!(!wallpaper_visibility_candidate(event, HWND::default(), 0, 0));
        }
    }

    #[test]
    fn wallpaper_visibility_accepts_nonforeground_top_levels_but_not_child_noise() {
        unsafe {
            let top = CreateWindowExW(Default::default(), w!("STATIC"), w!("visibility-test-top"), WS_POPUP, 0, 0, 1, 1, None, None, None, None).unwrap();
            let child = CreateWindowExW(Default::default(), w!("STATIC"), w!("visibility-test-child"), WS_CHILD, 0, 0, 1, 1, Some(top), None, None, None).unwrap();
            assert!(visibility_candidate(top, 0, 0));
            assert!(!visibility_candidate(top, -4, 0));
            assert!(!visibility_candidate(top, 0, 1));
            assert!(!visibility_candidate(child, 0, 0));
            DestroyWindow(child).unwrap();
            DestroyWindow(top).unwrap();
        }
    }

    #[test]
    fn appearance_broadcasts_coalesce_without_reading_lparam_and_timer_is_one_shot() {
        unsafe {
            // No app/sentinel thread is launched. The test HWND is never visible.
            let hwnd = CreateWindowExW(Default::default(), w!("STATIC"), w!("appearance-test"), WS_POPUP, 0, 0, 1, 1, None, None, None, None).unwrap();
            for msg in [WM_SETTINGCHANGE, WM_THEMECHANGED, WM_DWMCOLORIZATIONCOLORCHANGED, WM_SYSCOLORCHANGE] {
                // An invalid pointer would fault if a broadcast handler dereferenced it.
                assert_eq!(wnd_proc(hwnd, msg, WPARAM(0), LPARAM(1)), LRESULT(0));
                assert!(APPEARANCE_TIMER_ARMED.load(Ordering::SeqCst));
            }
            wnd_proc(hwnd, WM_TIMER, WPARAM(APPEARANCE_TIMER), LPARAM(0));
            assert!(!APPEARANCE_TIMER_ARMED.load(Ordering::SeqCst));
            // Already queued duplicate timer notifications must be harmless.
            wnd_proc(hwnd, WM_TIMER, WPARAM(APPEARANCE_TIMER), LPARAM(0));
            assert!(!APPEARANCE_TIMER_ARMED.load(Ordering::SeqCst));
            DestroyWindow(hwnd).unwrap();
        }
    }
}
