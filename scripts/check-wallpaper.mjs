import assert from "node:assert/strict";
import { createLandscapeRenderer, landscapeBufferSize, landscapeSourceView } from "../src/lib/asciiLandscape.ts";
import { BUILTIN_WALLPAPERS, DEFAULT_WALLPAPER_SETTINGS, MAX_WALLPAPER_FILE_BYTES, parseWallpaper, wallpaperFile } from "../src/lib/wallpaper.ts";

assert.equal(DEFAULT_WALLPAPER_SETTINGS.enabled, false);
assert.equal(DEFAULT_WALLPAPER_SETTINGS.pauseOnBattery, true);
assert.deepEqual(BUILTIN_WALLPAPERS.map((p) => p.season), ["spring", "summer", "autumn", "winter", "night"]);
for (const preset of BUILTIN_WALLPAPERS) {
  const imported = parseWallpaper(wallpaperFile(preset));
  assert.deepEqual({ ...imported, id: preset.id }, preset);
  assert.match(imported.id, /^saved-/);
}
const raw = (patch = {}) => JSON.stringify({ format: "winglass-wallpaper", version: 1, preset: { ...BUILTIN_WALLPAPERS[0], ...patch } });
for (const invalid of ["{", "null", "[]", "{}", JSON.stringify({ format: "winglass-wallpaper", version: 2 }), raw({ season: "anything" }), raw({ speed: "1" }), raw({ speed: 0 }), raw({ density: 1000 }), raw({ glow: null })]) {
  assert.throws(() => parseWallpaper(invalid), /format/);
}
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

// A CPU-only WebGL/Canvas stub verifies the sizing path, cache lifetime and grid,
// without installing a browser or touching the native wallpaper host.
const noop = () => {};
const context2D = () => new Proxy({}, { get: (target, key) => {
  if (key in target) return target[key];
  if (key === "createLinearGradient" || key === "createRadialGradient") return () => ({ addColorStop: noop });
  return noop;
} });
const uploads = [], uniforms = new Map(), parameters = [], deleted = [];
const gpu = new Proxy({
  TEXTURE0: 100, NO_ERROR: 0,
  getParameter(key) { parameters.push(key); return key === "MAX_VIEWPORT_DIMS" ? new Int32Array([4096, 4096]) : 4096; },
  getShaderParameter: () => true, getProgramParameter: () => true,
  getUniformLocation: (_program, name) => name,
  uniform2f: (name, ...values) => uniforms.set(name, values),
  uniform4f: (name, ...values) => uniforms.set(name, values),
  texImage2D: (...args) => { const source = args.at(-1); uploads.push({ width: source.width, height: source.height }); },
  createTexture: () => ({}), createShader: () => ({}), createProgram: () => ({}), createVertexArray: () => ({}),
  deleteTexture: () => deleted.push("texture"), deleteShader: () => deleted.push("shader"),
  deleteProgram: () => deleted.push("program"), deleteVertexArray: () => deleted.push("vao"),
  isContextLost: () => false, getError: () => 0,
}, { get: (target, key) => key in target ? target[key] : /^[A-Z0-9_]+$/.test(key) ? key : noop });
const previousDocument = globalThis.document;
const surfaces = [];
globalThis.document = { createElement: () => {
  const canvas = { width: 300, height: 150, getContext: () => context2D() };
  surfaces.push(canvas);
  return canvas;
} };
try {
  const canvas = { width: 300, height: 150, getContext: (_kind, options) => {
    assert.equal(options.powerPreference, "low-power"); return gpu;
  } };
  const renderer = createLandscapeRenderer(canvas, BUILTIN_WALLPAPERS[0], { quality: "desktop" });
  assert.equal(uploads.length, 1, "defer scenery until first resize");
  assert.equal(renderer.resize(2560, 1600, 1), true);
  assert.deepEqual(uploads.slice(-2), [{ width: 2560, height: 1600 }, { width: 2560, height: 1600 }]);
  renderer.draw(0);
  assert.deepEqual(uniforms.get("uResolution"), [2560, 1600]);
  assert.equal(uniforms.get("uGrid")[0], Math.round(2560 / 5.1 * BUILTIN_WALLPAPERS[0].density));
  assert.ok(uniforms.get("uGrid")[0] > 380);
  const sourceView = uniforms.get("uSourceView");
  near(sourceView[0], sixteenTen.x); near(sourceView[2], sixteenTen.width);
  renderer.resize(2560, 1600, 1);
  renderer.setPreset({ ...BUILTIN_WALLPAPERS[0], speed: 1, density: 1.5, glow: 1 });
  renderer.draw(1); renderer.draw(2);
  assert.equal(uploads.length, 3, "animation/settings/same effective resize must reuse scenery");
  renderer.resize(3840, 2160, 1);
  assert.equal(uploads.length, 5);
  assert.deepEqual(uploads.slice(-2), [{ width: 3840, height: 2160 }, { width: 3840, height: 2160 }]);
  renderer.draw(2.5);
  assert.ok(uniforms.get("uGrid")[0] > 700 && uniforms.get("uGrid")[0] <= 1536);
  renderer.setPreset(BUILTIN_WALLPAPERS[1]);
  assert.equal(uploads.length, 7, "only season changes repaint");
  renderer.resize(1440, 2560, 1); renderer.draw(2.75);
  assert.deepEqual(uploads.slice(-2), [{ width: 1440, height: 2560 }, { width: 1440, height: 2560 }]);
  near(uniforms.get("uSourceView")[2], 0.36);
  renderer.setQuality("preview"); renderer.resize(3840, 2160, 1); renderer.draw(3);
  assert.deepEqual([canvas.width, canvas.height], [1600, 900]);
  assert.ok(uniforms.get("uGrid")[0] <= 380);
  assert.equal(parameters.length, 3, "query GPU limits once, never per resize/frame");
  assert.ok(surfaces.every((surface) => surface.width === 1 && surface.height === 1), "release all temporary backing stores");
  renderer.dispose(); renderer.dispose();
  assert.deepEqual(deleted.sort(), ["program", "shader", "shader", "texture", "texture", "texture", "vao"]);
} finally {
  if (previousDocument === undefined) delete globalThis.document;
  else globalThis.document = previousDocument;
}
console.log("wallpaper: ok (formats, physical desktop sizing, source crop/cache, GPU limits, preview budget)");
