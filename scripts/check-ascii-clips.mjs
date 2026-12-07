import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const previousDocument = globalThis.document;
const videos = [];
class Video extends EventTarget {
  paused = true;
  currentTime = 0;
  playbackRate = 1;
  playCalls = 0;
  pauseCalls = 0;
  loadCalls = 0;
  playResult = Promise.resolve();
  play() { this.paused = false; this.playCalls++; return this.playResult; }
  pause() { this.paused = true; this.pauseCalls++; }
  load() { this.loadCalls++; }
  removeAttribute(name) { delete this[name]; }
}
globalThis.document = { createElement(tag) {
  assert.equal(tag, "video");
  const video = new Video(); videos.push(video); return video;
} };
const { createAsciiClip } = await import("../src/lib/asciiClips.ts");
let tests = 0;
const test = async (name, run) => { await run(); console.log(`ok ${++tests}: ${name}`); };
const flush = () => new Promise((resolve) => setImmediate(resolve));

try {
  await test("import is lazy and scene paths are allowlisted", () => {
    assert.equal(videos.length, 0);
    for (const scene of ["lakeside", "cherry-falls", "moon-meadow", "__proto__", "constructor", "../arcane", "https://example.invalid/x", ""]) {
      assert.throws(() => createAsciiClip(scene), /Unknown/);
    }
    assert.equal(videos.length, 0);
  });
  await test("silent inline looping source; readiness requires an actual decoded frame", async () => {
    const clip = createAsciiClip("arcane"), video = clip.video;
    assert.equal(video.src, "/wallpapers/arcane.mp4");
    assert.equal(video.muted, true); assert.equal(video.loop, true); assert.equal(video.playsInline, true);
    assert.equal(video.preload, "auto"); assert.equal(video.loadCalls, 1);
    let ready = false; void clip.ready.then(() => { ready = true; });
    video.dispatchEvent(new Event("loadedmetadata")); await flush(); assert.equal(ready, false);
    video.dispatchEvent(new Event("loadeddata")); await clip.ready; assert.equal(ready, true);
    clip.dispose();
  });
  await test("independent monitors have independently pausable, bounded streaming decoders", async () => {
    const a = createAsciiClip("torii"), b = createAsciiClip("torii");
    assert.notEqual(a.video, b.video); assert.equal(a.video.src, b.video.src);
    a.video.dispatchEvent(new Event("loadeddata")); b.video.dispatchEvent(new Event("loadeddata"));
    await Promise.all([a.ready, b.ready]);
    a.setPlaying(true); b.setPlaying(true); a.setPlaying(false);
    assert.equal(a.video.paused, true); assert.equal(b.video.paused, false);
    a.dispose(); b.dispose();
  });
  await test("play/pause is idempotent and speed changes do not seek", async () => {
    const clip = createAsciiClip("samurai"), video = clip.video;
    video.dispatchEvent(new Event("loadeddata")); await clip.ready;
    video.currentTime = 7;
    clip.setPlaying(true); clip.setPlaying(true); clip.setSpeed(1.25);
    assert.equal(video.playCalls, 1); assert.equal(video.currentTime, 7); assert.equal(video.playbackRate, 1.25);
    clip.setPlaying(false); clip.setPlaying(false); assert.equal(video.pauseCalls, 1);
    clip.setPlaying(true); assert.equal(video.playCalls, 2);
    clip.dispose();
  });
  await test("decode errors reject readiness and can be retried", async () => {
    const failed = createAsciiClip("long-night"); failed.video.dispatchEvent(new Event("error"));
    await assert.rejects(failed.ready, /decode/); failed.dispose();
    const retry = createAsciiClip("long-night"); retry.video.dispatchEvent(new Event("loadeddata"));
    await retry.ready; retry.dispose();
  });
  await test("disposal before loadeddata cancels readiness and releases the source", async () => {
    const clip = createAsciiClip("arcane"), video = clip.video;
    clip.dispose(); clip.dispose();
    await assert.rejects(clip.ready, { name: "AbortError" });
    assert.equal(video.src, undefined); assert.equal(video.loadCalls, 2); assert.equal(video.pauseCalls, 1);
    video.dispatchEvent(new Event("loadeddata")); clip.setPlaying(true); assert.equal(video.playCalls, 0);
  });
  await test("a pause interrupting a pending play is not a playback failure", async () => {
    const clip = createAsciiClip("torii"), video = clip.video;
    video.dispatchEvent(new Event("loadeddata")); await clip.ready;
    let rejectPlay; video.playResult = new Promise((_resolve, reject) => { rejectPlay = reject; });
    clip.setPlaying(true); clip.setPlaying(false); rejectPlay(new DOMException("interrupted", "AbortError"));
    await flush(); assert.doesNotThrow(() => clip.check()); clip.dispose();
  });
  await test("genuine play and runtime media errors surface to the renderer", async () => {
    for (const kind of ["play", "media"]) {
      const clip = createAsciiClip("samurai"), video = clip.video;
      video.dispatchEvent(new Event("loadeddata")); await clip.ready;
      if (kind === "play") { video.playResult = Promise.reject(new Error("playback denied")); clip.setPlaying(true); await flush(); }
      else video.error = { code: 3 };
      assert.throws(() => clip.check(), /playback/); clip.dispose();
    }
  });
  await test("bundled H.264 clips have the expected durations and color format", async () => {
    let totalBytes = 0;
    const durations = { arcane: 12.03, "long-night": 29.9, torii: 13.37, samurai: 13.93 };
    for (const [scene, duration] of Object.entries(durations)) {
      const path = fileURLToPath(new URL(`../public/wallpapers/${scene}.mp4`, import.meta.url));
      const bytes = (await stat(path)).size; totalBytes += bytes;
      const metadata = JSON.parse(execFileSync(process.env.FFPROBE || "ffprobe", [
        "-v", "error", "-show_entries", "stream=codec_name,codec_type,width,height,pix_fmt,r_frame_rate:format=duration", "-of", "json", path,
      ], { encoding: "utf8", windowsHide: true }));
      assert.equal(metadata.streams.length, 1);
      const video = metadata.streams[0];
      assert.equal(video.codec_name, "h264"); assert.equal(video.codec_type, "video"); assert.equal(video.pix_fmt, "yuv420p");
      assert.equal(video.width, 960); assert.equal(video.height, 540); assert.equal(video.r_frame_rate, "30/1");
      assert.ok(Math.abs(Number(metadata.format.duration) - duration) < 0.08, `${scene}: unexpected duration`);
      assert.ok(bytes < 6 * 1024 * 1024);
    }
    assert.ok(totalBytes < 16 * 1024 * 1024);
    console.log(JSON.stringify({ totalVideoBytes: totalBytes }));
  });
} finally {
  if (previousDocument === undefined) delete globalThis.document;
  else globalThis.document = previousDocument;
}
console.log(`ascii-clips: ${tests} checks passed`);
