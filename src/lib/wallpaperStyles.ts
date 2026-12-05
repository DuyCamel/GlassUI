import type { WallpaperPreset, WallpaperScene, WallpaperVariant } from "../types/winglass";

export interface WallpaperStyle {
  id: WallpaperVariant;
  tones: readonly [string, string, string, string, string];
  accent: string;
  secondary: string;
}

export const WALLPAPER_STYLES: Record<Exclude<WallpaperScene, "lakeside">, readonly WallpaperStyle[]> = {
  arcane: [
    { id: "obsidian-gold", tones: ["#14161e", "#353848", "#9e8767", "#d5b67f", "#f5e5bf"], accent: "#e8b85e", secondary: "#759c99" },
    { id: "amethyst-sigil", tones: ["#191525", "#3e3059", "#79669c", "#bca4cd", "#f3e3ee"], accent: "#d8abf5", secondary: "#d6b98b" },
    { id: "viridian-bone", tones: ["#101e20", "#254a49", "#54867b", "#acc7ad", "#ede5c8"], accent: "#82d6b6", secondary: "#d9b786" },
    { id: "crimson-relic", tones: ["#20161d", "#503544", "#946370", "#cf9d98", "#f3dfcf"], accent: "#e69284", secondary: "#a5a8bc" },
  ],
  "long-night": [
    { id: "honey-linen", tones: ["#211c23", "#59404b", "#b1846c", "#e1bd94", "#fae9cc"], accent: "#e9b76a", secondary: "#a4b1c8" },
    { id: "rose-ink", tones: ["#231b30", "#514564", "#92738c", "#d1a8b5", "#f7e5dd"], accent: "#e6a4af", secondary: "#a1b5ce" },
    { id: "petrol-copper", tones: ["#11242c", "#2c5058", "#668b8e", "#b5c9b9", "#f2e6cf"], accent: "#d5a276", secondary: "#8fb9c9" },
    { id: "lavender-paper", tones: ["#202237", "#4a4d70", "#8a88ac", "#c3bfda", "#f1ebed"], accent: "#dac5ed", secondary: "#c9b6a1" },
  ],
  torii: [
    { id: "vermilion-jade", tones: ["#101f25", "#244a4d", "#559b8e", "#b3cbb0", "#f2e8ce"], accent: "#f27d60", secondary: "#75b99c" },
    { id: "sakura-ink", tones: ["#211b2c", "#4d405e", "#8e748f", "#ceb0bc", "#f7e8de"], accent: "#e4a1b5", secondary: "#9aa3b6" },
    { id: "malachite-mist", tones: ["#0d211e", "#234c43", "#538b76", "#a8cbb2", "#eeead0"], accent: "#d9b96c", secondary: "#83bfa3" },
    { id: "indigo-brass", tones: ["#151b2f", "#33466a", "#7087a5", "#b7c7d0", "#f2e8cd"], accent: "#dab573", secondary: "#828fbd" },
  ],
  samurai: [
    { id: "glacier-steel", tones: ["#101e2d", "#27526b", "#58a5b5", "#afdae0", "#edf4e8"], accent: "#77d9e9", secondary: "#91a4ca" },
    { id: "ember-tide", tones: ["#211b28", "#4b405c", "#8e6b7e", "#c9a394", "#f4e2c8"], accent: "#e9a05f", secondary: "#a09acb" },
    { id: "jade-storm", tones: ["#102429", "#2b5055", "#5d8d87", "#aecabb", "#edf0d6"], accent: "#91d5ac", secondary: "#7b9cad" },
    { id: "orchid-silver", tones: ["#1d1d35", "#45436c", "#827ba6", "#c1b5d3", "#f1e8ea"], accent: "#d6b2ea", secondary: "#8fb7ca" },
  ],
};

export function wallpaperStyles(scene: WallpaperScene): readonly WallpaperStyle[] {
  return scene === "lakeside" ? [] : WALLPAPER_STYLES[scene];
}

export function defaultWallpaperVariant(scene: WallpaperScene): WallpaperVariant {
  return wallpaperStyles(scene)[0]?.id ?? "original";
}

export function isWallpaperVariant(scene: WallpaperScene, variant: unknown): variant is WallpaperVariant {
  return scene === "lakeside" ? variant === "original" : wallpaperStyles(scene).some((style) => style.id === variant);
}

export function wallpaperStyle(preset: Pick<WallpaperPreset, "scene" | "variant">): WallpaperStyle | undefined {
  const styles = wallpaperStyles(preset.scene);
  return styles.find((style) => style.id === preset.variant) ?? styles[0];
}
