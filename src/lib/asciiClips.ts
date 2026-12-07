import type { WallpaperScene } from "../types/winglass";

type ClipScene = Extract<WallpaperScene, "arcane" | "long-night" | "torii" | "samurai">;
const CLIP_PATHS: Record<ClipScene, string> = {
  arcane: "/wallpapers/arcane.mp4",
  "long-night": "/wallpapers/long-night.mp4",
  torii: "/wallpapers/torii.mp4",
  samurai: "/wallpapers/samurai.mp4",
};

export function createAsciiClip(scene: ClipScene) {
  if (!Object.hasOwn(CLIP_PATHS, scene)) throw new Error("Unknown ASCII wallpaper scene");
  const video = document.createElement("video");
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  video.preload = "auto";
  let disposed = false;
  let failure: unknown;
  let generation = 0;
  let cancel: () => void;
  const ready = new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      video.removeEventListener("loadeddata", loaded);
      video.removeEventListener("error", failed);
    };
    const loaded = () => { cleanup(); resolve(); };
    const failed = () => { cleanup(); reject(new Error("Could not decode ASCII wallpaper video")); };
    cancel = () => { cleanup(); reject(new DOMException("Wallpaper disposed", "AbortError")); };
    video.addEventListener("loadeddata", loaded, { once: true });
    video.addEventListener("error", failed, { once: true });
  });
  // Disposal can precede the renderer attaching its readiness handler.
  void ready.catch(() => {});
  video.src = CLIP_PATHS[scene];
  video.load();
  return {
    video,
    ready,
    check() { if (failure || video.error) throw failure ?? new Error("ASCII wallpaper playback failed"); },
    setSpeed(speed: number) { video.playbackRate = speed; },
    setPlaying(playing: boolean) {
      if (disposed || playing === !video.paused) return;
      const current = ++generation;
      if (playing) void video.play().catch((error: unknown) => {
        if (!disposed && generation === current) failure = error;
      });
      else video.pause();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      generation++;
      cancel();
      video.pause();
      video.removeAttribute("src");
      video.load();
    },
  };
}
