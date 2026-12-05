import { useEffect, useRef } from "react";
import { createLandscapeRenderer, type LandscapeRenderer } from "../lib/asciiLandscape";
import type { WallpaperPreset, WallpaperScene } from "../types/winglass";

export interface AsciiLandscapeProps {
  preset: WallpaperPreset;
  fps?: number;
  paused?: boolean;
  className?: string;
  onError?: () => void;
  onReady?: () => void;
  /** Physical desktop pixels, not CSS pixels/DPR (the host may span mixed-DPI screens). */
  physicalSize?: { width: number; height: number };
  /** Acknowledge this layout with a fresh draw, even while the native host is hidden. */
  readinessKey?: number;
  still?: boolean;
}

type Controls = { sync: (repaint?: boolean) => void; resize: () => void };

/** One cached scene, one GPU draw per timed frame, no React animation state. */
export function AsciiLandscape({ preset, fps = 24, paused = false, className, onError, onReady, physicalSize, readinessKey, still = false }: AsciiLandscapeProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const controlsRef = useRef<Controls | null>(null);
  // Survive StrictMode's effect teardown/replay as well as context restoration.
  const readinessRef = useRef<{ ready: boolean; key: number | undefined; scene?: WallpaperScene }>({ ready: false, key: undefined });
  const scene = preset.scene ?? "lakeside";
  // Callback identity (and unrelated settings changes) must not recreate a GL context.
  const current = useRef({ preset, fps, paused, still, onError, onReady, physicalSize, readinessKey });
  current.current = { preset, fps, paused, still, onError, onReady, physicalSize, readinessKey };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let renderer: LandscapeRenderer | null = null;
    let rendererReady = false;
    let disposed = false;
    let failed = false;
    let appliedDesktop: boolean | undefined;
    let offscreen = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let animationSeconds = 0;
    let previousTime: number | null = null;
    let nextTime = 0;
    let appliedPreset = "";
    const presetKey = () => {
      const p = current.current.preset;
      return `${p.scene}/${p.variant}/${p.season}/${p.lighting}/${p.brightness}/${p.speed}/${p.density}/${p.glow}`;
    };
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

    const stop = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      previousTime = null;
      renderer?.setPlaying(false);
    };
    const isCurrentScene = () => !disposed && (current.current.preset.scene ?? "lakeside") === scene;
    const canAnimate = () => isCurrentScene() && !failed && rendererReady && renderer !== null &&
      !current.current.paused && !current.current.still && !document.hidden && !offscreen && !reducedMotion.matches;
    const reportError = () => {
      stop();
      if (failed || !isCurrentScene()) return;
      failed = true;
      current.current.onError?.();
    };
    const needsReady = () => !readinessRef.current.ready || readinessRef.current.scene !== scene ||
      !Object.is(readinessRef.current.key, current.current.readinessKey);
    const applySize = () => {
      if (!renderer) return false;
      const physical = current.current.physicalSize;
      const desktop = physical !== undefined;
      const qualityChanged = desktop !== appliedDesktop;
      renderer.setQuality(desktop ? "desktop" : "preview");
      appliedDesktop = desktop;
      let changed: boolean;
      if (physical !== undefined) changed = renderer.resize(physical.width, physical.height, 1);
      else {
        const rect = canvas.getBoundingClientRect();
        changed = renderer.resize(Math.max(1, rect.width), Math.max(1, rect.height), window.devicePixelRatio || 1);
      }
      return changed || qualityChanged;
    };
    const draw = () => {
      if (!renderer || !rendererReady || !isCurrentScene() || failed) return false;
      try {
        // A timer may run before the layout effect for new props. Never acknowledge
        // a new key using an old buffer/layout, nor rely on visibility to bootstrap.
        if (needsReady()) {
          if (presetKey() !== appliedPreset) {
            renderer.setPreset(current.current.preset);
            appliedPreset = presetKey();
          }
          applySize();
        }
        renderer.draw(animationSeconds);
      } catch {
        reportError();
        return false;
      }
      if (needsReady()) {
        readinessRef.current = { ready: true, key: current.current.readinessKey, scene };
        current.current.onReady?.();
      }
      return true;
    };
    const interval = () => {
      const requested = Number.isFinite(current.current.fps) ? current.current.fps : 24;
      const sourceRate = renderer?.frameRate;
      return 1000 / Math.max(1, Math.min(30, requested, sourceRate ?? 30));
    };
    const tick = () => {
      timer = null;
      if (!canAnimate()) { previousTime = null; return; }
      const now = performance.now();
      if (previousTime !== null) animationSeconds += Math.min((now - previousTime) / 1000, Math.max(0.15, interval() / 1000 * 1.5));
      previousTime = now;
      if (!draw() || !canAnimate()) return;
      nextTime = Math.max(nextTime + interval(), performance.now() + 1);
      timer = setTimeout(tick, Math.max(1, nextTime - performance.now()));
    };
    const schedule = () => {
      if (!canAnimate()) { stop(); return; }
      if (timer !== null) return;
      renderer?.setPlaying(true);
      previousTime = performance.now();
      nextTime = previousTime + interval();
      timer = setTimeout(tick, interval());
    };
    const resize = () => {
      if (!renderer || failed || !isCurrentScene()) return;
      try {
        const changed = applySize();
        if (changed || needsReady()) draw();
      } catch { reportError(); }
    };
    const initialize = () => {
      if (!isCurrentScene()) return;
      failed = false;
      rendererReady = false;
      try {
        renderer = createLandscapeRenderer(canvas, current.current.preset, {
          quality: current.current.physicalSize === undefined ? "preview" : "desktop",
        });
        appliedPreset = presetKey();
        applySize();
      } catch {
        renderer?.dispose();
        renderer = null;
        reportError();
        return;
      }
      const initialized = renderer;
      void initialized.ready.then(() => {
        if (!isCurrentScene() || renderer !== initialized || failed) return;
        rendererReady = true;
        readinessRef.current.ready = false;
        draw();
        schedule();
      }).catch(() => {
        if (isCurrentScene() && renderer === initialized) reportError();
      });
    };
    const sync = (repaint = false) => {
      if (!isCurrentScene() || failed || !renderer) return;
      if (repaint && presetKey() !== appliedPreset) {
        try {
          renderer.setPreset(current.current.preset);
          appliedPreset = presetKey();
        } catch { reportError(); return; }
        draw();
      }
      // Restart only the inexpensive timer when cadence/visibility props change.
      stop();
      schedule();
    };
    controlsRef.current = { sync, resize };
    const onVisibility = () => { if (document.hidden) stop(); else schedule(); };
    const onMotion = () => { if (reducedMotion.matches) stop(); else schedule(); };
    const onContextLost = (event: Event) => {
      event.preventDefault();
      reportError();
      renderer?.dispose();
      renderer = null;
    };
    const onContextRestored = () => {
      renderer?.dispose();
      renderer = null;
      initialize();
    };
    canvas.addEventListener("webglcontextlost", onContextLost);
    canvas.addEventListener("webglcontextrestored", onContextRestored);
    document.addEventListener("visibilitychange", onVisibility);
    reducedMotion.addEventListener("change", onMotion);
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(canvas);
    const intersectionObserver = typeof IntersectionObserver !== "undefined"
      ? new IntersectionObserver(([entry]) => {
        if (!entry) return;
        offscreen = !entry.isIntersecting;
        if (offscreen) stop(); else schedule();
      }, { threshold: 0 }) : null;
    intersectionObserver?.observe(canvas);
    // ResizeObserver handles CSS size; this additionally catches a DPR/monitor change.
    window.addEventListener("resize", resize);
    initialize();
    return () => {
      disposed = true;
      stop();
      controlsRef.current = null;
      resizeObserver.disconnect();
      intersectionObserver?.disconnect();
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("webglcontextrestored", onContextRestored);
      document.removeEventListener("visibilitychange", onVisibility);
      reducedMotion.removeEventListener("change", onMotion);
      window.removeEventListener("resize", resize);
      renderer?.dispose();
      renderer = null;
    };
  }, [scene]);

  useEffect(() => { controlsRef.current?.sync(true); }, [preset.scene, preset.variant, preset.season, preset.lighting, preset.brightness, preset.speed, preset.density, preset.glow]);
  useEffect(() => { controlsRef.current?.resize(); }, [physicalSize?.width, physicalSize?.height, physicalSize !== undefined, readinessKey]);
  useEffect(() => { controlsRef.current?.sync(); }, [fps, paused, still]);

  return <canvas ref={canvasRef} className={className} aria-hidden="true" style={{ display: "block", width: "100%", height: "100%", pointerEvents: "none", background: "#0a2029" }} />;
}
