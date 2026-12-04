// Pure native-taskbar palette/DOM/lifecycle checks: node scripts/check-taskbar.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import { THEMES, THEME_SELECTION_ORDER, SIZES, applyTheme, frostPreset, resolveTheme, taskbarAppearanceForTheme, taskbarFrost, taskbarPalette } from "../src/engine/ThemeEngine.ts";

const native = (patch = {}) => ({
  revision: 1,
  light: false,
  accent: [0, 120, 215],
  colorPrevalence: false,
  transparency: true,
  highContrast: null,
  ...patch,
});
const rgb = (hex) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
const luminance = (hex) => {
  const values = rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722;
};
const contrast = (a, b) => {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

// Native appearance applies only to System; manual WinGlass themes retain their original tokens.
assert.deepEqual(THEME_SELECTION_ORDER, ["system", ...Object.keys(THEMES)]);
for (const [id, theme] of Object.entries(THEMES)) {
  for (const snapshot of [native(), native({ light: true }), native({ colorPrevalence: true }), native({ transparency: false })]) {
    assert.equal(resolveTheme(id, snapshot), theme, `${id} must not inherit Windows colours or optics`);
    assert.equal(taskbarAppearanceForTheme(id, snapshot), null);
  }
}
const dark = resolveTheme("system", native());
assert.equal(dark.surface, "#202020");
assert.equal(dark.menu, dark.surface);
assert.equal(dark.scheme, "dark");
assert.equal(dark.text, "#ffffff");
assert.equal(dark.accent, "#0078d7");
assert.equal(dark.usesGlassShader, true);
const light = resolveTheme("system", native({ light: true }));
assert.equal(light.surface, "#f3f3f3");
assert.equal(light.scheme, "light");
assert.equal(light.text, "#000000");
assert.ok(contrast(light.text, light.surface) >= 4.5);
assert.equal(resolveTheme("system", native({ colorPrevalence: true })).surface, "#0078d7");
// A stale ColorPrevalence is ignored by Windows for the light taskbar.
assert.equal(resolveTheme("system", native({ light: true, colorPrevalence: true })).surface, "#f3f3f3");

// Arbitrarily bright/dark AccentColorMenu values stay readable, including their filled controls.
// Sampling greys also checks the black/white contrast crossover, where washed-out cards can fail.
const accents = [[250, 230, 20], [8, 15, 30], [0, 120, 215], [210, 45, 70]];
for (let channel = 0; channel <= 255; channel++) accents.push([channel, channel, channel]);
for (const accent of accents) {
  const theme = resolveTheme("system", native({ accent, colorPrevalence: true }));
  assert.ok(contrast(theme.text, theme.surface) >= 4.5, `surface contrast ${accent}`);
  assert.ok(contrast(theme.muted, theme.surface) >= 4.5, `muted contrast ${accent}`);
  assert.ok(contrast(theme.faint, theme.cardHover) >= 4.5, `hover contrast ${accent}`);
  assert.ok(contrast(theme.accentText, theme.accent) >= 4.5, `filled-control contrast ${accent}`);
  const f = taskbarFrost(frostPreset("liquid-glass", 0), native({ accent, colorPrevalence: true }));
  const worstBackdrop = theme.text === "#ffffff" ? 255 : 0;
  const composite = `#${accent.map((v) => Math.round(v * f.tint + worstBackdrop * (1 - f.tint)).toString(16).padStart(2, "0")).join("")}`;
  assert.ok(contrast(theme.text, composite) >= 4.5, `transparent surface contrast ${accent}`);
}
assert.equal(resolveTheme("system", native({ accent: [250, 230, 20], colorPrevalence: true })).text, "#000000");
assert.equal(resolveTheme("system", native({ accent: [8, 15, 30], colorPrevalence: true })).text, "#ffffff");
const opaque = native({ transparency: false });
assert.equal(resolveTheme("system", opaque).usesGlassShader, false);
assert.equal(resolveTheme("system", opaque).backdrop, "none");

const highContrast = {
  background: [16, 20, 24],
  foreground: [250, 240, 230],
  highlight: [255, 255, 0],
  highlightText: [0, 0, 0],
};
const hc = native({ highContrast });
for (const id of THEME_SELECTION_ORDER) {
  assert.equal(taskbarAppearanceForTheme(id, hc), hc, "high contrast remains authoritative for every theme");
  assert.equal(resolveTheme(id, hc).surface, "#101418");
}
const hcTheme = resolveTheme("white", hc);
for (const key of ["surface", "menu", "card", "cardHover"]) assert.equal(hcTheme[key], "#101418");
for (const key of ["text", "muted", "faint", "cardBorder", "track"]) assert.equal(hcTheme[key], "#faf0e6");
assert.equal(hcTheme.accent, "#ffff00");
assert.equal(hcTheme.accentText, "#000000");
assert.equal(hcTheme.usesGlassShader, false);
assert.equal(hcTheme.backdrop, "none");
assert.equal(hcTheme.shadow, "none");
assert.equal(taskbarPalette(hc).transparency, false);
assert.equal(resolveTheme("black", native({ highContrast: { ...highContrast, background: [255, 255, 255] } })).scheme, "light");

// The native shader keeps numeric optics but cannot inherit black/manual tint/music colours.
const base = { ...frostPreset("liquid-glass", 0.2), refraction: 30, pure: 1 };
const tinted = taskbarFrost(base, native({ accent: [250, 230, 20], colorPrevalence: true }));
assert.deepEqual(tinted.tintRgb, [250 / 255, 230 / 255, 20 / 255]);
assert.equal(tinted.system, true);
assert.equal(tinted.pure, 0);
assert.ok(tinted.tint >= 0.94);
for (const key of ["levels", "offset", "gauss", "refraction", "clarity", "rim"]) assert.equal(tinted[key], base[key]);
assert.equal(taskbarFrost(base, opaque).tint, 1);
const hcFrost = taskbarFrost(base, hc);
assert.deepEqual(hcFrost.tintRgb, highContrast.background.map((v) => v / 255));
assert.equal(hcFrost.refraction, 0);
assert.equal(hcFrost.rim, 0);
assert.equal(hcFrost.tint, 1);

// No native snapshot: manual fallback is unchanged and no settings are migrated/persisted.
for (const [id, theme] of Object.entries(THEMES)) assert.equal(resolveTheme(id), theme);
assert.equal(taskbarFrost(base, null), base);
assert.equal(resolveTheme("system"), THEMES["liquid-glass"]);
for (const id of Object.keys(THEMES)) {
  assert.equal(taskbarFrost(base, taskbarAppearanceForTheme(id, native())), base, "manual optics retain tint, refraction and OLED settings");
}

// Exercise the real CSS variable writer against a tiny DOM double; size is always user-owned.
const vars = new Map();
const root = { style: { setProperty: (key, value) => vars.set(key, value), colorScheme: "" }, dataset: {} };
globalThis.document = { documentElement: root };
for (const [id, size] of Object.entries(SIZES)) {
  applyTheme("system", id, "#ff0000", native({ light: true }));
  assert.equal(vars.get("--lb-surface"), "#f3f3f3");
  assert.equal(vars.get("--lb-accent"), "#0078d7");
  assert.equal(vars.get("--lb-accent-text"), "#000000");
  assert.equal(vars.get("--lb-height"), `${size.height}px`);
  assert.equal(vars.get("--lb-padding"), `${size.padding}px`);
  assert.equal(vars.get("--lb-icon"), `${size.icon}px`);
  assert.equal(root.style.colorScheme, "light");
  assert.equal(root.dataset.scheme, "light");
  assert.equal(root.dataset.systemAppearance, "true");
  assert.equal(root.dataset.highContrast, "false");
  assert.equal(root.dataset.transparency, "true");
}
applyTheme("system", "medium", "#ff0000", opaque);
assert.equal(root.dataset.transparency, "false");
assert.equal(vars.get("--lb-transparency"), "0");
assert.equal(vars.get("--lb-backdrop"), "none");
applyTheme("white", "large", "#ff0000", hc);
assert.equal(vars.get("--lb-accent"), "#ffff00");
assert.equal(vars.get("--lb-accent-text"), "#000000");
assert.equal(root.dataset.highContrast, "true");
assert.equal(root.dataset.transparency, "false");
applyTheme("white", "compact", "#050505");
assert.equal(vars.get("--lb-surface"), THEMES.white.surface);
assert.equal(vars.get("--lb-accent"), "#050505");
assert.equal(vars.get("--lb-accent-text"), "#ffffff");
assert.equal(root.dataset.systemAppearance, "false");
assert.equal(root.dataset.highContrast, "false");
assert.equal(root.dataset.transparency, "true");
for (const [id, theme] of Object.entries(THEMES)) {
  applyTheme("system", "medium", "#ff0000", native({ light: true }));
  applyTheme(id, "compact", "#050505", native({ light: true, transparency: false }));
  assert.equal(vars.get("--lb-surface"), theme.surface);
  assert.equal(vars.get("--lb-accent"), "#050505");
  assert.equal(vars.get("--lb-accent-text"), "#ffffff");
  assert.equal(vars.get("--lb-height"), "40px");
  assert.equal(root.dataset.scheme, theme.scheme);
  assert.equal(root.dataset.systemAppearance, "false");
  assert.equal(root.dataset.highContrast, "false");
  assert.equal(root.dataset.transparency, "true");
  applyTheme("system", "compact", "#050505", native({ light: true }));
  assert.equal(vars.get("--lb-surface"), "#f3f3f3");
  assert.equal(root.dataset.systemAppearance, "true");
}
delete globalThis.document;

// Compile only the actual effect's exported lifecycle function: no WebView/React or native IPC.
const appSource = await readFile(new URL("../src/App.tsx", import.meta.url), "utf8");
const parsed = ts.createSourceFile("App.tsx", appSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const syncNode = parsed.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "startTaskbarAppearanceSync");
assert.ok(syncNode, "App owns the taskbar listener");
const lifecycle = ts.transpileModule(syncNode.getText(parsed).replace(/^export /, ""), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const makeStart = new Function("window", "on", "ipc", "getHub", "setHub", `${lifecycle}\nreturn startTaskbarAppearanceSync;`);
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
};
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
const harness = (browser = false) => {
  const registration = deferred();
  const getter = deferred();
  let handler;
  let getters = 0;
  let listens = 0;
  let unlistens = 0;
  let writes = 0;
  let state = { taskbarAppearance: null };
  const start = makeStart(browser ? {} : { __TAURI_INTERNALS__: {} }, (name, fn) => {
    assert.equal(name, "taskbar:appearance-changed");
    listens++;
    handler = fn;
    return registration.promise;
  }, { getTaskbarAppearance: () => { getters++; return getter.promise; } }, () => state, (patch) => { writes++; state = { ...state, ...patch }; });
  return {
    start, registration, getter,
    emit: (appearance) => handler(appearance),
    register: () => registration.resolve(() => { unlistens++; }),
    get state() { return state; },
    get counts() { return { listens, getters, unlistens, writes }; },
  };
};
const sync = harness();
const stop = sync.start();
assert.equal(sync.counts.getters, 0, "listener registration precedes cached getter");
sync.register();
await flush();
assert.equal(sync.counts.getters, 1);
sync.emit(native({ revision: 3 }));
sync.getter.resolve(native({ revision: 2, light: true }));
await flush();
assert.equal(sync.state.taskbarAppearance.revision, 3, "older getter cannot overwrite newer event");
sync.emit(native({ revision: 3, light: true }));
sync.emit(native({ revision: 1 }));
assert.equal(sync.counts.writes, 1, "equal and older revisions do not rerender");
sync.emit(native({ revision: 4, light: true }));
assert.equal(sync.state.taskbarAppearance.light, true);
stop();
sync.emit(native({ revision: 5 }));
assert.equal(sync.state.taskbarAppearance.revision, 4, "unmounted listener cannot change state");
assert.equal(sync.counts.unlistens, 1);

const early = harness();
early.start()();
early.register();
await flush();
assert.deepEqual(early.counts, { listens: 1, getters: 0, unlistens: 1, writes: 0 }, "StrictMode cleanup before registration is safe");
const pending = harness();
const cancelPending = pending.start();
pending.register();
await flush();
cancelPending();
pending.getter.resolve(native());
await flush();
assert.equal(pending.counts.writes, 0, "pending getter is cancelled by cleanup");
assert.equal(pending.counts.unlistens, 1);
const late = harness();
const stopLate = late.start();
late.register();
await flush();
late.getter.resolve(native({ revision: 19, light: true }));
await flush();
assert.equal(late.state.taskbarAppearance.revision, 19, "late-created window receives cached appearance without a new event");
stopLate();
const browser = harness(true);
browser.start()();
assert.deepEqual(browser.counts, { listens: 0, getters: 0, unlistens: 0, writes: 0 });
const unavailable = harness();
unavailable.start();
unavailable.registration.reject(new Error("unavailable"));
await flush();
assert.equal(unavailable.counts.writes, 0);
assert.equal(unavailable.counts.getters, 0);
const getterFailure = harness();
const stopFailure = getterFailure.start();
getterFailure.register();
await flush();
getterFailure.getter.reject(new Error("old backend"));
await flush();
getterFailure.emit(native({ revision: 7 }));
assert.equal(getterFailure.state.taskbarAppearance.revision, 7, "event listener survives failed initial read");
stopFailure();
console.log("check-taskbar: palette, contrast, high contrast, optics, variables, fallback and listener lifecycle ok");
