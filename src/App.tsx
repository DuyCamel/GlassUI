// Window router: ?window=dock | toast | picker | settings | setup
// `dock` lives for the whole session; `toast` (first toast .. last fade), `picker`, `settings` and `setup` are created on demand
// by the backend and destroyed when closed (see window_manager::open_modal).

import { lazy, Suspense, useEffect } from "react";
import { AutomationEngine } from "./engine/AutomationEngine";
import { getHub, setHub, startHub, useHub } from "./engine/DataHub";
import { applyTheme } from "./engine/ThemeEngine";
import { I18nProvider, normalizeLang } from "./i18n";
import { isMiniPlayerDetached, MiniPlayer } from "./widgets/MediaController";
import { useSettings } from "./lib/hooks";
import { broadcast, ipc, on, subscribe } from "./lib/ipc";
import type { TaskbarAppearance } from "./types/winglass";

// One chunk per window: each WebView2 renderer parses and keeps only the code it shows (the toast
// window no longer carries Settings, the widget registry or the motion studio).
const DockContainer = lazy(() => import("./components/DockContainer").then((m) => ({ default: m.DockContainer })));
const MotionVideoStudio = lazy(() => import("./components/MotionVideoStudio").then((m) => ({ default: m.MotionVideoStudio })));
const SettingsModal = lazy(() => import("./components/SettingsModal").then((m) => ({ default: m.SettingsModal })));
const SetupWizard = lazy(() => import("./components/SetupWizard").then((m) => ({ default: m.SetupWizard })));
const ToastOverlay = lazy(() => import("./components/ToastOverlay").then((m) => ({ default: m.ToastOverlay })));
const WidgetPickerModal = lazy(() => import("./components/WidgetPickerModal").then((m) => ({ default: m.WidgetPickerModal })));

export type WindowKind = "dock" | "toast" | "picker" | "settings" | "setup" | "mini-player" | "motion";

export function currentWindow(): WindowKind {
  const w = new URLSearchParams(window.location.search).get("window");
  if (w?.startsWith("motio")) return "motion";
  if (w === "toast" || w === "picker" || w === "settings" || w === "setup" || w === "mini-player" || w === "motion") return w;
  const isTauri = typeof window !== "undefined" && ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);
  if (!isTauri && w !== "dock") return "motion";
  return "dock";
}

/** One listener per window, including on-demand windows. No registry queries or polling in JS. */
export function startTaskbarAppearanceSync(): () => void {
  // The browser preview keeps manual themes and never attempts native IPC.
  if (!("__TAURI_INTERNALS__" in window || "__TAURI__" in window)) return () => {};
  let alive = true;
  let unlisten: (() => void) | null = null;
  const accept = (appearance: TaskbarAppearance) => {
    if (!alive) return;
    // Read the live hub, not the render closure: a newer event can beat the cached getter.
    const current = getHub().taskbarAppearance;
    if (current && appearance.revision <= current.revision) return;
    setHub({ taskbarAppearance: appearance });
  };
  void (async () => {
    try {
      // Register first so a change between registration and the getter cannot be lost.
      const off = await on("taskbar:appearance-changed", accept);
      if (!alive) {
        off();
        return;
      }
      unlisten = off;
      accept(await ipc.getTaskbarAppearance());
    } catch {
      // Browser/older backend fallback; a working event listener remains active if the getter fails.
    }
  })();
  return () => {
    alive = false;
    unlisten?.();
    unlisten = null;
  };
}

function useThemeSync(): void {
  const settings = useSettings();
  const appearance = useHub((s) => s.taskbarAppearance);
  useEffect(startTaskbarAppearanceSync, []);
  useEffect(() => {
    if (settings || appearance) applyTheme(settings?.theme ?? "liquid-glass", settings?.size ?? "medium", settings?.accent ?? "#0a84ff", appearance);
  }, [settings?.theme, settings?.size, settings?.accent, appearance]);
  useEffect(() => {
    // « Mode économie »: CSS holds looping decorations still (index.css `html[data-eco]`).
    if (settings) document.documentElement.dataset.eco = String(settings.ecoMode);
  }, [settings?.ecoMode]);
}

function DockWindow() {
  // First launch: the Setup Wizard opens once settings say it was never finished.
  const needsSetup = useSettings()?.hasCompletedSetup === false;
  useEffect(() => {
    if (needsSetup) void ipc.openWindow("setup").catch(() => undefined);
  }, [needsSetup]);
  // The music player was left detached last session: bring its floating window back.
  useEffect(() => {
    if (isMiniPlayerDetached()) void ipc.openWindow("mini-player").catch(() => undefined);
  }, []);
  useEffect(() => {
    const stopHub = startHub({ calendarTicks: true });
    const stopEngine = AutomationEngine.start();
    const offTest = subscribe("automation:test", ({ rule }) => {
      const result = AutomationEngine.test(rule);
      void broadcast("automation:test-result", { rule, ...result });
    });
    const offReset = subscribe("automation:reset", () => AutomationEngine.resetHistory());
    return () => {
      offTest();
      offReset();
      stopEngine();
      stopHub();
    };
  }, []);
  return <DockContainer />;
}

function PlainWindow(props: { children: React.ReactNode }) {
  useEffect(() => startHub(), []);
  return <>{props.children}</>;
}

function WindowContent({ kind }: { kind: WindowKind }) {
  switch (kind) {
    case "toast":
      return (
        <PlainWindow>
          <ToastOverlay />
        </PlainWindow>
      );
    case "picker":
      return (
        <PlainWindow>
          <WidgetPickerModal />
        </PlainWindow>
      );
    case "settings":
      return (
        <PlainWindow>
          <SettingsModal />
        </PlainWindow>
      );
    case "setup":
      return (
        <PlainWindow>
          <SetupWizard />
        </PlainWindow>
      );
    case "mini-player":
      return (
        <PlainWindow>
          <MiniPlayer />
        </PlainWindow>
      );
    case "motion":
      return <MotionVideoStudio />;
    default:
      return <DockWindow />;
  }
}

export default function App() {
  useThemeSync();
  const settings = useSettings();
  const kind = currentWindow();
  useEffect(() => {
    document.documentElement.dataset.window = kind;
    // The backend keeps dock/toast hidden until the page is up (a cold WebView2 at boot would show
    // opaque rectangles). Not rAF: a hidden webview never draws a frame.
    if (kind === "dock" || kind === "toast") void ipc.overlayReady().catch(() => {});
    // Native context menu would look foreign in every winglass window.
    const block = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest("input, textarea")) e.preventDefault();
    };
    window.addEventListener("contextmenu", block);
    return () => window.removeEventListener("contextmenu", block);
  }, [kind]);

  // French until settings arrive (it is the first-launch default); switches live afterwards.
  return (
    <I18nProvider lang={normalizeLang(settings?.language)}>
      <Suspense fallback={null}>
        <WindowContent kind={kind} />
      </Suspense>
    </I18nProvider>
  );
}
