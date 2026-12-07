import { Accessibility, Bell, ChevronLeft, ChevronRight, FileText, Folder, FolderDown, House, List, Monitor, Moon, Pin, PinOff, RadioTower, Scan, Search, Settings, Shield, SlidersHorizontal, Volume2, X, type LucideIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { AppIcon } from "./AppIcon";
import { useI18n, type TranslationKey } from "../i18n";
import { errorMessage, ipc, subscribe } from "../lib/ipc";
import { fold } from "../lib/smartSearch";
import type { AppEntry, AppHit, RecentItem } from "../types/winglass";

type Page = "home" | "apps" | "quick";
type Action = () => Promise<unknown>;
type Shortcut = { label: TranslationKey; icon: LucideIcon } & ({ target: string } | { native: string });

const PAGES: { id: Page; label: TranslationKey; icon: LucideIcon }[] = [
  { id: "home", label: "sysmenu.home", icon: House },
  { id: "apps", label: "sysmenu.allApps", icon: List },
  { id: "quick", label: "sysmenu.quickSettings", icon: SlidersHorizontal },
];
const HOME_SHORTCUTS: Shortcut[] = [
  { label: "winx.explorer", icon: Folder, native: "explorer" },
  { label: "sysmenu.documents", icon: FileText, target: "documents" },
  { label: "folders.downloads", icon: FolderDown, target: "downloads" },
  { label: "sysmenu.taskView", icon: List, native: "task-view" },
  { label: "sysmenu.notifications", icon: Bell, native: "notifications" },
];
export const WINDOWS_SHORTCUTS: Shortcut[] = [
  { label: "sysmenu.nightLight", icon: Moon, target: "ms-settings:nightlight" },
  { label: "sysmenu.accessibility", icon: Accessibility, native: "accessibility" },
  { label: "sysmenu.cast", icon: RadioTower, native: "cast" },
  { label: "sysmenu.project", icon: Scan, native: "project" },
  { label: "sysmenu.vpn", icon: Shield, target: "ms-settings:network-vpn" },
  { label: "sysmenu.volumeMixer", icon: Volume2, target: "ms-settings:apps-volume" },
  { label: "sysmenu.display", icon: Monitor, target: "ms-settings:display" },
  { label: "sysmenu.nativeQuick", icon: SlidersHorizontal, native: "quick-settings" },
];
const SETTINGS_SHORTCUTS: Shortcut[] = [
  { label: "sysmenu.windowsSettings", icon: Settings, target: "ms-settings:" },
  { label: "sysmenu.wifi", icon: Settings, target: "ms-settings:network-wifi" },
  { label: "sysmenu.bluetooth", icon: Settings, target: "ms-settings:bluetooth" },
  { label: "sysmenu.airplane", icon: Settings, target: "ms-settings:network-airplanemode" },
  { label: "sysmenu.energySaver", icon: Settings, target: "ms-settings:powersleep" },
];
const WINDOWS_SEARCH: Shortcut = { label: "sysmenu.windowsSearch", icon: Search, native: "search" };
const PAGE_SIZE = 32;
export const shortcutAction = (shortcut: Shortcut) => "native" in shortcut ? ipc.openWinxItem(shortcut.native) : ipc.openTarget(shortcut.target);
const searchable = (text: string) => fold(text).replaceAll("đ", "d");

export function SystemLauncher({ onClose, quick }: { onClose: () => void; quick: ReactNode }) {
  const { t, locale } = useI18n();
  const [page, setPage] = useState<Page>("home");
  const [query, setQuery] = useState("");
  const q = query.trim();
  const [search, setSearch] = useState<{ query: string; apps: AppHit[]; error?: string } | null>(null);
  const [pins, setPins] = useState<AppEntry[] | null>(null);
  const [pinError, setPinError] = useState("");
  const [pinBusy, setPinBusy] = useState(false);
  const pinWrite = useRef(false);
  const [recent, setRecent] = useState<RecentItem[] | null>(null);
  const [installed, setInstalled] = useState<AppHit[] | null>(null);
  const [appsError, setAppsError] = useState("");
  const [directoryPage, setDirectoryPage] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    input.current?.focus({ preventScroll: true });
    void ipc.listApps().then((apps) => { if (live) setPins(apps.filter((app) => app.pinnedPath)); })
      .catch((error) => { if (live) setPinError(errorMessage(error)); });
    void ipc.recentFiles().then((items) => { if (live) setRecent(items); }).catch(() => { if (live) setRecent([]); });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (page !== "apps" || q) return;
    let live = true;
    const load = () => void ipc.listInstalledApps().then((apps) => {
      if (!live) return;
      setInstalled(apps);
      setAppsError("");
    }).catch((error) => { if (live) setAppsError(errorMessage(error)); });
    load();
    const unsubscribe = subscribe("apps-index-updated", load);
    return () => { live = false; unsubscribe(); };
  }, [page, q]);

  useEffect(() => {
    if (!q) return;
    let live = true;
    const timer = window.setTimeout(() => {
      void ipc.searchInstalledApps(q).then((apps) => {
        if (live) setSearch({ query: q, apps });
      }).catch((error) => {
        if (live) setSearch({ query: q, apps: [], error: errorMessage(error) });
      });
    }, 90);
    return () => { live = false; window.clearTimeout(timer); };
  }, [q]);

  useEffect(() => {
    if (body.current) body.current.scrollTop = 0;
  }, [page, q, directoryPage]);

  const sortedApps = useMemo(() => {
    if (!installed) return [];
    const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
    return [...installed].sort((a, b) => collator.compare(a.name, b.name));
  }, [installed, locale]);
  const lastPage = Math.max(0, Math.ceil(sortedApps.length / PAGE_SIZE) - 1);
  const currentPage = Math.min(directoryPage, lastPage);
  const searchResult = search?.query === q ? search : null;
  const words = searchable(q).split(/\s+/);
  const matches = (label: string) => words.every((word) => searchable(label).includes(word));
  const recentHits = q ? recent?.filter((item) => matches(item.name)) ?? [] : [];
  const shortcutHits = q ? [...HOME_SHORTCUTS, ...WINDOWS_SHORTCUTS, ...SETTINGS_SHORTCUTS].filter((shortcut) => matches(t(shortcut.label))) : [];

  const report = (label: string, error: unknown) => void ipc.pushToast({
    id: "system-launcher", kind: "system", title: t("sysmenu.failed", { action: label }), subtitle: errorMessage(error),
  }).catch(() => undefined);
  const run = (label: string, action: Action) => {
    onClose();
    void action().catch((error) => report(label, error));
  };
  const pin = async (hit: AppHit, existing?: AppEntry) => {
    if (pinWrite.current) return;
    pinWrite.current = true;
    setPinBusy(true);
    const label = t(existing ? "apps.unpin" : "apps.pin");
    try {
      if (existing) await ipc.unpinApp(existing.id);
      else await ipc.pinApp(hit.path, hit.name, hit.path);
      setPins((await ipc.listApps()).filter((app) => app.pinnedPath));
      setPinError("");
    } catch (error) {
      report(label, error);
    } finally {
      pinWrite.current = false;
      setPinBusy(false);
    }
  };

  const items = () => Array.from(body.current?.querySelectorAll<HTMLButtonElement>("[data-start-item]") ?? []);
  const navigateItems = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
    const target = event.target as HTMLElement;
    if (target !== input.current && !target.hasAttribute("data-start-item")) return;
    const rows = items();
    if (!rows.length || (!q && page === "quick")) return;
    event.preventDefault();
    const index = rows.indexOf(target as HTMLButtonElement);
    const direction = event.key === "ArrowDown" ? 1 : -1;
    if (index < 0) rows.at(direction === 1 ? 0 : -1)?.focus();
    else if (index + direction < 0) input.current?.focus();
    else rows[index + direction]?.focus();
  };

  const renderShortcut = (shortcut: Shortcut, compact = false) => {
    const label = t(shortcut.label);
    return <button key={shortcut.label} type="button" data-start-item="" title={label} className={compact ? "sm-shortcut lb-row lb-focus" : "sm-row lb-row lb-focus"}
      onClick={() => run(label, () => shortcutAction(shortcut))}>
      <shortcut.icon size={18} aria-hidden="true" />
      <span>{label}</span>
      {!compact && <ChevronRight size={14} className="rtl-flip" aria-hidden="true" />}
    </button>;
  };
  const renderRecent = (item: RecentItem) => <button key={item.path} type="button" data-start-item="" className="sm-row lb-row lb-focus" title={item.path}
    onClick={() => run(item.name, () => ipc.openRecent(item.path))}>
    {item.isDir ? <Folder size={18} aria-hidden="true" /> : <FileText size={18} aria-hidden="true" />}
    <span>{item.name}</span>
  </button>;
  const renderApp = (hit: AppHit) => {
    const path = hit.path.toLowerCase();
    const existing = pins?.find((app) => !app.browserProfile && app.pinnedPath?.toLowerCase() === path);
    const label = t(existing ? "apps.unpin" : "apps.pin");
    return <div className="sm-app-row" key={`${hit.name}\u0000${hit.path}`}>
      <button type="button" data-start-item="" className="sm-row lb-row lb-focus" title={hit.name} onClick={() => run(hit.name, () => ipc.launchApp(hit.path))}>
        <AppIcon iconKey={hit.path} size={23} />
        <span>{hit.name}{hit.folder && <small>{hit.folder}</small>}</span>
      </button>
      <button type="button" className="lb-icon-btn lb-focus sm-pin" title={label} aria-label={`${label} · ${hit.name}`} disabled={pinBusy || !pins}
        onClick={() => void pin(hit, existing)}>
        {existing ? <PinOff size={14} aria-hidden="true" /> : <Pin size={14} aria-hidden="true" />}
      </button>
    </div>;
  };
  const clearSearch = () => { setQuery(""); input.current?.focus(); };
  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && query) {
      event.stopPropagation();
      clearSearch();
    } else if (event.key === "Enter" && q && searchResult) {
      event.preventDefault();
      items().find((row) => row.dataset.fallback === undefined)?.click();
    }
  };

  return <div className="sm-launcher" onKeyDown={navigateItems}>
    <div className="sm-search">
      <Search size={17} aria-hidden="true" />
      <input ref={input} type="text" data-testid="sysmenu-search" aria-label={t("sysmenu.searchPlaceholder")} placeholder={t("sysmenu.searchPlaceholder")}
        value={query} spellCheck={false} onChange={(event) => setQuery(event.target.value)} onKeyDown={onSearchKey} />
      {query && <button type="button" className="lb-icon-btn lb-focus sm-clear" aria-label={t("sysmenu.clearSearch")} onClick={clearSearch}><X size={16} /></button>}
    </div>
    <nav className="sm-nav" aria-label={t("sysmenu.title")}>
      {PAGES.map(({ id, icon: Icon, label }) => <button key={id} type="button" data-testid={`sysmenu-page-${id}`} className="lb-focus" aria-pressed={!q && page === id}
        onClick={() => { setPage(id); setQuery(""); }}>
        <Icon size={16} aria-hidden="true" /><span>{t(label)}</span>
      </button>)}
    </nav>
    <div ref={body} className="sm-body lb-thin-scroll">
      {q ? <>
        <h2>{t("sysmenu.results")}</h2>
        {!searchResult ? <p role="status" className="sm-note">{t("common.loading")}</p> : searchResult.error ? <p role="alert" className="sm-note">{searchResult.error}</p> :
          searchResult.apps.length > 0 ? searchResult.apps.map(renderApp) : !recentHits.length && !shortcutHits.length && <p className="sm-note">{t("search.noResults")}</p>}
        {recentHits.length > 0 && <section><h2>{t("folders.recent")}</h2>{recentHits.map(renderRecent)}</section>}
        {shortcutHits.length > 0 && <section><h2>{t("sysmenu.settings")}</h2>{shortcutHits.map((shortcut) => renderShortcut(shortcut))}</section>}
        <div className="sm-native-search">
          <button type="button" data-start-item="" data-fallback="" className="sm-row lb-row lb-focus" onClick={() => run(t(WINDOWS_SEARCH.label), () => shortcutAction(WINDOWS_SEARCH))}>
            <Search size={17} aria-hidden="true" /><span>{t(WINDOWS_SEARCH.label)}</span><ChevronRight size={14} className="rtl-flip" aria-hidden="true" />
          </button>
        </div>
      </> : page === "apps" ? <>
        {appsError && <p className="sm-note" role="alert">{appsError}</p>}
        {!installed && !appsError && <p className="sm-note" role="status">{t("common.loading")}</p>}
        {installed?.length === 0 && <p className="sm-note">{t("search.noResults")}</p>}
        {sortedApps.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE).map(renderApp)}
      </> : page === "quick" ? quick : <>
        <div className="sm-shortcuts">{HOME_SHORTCUTS.map((shortcut) => renderShortcut(shortcut, true))}</div>
        <section>
          <h2>{t("sysmenu.pinned")}</h2>
          {pinError ? <p className="sm-note" role="alert">{pinError}</p> : !pins ? <p className="sm-note" role="status">{t("common.loading")}</p> : pins.length === 0 ?
            <p className="sm-note">{t("sysmenu.noPins")}</p> :
            <div className="sm-pins">
              {pins.map((app) => <button type="button" key={app.id} data-testid="sysmenu-pin" data-start-item="" className="sm-shortcut lb-row lb-focus" title={app.name}
                onClick={() => run(app.name, () => ipc.launchApp(app.pinnedPath!, app.browserProfile))}>
                <AppIcon iconKey={app.iconKey} size={29} /><span>{app.name}</span>
              </button>)}
            </div>}
        </section>
        <section>
          <div className="sm-heading"><h2>{t("folders.recent")}</h2>
            <button type="button" className="sm-recent-link lb-row lb-focus" onClick={() => run(t("folders.recent"), () => ipc.openTarget("recent"))}>
              {t("sysmenu.openFolder")} <ChevronRight size={13} className="rtl-flip" aria-hidden="true" />
            </button>
          </div>
          {recent?.length ? <div className="sm-recent">{recent.slice(0, 4).map(renderRecent)}</div> :
            <p className="sm-note" role="status">{t(recent ? "recent.empty" : "common.loading")}</p>}
        </section>
      </>}
    </div>
    {!q && page === "apps" && lastPage > 0 && <div className="sm-pagination">
      <button type="button" className="lb-icon-btn lb-focus" aria-label={t("sysmenu.previousPage")} disabled={currentPage === 0} onClick={() => setDirectoryPage(currentPage - 1)}><ChevronLeft className="rtl-flip" size={17} /></button>
      <span aria-live="polite">{(currentPage + 1).toLocaleString(locale)} / {(lastPage + 1).toLocaleString(locale)}</span>
      <button type="button" className="lb-icon-btn lb-focus" aria-label={t("sysmenu.nextPage")} disabled={currentPage === lastPage} onClick={() => setDirectoryPage(currentPage + 1)}><ChevronRight className="rtl-flip" size={17} /></button>
    </div>}
  </div>;
}
