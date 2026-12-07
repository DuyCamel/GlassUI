// One live preview, static scene thumbnails, and an explicitly applied desktop draft.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Battery, Check, Download, Image, Leaf, LoaderCircle, Pause, Play, RotateCcw, Save, SlidersHorizontal, Trash2, Upload } from "lucide-react";
import { getHub, setHub, useHub } from "../engine/DataHub";
import { useI18n, type TranslationKey } from "../i18n";
import { errorMessage, ipc } from "../lib/ipc";
import { BUILTIN_WALLPAPERS, MAX_WALLPAPER_FILE_BYTES, MAX_WALLPAPER_PRESETS, WALLPAPER_FILE_SUFFIX, WALLPAPER_FILE_SUFFIXES, WALLPAPER_LIGHTING, WALLPAPER_SEASONS, isWallpaperFileName, normalizeWallpaperSettings, parseWallpaper, wallpaperFile } from "../lib/wallpaper";
import { wallpaperStyles } from "../lib/wallpaperStyles";
import type { Settings, WallpaperLighting, WallpaperPreset, WallpaperScene, WallpaperSeason, WallpaperSettings, WallpaperVariant } from "../types/winglass";
import { AsciiLandscape } from "./AsciiLandscape";
import { LiquidGlassToggle } from "./LiquidGlassToggle";
import "./WallpaperTab.css";

// Also serializes writes if a person leaves this tab and returns before an IPC request finishes.
let wallpaperWrites: Promise<void> = Promise.resolve();
function commitWallpaper(mutate: (current: WallpaperSettings) => WallpaperSettings, applyWallpaper = false): Promise<Settings> {
  const write = wallpaperWrites.then(async () => {
    // Do not capture the Settings prop, or use the optimistic shared patchSettings helper.
    const current = getHub().settings ?? await ipc.getSettings();
    const wallpaper = mutate(normalizeWallpaperSettings(structuredClone(current.wallpaper)));
    const saved = await ipc.updateSettings({ ...current, wallpaper }, applyWallpaper);
    setHub({ settings: saved });
    return saved;
  });
  wallpaperWrites = write.then(() => undefined, () => undefined);
  return write;
}

class WallpaperInputError extends Error {
  constructor(readonly key: TranslationKey) { super(key); }
}

type Feedback = { key: TranslationKey; error?: boolean; params?: { error: string } };
const cleanName = (name: string) => name.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 60);

/** The library never allocates extra canvases or animation loops. */
function SceneThumbnail({ preset, className = "" }: { preset: WallpaperPreset; className?: string }) {
  return (
    <span className={`wp-thumb ${className}`} data-season={preset.season} data-scene={preset.scene} aria-hidden="true">
      {preset.scene === "lakeside" ? <>
        <span className="wp-thumb-sun" />
        <span className="wp-thumb-mountains" />
        <span className="wp-thumb-water" />
        <span className="wp-thumb-shore" />
        <span className="wp-thumb-tree" />
      </> : <img src={`/wallpapers/${preset.scene}-${preset.variant}.webp`} alt="" loading="lazy" decoding="async" />}
    </span>
  );
}

function WallpaperSlider({ label, value, min, max, step, format, onChange }: {
  label: string; value: number; min: number; max: number; step: number;
  format: (value: number) => string; onChange: (value: number) => void;
}) {
  return (
    <label className="wp-slider" data-setting={label}>
      <span className="wp-slider-heading"><span>{label}</span><span className="wp-value">{format(value)}</span></span>
      <input type="range" min={min} max={max} step={step} value={value} aria-label={label} aria-valuetext={format(value)} onChange={(event) => onChange(Number(event.target.value))} />
    </label>
  );
}

export function WallpaperTab({ s }: { s: Settings }) {
  const { t, locale } = useI18n();
  const actual = useMemo(() => normalizeWallpaperSettings(s.wallpaper), [s.wallpaper]);
  const [draft, setDraft] = useState<WallpaperPreset>(() => ({ ...actual.active }));
  const [fps, setFps] = useState<WallpaperSettings["fps"]>(actual.fps);
  const [pauseOnBattery, setPauseOnBattery] = useState(actual.pauseOnBattery);
  const [name, setName] = useState(actual.active.name);
  const [selectedSavedId, setSelectedSavedId] = useState<string | null>(() => actual.saved.some((p) => p.id === actual.active.id) ? actual.active.id : null);
  const [paused, setPaused] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [ready, setReady] = useState(false);
  const [previewRevision, setPreviewRevision] = useState(0);
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [rendererError, setRendererError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const busyRef = useRef(false);
  const mounted = useRef(true);
  const fileRef = useRef<HTMLInputElement>(null);
  const battery = useHub((hub) => hub.telemetry.at(-1));
  const batteryPaused = pauseOnBattery && Boolean(battery?.hasBattery && !battery.charging);
  const selectedSaved = actual.saved.find((preset) => preset.id === selectedSavedId);
  const seasonName = (season: WallpaperSeason) => t(`wallpaper.season.${season}`);
  const sceneName = (scene: WallpaperScene) => t(`wallpaper.scene.${scene}`);
  const lightingName = (lighting: WallpaperLighting) => t(`wallpaper.lighting.${lighting}`);
  const variantName = (variant: WallpaperVariant) => t(`wallpaper.variant.${variant}`);
  const variationName = (preset: WallpaperPreset) => preset.scene === "lakeside" ? seasonName(preset.season) : variantName(preset.variant);
  const presetName = (preset: WallpaperPreset) => preset.name || sceneName(preset.scene);
  const number = (value: number) => value.toLocaleString(locale, { maximumFractionDigits: 2 });
  const percent = (value: number) => value.toLocaleString(locale, { style: "percent", maximumFractionDigits: 0 });
  const handleReady = useCallback(() => { setReady(true); setRendererError(false); }, []);
  const handleError = useCallback(() => { setReady(false); setRendererError(true); }, []);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const perform = async (operation: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      await operation();
    } catch (error) {
      if (mounted.current) {
        setFeedback(error instanceof WallpaperInputError
          ? { key: error.key, error: true }
          : { key: "wallpaper.failed", params: { error: errorMessage(error) }, error: true });
      }
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const choose = (preset: WallpaperPreset, saved: boolean) => {
    if (rendererError) setPreviewAttempt((value) => value + 1);
    setReady(false);
    setRendererError(false);
    setPreviewRevision((value) => value + 1);
    setDraft({ ...preset });
    setName(preset.name || sceneName(preset.scene));
    setSelectedSavedId(saved ? preset.id : null);
    setFeedback(null);
  };

  const apply = () => perform(async () => {
    if (!ready || rendererError) throw new WallpaperInputError("wallpaper.unsupported");
    const active = { ...draft, name: cleanName(name) };
    await commitWallpaper((current) => ({ ...current, enabled: true, active, fps, pauseOnBattery }), true);
    if (mounted.current) setFeedback({ key: "wallpaper.appliedMessage" });
  });

  const disable = () => perform(async () => {
    await commitWallpaper((current) => ({ ...current, enabled: false }));
    if (mounted.current) setFeedback({ key: "wallpaper.disabledMessage" });
  });

  const save = () => perform(async () => {
    const savedName = cleanName(name);
    if (!savedName) throw new WallpaperInputError("wallpaper.nameRequired");
    const preset = { ...draft, id: `saved-${crypto.randomUUID()}`, name: savedName };
    await commitWallpaper((current) => {
      if (current.saved.length >= MAX_WALLPAPER_PRESETS) throw new WallpaperInputError("wallpaper.limit");
      return { ...current, saved: [...current.saved, preset] };
    });
    if (mounted.current) {
      setDraft(preset);
      setName(savedName);
      setSelectedSavedId(preset.id);
      setFeedback({ key: "wallpaper.savedMessage" });
    }
  });

  const remove = () => perform(async () => {
    if (!selectedSaved) return;
    await commitWallpaper((current) => ({ ...current, saved: current.saved.filter((preset) => preset.id !== selectedSaved.id) }));
    if (mounted.current) setSelectedSavedId(null);
  });

  const importFile = (file: File) => perform(async () => {
    if (file.size > MAX_WALLPAPER_FILE_BYTES) throw new WallpaperInputError("wallpaper.tooLarge");
    if (!isWallpaperFileName(file.name)) throw new WallpaperInputError("wallpaper.invalidFile");
    let imported: WallpaperPreset;
    try { imported = parseWallpaper(await file.text()); }
    catch (error) { throw new WallpaperInputError(errorMessage(error) === "size" ? "wallpaper.tooLarge" : "wallpaper.invalidFile"); }
    // Import is a draft, never an implicit save or desktop activation.
    if (mounted.current) choose(imported, false);
  });

  const exportSelected = () => perform(async () => {
    if (!selectedSaved) return;
    const blob = new Blob([wallpaperFile(selectedSaved)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${selectedSaved.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").slice(0, 60) || selectedSaved.season}${WALLPAPER_FILE_SUFFIX}`;
    document.body.append(link);
    try { link.click(); }
    finally { link.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
  });

  // AsciiLandscape itself suspends hidden/offscreen previews without React rerenders.
  const isPreviewPaused = paused || batteryPaused;
  return (
    <div className="wp-tab" data-testid="wallpaper-tab">
      <section className="lgs-glass wp-hero" data-setting={t("wallpaper.title")}>
        <div className="wp-heading">
          <div className="wp-heading-copy">
            <h3>{t("wallpaper.title")}</h3>
            <p>{t("wallpaper.subtitle")}</p>
          </div>
          <span className="wp-status" data-enabled={actual.enabled} data-testid="wallpaper-status"><span aria-hidden="true" />{t(actual.enabled ? "wallpaper.enabled" : "wallpaper.disabled")}</span>
        </div>
        <figure className="wp-preview" aria-label={t("wallpaper.preview")}>
          <SceneThumbnail preset={draft} className="wp-preview-fallback" />
          <AsciiLandscape key={previewAttempt} preset={draft} fps={s.ecoMode ? 15 : fps} paused={isPreviewPaused} readinessKey={previewRevision} className="wp-scene" onReady={handleReady} onError={handleError} />
          <div className="wp-preview-badges" aria-hidden="true"><span>ASCII</span><span>{draft.scene === "lakeside" ? lightingName(draft.lighting) : variantName(draft.variant)}</span></div>
          <figcaption className="wp-preview-caption"><span>{sceneName(draft.scene)}</span><span>{cleanName(name) || sceneName(draft.scene)}</span></figcaption>
          <button type="button" className="wp-preview-toggle lb-focus" disabled={rendererError || busy} aria-label={t(paused ? "wallpaper.play" : "wallpaper.pause")} title={t(paused ? "wallpaper.play" : "wallpaper.pause")} aria-pressed={!paused} onClick={() => setPaused((value) => !value)}>
            {paused ? <Play size={15} fill="currentColor" /> : <Pause size={15} fill="currentColor" />}
          </button>
          {!ready && !rendererError && <div className="wp-preview-loading" role="status"><LoaderCircle size={16} className="animate-spin" aria-hidden="true" />{t("wallpaper.loading")}</div>}
          {rendererError && <div className="wp-preview-error" role="status">{t("wallpaper.unsupported")}</div>}
        </figure>
        <div className="wp-apply-row" data-setting={t("wallpaper.apply")}>
          <div className="wp-efficiency"><Leaf size={15} aria-hidden="true" /><div><strong>{t("wallpaper.efficiency")}</strong><span>{t("wallpaper.efficiencyHint")}</span></div></div>
          <div className="wp-actions">
            {actual.enabled && <button type="button" className="lgs-btn wp-button lb-focus" data-testid="wallpaper-disable" disabled={busy} onClick={() => void disable()}><RotateCcw size={13} aria-hidden="true" />{t("wallpaper.disable")}</button>}
            <button type="button" className="lgs-primary wp-button lb-focus" data-testid="wallpaper-apply" disabled={busy || !ready || rendererError} onClick={() => void apply()}><Check size={14} aria-hidden="true" />{t("wallpaper.apply")}</button>
          </div>
        </div>
      </section>

      <div className="wp-feedback" role="status" aria-live="polite" aria-atomic="true" data-error={feedback?.error || undefined}>
        {busy ? <><LoaderCircle size={13} className="animate-spin" aria-hidden="true" />{t("wallpaper.saving")}</> : feedback ? t(feedback.key, feedback.params) : null}
      </div>

      <fieldset className="wp-fields" disabled={busy} aria-busy={busy}>
        <section className="lgs-glass wp-panel" data-setting={t("wallpaper.library")}>
          <div className="wp-panel-heading"><h3><Image size={15} aria-hidden="true" />{t("wallpaper.library")}</h3></div>
          <div className="wp-seasons">
            {BUILTIN_WALLPAPERS.map((preset) => {
              const selected = draft.scene === preset.scene && !selectedSavedId;
              return (
                <button type="button" key={preset.scene} className="wp-preset lb-focus" aria-pressed={selected} data-testid={`wallpaper-preset-${preset.scene}`} data-setting={sceneName(preset.scene)} onClick={() => choose(preset, false)}>
                  <SceneThumbnail preset={preset} />
                  <span className="wp-preset-label"><span>{sceneName(preset.scene)}</span>{selected && <Check size={12} aria-hidden="true" />}</span>
                </button>
              );
            })}
          </div>
        </section>

        <div className="wp-lower-grid">
          <section className="lgs-glass wp-panel" data-setting={t("wallpaper.customize")}>
            <div className="wp-panel-heading"><h3><SlidersHorizontal size={15} aria-hidden="true" />{t("wallpaper.customize")}</h3><span className="wp-subtle">{t("wallpaper.preview")}</span></div>
            {draft.scene === "lakeside" ? <div className="wp-moods" data-setting={t("wallpaper.lighting")}>
              <span id="wallpaper-lighting-label">{t("wallpaper.lighting")}</span>
              <div className="wp-choice-grid" role="group" aria-labelledby="wallpaper-lighting-label">
                {WALLPAPER_LIGHTING.map((lighting) => <button type="button" key={lighting} className="wp-choice lb-focus" data-lighting={lighting} data-testid={`wallpaper-lighting-${lighting}`} aria-pressed={draft.lighting === lighting} onClick={() => setDraft((current) => ({ ...current, lighting }))}><span aria-hidden="true" />{lightingName(lighting)}</button>)}
              </div>
            </div> : <div className="wp-moods" data-setting={t("wallpaper.variants")}>
              <span id="wallpaper-variants-label">{t("wallpaper.variants")}</span>
              <p className="wp-variants-hint" id="wallpaper-variants-hint">{t("wallpaper.variantsHint")}</p>
              <div className="wp-variant-grid" role="group" aria-labelledby="wallpaper-variants-label" aria-describedby="wallpaper-variants-hint">
                {wallpaperStyles(draft.scene).map((style) => <button type="button" key={style.id} className="wp-variant lb-focus" data-testid={`wallpaper-variant-${style.id}`} aria-pressed={draft.variant === style.id} onClick={() => setDraft((current) => ({ ...current, variant: style.id }))}>
                  <span className="wp-variant-colors" aria-hidden="true">{[...style.tones.slice(0, 4), style.accent].map((color, index) => <span key={index} style={{ backgroundColor: color }} />)}</span>
                  <span className="wp-variant-name">{variantName(style.id)}{draft.variant === style.id && <Check size={12} aria-hidden="true" />}</span>
                </button>)}
              </div>
            </div>}
            {draft.scene === "lakeside" && <div className="wp-moods" data-setting={t("wallpaper.season")}>
              <span id="wallpaper-season-label">{t("wallpaper.season")}</span>
              <div className="wp-season-options" role="group" aria-labelledby="wallpaper-season-label">
                {WALLPAPER_SEASONS.map((season) => <button type="button" key={season} className="wp-choice lb-focus" data-testid={`wallpaper-season-${season}`} aria-pressed={draft.season === season} onClick={() => setDraft((current) => ({ ...current, season }))}>{seasonName(season)}</button>)}
              </div>
            </div>}
            <div className="wp-sliders">
              <WallpaperSlider label={t("wallpaper.brightness")} min={0.5} max={1.5} step={0.05} value={draft.brightness} format={percent} onChange={(brightness) => setDraft((current) => ({ ...current, brightness }))} />
              <WallpaperSlider label={t("wallpaper.speed")} min={0.25} max={1.5} step={0.05} value={draft.speed} format={(value) => `${number(value)}×`} onChange={(speed) => setDraft((current) => ({ ...current, speed }))} />
              <WallpaperSlider label={t("wallpaper.density")} min={0.75} max={1.5} step={0.05} value={draft.density} format={percent} onChange={(density) => setDraft((current) => ({ ...current, density }))} />
              <WallpaperSlider label={t("wallpaper.glow")} min={0} max={1} step={0.05} value={draft.glow} format={percent} onChange={(glow) => setDraft((current) => ({ ...current, glow }))} />
            </div>
            <div className="wp-option" data-setting={t("wallpaper.fps")}>
              <div className="wp-option-copy"><label id="wallpaper-fps-label">{t("wallpaper.fps")}</label><span id="wallpaper-fps-hint">{t("wallpaper.fpsHint")}</span></div>
              <div className="lgs-seg wp-fps" role="group" aria-labelledby="wallpaper-fps-label" aria-describedby="wallpaper-fps-hint">
                {([15, 24, 30] as const).map((value) => <button type="button" key={value} className="lb-focus" aria-pressed={fps === value} data-testid={`wallpaper-fps-${value}`} onClick={() => setFps(value)}>{value}</button>)}
              </div>
            </div>
            <div className="wp-option" data-setting={t("wallpaper.battery")}>
              <div className="wp-option-copy"><span><Battery size={13} aria-hidden="true" />{t("wallpaper.battery")}</span><span>{t("wallpaper.batteryHint")}</span></div>
              <LiquidGlassToggle variant="gel" checked={pauseOnBattery} disabled={busy} label={t("wallpaper.battery")} onChange={setPauseOnBattery} />
            </div>
          </section>

          <section className="lgs-glass wp-panel" data-setting={t("wallpaper.saved")}>
            <div className="wp-panel-heading"><h3><Save size={15} aria-hidden="true" />{t("wallpaper.saved")}</h3><span className="wp-subtle wp-count" aria-hidden="true">{actual.saved.length} / {MAX_WALLPAPER_PRESETS}</span></div>
            <div className="wp-save" data-setting={t("wallpaper.name")}>
              <label htmlFor="wallpaper-name">{t("wallpaper.name")}</label>
              <div className="wp-save-row">
                <input id="wallpaper-name" className="lb-focus" value={name} maxLength={60} placeholder={t("wallpaper.name")} autoComplete="off" onChange={(event) => setName(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void save(); } }} />
                <button type="button" className="lgs-btn wp-button lb-focus" data-testid="wallpaper-save" disabled={actual.saved.length >= MAX_WALLPAPER_PRESETS || !cleanName(name)} onClick={() => void save()}>{t("wallpaper.save")}</button>
              </div>
              {actual.saved.length >= MAX_WALLPAPER_PRESETS && <span className="wp-subtle">{t("wallpaper.limit")}</span>}
            </div>
            {actual.saved.length === 0 ? <div className="wp-empty"><Image size={24} strokeWidth={1.25} aria-hidden="true" /><p>{t("wallpaper.empty")}</p></div> : (
              <div className="wp-saved-list lb-thin-scroll" aria-label={t("wallpaper.saved")}>
                {actual.saved.map((preset) => <button type="button" key={preset.id} className="wp-saved-preset lb-focus" aria-pressed={selectedSavedId === preset.id} onClick={() => choose(preset, true)}><SceneThumbnail preset={preset} /><span><strong>{presetName(preset)}</strong><span>{sceneName(preset.scene)} · {variationName(preset)}</span></span>{selectedSavedId === preset.id && <Check size={13} aria-hidden="true" />}</button>)}
              </div>
            )}
            <div className="wp-collection-actions">
              <button type="button" className="lgs-btn wp-button lb-focus" disabled={!selectedSaved} onClick={() => void remove()}><Trash2 size={13} aria-hidden="true" />{t("wallpaper.remove")}</button>
              <button type="button" className="lgs-btn wp-button lb-focus" disabled={!selectedSaved} onClick={() => void exportSelected()}><Download size={13} aria-hidden="true" />{t("wallpaper.export")}</button>
              <button type="button" className="lgs-btn wp-button lb-focus" data-testid="wallpaper-import" onClick={() => fileRef.current?.click()}><Upload size={13} aria-hidden="true" />{t("wallpaper.import")}</button>
            </div>
            <p className="wp-import-hint" data-setting={t("wallpaper.import")}>{t("wallpaper.importHint")}</p>
            <input ref={fileRef} type="file" accept={WALLPAPER_FILE_SUFFIXES.join(",")} hidden aria-label={t("wallpaper.import")} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void importFile(file); }} />
          </section>
        </div>
      </fieldset>
    </div>
  );
}
