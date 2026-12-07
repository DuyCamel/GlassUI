import { useEffect, useState } from "react";
import type { Translate } from "../i18n";
import { ipc, on } from "./ipc";

export interface AcademicEntry {
  id: string;
  title: string;
  date: string;
  time: string | null;
  period: number | null;
  endPeriod: number | null;
  room: string;
  campus: string;
  detail: string;
}

interface GradeTerm {
  name: string;
  gpa: string;
  cumulativeGpa: string;
  courses: { title: string; code: string; credits: string; score: string; letter: string }[];
}

export interface AcademicStatus {
  connected: boolean;
  checkedAt: number | null;
  updatedAt: number | null;
  syncing: boolean;
  problem: string | null;
  snapshot: {
    schedule: { items: AcademicEntry[]; coveredDays: string[]; weekNumbers: Partial<Record<string, number>>; semester: string } | null;
    exams: AcademicEntry[] | null;
    grades: GradeTerm[] | null;
  };
}

export type AcademicAgent = "chatgpt" | "claude" | "gemini";
export type StudyContext = "none" | "schedule" | "grades" | "classes";
export type StudyTurn = { role: "user" | "assistant"; text: string };
export interface StudyChatStatus {
  provider: AcademicAgent | null;
  context: StudyContext | null;
  turns: StudyTurn[];
  pending: string | null;
  error: string | null;
  busy: boolean;
}

export interface AcademicRegistration {
  state: "open" | "closed" | "unknown";
  term: string;
  classes: {
    code: string;
    title: string;
    group: string;
    credits: string;
    timetable: string;
    remaining: number | null;
    total: number | null;
    supplemental: boolean;
  }[];
}

export interface AcademicRegistrationCache {
  catalog: AcademicRegistration | null;
  updatedAt: number | null;
  problem: string | null;
}

export function useAcademic(enabled = true) {
  const [status, setStatus] = useState<AcademicStatus>();
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let request = 0;
    const load = () => {
      const id = ++request;
      void ipc.academicStatus().then((value) => {
        if (!disposed && id === request) setStatus(value);
      }).catch(() => {});
    };
    const listener = on("academic:changed", load).then((unlisten) => {
      if (!disposed) load();
      return unlisten;
    }).catch(() => {});
    return () => {
      disposed = true;
      void listener.then((unlisten) => unlisten?.());
    };
  }, [enabled]);
  return enabled ? status : undefined;
}

const vietnamDate = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit",
});

export function sguToday(now: Date) {
  return vietnamDate.format(now);
}

export function sguDayLabel(date: string, locale: string) {
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC", weekday: "long", day: "numeric", month: "numeric",
  }).format(new Date(date));
}

export function addAcademicDays(date: string, days: number) {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

export function daysUntil(date: string, today: string) {
  return (Date.parse(date) - Date.parse(today)) / 86_400_000;
}

function startsAt(entry: AcademicEntry) {
  return Date.parse(entry.date + "T" + entry.time + "+07:00");
}

export function upcomingExams(exams: AcademicEntry[] | null | undefined, now: Date) {
  const today = sguToday(now);
  return (exams ?? []).filter((entry) => entry.date > today
    || (entry.date === today && (!entry.time || startsAt(entry) >= now.getTime())));
}

export function upcomingClass(sessions: AcademicEntry[] | undefined, now: Date) {
  const today = sguToday(now);
  const classes = (sessions ?? []).filter((entry) => entry.date === today);
  return classes.find((entry) => entry.time && startsAt(entry) >= now.getTime())
    ?? classes.find((entry) => !entry.time);
}

export function periodLabel(item: AcademicEntry, t: Translate) {
  if (item.period == null) return "";
  const periods = item.endPeriod ? item.period + "–" + item.endPeriod : item.period;
  return t("sgu.period", { periods });
}

export function academicError(problem: string, t: Translate) {
  switch (problem) {
    case "registrationPending": return t("sgu.regPending");
    case "agent": return t("sgu.chatConnect");
    case "chatFailed": return t("sgu.chatFailed");
    case "busy": return t("sgu.busy");
    case "folder": return t("sgu.invalidFolder");
    case "credentials": return t("sgu.credentials");
    case "dependencies": return t("sgu.dependencies");
    case "login": return t("sgu.login");
    case "partial": return t("sgu.partial");
    default: return t("sgu.portalError");
  }
}
