//! One bounded WebView2 surface parented to Explorer's desktop, never a topmost overlay.
//! The real Windows wallpaper is untouched. A failure hides/destroys only our child window.
//! All animation demand comes from shell / foreground / power events (no new polling thread).

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute};
use windows::Win32::Graphics::Gdi::{ClientToScreen, EnumDisplayMonitors, GetMonitorInfoW, GetWindowRgnBox, HDC, HMONITOR, MONITORINFOEXW, SIMPLEREGION, ScreenToClient};
use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumChildWindows, EnumWindows, FindWindowExW, FindWindowW, GA_ROOT, GWL_EXSTYLE, GWL_STYLE, GW_HWNDNEXT,
    GetAncestor, GetClassNameW, GetClientRect, GetLayeredWindowAttributes, GetTopWindow, GetWindow,
    GetParent, GetWindowLongPtrW, GetWindowRect, HWND_BOTTOM, IsIconic, IsWindow, IsWindowVisible,
    SMTO_ABORTIFHUNG, SW_HIDE, SW_SHOWNOACTIVATE, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOOWNERZORDER,
    GetWindowThreadProcessId,
    SendMessageTimeoutW, SetLayeredWindowAttributes, SetParent, SetWindowLongPtrW, SetWindowPos, ShowWindow,
    LWA_ALPHA, WS_CHILD, WS_CLIPCHILDREN, WS_CLIPSIBLINGS, WS_EX_APPWINDOW, WS_EX_LAYERED, WS_EX_NOACTIVATE,
    WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
};
use windows::core::{BOOL, w};

use crate::AppState;
use super::sentinel::SentinelEvent;

const LABEL_PREFIX: &str = "wallpaper-";
// Documented by Explorer's desktop implementation, not a registry setting. Bounded send: a hung
// Explorer must never hang WinGlass. Unsupported shells simply fail closed to the static wallpaper.
const SPAWN_WORKERW: u32 = 0x052c;
const MAX_DISPLAYS: usize = 64;
const MAX_PARENT_DEPTH: usize = 16;
const MAX_HOST_WINDOWS: usize = 512;

fn label_generation(label: &str) -> Option<u64> {
    let suffix = label.strip_prefix(LABEL_PREFIX)?;
    let generation = suffix.parse::<u64>().ok()?;
    (generation != 0 && suffix == generation.to_string()).then_some(generation)
}
pub fn is_wallpaper_label(label: &str) -> bool { label_generation(label).is_some() }

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
struct SurfaceId { generation: u64, hwnd: isize }
impl SurfaceId {
    fn label(self) -> String { format!("{LABEL_PREFIX}{}", self.generation) }
}

/// The sole renderer contract. All rectangles are absolute, physical desktop pixels.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WallpaperSnapshot {
    pub revision: u64,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub displays: Vec<WallpaperDisplay>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WallpaperDisplay {
    pub id: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub paused: bool,
}

#[derive(Clone, Debug, PartialEq)]
struct DisplayArea { id: String, bounds: RECT, work: RECT }

#[derive(Clone, Debug, PartialEq)]
struct Layout { bounds: RECT, displays: Vec<DisplayArea> }
impl Layout {
    fn new(mut displays: Vec<DisplayArea>) -> Result<Self, String> {
        displays.sort_by(|a, b| (&a.id, a.bounds.left, a.bounds.top).cmp(&(&b.id, b.bounds.left, b.bounds.top)));
        if displays.len() > MAX_DISPLAYS { return Err("too many wallpaper displays".into()); }
        if displays.iter().any(|d| d.id.is_empty()) || displays.windows(2).any(|pair| pair[0].id == pair[1].id) {
            return Err("wallpaper displays require distinct physical device names".into());
        }
        let first = displays.first().ok_or("no monitor available for wallpaper")?;
        let mut bounds = first.bounds;
        for display in &displays {
            dimensions(display.bounds)?;
            bounds.left = bounds.left.min(display.bounds.left);
            bounds.top = bounds.top.min(display.bounds.top);
            bounds.right = bounds.right.max(display.bounds.right);
            bounds.bottom = bounds.bottom.max(display.bounds.bottom);
        }
        dimensions(bounds)?; // SetWindowPos accepts signed dimensions; never wrap or truncate.
        Ok(Self { bounds, displays })
    }
}

#[derive(Default)]
struct LayoutRevision { revision: u64, layout: Option<Layout> }
impl LayoutRevision {
    fn update(&mut self, layout: &Layout) -> u64 {
        if self.layout.as_ref() != Some(layout) {
            self.revision = self.revision.checked_add(1).expect("wallpaper layout revision exhausted");
            self.layout = Some(layout.clone());
        }
        self.revision
    }
}
// Survives generation retirement: rebuilding the same geometry does not create a new revision.
static LAYOUT: Lazy<Mutex<LayoutRevision>> = Lazy::new(|| Mutex::new(LayoutRevision::default()));

#[derive(Clone, Default)]
struct Surface {
    id: SurfaceId,
    host: isize,
    layout: Option<Layout>,
    revision: u64,
    ready: bool,
    paused: Vec<bool>,
}
impl Surface {
    fn accepts(&self, id: SurfaceId) -> bool {
        id.generation != 0 && self.id.generation == id.generation
            && (id.hwnd == 0 || self.id.hwnd == 0 || self.id.hwnd == id.hwnd)
    }
    fn set_layout(&mut self, id: SurfaceId, host: isize, layout: Layout, revision: u64) -> bool {
        let changed = self.layout.as_ref() != Some(&layout) || self.revision != revision;
        self.id = id;
        self.host = host;
        if changed {
            self.ready = false;
            self.paused = vec![true; layout.displays.len()];
        }
        self.layout = Some(layout);
        self.revision = revision;
        changed
    }
    fn accept_ready(&mut self, id: SurfaceId, revision: u64) -> bool {
        if !self.accepts(id) || self.id.hwnd == 0 || self.host == 0 || self.layout.is_none()
            || revision == 0 || self.revision != revision { return false; }
        self.ready = true; // One IPC acknowledges ALL canvases in this shared WebView/layout.
        true
    }
    fn snapshot(&self) -> Result<WallpaperSnapshot, String> {
        let layout = self.layout.as_ref().ok_or("wallpaper is not attached")?;
        let (width, height) = dimensions(layout.bounds)?;
        let displays = layout.displays.iter().enumerate().map(|(i, display)| {
            let (width, height) = dimensions(display.bounds).expect("validated monitor rectangle");
            WallpaperDisplay { id: display.id.clone(), x: display.bounds.left, y: display.bounds.top,
                width, height, paused: self.paused.get(i).copied().unwrap_or(true) }
        }).collect();
        Ok(WallpaperSnapshot { revision: self.revision, x: layout.bounds.left, y: layout.bounds.top, width, height, displays })
    }
    // Identity + layout timeout predicate + retirement are ONE lifecycle transition. A delayed
    // timer can never clear a replacement, a ready surface or a more recent layout.
    fn retire(&mut self, id: SurfaceId, unready_revision: Option<u64>) -> Option<Self> {
        if !self.accepts(id) || unready_revision.is_some_and(|revision| self.ready || self.revision != revision) { return None; }
        Some(std::mem::take(self))
    }
}

fn dimensions(bounds: RECT) -> Result<(u32, u32), String> {
    let (width, height) = (i64::from(bounds.right) - i64::from(bounds.left), i64::from(bounds.bottom) - i64::from(bounds.top));
    if !(1..=i64::from(i32::MAX)).contains(&width) || !(1..=i64::from(i32::MAX)).contains(&height) {
        return Err("invalid or overflowing wallpaper desktop rectangle".into());
    }
    Ok((width as u32, height as u32))
}
// Lifecycle, pause reasons, calculation AND event publication run on Tauri's main context. The
// mutex only protects short snapshots; it is never held across Win32 calls, IPC emission or await.
static SURFACE: Lazy<Mutex<Surface>> = Lazy::new(|| Mutex::new(Surface::default()));
static APPLY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static READY_CHANGED: Lazy<tokio::sync::Notify> = Lazy::new(tokio::sync::Notify::new);
const READY_TIMEOUT: Duration = Duration::from_secs(30);
static RECONCILING: AtomicBool = AtomicBool::new(false);
static RECONCILE_AGAIN: AtomicBool = AtomicBool::new(false);
static SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);
static SESSION_LOCKED: AtomicBool = AtomicBool::new(false);
static DISPLAY_OFF: AtomicBool = AtomicBool::new(false);
static SUSPENDED: AtomicBool = AtomicBool::new(false);
static GENERATION: AtomicU64 = AtomicU64::new(0);

fn hwnd(raw: isize) -> HWND { HWND(raw as *mut core::ffi::c_void) }

/// Native parenting/placement always runs on the window thread; creation is called only from an
/// async command/task, never while Tauri's synchronous IPC handler is waiting on WebView2.
async fn on_main<T: Send + 'static>(app: &AppHandle, f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let (send, receive) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || { let _ = send.send(f()); }).map_err(|e| e.to_string())?;
    receive.await.map_err(|_| "wallpaper window thread stopped".to_string())?
}

pub struct ApplyError { id: SurfaceId, unready_revision: Option<u64>, pub reason: String }
impl ApplyError {
    pub async fn recover(&self, app: &AppHandle) {
        let handle = app.clone();
        let id = self.id;
        let revision = self.unready_revision;
        let reason = self.reason.clone();
        let _ = on_main(app, move || { fail_main(&handle, id, revision, &reason); Ok(()) }).await;
    }
}

/// Await the currently active generation/layout without taking APPLY or a synchronous guard.
/// The caller may retain SETTINGS_UPDATE, preserving ordered settings effects while IPC stays live.
/// Register before testing readiness so a notification cannot be lost before the await.
pub async fn wait_ready(_app: &AppHandle) -> Result<(), ApplyError> {
    let (id, revision) = { let current = SURFACE.lock(); (current.id, current.revision) };
    let waiting = async {
        loop {
            let changed = READY_CHANGED.notified();
            tokio::pin!(changed);
            changed.as_mut().enable();
            {
                let current = SURFACE.lock();
                if id.generation == 0 || !current.accepts(id) {
                    return Err("wallpaper was closed or failed before its first frame".to_string());
                }
                if current.revision != revision {
                    return Err("wallpaper layout changed before its first frame".to_string());
                }
                if current.ready { return Ok(()); }
            }
            changed.await;
        }
    };
    match tokio::time::timeout(READY_TIMEOUT, waiting).await {
        Ok(result) => result.map_err(|reason| ApplyError { id, unready_revision: Some(revision), reason }),
        Err(_) => {
            let current = SURFACE.lock();
            if current.accepts(id) && current.revision == revision && current.ready { return Ok(()); }
            Err(ApplyError { id, unready_revision: Some(revision), reason: "first wallpaper frame timed out".into() })
        }
    }
}

/// One bounded timer per generation/layout, including the initial build before a HWND exists.
/// Recovery atomically checks both identity and revision: late timers never disable a replacement.
fn arm_ready_timeout(app: &AppHandle, id: SurfaceId, revision: u64) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(READY_TIMEOUT).await;
        fail_for(&app, id, Some(revision), "first wallpaper frame timed out");
    });
}

/// Sync persisted enablement / all active displays. Closing labels are NEVER reused: destruction is
/// asynchronous, so every instance has its own capability-matched label and generation.
pub async fn apply(app: &AppHandle) -> Result<(), ApplyError> {
    let _building = APPLY.lock().await;
    let handle = app.clone();
    let selection = on_main(app, move || {
        if SHUTTING_DOWN.load(Ordering::SeqCst) || !handle.state::<AppState>().settings.read().wallpaper.enabled {
            close_main(&handle);
            return Ok(None);
        }
        let current = SURFACE.lock().clone();
        if current.id.generation != 0 {
            if let Some(window) = handle.get_webview_window(&current.id.label()) {
                return Ok(Some((current.id, Some(window))));
            }
        }
        let id = SurfaceId { generation: GENERATION.fetch_add(1, Ordering::SeqCst) + 1, hwnd: 0 };
        *SURFACE.lock() = Surface { id, ..Surface::default() };
        READY_CHANGED.notify_waiters();
        arm_ready_timeout(&handle, id, 0);
        super::sentinel::set_wallpaper_demand(true);
        Ok(Some((id, None)))
    }).await.map_err(|reason| ApplyError { id: SurfaceId::default(), unready_revision: None, reason })?;
    let Some((id, existing)) = selection else { return Ok(()); };
    let window = if let Some(window) = existing { window } else {
        let mut builder = WebviewWindowBuilder::new(app, id.label(), WebviewUrl::App("index.html?window=wallpaper".into()))
            .title("WinGlass Wallpaper")
            .inner_size(640.0, 360.0)
            .decorations(false)
            .transparent(false)
            .background_color(tauri::window::Color(0, 0, 0, 255))
            .always_on_top(false)
            .skip_taskbar(true)
            .shadow(false)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .focused(false)
            .focusable(false)
            .disable_drag_drop_handler()
            .visible(false);
        // WebView2 requires identical browser arguments in a shared user-data directory.
        if let Some(args) = app.config().app.windows.iter().find_map(|w| w.additional_browser_args.clone()) {
            builder = builder.additional_browser_args(&args);
        }
        builder.build().map_err(|e| ApplyError { id, unready_revision: None, reason: format!("could not create desktop wallpaper: {e}") })?
    };
    let handle = app.clone();
    on_main(app, move || {
        if !SURFACE.lock().accepts(id) || SHUTTING_DOWN.load(Ordering::SeqCst)
            || !handle.state::<AppState>().settings.read().wallpaper.enabled {
            // build() can finish after close/failure. Only destroy this exact, obsolete label.
            let _ = window.destroy();
            return Ok(());
        }
        attach(&handle, &window)?;
        Ok(())
    }).await.map_err(|reason| ApplyError { id, unready_revision: None, reason })
}

fn calling_surface(window: &WebviewWindow) -> Result<SurfaceId, String> {
    let generation = label_generation(window.label()).ok_or("only the wallpaper window may access its surface")?;
    let raw = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    let id = SurfaceId { generation, hwnd: raw };
    if SHUTTING_DOWN.load(Ordering::SeqCst) || !SURFACE.lock().accepts(id) {
        return Err("obsolete wallpaper instance".into());
    }
    Ok(id)
}

fn attached(surface: &Surface, id: SurfaceId) -> bool {
    surface.id.hwnd == id.hwnd && surface.host != 0 && surface.layout.as_ref().is_some_and(|layout| unsafe {
        IsWindow(Some(hwnd(surface.host))).as_bool() && IsWindowVisible(hwnd(surface.host)).as_bool()
            && GetParent(hwnd(id.hwnd)).ok() == Some(hwnd(surface.host))
            && client_screen_rect(hwnd(id.hwnd)) == Some(layout.bounds)
            && client_chain_covers(hwnd(id.hwnd), layout.bounds)
    })
}

/// The renderer may request geometry before build() returns to apply(). Attach on demand, while
/// preserving exactly the same generation/layout handshake as the normal creation path.
pub async fn snapshot(window: WebviewWindow) -> Result<WallpaperSnapshot, String> {
    let app = window.app_handle().clone();
    let handle = app.clone();
    on_main(&app, move || {
        let id = calling_surface(&window)?;
        let surface = SURFACE.lock().clone();
        if !attached(&surface, id) {
            if let Err(error) = attach(&handle, &window) {
                fail_main(&handle, id, None, &error);
                return Err(error);
            }
        } else {
            refresh_pause_main(&handle, true);
        }
        SURFACE.lock().snapshot()
    }).await
}

/// One acknowledgement means every per-display canvas has painted this revision. An old layout
/// acknowledgement returns the new snapshot, but MUST NOT reveal or mark that new layout ready.
pub async fn ready(window: WebviewWindow, revision: u64) -> Result<WallpaperSnapshot, String> {
    let app = window.app_handle().clone();
    let handle = app.clone();
    on_main(&app, move || {
        let id = calling_surface(&window)?;
        let surface = SURFACE.lock().clone();
        if !attached(&surface, id) {
            if let Err(error) = attach(&handle, &window) {
                fail_main(&handle, id, None, &error);
                return Err(error);
            }
        }
        let surface = SURFACE.lock().clone();
        if surface.revision == revision && !renderer_covers(hwnd(id.hwnd), surface.layout.as_ref().ok_or("wallpaper is not attached")?.bounds) {
            let error = "WebView client chain clips the physical wallpaper desktop";
            fail_main(&handle, id, Some(revision), error);
            return Err(error.into());
        }
        let accepted = SURFACE.lock().accept_ready(id, revision);
        if accepted {
            refresh_pause_main(&handle, false);
            unsafe { let _ = ShowWindow(hwnd(id.hwnd), SW_SHOWNOACTIVATE); }
            READY_CHANGED.notify_waiters();
        }
        SURFACE.lock().snapshot()
    }).await
}

pub async fn failed(window: WebviewWindow) -> Result<(), String> {
    let generation = label_generation(window.label()).ok_or("only the wallpaper may report renderer failure")?;
    let raw = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    fail_for(window.app_handle(), SurfaceId { generation, hwnd: raw }, None, "renderer reported an unavailable surface");
    Ok(())
}

pub fn on_close_requested(app: &AppHandle, label: &str, raw: isize) {
    if let Some(generation) = label_generation(label) {
        fail_for(app, SurfaceId { generation, hwnd: raw }, None, "wallpaper window was closed");
    }
}

fn fail_for(app: &AppHandle, id: SurfaceId, unready_revision: Option<u64>, reason: &str) {
    let handle = app.clone();
    let reason = reason.to_string();
    let _ = app.run_on_main_thread(move || fail_main(&handle, id, unready_revision, &reason));
}

/// Disable ONLY the failed active instance. Identity validation and retirement share the settings
/// write critical section; there is no timeout-check / disable gap and no async guard.
fn fail_main(app: &AppHandle, id: SurfaceId, unready_revision: Option<u64>, reason: &str) {
    let state = app.state::<AppState>();
    let (previous, settings) = {
        let mut settings = state.settings.write();
        let Some(previous) = SURFACE.lock().retire(id, unready_revision) else { return; };
        let changed = settings.wallpaper.enabled;
        settings.wallpaper.enabled = false;
        if changed {
            if let Err(error) = settings.save(&state.db) { eprintln!("[winglass] could not persist wallpaper recovery: {error}"); }
        }
        (previous, changed.then(|| settings.clone()))
    };
    READY_CHANGED.notify_waiters();
    eprintln!("[winglass] wallpaper disabled: {reason}");
    super::sentinel::set_wallpaper_demand(false);
    destroy_surface(app, previous);
    if let Some(settings) = settings { let _ = app.emit("settings:changed", settings); }
}

fn destroy_surface(app: &AppHandle, previous: Surface) {
    // Resolve the UNIQUE label before touching its HWND; never act on a recycled HWND belonging
    // to another instance after Explorer has destroyed this child.
    if let Some(window) = app.get_webview_window(&previous.id.label()) {
        if let Ok(native) = window.hwnd() {
            unsafe {
                if IsWindow(Some(native)).as_bool() {
                    let _ = ShowWindow(native, SW_HIDE);
                    let _ = SetParent(native, None);
                }
            }
        }
        let _ = window.destroy();
    }
}

fn close_main(app: &AppHandle) {
    let previous = std::mem::take(&mut *SURFACE.lock());
    READY_CHANGED.notify_waiters();
    super::sentinel::set_wallpaper_demand(false);
    if previous.id.generation != 0 { destroy_surface(app, previous); }
}

pub fn shutdown(app: &AppHandle) {
    SHUTTING_DOWN.store(true, Ordering::SeqCst);
    super::sentinel::set_wallpaper_demand(false);
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || close_main(&handle));
}

/// Intentional closes retire before Destroyed arrives. An old label can never clear a new child.
pub fn on_destroyed(app: &AppHandle, label: &str) {
    let Some(generation) = label_generation(label) else { return; };
    let was_live = SURFACE.lock().retire(SurfaceId { generation, hwnd: 0 }, None).is_some();
    if was_live {
        READY_CHANGED.notify_waiters();
        super::sentinel::set_wallpaper_demand(false);
        if !SHUTTING_DOWN.load(Ordering::SeqCst) { request_reconcile(app); }
    }
}

pub fn request_reconcile(app: &AppHandle) {
    if SHUTTING_DOWN.load(Ordering::SeqCst) || !app.state::<AppState>().settings.read().wallpaper.enabled { return; }
    RECONCILE_AGAIN.store(true, Ordering::SeqCst);
    if RECONCILING.swap(true, Ordering::SeqCst) { return; }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        // Reconcile/recovery belongs to the same ordered settings stream as update_settings.
        // Otherwise a retry's error could land after a newer wallpaper settings command succeeded.
        // Lock order is always SETTINGS_UPDATE -> APPLY; ready/failure never waits on either.
        let _settings_update = crate::commands::SETTINGS_UPDATE.lock().await;
        loop {
            RECONCILE_AGAIN.store(false, Ordering::SeqCst);
            let mut error = None;
            // A shell restart broadcasts before all of its WorkerW windows exist. Three bounded,
            // one-shot retries (not a resident poll) allow Explorer to finish rebuilding them.
            for attempt in 0..3 {
                if attempt > 0 { tokio::time::sleep(Duration::from_millis(700 * attempt)).await; }
                match apply(&handle).await {
                    Ok(()) => { error = None; break; }
                    Err(e) => error = Some(e),
                }
            }
            if let Some(error) = error { error.recover(&handle).await; }
            if !RECONCILE_AGAIN.swap(false, Ordering::SeqCst) { break; }
        }
        RECONCILING.store(false, Ordering::SeqCst);
        // Close the tiny race between the last swap and clearing the running flag.
        if RECONCILE_AGAIN.load(Ordering::SeqCst) { request_reconcile(&handle); }
    });
}

pub fn on_event(app: &AppHandle, event: SentinelEvent) {
    match event {
        SentinelEvent::TaskbarRecreated | SentinelEvent::DisplayChanged => { request_reconcile(app); return; }
        SentinelEvent::SessionLocked(_) | SentinelEvent::DisplayPowerChanged(_) | SentinelEvent::Suspended(_) => {}
        SentinelEvent::ForegroundChanged(_) | SentinelEvent::WallpaperVisibilityChanged | SentinelEvent::PowerChanged => {
            if SURFACE.lock().id.hwnd == 0 { return; }
        }
        _ => return,
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        // Updating reasons is ordered with calculation/publication too: an earlier visibility
        // refresh can never emit a stale unpause after this session-lock transition.
        match event {
            SentinelEvent::SessionLocked(locked) => SESSION_LOCKED.store(locked, Ordering::SeqCst),
            SentinelEvent::DisplayPowerChanged(on) => DISPLAY_OFF.store(!on, Ordering::SeqCst),
            SentinelEvent::Suspended(suspended) => SUSPENDED.store(suspended, Ordering::SeqCst),
            _ => {}
        }
        refresh_pause_main(&handle, false);
    });
}

pub fn refresh_pause(app: &AppHandle) {
    if SURFACE.lock().id.hwnd == 0 { return; }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || refresh_pause_main(&handle, false));
}

/// Publication is always a complete layout/pause snapshot; pause-only changes keep its revision.
fn refresh_pause_main(app: &AppHandle, force_emit: bool) {
    let (enabled, battery_policy) = {
        let state = app.state::<AppState>();
        let settings = state.settings.read();
        (settings.wallpaper.enabled, settings.wallpaper.pause_on_battery)
    };
    let surface = SURFACE.lock().clone();
    let Some(layout) = surface.layout.as_ref() else { return; };
    if !enabled || surface.id.hwnd == 0 { return; }
    let mut power = SYSTEM_POWER_STATUS::default();
    let on_battery = battery_policy && unsafe { GetSystemPowerStatus(&mut power) }.is_ok() && power.ACLineStatus == 0;
    let global_pause = !surface.ready || should_pause(SESSION_LOCKED.load(Ordering::SeqCst), DISPLAY_OFF.load(Ordering::SeqCst), SUSPENDED.load(Ordering::SeqCst), on_battery, false);
    // Avoid even the bounded native walk while no display is permitted to animate.
    let covered = if global_pause || !super::sentinel::wallpaper_visibility_reliable() {
        vec![false; layout.displays.len()]
    } else { windows_cover(&surface, std::process::id()) };
    let paused = display_pauses(global_pause, &covered);
    let snapshot = {
        let mut current = SURFACE.lock();
        if current.id != surface.id || current.revision != surface.revision { return; }
        let changed = current.paused != paused;
        current.paused = paused;
        if force_emit || changed { current.snapshot().ok() } else { None }
    };
    if let Some(snapshot) = snapshot { let _ = app.emit_to(surface.id.label(), "wallpaper:state", snapshot); }
}

fn display_pauses(global_pause: bool, covered: &[bool]) -> Vec<bool> {
    covered.iter().map(|covered| global_pause || *covered).collect()
}

fn should_pause(locked: bool, display_off: bool, suspended: bool, battery: bool, covered: bool) -> bool {
    locked || display_off || suspended || battery || covered
}

const MAX_FRAGMENTS: usize = 128;
const MAX_COVER_WINDOWS: usize = 512;

/// Subtract an opaque rectangle from uncovered fragments. Overflow fails to PLAYING, never a
/// false pause. Exact edges preserve real holes; there is no tolerance that hides exposed pixels.
fn subtract(uncovered: &mut Vec<RECT>, cover: RECT) -> bool {
    let mut next = Vec::with_capacity(uncovered.len().min(MAX_FRAGMENTS));
    for area in uncovered.iter().copied() {
        let hit = RECT { left: area.left.max(cover.left), top: area.top.max(cover.top), right: area.right.min(cover.right), bottom: area.bottom.min(cover.bottom) };
        if hit.left >= hit.right || hit.top >= hit.bottom { next.push(area); }
        else {
            for part in [
                RECT { bottom: hit.top, ..area },
                RECT { top: hit.bottom, ..area },
                RECT { top: hit.top, bottom: hit.bottom, right: hit.left, ..area },
                RECT { top: hit.top, bottom: hit.bottom, left: hit.right, ..area },
            ] {
                if part.left < part.right && part.top < part.bottom { next.push(part); }
            }
        }
        if next.len() > MAX_FRAGMENTS { return false; }
    }
    *uncovered = next;
    true
}

fn uncovered_area(area: RECT) -> Vec<RECT> {
    if area.left < area.right && area.top < area.bottom { vec![area] } else { Vec::new() }
}

/// Union ALL opaque top-level windows ABOVE the desktop host, not just the foreground. This
/// covers snapped pairs, an app on a non-focused monitor, and a dialog over a maximized app.
/// Enumeration is event-driven and bounded, and uncertain/layered windows do not claim coverage.
fn opaque_bounds(window: HWND, surface: SurfaceId, own_process: u32) -> Option<RECT> {
    unsafe {
        if window.0 as isize == surface.hwnd || !IsWindowVisible(window).as_bool() || IsIconic(window).as_bool() { return None; }
        let mut process = 0;
        GetWindowThreadProcessId(window, Some(&mut process));
        // Our WebViews have transparent content even when their layered alpha is 255.
        if process == 0 || process == own_process { return None; }
        let mut class = [0u16; 128];
        let len = GetClassNameW(window, &mut class);
        let class = String::from_utf16_lossy(&class[..len.max(0) as usize]);
        if ["Progman", "WorkerW", "SHELLDLL_DefView", "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "#32769"].contains(&class.as_str()) { return None; }
        let ex = GetWindowLongPtrW(window, GWL_EXSTYLE) as u32;
        if ex & WS_EX_TRANSPARENT.0 != 0 { return None; }
        if ex & WS_EX_LAYERED.0 != 0 {
            let mut alpha = 0;
            let mut flags = Default::default();
            if GetLayeredWindowAttributes(window, None, Some(&mut alpha), Some(&mut flags)).is_err()
                || alpha != 255 || flags != LWA_ALPHA { return None; }
        }
        let mut cloaked = 0u32;
        if DwmGetWindowAttribute(window, DWMWA_CLOAKED, &mut cloaked as *mut _ as *mut _, std::mem::size_of_val(&cloaked) as u32).is_err()
            || cloaked != 0 { return None; }
        let mut rect = RECT::default();
        if DwmGetWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS, &mut rect as *mut _ as *mut _, std::mem::size_of::<RECT>() as u32).is_err()
            || dimensions(rect).is_err() { return None; }
        window_region_bounds(window, rect)
    }
}

fn window_region_bounds(window: HWND, frame: RECT) -> Option<RECT> {
    let mut region = RECT::default();
    match unsafe { GetWindowRgnBox(window, &mut region) }.0 {
        0 => Some(frame),
        kind if kind == SIMPLEREGION.0 => {
            // Chromium can give maximized windows a rectangular region, in window-local pixels.
            let mut window_rect = RECT::default();
            unsafe { GetWindowRect(window, &mut window_rect) }.ok()?;
            let clipped = RECT {
                left: frame.left.max(window_rect.left.checked_add(region.left)?),
                top: frame.top.max(window_rect.top.checked_add(region.top)?),
                right: frame.right.min(window_rect.left.checked_add(region.right)?),
                bottom: frame.bottom.min(window_rect.top.checked_add(region.bottom)?),
            };
            dimensions(clipped).ok().map(|_| clipped)
        }
        _ => None,
    }
}

fn work_area(display: &DisplayArea) -> RECT {
    if dimensions(display.work).is_ok() && contains(display.bounds, display.work) { display.work } else { display.bounds }
}

fn coverage_by_display(layout: &Layout, windows: &[RECT]) -> Vec<bool> {
    layout.displays.iter().map(|display| {
        let mut uncovered = uncovered_area(work_area(display));
        if uncovered.is_empty() { return false; }
        for rect in windows {
            if !subtract(&mut uncovered, *rect) { return false; }
            if uncovered.is_empty() { return true; }
        }
        false
    }).collect()
}

fn desktop_icon_owner(window: HWND) -> bool {
    unsafe {
        if !IsWindowVisible(window).as_bool() || FindWindowExW(Some(window), None, w!("SHELLDLL_DefView"), None).is_err() { return false; }
        let mut class = [0u16; 128];
        let len = GetClassNameW(window, &mut class).max(0) as usize;
        matches!(String::from_utf16_lossy(&class[..len]).as_str(), "Progman" | "WorkerW")
    }
}

fn windows_cover(surface: &Surface, own_process: u32) -> Vec<bool> {
    let Some(layout) = surface.layout.as_ref() else { return Vec::new(); };
    let playing = || vec![false; layout.displays.len()];
    if surface.host == 0 || !unsafe { IsWindow(Some(hwnd(surface.host))) }.as_bool() { return playing(); }
    // GetTopWindow walks TOP-LEVEL Z order. A nested WorkerW can never be encountered there:
    // stop at its root (Progman), not at the WorkerW child, or apps below it could count as cover.
    let root = unsafe { GetAncestor(hwnd(surface.host), GA_ROOT) };
    if root.0.is_null() { return playing(); }
    let mut next = unsafe { GetTopWindow(None) }.ok();
    let mut covers = Vec::new();
    for _ in 0..MAX_COVER_WINDOWS {
        let Some(window) = next else { return playing(); };
        if window == root { return coverage_by_display(layout, &covers); }
        // Show Desktop can raise the icon owner independently of a legacy wallpaper WorkerW.
        if desktop_icon_owner(window) {
            return coverage_by_display(layout, &covers);
        }
        if let Some(rect) = opaque_bounds(window, surface.id, own_process) { covers.push(rect); }
        next = unsafe { GetWindow(window, GW_HWNDNEXT) }.ok();
    }
    // An uncertain/truncated enumeration cannot establish coverage on any monitor.
    playing()
}

fn contains(outer: RECT, inner: RECT) -> bool {
    dimensions(outer).is_ok() && dimensions(inner).is_ok()
        && outer.left <= inner.left && outer.top <= inner.top && outer.right >= inner.right && outer.bottom >= inner.bottom
}

fn client_screen_rect(window: HWND) -> Option<RECT> {
    unsafe {
        let mut client = RECT::default();
        GetClientRect(window, &mut client).ok()?;
        let mut origin = POINT { x: client.left, y: client.top };
        let mut end = POINT { x: client.right, y: client.bottom };
        if !ClientToScreen(window, &mut origin).as_bool() || !ClientToScreen(window, &mut end).as_bool() { return None; }
        Some(RECT { left: origin.x, top: origin.y, right: end.x, bottom: end.y })
    }
}

/// A child cannot render outside ANY ancestor's client rectangle. Checking only its own requested
/// size would silently clip secondary monitors even if SetWindowPos succeeded. Bound the walk.
fn client_chain_covers(window: HWND, bounds: RECT) -> bool {
    let mut current = window;
    for _ in 0..MAX_PARENT_DEPTH {
        if !unsafe { IsWindow(Some(current)) }.as_bool()
            || !client_screen_rect(current).is_some_and(|client| contains(client, bounds)) { return false; }
        // Top-level owned windows may have a GetParent owner; use WS_CHILD to stop at the root.
        if unsafe { GetWindowLongPtrW(current, GWL_STYLE) } & WS_CHILD.0 as isize == 0 { return true; }
        let Ok(parent) = (unsafe { GetParent(current) }) else { return false; };
        current = parent;
    }
    false
}

/// At readiness Wry's actual WebView2 container must fill the union, not only the outer Tauri HWND.
/// Do not inspect Chromium's auxiliary input/IME HWNDs: they may intentionally be tiny or hidden.
fn renderer_covers(native: HWND, bounds: RECT) -> bool {
    struct Search { bounds: RECT, visited: usize, found: bool, valid: bool }
    unsafe extern "system" fn enumerate(child: HWND, param: LPARAM) -> BOOL {
        let search = unsafe { &mut *(param.0 as *mut Search) };
        search.visited += 1;
        if search.visited > MAX_HOST_WINDOWS { search.valid = false; return BOOL(0); }
        let mut class = [0u16; 128];
        let len = unsafe { GetClassNameW(child, &mut class) }.max(0) as usize;
        let class = String::from_utf16_lossy(&class[..len]);
        if class == "WRY_WEBVIEW" {
            search.found = true;
            if client_screen_rect(child) != Some(search.bounds) || !client_chain_covers(child, search.bounds) {
                search.valid = false;
                return BOOL(0);
            }
        }
        BOOL(1)
    }
    let mut search = Search { bounds, visited: 0, found: false, valid: true };
    unsafe { let _ = EnumChildWindows(Some(native), Some(enumerate), LPARAM(&mut search as *mut _ as isize)); }
    search.found && search.valid
}

/// Discover a visible host behind the icon view, never an overlay. Current Windows 11 uses
/// Progman -> SHELLDLL_DefView -> WorkerW; older builds use a sibling or top-level WorkerW.
/// Every candidate must contain the entire physical desktop through its parent/client chain.
fn desktop_host(bounds: RECT) -> Result<HWND, String> {
    unsafe {
        let progman = FindWindowW(w!("Progman"), None).map_err(|_| "Explorer desktop is not available".to_string())?;
        let mut result = 0usize;
        let _ = SendMessageTimeoutW(progman, SPAWN_WORKERW, WPARAM(0), LPARAM(0), SMTO_ABORTIFHUNG, 1000, Some(&mut result));
        struct Search { visited: usize, nested: Vec<isize>, legacy: Vec<isize>, icon_owner: isize }
        unsafe extern "system" fn enumerate(top: HWND, param: LPARAM) -> BOOL {
            let search = unsafe { &mut *(param.0 as *mut Search) };
            search.visited += 1;
            if search.visited > MAX_HOST_WINDOWS { return BOOL(0); }
            if let Ok(icon_view) = unsafe { FindWindowExW(Some(top), None, w!("SHELLDLL_DefView"), None) } {
                search.icon_owner = top.0 as isize;
                // Prefer the real nested Win11 host, not a dormant/invisible peer WorkerW.
                if let Ok(worker) = unsafe { FindWindowExW(Some(icon_view), None, w!("WorkerW"), None) } {
                    search.nested.push(worker.0 as isize);
                }
                if let Ok(worker) = unsafe { FindWindowExW(Some(top), Some(icon_view), w!("WorkerW"), None) } {
                    search.nested.push(worker.0 as isize);
                }
                if let Ok(worker) = unsafe { FindWindowExW(None, Some(top), w!("WorkerW"), None) } {
                    search.legacy.push(worker.0 as isize);
                }
            }
            BOOL(1)
        }
        let mut search = Search { visited: 0, nested: Vec::new(), legacy: Vec::new(), icon_owner: 0 };
        let _ = EnumWindows(Some(enumerate), LPARAM(&mut search as *mut _ as isize));
        for raw in search.nested.into_iter().chain(search.legacy) {
            let worker = hwnd(raw);
            if IsWindowVisible(worker).as_bool()
                && FindWindowExW(Some(worker), None, w!("SHELLDLL_DefView"), None).is_err()
                && FindWindowExW(Some(worker), None, w!("SysListView32"), None).is_err()
                && client_chain_covers(worker, bounds) { return Ok(worker); }
        }
        // Conservative fallback only when Progman actually owns DefView. HWND_BOTTOM keeps the
        // wallpaper child below its icon view. No Explorer window is resized or reparented.
        if search.icon_owner == progman.0 as isize && IsWindowVisible(progman).as_bool()
            && client_chain_covers(progman, bounds) { return Ok(progman); }
        Err("this Explorer layout has no safe wallpaper host covering all displays".into())
    }
}

/// SetParent returns the PREVIOUS parent, which is NULL for a successfully attached top-level
/// window. The generated windows-rs Result treats that normal NULL as Err; verify the new parent
/// instead of rejecting a valid first attachment on shells that return NULL.
fn reparent(native: HWND, host: HWND) -> Result<(), String> {
    unsafe {
        if GetParent(native).ok() == Some(host) { return Ok(()); }
        let result = SetParent(native, Some(host));
        if GetParent(native).ok() == Some(host) { Ok(()) }
        else { Err(format!("could not attach wallpaper behind desktop icons: {result:?}")) }
    }
}

/// Enumerate physical desktop monitors, independent of dock selection and DPI-scaled UI names.
/// MONITORINFOEXW's device key remains stable across enumeration order / primary-monitor changes.
fn display_layout() -> Result<Layout, String> {
    struct Search { displays: Vec<DisplayArea>, failed: bool }
    unsafe extern "system" fn enumerate(monitor: HMONITOR, _dc: HDC, _rect: *mut RECT, param: LPARAM) -> BOOL {
        let search = unsafe { &mut *(param.0 as *mut Search) };
        if search.displays.len() >= MAX_DISPLAYS { search.failed = true; return BOOL(0); }
        let mut info = MONITORINFOEXW::default();
        info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        if !unsafe { GetMonitorInfoW(monitor, &mut info.monitorInfo) }.as_bool() {
            search.failed = true;
            return BOOL(0);
        }
        let end = info.szDevice.iter().position(|c| *c == 0).unwrap_or(info.szDevice.len());
        search.displays.push(DisplayArea { id: String::from_utf16_lossy(&info.szDevice[..end]), bounds: info.monitorInfo.rcMonitor, work: info.monitorInfo.rcWork });
        BOOL(1)
    }
    let mut search = Search { displays: Vec::new(), failed: false };
    if !unsafe { EnumDisplayMonitors(None, None, Some(enumerate), LPARAM(&mut search as *mut _ as isize)) }.as_bool() || search.failed {
        return Err("could not enumerate every physical wallpaper display".into());
    }
    Layout::new(search.displays)
}

fn attach(app: &AppHandle, window: &WebviewWindow) -> Result<(), String> {
    let id = calling_surface(window)?;
    let layout = display_layout()?;
    let previous = SURFACE.lock().clone();
    if previous.layout.as_ref() == Some(&layout) && attached(&previous, id) {
        refresh_pause_main(app, true);
        return Ok(());
    }
    let native = hwnd(id.hwnd);
    let host = desktop_host(layout.bounds)?;
    let (width, height) = dimensions(layout.bounds)?;
    unsafe {
        if !IsWindow(Some(native)).as_bool() { return Err("wallpaper surface was destroyed by Explorer".into()); }
        let _ = ShowWindow(native, SW_HIDE);
        let style = GetWindowLongPtrW(native, GWL_STYLE);
        SetWindowLongPtrW(native, GWL_STYLE, (style & !(WS_POPUP.0 as isize)) | (WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS).0 as isize);
        let ex = GetWindowLongPtrW(native, GWL_EXSTYLE);
        SetWindowLongPtrW(native, GWL_EXSTYLE, (ex & !((WS_EX_TOPMOST | WS_EX_APPWINDOW).0 as isize)) | (WS_EX_TOOLWINDOW | WS_EX_LAYERED | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT).0 as isize);
        // WS_EX_TRANSPARENT on a layered child passes input to Explorer; alpha stays fully opaque.
        SetLayeredWindowAttributes(native, COLORREF(0), 255, LWA_ALPHA).map_err(|e| e.to_string())?;
        reparent(native, host)?;
        let mut origin = POINT { x: layout.bounds.left, y: layout.bounds.top };
        if !ScreenToClient(host, &mut origin).as_bool() { return Err("could not map wallpaper desktop coordinates".into()); }
        SetWindowPos(native, Some(HWND_BOTTOM), origin.x, origin.y, width as i32, height as i32,
            SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_FRAMECHANGED).map_err(|e| e.to_string())?;
    }
    if client_screen_rect(native) != Some(layout.bounds) || !client_chain_covers(native, layout.bounds) {
        return Err("desktop host/client chain clips the physical wallpaper desktop".into());
    }
    let revision = LAYOUT.lock().update(&layout);
    let (changed, ready) = {
        let mut current = SURFACE.lock();
        if !current.accepts(id) { return Err("obsolete wallpaper instance".into()); }
        let changed = current.set_layout(id, host.0 as isize, layout, revision);
        (changed, current.ready)
    };
    if changed {
        READY_CHANGED.notify_waiters();
        arm_ready_timeout(app, id, revision);
    }
    // The getter can attach before build() returns. Reattachment must not reset that first paint.
    if ready {
        let surface = SURFACE.lock().clone();
        if !renderer_covers(native, surface.layout.as_ref().expect("attached layout").bounds) {
            return Err("WebView client chain clips the physical wallpaper desktop".into());
        }
        unsafe { let _ = ShowWindow(native, SW_SHOWNOACTIVATE); }
    }
    refresh_pause_main(app, true);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::UI::HiDpi::{DPI_AWARENESS_CONTEXT, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetThreadDpiAwarenessContext};
    static COVERAGE_TEST: Mutex<()> = Mutex::new(());

    struct PhysicalPixels(DPI_AWARENESS_CONTEXT);
    impl PhysicalPixels {
        fn enter() -> Self { Self(unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) }) }
    }
    impl Drop for PhysicalPixels {
        fn drop(&mut self) { unsafe { SetThreadDpiAwarenessContext(self.0); } }
    }

    #[test]
    fn attaching_a_previously_unparented_window_accepts_the_null_previous_parent() {
        use windows::Win32::UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow};
        unsafe {
            // Hidden, test-owned HWNDs only: never touch Explorer or a running app.
            let host = CreateWindowExW(Default::default(), w!("STATIC"), w!("wallpaper-test-host"), WS_POPUP, 0, 0, 8, 8, None, None, None, None).unwrap();
            let child = CreateWindowExW(Default::default(), w!("STATIC"), w!("wallpaper-test-child"), WS_POPUP, 0, 0, 8, 8, None, None, None, None).unwrap();
            assert!(GetParent(child).is_err()); // NULL popup owner, not a native failure
            // Production sets WS_CHILD before parenting; GetParent on WS_POPUP reports its owner
            // rather than its actual parent, so match that ordering here too.
            let style = GetWindowLongPtrW(child, GWL_STYLE);
            SetWindowLongPtrW(child, GWL_STYLE, (style & !(WS_POPUP.0 as isize)) | WS_CHILD.0 as isize);
            reparent(child, host).unwrap();
            assert_eq!(GetParent(child).unwrap(), host);
            reparent(child, host).unwrap(); // repeated reattachment is harmless
            DestroyWindow(child).unwrap();
            DestroyWindow(host).unwrap();
        }
    }

    fn union_covers(area: RECT, windows: &[RECT]) -> bool {
        let mut uncovered = uncovered_area(area);
        if uncovered.is_empty() { return false; }
        for window in windows {
            if !subtract(&mut uncovered, *window) { return false; }
        }
        uncovered.is_empty()
    }

    #[test]
    fn rectangular_window_regions_clip_coverage_but_holes_never_claim_it() {
        use windows::Win32::Graphics::Gdi::{CombineRgn, CreateRectRgn, DeleteObject, RGN_DIFF, SetWindowRgn};
        use windows::Win32::UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow};
        let _physical = PhysicalPixels::enter();
        unsafe {
            let window = CreateWindowExW(Default::default(), w!("STATIC"), w!("wallpaper-region-test"), WS_POPUP,
                -30000, -30000, 400, 300, None, None, None, None).unwrap();
            let mut frame = RECT::default();
            GetWindowRect(window, &mut frame).unwrap();
            assert_eq!(window_region_bounds(window, frame), Some(frame));
            let full = CreateRectRgn(0, 0, 400, 300);
            assert_ne!(SetWindowRgn(window, Some(full), false), 0);
            assert_eq!(window_region_bounds(window, frame), Some(frame));
            let inset = CreateRectRgn(1, 2, 399, 298);
            assert_ne!(SetWindowRgn(window, Some(inset), false), 0);
            assert_eq!(window_region_bounds(window, frame), Some(RECT {
                left: frame.left + 1, top: frame.top + 2, right: frame.right - 1, bottom: frame.bottom - 2,
            }));
            let outside = RECT { left: frame.left - 20, top: frame.top - 20, right: frame.right + 20, bottom: frame.bottom + 20 };
            assert_eq!(window_region_bounds(window, outside), window_region_bounds(window, frame));
            let holes = CreateRectRgn(0, 0, 400, 300);
            let hole = CreateRectRgn(100, 100, 200, 200);
            assert_eq!(CombineRgn(Some(holes), Some(holes), Some(hole), RGN_DIFF).0, 3);
            let _ = DeleteObject(hole.into());
            assert_ne!(SetWindowRgn(window, Some(holes), false), 0);
            assert_eq!(window_region_bounds(window, frame), None);
            let empty = CreateRectRgn(0, 0, 0, 0);
            assert_ne!(SetWindowRgn(window, Some(empty), false), 0);
            assert_eq!(window_region_bounds(window, frame), None);
            DestroyWindow(window).unwrap();
        }
    }

    #[test]
    fn native_window_coverage_resumes_on_resize_hide_minimize_destroy_and_desktop_z_order() {
        let _serial = COVERAGE_TEST.lock();
        use windows::Win32::UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow, HWND_TOP, LWA_COLORKEY, SW_MINIMIZE, SWP_NOZORDER};
        let _physical = PhysicalPixels::enter();
        unsafe {
            let host = CreateWindowExW(Default::default(), w!("STATIC"), w!("wallpaper-coverage-host"), WS_POPUP,
                -30000, -30000, 400, 300, None, None, None, None).unwrap();
            let cover = CreateWindowExW(Default::default(), w!("STATIC"), w!("wallpaper-coverage-app"), WS_POPUP,
                -30000, -30000, 400, 300, None, None, None, None).unwrap();
            let mut bounds = RECT::default();
            GetWindowRect(cover, &mut bounds).unwrap();
            let layout = Layout::new(vec![DisplayArea { id: "test-offscreen".into(), bounds, work: bounds }]).unwrap();
            let surface = Surface { host: host.0 as isize, layout: Some(layout), ..Surface::default() };
            let flags = SWP_NOACTIVATE | SWP_NOOWNERZORDER;
            SetWindowPos(host, Some(HWND_TOP), bounds.left, bounds.top, 400, 300, flags).unwrap();
            let _ = ShowWindow(cover, SW_SHOWNOACTIVATE);
            SetWindowPos(cover, Some(HWND_TOP), bounds.left, bounds.top, 400, 300, flags).unwrap();
            assert_eq!(opaque_bounds(cover, surface.id, 0), Some(bounds), "visible offscreen fixture must expose valid DWM bounds");
            assert_eq!(windows_cover(&surface, std::process::id()), [false]);
            assert_eq!(windows_cover(&surface, 0), [true]);
            SetWindowLongPtrW(cover, GWL_EXSTYLE, WS_EX_TRANSPARENT.0 as isize);
            assert_eq!(windows_cover(&surface, 0), [false]);
            SetWindowLongPtrW(cover, GWL_EXSTYLE, WS_EX_LAYERED.0 as isize);
            SetLayeredWindowAttributes(cover, COLORREF(0), 128, LWA_ALPHA).unwrap();
            assert_eq!(windows_cover(&surface, 0), [false]);
            SetLayeredWindowAttributes(cover, COLORREF(0), 255, LWA_ALPHA).unwrap();
            assert_eq!(windows_cover(&surface, 0), [true]);
            SetLayeredWindowAttributes(cover, COLORREF(0), 255, LWA_COLORKEY).unwrap();
            assert_eq!(opaque_bounds(cover, surface.id, 0), None, "color-keyed windows cannot establish opaque coverage");
            assert_eq!(windows_cover(&surface, 0), [false]);
            SetWindowLongPtrW(cover, GWL_EXSTYLE, 0);
            SetWindowPos(cover, None, bounds.left, bounds.top, 399, 300, flags | SWP_NOZORDER).unwrap();
            assert_eq!(windows_cover(&surface, 0), [false]);
            SetWindowPos(cover, None, bounds.left, bounds.top, 400, 300, flags | SWP_NOZORDER).unwrap();
            assert_eq!(windows_cover(&surface, 0), [true]);
            let _ = ShowWindow(cover, SW_HIDE);
            assert_eq!(windows_cover(&surface, 0), [false]);
            let _ = ShowWindow(cover, SW_SHOWNOACTIVATE);
            assert_eq!(windows_cover(&surface, 0), [true]);
            let _ = ShowWindow(cover, SW_MINIMIZE);
            assert_eq!(windows_cover(&surface, 0), [false]);
            let _ = ShowWindow(cover, SW_SHOWNOACTIVATE);
            SetWindowPos(cover, Some(HWND_TOP), bounds.left, bounds.top, 400, 300, flags).unwrap();
            assert_eq!(windows_cover(&surface, 0), [true]);
            SetWindowPos(host, Some(HWND_TOP), bounds.left, bounds.top, 400, 300, flags).unwrap();
            assert_eq!(windows_cover(&surface, 0), [false]);
            SetWindowPos(cover, Some(HWND_TOP), bounds.left, bounds.top, 400, 300, flags).unwrap();
            assert_eq!(windows_cover(&surface, 0), [true]);
            DestroyWindow(cover).unwrap();
            assert_eq!(windows_cover(&surface, 0), [false]);
            DestroyWindow(host).unwrap();
        }
    }

    #[test]
    fn native_icon_owner_cutoff_and_nested_hosts_ignore_apps_behind_the_desktop() {
        let _serial = COVERAGE_TEST.lock();
        use windows::Win32::System::LibraryLoader::GetModuleHandleW;
        use windows::Win32::UI::WindowsAndMessaging::{CreateWindowExW, DefWindowProcW, DestroyWindow, HWND_TOP, RegisterClassW, UnregisterClassW, WNDCLASSW, WS_VISIBLE};
        unsafe extern "system" fn procedure(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> windows::Win32::Foundation::LRESULT {
            unsafe { DefWindowProcW(window, message, wparam, lparam) }
        }
        let _physical = PhysicalPixels::enter();
        unsafe {
            let instance = GetModuleHandleW(None).unwrap();
            let class = w!("SHELLDLL_DefView");
            for name in [class, w!("WorkerW")] {
                assert_ne!(RegisterClassW(&WNDCLASSW { lpfnWndProc: Some(procedure), hInstance: instance.into(), lpszClassName: name, ..Default::default() }), 0);
            }
            let host = CreateWindowExW(Default::default(), w!("STATIC"), w!("wallpaper-nested-host"), WS_POPUP,
                -30000, -30000, 400, 300, None, None, None, None).unwrap();
            let nested = CreateWindowExW(Default::default(), w!("STATIC"), w!("wallpaper-nested-worker"), WS_CHILD,
                0, 0, 400, 300, Some(host), None, None, None).unwrap();
            let icons = CreateWindowExW(Default::default(), w!("WorkerW"), w!("wallpaper-icon-owner"), WS_POPUP,
                -30000, -30000, 400, 300, None, None, Some(instance.into()), None).unwrap();
            CreateWindowExW(Default::default(), class, w!("wallpaper-test-icons"), WS_CHILD | WS_VISIBLE,
                0, 0, 400, 300, Some(icons), None, Some(instance.into()), None).unwrap();
            let cover = CreateWindowExW(Default::default(), w!("STATIC"), w!("wallpaper-desktop-app"), WS_POPUP,
                -30000, -30000, 400, 300, None, None, None, None).unwrap();
            CreateWindowExW(Default::default(), class, w!("wallpaper-file-explorer-view"), WS_CHILD | WS_VISIBLE,
                0, 0, 400, 300, Some(cover), None, Some(instance.into()), None).unwrap();
            let mut bounds = RECT::default();
            GetWindowRect(cover, &mut bounds).unwrap();
            let layout = Layout::new(vec![DisplayArea { id: "test-offscreen".into(), bounds, work: bounds }]).unwrap();
            let surface = Surface { host: nested.0 as isize, layout: Some(layout), ..Surface::default() };
            let flags = SWP_NOACTIVATE | SWP_NOOWNERZORDER;
            SetWindowPos(host, Some(HWND_TOP), bounds.left, bounds.top, 400, 300, flags).unwrap();
            let _ = ShowWindow(icons, SW_SHOWNOACTIVATE);
            let _ = ShowWindow(cover, SW_SHOWNOACTIVATE);
            assert!(desktop_icon_owner(icons));
            assert!(!desktop_icon_owner(cover));
            SetWindowPos(cover, Some(HWND_TOP), bounds.left, bounds.top, 400, 300, flags).unwrap();
            assert_eq!(windows_cover(&surface, 0), [true]);
            SetWindowPos(icons, Some(HWND_TOP), bounds.left, bounds.top, 400, 300, flags).unwrap();
            assert_eq!(windows_cover(&surface, 0), [false]);
            SetWindowPos(cover, Some(HWND_TOP), bounds.left, bounds.top, 400, 300, flags).unwrap();
            assert_eq!(windows_cover(&surface, 0), [true]);
            DestroyWindow(cover).unwrap();
            assert_eq!(windows_cover(&surface, 0), [false]);
            DestroyWindow(icons).unwrap();
            DestroyWindow(host).unwrap();
            UnregisterClassW(class, Some(instance.into())).unwrap();
            UnregisterClassW(w!("WorkerW"), Some(instance.into())).unwrap();
        }
    }

    #[test]
    fn snapped_union_covers_negative_monitor_but_a_real_hole_keeps_playing() {
        let screen = RECT { left: -1920, top: -300, right: 0, bottom: 780 };
        let work = RECT { bottom: 732, ..screen };
        let left = RECT { right: -960, ..work };
        let right = RECT { left: -960, ..work };
        assert!(union_covers(work, &[left, right]));
        assert!(!union_covers(screen, &[left, right]));
        assert!(!union_covers(work, &[left, RECT { left: -959, ..right }]));
        assert!(!union_covers(work, &[RECT { left: 0, top: 0, right: 1920, bottom: 1080 }]));
        assert!(!union_covers(RECT::default(), &[screen]));
    }

    #[test]
    fn background_maximized_app_counts_even_with_a_small_foreground_dialog() {
        let work = RECT { left: 0, top: 0, right: 1920, bottom: 1032 };
        let dialog = RECT { left: 700, top: 300, right: 1200, bottom: 700 };
        assert!(!union_covers(work, &[dialog]));
        assert!(union_covers(work, &[dialog, work]));
        assert!(union_covers(work, &[work, dialog]));
    }

    #[test]
    fn rectangle_union_matches_pixel_coverage_with_negative_coordinates_and_overlaps() {
        let area = RECT { left: -12, top: -8, right: 12, bottom: 8 };
        let mut seed = 0x5747u32;
        let mut coordinate = || {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            (seed % 49) as i32 - 24
        };
        for _ in 0..400 {
            let windows: Vec<_> = (0..12).map(|_| {
                let (x1, x2, y1, y2) = (coordinate(), coordinate(), coordinate(), coordinate());
                RECT { left: x1.min(x2), right: x1.max(x2), top: y1.min(y2), bottom: y1.max(y2) }
            }).collect();
            let expected = (area.left..area.right).all(|x| (area.top..area.bottom).all(|y| {
                windows.iter().any(|r| r.left <= x && x < r.right && r.top <= y && y < r.bottom)
            }));
            assert_eq!(union_covers(area, &windows), expected, "{windows:?}");
        }
    }

    #[test]
    fn fragment_budget_fails_to_playing_instead_of_claiming_coverage() {
        let work = RECT { left: 0, top: 0, right: 1000, bottom: 1000 };
        let mut uncovered = vec![work];
        let mut exceeded = false;
        for x in (1..500).step_by(2) {
            if !subtract(&mut uncovered, RECT { left: x, right: x + 1, ..work }) {
                exceeded = true;
                break;
            }
        }
        assert!(exceeded);
        assert!(!uncovered.is_empty());
    }

    #[test]
    fn stale_ready_failure_destroy_and_timeout_cannot_retire_a_replacement() {
        let old = SurfaceId { generation: 7, hwnd: 123 };
        // HWND reuse is deliberate: generation + exact unique label remains authoritative.
        let current = SurfaceId { generation: 8, hwnd: 123 };
        let mut surface = Surface { id: current, ..Surface::default() };
        assert!(!surface.accepts(old));
        assert!(surface.retire(old, None).is_none());
        assert!(surface.retire(SurfaceId { hwnd: 0, ..old }, Some(0)).is_none());
        assert_eq!(surface.id, current);
        assert!(!surface.accepts(SurfaceId { hwnd: 999, ..current }));
        assert!(surface.retire(current, None).is_some());
        assert!(surface.retire(current, None).is_none());
        assert!(!surface.accepts(old));
        assert_ne!(old.label(), current.label());
    }

    #[test]
    fn timeout_checks_readiness_and_retirement_in_one_transition() {
        let id = SurfaceId { generation: 3, hwnd: 42 };
        let mut surface = Surface { id, revision: 6, ready: true, ..Surface::default() };
        assert!(surface.retire(SurfaceId { hwnd: 0, ..id }, Some(6)).is_none());
        assert_eq!(surface.id, id);
        surface.ready = false;
        assert!(surface.retire(SurfaceId { hwnd: 0, ..id }, Some(5)).is_none());
        assert!(surface.retire(SurfaceId { hwnd: 0, ..id }, Some(6)).is_some());
        assert_eq!(surface.id.generation, 0);
    }

    #[test]
    fn pending_instance_accepts_early_first_paint_but_labels_are_strict() {
        let surface = Surface { id: SurfaceId { generation: 9, hwnd: 0 }, ..Surface::default() };
        assert!(surface.accepts(SurfaceId { generation: 9, hwnd: 123 }));
        assert!(!surface.accepts(SurfaceId { generation: 8, hwnd: 123 }));
        assert!(is_wallpaper_label("wallpaper-9"));
        for invalid in ["wallpaper", "wallpaper-0", "wallpaper-09", "wallpaper-+9", "wallpaper-settings", "dock"] {
            assert!(!is_wallpaper_label(invalid));
        }
    }

    fn display(id: &str, left: i32, top: i32, right: i32, bottom: i32) -> DisplayArea {
        let bounds = RECT { left, top, right, bottom };
        DisplayArea { id: id.into(), bounds, work: RECT { bottom: bottom - 48, ..bounds } }
    }

    fn dual_layout() -> Layout {
        Layout::new(vec![display(r"\\.\DISPLAY2", 0, 0, 2560, 1440), display(r"\\.\DISPLAY1", -1440, -1120, 0, 1440)]).unwrap()
    }

    #[test]
    fn layout_union_uses_all_physical_monitors_including_negative_portrait_coordinates() {
        let layout = dual_layout();
        assert_eq!(layout.bounds, RECT { left: -1440, top: -1120, right: 2560, bottom: 1440 });
        assert_eq!(dimensions(layout.bounds).unwrap(), (4000, 2560));
        assert_eq!(layout.displays.iter().map(|d| d.id.as_str()).collect::<Vec<_>>(), [r"\\.\DISPLAY1", r"\\.\DISPLAY2"]);
        let mut reordered = layout.displays.clone();
        reordered.reverse();
        assert_eq!(Layout::new(reordered).unwrap(), layout);
        assert!(contains(layout.bounds, layout.displays[0].bounds));
        assert!(!contains(layout.displays[1].bounds, layout.bounds)); // a primary-only parent clips
    }

    #[test]
    fn layout_rejects_empty_duplicate_zero_size_and_signed_dimension_overflow() {
        assert!(Layout::new(Vec::new()).is_err());
        let one = display("physical-1", 0, 0, 1920, 1080);
        assert!(Layout::new(vec![one.clone(), one]).is_err());
        assert!(Layout::new(vec![display("", 0, 0, 1920, 1080)]).is_err());
        assert!(Layout::new(vec![display("physical-1", 0, 0, 0, 1080)]).is_err());
        assert!(Layout::new(vec![display("physical-1", 10, 0, 0, 1080)]).is_err());
        assert!(Layout::new(vec![display("physical-1", i32::MIN, 0, i32::MAX, 1080)]).is_err());
        // Each rectangle fits individually but their union cannot be passed to SetWindowPos.
        assert!(Layout::new(vec![display("left", i32::MIN, 0, -1, 1080), display("right", 0, 0, i32::MAX, 1080)]).is_err());
    }

    #[test]
    fn revision_is_stable_across_order_pause_and_generation_but_tracks_topology_bounds_and_work() {
        let layout = dual_layout();
        let mut version = LayoutRevision::default();
        assert_eq!(version.update(&layout), 1);
        assert_eq!(version.update(&layout.clone()), 1);
        let id = SurfaceId { generation: 1, hwnd: 123 };
        let mut surface = Surface::default();
        assert!(surface.set_layout(id, 456, layout.clone(), version.update(&layout)));
        surface.ready = true;
        surface.paused = vec![false, true];
        assert!(!surface.set_layout(id, 456, layout.clone(), version.update(&layout)));
        assert!(surface.ready);
        assert_eq!(surface.paused, [false, true]);
        // A replacement renderer still gets the same layout revision, but needs its own first draw.
        let mut replacement = Surface::default();
        replacement.set_layout(SurfaceId { generation: 2, ..id }, 456, layout.clone(), version.update(&layout));
        assert_eq!(replacement.revision, 1);
        assert!(!replacement.ready);
        assert_eq!(replacement.paused, [true, true]);
        let mut changed = layout.clone();
        changed.displays[0].work.bottom -= 1;
        assert_eq!(version.update(&changed), 2);
        changed.displays[0].bounds.top -= 10;
        let changed = Layout::new(changed.displays).unwrap();
        assert_eq!(version.update(&changed), 3);
        let single = Layout::new(vec![changed.displays[1].clone()]).unwrap();
        assert_eq!(version.update(&single), 4);
        let mut different_key = single.clone();
        different_key.displays[0].id = "replacement-physical-device".into();
        assert_eq!(version.update(&different_key), 5);
    }

    #[test]
    fn readiness_requires_attached_current_generation_and_revision_and_preserves_early_paint() {
        let id = SurfaceId { generation: 7, hwnd: 123 };
        let layout = dual_layout();
        let mut surface = Surface { id: SurfaceId { hwnd: 0, ..id }, ..Surface::default() };
        assert!(!surface.accept_ready(id, 1)); // getter has not attached yet
        assert!(surface.set_layout(id, 456, layout.clone(), 1));
        assert!(!surface.accept_ready(SurfaceId { generation: 6, ..id }, 1));
        assert!(!surface.accept_ready(SurfaceId { hwnd: 999, ..id }, 1));
        assert!(!surface.accept_ready(id, 0));
        assert!(!surface.accept_ready(id, 2));
        assert!(!surface.ready);
        assert!(surface.accept_ready(id, 1)); // all canvases' one shared acknowledgement
        assert!(!surface.set_layout(id, 456, layout.clone(), 1)); // build finishes after getter/paint
        assert!(surface.ready);
        let single = Layout::new(vec![layout.displays[0].clone()]).unwrap();
        assert!(surface.set_layout(id, 456, single, 2));
        assert!(!surface.ready);
        assert_eq!(surface.paused, [true]);
        assert!(!surface.accept_ready(id, 1));
        assert!(surface.retire(id, Some(1)).is_none()); // old timeout cannot retire the new layout
        assert!(surface.accept_ready(id, 2));
        assert!(surface.retire(id, Some(2)).is_none()); // timely first paint wins the timeout race
    }

    #[test]
    fn independent_monitor_coverage_and_global_reasons_produce_per_display_pause_state() {
        let layout = dual_layout();
        let portrait = work_area(&layout.displays[0]);
        let landscape = work_area(&layout.displays[1]);
        let left_half = RECT { right: landscape.right / 2, ..landscape };
        let right_half = RECT { left: landscape.right / 2, ..landscape };
        assert_eq!(coverage_by_display(&layout, &[portrait]), [true, false]);
        assert_eq!(coverage_by_display(&layout, &[left_half, right_half]), [false, true]);
        assert_eq!(coverage_by_display(&layout, &[portrait, left_half, right_half]), [true, true]);
        assert_eq!(coverage_by_display(&layout, &[portrait, left_half, RECT { left: right_half.left + 1, ..right_half }]), [true, false]);
        assert_eq!(display_pauses(false, &[true, false]), [true, false]);
        assert_eq!(display_pauses(false, &[false, true]), [false, true]);
        assert_eq!(display_pauses(true, &[false, true]), [true, true]); // hidden/session/power/battery
        assert_eq!(display_pauses(false, &[false, false]), [false, false]);
        let mut invalid_work = layout.displays[0].clone();
        invalid_work.work = RECT::default();
        assert_eq!(work_area(&invalid_work), invalid_work.bounds);
        invalid_work.work = layout.bounds; // work area must not make another display count as cover
        assert_eq!(work_area(&invalid_work), invalid_work.bounds);
    }

    #[test]
    fn snapshot_serializes_complete_physical_contract_and_pause_does_not_change_revision() {
        let mut surface = Surface::default();
        assert!(surface.snapshot().is_err());
        surface.set_layout(SurfaceId { generation: 7, hwnd: 123 }, 456, dual_layout(), 9);
        surface.paused = vec![true, false];
        let snapshot = serde_json::to_value(surface.snapshot().unwrap()).unwrap();
        assert_eq!(snapshot["revision"], 9);
        assert_eq!(snapshot["x"], -1440);
        assert_eq!(snapshot["y"], -1120);
        assert_eq!(snapshot["width"], 4000);
        assert_eq!(snapshot["height"], 2560);
        assert_eq!(snapshot["displays"][0], serde_json::json!({"id": r"\\.\DISPLAY1", "x": -1440, "y": -1120, "width": 1440, "height": 2560, "paused": true}));
        assert_eq!(snapshot["displays"][1]["paused"], false);
        assert!(snapshot.get("paused").is_none());
        surface.paused = vec![false, true];
        assert_eq!(surface.snapshot().unwrap().revision, 9);
        assert_eq!(surface.snapshot().unwrap().displays[1].paused, true);
    }

    #[test]
    fn power_session_and_visibility_each_independently_stop_animation() {
        assert!(!should_pause(false, false, false, false, false));
        for i in 0..5 {
            let mut reasons = [false; 5];
            reasons[i] = true;
            assert!(should_pause(reasons[0], reasons[1], reasons[2], reasons[3], reasons[4]));
        }
    }
}
