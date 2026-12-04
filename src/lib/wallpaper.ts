import type { WallpaperPreset, WallpaperSeason, WallpaperSettings } from "../types/winglass";

export const WALLPAPER_SEASONS: WallpaperSeason[] = ["spring", "summer", "autumn", "winter", "night"];
export const MAX_WALLPAPER_PRESETS = 24;
export const MAX_WALLPAPER_FILE_BYTES = 32 * 1024;
export const DEFAULT_WALLPAPER_PRESET: WallpaperPreset = {
  id: "lakeside-summer", name: "", season: "summer", speed: 0.7, density: 1, glow: 0.65,
};
export const DEFAULT_WALLPAPER_SETTINGS: WallpaperSettings = {
  enabled: false, active: DEFAULT_WALLPAPER_PRESET, saved: [], fps: 24, pauseOnBattery: true,
};
export const BUILTIN_WALLPAPERS: WallpaperPreset[] = WALLPAPER_SEASONS.map((season) => ({
  ...DEFAULT_WALLPAPER_PRESET, id: `lakeside-${season}`, season,
}));

export function parseWallpaper(raw: string): WallpaperPreset {
  if (new TextEncoder().encode(raw).length > MAX_WALLPAPER_FILE_BYTES) throw new Error("size");
  let data: unknown;
  try { data = JSON.parse(raw); } catch { throw new Error("format"); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("format");
  const doc = data as Record<string, unknown>;
  if (doc.format !== "winglass-wallpaper" || doc.version !== 1 || !doc.preset || typeof doc.preset !== "object" || Array.isArray(doc.preset)) throw new Error("format");
  const p = doc.preset as Record<string, unknown>;
  const bounded = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
  if (!WALLPAPER_SEASONS.includes(p.season as WallpaperSeason) || !bounded(p.speed, 0.25, 1.5) || !bounded(p.density, 0.75, 1.5) || !bounded(p.glow, 0, 1)) throw new Error("format");
  const name = typeof p.name === "string" ? p.name.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 60) : "";
  return { id: `saved-${crypto.randomUUID()}`, name, season: p.season as WallpaperSeason, speed: p.speed, density: p.density, glow: p.glow };
}

export function wallpaperFile(preset: WallpaperPreset): string {
  return JSON.stringify({ format: "winglass-wallpaper", version: 1, preset: { name: preset.name, season: preset.season, speed: preset.speed, density: preset.density, glow: preset.glow } }, null, 2);
}
