import type { WallpaperLighting, WallpaperPreset, WallpaperSeason } from "../types/winglass";
import { createAsciiClip } from "./asciiClips";
import { wallpaperStyle } from "./wallpaperStyles";

const SCENE_ASPECT = 16 / 9;
export type LandscapeQuality = "preview" | "desktop";
type Size = { width: number; height: number };
type SourceView = Size & { x: number; y: number };

/** Fit without stretching. Desktop dimensions are physical pixels, previews may use DPR. */
export function landscapeBufferSize(width: number, height: number, pixelRatio = 1,
  quality: LandscapeQuality = "preview", limits: Size = { width: 3840, height: 3840 }, artwork = false): Size | null {
  if (![width, height].every((n) => Number.isFinite(n) && n > 0) ||
    ![limits.width, limits.height].every((n) => Number.isFinite(n) && n >= 1)) return null;
  const desktop = quality === "desktop";
  const portrait = height > width;
  const maxWidth = Math.min(desktop ? (portrait ? (artwork ? 1080 : 2160) : (artwork ? 1920 : 3840)) : 1600, Math.floor(limits.width));
  const maxHeight = Math.min(desktop ? (portrait ? (artwork ? 1920 : 3840) : (artwork ? 1080 : 2160)) : 900, Math.floor(limits.height));
  // Fit dimensions first, so even enormous finite inputs cannot overflow width * height.
  const scale = Math.min(finite(pixelRatio, 1, 0.5, 2), maxWidth / width, maxHeight / height);
  const w = width * scale, h = height * scale;
  const budgetScale = Math.min(1, Math.sqrt((desktop ? (artwork ? 2_073_600 : 8_294_400) : 1_440_000) / (w * h)));
  return {
    width: Math.max(1, Math.min(maxWidth, Math.round(w * budgetScale))),
    height: Math.max(1, Math.min(maxHeight, Math.round(h * budgetScale))),
  };
}

/** The same 16:9 world crop as the shader, rasterized only where the display samples it. */
export function landscapeSourceView(width: number, height: number, artwork = false): SourceView | null {
  if (![width, height].every((n) => Number.isFinite(n) && n > 0)) return null;
  const aspect = width / height;
  if (!Number.isFinite(aspect) || aspect <= 0) return null;
  // The lake's right-biased crop keeps its swing and trunk; artworks frame the central subject.
  const cropWidth = Math.max(artwork ? 0 : 0.36, Math.min(aspect / SCENE_ASPECT, 1));
  const cropHeight = Math.min(SCENE_ASPECT / aspect, 1);
  const centerX = artwork ? 0.5 : 0.84 + (0.5 - 0.84) * cropWidth;
  return { x: centerX - cropWidth / 2, y: (1 - cropHeight) / 2, width: cropWidth, height: cropHeight };
}
const GLYPHS = " .,:;i!+*?%$#@/\\|_-=o^v~";
const ATLAS_CELL_W = 24;
const ATLAS_CELL_H = 36;

type Palette = {
  sky: string; horizon: string; mist: string; sun: string;
  distant: string; water: string; deepWater: string; reflection: string;
  ground: string; grass: string; grassLight: string;
  leafDark: string; leaf: string; leafLight: string; leafGold: string;
  bark: string; barkLight: string; flowers: string[]; particle: [number, number, number];
};

const PALETTES: Record<WallpaperSeason, Palette> = {
  spring: {
    sky: "#8cc2b1", horizon: "#c4e2b6", mist: "#aad8bd", sun: "#fff2bd",
    distant: "#346f69", water: "#398e88", deepWater: "#153c4a", reflection: "#c9f4cf",
    ground: "#173a2e", grass: "#568a45", grassLight: "#b6d883",
    leafDark: "#193d3c", leaf: "#418654", leafLight: "#b5d983", leafGold: "#e5c5c0",
    bark: "#282b28", barkLight: "#807658", flowers: ["#f6bfd8", "#fff2d1", "#cb9ade"],
    particle: [1, 0.76, 0.87],
  },
  summer: {
    sky: "#82b7ad", horizon: "#b9d8ac", mist: "#a8cdb1", sun: "#fff0b1",
    distant: "#2c6963", water: "#278e89", deepWater: "#123b47", reflection: "#c3f4c0",
    ground: "#18371e", grass: "#5f8c31", grassLight: "#c1db68",
    leafDark: "#163c2c", leaf: "#447c2c", leafLight: "#a4c85b", leafGold: "#e4e78b",
    bark: "#242922", barkLight: "#817654", flowers: ["#fff3b1", "#eab6cc", "#9ecedb"],
    particle: [0.88, 1, 0.49],
  },
  autumn: {
    sky: "#bbb6a3", horizon: "#edc49b", mist: "#c3b698", sun: "#fff0c1",
    distant: "#606e61", water: "#448b8d", deepWater: "#233b4d", reflection: "#e4e2b7",
    ground: "#463124", grass: "#aa8b38", grassLight: "#f3d37c",
    leafDark: "#4d2c2d", leaf: "#bc4c26", leafLight: "#f5a444", leafGold: "#ffdc87",
    bark: "#302b2b", barkLight: "#a27f5f", flowers: ["#f4cd70", "#df774b", "#e6b8a8"],
    particle: [1, 0.59, 0.27],
  },
  winter: {
    sky: "#889cb8", horizon: "#d2e2e7", mist: "#bbcfdc", sun: "#f5f4e0",
    distant: "#4d687d", water: "#678d9f", deepWater: "#293d5e", reflection: "#deecf6",
    ground: "#72899d", grass: "#b2c5d3", grassLight: "#f3f1e6",
    leafDark: "#344853", leaf: "#829caa", leafLight: "#e2e9e8", leafGold: "#f9f7ec",
    bark: "#303740", barkLight: "#8d969d", flowers: ["#f2f6f6", "#b7d3e8", "#e5d8b6"],
    particle: [0.84, 0.93, 1],
  },
  night: {
    sky: "#172a50", horizon: "#4c6c80", mist: "#437486", sun: "#cce9ef",
    distant: "#1c3c56", water: "#1e697d", deepWater: "#10273e", reflection: "#95e3df",
    ground: "#102c35", grass: "#2b5961", grassLight: "#71b2a5",
    leafDark: "#101f36", leaf: "#285146", leafLight: "#6c9a83", leafGold: "#a1cbb2",
    bark: "#162331", barkLight: "#4e6f74", flowers: ["#91d5d7", "#b5abd9", "#d4e3ad"],
    particle: [0.72, 1, 0.63],
  },
};

function randomSource(seed: number) {
  return () => {
    seed |= 0;
    seed = seed + 0x6d2b79f5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

function surface(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas2D is unavailable");
  return { canvas, context };
}

function nightLighting(season: WallpaperSeason, lighting: WallpaperLighting) {
  return lighting === "night" || (lighting === "original" && season === "night");
}

function sceneryPalette(season: WallpaperSeason, lighting: WallpaperLighting): Palette {
  const seasonal = PALETTES[season === "night" && lighting !== "original" && lighting !== "night" ? "summer" : season];
  if (!nightLighting(season, lighting) || season === "night") return seasonal;
  // Night changes the sky/light source, without erasing autumn foliage or winter snow.
  const night = PALETTES.night;
  const moonlit = (color: string, tint: string) => {
    const mixed = [1, 3, 5].map((offset) => Math.round(
      parseInt(color.slice(offset, offset + 2), 16) * 0.30 + parseInt(tint.slice(offset, offset + 2), 16) * 0.70,
    ).toString(16).padStart(2, "0"));
    return `#${mixed.join("")}`;
  };
  return {
    ...night,
    ground: moonlit(seasonal.ground, night.ground), grass: moonlit(seasonal.grass, night.grass),
    grassLight: moonlit(seasonal.grassLight, night.grassLight),
    leafDark: moonlit(seasonal.leafDark, night.leafDark), leaf: moonlit(seasonal.leaf, night.leaf),
    leafLight: moonlit(seasonal.leafLight, night.leafLight), leafGold: moonlit(seasonal.leafGold, night.leafGold),
    flowers: seasonal.flowers.map((color) => moonlit(color, night.sun)), particle: seasonal.particle,
  };
}

// Rasterize only the visible world crop, avoiding oversized textures on portrait displays.
function paintScenery(season: WallpaperSeason, lighting: WallpaperLighting, width: number, height: number, view: SourceView) {
  const { canvas, context: c } = surface(width, height);
  const { canvas: mask, context: m } = surface(width, height);
  const p = sceneryPalette(season, lighting);
  const isNight = nightLighting(season, lighting);
  const rnd = randomSource(82671);
  for (const context of [c, m]) {
    context.scale(width / view.width, height / view.height);
    context.translate(-view.x, -view.y);
  }
  m.fillStyle = "#000";
  m.fillRect(0, 0, 1, 1);
  const ellipse = (x: number, y: number, rx: number, ry: number, color: string, material?: string) => {
    c.fillStyle = color;
    c.beginPath(); c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); c.fill();
    if (material) {
      m.fillStyle = material;
      m.beginPath(); m.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); m.fill();
    }
  };
  const sky = c.createLinearGradient(0, 0, 0, 0.59);
  sky.addColorStop(0, p.sky); sky.addColorStop(1, p.horizon);
  c.fillStyle = sky; c.fillRect(0, 0, 1, 1);
  const sunX = isNight ? 0.40 : 0.36;
  const light = c.createRadialGradient(sunX, 0.29, 0.003, sunX, 0.29, 0.43);
  light.addColorStop(0, p.sun); light.addColorStop(0.12, p.horizon + "c0");
  light.addColorStop(1, p.horizon + "00");
  c.fillStyle = light; c.fillRect(0, 0, 1, 0.6);
  if (isNight) {
    ellipse(sunX, 0.279, 0.020, 0.0355, p.sun);
    ellipse(sunX + 0.008, 0.273, 0.019, 0.034, p.sky);
    for (let i = 0; i < 150; i++) {
      c.globalAlpha = 0.3 + rnd() * 0.7;
      ellipse(rnd(), rnd() * 0.45, 0.0006, 0.0011, p.sun);
    }
    c.globalAlpha = 1;
  }

  // Several translucent woodland planes leave a luminous clearing in the middle.
  for (let layer = 0; layer < 3; layer++) {
    const baseline = 0.484 + layer * 0.019;
    c.globalAlpha = 0.14 + layer * 0.13;
    for (let i = 0; i < 105; i++) {
      const x = i / 104 + (rnd() - 0.5) * 0.02;
      const height = 0.045 + rnd() * 0.14 + Math.abs(x - 0.43) * 0.16;
      const width = 0.012 + rnd() * 0.016;
      c.fillStyle = p.distant;
      c.fillRect(x, baseline - height, 0.001 + layer * 0.0007, height);
      for (let k = 0; k < 4; k++) {
        ellipse(x, baseline - height + k * height * 0.16, width * (0.55 + k * 0.1), height * 0.24, p.distant);
      }
    }
  }
  c.globalAlpha = 1;
  const mist = c.createLinearGradient(0, 0.40, 0, 0.55);
  mist.addColorStop(0, p.mist + "00"); mist.addColorStop(0.7, p.mist + "b0"); mist.addColorStop(1, p.mist + "00");
  c.fillStyle = mist; c.fillRect(0, 0.39, 1, 0.17);
  // A crisp, low far bank survives the mist; tall trees recede into the bright air.
  c.globalAlpha = 0.38;
  for (let i = 0; i < 90; i++) {
    const x = i / 89 + (rnd() - 0.5) * 0.012;
    const height = 0.012 + rnd() * 0.042;
    ellipse(x, 0.488 - height * 0.45, 0.006 + rnd() * 0.012, height, p.distant);
  }
  c.globalAlpha = 1;

  const lake = c.createLinearGradient(0, 0.48, 0, 0.83);
  lake.addColorStop(0, p.water); lake.addColorStop(0.5, p.water); lake.addColorStop(1, p.deepWater);
  c.fillStyle = lake; c.fillRect(0, 0.493, 1, 0.39);
  m.fillStyle = "#f00"; m.fillRect(0, 0.493, 1, 0.39);
  // Broken, long reflections, not an expensive live mirror render.
  for (let i = 0; i < 1050; i++) {
    const y = 0.504 + rnd() * 0.31;
    const x = rnd();
    const inPath = Math.exp(-(((x - sunX) / (0.04 + (y - 0.49) * 0.43)) ** 2));
    c.globalAlpha = 0.035 + rnd() * 0.16 + inPath * 0.25;
    c.fillStyle = rnd() < 0.63 ? p.reflection : p.deepWater;
    c.fillRect(x, y, 0.001 + rnd() * (0.008 + (y - 0.49) * 0.07), 0.0008 + rnd() * 0.0018);
  }
  c.globalAlpha = 1;
  const reflection = c.createRadialGradient(sunX, 0.59, 0.003, sunX, 0.59, 0.19);
  reflection.addColorStop(0, p.reflection + "60"); reflection.addColorStop(1, p.reflection + "00");
  c.fillStyle = reflection; c.save(); c.translate(0, 0.31); c.scale(1, 0.5); c.fillRect(0, 0, 1, 1); c.restore();

  // A diagonal bank, with a low open shore underneath the swing.
  const shoreY = (x: number) => 0.775 - 0.08 * x + 0.022 * Math.sin(x * 9 + 0.4);
  const bankPath = (ctx: CanvasRenderingContext2D) => {
    ctx.beginPath(); ctx.moveTo(0, shoreY(0));
    for (let i = 1; i <= 80; i++) ctx.lineTo(i / 80, shoreY(i / 80));
    ctx.lineTo(1, 1); ctx.lineTo(0, 1); ctx.closePath();
  };
  const bank = c.createLinearGradient(0, 0.7, 0.1, 1);
  bank.addColorStop(0, p.grassLight); bank.addColorStop(0.37, p.grass); bank.addColorStop(1, p.ground);
  c.fillStyle = bank; bankPath(c); c.fill();
  m.fillStyle = "#00f"; bankPath(m); m.fill();
  // Dappled sunlight and pools of shadow describe the grass before individual blades.
  for (let i = 0; i < 250; i++) {
    const x = rnd(); const y = shoreY(x) + rnd() * 0.30;
    c.globalAlpha = 0.045 + rnd() * 0.12;
    ellipse(x, y, 0.015 + rnd() * 0.055, 0.007 + rnd() * 0.02, rnd() < 0.6 ? p.grassLight : p.ground);
  }
  c.globalAlpha = 1;
  // Large tree shadow, following the slope towards the viewer.
  c.save(); c.globalAlpha = 0.44; c.fillStyle = p.ground;
  c.beginPath(); c.moveTo(0.86, 0.70); c.bezierCurveTo(0.70, 0.78, 0.47, 0.80, 0.27, 1);
  c.lineTo(0.73, 1); c.bezierCurveTo(0.77, 0.87, 0.88, 0.77, 0.91, 0.70); c.fill(); c.restore();

  for (let i = 0; i < 7500; i++) {
    const x = rnd(); const y = shoreY(x) + rnd() * (1.04 - shoreY(x));
    const depth = (y - 0.69) / 0.35;
    const height = (0.002 + rnd() * 0.014) * (0.4 + depth);
    c.globalAlpha = 0.2 + rnd() * 0.6;
    c.strokeStyle = rnd() < 0.52 ? p.grassLight : p.ground;
    c.lineWidth = 0.00045 + depth * 0.0004;
    c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo(x - 0.001, y - height * 0.6, x + (rnd() - 0.5) * 0.008, y - height); c.stroke();
  }
  c.globalAlpha = 1;
  for (let i = 0; i < 410; i++) {
    const x = rnd(); const y = shoreY(x) + 0.013 + rnd() * 0.24;
    const size = 0.0008 + (y - 0.69) * 0.005;
    c.globalAlpha = 0.45 + rnd() * 0.5;
    const color = p.flowers[Math.floor(rnd() * p.flowers.length)];
    ellipse(x, y, size, size * 1.65, color);
    if (i % 3 === 0) {
      ellipse(x - size, y, size * 0.6, size, color);
      ellipse(x + size, y, size * 0.6, size, color);
      ellipse(x, y - size * 1.4, size * 0.6, size, p.sun);
    }
  }
  c.globalAlpha = 1;

  // A sculptural right-hand trunk and a low, sweeping branch make a real canopy arch.
  const trunkPath = (ctx: CanvasRenderingContext2D) => {
    ctx.beginPath(); ctx.moveTo(0.809, 0.762);
    ctx.bezierCurveTo(0.85, 0.651, 0.852, 0.43, 0.849, 0.27);
    ctx.bezierCurveTo(0.834, 0.13, 0.855, 0.035, 0.852, -0.06);
    ctx.lineTo(0.958, -0.06);
    ctx.bezierCurveTo(0.915, 0.21, 0.925, 0.51, 0.928, 0.68);
    ctx.bezierCurveTo(0.93, 0.72, 0.963, 0.735, 0.975, 0.752);
    ctx.bezierCurveTo(0.915, 0.734, 0.881, 0.768, 0.854, 0.755);
    ctx.lineTo(0.809, 0.762); ctx.closePath();
  };
  const bark = c.createLinearGradient(0.825, 0, 0.935, 0);
  bark.addColorStop(0, p.barkLight); bark.addColorStop(0.18, p.bark);
  bark.addColorStop(0.69, p.bark); bark.addColorStop(1, p.barkLight);
  c.fillStyle = bark; trunkPath(c); c.fill();
  m.fillStyle = "#000"; trunkPath(m); m.fill();
  c.save(); trunkPath(c); c.clip();
  for (let i = 0; i < 135; i++) {
    const x = 0.82 + rnd() * 0.13; const y = rnd() * 0.8;
    c.globalAlpha = 0.12 + rnd() * 0.28; c.strokeStyle = rnd() < 0.5 ? p.barkLight : "#090f13";
    c.lineWidth = 0.0007 + rnd() * 0.0018;
    c.beginPath(); c.moveTo(x, y); c.bezierCurveTo(x - 0.006, y + 0.06, x + 0.004, y + 0.10, x - 0.004, y + 0.16); c.stroke();
  }
  c.restore(); c.globalAlpha = 1;
  type Branch = [number, number, number, number, number, number, number, number, number];
  const branches: Branch[] = [
    [0.88, 0.27, 0.73, 0.13, 0.49, 0.075, 0.22, 0.18, 0.034],
    [0.89, 0.17, 0.76, 0.03, 0.60, 0.015, 0.45, -0.025, 0.028],
    [0.87, 0.32, 0.74, 0.22, 0.62, 0.17, 0.51, 0.205, 0.019],
    [0.90, 0.17, 0.97, 0.065, 1.06, 0.05, 1.1, 0.11, 0.025],
    [0.57, 0.13, 0.50, 0.07, 0.39, 0.10, 0.31, 0.045, 0.009],
    [0.34, 0.14, 0.24, 0.11, 0.19, 0.20, 0.10, 0.20, 0.009],
  ];
  const branchPath = (ctx: CanvasRenderingContext2D, b: Branch) => {
    ctx.lineCap = "round"; ctx.lineWidth = b[8]; ctx.beginPath();
    ctx.moveTo(b[0], b[1]); ctx.bezierCurveTo(b[2], b[3], b[4], b[5], b[6], b[7]); ctx.stroke();
  };
  for (const b of branches) {
    c.strokeStyle = p.bark; branchPath(c, b);
    m.strokeStyle = "#000"; branchPath(m, b);
    const [x, y, cx, cy, , , ex, ey] = b;
    for (let k = 0; k < 13; k++) {
      const t = k / 13;
      c.strokeStyle = p.bark; c.lineWidth = 0.0016 * (1 - t * 0.6);
      c.beginPath(); c.moveTo(x + (ex - x) * t, y + (ey - y) * t);
      c.quadraticCurveTo(cx + (ex - cx) * t, cy - 0.01, x + (ex - x) * t - 0.04, y + (ey - y) * t - 0.06 - rnd() * 0.05); c.stroke();
    }
  }

  // Overlapping irregular leaf clouds, followed by thousands of tiny lit leaves.
  // Winter retains a delicate snowy canopy rather than becoming an empty grey scene.
  const crown = (x: number) => 0.19 + 0.055 * Math.sin(x * 7.5 + 0.6) + 0.035 * Math.sin(x * 22 + 0.8);
  for (let i = 0; i < 210; i++) {
    const x = rnd() * 1.10 - 0.05;
    const y = crown(x) - rnd() * 0.19;
    const size = 0.025 + rnd() * 0.053;
    ellipse(x, y, size, size * (0.8 + rnd() * 0.6), rnd() < 0.6 ? p.leafDark : p.leaf, "#0f0");
  }
  for (let i = 0; i < 10500; i++) {
    const x = rnd() * 1.1 - 0.05;
    const y = crown(x) - rnd() * 0.26 + (rnd() < 0.10 ? rnd() * 0.055 : 0);
    const rim = Math.exp(-(((y - crown(x) + 0.025) / 0.035) ** 2));
    const lightSide = 0.43 + Math.sin(x * 18 + y * 31) * 0.22 + Math.sin(x * 39 - y * 44) * 0.20 + rim * 0.23;
    const chance = rnd() * 0.56 + lightSide * 0.44;
    const color = chance < 0.20 ? p.leafDark : chance < 0.57 ? p.leaf : chance < 0.87 ? p.leafLight : p.leafGold;
    const size = 0.001 + rnd() * (season === "winter" ? 0.002 : 0.0034);
    ellipse(x, y, size * 1.1, size * (1.0 + rnd()), color, "#0f0");
  }
  // Willow-like hanging sprays frame the opening without blocking the lake.
  for (let i = 0; i < 155; i++) {
    const x = rnd() * 0.76;
    const root = crown(x) + 0.013;
    const length = 0.025 + rnd() * (x < 0.28 ? 0.23 : 0.10);
    c.strokeStyle = p.leaf; c.lineWidth = 0.0006;
    c.beginPath(); c.moveTo(x, root); c.quadraticCurveTo(x - 0.007, root + length * 0.7, x + 0.004, root + length); c.stroke();
    for (let k = 0; k < length * 180; k++) {
      const y = root + k / 180;
      ellipse(x + Math.sin(k * 1.9) * 0.003, y, 0.0016 + rnd() * 0.0013, 0.0035, rnd() < 0.45 ? p.leafLight : p.leaf, "#0f0");
    }
  }
  // Subtle atmosphere between the open arch and the distant shore.
  c.globalCompositeOperation = "screen";
  for (let i = 0; i < 5; i++) {
    c.globalAlpha = isNight ? 0.022 : 0.042;
    c.fillStyle = p.sun;
    c.beginPath(); c.moveTo(0.29 + i * 0.028, 0.08); c.lineTo(0.34 + i * 0.065, 0.51);
    c.lineTo(0.38 + i * 0.065, 0.51); c.closePath(); c.fill();
  }
  c.globalAlpha = 1; c.globalCompositeOperation = "source-over";
  return { canvas, mask };
}

let cachedAtlas: HTMLCanvasElement | null = null;
function glyphAtlas() {
  if (cachedAtlas) return cachedAtlas;
  const { canvas, context: c } = surface(ATLAS_CELL_W * GLYPHS.length, ATLAS_CELL_H * 2);
  c.font = '600 33px "Cascadia Mono", Consolas, "Courier New", monospace';
  c.textAlign = "center"; c.textBaseline = "middle"; c.fillStyle = "white";
  for (let i = 0; i < GLYPHS.length; i++) {
    const x = i * ATLAS_CELL_W + ATLAS_CELL_W / 2;
    c.fillText(GLYPHS[i], x, ATLAS_CELL_H / 2 + 1);
    c.save(); c.filter = "blur(2px)";
    c.fillText(GLYPHS[i], x, ATLAS_CELL_H * 1.5 + 1); c.restore();
  }
  cachedAtlas = canvas;
  return canvas;
}

const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D uScene;
uniform sampler2D uMask;
uniform sampler2D uAtlas;
uniform vec2 uResolution;
uniform vec4 uSourceView;
uniform vec2 uGrid;
uniform vec4 uSettings;
uniform vec3 uParticle;
uniform int uSeason;
uniform int uNight;
uniform int uArtwork;
uniform int uLighting;
uniform float uBrightness;
uniform vec3 uTone0;
uniform vec3 uTone1;
uniform vec3 uTone2;
uniform vec3 uTone3;
uniform vec3 uTone4;
uniform vec3 uAccent;
uniform vec3 uSecondary;
out vec4 outColor;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
float segment(vec2 p, vec2 a, vec2 b) {
  vec2 d = b-a;
  return length(p-a-d*clamp(dot(p-a,d)/dot(d,d),0.0,1.0));
}
vec2 world(vec2 p) { return uSourceView.xy+p*uSourceView.zw; }
vec2 sourceUV(vec2 p) { return (p-uSourceView.xy)/uSourceView.zw; }
vec3 relight(vec3 color, vec2 p) {
  if(uLighting==1) return pow(max(color,vec3(0.0)),vec3(0.86))*vec3(1.08,1.04,0.95);
  if(uLighting==2) {
    vec3 tint=mix(vec3(0.76,0.51,1.02),vec3(1.25,0.79,0.53),smoothstep(0.12,0.82,p.y));
    return color*tint*0.92;
  }
  // Lakeside already has its original moonlit painted palette, including moon/stars.
  return color;
}
vec3 artworkPalette(float tone) {
  float v=clamp(tone,0.0,1.0);
  if(v<0.22) return mix(uTone0,uTone1,v/0.22);
  if(v<0.50) return mix(uTone1,uTone2,(v-0.22)/0.28);
  if(v<0.78) return mix(uTone2,uTone3,(v-0.50)/0.28);
  return mix(uTone3,uTone4,(v-0.78)/0.22);
}
float veil(float value,float start,float end,float feather) {
  return smoothstep(start,start+feather,value)*(1.0-smoothstep(end-feather,end,value));
}
float waterfallArea(vec2 p) {
  return veil(p.x+p.y*0.085,0.485,0.776,0.055)*veil(p.y,0.204,0.712,0.065);
}
float meadowMoonDistance(vec2 p) {
  return length((p-vec2(0.619,0.262))*vec2(1.78,1.0));
}
float driftingLights(vec2 field,float density,float t) {
  vec2 tile=floor(field);
  float seed=hash(tile);
  vec2 point=0.24+0.52*vec2(hash(tile+9.2),hash(tile+31.7));
  float shape=1.0-smoothstep(0.065,0.20,length((fract(field)-point)*vec2(1.0,0.85)));
  float twinkle=sin(t*0.85+seed*29.0);
  return step(1.0-density,seed)*shape*(0.42+0.58*twinkle*twinkle);
}
vec3 illustratedSource(vec2 p) {
  float t=uSettings.x;
  if(uArtwork==5) {
    // Follow the slant of the whitewater and keep its cliff edge anchored.
    float falls=waterfallArea(p);
    float pool=smoothstep(0.702,0.755,p.y)*veil(p.x,0.04,0.98,0.14);
    vec2 offset=vec2(pool*sin(p.y*150.0+t*1.3)*0.005,falls*sin(p.x*120.0+t*0.9)*0.013);
    vec3 source=texture(uScene,p+offset).rgb;
    float streak=sin(p.y*122.0-t*6.3+sin(p.x*203.0)*1.7);
    float reflected=sin(p.y*270.0+t*2.1+sin(p.x*34.0)*1.1);
    source*=1.0+falls*streak*0.15+pool*reflected*0.16;
    float fog=veil(p.x,0.28,0.91,0.20)*exp(-pow((p.y-0.682)/0.047,2.0));
    source+=vec3(0.34,0.55,0.78)*fog*(0.05+0.08*sin(p.x*29.0-t*0.82));
    vec2 drift=vec2(t*0.013+sin(t*0.42+p.y*7.0)*0.025,t*0.026);
    float petals=driftingLights((p-drift)*vec2(50.0,30.0),0.13,t*0.7);
    petals*=veil(p.y,0.10,0.95,0.16)*veil(p.x,0.02,0.74,0.18);
    return source+vec3(0.73,0.29,0.31)*petals*0.82;
  }
  // Keep the moon and horizon fixed while clouds and nearby grass sway.
  float clouds=veil(p.y,0.08,0.445,0.055)*smoothstep(0.083,0.15,meadowMoonDistance(p));
  float meadow=smoothstep(0.57,0.93,p.y);
  float wind=sin(p.x*9.0+p.y*7.0-t*1.17)+0.34*sin(p.x*23.0-t*1.62);
  vec2 offset=vec2(clouds*sin(t*0.17)*0.024+meadow*wind*0.007,meadow*wind*0.0025);
  vec3 source=texture(uScene,p+offset).rgb;
  vec2 drift=vec2(t*0.008+sin(t*0.52+p.y*8.0)*0.014,-t*0.012);
  float fireflies=driftingLights((p-drift)*vec2(37.0,24.0),0.12,t)*veil(p.y,0.56,0.98,0.12);
  return source+vec3(0.48,0.68,0.14)*fireflies;
}
vec3 renderIllustration(vec2 local,vec2 p,float grain) {
  vec3 source=illustratedSource(p);
  float light=clamp(dot(source,vec3(0.2126,0.7152,0.0722)),0.0,1.0);
  vec3 pigment=mix(uTone1*0.78,uTone2,smoothstep(0.08,0.64,light));
  float focus;
  if(uArtwork==5) {
    float blossom=smoothstep(0.035,0.19,source.r-source.g)*(1.0-smoothstep(0.46,0.60,p.x));
    float stream=waterfallArea(p)*smoothstep(0.18,0.52,light)*smoothstep(-0.035,0.11,source.b-source.r);
    float lake=smoothstep(0.70,0.78,p.y)*smoothstep(0.015,0.20,source.b-source.r);
    pigment=mix(pigment,uSecondary,max(stream,lake*0.42));
    pigment=mix(pigment,uAccent,blossom);
    focus=max(blossom,max(stream,lake*0.34));
  } else {
    float field=smoothstep(0.53,0.65,p.y);
    float grass=field*smoothstep(0.014,0.15,source.g-source.r);
    float daisies=field*smoothstep(0.22,0.56,light)*(1.0-smoothstep(0.085,0.22,source.b-source.r));
    float moon=(1.0-smoothstep(0.060,0.083,meadowMoonDistance(p)))*smoothstep(0.29,0.62,light);
    pigment=mix(pigment,uSecondary,grass*0.88);
    pigment=mix(pigment,uAccent,daisies);
    pigment=mix(pigment,uTone4,moon);
    focus=max(moon,max(daisies,grass*0.48));
  }
  pigment=mix(pigment,uTone4,smoothstep(0.73,1.0,light)*0.36);
  float coverage=clamp(light*(0.80+0.50*focus)+(grain-0.64)*0.13,0.0,0.999);
  float glyph=floor(coverage*14.0);
  float atlasX=(glyph+local.x)/${GLYPHS.length.toFixed(1)};
  float ink=texture(uAtlas,vec2(atlasX,local.y*0.5)).a;
  float halo=texture(uAtlas,vec2(atlasX,0.5+local.y*0.5)).a;
  float wash=pow(light,1.18)*mix(0.22,0.64,focus);
  float marks=smoothstep(0.04,0.72,light)*mix(0.24,0.89,focus);
  // Apply exposure to the light so bright glyphs retain their tint.
  float exposure=1.0-exp(-1.72*uBrightness*(wash+marks*(ink+halo*uSettings.w*0.16)));
  return uTone0*0.34+pigment*exposure;
}
vec3 renderArtwork(vec2 local,vec2 p) {
  vec3 source=texture(uScene,p).rgb;
  float luminance=dot(source,vec3(0.2126,0.7152,0.0722));
  float tone=pow(clamp(luminance,0.0,1.0),uArtwork==3?0.62:(uArtwork==1?0.72:0.82));
  // Glyph coverage follows the source, independent of colorway and exposure.
  float glyph=floor(clamp(pow(tone,0.72),0.0,0.999)*14.0);
  float ink=texture(uAtlas,vec2((glyph+local.x)/${GLYPHS.length.toFixed(1)},local.y*0.5)).a;
  float halo=texture(uAtlas,vec2((glyph+local.x)/${GLYPHS.length.toFixed(1)},0.5+local.y*0.5)).a;
  vec3 color=artworkPalette(0.30+0.70*tone);
  float warm=smoothstep(0.025,0.28,source.r-source.b);
  float cool=smoothstep(0.025,0.25,max(source.g,source.b)-source.r);
  float chromatic=smoothstep(0.025,0.16,max(source.r,max(source.g,source.b))-min(source.r,min(source.g,source.b)));
  if(uArtwork==1) {
    color=mix(color,uAccent,smoothstep(0.28,0.80,tone)*0.32);
    color=mix(color,uSecondary,(1.0-smoothstep(0.18,0.48,tone))*tone*0.45);
  } else if(uArtwork==2) {
    color=mix(color,mix(uAccent,uTone4,tone*0.65),warm*0.38);
    color=mix(color,mix(uSecondary,uTone4,tone*0.50),cool*0.32);
  } else if(uArtwork==3) {
    float vermilion=smoothstep(0.04,0.28,source.r-max(source.g,source.b));
    color=mix(color,mix(uSecondary,uTone4,tone*0.65),cool*0.22);
    color=mix(color,uAccent*(0.55+0.45*tone),vermilion*0.90);
  } else {
    color=mix(color,mix(uAccent,uTone4,smoothstep(0.40,0.95,tone)),cool*chromatic*0.52);
    color=mix(color,mix(uSecondary,uTone4,tone*0.50),warm*0.24);
  }
  vec3 base=uTone0*0.40+color*(0.035+tone*0.10);
  vec3 outputColor=base+color*(ink*1.45+halo*uSettings.w*0.12);
  return vec3(1.0)-exp(-max(outputColor,vec3(0.0))*1.40*uBrightness);
}
void main() {
  vec2 uv = vec2(gl_FragCoord.x, uResolution.y-gl_FragCoord.y)/uResolution;
  vec2 cell = floor(uv*uGrid);
  vec2 local = fract(uv*uGrid);
  vec2 p = world((cell+0.5)/uGrid);
  float glow = uSettings.w;
  float r = hash(cell);
  if(uArtwork!=0) {
    vec3 artwork=uArtwork>=5?renderIllustration(local,p,r):renderArtwork(local,p);
    outColor=vec4(clamp(artwork,0.0,1.0),1.0);
    return;
  }
  vec2 cellSpan = world(vec2(1.0)/uGrid)-world(vec2(0.0));
  vec2 material = texture(uMask,sourceUV(p)).rg;
  float t = uSettings.x;
  vec2 sampleP = p;
  sampleP.x += material.r*(sin(p.y*146.0+t*0.9)*0.0017 + sin(p.y*319.0-t*0.55)*0.0008);
  sampleP += material.g*vec2(sin(t*0.55+p.y*24.0),cos(t*0.32+p.x*31.0))*0.0006;
  vec3 color = texture(uScene,sourceUV(sampleP)).rgb;
  float mistLine=0.515+sin(p.x*11.0+t*0.13)*0.004;
  float lakeMist=exp(-pow((p.y-mistLine)/0.014,2.0))*material.r;
  color=mix(color,uNight==1?vec3(0.30,0.52,0.60):vec3(0.62,0.80,0.72),lakeMist*0.25);
  float wave = sin(p.y*390.0+t*0.9+sin(p.x*26.0+t*0.25)*2.0);
  float shinePath = exp(-pow((p.x-(uNight==1?0.4:0.36))/(0.045+max(p.y-0.49,0.0)*0.42),2.0));
  float ripple = pow(max(wave,0.0),16.0)*material.r;
  color += vec3(0.32,0.63,0.55)*ripple*(0.10+shinePath*0.38);
  float sparkle = pow(max(sin(t*1.2+r*70.0),0.0),20.0)*step(0.91,r)*material.r;
  color += sparkle*vec3(0.46,0.76,0.66)*(0.25+shinePath*0.75)*(0.3+glow);

  // Both suspension ropes are anchored to the same large bough, not floating lines.
  float angle = sin(t*0.52)*0.025;
  vec2 leftAnchor=vec2(0.585,0.192), rightAnchor=vec2(0.703,0.216);
  vec2 offset=vec2(sin(angle)*0.47,cos(angle)*0.47);
  vec2 a=leftAnchor+offset, b=rightAnchor+offset-vec2(0.0,0.024);
  vec2 metric=vec2(16.0/9.0,1.0);
  float ropes = min(segment(p*metric,leftAnchor*metric,a*metric),segment(p*metric,rightAnchor*metric,b*metric));
  // Thin ropes must cover a glyph column even when the swing crosses cell centres;
  // otherwise quantization would make sections of a suspension rope disappear.
  float ropeWidth=max(0.0023,cellSpan.x*metric.x*0.72);
  float rope = 1.0-smoothstep(ropeWidth*0.25,ropeWidth,ropes);
  float seatDistance=segment(p*metric,(a-vec2(0.009,-0.004))*metric,(b+vec2(0.009,0.004))*metric);
  float seatWidth=max(0.0055,cellSpan.y*0.72);
  float seat=1.0-smoothstep(seatWidth*0.30,seatWidth,seatDistance);
  float swing=max(rope,seat);
  color=mix(color, mix(vec3(0.73,0.60,0.34),vec3(1.0,0.85,0.54),seat),swing*0.94);

  // Advected sparse field: pollen, fireflies, drifting petals or snow, all on the GPU.
  bool winter=uSeason==3;
  vec2 drift=vec2(t*0.004,sin(t*0.12)*0.008-t*(winter?0.016:0.0025));
  vec2 field=(p+drift)*vec2(72.0,44.0);
  vec2 tile=floor(field);
  vec2 point=vec2(hash(tile+7.3),hash(tile+43.2));
  float particleDistance=length((fract(field)-point)*vec2(1.0,0.8));
  float probability=winter?0.20:(uNight==1?0.09:0.035);
  float present=step(1.0-probability,hash(tile+15.0));
  float blink=winter?0.85:(0.35+0.65*pow(0.5+0.5*sin(t*0.8+hash(tile)*30.0),2.0));
  float particle=present*(1.0-smoothstep(0.055,0.17,particleDistance))*blink;
  particle*=smoothstep(0.12,0.27,p.y)*(1.0-smoothstep(0.91,1.0,p.y));
  color+=uParticle*particle*(0.65+glow*0.9);

  color=relight(color,p);
  float luminance=dot(color,vec3(0.2126,0.7152,0.0722));
  float glyph=floor(4.0+clamp(pow(luminance,0.72)*0.9+r*0.13,0.0,0.999)*10.0);
  if(material.r>0.5 && swing<0.15) {
    glyph=r<0.25?1.0:(r<0.52?18.0:(r<0.78?19.0:23.0));
    if(sparkle>0.38) glyph=8.0;
  }
  if(rope>0.28) glyph=16.0;
  if(seat>0.25) glyph=19.0;
  if(particle>0.25) glyph=winter?8.0:(uSeason==0?20.0:7.0);
  float ink=texture(uAtlas,vec2((glyph+local.x)/${GLYPHS.length.toFixed(1)},local.y*0.5)).a;
  float halo=texture(uAtlas,vec2((glyph+local.x)/${GLYPHS.length.toFixed(1)},0.5+local.y*0.5)).a;
  // The silhouette comes from real font glyphs; a very faint coloured substrate avoids
  // muddy cell-sized blocks without turning the scene into an image with a text overlay.
  color=pow(max(color,vec3(0.0)),vec3(0.88));
  vec3 background=relight(texture(uScene,sourceUV(p)).rgb,p)*0.23;
  vec3 outputColor=background+color*(ink*1.20+halo*(0.22+glow*0.48));
  outputColor+=uParticle*particle*halo*glow*0.32;
  vec2 vignette=(uv-0.5)*vec2(1.0,0.8);
  outputColor*=1.0-dot(vignette,vignette)*0.31;
  // Soft highlight shoulder preserves the warm/cool seasonal hues instead of
  // clipping pale mist and illuminated glyphs to the same flat white.
  outputColor=vec3(1.0)-exp(-outputColor*1.55*uBrightness);
  outColor=vec4(clamp(outputColor,0.0,1.0),1.0);
}`;

function finite(value: number, fallback: number, min: number, max: number) {
  return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

export interface LandscapeRenderer {
  readonly ready: Promise<void>;
  readonly frameRate?: number;
  setPlaying(playing: boolean): void;
  resize(width: number, height: number, pixelRatio?: number): boolean;
  setQuality(quality: LandscapeQuality): void;
  setPreset(preset: WallpaperPreset): void;
  draw(seconds: number): void;
  dispose(): void;
}

/** GPU allocations belong to this renderer; the small font atlas is shared on the CPU. */
export function createLandscapeRenderer(canvas: HTMLCanvasElement, initial: WallpaperPreset,
  options: { quality?: LandscapeQuality } = {}): LandscapeRenderer {
  const gl = canvas.getContext("webgl2", {
    alpha: false, antialias: false, depth: false, stencil: false,
    preserveDrawingBuffer: true, powerPreference: "low-power",
  });
  if (!gl) throw new Error("WebGL2 is unavailable");
  const scene = initial.scene ?? "lakeside";
  const artwork = scene === "lakeside" ? null : scene;
  let clip: ReturnType<typeof createAsciiClip> | null = null;
  let illustration: HTMLImageElement | null = null;
  const shaders: WebGLShader[] = [];
  const textures: WebGLTexture[] = [];
  let program: WebGLProgram | null = null;
  let vao: WebGLVertexArrayObject | null = null;
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    clip?.dispose();
    illustration?.removeAttribute("src");
    illustration = null;
    textures.forEach((texture) => gl.deleteTexture(texture));
    shaders.forEach((shader) => gl.deleteShader(shader));
    if (program) gl.deleteProgram(program);
    if (vao) gl.deleteVertexArray(vao);
  };
  try {
    // Query once per context, never per frame/resize.
    const viewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;
    const textureLimit = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    const renderbufferLimit = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number;
    const limits = {
      width: Math.min(viewport[0], textureLimit, renderbufferLimit),
      height: Math.min(viewport[1], textureLimit, renderbufferLimit),
    };
    let quality: LandscapeQuality = options.quality === "desktop" ? "desktop" : "preview";
    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type);
      if (!shader) throw new Error("Cannot allocate wallpaper shader");
      shaders.push(shader); gl.shaderSource(shader, source); gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "Wallpaper shader compilation failed");
      return shader;
    };
    program = gl.createProgram();
    if (!program) throw new Error("Cannot allocate wallpaper program");
    gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "Wallpaper shader linking failed");
    vao = gl.createVertexArray();
    if (!vao) throw new Error("Cannot allocate wallpaper geometry");
    gl.bindVertexArray(vao); gl.useProgram(program);
    const location = (name: string) => gl.getUniformLocation(program!, name);
    const resolutionLocation = location("uResolution");
    const sourceViewLocation = location("uSourceView");
    const gridLocation = location("uGrid");
    const settingsLocation = location("uSettings");
    const seasonLocation = location("uSeason");
    const particleLocation = location("uParticle");
    const lightingLocation = location("uLighting");
    const brightnessLocation = location("uBrightness");
    const nightLocation = location("uNight");
    const toneLocations = [0, 1, 2, 3, 4].map((index) => location(`uTone${index}`));
    const accentLocation = location("uAccent"), secondaryLocation = location("uSecondary");
    const artworkMode = artwork ? ({
      arcane: 1, "long-night": 2, torii: 3, samurai: 4, "cherry-falls": 5, "moon-meadow": 6,
    })[artwork] : 0;
    gl.uniform1i(location("uArtwork"), artworkMode);
    for (const [unit, uniform] of ["uScene", "uMask", "uAtlas"].entries()) {
      const texture = gl.createTexture();
      if (!texture) throw new Error("Cannot allocate wallpaper texture");
      textures.push(texture); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const filter = gl.LINEAR;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.uniform1i(location(uniform), unit);
    }
    const upload = (unit: number, source: HTMLCanvasElement | HTMLImageElement) => {
      gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, textures[unit]);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    };
    upload(2, glyphAtlas());
    let illustrationReady: Promise<void> | undefined;
    if (artwork) {
      if (artwork === "cherry-falls" || artwork === "moon-meadow") {
        const image = document.createElement("img");
        illustration = image;
        image.src = `/wallpapers/${artwork}-art.webp`;
        illustrationReady = image.decode().then(() => {
          if (disposed) return;
          upload(0, image);
        }).finally(() => { illustration = null; });
        void illustrationReady.catch(() => {});
      } else {
        clip = createAsciiClip(artwork);
      }
      gl.activeTexture(gl.TEXTURE0 + 1); gl.bindTexture(gl.TEXTURE_2D, textures[1]);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    }
    let uploadedTime = -1;
    let preset = initial;
    let paintedKey: string | null = null;
    let sourceWidth = 0, sourceHeight = 0;
    let previousSeconds: number | null = null;
    let playbackSeconds = 0;
    const refreshScenery = () => {
      const view = landscapeSourceView(canvas.width, canvas.height, artwork !== null);
      if (!view) throw new Error("Wallpaper drawing buffer is empty");
      if (artwork) {
        gl.useProgram(program);
        gl.uniform4f(sourceViewLocation, view.x, view.y, view.width, view.height);
        paintedKey = artwork;
        return;
      }
      const width = canvas.width, height = canvas.height;
      const key = `${preset.season}/${nightLighting(preset.season, preset.lighting)}`;
      if (paintedKey === key && sourceWidth === width && sourceHeight === height) return;
      const scenery = paintScenery(preset.season, preset.lighting, width, height, view);
      try {
        upload(0, scenery.canvas); upload(1, scenery.mask);
      } finally {
        scenery.canvas.width = scenery.canvas.height = scenery.mask.width = scenery.mask.height = 1;
      }
      gl.useProgram(program);
      gl.uniform4f(sourceViewLocation, view.x, view.y, view.width, view.height);
      sourceWidth = width; sourceHeight = height;
      paintedKey = key;
    };
    const setPreset = (next: WallpaperPreset) => {
      if (disposed) return;
      const season = Object.prototype.hasOwnProperty.call(PALETTES, next.season) ? next.season : "summer";
      const lighting = ["original", "day", "dusk", "night"].includes(next.lighting) ? next.lighting : "original";
      preset = { ...next, scene, season, lighting, brightness: finite(next.brightness, 1, 0.5, 1.5),
        speed: finite(next.speed, 0.65, 0.25, 1.5), density: finite(next.density, 1, 0.75, 1.5), glow: finite(next.glow, 0.5, 0, 1) };
      clip?.setSpeed(preset.speed);
      if (artwork) {
        const style = wallpaperStyle(preset);
        if (style) {
          const rgb = (hex: string) => [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255);
          gl.useProgram(program);
          style.tones.forEach((tone, index) => gl.uniform3fv(toneLocations[index], rgb(tone)));
          gl.uniform3fv(accentLocation, rgb(style.accent));
          gl.uniform3fv(secondaryLocation, rgb(style.secondary));
        }
      }
      // Initial painting waits for the real resize. Sliders and variants only set uniforms.
      if (paintedKey !== null) refreshScenery();
    };
    setPreset(initial);
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
    let firstDraw = true;
    return {
      ready: clip?.ready ?? illustrationReady ?? Promise.resolve(),
      get frameRate() { return clip ? 30 : undefined; },
      setPlaying(playing) { clip?.setPlaying(playing); },
      setPreset,
      setQuality(next) { quality = next === "desktop" ? "desktop" : "preview"; },
      resize(width, height, pixelRatio = 1) {
        if (disposed) return false;
        const size = landscapeBufferSize(width, height, pixelRatio, quality, limits, artwork !== null);
        if (!size) return false;
        const changed = canvas.width !== size.width || canvas.height !== size.height;
        if (changed) { canvas.width = size.width; canvas.height = size.height; }
        refreshScenery();
        return changed;
      },
      draw(seconds) {
        if (disposed || gl.isContextLost()) throw new Error("Wallpaper context is lost");
        if (paintedKey === null) refreshScenery();
        if (clip) {
          clip.check();
          const video = clip.video;
          if (video.readyState < 2) return;
          if (uploadedTime !== video.currentTime) {
            gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, textures[0]);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
            if (uploadedTime < 0) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
            else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, video);
            uploadedTime = video.currentTime;
          }
        }
        const now = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
        // Accumulate deltas, not absolute time * speed: slider changes cannot seek.
        playbackSeconds += Math.max(0, previousSeconds === null ? now : now - previousSeconds) * preset.speed;
        previousSeconds = now;
        gl.useProgram(program); gl.bindVertexArray(vao);
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.uniform2f(resolutionLocation, canvas.width, canvas.height);
        const columns = Math.max(64, Math.min(quality === "desktop" ? 1536 : 380, Math.round(canvas.width / 5.1 * preset.density)));
        const rows = Math.max(32, Math.round(columns * canvas.height / canvas.width * 0.60));
        gl.uniform2f(gridLocation, columns, rows);
        gl.uniform4f(settingsLocation, playbackSeconds, 1, preset.density, preset.glow);
        gl.uniform1i(seasonLocation, ["spring", "summer", "autumn", "winter", "night"].indexOf(preset.season));
        gl.uniform3fv(particleLocation, PALETTES[preset.season].particle);
        gl.uniform1i(nightLocation, nightLighting(preset.season, preset.lighting) ? 1 : 0);
        gl.uniform1i(lightingLocation, ["original", "day", "dusk", "night"].indexOf(preset.lighting));
        gl.uniform1f(brightnessLocation, preset.brightness);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        if (firstDraw) {
          const error = gl.getError();
          if (error !== gl.NO_ERROR) throw new Error(`Wallpaper GPU initialization failed (${error})`);
          firstDraw = false;
        }
        // flush submits the initial paused frame too; no finish/readPixels stall.
        gl.flush();
      },
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
