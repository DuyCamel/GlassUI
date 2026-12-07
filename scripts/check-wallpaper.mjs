import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import { registerHooks } from "node:module";
import { extname } from "node:path";

// Resolve the frontend's extensionless TypeScript imports in standalone Node checks.
registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(specifier.startsWith(".") && !extname(specifier) ? `${specifier}.ts` : specifier, context);
} });
const { createLandscapeRenderer, landscapeBufferSize, landscapeSourceView } = await import("../src/lib/asciiLandscape.ts");
const { BUILTIN_WALLPAPERS, DEFAULT_WALLPAPER_PRESET, DEFAULT_WALLPAPER_SETTINGS, MAX_WALLPAPER_FILE_BYTES, WALLPAPER_FILE_SUFFIX, WALLPAPER_LIGHTING, WALLPAPER_SCENES, WALLPAPER_SEASONS, isWallpaperFileName, normalizeWallpaperSettings, parseWallpaper, wallpaperFile } = await import("../src/lib/wallpaper.ts");
const { defaultWallpaperVariant, isWallpaperVariant, wallpaperStyles } = await import("../src/lib/wallpaperStyles.ts");

assert.equal(DEFAULT_WALLPAPER_SETTINGS.enabled, false);
assert.equal(WALLPAPER_FILE_SUFFIX, ".glassui-wallpaper.json");
assert.ok(isWallpaperFileName(`Meadow${WALLPAPER_FILE_SUFFIX}`));
assert.ok(isWallpaperFileName("Meadow.WINGLASS-WALLPAPER.JSON"));
assert.ok(!isWallpaperFileName("Meadow.glassui-wallpaper.json.mp4"));
assert.equal(DEFAULT_WALLPAPER_SETTINGS.pauseOnBattery, true);
assert.deepEqual(WALLPAPER_SCENES, ["lakeside", "arcane", "long-night", "torii", "samurai", "cherry-falls", "moon-meadow"]);
assert.deepEqual(WALLPAPER_LIGHTING, ["original", "day", "dusk", "night"]);
assert.deepEqual(BUILTIN_WALLPAPERS.map((p) => p.scene), WALLPAPER_SCENES);
assert.equal(new Set(BUILTIN_WALLPAPERS.map((p) => p.id)).size, 7);
assert.deepEqual(DEFAULT_WALLPAPER_SETTINGS.active, DEFAULT_WALLPAPER_PRESET);
assert.equal(DEFAULT_WALLPAPER_PRESET.scene, "lakeside");
assert.equal(DEFAULT_WALLPAPER_PRESET.speed, 0.7);
for (const builtin of BUILTIN_WALLPAPERS) {
  assert.equal(builtin.id, builtin.scene === "lakeside" ? "lakeside-summer" : builtin.scene);
  assert.equal(builtin.variant, defaultWallpaperVariant(builtin.scene));
  assert.equal(builtin.glow, builtin.scene === "lakeside" ? 0.65 : 0.25);
  const variants = builtin.scene === "lakeside" ? ["original"] : wallpaperStyles(builtin.scene).map((style) => style.id);
  assert.equal(variants.length, builtin.scene === "lakeside" ? 1 : 4);
  const illustrated = builtin.scene === "cherry-falls" || builtin.scene === "moon-meadow";
  if (illustrated) {
    const source = await stat(new URL(`../public/wallpapers/${builtin.scene}-art.webp`, import.meta.url));
    assert.ok(source.size > 0 && source.size < 350 * 1024);
  }
  for (const variant of variants) {
    assert.equal(isWallpaperVariant(builtin.scene, variant), true);
    if (illustrated) {
      const preview = await stat(new URL(`../public/wallpapers/${builtin.scene}-${variant}.webp`, import.meta.url));
      assert.ok(preview.size > 0 && preview.size < 100 * 1024);
    }
    for (const brightness of [0.5, 1, 1.5]) {
      const preset = { ...builtin, variant, brightness };
      const exported = wallpaperFile(preset);
      assert.equal(JSON.parse(exported).version, 2);
      const imported = parseWallpaper(exported);
      assert.deepEqual({ ...imported, id: preset.id }, preset);
      assert.match(imported.id, /^saved-/);
    }
  }
}
const luminance = (hex) => {
  const rgb = [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255)
    .map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
};
for (const scene of WALLPAPER_SCENES) for (const style of wallpaperStyles(scene)) {
  const values = style.tones.map(luminance);
  assert.ok(values.every((value, index) => index === 0 || value > values[index - 1]), `${style.id}: tones must increase in luminance`);
  assert.ok((values[2] + 0.05) / (values[0] + 0.05) >= 3, `${style.id}: readable midtone-to-background contrast`);
}
const raw = (patch = {}) => {
  const preset = { ...DEFAULT_WALLPAPER_PRESET, ...patch };
  delete preset.variant;
  return JSON.stringify({ format: "winglass-wallpaper", version: 1, preset });
};
const v2 = (patch = {}) => JSON.stringify({ format: "winglass-wallpaper", version: 2, preset: { ...DEFAULT_WALLPAPER_PRESET, ...patch } });
const legacy = { id: "arcane", name: "My autumn", season: "autumn", speed: 0.9, density: 1.3, glow: 0.4 };
assert.deepEqual(normalizeWallpaperSettings(), DEFAULT_WALLPAPER_SETTINGS);
assert.deepEqual(normalizeWallpaperSettings({}), DEFAULT_WALLPAPER_SETTINGS);
const legacySettings = { enabled: true, active: { ...legacy }, saved: [{ ...legacy }], fps: 15, pauseOnBattery: false };
const legacySnapshot = structuredClone(legacySettings);
const normalized = normalizeWallpaperSettings(legacySettings);
assert.deepEqual(normalized, {
  ...legacySettings,
  active: { ...DEFAULT_WALLPAPER_PRESET, ...legacy },
  saved: [{ ...DEFAULT_WALLPAPER_PRESET, ...legacy }],
});
assert.deepEqual(legacySettings, legacySnapshot, "rendering old settings must not mutate the hub");
assert.notEqual(normalized.active, legacySettings.active);
assert.notEqual(normalized.saved[0], legacySettings.saved[0]);
assert.deepEqual(normalizeWallpaperSettings(normalized), normalized);
const importedLegacy = parseWallpaper(JSON.stringify({ format: "winglass-wallpaper", version: 1, preset: legacy }));
assert.deepEqual({ ...importedLegacy, id: legacy.id }, { ...legacy, scene: "lakeside", lighting: "original", brightness: 1, variant: "original" });
for (const scene of WALLPAPER_SCENES) {
  const variants = scene === "lakeside" ? ["original", "original", "original", "original"] : wallpaperStyles(scene).map((style) => style.id);
  for (const [index, lighting] of WALLPAPER_LIGHTING.entries()) {
    const imported = parseWallpaper(raw({ scene, lighting }));
    assert.equal(imported.variant, variants[index]);
    const oldPreset = JSON.parse(raw({ scene, lighting })).preset;
    const upgraded = normalizeWallpaperSettings({ ...DEFAULT_WALLPAPER_SETTINGS, active: oldPreset, saved: [oldPreset] });
    assert.equal(upgraded.active.variant, variants[index]);
    assert.equal(upgraded.saved[0].variant, variants[index]);
    assert.deepEqual(normalizeWallpaperSettings(upgraded), upgraded);
  }
}
for (const season of WALLPAPER_SEASONS) assert.equal(parseWallpaper(raw({ season })).season, season);
for (const invalid of [
  "{", "null", "[]", "{}", JSON.stringify({ format: "winglass-wallpaper", version: 3 }),
  ...["", "Lakeside", "video", "../../torii", "https://invalid.example/clip", null, 1, [], {}].map((scene) => raw({ scene })),
  ...["", "Day", "sunrise", "auto", null, 1, [], {}].map((lighting) => raw({ lighting })),
  ...[0.49, 1.51, -1, null, "1", true, Infinity, NaN].map((brightness) => raw({ brightness })),
  ...[undefined, null, "", "obsidian-gold", "__proto__", "../original", [], {}].map((variant) => v2({ variant })),
  v2({ scene: "torii", variant: "obsidian-gold" }),
  raw({ season: "anything" }), raw({ speed: "1" }), raw({ speed: 0 }), raw({ speed: 1.51 }),
  raw({ density: 0.74 }), raw({ density: 1000 }), raw({ glow: null }), raw({ glow: -0.01 }), raw({ glow: 1.01 }),
]) {
  assert.throws(() => parseWallpaper(invalid), /format/);
}
assert.equal(parseWallpaper(raw({ id: "arcane" })).scene, "lakeside", "scene is never inferred from id");
assert.equal(parseWallpaper(raw({ id: "lakeside-summer", scene: "samurai" })).scene, "samurai");
assert.throws(() => parseWallpaper("x".repeat(MAX_WALLPAPER_FILE_BYTES + 1)), /size/);
assert.throws(() => parseWallpaper("雪".repeat(MAX_WALLPAPER_FILE_BYTES / 2)), /size/);
const safe = parseWallpaper(raw({ id: "../../unsafe", name: "  Lake\u0000\nNight  ", script: "alert(1)", url: "https://invalid.example/" }));
assert.equal(safe.name, "Lake  Night");
assert.equal(Object.hasOwn(safe, "script"), false);
assert.equal(Object.hasOwn(safe, "url"), false);
assert.notEqual(safe.id, "../../unsafe");
assert.equal(parseWallpaper(raw({ name: "x".repeat(200) })).name.length, 60);
const desktopSize = (w, h, limits) => landscapeBufferSize(w, h, 1, "desktop", limits);
for (const [width, height] of [[2560, 1440], [2560, 1600], [3840, 2160], [1440, 2560], [2160, 3840]]) {
  assert.deepEqual(desktopSize(width, height), { width, height }, `native desktop ${width}x${height}`);
}
assert.deepEqual(desktopSize(7680, 4320), { width: 3840, height: 2160 });
assert.deepEqual(desktopSize(4320, 7680), { width: 2160, height: 3840 });
assert.deepEqual(desktopSize(5120, 1440), { width: 3840, height: 1080 });
assert.deepEqual(desktopSize(3840, 2160, { width: 2048, height: 2048 }), { width: 2048, height: 1152 });
assert.deepEqual(desktopSize(3840, 2160, { width: 4096, height: 1024 }), { width: 1820, height: 1024 });
assert.deepEqual(landscapeBufferSize(320, 180, 2), { width: 640, height: 360 });
assert.deepEqual(landscapeBufferSize(3840, 2160), { width: 1600, height: 900 });
assert.deepEqual(landscapeBufferSize(1080, 1920), { width: 506, height: 900 });
for (const [w, h] of [[2560, 1440], [2560, 1600], [3840, 2160], [7680, 4320], [1440, 2560], [5120, 1440], [1e308, 1e308]]) {
  for (const quality of ["preview", "desktop"]) {
    const size = landscapeBufferSize(w, h, 2, quality);
    assert.ok(size.width * size.height <= (quality === "desktop" ? 8_294_400 : 1_440_000));
    // Rounding is at most half a pixel per axis; no forced 16:9 desktop stretching.
    const scale = Math.min(size.width / w, size.height / h);
    assert.ok(Math.abs(size.width - w * scale) <= 1);
    assert.ok(Math.abs(size.height - h * scale) <= 1);
  }
}
for (const invalid of [0, -1, NaN, Infinity, -Infinity]) {
  assert.equal(desktopSize(invalid, 1440), null);
  assert.equal(desktopSize(2560, invalid), null);
  assert.equal(landscapeSourceView(invalid, 1440), null);
  assert.equal(landscapeSourceView(2560, invalid), null);
}
assert.equal(desktopSize(2560, 1440, { width: NaN, height: 4096 }), null);
assert.equal(landscapeSourceView(Number.MAX_VALUE, Number.MIN_VALUE), null);
assert.equal(landscapeSourceView(Number.MIN_VALUE, Number.MAX_VALUE), null);
assert.equal(desktopSize(2560, 1440, { width: 4096, height: 0 }), null);
for (const ratio of [NaN, Infinity, -Infinity]) {
  assert.deepEqual(landscapeBufferSize(320, 180, ratio), { width: 320, height: 180 });
}
assert.deepEqual(landscapeBufferSize(0.5, 0.5), { width: 1, height: 1 });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-10, `${a} != ${b}`);
assert.deepEqual(landscapeSourceView(2560, 1440), { x: 0, y: 0, width: 1, height: 1 });
const sixteenTen = landscapeSourceView(2560, 1600);
near(sixteenTen.width, 0.9); near(sixteenTen.height, 1);
const portraitView = landscapeSourceView(1440, 2560);
near(portraitView.width, 0.36); near(portraitView.height, 1);
assert.ok(portraitView.x < 0.585 && portraitView.x + portraitView.width > 0.85, "keep both ropes and the main trunk");
const wideView = landscapeSourceView(3440, 1440);
near(wideView.width, 1); near(wideView.height, (16 / 9) / (3440 / 1440));
for (const [width, height] of [[1080, 1920], [3440, 1440], [1920, 1080]]) {
  const view = landscapeSourceView(width, height, true);
  near(view.x + view.width / 2, 0.5); near(view.y + view.height / 2, 0.5);
  near(view.width * (16 / 9) / view.height, width / height);
}

// A CPU-only WebGL/Canvas stub verifies the sizing path, cache lifetime and grid,
// without installing a browser or touching the native wallpaper host.
const noop = () => {};
const context2D = () => new Proxy({}, { get: (target, key) => {
  if (key in target) return target[key];
  if (key === "createLinearGradient" || key === "createRadialGradient") return () => ({ addColorStop: noop });
  return noop;
} });
const uploads = [], frameUploads = [], uniforms = new Map(), parameters = [], deleted = [];
const gpu = new Proxy({
  TEXTURE0: 100, NO_ERROR: 0,
  getParameter(key) { parameters.push(key); return key === "MAX_VIEWPORT_DIMS" ? new Int32Array([4096, 4096]) : 4096; },
  getShaderParameter: () => true, getProgramParameter: () => true,
  getUniformLocation: (_program, name) => name,
  uniform1f: (name, value) => uniforms.set(name, value),
  uniform1i: (name, value) => uniforms.set(name, value),
  uniform2f: (name, ...values) => uniforms.set(name, values),
  uniform4f: (name, ...values) => uniforms.set(name, values),
  texImage2D: (...args) => { const source = args.at(-1); uploads.push(args.length === 6 ? { width: source.width, height: source.height } : { width: args[3], height: args[4] }); },
  texSubImage2D: (...args) => frameUploads.push(args.at(-1)),
  createTexture: () => ({}), createShader: () => ({}), createProgram: () => ({}), createVertexArray: () => ({}),
  deleteTexture: () => deleted.push("texture"), deleteShader: () => deleted.push("shader"),
  deleteProgram: () => deleted.push("program"), deleteVertexArray: () => deleted.push("vao"),
  isContextLost: () => false, getError: () => 0,
}, { get: (target, key) => key in target ? target[key] : /^[A-Z0-9_]+$/.test(key) ? key : noop });
const previousDocument = globalThis.document;
const surfaces = [], videos = [], illustrations = [];
globalThis.document = { createElement: (tag) => {
  if (tag === "video") {
    const video = Object.assign(new EventTarget(), {
      width: 960, height: 540, currentTime: 0, readyState: 2, paused: true, playbackRate: 1,
      load() { if (this.src) queueMicrotask(() => this.dispatchEvent(new Event("loadeddata"))); },
      play() { this.paused = false; return Promise.resolve(); },
      pause() { this.paused = true; },
      removeAttribute(name) { delete this[name]; },
    });
    videos.push(video); return video;
  }
  if (tag === "img") {
    const image = { width: 1280, height: 720, decode: () => Promise.resolve(), removeAttribute(name) { delete this[name]; } };
    illustrations.push(image);
    return image;
  }
  const canvas = { width: 300, height: 150, getContext: () => context2D() };
  surfaces.push(canvas);
  return canvas;
} };
try {
  const canvas = { width: 300, height: 150, getContext: (_kind, options) => {
    assert.equal(options.powerPreference, "low-power"); return gpu;
  } };
  const summer = { ...DEFAULT_WALLPAPER_PRESET, season: "summer" };
  const autumn = { ...summer, season: "autumn" };
  const renderer = createLandscapeRenderer(canvas, summer, { quality: "desktop" });
  const sharedAtlas = surfaces[0];
  assert.equal(uploads.length, 1, "defer scenery until first resize");
  assert.equal(renderer.resize(2560, 1600, 1), true);
  assert.deepEqual(uploads.slice(-2), [{ width: 2560, height: 1600 }, { width: 2560, height: 1600 }]);
  renderer.draw(0);
  assert.deepEqual(uniforms.get("uResolution"), [2560, 1600]);
  assert.equal(uniforms.get("uGrid")[0], Math.round(2560 / 5.1 * summer.density));
  assert.ok(uniforms.get("uGrid")[0] > 380);
  const sourceView = uniforms.get("uSourceView");
  near(sourceView[0], sixteenTen.x); near(sourceView[2], sixteenTen.width);
  renderer.resize(2560, 1600, 1);
  renderer.setPreset({ ...summer, speed: 1, density: 1.5, glow: 1 });
  renderer.draw(1); renderer.draw(2);
  assert.equal(uploads.length, 3, "animation/settings/same effective resize must reuse scenery");
  renderer.resize(3840, 2160, 1);
  assert.equal(uploads.length, 5);
  assert.deepEqual(uploads.slice(-2), [{ width: 3840, height: 2160 }, { width: 3840, height: 2160 }]);
  renderer.draw(2.5);
  assert.ok(uniforms.get("uGrid")[0] > 700 && uniforms.get("uGrid")[0] <= 1536);
  renderer.setPreset(autumn);
  assert.equal(uploads.length, 7, "only season changes repaint");
  renderer.resize(1440, 2560, 1); renderer.draw(2.75);
  assert.deepEqual(uploads.slice(-2), [{ width: 1440, height: 2560 }, { width: 1440, height: 2560 }]);
  near(uniforms.get("uSourceView")[2], 0.36);
  renderer.setQuality("preview"); renderer.resize(3840, 2160, 1); renderer.draw(3);
  assert.deepEqual([canvas.width, canvas.height], [1600, 900]);
  assert.ok(uniforms.get("uGrid")[0] <= 380);
  assert.equal(parameters.length, 3, "query GPU limits once, never per resize/frame");
  assert.ok(surfaces.every((surface) => surface === sharedAtlas || (surface.width === 1 && surface.height === 1)), "release every temporary scenery backing store (only the small shared glyph atlas stays cached)");
  renderer.dispose(); renderer.dispose();
  assert.deepEqual(deleted.sort(), ["program", "shader", "shader", "texture", "texture", "texture", "vao"]);

  const videoPresets = BUILTIN_WALLPAPERS.filter(({ scene }) => ["arcane", "long-night", "torii", "samurai"].includes(scene));
  for (const artwork of videoPresets) {
    const sourceStart = uploads.length, frameStart = frameUploads.length;
    const rendered = createLandscapeRenderer(canvas, artwork, { quality: "desktop" });
    await rendered.ready;
    const video = videos.at(-1);
    assert.equal(video.src, `/wallpapers/${artwork.scene}.mp4`);
    rendered.resize(3840, 2160); rendered.draw(0);
    assert.deepEqual([canvas.width, canvas.height], [1920, 1080]);
    assert.equal(rendered.frameRate, 30);
    assert.equal(uploads.length, sourceStart + 3, "one atlas, one neutral mask and the first decoded source frame");
    assert.deepEqual(uploads.at(-1), { width: 960, height: 540 });
    const painted = uploads.length;
    const grid = uniforms.get("uGrid");
    for (const style of wallpaperStyles(artwork.scene)) {
      rendered.setPreset({ ...artwork, variant: style.id, brightness: 1.2 }); rendered.draw(0);
      assert.deepEqual(uniforms.get("uGrid"), grid, "palette and exposure must not change glyph density");
    }
    assert.equal(uploads.length, painted, "colorway changes reuse the decoded video texture");
    assert.equal(frameUploads.length, frameStart, "unchanged source frames are never re-uploaded");
    rendered.draw(1); rendered.draw(2);
    assert.equal(frameUploads.length, frameStart);
    video.currentTime = 2; rendered.draw(2);
    assert.equal(frameUploads.length, frameStart + 1);
    assert.equal(frameUploads.at(-1), video, "upload the current decoded frame");
    rendered.setPlaying(true); assert.equal(video.paused, false);
    rendered.setPlaying(false); assert.equal(video.paused, true);
    const before = video.currentTime;
    rendered.setPreset({ ...artwork, speed: 1.25 });
    assert.equal(video.playbackRate, 1.25); assert.equal(video.currentTime, before);
    rendered.resize(2160, 3840); rendered.draw(2);
    assert.deepEqual([canvas.width, canvas.height], [1080, 1920]);
    assert.equal(uploads.length, painted, "resizing changes only the crop, not the source texture");
    const crop = uniforms.get("uSourceView");
    near(crop[0] + crop[2] / 2, 0.5); near(crop[1] + crop[3] / 2, 0.5);
    assert.ok(canvas.width * canvas.height <= 2_073_600);
    rendered.dispose(); rendered.dispose();
    assert.equal(video.src, undefined); assert.equal(video.paused, true);
  }
  for (const scene of ["cherry-falls", "moon-meadow"]) {
    const preset = BUILTIN_WALLPAPERS.find((item) => item.scene === scene);
    const sourceStart = uploads.length, videoStart = videos.length;
    const illustrated = createLandscapeRenderer(canvas, preset, { quality: "desktop" });
    await illustrated.ready;
    assert.equal(illustrations.at(-1).src, `/wallpapers/${scene}-art.webp`);
    assert.equal(videos.length, videoStart, "illustrated scenes do not open a video decoder");
    assert.equal(uploads.length, sourceStart + 3);
    assert.deepEqual(uploads.at(-1), { width: 1280, height: 720 });
    illustrated.resize(3840, 2160); illustrated.draw(0);
    assert.deepEqual([canvas.width, canvas.height], [1920, 1080]);
    assert.equal(uniforms.get("uArtwork"), scene === "cherry-falls" ? 5 : 6);
    illustrated.setPreset({ ...preset, speed: 1.25 });
    illustrated.draw(2);
    assert.equal(uniforms.get("uSettings")[0], 2.5, "movement follows the preset speed");
    illustrated.resize(2160, 3840); illustrated.draw(2);
    assert.deepEqual([canvas.width, canvas.height], [1080, 1920]);
    assert.equal(uploads.length, sourceStart + 3, "animation, settings, and resize reuse the illustration texture");
    illustrated.dispose();
  }
  assert.equal(frameUploads.length, videoPresets.length);
  assert.equal(deleted.length, BUILTIN_WALLPAPERS.length * 7, "all renderers release their GPU resources");
  assert.ok(surfaces.every((surface) => surface === sharedAtlas || (surface.width === 1 && surface.height === 1)), "release all temporary backing stores");
} finally {
  if (previousDocument === undefined) delete globalThis.document;
  else globalThis.document = previousDocument;
}
console.log("wallpaper: ok (bundled scenes and palettes, v1/v2 presets, frame upload lifetime, source/GPU budgets)");
