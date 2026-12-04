import { useCallback, useEffect, useRef, useState } from "react";
import { AsciiLandscape } from "./AsciiLandscape";
import { ipc, on } from "../lib/ipc";
import { DEFAULT_WALLPAPER_SETTINGS } from "../lib/wallpaper";
import type { Settings, WallpaperSnapshot } from "../types/winglass";

export function WallpaperWindow() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [snapshot, setSnapshot] = useState<WallpaperSnapshot | null>(null);
  const [listening, setListening] = useState(false);
  const currentSnapshot = useRef<WallpaperSnapshot | null>(null);
  const painted = useRef({ revision: 0, displays: new Set<string>(), acknowledged: false });
  const mounted = useRef(false);
  const pauseRevision = useRef(0);

  const acceptSnapshot = useCallback((next: WallpaperSnapshot) => {
    if (!mounted.current || next.revision < (currentSnapshot.current?.revision ?? 0)) return;
    if (next.revision !== currentSnapshot.current?.revision) {
      painted.current = { revision: next.revision, displays: new Set(), acknowledged: false };
    }
    currentSnapshot.current = next;
    setSnapshot(next);
  }, []);

  useEffect(() => {
    mounted.current = true;
    document.documentElement.dataset.window = "wallpaper";
    let alive = true;
    let receivedSettings = false;
    let receivedSnapshot = false;
    const cleanups: Array<() => void> = [];
    void (async () => {
      const offSettings = await on("settings:changed", (next) => {
        if (!alive) return;
        receivedSettings = true;
        setSettings(next);
      });
      if (!alive) { offSettings(); return; }
      cleanups.push(offSettings);
      const offState = await on("wallpaper:state", (next) => {
        if (!alive) return;
        pauseRevision.current++;
        receivedSnapshot = true;
        acceptSnapshot(next);
      });
      if (!alive) { offState(); return; }
      cleanups.push(offState);
      setListening(true);
      const [initialSettings, initialSnapshot] = await Promise.all([ipc.getSettings(), ipc.wallpaperSnapshot()]);
      if (!alive) return;
      if (!receivedSettings) setSettings(initialSettings);
      if (!receivedSnapshot || initialSnapshot.revision > (currentSnapshot.current?.revision ?? 0)) acceptSnapshot(initialSnapshot);
    })().catch(() => { if (alive) void ipc.wallpaperFailed().catch(() => undefined); });
    return () => {
      alive = false;
      mounted.current = false;
      cleanups.forEach((off) => off());
    };
  }, [acceptSnapshot]);

  const onReady = useCallback((id: string, revision: number) => {
    const current = currentSnapshot.current;
    const frames = painted.current;
    if (!mounted.current || !current || current.revision !== revision || frames.revision !== revision || frames.acknowledged) return;
    frames.displays.add(id);
    if (!current.displays.every((display) => frames.displays.has(display.id))) return;
    frames.acknowledged = true;
    const pauseAtReady = pauseRevision.current;
    void ipc.wallpaperReady(revision).then((initial) => {
      if (mounted.current && pauseRevision.current === pauseAtReady) acceptSnapshot(initial);
    }).catch(() => { if (mounted.current) void ipc.wallpaperFailed().catch(() => undefined); });
  }, [acceptSnapshot]);
  const onError = useCallback(() => { void ipc.wallpaperFailed().catch(() => undefined); }, []);
  const wallpaper = settings?.wallpaper ?? DEFAULT_WALLPAPER_SETTINGS;

  return (
    <div style={{ position: "fixed", inset: 0, background: "#061719", pointerEvents: "none", overflow: "hidden" }}>
      {settings && listening && snapshot && snapshot.displays.map((display) => (
        <div key={display.id} style={{
          position: "absolute",
          left: `${(display.x - snapshot.x) / snapshot.width * 100}%`,
          top: `${(display.y - snapshot.y) / snapshot.height * 100}%`,
          width: `${display.width / snapshot.width * 100}%`,
          height: `${display.height / snapshot.height * 100}%`,
        }}>
          <AsciiLandscape
            preset={wallpaper.active}
            fps={settings.ecoMode ? 15 : wallpaper.fps}
            paused={display.paused}
            physicalSize={{ width: display.width, height: display.height }}
            readinessKey={snapshot.revision}
            onReady={() => onReady(display.id, snapshot.revision)}
            onError={onError}
          />
        </div>
      ))}
    </div>
  );
}
