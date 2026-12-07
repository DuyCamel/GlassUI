import { ArrowUp, ExternalLink, RefreshCw, Search } from "lucide-react";
import { memo, useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { openSettings } from "../components/ui";
import { useI18n } from "../i18n";
import { academicError, type AcademicAgent, type AcademicRegistrationCache, type StudyChatStatus, type StudyContext, type StudyTurn } from "../lib/academic";
import { errorMessage, ipc, on } from "../lib/ipc";

const PORTAL = "https://thongtindaotao.sgu.edu.vn/#/dangkymonhoc";
const NOTICES = "https://daotao.sgu.edu.vn/index.php/thong-bao/dang-ki-mon-hoc";
const AGENTS: Record<AcademicAgent, string> = { chatgpt: "ChatGPT (Codex)", claude: "Claude Code", gemini: "Gemini" };
const SURFACE = { background: "var(--lb-card)", color: "var(--lb-text)", colorScheme: "dark" };
const CONTROL = "lb-focus rounded-md border-0 px-2 py-1.5 text-[12px]";
const fold = (text: string) => text.toLowerCase().normalize("NFD").replace(/\p{Mark}/gu, "").replaceAll("đ", "d");

export const AcademicChat = memo(function AcademicChat({ active, draftCache }: {
  active: boolean; draftCache: RefObject<string | undefined>;
}) {
  const { t } = useI18n();
  const [agents, setAgents] = useState<AcademicAgent[]>();
  const [selection, setSelection] = useState<AcademicAgent>();
  const [scope, setScope] = useState<StudyContext>();
  const [chat, setChat] = useState<StudyChatStatus>();
  const [draftInput, setDraft] = useState(draftCache.current);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const list = useRef<HTMLDivElement>(null);
  const agent = selection ?? chat?.provider ?? agents?.[0];
  const sameChat = chat?.provider === agent;
  const busy = sending || Boolean(chat?.busy);
  const ready = Boolean(agent && agents?.includes(agent));
  const context = scope ?? (sameChat ? chat?.context : undefined) ?? "none";
  const draft = draftInput ?? (sameChat && !busy ? chat?.pending ?? "" : "");
  const pending = sameChat && busy ? chat?.pending : undefined;
  const problem = error ?? (sameChat && !busy ? chat?.error : undefined);
  const turns = sameChat ? chat?.turns : undefined;

  useEffect(() => {
    if (!active) return;
    let current = true;
    let revision = 0;
    const load = () => {
      const request = ++revision;
      void ipc.academicChatStatus().then((value) => {
        if (current && request === revision) setChat(value);
      }).catch((cause) => {
        if (current && request === revision) setError(errorMessage(cause));
      });
    };
    const listener = on("academic:chat-changed", load).then((stop) => {
      if (current) load();
      return stop;
    }).catch(() => { if (current) load(); });
    void ipc.academicChatAgents().then((available) => {
      if (current) setAgents(available);
    }).catch(() => { if (current) setAgents([]); });
    return () => { current = false; void listener.then((stop) => stop?.()); };
  }, [active]);
  useEffect(() => {
    if (active && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [active, turns, pending, busy]);

  const send = async (event: FormEvent) => {
    event.preventDefault();
    const question = draft.trim();
    if (!agent || !chat || !ready || busy || !question) return;
    draftCache.current = undefined;
    setDraft("");
    setSending(true);
    setError(undefined);
    try {
      await ipc.academicChat(agent, context, question);
    } catch (cause) {
      setError(errorMessage(cause));
      setDraft(question);
    } finally {
      setSending(false);
    }
  };
  if (!agents || !chat) return <p role="status" className="p-2 text-[12px] lb-muted">{problem ? academicError(problem, t) : t("common.loading")}</p>;
  if (!agent) return (
    <div className="flex items-center justify-between gap-2 rounded-lg p-3 text-[12px]" style={SURFACE}>
      <span>{t("sgu.chatConnect")}</span>
      <button type="button" className="lb-focus shrink-0 border-0 bg-transparent font-semibold"
        style={{ color: "var(--lb-accent)" }} onClick={() => openSettings("accounts")}>{t("settings.tab.accounts")}</button>
    </div>
  );
  const visibleTurns: StudyTurn[] = pending ? [...(turns ?? []), { role: "user", text: pending }] : (turns ?? []);
  return (
    <form data-testid="academic-chat" className="flex flex-col gap-2" onSubmit={(event) => void send(event)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <select aria-label="Agent" className={CONTROL} style={SURFACE} value={agent} disabled={busy}
          onChange={(event) => { setSelection(agents.find((id) => id === event.target.value)); setScope(undefined); setError(undefined); }}>
          {!ready && <option value={agent} disabled>{AGENTS[agent]}</option>}
          {agents.map((id) => <option key={id} value={id}>{AGENTS[id]}</option>)}
        </select>
        <label className="flex items-center gap-1.5 text-[11px] lb-muted">
          {t("sgu.context")}
          <select className={CONTROL} style={SURFACE} value={context} disabled={busy}
            onChange={(event) => setScope(event.target.value as StudyContext)}>
            <option value="none">{t("sgu.contextNone")}</option>
            <option value="schedule">{t("sgu.contextSchedule")}</option>
            <option value="grades">{t("sgu.grades")}</option>
            <option value="classes">{t("sgu.registration")}</option>
          </select>
        </label>
      </div>
      <div ref={list} role="log" className="lb-thin-scroll flex min-h-20 max-h-[212px] flex-col gap-1.5 overflow-y-auto pe-1">
        {!visibleTurns.length && !busy && <p className="m-0 rounded-lg p-3 text-[12px] lb-muted" style={SURFACE}>{t("sgu.chatExample")}</p>}
        {visibleTurns.map((turn, index) => <div key={index}
          className={"max-w-[90%] whitespace-pre-wrap break-words rounded-lg px-2.5 py-2 text-[12px] leading-relaxed " + (turn.role === "user" ? "self-end" : "self-start")}
          style={{ background: turn.role === "user" ? "var(--lb-card-hover)" : "var(--lb-card)" }}>{turn.text}</div>)}
        {busy && <span role="status" className="px-2 py-1 text-[12px] lb-muted">{t("common.loading")}</span>}
      </div>
      <div className="flex gap-1.5">
        <input className={CONTROL + " min-w-0 flex-1"} style={SURFACE} aria-label={t("sgu.chatPrompt")} placeholder={t("sgu.chatPrompt")}
          maxLength={2500} value={draft} disabled={busy || !ready}
          onChange={(event) => { draftCache.current = event.target.value; setDraft(event.target.value); }} />
        <button type="submit" className="lb-focus grid h-8 w-8 shrink-0 place-items-center rounded-md border-0"
          style={{ background: "var(--lb-accent)", color: "var(--lb-accent-text, white)", opacity: busy || !ready || !draft.trim() ? 0.5 : 1 }}
          aria-label={t("sgu.chatSend")} disabled={busy || !ready || !draft.trim()}><ArrowUp size={15} /></button>
      </div>
      {(problem || !ready) && <span role="status" className="text-[11px]" style={{ color: "var(--lb-amber)" }}>{academicError(problem ?? "agent", t)}</span>}
    </form>
  );
});

export const AcademicRegistrationView = memo(function AcademicRegistrationView({ checkedAt, syncing }: {
  checkedAt: number | null; syncing: boolean;
}) {
  const { t, locale } = useI18n();
  const [cache, setCache] = useState<AcademicRegistrationCache>();
  const [manual, setManual] = useState(false);
  const [error, setError] = useState<string>();
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(40);
  useEffect(() => {
    let current = true;
    void ipc.academicRegistration().then((data) => {
      if (!current) return;
      setCache(data);
      setError(undefined);
    }).catch((cause) => {
      if (current) setError(errorMessage(cause));
    });
    return () => { current = false; };
  }, [checkedAt]);

  const result = cache?.catalog;
  const busy = syncing || manual;
  const problem = error ?? cache?.problem;
  const refresh = async () => {
    setManual(true);
    setError(undefined);
    try { await ipc.refreshAcademic(); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setManual(false); }
  };
  const updated = cache?.updatedAt && new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(cache.updatedAt);
  const query = fold(search.trim());
  const rows = result?.classes.filter((row) => fold(
    [row.title, row.code, row.group, row.supplemental ? t("sgu.supplement") : ""].join(" "),
  ).includes(query)) ?? [];
  return (
    <section data-testid="academic-registration" className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <label className="flex min-w-0 flex-1 items-center gap-2 rounded-md ps-2" style={SURFACE}>
          <Search size={14} className="shrink-0 lb-muted" />
          <input aria-label={t("sgu.courseSearch")} placeholder={t("sgu.courseSearch")}
            value={search} className={CONTROL + " min-w-0 flex-1 bg-transparent"} style={{ color: "inherit" }}
            onChange={(event) => { setSearch(event.target.value); setLimit(40); }} />
        </label>
        <button className="lb-icon-btn h-8 w-8" type="button" aria-label={t("sgu.refresh")} title={t("sgu.refresh")}
          disabled={busy} onClick={() => void refresh()}>
          <RefreshCw size={15} className={busy ? "animate-spin motion-reduce:animate-none" : ""} />
        </button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-1 px-1 text-[11px] lb-muted" aria-live="polite">
        <span>{[result?.term, updated ? t("sgu.synced", { time: updated }) : ""].filter(Boolean).join(" · ")}</span>
        {result?.state === "closed" && rows.length > 0 && <span>{t("sgu.regClosed")}</span>}
        {result?.state !== "closed" && rows.length > 0 && <span>{t("sgu.seats")}</span>}
      </div>
      {problem && <p role="status" className="m-0 px-1 text-[11px]" style={{ color: "var(--lb-amber)" }}>{academicError(problem, t)}</p>}
      <div className="lb-thin-scroll max-h-[250px] overflow-y-auto pe-1 [scrollbar-gutter:stable]">
        {rows.length ? (
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {rows.slice(0, limit).map((row, index) => (
              <li key={[row.code, row.group, index].join("-")} className="flex items-start gap-2 rounded-lg p-2.5" style={SURFACE}>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5 text-[12px] font-semibold">
                    <span>{row.title}</span>
                    {row.supplemental && <span className="rounded px-1.5 py-0.5 text-[10px]" style={{ color: "var(--lb-accent)", background: "var(--lb-card-hover)" }}>{t("sgu.supplement")}</span>}
                  </div>
                  <div className="text-[11px] lb-muted">{[row.code, row.group].filter(Boolean).join(" · ")}</div>
                  {row.timetable && <div className="mt-0.5 whitespace-pre-line break-words text-[11px] lb-muted">{row.timetable}</div>}
                </div>
                <span className="shrink-0 rounded-md px-2 py-1 text-[11px] font-semibold tabular-nums"
                  style={{ background: "var(--lb-card-hover)", color: row.remaining === 0 ? "var(--lb-amber)" : "var(--lb-text)" }}
                  title={t("sgu.seats")}>{row.remaining ?? "—"} / {row.total ?? "—"}</span>
              </li>
            ))}
          </ul>
        ) : !problem && cache && <p role="status" className="m-0 rounded-lg p-3 text-[12px] lb-muted" style={SURFACE}>
          {result?.state === "closed" ? t("sgu.regClosed") : result?.classes.length ? t("sgu.courseNoMatch")
            : result ? t("sgu.regEmpty") : t(busy ? "sgu.syncing" : "sgu.regPending")}
        </p>}
        {rows.length > limit && <button type="button" className={CONTROL + " mt-1.5 w-full"} style={SURFACE}
          onClick={() => setLimit((value) => value + 40)}>{t("sgu.moreClasses")}</button>}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-1.5 text-[11px] lb-muted">
        <button type="button" className="lb-focus border-0 bg-transparent px-1 text-inherit"
          onClick={() => void ipc.openTarget(NOTICES)}>{t("sgu.registrationNews")}</button>
        <button type="button" className="lb-focus flex items-center gap-1.5 border-0 bg-transparent px-1 font-semibold" style={{ color: "var(--lb-accent)" }}
          onClick={() => void ipc.openTarget(PORTAL)}>{t("sgu.openPortal")}<ExternalLink size={11} /></button>
      </div>
    </section>
  );
});
