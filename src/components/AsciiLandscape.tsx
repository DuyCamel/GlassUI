import { useEffect, useRef } from "react";
import { createLandscapeRenderer, type LandscapeRenderer } from "../lib/asciiLandscape";
import type { WallpaperPreset } from "../types/winglass";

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

/** One cached seasonal scene, one GPU draw per timed frame, no React animation state. */
export function AsciiLandscape({ preset, fps = 24, paused = false, className, onError, onReady, physicalSize, readinessKey, still = false }: AsciiLandscapeProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const controlsRef = useRef<Controls | null>(null);
  // Survive StrictMode's effect teardown/replay as well as context restoration.
  const readinessRef = useRef<{ ready: boolean; key: number | undefined }>({ ready: false, key: undefined });
  // Callback identity (and unrelated settings changes) must not recreate a GL context.
  const current = useRef({ preset, fps, paused, still, onError, onReady, physicalSize, readinessKey });
  current.current = { preset, fps, paused, still, onError, onReady, physicalSize, readinessKey };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let renderer: LandscapeRenderer | null = null;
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
      return `${p.season}/${p.speed}/${p.density}/${p.glow}`;
    };
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

    const stop = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      previousTime = null;
    };
    const canAnimate = () => !disposed && !failed && renderer !== null &&
      !current.current.paused && !current.current.still && !document.hidden && !offscreen && !reducedMotion.matches;
    const reportError = () => {
      stop();
      if (failed || disposed) return;
      failed = true;
      current.current.onError?.();
    };
    const needsReady = () => !readinessRef.current.ready || !Object.is(readinessRef.current.key, current.current.readinessKey);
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
      if (!renderer || disposed || failed) return false;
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
        readinessRef.current = { ready: true, key: current.current.readinessKey };
        current.current.onReady?.();
      }
      return true;
    };
    const interval = () => 1000 / Math.max(1, Math.min(30, Number.isFinite(current.current.fps) ? current.current.fps : 24));
    const tick = () => {
      timer = null;
      if (!canAnimate()) { previousTime = null; return; }
      const now = performance.now();
      if (previousTime !== null) animationSeconds += Math.min((now - previousTime) / 1000, 0.15);
      previousTime = now;
      if (!draw() || !canAnimate()) return;
      nextTime = Math.max(nextTime + interval(), performance.now() + 1);
      timer = setTimeout(tick, Math.max(1, nextTime - performance.now()));
    };
    const schedule = () => {
      if (!canAnimate()) { stop(); return; }
      if (timer !== null) return;
      previousTime = performance.now();
      nextTime = previousTime + interval();
      timer = setTimeout(tick, interval());
    };
    const resize = () => {
      if (!renderer || failed || disposed) return;
      try {
        const changed = applySize();
        if (changed || needsReady()) draw();
      } catch { reportError(); }
    };
    const initialize = () => {
      if (disposed) return;
      try {
        renderer = createLandscapeRenderer(canvas, current.current.preset, {
          quality: current.current.physicalSize === undefined ? "preview" : "desktop",
        });
        appliedPreset = presetKey();
        failed = false;
        applySize();
      } catch { reportError(); return; }
      draw();
      schedule();
    };
    const sync = (repaint = false) => {
      if (disposed || failed || !renderer) return;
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
  }, []);

  useEffect(() => { controlsRef.current?.sync(true); }, [preset.season, preset.speed, preset.density, preset.glow]);
  useEffect(() => { controlsRef.current?.resize(); }, [physicalSize?.width, physicalSize?.height, physicalSize !== undefined, readinessKey]);
  useEffect(() => { controlsRef.current?.sync(); }, [fps, paused, still]);

  return <canvas ref={canvasRef} className={className} aria-hidden="true" style={{ display: "block", width: "100%", height: "100%", pointerEvents: "none", background: "#0a2029" }} />;
}
