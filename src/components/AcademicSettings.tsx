import { GraduationCap, MoreHorizontal } from "lucide-react";
import { useState } from "react";
import { useI18n } from "../i18n";
import { academicError, useAcademic } from "../lib/academic";
import { errorMessage, ipc } from "../lib/ipc";

export function AcademicSettings() {
  const { t, locale } = useI18n();
  const status = useAcademic();
  const [studentId, setStudentId] = useState("");
  const [password, setPassword] = useState("");
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  const problem = error || status?.problem;
  if (!status) return <span className="text-[11px] lb-muted">{t("common.loading")}</span>;
  if (status.connected) {
    return (
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2.5 rounded-lg p-2.5" style={{ background: "var(--lb-card)" }}>
          <GraduationCap size={19} style={{ color: "var(--lb-accent)" }} />
          <div className="min-w-0 flex-1">
            <div className="text-[12px] font-semibold">{t("sgu.connected")}</div>
            <div role="status" className="text-[11px] lb-muted">
              {status.syncing ? t("sgu.syncing")
                : status.updatedAt ? t("sgu.synced", { time: new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(status.updatedAt) })
                : t("sgu.refreshInterval")}
            </div>
          </div>
          <details className="relative">
            <summary className="lb-icon-btn flex h-7 w-7 cursor-pointer list-none items-center justify-center [&::-webkit-details-marker]:hidden"
              aria-label={t("sgu.accountActions")} title={t("sgu.accountActions")}><MoreHorizontal size={16} /></summary>
            <div className="lb-menu absolute end-0 top-8 z-10 flex min-w-[145px] flex-col gap-0.5 p-1">
              <button type="button" disabled={busy || status.syncing} onClick={(event) => {
                event.currentTarget.closest("details")?.removeAttribute("open");
                void run(ipc.refreshAcademic);
              }} className="lb-row rounded-md border-0 bg-transparent px-2 py-1.5 text-start text-[12px]" style={{ color: "var(--lb-text)" }}>{t("sgu.refresh")}</button>
              <button type="button" disabled={busy} onClick={(event) => {
                event.currentTarget.closest("details")?.removeAttribute("open");
                void run(ipc.logoutAcademic);
              }} className="lb-row rounded-md border-0 bg-transparent px-2 py-1.5 text-start text-[12px]" style={{ color: "var(--lb-red)" }}>{t("sgu.disconnect")}</button>
            </div>
          </details>
        </div>
        {problem && <p role="alert" className="m-0 text-[11px]" style={{ color: "var(--lb-amber)" }}>{academicError(problem, t)}</p>}
      </div>
    );
  }
  const inputClass = "lb-focus rounded-md border-0 px-2.5 py-2 text-[12px]";
  const inputStyle = { background: "var(--lb-card)", color: "var(--lb-text)" };
  return (
    <form className="flex flex-col gap-2" onSubmit={(event) => {
      event.preventDefault();
      void run(async () => {
        await ipc.loginAcademic(studentId, password, folder.trim() || null);
        setPassword("");
      });
    }}>
      <div className="grid grid-cols-2 gap-2">
        <label className="flex min-w-0 flex-col gap-1 text-[12px] font-semibold">
          {t("sgu.studentId")}
          <input value={studentId} onChange={(event) => setStudentId(event.target.value)}
            autoComplete="username" spellCheck={false} disabled={busy} required maxLength={100}
            className={inputClass} style={inputStyle} />
        </label>
        <label className="flex min-w-0 flex-col gap-1 text-[12px] font-semibold">
          {t("sgu.password")}
          <input type="password" value={password} onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password" disabled={busy} required maxLength={512}
            className={inputClass} style={inputStyle} />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={busy || !studentId.trim() || !password}
          className="lgs-primary lb-focus rounded-lg border-0 px-3 py-1.5 text-[12px] font-semibold">{t(busy ? "sgu.signingIn" : "sgu.connect")}</button>
        <span className="text-[11px] lb-muted">{t("sgu.refreshInterval")}</span>
      </div>
      {problem && <p role="alert" className="m-0 text-[11px]" style={{ color: "var(--lb-amber)" }}>{academicError(problem, t)}</p>}
      <details open={problem === "folder" || undefined} className="text-[11px] lb-muted">
        <summary className="cursor-pointer">{t("sgu.source")}</summary>
        <label className="mt-2 flex flex-col gap-1 font-semibold">
          {t("sgu.folder")}
          <input value={folder} onChange={(event) => setFolder(event.target.value)}
            placeholder="D:\GitHub\SGU-Academic-MCP" spellCheck={false} disabled={busy}
            className={inputClass} style={inputStyle} />
        </label>
        <p className="mb-0 mt-1">{t("sgu.folderHint")}</p>
      </details>
    </form>
  );
}
