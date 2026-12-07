//! Application settings, stored as one JSON document under kv key `settings`.
//! Every field has a default so older/partial documents always deserialize.

use serde::{Deserialize, Serialize};

use super::db::Db;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PreMeetingRule {
    pub enabled: bool,
    pub minutes: u32,
}
impl Default for PreMeetingRule {
    fn default() -> Self {
        Self { enabled: true, minutes: 2 }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AiLimitRule {
    pub enabled: bool,
    pub threshold_percent: f64,
    /// Second, louder warning (once per reset window as well).
    pub critical_percent: f64,
    pub horizon_hours: f64,
}
impl Default for AiLimitRule {
    fn default() -> Self {
        Self { enabled: true, threshold_percent: 85.0, critical_percent: 95.0, horizon_hours: 24.0 }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RevenueRule {
    pub enabled: bool,
    pub milestones: Vec<f64>,
}
impl Default for RevenueRule {
    fn default() -> Self {
        Self { enabled: true, milestones: vec![1000.0, 3000.0, 5000.0, 10000.0] }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RenewalRule {
    pub enabled: bool,
    pub hours: f64,
    pub keywords: Vec<String>,
}
impl Default for RenewalRule {
    fn default() -> Self {
        Self {
            enabled: true,
            hours: 24.0,
            keywords: ["renewal", "subscription", "billing", "renews"].iter().map(|s| s.to_string()).collect(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Automations {
    pub pre_meeting_pause: PreMeetingRule,
    pub ai_limit_warning: AiLimitRule,
    pub revenue_milestone: RevenueRule,
    pub renewal_reminder: RenewalRule,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WorldClock {
    pub label: String,
    pub time_zone: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ProviderConfig {
    pub leetcode_username: String,
    pub github_username: String,
    pub x_username: String,
    pub youtube_channel_id: String,
    pub instagram_user_id: String,
    pub tiktok_username: String,
    pub gmail_address: String,
    pub api_counter_url: String,
    pub api_counter_json_path: String,
    pub api_counter_label: String,
    pub weather_latitude: f64,
    pub weather_longitude: f64,
    pub weather_city: String,
    pub weather_fahrenheit: bool,
    pub revenue_goal: f64,
    pub deepseek_budget: f64,
    pub grok_budget: f64,
    /// Read Gemini CLI / Codex CLI credentials from the user's profile when no token is set.
    pub use_local_cli_credentials: bool,
    pub poll_minutes: u32,
}
impl Default for ProviderConfig {
    fn default() -> Self {
        Self {
            leetcode_username: String::new(),
            github_username: String::new(),
            x_username: String::new(),
            youtube_channel_id: String::new(),
            instagram_user_id: String::new(),
            tiktok_username: String::new(),
            gmail_address: String::new(),
            api_counter_url: String::new(),
            api_counter_json_path: String::new(),
            api_counter_label: "API calls".into(),
            weather_latitude: 40.7128,
            weather_longitude: -74.0060,
            weather_city: "New York".into(),
            weather_fahrenheit: true,
            revenue_goal: 15000.0,
            deepseek_budget: 50.0,
            grok_budget: 50.0,
            use_local_cli_credentials: false,
            poll_minutes: 5,
        }
    }
}

/// « Heures de prière »: where the timetable comes from and which prayers ring.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct PrayerConfig {
    /// "mawaqit" (a mosque's own timetable) | "city" (Aladhan astronomical calculation).
    pub source: String,
    pub mosque_slug: String,
    pub mosque_name: String,
    pub city: String,
    pub latitude: f64,
    pub longitude: f64,
    /// Aladhan method id: 3 MWL (default), 12 UOIF France, 2 ISNA, 4 Umm al-Qura.
    pub method: u32,
    /// Reminder before the adhan: 0 (off), 5, 10 or 15 minutes.
    pub reminder_minutes: u32,
    /// Prayers that notify: fajr, sunrise, dhuhr, asr, maghrib, isha.
    pub alerts: Vec<String>,
    pub chime: bool,
    pub native_toasts: bool,
}
impl Default for PrayerConfig {
    fn default() -> Self {
        Self {
            source: "city".into(),
            mosque_slug: String::new(),
            mosque_name: String::new(),
            city: String::new(),
            latitude: 0.0,
            longitude: 0.0,
            method: 3,
            reminder_minutes: 10,
            alerts: ["fajr", "dhuhr", "asr", "maghrib", "isha"].map(String::from).to_vec(),
            chime: true,
            native_toasts: true,
        }
    }
}

const WALLPAPER_SCENES: &[&str] = &["lakeside", "arcane", "long-night", "torii", "samurai", "cherry-falls", "moon-meadow"];
const WALLPAPER_LIGHTING: &[&str] = &["original", "day", "dusk", "night"];
const WALLPAPER_SEASONS: &[&str] = &["spring", "summer", "autumn", "winter", "night"];

fn wallpaper_variants(scene: &str) -> &'static [&'static str] {
    match scene {
        "arcane" => &["obsidian-gold", "amethyst-sigil", "viridian-bone", "crimson-relic"],
        "long-night" => &["honey-linen", "rose-ink", "petrol-copper", "lavender-paper"],
        "torii" => &["vermilion-jade", "sakura-ink", "malachite-mist", "indigo-brass"],
        "samurai" => &["glacier-steel", "ember-tide", "jade-storm", "orchid-silver"],
        "cherry-falls" => &["rose-cascade", "frost-cascade", "amber-cascade", "mist-cascade"],
        "moon-meadow" => &["cobalt-moon", "emerald-meadow", "lavender-moon", "golden-meadow"],
        _ => &["original"],
    }
}

fn default_wallpaper_variant(scene: &str) -> &'static str {
    wallpaper_variants(scene)[0]
}

/// Only stored documents need sibling-field migration. Explicit invalid strings are normalized
/// later; missing old variants retain their lighting selection, and malformed types lose no fields.
fn repair_stored_wallpaper_variant(value: &mut serde_json::Value) -> bool {
    let Some(preset) = value.as_object_mut() else { return false };
    let scene = preset.get("scene").and_then(|v| v.as_str()).unwrap_or("lakeside");
    let variant = match preset.get("variant") {
        None => {
            let index = preset.get("lighting").and_then(|v| v.as_str())
                .and_then(|lighting| WALLPAPER_LIGHTING.iter().position(|v| *v == lighting)).unwrap_or(0);
            wallpaper_variants(scene).get(index).copied().unwrap_or_else(|| default_wallpaper_variant(scene))
        }
        Some(value) if !value.is_string() => default_wallpaper_variant(scene),
        Some(_) => return false,
    };
    preset.insert("variant".into(), serde_json::Value::String(variant.into()));
    true
}

/// Bounded wallpaper parameters and bundled scene keys only: no paths, URLs or scripts.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct WallpaperPreset {
    pub id: String,
    pub name: String,
    pub scene: String,
    // A missing field must not inherit the lake's "original" for another scene. Stored documents
    // migrate with their scene/legacy lighting first; other partial values normalize by scene.
    #[serde(default)]
    pub variant: String,
    pub lighting: String,
    pub brightness: f64,
    pub season: String,
    pub speed: f64,
    pub density: f64,
    pub glow: f64,
}

impl Default for WallpaperPreset {
    fn default() -> Self {
        Self {
            id: "lakeside-summer".into(), name: String::new(), scene: "lakeside".into(), variant: "original".into(),
            lighting: "original".into(), brightness: 1.0, season: "summer".into(),
            speed: 0.7, density: 1.0, glow: 0.65,
        }
    }
}

impl WallpaperPreset {
    pub fn validate(&self) -> Result<(), String> {
        if self.id.is_empty() || self.id.chars().count() > 80 || self.id.chars().any(char::is_control) {
            return Err("wallpaper id must contain 1 to 80 printable characters".into());
        }
        if self.name.chars().count() > 60 || self.name.chars().any(char::is_control) {
            return Err("wallpaper name must contain at most 60 printable characters".into());
        }
        if !WALLPAPER_SCENES.contains(&self.scene.as_str()) {
            return Err("invalid wallpaper scene".into());
        }
        if !wallpaper_variants(&self.scene).contains(&self.variant.as_str()) {
            return Err("invalid wallpaper variant for scene".into());
        }
        if !WALLPAPER_LIGHTING.contains(&self.lighting.as_str()) {
            return Err("invalid wallpaper lighting".into());
        }
        if !WALLPAPER_SEASONS.contains(&self.season.as_str()) {
            return Err("invalid wallpaper season".into());
        }
        for (name, value, min, max) in [
            ("speed", self.speed, 0.25, 1.5), ("density", self.density, 0.75, 1.5),
            ("glow", self.glow, 0.0, 1.0), ("brightness", self.brightness, 0.5, 1.5),
        ] {
            if !value.is_finite() || !(min..=max).contains(&value) {
                return Err(format!("wallpaper {name} must be finite and between {min} and {max}"));
            }
        }
        Ok(())
    }

    fn normalize(&mut self) {
        self.id = self.id.chars().filter(|c| !c.is_control()).take(80).collect();
        if self.id.is_empty() { self.id = Self::default().id; }
        self.name = self.name.chars().filter(|c| !c.is_control()).take(60).collect();
        if !WALLPAPER_SCENES.contains(&self.scene.as_str()) { self.scene = "lakeside".into(); }
        if !wallpaper_variants(&self.scene).contains(&self.variant.as_str()) {
            self.variant = default_wallpaper_variant(&self.scene).into();
        }
        if !WALLPAPER_LIGHTING.contains(&self.lighting.as_str()) { self.lighting = "original".into(); }
        if !WALLPAPER_SEASONS.contains(&self.season.as_str()) { self.season = "summer".into(); }
        self.speed = if self.speed.is_finite() { self.speed.clamp(0.25, 1.5) } else { 0.7 };
        self.density = if self.density.is_finite() { self.density.clamp(0.75, 1.5) } else { 1.0 };
        self.glow = if self.glow.is_finite() { self.glow.clamp(0.0, 1.0) } else { 0.65 };
        self.brightness = if self.brightness.is_finite() { self.brightness.clamp(0.5, 1.5) } else { 1.0 };
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct WallpaperConfig {
    pub enabled: bool,
    pub active: WallpaperPreset,
    pub saved: Vec<WallpaperPreset>,
    pub fps: u32,
    pub pause_on_battery: bool,
}

impl Default for WallpaperConfig {
    fn default() -> Self {
        Self { enabled: false, active: WallpaperPreset::default(), saved: Vec::new(), fps: 24, pause_on_battery: true }
    }
}

impl WallpaperConfig {
    pub fn validate(&self) -> Result<(), String> {
        if ![15, 24, 30].contains(&self.fps) { return Err("wallpaper fps must be 15, 24 or 30".into()); }
        if self.saved.len() > 24 { return Err("at most 24 wallpaper presets can be saved".into()); }
        self.active.validate()?;
        for preset in &self.saved { preset.validate()?; }
        Ok(())
    }

    fn normalize(&mut self) {
        self.active.normalize();
        self.saved.truncate(24);
        for preset in &mut self.saved { preset.normalize(); }
        if ![15, 24, 30].contains(&self.fps) { self.fps = 24; }
    }
}

/// Default « Clair ↔ Givré » level: clear enough for the desktop to read through the glass.
pub const DEFAULT_FROST_LEVEL: f64 = 0.2;

/// Current settings document revision.
pub const SCHEMA: u32 = 7;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub theme: String,
    pub size: String,
    pub position: String,
    pub monitor: Option<String>,
    pub taskbar_mode: String,
    pub hide_on_fullscreen: bool,
    /// While a fullscreen app has the dock hidden, a cursor resting still at the docked edge (no
    /// button held) for 650 ms peeks the dock. Off by default: aim flicks must never reveal it.
    pub fullscreen_dwell_reveal: bool,
    /// « Masquer automatiquement le dock »: slide away when the cursor leaves, reveal at the screen edge. On for new installs.
    pub auto_hide_dock: bool,
    /// « Dock sur tous les écrans »: an extra dock on every other monitor. On by default.
    pub dock_all_monitors: bool,
    /// macOS genie on dock minimize / restore; off = Windows' own window animation.
    pub macos_window_animation: bool,
    /// Motion used while `macos_window_animation` is on: "genie" | "pop" | "glide" | "none" (old "warp" = genie).
    pub window_animation_style: String,
    /// Genie length preset: "fast" (190 ms) | "normal" (260 ms) | "smooth" (340 ms).
    pub window_animation_speed: String,
    /// Dock glass tint swatch: "clear" | "azure" | "violet" | "mint" | "smoke" | "rose" | "amber" | "ocean".
    pub glass_tint: String,
    /// The first-launch Setup Wizard was finished (false only for a fresh install).
    pub has_completed_setup: bool,
    pub simulation: bool,
    pub do_not_disturb: bool,
    pub launch_at_login: bool,
    /// « Mode économie (PC peu puissant) »: live glass at 15 fps, slower hardware sampling. A missing
    /// value (fresh install or an older settings document) starts on when the PC is low-end.
    pub eco_mode: bool,
    pub accent: String,
    /// UI language: "fr" (default) | "en" | "es" | "de" | "pt" | "it" | "ru" | "tr" | "ar" | "ja" | "ko" | "zh" | "nl" | "vi".
    pub language: String,
    /// « Clair ↔ Givré »: 0.0 ultra-clear optical glass .. 1.0 deep matte frost (0.2 default).
    pub glass_frost_level: f64,
    /// « Mode Clear »: no bar background, every widget floats in its own capsule.
    pub clear_mode: bool,
    /// « Ambiance Musique »: soft glow tinted by the playing track's cover art.
    pub music_ambiance: bool,
    /// « Effet de bulle »: the capsule swells under the cursor (shader droplet + icon room).
    pub glass_bulge: bool,
    /// « Visible dans les captures »: liquid glass refracts a still snapshot of the desktop so the dock
    /// can drop WDA_EXCLUDEFROMCAPTURE and show up in screenshots / streams.
    pub capture_visible: bool,
    /// Module Manager: widget modules switched off (their tiles leave the dock and the picker, layout kept).
    pub disabled_modules: Vec<String>,
    /// "all" = every app window on the dock; "monitor" = only windows on the dock's monitor.
    pub apps_scope: String,
    /// Dock app icons in this order (app ids); apps not listed follow in their usual order.
    pub app_order: Vec<String>,
    /// How many app icons the dock shows (0 = all).
    pub apps_max: u32,
    /// Percent per wheel notch over a dock app icon (that app's mixer volume): 1, 2 or 5.
    pub app_volume_step: u32,
    /// A lone Windows key press opens WinGlass search instead of Start (off by default).
    pub win_key_search: bool,
    /// Dock corner radius in px (cards follow concentrically).
    pub dock_radius: f64,
    /// Liquid-glass refraction strength multiplier (0.5 .. 2, 1 = calibrated default).
    pub glass_refraction: f64,
    /// Settings document revision, see `Settings::parse`.
    pub schema: u32,
    pub pomodoro_focus_minutes: u32,
    pub pomodoro_break_minutes: u32,
    pub world_clocks: Vec<WorldClock>,
    pub automations: Automations,
    pub providers: ProviderConfig,
    pub prayer: PrayerConfig,
    pub wallpaper: WallpaperConfig,
}

impl Default for WorldClock {
    fn default() -> Self {
        Self { label: "NYC".into(), time_zone: "America/New_York".into() }
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: "liquid-glass".into(),
            size: "medium".into(),
            position: "bottom".into(),
            monitor: None,
            taskbar_mode: "completely_hidden".into(),
            hide_on_fullscreen: true,
            fullscreen_dwell_reveal: false,
            auto_hide_dock: true,
            dock_all_monitors: true,
            macos_window_animation: true,
            window_animation_style: "genie".into(),
            window_animation_speed: "normal".into(),
            glass_tint: "clear".into(),
            has_completed_setup: false,
            simulation: false,
            do_not_disturb: false,
            // « Lancer au démarrage de Windows » is on for a fresh install.
            launch_at_login: true,
            eco_mode: crate::win32::os::low_end_pc(),
            accent: "#0A84FF".into(),
            language: "fr".into(),
            glass_frost_level: DEFAULT_FROST_LEVEL,
            clear_mode: false,
            music_ambiance: false,
            glass_bulge: true,
            capture_visible: false,
            disabled_modules: Vec::new(),
            apps_scope: "all".into(),
            app_order: Vec::new(),
            apps_max: 0,
            app_volume_step: 5,
            win_key_search: false,
            dock_radius: 22.0,
            glass_refraction: 1.0,
            schema: SCHEMA,
            pomodoro_focus_minutes: 25,
            pomodoro_break_minutes: 5,
            world_clocks: vec![
                WorldClock { label: "NYC".into(), time_zone: "America/New_York".into() },
                WorldClock { label: "LDN".into(), time_zone: "Europe/London".into() },
                WorldClock { label: "TYO".into(), time_zone: "Asia/Tokyo".into() },
            ],
            automations: Automations::default(),
            providers: ProviderConfig::default(),
            prayer: PrayerConfig::default(),
            wallpaper: WallpaperConfig::default(),
        }
    }
}

impl Settings {
    pub fn load(db: &Db) -> Settings {
        let Some(json) = db.kv_get("settings") else { return Settings::default() };
        let (settings, migrated) = Settings::parse(&json);
        if migrated {
            let _ = settings.save(db);
        }
        settings
    }

    /// Parse a stored document, upgrading older revisions. Returns `(settings, changed)`.
    pub fn parse(json: &str) -> (Settings, bool) {
        let raw = serde_json::from_str::<serde_json::Value>(json).ok();
        let Some(mut document) = raw.clone() else { return (Settings::default(), false) };
        // A malformed optional wallpaper document must not reset the user's dock / taskbar choices.
        let mut repaired_wallpaper = false;
        if let Some(wallpaper) = document.get_mut("wallpaper") {
            if let Some(active) = wallpaper.get_mut("active") {
                repaired_wallpaper |= repair_stored_wallpaper_variant(active);
            }
            if let Some(saved) = wallpaper.get_mut("saved").and_then(|v| v.as_array_mut()) {
                for preset in saved { repaired_wallpaper |= repair_stored_wallpaper_variant(preset); }
            }
            if serde_json::from_value::<WallpaperConfig>(wallpaper.clone()).is_err() {
                *wallpaper = serde_json::to_value(WallpaperConfig::default()).unwrap_or_default();
                repaired_wallpaper = true;
            }
        }
        let Ok(mut settings) = serde_json::from_value::<Settings>(document) else { return (Settings::default(), false) };
        // `#[serde(default)]` fills a missing `schema` with the current one, so read it raw.
        let stored = raw.as_ref().and_then(|v| v.get("schema").and_then(|s| s.as_u64())).unwrap_or(1) as u32;
        let migrated = stored < SCHEMA;
        if stored < 2 && settings.taskbar_mode == "auto_hide" {
            // Revision 2: an auto-hidden Windows 11 taskbar still pops up over the dock when the
            // cursor touches the screen edge, so the old default becomes "completely hidden".
            // "native" (explicit choice, or set by the emergency hotkey) is left alone.
            settings.taskbar_mode = "completely_hidden".into();
        }
        if stored < 3 && settings.automations.pre_meeting_pause.minutes == 5 {
            // Revision 3: media pauses 2 minutes before a meeting (the old default was 5). A value
            // the user picked themselves is kept.
            settings.automations.pre_meeting_pause.minutes = 2;
        }
        if stored < 4 {
            // Revision 4: the 3-stop frost picker became the continuous « Clair ↔ Givré » slider, and
            // the CSS-only "ios-glass" theme gave way to the shader's Matte Liquid Glass.
            let frost = raw.as_ref().and_then(|v| v.get("glassFrost").and_then(|f| f.as_str()));
            settings.glass_frost_level = match frost {
                Some("subtle") => 0.25,
                Some("deep") => 0.9,
                _ => 0.5,
            };
            if settings.theme == "ios-glass" {
                settings.theme = "matte-glass".into();
            }
        }
        if stored < 5 && settings.glass_frost_level == 0.5 {
            // Revision 5: the default glass got clearer (0.5 -> 0.32). A level the user picked is kept.
            settings.glass_frost_level = 0.32;
        }
        if stored < 6 && settings.glass_frost_level == 0.32 {
            // Revision 6: crystal-clear default (0.32 -> 0.2). A level the user picked is kept.
            settings.glass_frost_level = DEFAULT_FROST_LEVEL;
        }
        if stored < 7 {
            // Revision 7: the first-launch Setup Wizard. An existing install has been set up already.
            settings.has_completed_setup = true;
        }
        settings.glass_frost_level = if settings.glass_frost_level.is_finite() { settings.glass_frost_level.clamp(0.0, 1.0) } else { DEFAULT_FROST_LEVEL };
        settings.dock_radius = if settings.dock_radius.is_finite() { settings.dock_radius.clamp(8.0, 34.0) } else { 22.0 };
        settings.glass_refraction = if settings.glass_refraction.is_finite() { settings.glass_refraction.clamp(0.5, 2.0) } else { 1.0 };
        settings.schema = SCHEMA;
        let previous_wallpaper = settings.wallpaper.clone();
        settings.wallpaper.normalize();
        let changed = migrated || repaired_wallpaper || settings.wallpaper != previous_wallpaper;
        (settings, changed)
    }

    pub fn save(&self, db: &Db) -> Result<(), String> {
        let json = serde_json::to_string(self).map_err(|e| e.to_string())?;
        db.kv_set("settings", &json).map_err(|e| e.to_string())
    }

    /// Clear removes only manual glass; System mode retains its Windows surface.
    pub fn uses_glass_capture(&self) -> bool {
        self.theme == "system" || (matches!(self.theme.as_str(), "liquid-glass" | "matte-glass") && !self.clear_mode)
    }

    /// Dock bar height in logical pixels for the size preset.
    pub fn dock_height(&self) -> f64 {
        match self.size.as_str() {
            "xs" => 34.0,
            "compact" => 40.0,
            "large" => 58.0,
            _ => 48.0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{DEFAULT_FROST_LEVEL, Settings, WallpaperConfig, WallpaperPreset, WALLPAPER_LIGHTING, WALLPAPER_SCENES, default_wallpaper_variant, wallpaper_variants};

    #[test]
    fn wallpaper_defaults_are_opt_in_and_match_frontend_camel_case_contract() {
        let wallpaper = WallpaperConfig::default();
        assert_eq!(serde_json::to_value(&wallpaper).unwrap(), serde_json::json!({
            "enabled": false,
            "active": {
                "id": "lakeside-summer", "name": "", "scene": "lakeside", "variant": "original", "lighting": "original", "brightness": 1.0,
                "season": "summer", "speed": 0.7, "density": 1.0, "glow": 0.65,
            },
            "saved": [], "fps": 24, "pauseOnBattery": true,
        }));
        let (old, _) = Settings::parse(r#"{"schema":7,"theme":"midnight","taskbarMode":"native"}"#);
        assert_eq!(old.wallpaper, wallpaper);
        assert_eq!((old.theme.as_str(), old.taskbar_mode.as_str()), ("midnight", "native"));
        assert!(wallpaper.validate().is_ok());
    }

    #[test]
    fn legacy_wallpaper_fields_default_without_losing_customizations_or_inferring_scene_from_id() {
        let legacy = serde_json::json!({
            "id": "arcane", "name": "My autumn", "season": "autumn", "speed": 0.9, "density": 1.3, "glow": 0.4,
        });
        let doc = serde_json::json!({
            "schema": 7, "theme": "midnight", "taskbarMode": "native", "language": "vi",
            "wallpaper": { "enabled": true, "active": legacy.clone(), "saved": [legacy], "fps": 15, "pauseOnBattery": false },
        });
        let (settings, _) = Settings::parse(&doc.to_string());
        assert_eq!((settings.theme.as_str(), settings.taskbar_mode.as_str(), settings.language.as_str()), ("midnight", "native", "vi"));
        assert!(settings.wallpaper.enabled);
        assert_eq!(settings.wallpaper.fps, 15);
        assert!(!settings.wallpaper.pause_on_battery);
        assert_eq!(settings.wallpaper.saved.len(), 1);
        for preset in [&settings.wallpaper.active, &settings.wallpaper.saved[0]] {
            assert_eq!(preset.id, "arcane");
            assert_eq!((preset.scene.as_str(), preset.variant.as_str(), preset.lighting.as_str(), preset.brightness), ("lakeside", "original", "original", 1.0));
            assert_eq!((preset.name.as_str(), preset.season.as_str(), preset.speed, preset.density, preset.glow), ("My autumn", "autumn", 0.9, 1.3, 0.4));
        }
        assert!(settings.wallpaper.validate().is_ok());
        let (again, changed) = Settings::parse(&serde_json::to_string(&settings).unwrap());
        assert!(!changed);
        assert_eq!(again.wallpaper, settings.wallpaper);
    }

    #[test]
    fn legacy_lighting_migrates_to_scene_variants_without_changing_lake_or_other_fields() {
        for scene in WALLPAPER_SCENES {
            for (index, lighting) in WALLPAPER_LIGHTING.iter().enumerate() {
                let mut preset = serde_json::to_value(WallpaperPreset {
                    id: "saved-custom".into(), name: "My artwork".into(), scene: (*scene).into(),
                    lighting: (*lighting).into(), season: "winter".into(), brightness: 1.2,
                    speed: 0.9, density: 1.3, glow: 0.4, ..WallpaperPreset::default()
                }).unwrap();
                preset.as_object_mut().unwrap().remove("variant");
                let doc = serde_json::json!({
                    "schema": 7, "theme": "system", "language": "vi", "taskbarMode": "native",
                    "wallpaper": { "enabled": true, "active": preset.clone(), "saved": [preset.clone()], "fps": 15, "pauseOnBattery": false },
                });
                let (settings, changed) = Settings::parse(&doc.to_string());
                assert!(changed, "missing variants are persisted once without a schema bump");
                assert_eq!((settings.theme.as_str(), settings.language.as_str(), settings.taskbar_mode.as_str()), ("system", "vi", "native"));
                assert_eq!((settings.wallpaper.enabled, settings.wallpaper.fps, settings.wallpaper.pause_on_battery), (true, 15, false));
                preset["variant"] = serde_json::json!(wallpaper_variants(scene).get(index).copied().unwrap_or("original"));
                assert_eq!(serde_json::to_value(&settings.wallpaper.active).unwrap(), preset);
                assert_eq!(serde_json::to_value(&settings.wallpaper.saved[0]).unwrap(), preset);
                assert!(settings.wallpaper.validate().is_ok());
                let (_, changed) = Settings::parse(&serde_json::to_string(&settings).unwrap());
                assert!(!changed);
            }
        }
    }

    #[test]
    fn missing_variant_does_not_deserialize_to_an_invalid_lake_variant_for_other_scenes() {
        for scene in WALLPAPER_SCENES {
            let mut preset: WallpaperPreset = serde_json::from_value(serde_json::json!({ "scene": scene })).unwrap();
            assert!(preset.variant.is_empty(), "the per-field serde default must not inherit lake original");
            preset.normalize();
            assert_eq!(preset.variant, default_wallpaper_variant(scene));
            assert!(preset.validate().is_ok());
        }
    }

    #[test]
    fn partially_upgraded_wallpaper_presets_default_only_missing_fields() {
        let preset = WallpaperPreset {
            scene: "torii".into(), lighting: "dusk".into(), brightness: 1.2, ..WallpaperPreset::default()
        };
        let defaults = serde_json::to_value(WallpaperPreset::default()).unwrap();
        for field in ["scene", "lighting", "brightness"] {
            let mut document = serde_json::to_value(&preset).unwrap();
            document.as_object_mut().unwrap().remove(field);
            let restored: WallpaperPreset = serde_json::from_value(document.clone()).unwrap();
            document[field] = defaults[field].clone();
            assert_eq!(serde_json::to_value(restored).unwrap(), document, "missing {field}");
        }
    }

    #[test]
    fn wallpaper_normalization_repairs_scene_lighting_and_brightness_for_active_and_saved() {
        for (brightness, expected) in [(0.1, 0.5), (2.0, 1.5), (f64::NAN, 1.0), (f64::INFINITY, 1.0), (f64::NEG_INFINITY, 1.0)] {
            let preset = WallpaperPreset {
                id: "samurai".into(), scene: "unlisted".into(), lighting: "unlisted".into(), brightness,
                season: "autumn".into(), speed: 0.9, ..WallpaperPreset::default()
            };
            let mut config = WallpaperConfig { active: preset.clone(), saved: vec![preset], ..WallpaperConfig::default() };
            config.normalize();
            assert!(config.validate().is_ok());
            for preset in [&config.active, &config.saved[0]] {
                assert_eq!((preset.scene.as_str(), preset.lighting.as_str(), preset.brightness), ("lakeside", "original", expected));
                assert_eq!((preset.id.as_str(), preset.season.as_str(), preset.speed), ("samurai", "autumn", 0.9));
            }
        }
    }

    #[test]
    fn every_wallpaper_scene_variant_and_legacy_lighting_round_trips_with_bounded_brightness() {
        let mut settings = Settings::default();
        for scene in WALLPAPER_SCENES {
            for variant in wallpaper_variants(scene) {
                for lighting in WALLPAPER_LIGHTING {
                    for brightness in [0.5, 1.0, 1.5] {
                        let preset = WallpaperPreset {
                            id: "saved-custom".into(), scene: (*scene).into(), variant: (*variant).into(), lighting: (*lighting).into(), brightness,
                            season: "winter".into(), speed: 1.1, density: 1.2, glow: 0.8, ..WallpaperPreset::default()
                        };
                        settings.wallpaper.active = preset.clone();
                        settings.wallpaper.saved = vec![preset];
                        assert!(settings.wallpaper.validate().is_ok());
                        let (again, changed) = Settings::parse(&serde_json::to_string(&settings).unwrap());
                        assert!(!changed);
                        assert_eq!(again.wallpaper, settings.wallpaper, "scene={scene}, variant={variant}, lighting={lighting}, brightness={brightness}");
                    }
                }
            }
        }
    }

    #[test]
    fn wallpaper_validation_rejects_cross_scene_variants_and_non_parameter_inputs() {
        for scene in WALLPAPER_SCENES {
            for other_scene in WALLPAPER_SCENES {
                for variant in wallpaper_variants(other_scene) {
                    let preset = WallpaperPreset { scene: (*scene).into(), variant: (*variant).into(), ..WallpaperPreset::default() };
                    assert_eq!(preset.validate().is_ok(), scene == other_scene, "scene={scene}, variant={variant}");
                    let config = WallpaperConfig { saved: vec![preset], ..WallpaperConfig::default() };
                    assert_eq!(config.validate().is_ok(), scene == other_scene, "saved scene/variant pairs are equally strict");
                }
            }
            for variant in ["", "Original", "unknown", "../../torii", "https://invalid.example/clip", "javascript:alert(1)"] {
                let preset = WallpaperPreset { scene: (*scene).into(), variant: variant.into(), ..WallpaperPreset::default() };
                assert!(preset.validate().is_err());
            }
            let document = serde_json::json!({ "scene": scene, "variant": null });
            assert!(serde_json::from_value::<WallpaperPreset>(document).is_err(), "live commands do not repair null variants");
        }
    }

    #[test]
    fn malformed_stored_variants_repair_only_the_variant_in_active_and_saved_presets() {
        for scene in WALLPAPER_SCENES {
            for variant in [serde_json::Value::Null, serde_json::json!(42), serde_json::json!({"path":"video"}),
                serde_json::json!("unknown"), serde_json::json!("../../torii"), serde_json::json!(""),
                serde_json::json!(if *scene == "lakeside" { "honey-linen" } else { "original" })] {
                let mut preset = serde_json::to_value(WallpaperPreset {
                    id: "custom".into(), name: "My preset".into(), scene: (*scene).into(),
                    lighting: "night".into(), brightness: 1.2, season: "autumn".into(),
                    speed: 0.9, density: 1.3, glow: 0.4, ..WallpaperPreset::default()
                }).unwrap();
                preset["variant"] = variant;
                let doc = serde_json::json!({
                    "schema": 7, "theme": "midnight", "taskbarMode": "native", "language": "vi",
                    "wallpaper": { "enabled": true, "active": preset.clone(), "saved": [preset.clone()], "fps": 30, "pauseOnBattery": false },
                });
                let (settings, changed) = Settings::parse(&doc.to_string());
                assert!(changed);
                assert_eq!((settings.theme.as_str(), settings.taskbar_mode.as_str(), settings.language.as_str()), ("midnight", "native", "vi"));
                assert_eq!((settings.wallpaper.enabled, settings.wallpaper.fps, settings.wallpaper.pause_on_battery), (true, 30, false));
                preset["variant"] = serde_json::json!(default_wallpaper_variant(scene));
                assert_eq!(serde_json::to_value(&settings.wallpaper.active).unwrap(), preset);
                assert_eq!(serde_json::to_value(&settings.wallpaper.saved[0]).unwrap(), preset);
                assert!(settings.wallpaper.validate().is_ok());
                let (_, changed) = Settings::parse(&serde_json::to_string(&settings).unwrap());
                assert!(!changed);
            }
        }
    }

    #[test]
    fn wallpaper_validation_rejects_unbounded_and_nonfinite_inputs_before_save() {
        let mut config = WallpaperConfig::default();
        for season in ["spring", "summer", "autumn", "winter", "night"] {
            config.active.season = season.into();
            assert!(config.validate().is_ok());
        }
        config.active.season = "video".into();
        assert!(config.validate().is_err());
        config = WallpaperConfig::default();
        for scene in ["", "Lakeside", "video", "../../torii", "https://invalid.example/clip"] {
            config.active.scene = scene.into();
            assert!(config.validate().is_err());
        }
        config = WallpaperConfig::default();
        for lighting in ["", "Day", "sunrise", "auto"] {
            config.active.lighting = lighting.into();
            assert!(config.validate().is_err());
        }
        config = WallpaperConfig::default();
        for brightness in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 0.49, 1.51] {
            config.active.brightness = brightness;
            assert!(config.validate().is_err());
        }
        config.active.brightness = 1.0;
        config.saved.push(WallpaperPreset { scene: "unknown".into(), ..WallpaperPreset::default() });
        assert!(config.validate().is_err(), "saved scenes use the same allowlist as the active preset");
        config.saved[0] = WallpaperPreset { lighting: "unknown".into(), ..WallpaperPreset::default() };
        assert!(config.validate().is_err());
        config.saved[0] = WallpaperPreset { brightness: 1.51, ..WallpaperPreset::default() };
        assert!(config.validate().is_err());
        config.saved.clear();
        for speed in [f64::NAN, f64::INFINITY, 0.24, 1.51] {
            config.active.speed = speed;
            assert!(config.validate().is_err());
        }
        config.active.speed = 0.25;
        for density in [f64::NAN, f64::NEG_INFINITY, 0.74, 1.51] {
            config.active.density = density;
            assert!(config.validate().is_err());
        }
        config.active.density = 1.5;
        for glow in [f64::NAN, f64::INFINITY, -0.01, 1.01] {
            config.active.glow = glow;
            assert!(config.validate().is_err());
        }
        config.active.glow = 0.0;
        for fps in [0, 14, 16, 25, 31, 120] { config.fps = fps; assert!(config.validate().is_err()); }
        for fps in [15, 24, 30] { config.fps = fps; assert!(config.validate().is_ok()); }
        config.active.name = "é".repeat(60);
        assert!(config.validate().is_ok(), "bounds count characters, not UTF-8 bytes");
        config.active.name.push('x');
        assert!(config.validate().is_err());
        config.active.name.clear();
        config.active.id = "x".repeat(81);
        assert!(config.validate().is_err());
        config.active.id = "bad\nidentifier".into();
        assert!(config.validate().is_err());
        config.active.id.clear();
        assert!(config.validate().is_err());
        config.active = WallpaperPreset::default();
        config.saved = vec![WallpaperPreset::default(); 24];
        assert!(config.validate().is_ok());
        config.saved.push(WallpaperPreset::default());
        assert!(config.validate().is_err());
    }

    #[test]
    fn stored_wallpaper_is_repaired_without_resetting_existing_settings() {
        let mut doc = serde_json::to_value(Settings { theme: "midnight".into(), taskbar_mode: "native".into(), ..Settings::default() }).unwrap();
        doc["wallpaper"] = serde_json::json!({
            "enabled": true, "active": {
                "id": "", "name": "x".repeat(90), "scene": "../../video", "lighting": "sunrise", "brightness": 2.0,
                "season": "javascript", "speed": -1.0, "density": 20.0, "glow": 2.0,
            },
            "fps": 240, "saved": vec![WallpaperPreset::default(); 40], "pauseOnBattery": false,
        });
        let (settings, changed) = Settings::parse(&doc.to_string());
        assert!(changed);
        assert_eq!((settings.theme.as_str(), settings.taskbar_mode.as_str()), ("midnight", "native"));
        assert_eq!((settings.wallpaper.active.speed, settings.wallpaper.active.density, settings.wallpaper.active.glow), (0.25, 1.5, 1.0));
        assert_eq!(settings.wallpaper.active.name.len(), 60);
        assert_eq!(settings.wallpaper.active.season, "summer");
        assert_eq!((settings.wallpaper.active.scene.as_str(), settings.wallpaper.active.lighting.as_str(), settings.wallpaper.active.brightness), ("lakeside", "original", 1.5));
        assert_eq!((settings.wallpaper.fps, settings.wallpaper.saved.len()), (24, 24));
        assert!(settings.wallpaper.validate().is_ok());
        assert!(!settings.wallpaper.pause_on_battery);
        let (_, changed) = Settings::parse(&serde_json::to_string(&settings).unwrap());
        assert!(!changed, "normalization is persisted once without a schema bump");
        doc["wallpaper"] = serde_json::json!({ "active": null, "fps": "unbounded" });
        let (settings, changed) = Settings::parse(&doc.to_string());
        assert!(changed);
        assert_eq!(settings.wallpaper, WallpaperConfig::default());
        assert_eq!(settings.theme, "midnight");
    }

    #[test]
    fn first_launch_is_french_matte_live_glass_with_hidden_taskbar() {
        let s = Settings::default();
        assert_eq!(s.language, "fr");
        assert_eq!(s.theme, "liquid-glass");
        assert_eq!(s.glass_frost_level, DEFAULT_FROST_LEVEL);
        assert!(s.launch_at_login);
        assert_eq!(s.taskbar_mode, "completely_hidden");
        assert_eq!(s.position, "bottom");
    }

    #[test]
    fn glass_capture_follows_theme_selection_and_clear_mode() {
        let mut settings = Settings::default();
        for (theme, uses_capture) in [
            ("liquid-glass", true),
            ("matte-glass", true),
            ("system", true),
            ("midnight", false),
            ("white", false),
            ("black", false),
        ] {
            settings.theme = theme.into();
            for clear in [false, true] {
                settings.clear_mode = clear;
                assert_eq!(settings.uses_glass_capture(), theme == "system" || (uses_capture && !clear), "theme={theme}, clear={clear}");
            }
        }
    }

    #[test]
    fn documents_from_v1_gain_the_new_defaults() {
        let v1 = r#"{"theme":"midnight","size":"large","position":"top","taskbarMode":"native"}"#;
        let s: Settings = serde_json::from_str(v1).expect("v1 settings parse");
        assert_eq!(s.theme, "midnight");
        assert_eq!(s.dock_height(), 58.0);
        assert_eq!(s.language, "fr");
        assert_eq!(s.glass_frost_level, DEFAULT_FROST_LEVEL);
    }

    #[test]
    fn old_auto_hide_default_migrates_to_completely_hidden_once() {
        let (s, changed) = Settings::parse(r#"{"theme":"liquid-glass","taskbarMode":"auto_hide"}"#);
        assert!(changed);
        assert_eq!(s.taskbar_mode, "completely_hidden");
        // An explicit "native" (e.g. after the emergency hotkey) is never overridden.
        let (s, _) = Settings::parse(r#"{"taskbarMode":"native"}"#);
        assert_eq!(s.taskbar_mode, "native");
        // A current document keeps whatever the user picked, including auto-hide.
        let current = serde_json::to_string(&Settings { taskbar_mode: "auto_hide".into(), ..Settings::default() }).unwrap();
        let (s, changed) = Settings::parse(&current);
        assert!(!changed);
        assert_eq!(s.taskbar_mode, "auto_hide");
    }

    #[test]
    fn meeting_pause_moves_to_two_minutes_and_ai_warnings_gain_a_critical_level() {
        let (s, changed) = Settings::parse(r#"{"schema":2,"automations":{"preMeetingPause":{"enabled":true,"minutes":5}}}"#);
        assert!(changed);
        assert_eq!(s.automations.pre_meeting_pause.minutes, 2);
        assert_eq!(s.automations.ai_limit_warning.threshold_percent, 85.0);
        assert_eq!(s.automations.ai_limit_warning.critical_percent, 95.0);
        // A custom lead time survives.
        let (s, _) = Settings::parse(r#"{"schema":2,"automations":{"preMeetingPause":{"enabled":true,"minutes":10}}}"#);
        assert_eq!(s.automations.pre_meeting_pause.minutes, 10);
        assert_eq!(Settings::default().automations.pre_meeting_pause.minutes, 2);
    }

    #[test]
    fn size_presets_map_to_dock_heights() {
        let mut s = Settings::default();
        for (size, height) in [("xs", 34.0), ("compact", 40.0), ("medium", 48.0), ("large", 58.0)] {
            s.size = size.into();
            assert_eq!(s.dock_height(), height);
        }
    }

    #[test]
    fn language_round_trips_in_camel_case() {
        let mut s = Settings::default();
        s.language = "en".into();
        s.glass_frost_level = 0.75;
        let json = serde_json::to_string(&s).expect("serialize");
        assert!(json.contains(r#""language":"en""#) && json.contains(r#""glassFrostLevel":0.75"#));
        let back: Settings = serde_json::from_str(&json).expect("parse");
        assert_eq!((back.language.as_str(), back.glass_frost_level), ("en", 0.75));
    }

    #[test]
    fn frost_presets_become_slider_levels_and_ios_glass_becomes_matte() {
        for (frost, level) in [("subtle", 0.25), ("balanced", DEFAULT_FROST_LEVEL), ("deep", 0.9)] {
            let (s, changed) = Settings::parse(&format!(r#"{{"schema":3,"theme":"ios-glass","glassFrost":"{frost}"}}"#));
            assert!(changed);
            assert_eq!((s.theme.as_str(), s.glass_frost_level), ("matte-glass", level));
            assert!(s.uses_glass_capture());
        }
        // v0.4.0's untouched 0.5 default becomes the current clear default; a picked level stays.
        let (s, changed) = Settings::parse(r#"{"schema":4,"glassFrostLevel":0.5,"launchAtLogin":false}"#);
        assert!(changed);
        assert_eq!(s.glass_frost_level, DEFAULT_FROST_LEVEL);
        assert!(!s.launch_at_login, "an existing install keeps its autostart choice");
        let (s, _) = Settings::parse(r#"{"schema":4,"glassFrostLevel":0.7}"#);
        assert_eq!(s.glass_frost_level, 0.7);
        // Schema 5's untouched 0.32 default becomes 0.2; a picked level stays.
        let (s, changed) = Settings::parse(r#"{"schema":5,"glassFrostLevel":0.32}"#);
        assert!(changed);
        assert_eq!(s.glass_frost_level, DEFAULT_FROST_LEVEL);
        let (s, _) = Settings::parse(r#"{"schema":5,"glassFrostLevel":0.45}"#);
        assert_eq!(s.glass_frost_level, 0.45);
        // A current document keeps its level (clamped) and theme.
        let (s, changed) = Settings::parse(r#"{"schema":7,"theme":"midnight","glassFrostLevel":3.0}"#);
        assert!(!changed);
        assert_eq!((s.theme.as_str(), s.glass_frost_level), ("midnight", 1.0));
        assert!(!s.uses_glass_capture());
    }

    #[test]
    fn only_a_fresh_install_runs_the_setup_wizard() {
        assert!(!Settings::default().has_completed_setup);
        let (s, changed) = Settings::parse(r#"{"schema":6,"theme":"midnight"}"#);
        assert!(changed && s.has_completed_setup, "an existing install skips the wizard");
        assert_eq!((s.window_animation_style.as_str(), s.glass_tint.as_str()), ("genie", "clear"));
        let (s, _) = Settings::parse(r#"{"schema":7,"hasCompletedSetup":false}"#);
        assert!(!s.has_completed_setup, "a wizard left unfinished comes back");
    }
}
