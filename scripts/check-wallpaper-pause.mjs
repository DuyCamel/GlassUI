// Usage: node scripts/check-wallpaper-pause.mjs [http://localhost:1420]
// Requires Node 22+ and Chrome/Chromium (or CHROME_PATH). No app/native processes are touched.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

assert.equal(typeof WebSocket, "function", "Node with built-in WebSocket is required (Node 22+)");
assert.ok(process.argv.length <= 3, "Usage: node scripts/check-wallpaper-pause.mjs [base-url]");
const base = new URL(process.argv[2] ?? "http://localhost:1420");
assert.ok(["http:", "https:"].includes(base.protocol), "Expected an HTTP base URL");
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(base.hostname), "Only a local dev server may be tested");
const url = new URL("/?window=wallpaper", base).href;
const executable = [
  process.env.CHROME_PATH,
  process.env.PROGRAMFILES && join(process.env.PROGRAMFILES, "Google/Chrome/Application/chrome.exe"),
  process.env["PROGRAMFILES(X86)"] && join(process.env["PROGRAMFILES(X86)"], "Google/Chrome/Application/chrome.exe"),
  process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Google/Chrome/Application/chrome.exe"),
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
].find((candidate) => candidate && existsSync(candidate));
assert.ok(executable, "Chrome not found; set CHROME_PATH to a Chrome/Chromium executable");
// Each run owns a new profile and a Chrome-selected debug port, including concurrent runs.
const output = await mkdtemp(join(tmpdir(), "wallpaper-pause-"));
const profile = join(output, "chrome-profile");
await mkdir(profile);
const results = [], screenshots = [], browserErrors = [], mediaResponses = [];
let chrome, socket, childExited, chromeStderr = "", sequence = 0, currentCheck = "startup";
const pending = new Map();
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const startedAt = performance.now();

async function until(label, fn, timeout = 15000) {
  const deadline = performance.now() + timeout;
  let last;
  do {
    last = await fn();
    if (last) return last;
    await pause(60);
  } while (performance.now() < deadline);
  throw new Error(`${label}: condition timed out after ${timeout} ms`);
}
function send(method, params = {}, timeout = 10000) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)); }, timeout);
    pending.set(id, { resolve, reject, timer });
    try { socket.send(JSON.stringify({ id, method, params })); }
    catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
  });
}
async function evaluate(expression) {
  const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(`Browser evaluation: ${JSON.stringify(result.exceptionDetails)}`);
  return result.result.value;
}
const state = () => evaluate("window.__wallpaperProbe.snapshot()");
const mock = (expression) => evaluate(`(() => { const m = window.__wallpaperMock; ${expression} })()`);
const reactTurn = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
const colorsAt = (points) => evaluate(`(() => {
  const landscape = document.querySelectorAll("canvas")[1];
  const sample = document.createElement("canvas");
  sample.width = sample.height = 16;
  const context = sample.getContext("2d", { willReadFrequently: true });
  return ${JSON.stringify(points)}.map(([x, y]) => {
    context.drawImage(landscape, Math.round(x * landscape.width) - 8, Math.round(y * landscape.height) - 8, 16, 16, 0, 0, 16, 16);
    const { data } = context.getImageData(0, 0, 16, 16);
    const sums = [0, 0, 0];
    for (let pixel = 0; pixel < data.length; pixel += 4) {
      for (let channel = 0; channel < 3; channel++) sums[channel] += data[pixel + channel];
    }
    return sums.map((total) => total / 256);
  });
})()`);
async function screenshot(name) {
  const { data } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  const path = join(output, `${name}.png`);
  await writeFile(path, Buffer.from(data, "base64"));
  screenshots.push(path);
  console.log(`SCREENSHOT ${path}`);
}
async function check(name, run) {
  currentCheck = name;
  const start = performance.now();
  try {
    await run();
    results.push({ name, passed: true, ms: Math.round(performance.now() - start) });
    console.log(`PASS ${name}`);
  } catch (error) {
    const diagnostics = await state().catch(() => null);
    results.push({ name, passed: false, error: error.stack ?? String(error), diagnostics });
    console.error(`FAIL ${name}: ${error.message}`);
    await screenshot(`failure-${results.length}`).catch(() => {});
    // Continue independent scenarios, but never report a failed scenario as skipped/passed.
  }
}

// This runs before main.tsx. It observes real HTMLVideoElements/WebGL and only the
// animation timeouts whose scheduling stack contains AsciiLandscape.tsx. No renderer,
// timer, media clock, IntersectionObserver or matchMedia implementation is mocked.
function installProbe() {
  const canvases = new Map(), videos = new Map(), uniforms = new WeakMap();
  const animationTimers = new Map();
  let nextCanvas = 0, nextVideo = 0;
  const timers = { scheduled: 0, fired: 0, cancelled: 0, schedules: [], callbacks: [] };
  const trim = (items) => { if (items.length > 100) items.splice(0, items.length - 100); };
  const canvasStats = (canvas) => {
    if (!canvases.has(canvas)) canvases.set(canvas, {
      id: ++nextCanvas, draws: 0, uploads: 0, texImages: 0, videoUploads: 0,
      time: null, videoIds: new Set(),
    });
    return canvases.get(canvas);
  };
  const createElement = document.createElement;
  document.createElement = function (tag, ...args) {
    const element = createElement.call(this, tag, ...args);
    if (String(tag).toLowerCase() === "video") {
      const record = { id: ++nextVideo, plays: 0, pauses: 0, loads: 0, seekWrites: 0, seekingEvents: 0, errors: [] };
      videos.set(element, record);
      element.addEventListener("seeking", () => record.seekingEvents++);
      element.addEventListener("error", () => record.errors.push({ code: element.error?.code, message: element.error?.message }));
    }
    return element;
  };
  for (const name of ["play", "pause", "load"]) {
    const original = HTMLMediaElement.prototype[name];
    HTMLMediaElement.prototype[name] = function (...args) {
      const record = videos.get(this);
      if (record) record[{ play: "plays", pause: "pauses", load: "loads" }[name]]++;
      return original.apply(this, args);
    };
  }
  const clock = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime");
  Object.defineProperty(HTMLMediaElement.prototype, "currentTime", {
    ...clock, set(value) { const record = videos.get(this); if (record) record.seekWrites++; return clock.set.call(this, value); },
  });
  const glPrototype = WebGL2RenderingContext.prototype;
  const draw = glPrototype.drawArrays;
  glPrototype.drawArrays = function (...args) { canvasStats(this.canvas).draws++; return draw.apply(this, args); };
  for (const method of ["texImage2D", "texSubImage2D"]) {
    const original = glPrototype[method];
    glPrototype[method] = function (...args) {
      const record = canvasStats(this.canvas);
      record[method === "texImage2D" ? "texImages" : "uploads"]++;
      const source = args[args.length - 1];
      if (videos.has(source)) { record.videoIds.add(videos.get(source).id); record.videoUploads++; }
      return original.apply(this, args);
    };
  }
  const getUniformLocation = glPrototype.getUniformLocation, uniform4f = glPrototype.uniform4f;
  glPrototype.getUniformLocation = function (program, name) {
    const location = getUniformLocation.call(this, program, name);
    if (location) uniforms.set(location, name);
    return location;
  };
  glPrototype.uniform4f = function (location, ...values) {
    if (uniforms.get(location) === "uSettings") canvasStats(this.canvas).time = values[0];
    return uniform4f.call(this, location, ...values);
  };
  const originalTimeout = window.setTimeout, originalClear = window.clearTimeout;
  window.setTimeout = function (callback, delay, ...args) {
    const stack = new Error().stack ?? "";
    if (!/\/AsciiLandscape\.tsx(?:[?:]|\b)/.test(stack) || typeof callback !== "function") {
      return originalTimeout.call(this, callback, delay, ...args);
    }
    timers.scheduled++;
    const id = originalTimeout.call(this, function (...values) {
      animationTimers.delete(id);
      timers.fired++;
      timers.callbacks.push(performance.now()); trim(timers.callbacks);
      return callback.apply(this, values);
    }, delay, ...args);
    const item = { id, delay: Number(delay), at: performance.now(), source: stack.split("\n").find((line) => line.includes("/AsciiLandscape.tsx")) };
    animationTimers.set(id, item);
    timers.schedules.push(item); trim(timers.schedules);
    return id;
  };
  window.clearTimeout = function (id) {
    if (animationTimers.delete(id)) timers.cancelled++;
    return originalClear.call(this, id);
  };
  window.__wallpaperProbe = {
    // CDP has no portable visibility-state command. Signal the real production
    // visibilitychange handler; unlike lifecycle freezing, CDP can still inspect it.
    setHidden(hidden) {
      if (hidden === null) { delete document.hidden; delete document.visibilityState; }
      else {
        Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => hidden ? "hidden" : "visible" });
      }
      document.dispatchEvent(new Event("visibilitychange"));
    },
    snapshot() {
      const liveVideos = [...videos].filter(([video]) => !!video.getAttribute("src")).map(([video, record]) => ({
        ...record, src: video.getAttribute("src"), paused: video.paused, currentTime: video.currentTime,
        duration: video.duration, readyState: video.readyState, rate: video.playbackRate,
        decodedFrames: video.getVideoPlaybackQuality().totalVideoFrames,
      }));
      const liveIds = new Set(liveVideos.map((video) => video.id));
      return {
        hidden: document.hidden, reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
        canvases: [...document.querySelectorAll("canvas")].map((canvas) => {
          const record = canvasStats(canvas), rect = canvas.getBoundingClientRect();
          return { ...record, width: canvas.width, height: canvas.height,
            rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
            videoIds: [...record.videoIds].filter((id) => liveIds.has(id)) };
        }),
        videos: liveVideos, retiredVideos: [...videos].filter(([video]) => !video.getAttribute("src")).map(([, record]) => record),
        timers: { ...timers, pending: [...animationTimers.values()] },
        failedCalls: window.__wallpaperMock?.failedCalls ?? [],
      };
    },
  };

  const callbacks = new Map(), listeners = new Map();
  let nextCallback = 0;
  const m = window.__wallpaperMock = {
    settings: { ecoMode: false, wallpaper: {
      enabled: true, fps: 24, pauseOnBattery: true, saved: [],
      active: { id: "pause-check", name: "", scene: "torii", variant: "vermilion-jade", lighting: "original", brightness: 1, season: "summer", speed: 1, density: 1, glow: 0.25 },
    } },
    layout: { revision: 1, x: -360, y: -100, width: 1320, height: 640, displays: [
      { id: "portrait", x: -360, y: -100, width: 360, height: 640, paused: true },
      { id: "landscape", x: 0, y: 0, width: 960, height: 540, paused: true },
    ] },
    readyCalls: [], failedCalls: [], invokes: [], events: [], pendingReady: [], holdNextReady: false,
    emit(event, payload) {
      let count = 0;
      for (const [id, args] of listeners) if (args.event === event) {
        callbacks.get(args.handler)?.({ event, id, payload: structuredClone(payload) }); count++;
      }
      m.events.push({ event, at: performance.now(), count });
      if (!count) throw new Error(`No production listener for ${event}`);
    },
    setPaused(paused) {
      m.layout.displays.forEach((display, index) => { display.paused = paused[index]; });
      m.emit("wallpaper:state", m.layout);
    },
    patch({ active, fps, ecoMode } = {}) {
      if (active) Object.assign(m.settings.wallpaper.active, active);
      if (fps !== undefined) m.settings.wallpaper.fps = fps;
      if (ecoMode !== undefined) m.settings.ecoMode = ecoMode;
      m.emit("settings:changed", m.settings);
    },
    setLayout(layout) { m.layout = structuredClone(layout); m.emit("wallpaper:state", m.layout); },
    releaseReady() {
      const item = m.pendingReady.shift();
      if (!item) throw new Error("No held wallpaper_ready response");
      item.resolve(structuredClone(item.response));
      return item.response;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener(_event, id) { listeners.delete(id); } };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "wallpaper" }, currentWebview: { label: "wallpaper" } },
    transformCallback(callback) { const id = ++nextCallback; callbacks.set(id, callback); return id; },
    unregisterCallback(id) { callbacks.delete(id); }, convertFileSrc(path) { return path; },
    async invoke(command, args = {}) {
      m.invokes.push({ command, at: performance.now() });
      if (command === "get_settings") return structuredClone(m.settings);
      if (command === "wallpaper_snapshot") return structuredClone(m.layout);
      if (command === "wallpaper_ready") {
        const response = structuredClone(m.layout), observed = window.__wallpaperProbe.snapshot();
        m.readyCalls.push({ revision: args.revision, at: performance.now(), canvases: observed.canvases,
          videos: observed.videos, response, held: m.holdNextReady });
        if (m.holdNextReady) {
          m.holdNextReady = false;
          return new Promise((resolve) => m.pendingReady.push({ resolve, response }));
        }
        return response;
      }
      if (command === "wallpaper_failed") { m.failedCalls.push({ at: performance.now() }); return; }
      if (command === "plugin:event|listen") { const id = ++nextCallback; listeners.set(id, args); return id; }
      if (command === "plugin:event|unlisten") { listeners.delete(args.eventId); return; }
      if (command === "plugin:event|emit") { m.emit(args.event, args.payload); return; }
      throw new Error(`Unexpected IPC on wallpaper-only route: ${command}`);
    },
  };
}

function canvasVideo(snapshot, index) {
  const ids = snapshot.canvases[index].videoIds;
  return snapshot.videos.filter((video) => ids.includes(video.id));
}
function frozenPart(snapshot, indices, all) {
  return {
    canvases: indices.map((index) => {
      const { id, width, height, draws, uploads, texImages, videoUploads, time } = snapshot.canvases[index];
      return { id, width, height, draws, uploads, texImages, videoUploads, time };
    }),
    videos: indices.flatMap((index) => canvasVideo(snapshot, index)),
    ...(all ? { timers: { fired: snapshot.timers.fired, scheduled: snapshot.timers.scheduled, pending: snapshot.timers.pending } } : {}),
  };
}
function assertPaused(snapshot, indices, all, label) {
  for (const index of indices) for (const video of canvasVideo(snapshot, index)) assert.equal(video.paused, true, `${label}: video ${video.id} paused`);
  if (all) assert.equal(snapshot.timers.pending.length, 0, `${label}: no pending AsciiLandscape animation timer`);
}
async function freeze(label, indices = [0, 1], duration = 450) {
  const all = indices.length === 2;
  // Wait for actual effect/media quiescence, including an already submitted final
  // frame, before starting the assertion window. A constantly animating bug cannot settle.
  let last = "", stableSince = performance.now();
  await until(`${label}: settle`, async () => {
    const sample = await state();
    if (sample.canvases.length !== 2 || indices.some((index) => canvasVideo(sample, index).some((video) => !video.paused)) || (all && sample.timers.pending.length)) {
      stableSince = performance.now(); return false;
    }
    const fingerprint = JSON.stringify(frozenPart(sample, indices, all));
    if (fingerprint !== last) { last = fingerprint; stableSince = performance.now(); }
    return performance.now() - stableSince >= 220;
  }, 5000);
  const before = await state();
  assertPaused(before, indices, all, label);
  await pause(duration); // A bounded measurement window, not a blind startup delay.
  const after = await state();
  assertPaused(after, indices, all, label);
  assert.deepEqual(frozenPart(after, indices, all), frozenPart(before, indices, all), `${label}: no draws/uploads/media-clock/decoded-frame/timer activity`);
  assert.equal(after.failedCalls.length, 0, `${label}: no wallpaper_failed`);
  return after;
}
async function progress(label, index, before = undefined) {
  before ??= await state();
  const result = await until(label, async () => {
    const after = await state(), a = after.canvases[index], b = before.canvases[index];
    if (!a || a.draws < b.draws + 3 || after.timers.fired <= before.timers.fired) return false;
    const media = canvasVideo(after, index);
    if (media.length) {
      const previous = canvasVideo(before, index)[0];
      if (media.length !== 1 || media[0].paused || !previous || media[0].currentTime < previous.currentTime + 0.035 || a.uploads <= b.uploads) return false;
    } else if (!(a.time > b.time)) return false;
    return after;
  }, 8000);
  assert.equal(result.failedCalls.length, 0, `${label}: no wallpaper_failed`);
  return result;
}
async function setPaused(paused) { await mock(`m.setPaused(${JSON.stringify(paused)});`); }
async function readyRevision(revision, previous, dimensions) {
  await until(`wallpaper_ready revision ${revision}`, () => mock(`return m.readyCalls.some(call => call.revision === ${revision});`));
  const calls = await mock(`return m.readyCalls.filter(call => call.revision === ${revision});`);
  assert.equal(calls.length, 1, `revision ${revision} acknowledged exactly once`);
  assert.equal(calls[0].canvases.length, 2, "every physical monitor is present at readiness");
  for (const [index, canvas] of calls[0].canvases.entries()) {
    assert.ok(canvas.draws > (previous?.canvases[index].draws ?? 0), `revision ${revision}: monitor ${index} has a fresh frame before acknowledgement`);
    assert.deepEqual([canvas.width, canvas.height], dimensions[index], "fresh physical-sized buffer at readiness");
    assert.equal(canvas.videoIds.length, 1, "real decoded video uploaded at readiness");
    const video = calls[0].videos.find((item) => item.id === canvas.videoIds[0]);
    assert.ok(video.readyState >= 2, "HTMLVideoElement has actual decoded first frame");
    assert.ok(canvas.videoUploads > 0, "first video frame reached WebGL");
  }
  return calls[0];
}

try {
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200, `Existing dev server must serve ${url}; this script does not start it`);
  chrome = spawn(executable, [
    "--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
    "--disable-component-update", "--disable-background-timer-throttling", "--disable-renderer-backgrounding",
    "--autoplay-policy=no-user-gesture-required", "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
    `--user-data-dir=${profile}`, "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
  let launchError;
  chrome.on("error", (error) => { launchError = error; });
  chrome.stderr.on("data", (data) => { chromeStderr = (chromeStderr + data).slice(-20000); });
  childExited = new Promise((resolve) => { chrome.once("exit", resolve); chrome.once("error", resolve); });
  const port = await until("Chrome DevToolsActivePort", async () => {
    if (launchError) throw launchError;
    if (chrome.exitCode !== null) throw new Error(`Dedicated Chrome exited: ${chrome.exitCode}`);
    try { return Number((await readFile(join(profile, "DevToolsActivePort"), "utf8")).split(/\r?\n/)[0]) || false; }
    catch (error) { if (error.code === "ENOENT") return false; throw error; }
  });
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000) })).json();
  const target = targets.find((item) => item.type === "page");
  assert.ok(target?.webSocketDebuggerUrl, "dedicated Chrome page target");
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("CDP WebSocket connection timed out")), 10000);
    socket.addEventListener("open", () => { clearTimeout(timeout); resolve(); }, { once: true });
    socket.addEventListener("error", (event) => { clearTimeout(timeout); reject(new Error(`CDP connection: ${event.message}`)); }, { once: true });
  });
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const item = pending.get(message.id);
      if (!item) return;
      pending.delete(message.id); clearTimeout(item.timer);
      if (message.error) item.reject(new Error(JSON.stringify(message.error))); else item.resolve(message.result);
    } else if (message.method === "Runtime.exceptionThrown") browserErrors.push(message.params.exceptionDetails);
    else if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") browserErrors.push(message.params);
    else if (message.method === "Log.entryAdded" && message.params.entry.level === "error") browserErrors.push(message.params.entry);
    else if (message.method === "Network.responseReceived" && /\/wallpapers\/[^/?]+(?:\.mp4|-art\.webp)(?:\?|$)/.test(message.params.response.url)) {
      const { url: mediaUrl, status, mimeType } = message.params.response;
      mediaResponses.push({ url: mediaUrl, status, mimeType });
    }
  });
  socket.addEventListener("close", () => {
    for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(new Error("Dedicated Chrome CDP socket closed")); }
    pending.clear();
  });
  await send("Page.enable"); await send("Runtime.enable"); await send("Log.enable"); await send("Network.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1320, height: 640, deviceScaleFactor: 1, mobile: false });
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `(${installProbe.toString()})()` });
  const navigation = await send("Page.navigate", { url });
  assert.ok(!navigation.errorText, `Navigation failed: ${navigation.errorText}`);
  // Readiness is a prerequisite, not an optional/skippable test.
  await until("actual wallpaper route bootstraps", () => evaluate("!!window.__wallpaperMock?.readyCalls.length"), 30000);

  await check("both initially paused: first-frame readiness, physical buffers, negative-coordinate portrait layout", async () => {
    assert.equal(await evaluate("document.documentElement.dataset.window"), "wallpaper");
    await readyRevision(1, null, [[360, 640], [960, 540]]);
    const initial = await freeze("initially paused");
    assert.equal(initial.videos.length, 2, "one independent real decoder per monitor");
    assert.equal(initial.hidden, false); assert.equal(initial.reducedMotion, false);
    assert.deepEqual(initial.canvases.map((canvas) => canvas.rect), [
      { x: 0, y: 0, width: 360, height: 640 }, { x: 360, y: 100, width: 960, height: 540 },
    ]);
    await screenshot("initial-paused-torii");
  });

  await check("resume landscape only, then switch paused monitor without waking its peer", async () => {
    const before = await state();
    await setPaused([true, false]);
    await progress("landscape resumes", 1, before);
    await freeze("portrait remains paused", [0]);
    const portraitBefore = await state();
    await setPaused([false, true]);
    await progress("portrait resumes", 0, portraitBefore);
    const switched = await freeze("landscape is now paused", [1]);
    assert.ok(switched.timers.fired > 0, "stack-attributed animation callback instrumentation is live");
    assert.ok(switched.timers.schedules.every((item) => item.source.includes("AsciiLandscape.tsx")), "no HMR/test timers counted");
    await setPaused([true, true]);
    await freeze("both paused after switch");
  });

  await check("video continues prior time without seeking, resetting, or replaying pause duration", async () => {
    await setPaused([true, false]);
    await progress("advance video before continuity check", 1);
    await setPaused([true, true]);
    const paused = await freeze("continuity pause", [0, 1], 900);
    const oldVideo = canvasVideo(paused, 1)[0];
    assert.ok(oldVideo.currentTime > 0.05 && oldVideo.currentTime < oldVideo.duration - 2, "continuity check is away from loop boundaries");
    await setPaused([true, false]);
    await until("video play resumes", async () => !(canvasVideo(await state(), 1)[0].paused));
    const immediate = canvasVideo(await state(), 1)[0];
    assert.equal(immediate.id, oldVideo.id, "same HTMLVideoElement resumed");
    assert.ok(immediate.currentTime >= oldVideo.currentTime && immediate.currentTime - oldVideo.currentTime < 0.5, "paused wall time was not applied to media clock");
    const resumed = canvasVideo(await progress("continuous playback advances", 1), 1)[0];
    assert.equal(resumed.seekWrites, oldVideo.seekWrites, "no currentTime setter/seeking on resume");
    assert.equal(resumed.seekingEvents, oldVideo.seekingEvents, "no implicit seeking on resume");
    assert.equal(resumed.loads, oldVideo.loads, "resume does not reload/reset the source");
    await setPaused([true, true]); await freeze("continuity final pause");
  });

  await check("rapid per-monitor pause/play transitions settle to the final state", async () => {
    const eventCount = await mock("return m.events.length;");
    const transitions = [[true, false], [false, true], [false, false], [true, true]];
    for (let i = 0; i < 20; i++) {
      await setPaused(transitions[i % transitions.length]);
      // A frame boundary lets React run effects; a synchronous event burst alone
      // would be batched into one state and would not exercise interrupted play().
      await evaluate("new Promise(resolve => requestAnimationFrame(resolve))");
    }
    await setPaused([true, true]);
    await freeze("rapid transitions final both-paused");
    assert.equal(await mock("return m.events.length;"), eventCount + 21);
  });

  await check("fps, eco mode and preset updates cannot restart a paused renderer; active cadence updates", async () => {
    await setPaused([true, true]);
    const before = await freeze("before paused settings");
    await mock("m.patch({ fps: 8 });"); await reactTurn();
    const fpsOnly = await freeze("paused fps update");
    assert.deepEqual(fpsOnly.canvases.map((c) => c.draws), before.canvases.map((c) => c.draws), "fps-only change does not redraw");
    await mock("m.patch({ ecoMode: true, active: { brightness: 1.12, speed: 0.8, density: 1.1, glow: 0.35 } });");
    const updated = await freeze("paused preset repaint stays stopped");
    for (const [index, canvas] of updated.canvases.entries()) assert.ok(canvas.draws >= before.canvases[index].draws + 1, "preset change gets its one-off repaint");
    assert.deepEqual(updated.videos.map((v) => [v.id, v.currentTime, v.seekWrites, v.loads]), before.videos.map((v) => [v.id, v.currentTime, v.seekWrites, v.loads]), "paused setting changes do not recreate/seek video");
    await mock("m.patch({ ecoMode: false });");
    const scheduleCount = (await state()).timers.scheduled;
    await setPaused([true, false]); await progress("updated 8 fps cadence animates", 1);
    const active = await state();
    assert.ok(active.timers.schedules.some((item) => item.delay >= 124 && item.delay <= 126 && item.at > updated.timers.schedules.at(-1)?.at), "8 fps requests a real 125 ms timer");
    assert.ok(active.timers.scheduled > scheduleCount);
    await freeze("8 fps peer stays paused", [0]);
    await setPaused([true, true]);
    await mock("m.patch({ fps: 24, ecoMode: false, active: { brightness: 1, speed: 1, density: 1, glow: 0.25 } });");
    await freeze("settings final pause");
  });

  const variants = {
    arcane: "obsidian-gold", "long-night": "honey-linen", samurai: "glacier-steel", lakeside: "original",
    "cherry-falls": "rose-cascade", "moon-meadow": "cobalt-moon", torii: "vermilion-jade",
  };
  for (const [scene, variant] of Object.entries(variants)) {
    await check(`${scene}: scene change while paused paints both monitors once; independent resume and freeze`, async () => {
      await setPaused([true, true]);
      const before = await freeze(`${scene} before scene switch`, [0, 1], 120);
      await mock(`m.patch({ active: { scene: ${JSON.stringify(scene)}, variant: ${JSON.stringify(variant)}, speed: 1 } });`);
      await until(`${scene} real initial frames`, async () => {
        const sample = await state();
        if (sample.canvases.length !== 2 || sample.canvases.some((canvas, index) => canvas.draws <= before.canvases[index].draws)) return false;
        if (scene === "lakeside" || scene === "cherry-falls" || scene === "moon-meadow") return sample.videos.length === 0;
        return sample.videos.length === 2 && sample.canvases.every((_, index) => {
          const media = canvasVideo(sample, index);
          return media.length === 1 && media[0].src === `/wallpapers/${scene}.mp4` && media[0].readyState >= 2;
        });
      });
      const paused = await freeze(`${scene} remains paused after initial readiness`);
      assert.deepEqual(paused.canvases.map((canvas) => [canvas.width, canvas.height]), [[360, 640], [960, 540]]);
      if (scene === "cherry-falls") {
        const [blossom, water, cliff] = await colorsAt([[0.24, 0.22], [0.60, 0.40], [0.85, 0.41]]);
        assert.ok(blossom[0] - blossom[1] > 24 && water[1] - water[0] > 36, "pink blossoms and teal water retain distinct hues");
        assert.ok(cliff[1] + 35 < Math.min(blossom[1], water[1]), "the cliff stays behind both subjects");
      } else if (scene === "moon-meadow") {
        const [moon, flower, grass, sky] = await colorsAt([[0.62, 0.26], [0.505, 0.75], [0.54, 0.825], [0.70, 0.17]]);
        assert.ok(moon[2] - sky[2] > 80, "moon silhouette stands out against the sky");
        assert.ok(flower[0] - flower[2] > 12 && grass[1] - grass[0] > 5 && flower[0] - grass[0] > 50, "warm blooms stand out against the green grass");
      }
      const moving = scene === "lakeside" || scene === "long-night" ? 0 : 1;
      await setPaused(moving === 0 ? [false, true] : [true, false]);
      await progress(`${scene} resumes real animation`, moving, paused);
      await freeze(`${scene} peer never wakes`, [1 - moving], 250);
      await setPaused([true, true]); await freeze(`${scene} freezes again`);
      if (scene === "lakeside" || scene === "cherry-falls" || scene === "moon-meadow") await screenshot(`paused-${scene}-portrait`);
    });
  }

  const revised = { revision: 2, x: -320, y: -60, width: 1220, height: 600, displays: [
    { id: "portrait", x: -320, y: -60, width: 320, height: 600, paused: true },
    { id: "landscape", x: 0, y: 0, width: 900, height: 506, paused: true },
  ] };
  await check("a new paused layout revision receives fresh first-frame readiness on every monitor", async () => {
    await setPaused([true, true]); const before = await freeze("before layout revision");
    await mock(`m.setLayout(${JSON.stringify(revised)});`);
    await readyRevision(2, before, [[320, 600], [900, 506]]);
    await freeze("new layout stays paused"); await screenshot("paused-layout-revision-2");
  });

  await check("old layout snapshots cannot replace newer buffers, wake playback or trigger readiness", async () => {
    const before = await freeze("before obsolete snapshot"), readyCount = await mock("return m.readyCalls.length;");
    const obsolete = { ...revised, revision: 1, displays: revised.displays.map((display) => ({ ...display, width: 240, height: 240, paused: false })) };
    await mock(`m.emit("wallpaper:state", ${JSON.stringify(obsolete)});`);
    await reactTurn(); await pause(450);
    const after = await state();
    assert.deepEqual(frozenPart(after, [0, 1], true), frozenPart(before, [0, 1], true), "obsolete revision is entirely ignored");
    assert.equal(await mock("return m.readyCalls.length;"), readyCount, "no acknowledgement for old layout");
  });

  await check("a delayed wallpaper_ready response cannot undo a newer same-revision pause event", async () => {
    const before = await state();
    const next = { ...revised, revision: 3, displays: revised.displays.map((display) => ({ ...display, paused: false })) };
    await mock(`m.holdNextReady = true; m.setLayout(${JSON.stringify(next)});`);
    const call = await readyRevision(3, before, [[320, 600], [900, 506]]);
    assert.equal(call.held, true); assert.deepEqual(call.response.displays.map((d) => d.paused), [false, false]);
    assert.equal(await mock("return m.pendingReady.length;"), 1);
    await setPaused([true, true]); const paused = await freeze("newer pause wins before stale response");
    await mock("m.releaseReady();"); await reactTurn(); await pause(550);
    const after = await state();
    assertPaused(after, [0, 1], true, "delayed ready response");
    assert.deepEqual(frozenPart(after, [0, 1], true), frozenPart(paused, [0, 1], true), "stale ready response never briefly wakes a paused renderer");
    assert.equal(await mock("return m.pendingReady.length;"), 0);
  });

  await check("reduced motion independently stops rendering/decoding and restoring it resumes both monitors", async () => {
    await setPaused([false, false]);
    await progress("both active before reduced motion", 0); await progress("second active before reduced motion", 1);
    const before = await state(), events = await mock("return m.events.length;");
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await until("browser reduced-motion query changes", async () => (await state()).reducedMotion);
    await freeze("reduced motion holds both renderers");
    assert.equal(await mock("return m.events.length;"), events, "no native pause event was required");
    assert.deepEqual(await mock("return m.layout.displays.map(d => d.paused);"), [false, false]);
    await mock("m.patch({ fps: 20 });"); await freeze("fps change cannot bypass reduced motion");
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
    await progress("first resumes after reduced motion", 0); const resumed = await progress("second resumes after reduced motion", 1);
    assert.deepEqual(resumed.videos.map((v) => [v.id, v.seekWrites, v.loads]), before.videos.map((v) => [v.id, v.seekWrites, v.loads]), "reduced motion preserves decoder and playback position");
    await setPaused([true, true]); await freeze("reduced motion final pause");
  });

  await check("document hidden independently stops rendering/decoding; visibility restore respects native pause", async () => {
    await mock("m.patch({ fps: 24 });");
    await setPaused([false, false]); await progress("first active before hidden", 0); await progress("second active before hidden", 1);
    const before = await state(), events = await mock("return m.events.length;");
    await evaluate("window.__wallpaperProbe.setHidden(true)");
    assert.equal((await state()).hidden, true); await freeze("hidden page stops both renderers");
    assert.equal(await mock("return m.events.length;"), events, "visibility handler works without native changes");
    assert.deepEqual(await mock("return m.layout.displays.map(d => d.paused);"), [false, false]);
    await mock("m.patch({ fps: 12, active: { speed: 0.9 } });"); await freeze("settings cannot bypass page visibility");
    await evaluate("window.__wallpaperProbe.setHidden(null)");
    assert.equal((await state()).hidden, false);
    await progress("first resumes on visibility restore", 0); const resumed = await progress("second resumes on visibility restore", 1);
    assert.deepEqual(resumed.videos.map((v) => [v.id, v.seekWrites, v.loads]), before.videos.map((v) => [v.id, v.seekWrites, v.loads]), "hide/show does not reload or seek");
    await setPaused([true, false]); await freeze("native portrait pause before second hide", [0], 150);
    await evaluate("window.__wallpaperProbe.setHidden(true)"); await freeze("second hidden page");
    await evaluate("window.__wallpaperProbe.setHidden(null)");
    await progress("only native-unpaused landscape restarts", 1); await freeze("portrait stays natively paused after show", [0]);
    await setPaused([true, true]); await freeze("final both paused"); await screenshot("final-paused-wallpaper");
  });

  await check("all source assets loaded; no media, JavaScript, console or wallpaper failures", async () => {
    const sample = await state();
    for (const scene of ["arcane", "long-night", "torii", "samurai"]) {
      assert.ok(mediaResponses.some((response) => new URL(response.url).pathname === `/wallpapers/${scene}.mp4` && [200, 206].includes(response.status)), `${scene}: actual MP4 response observed`);
    }
    for (const scene of ["cherry-falls", "moon-meadow"]) {
      assert.ok(mediaResponses.some((response) => new URL(response.url).pathname === `/wallpapers/${scene}-art.webp` && response.mimeType === "image/webp" && response.status === 200));
      assert.ok(!mediaResponses.some((response) => new URL(response.url).pathname === `/wallpapers/${scene}.mp4`));
    }
    assert.deepEqual(sample.failedCalls, []);
    assert.deepEqual(sample.videos.flatMap((video) => video.errors), []);
    assert.deepEqual(sample.retiredVideos.flatMap((video) => video.errors), []);
    assert.deepEqual(browserErrors, [], "browser errors must not be silently ignored");
    assert.ok(sample.timers.fired > 0 && sample.timers.cancelled > 0, "actual animation timeouts executed and were cancelled");
    assert.equal(await mock("return m.pendingReady.length;"), 0, "all delayed IPC has completed");
  });
} catch (error) {
  results.push({ name: currentCheck, passed: false, error: error.stack ?? String(error) });
  console.error(`FATAL ${error.stack ?? error}`);
  if (socket?.readyState === WebSocket.OPEN) await screenshot("fatal").catch(() => {});
} finally {
  const finalState = socket?.readyState === WebSocket.OPEN ? await state().catch(() => null) : null;
  // Close exactly this run's browser, never a port-wide/process-name-wide kill.
  if (socket?.readyState === WebSocket.OPEN) await send("Browser.close", {}, 3000).catch(() => {});
  socket?.close();
  if (chrome && childExited) {
    const exited = await Promise.race([childExited.then(() => true), pause(4000).then(() => false)]);
    if (!exited) { chrome.kill(); await Promise.race([childExited, pause(3000)]); }
    if (chrome.exitCode !== null || chrome.signalCode !== null) await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
  const report = {
    url, output, screenshots, elapsedMs: Math.round(performance.now() - startedAt),
    passed: results.filter((result) => result.passed).length,
    failed: results.filter((result) => !result.passed).length,
    checks: results, browserErrors, mediaResponses, finalState,
    limitations: [
      "Tauri IPC/events are mocked; native occlusion, battery policy, desktop embedding and real hardware energy savings are not tested.",
      "Page visibility uses document.hidden/visibilityState overrides plus the actual visibilitychange handler, not OS window occlusion.",
      "Paused HTMLVideoElement/currentTime/presented-frame counts verify playback quiescence; hardware decoder internals and CPU/GPU utilization are not directly measured.",
      "Screenshots show real rendering but do not automatically judge the artwork's aesthetics.",
    ],
  };
  await writeFile(join(output, "results.json"), JSON.stringify(report, null, 2));
  await writeFile(join(output, "chrome-stderr.txt"), chromeStderr);
  console.log(JSON.stringify({ passed: report.passed, failed: report.failed, output, screenshots, report: join(output, "results.json"), limitations: report.limitations }, null, 2));
  if (report.failed) process.exitCode = 1;
}
