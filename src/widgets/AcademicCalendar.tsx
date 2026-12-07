import { BookOpen, CalendarDays, ChevronLeft, ChevronRight, GraduationCap, MapPin, RefreshCw, X } from "lucide-react";
import { useState, type RefObject } from "react";
import { openSettings } from "../components/ui";
import { useI18n } from "../i18n";
import {
  academicError, addAcademicDays, daysUntil, periodLabel, sguDayLabel, sguToday, upcomingExams,
  type AcademicEntry, type AcademicStatus,
} from "../lib/academic";
import { ipc } from "../lib/ipc";
import { AcademicChat, AcademicRegistrationView } from "./AcademicTools";

export type CalendarView = "month" | "today" | "week" | "exams" | "grades" | "registration" | "chat";

export function AcademicCalendarNav({ view, select, status, close }: {
  view: CalendarView; select: (view: CalendarView) => void; status?: AcademicStatus; close: () => void;
}) {
  const { t } = useI18n();
  const tabs = [
    ["month", t("sgu.month")],
    ["today", t("common.today")],
    ["week", t("sgu.week")],
    ["exams", t("sgu.exams")],
    ["grades", t("sgu.grades")],
    ["registration", t("sgu.registration")],
    ["chat", t("sgu.chat")],
  ] as const;
  return (
    <nav className="mb-2 flex items-center justify-between gap-2 border-b border-white/10 pb-2" aria-label="SGU">
      {status?.connected ? (
        <div className="lb-thin-scroll flex min-w-0 gap-1 overflow-x-auto">
          {tabs.map(([key, label]) => (
            <button key={key} type="button" aria-pressed={view === key} onClick={() => select(key)}
              className="lb-focus shrink-0 rounded-lg border-0 px-2.5 py-1.5 text-[12px] font-semibold"
              style={{ background: view === key ? "var(--lb-card-hover)" : "transparent", color: view === key ? "var(--lb-text)" : "var(--lb-muted)" }}>
              {label}
            </button>
          ))}
        </div>
      ) : (
        <button type="button" className="lb-focus flex items-center gap-2 rounded-lg border-0 px-2.5 py-1.5 text-[12px] font-semibold"
          style={{ background: "var(--lb-card)", color: "var(--lb-text)" }} onClick={() => openSettings("calendar")}>
          <GraduationCap size={15} /> {t("sgu.connect")}
        </button>
      )}
      {status?.connected && (
        <div className="flex shrink-0 items-center gap-1">
          {view !== "chat" && view !== "registration" && <button type="button" className="lb-icon-btn h-7 w-7" disabled={status.syncing}
            title={t("sgu.refresh")} aria-label={t("sgu.refresh")} onClick={() => void ipc.refreshAcademic().catch(() => {})}>
            <RefreshCw size={14} className={status.syncing ? "animate-spin motion-reduce:animate-none" : ""} />
          </button>}
          {view !== "month" && <button type="button" className="lb-icon-btn h-7 w-7" aria-label={t("common.close")} onClick={close}><X size={15} /></button>}
        </div>
      )}
    </nav>
  );
}

function EntryRow({ item, countdown }: { item: AcademicEntry; countdown?: string }) {
  const { t } = useI18n();
  const period = periodLabel(item, t);
  const time = item.time?.slice(0, 5) || period;
  const venue = [item.room, item.campus].filter(Boolean).join(" · ");
  return (
    <li className="flex items-start gap-2.5 rounded-lg px-2.5 py-2" style={{ background: "var(--lb-card)" }}>
      <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md" style={{ color: "var(--lb-accent)", background: "var(--lb-card-hover)" }}>
        {countdown === undefined ? <BookOpen size={14} /> : <CalendarDays size={14} />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[12.5px] font-semibold">{item.title}</div>
        {(venue || item.detail || (item.time && period)) && (
          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] lb-muted">
            {venue && <><MapPin size={11} className="shrink-0" /><span>{venue}</span></>}
            {item.time && period && <span>{period}</span>}
            {item.detail && <span>{item.detail}</span>}
          </div>
        )}
      </div>
      <div className="shrink-0 text-end text-[11px] font-semibold tabular-nums">
        {time && <div>{time}</div>}
        {countdown && <div style={{ color: "var(--lb-accent)" }}>{countdown}</div>}
      </div>
    </li>
  );
}

function Message({ children }: { children: string }) {
  return <p className="m-0 rounded-lg p-3 text-[12px] lb-muted" style={{ background: "var(--lb-card)" }}>{children}</p>;
}

function ScheduleView({ status, today, week }: { status: AcademicStatus; today: string; week: boolean }) {
  const { t, locale } = useI18n();
  const [offset, setOffset] = useState(0);
  const schedule = status.snapshot.schedule;
  const weekday = (new Date(today).getUTCDay() + 6) % 7;
  const start = addAcademicDays(today, -weekday + offset * 7);
  const days = week ? Array.from({ length: 7 }, (_, index) => addAcademicDays(start, index)) : [today];
  if (!schedule) return <Message>{status.syncing ? t("common.loading") : t("sgu.noSchedule")}</Message>;
  const weekNumber = schedule.weekNumbers?.[start];
  const weekLabel = offset === 0 ? t("sgu.thisWeek")
    : weekNumber !== undefined ? t("sgu.weekNumber", { number: weekNumber })
    : new Intl.DateTimeFormat(locale, { day: "numeric", month: "numeric", timeZone: "UTC" })
      .formatRange(new Date(start), new Date(addAcademicDays(start, 6)));
  return (
    <div className="flex flex-col gap-2">
      {(week || schedule.semester) && (
        <div className="flex items-center gap-1.5 px-1">
          <span className="min-w-0 flex-1 text-[11px] font-semibold lb-muted">{schedule.semester}</span>
          {week && (
            <div className="grid w-44 shrink-0 grid-cols-[24px_minmax(0,1fr)_24px] items-center gap-1.5">
              <button type="button" className="lb-icon-btn h-6 w-6" aria-label={t("sgu.previousWeek")} onClick={() => setOffset((week) => week - 1)}><ChevronLeft size={14} className="rtl-flip" /></button>
              <button type="button" className="lb-focus h-6 min-w-0 truncate rounded-md border-0 bg-transparent px-1.5 text-center text-[11px] font-semibold tabular-nums" title={t("sgu.thisWeek")} aria-live="polite" onClick={() => setOffset(0)} style={{ color: "var(--lb-text)" }}>{weekLabel}</button>
              <button type="button" className="lb-icon-btn h-6 w-6" aria-label={t("sgu.nextWeek")} onClick={() => setOffset((week) => week + 1)}><ChevronRight size={14} className="rtl-flip" /></button>
            </div>
          )}
        </div>
      )}
      {days.map((day) => {
        const items = schedule.items.filter((entry) => entry.date === day);
        return (
          <section key={day} className="flex flex-col gap-1">
            <h3 className="m-0 px-1 text-[11px] font-bold capitalize" style={{ color: day === today ? "var(--lb-accent)" : "var(--lb-text)" }}>
              {sguDayLabel(day, locale)}
            </h3>
            {items.length ? (
              <ul className="m-0 flex list-none flex-col gap-1 p-0">{items.map((entry) => <EntryRow key={entry.id} item={entry} />)}</ul>
            ) : <Message>{t(schedule.coveredDays.includes(day) ? "sgu.noClasses" : "sgu.noSchedule")}</Message>}
          </section>
        );
      })}
    </div>
  );
}

function ExamsView({ status, now, today }: { status: AcademicStatus; now: Date; today: string }) {
  const { t, locale } = useI18n();
  const exams = upcomingExams(status.snapshot.exams, now);
  if (!status.snapshot.exams) return <Message>{status.syncing ? t("common.loading") : t("sgu.noExamData")}</Message>;
  if (!exams.length) return <Message>{t("sgu.noExams")}</Message>;
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0">
      {exams.map((exam) => (
        <li key={exam.id}>
          <div className="mb-1 px-1 text-[11px] font-bold capitalize lb-muted">{sguDayLabel(exam.date, locale)}</div>
          <ul className="m-0 list-none p-0">
            <EntryRow item={exam} countdown={exam.date === today ? t("common.today") : t("sgu.inDays", { count: daysUntil(exam.date, today) })} />
          </ul>
        </li>
      ))}
    </ul>
  );
}

function GradesView({ status }: { status: AcademicStatus }) {
  const { t } = useI18n();
  const [selected, setSelected] = useState(0);
  const terms = status.snapshot.grades;
  const term = terms?.[selected] ?? terms?.[0];
  if (!term) return <Message>{status.syncing ? t("common.loading") : t("sgu.noGrades")}</Message>;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <select aria-label={t("sgu.semester")} value={terms?.[selected] ? selected : 0}
          className="lb-focus min-w-0 rounded-md border-0 px-2 py-1.5 text-[12px] font-semibold"
          style={{ background: "var(--lb-card-hover)", color: "var(--lb-text)", colorScheme: "dark" }}
          onChange={(e) => setSelected(Number(e.target.value))}>
          {terms?.map(({ name }, index) => <option key={index} value={index}>{name || t("sgu.semester")}</option>)}
        </select>
        <div className="text-[11px] tabular-nums lb-muted">
          {term.gpa && <span className="me-2">{t("sgu.termGpa", { value: term.gpa })}</span>}
          {term.cumulativeGpa && <span className="font-semibold">{t("sgu.cumulativeGpa", { value: term.cumulativeGpa })}</span>}
        </div>
      </div>
      {term.courses.length ? (
        <table className="w-full border-separate border-spacing-y-1 text-start text-[12px]">
          <thead className="text-[10.5px] lb-muted">
            <tr>{(["sgu.course", "sgu.credits", "sgu.score", "sgu.letter"] as const).map((key) => <th key={key} scope="col" className="px-2 text-start">{t(key)}</th>)}</tr>
          </thead>
          <tbody>
            {term.courses.map((course, i) => (
              <tr key={course.code + ":" + i} style={{ background: "var(--lb-card)" }}>
                <td className="rounded-s-md px-2 py-1.5 font-semibold">{course.title}</td>
                <td className="px-2 tabular-nums">{course.credits || "—"}</td>
                <td className="px-2 font-semibold tabular-nums">{course.score || "—"}</td>
                <td className="rounded-e-md px-2 font-semibold">{course.letter || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <Message>{t("sgu.noGrades")}</Message>}
    </div>
  );
}

export function AcademicCalendar({ view, status, now, chatDraft }: {
  view: Exclude<CalendarView, "month">; status: AcademicStatus; now: Date; chatDraft: RefObject<string | undefined>;
}) {
  const { t, locale } = useI18n();
  const today = sguToday(now);
  const synced = status.updatedAt && new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(status.updatedAt);
  const examsToday = view === "today" ? status.snapshot.exams?.filter((exam) => exam.date === today) : undefined;
  return (
    <div className="flex flex-col gap-2" data-testid="calendar-sgu">
      <div hidden={view !== "chat"}><AcademicChat active={view === "chat"} draftCache={chatDraft} /></div>
      {view === "registration" && <AcademicRegistrationView checkedAt={status.checkedAt} syncing={status.syncing} />}
      {view !== "chat" && view !== "registration" && <>
      {status.problem && <div role="status" className="rounded-lg px-2.5 py-1.5 text-[11px]" style={{ background: "var(--lb-card)", color: "var(--lb-amber)" }}>{academicError(status.problem, t)}</div>}
      <div className="lb-thin-scroll max-h-[280px] overflow-y-auto pe-1 [scrollbar-gutter:stable]">
        {examsToday?.length ? (
          <section className="mb-2">
            <h3 className="mb-1 mt-0 px-1 text-[11px] font-bold" style={{ color: "var(--lb-amber)" }}>{t("sgu.exams")}</h3>
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {examsToday.map((exam) => <EntryRow key={exam.id} item={exam} countdown="" />)}
            </ul>
          </section>
        ) : null}
        {view === "exams" ? <ExamsView status={status} now={now} today={today} />
          : view === "grades" ? <GradesView status={status} />
          : <ScheduleView key={view} status={status} today={today} week={view === "week"} />}
      </div>
      <footer className="flex items-center justify-between gap-1 border-t border-white/10 px-1 pt-1.5 text-[11px] lb-muted">
        <span aria-live="polite">{status.syncing ? t("sgu.syncing") : synced ? t("sgu.synced", { time: synced }) : t("sgu.refreshInterval")}</span>
        <button type="button" className="lb-focus rounded-md border-0 bg-transparent px-1 font-semibold"
          style={{ color: "var(--lb-accent)" }} onClick={() => openSettings("calendar")}>{t("sgu.settings")}</button>
      </footer>
      </>}
    </div>
  );
}
