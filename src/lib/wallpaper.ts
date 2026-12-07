import type { WallpaperLighting, WallpaperPreset, WallpaperScene, WallpaperSeason, WallpaperSettings, WallpaperVariant } from "../types/winglass";
import { defaultWallpaperVariant, isWallpaperVariant, wallpaperStyles } from "./wallpaperStyles";

export const WALLPAPER_SCENES: WallpaperScene[] = ["lakeside", "arcane", "long-night", "torii", "samurai", "cherry-falls", "moon-meadow"];
export const WALLPAPER_LIGHTING: WallpaperLighting[] = ["original", "day", "dusk", "night"];
export const WALLPAPER_SEASONS: WallpaperSeason[] = ["spring", "summer", "autumn", "winter", "night"];
export const MAX_WALLPAPER_PRESETS = 24;
export const MAX_WALLPAPER_FILE_BYTES = 32 * 1024;
export const WALLPAPER_FILE_SUFFIX = ".glassui-wallpaper.json";
export const WALLPAPER_FILE_SUFFIXES = [WALLPAPER_FILE_SUFFIX, ".winglass-wallpaper.json"];

export function isWallpaperFileName(name: string): boolean {
  const lower = name.toLowerCase();
  return WALLPAPER_FILE_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

export const DEFAULT_WALLPAPER_PRESET: WallpaperPreset = {
  id: "lakeside-summer", name: "", scene: "lakeside", variant: "original", lighting: "original", brightness: 1,
  season: "summer", speed: 0.7, density: 1, glow: 0.65,
};
export const DEFAULT_WALLPAPER_SETTINGS: WallpaperSettings = {
  enabled: false, active: DEFAULT_WALLPAPER_PRESET, saved: [], fps: 24, pauseOnBattery: true,
};
export const BUILTIN_WALLPAPERS: WallpaperPreset[] = WALLPAPER_SCENES.map((scene) => ({
  ...DEFAULT_WALLPAPER_PRESET, scene, variant: defaultWallpaperVariant(scene),
  id: scene === "lakeside" ? DEFAULT_WALLPAPER_PRESET.id : scene,
  speed: scene === "lakeside" ? DEFAULT_WALLPAPER_PRESET.speed : 0.65,
  glow: scene === "lakeside" ? DEFAULT_WALLPAPER_PRESET.glow : 0.25,
}));

const isWallpaperScene = (value: unknown): value is WallpaperScene => WALLPAPER_SCENES.includes(value as WallpaperScene);

function legacyWallpaperVariant(scene: WallpaperScene, lighting: unknown): WallpaperVariant {
  const index = WALLPAPER_LIGHTING.indexOf(lighting as WallpaperLighting);
  return wallpaperStyles(scene)[index]?.id ?? defaultWallpaperVariant(scene);
}

function normalizeWallpaperPreset(preset: Partial<WallpaperPreset> = {}): WallpaperPreset {
  const scene = isWallpaperScene(preset.scene) ? preset.scene : DEFAULT_WALLPAPER_PRESET.scene;
  const variant = isWallpaperVariant(scene, preset.variant) ? preset.variant
    : preset.variant === undefined ? legacyWallpaperVariant(scene, preset.lighting) : defaultWallpaperVariant(scene);
  return { ...DEFAULT_WALLPAPER_PRESET, ...preset, scene, variant };
}

type StoredWallpaperSettings = Partial<Omit<WallpaperSettings, "active" | "saved">> & {
  active?: Partial<WallpaperPreset>;
  saved?: Partial<WallpaperPreset>[];
};

export function normalizeWallpaperSettings(wallpaper?: StoredWallpaperSettings): WallpaperSettings {
  return {
    ...DEFAULT_WALLPAPER_SETTINGS,
    ...wallpaper,
    active: normalizeWallpaperPreset(wallpaper?.active),
    saved: (wallpaper?.saved ?? []).map(normalizeWallpaperPreset),
  };
}

export function parseWallpaper(raw: string): WallpaperPreset {
  if (new TextEncoder().encode(raw).length > MAX_WALLPAPER_FILE_BYTES) throw new Error("size");
  let data: unknown;
  try { data = JSON.parse(raw); } catch { throw new Error("format"); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("format");
  const doc = data as Record<string, unknown>;
  if (doc.format !== "winglass-wallpaper" || (doc.version !== 1 && doc.version !== 2)
    || !doc.preset || typeof doc.preset !== "object" || Array.isArray(doc.preset)) throw new Error("format");
  const p = doc.preset as Record<string, unknown>;
  // Old files without an explicit scene remain lakeside presets, regardless of id.
  const scene = doc.version === 1 && p.scene === undefined ? DEFAULT_WALLPAPER_PRESET.scene : p.scene;
  const lighting = p.lighting === undefined ? DEFAULT_WALLPAPER_PRESET.lighting : p.lighting;
  const brightness = p.brightness === undefined ? DEFAULT_WALLPAPER_PRESET.brightness : p.brightness;
  const bounded = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
  if (!isWallpaperScene(scene) || !WALLPAPER_LIGHTING.includes(lighting as WallpaperLighting)
    || !WALLPAPER_SEASONS.includes(p.season as WallpaperSeason) || !bounded(p.speed, 0.25, 1.5)
    || !bounded(p.density, 0.75, 1.5) || !bounded(p.glow, 0, 1) || !bounded(brightness, 0.5, 1.5)) throw new Error("format");
  const variant = doc.version === 1 && p.variant === undefined ? legacyWallpaperVariant(scene, lighting) : p.variant;
  if (!isWallpaperVariant(scene, variant)) throw new Error("format");
  const name = typeof p.name === "string" ? p.name.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 60) : "";
  return {
    id: `saved-${crypto.randomUUID()}`, name, scene, variant, lighting: lighting as WallpaperLighting,
    brightness, season: p.season as WallpaperSeason, speed: p.speed, density: p.density, glow: p.glow,
  };
}

export function wallpaperFile(preset: WallpaperPreset): string {
  return JSON.stringify({ format: "winglass-wallpaper", version: 2, preset: {
    name: preset.name, scene: preset.scene, variant: preset.variant, lighting: preset.lighting, brightness: preset.brightness,
    season: preset.season, speed: preset.speed, density: preset.density, glow: preset.glow,
  } }, null, 2);
}
