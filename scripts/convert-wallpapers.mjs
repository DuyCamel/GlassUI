import { execFile } from "node:child_process";
import { mkdir, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = resolve(process.argv[2] ?? resolve(ROOT, "video_to_ascii"));
const OUTPUT = resolve(ROOT, "public", "wallpapers");
const WIDTH = 960, HEIGHT = 540, FPS = 30;
const SOURCES = {
  arcane: "UkdSNJ7r2f-2Prob4.mp4",
  "long-night": "ulxbBcyg31jOYym_Its Been A Long Night_2_prob4.mp4",
  torii: "upWZW0CflcEAHJe_Full-Moon-Torii-4K_2_prob4.mp4",
  samurai: "UxnJFMgFrG80H6u_Samurai Ocean Waves 4K_2_124659.mp4",
};
const run = promisify(execFile);
const FFMPEG = process.env.FFMPEG || "ffmpeg";
const FFPROBE = process.env.FFPROBE || "ffprobe";
const options = { cwd: ROOT, windowsHide: true, shell: false, maxBuffer: 1024 * 1024 };

if (SOURCE === ROOT || SOURCE === OUTPUT) throw new Error("Use a separate source-media directory");
for (const path of [ROOT, SOURCE, dirname(OUTPUT)]) {
  if (!(await stat(path)).isDirectory()) throw new Error(`Not a directory: ${path}`);
}
await mkdir(OUTPUT, { recursive: true });

let totalBytes = 0;
const scenes = process.argv.slice(3);
for (const scene of scenes.length ? scenes : Object.keys(SOURCES)) {
  if (!Object.hasOwn(SOURCES, scene)) throw new Error(`Unknown wallpaper scene: ${scene}`);
  const filename = SOURCES[scene];
  const input = resolve(SOURCE, filename);
  const { stdout } = await run(FFPROBE, [
    "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "json", input,
  ], options);
  const metadata = JSON.parse(stdout);
  const duration = Number(metadata.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0 || !metadata.streams?.[0]?.width) throw new Error(`Invalid video metadata: ${scene}`);
  const output = resolve(OUTPUT, `${scene}.mp4`);
  await run(FFMPEG, [
    "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-threads", "2", "-filter_threads", "1",
    "-i", input, "-map", "0:v:0", "-an", "-sn", "-dn", "-map_metadata", "-1",
    "-vf", `fps=${FPS},scale=${WIDTH}:${HEIGHT}:flags=lanczos,setsar=1`,
    "-c:v", "libx264", "-preset", "slow", "-crf", "20", "-pix_fmt", "yuv420p",
    "-threads", "2", "-movflags", "+faststart", output,
  ], options);
  const bytes = (await stat(output)).size;
  totalBytes += bytes;
  console.log(JSON.stringify({ scene, width: WIDTH, height: HEIGHT, fps: FPS, seconds: duration, bytes }));
}
console.log(JSON.stringify({ totalBundledBytes: totalBytes }));
