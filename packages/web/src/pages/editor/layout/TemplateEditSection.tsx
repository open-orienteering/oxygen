/**
 * The section of a club template's edit session, first in Layout mode's panel (docs/course-layout.md §9 "Editing a
 * template on a map"; slice K row K10b): which template is being edited, *Save back* and *Done*. Nothing floats and
 * the explanation is behind the info button. A view: what it shows is `useTemplateEdit`'s.
 */

import type { KeyboardEvent } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { InspectorSection } from "../Inspector";
import type { SaveBackReason, SessionState } from "./template-edit";

/** What a save back stored, for the section's line. */
export interface SavedBack {
  name: string;
  promoted: number;
  skippedImages: number;
}

/** A held Enter or Space is one press: its repeats would answer the confirm that the first press armed. */
const once = (e: KeyboardEvent<HTMLButtonElement>) => { if (e.repeat && (e.key === "Enter" || e.key === " ")) e.preventDefault(); };

export function TemplateEditSection(p: {
  state: SessionState;
  /** The template's name as the club's list last had it (kept when it is gone); null when it was never read. */
  name: string | null;
  /** The shown map's name, for the line that asks before a save back from a map the template was not loaded onto; null with none. */
  mapName: string | null;
  /** The gallery is open or a write holds the page: nothing is sent. */
  held: boolean;
  /** A save back is being checked or sent. */
  busy: boolean;
  /** Why the next click of *Save back* is the confirm; null when it is not armed. */
  armed: readonly SaveBackReason[] | null;
  /** The shared objects the shown map draws, which a save back does not store. */
  shared: number;
  saved: SavedBack | null;
  /** The club's list could not be read for a save back. */
  failed: boolean;
  /** `again`: the second (or later) click of a multi-click, which is never the confirm. */
  onSave: (again: boolean) => void;
  onDone: () => void;
}) {
  const { t } = useTranslation("editor");
  const small = "px-1.5 py-0.5 rounded border text-[11px] cursor-pointer disabled:opacity-50 disabled:cursor-default";
  const ready = p.state === "ready";
  // Not for a reader or on a venue box, where no save back can come.
  const offered = p.state !== "reader" && p.state !== "venue" && p.state !== "reading" && p.state !== "unread";
  const alarming = p.state === "gone" || p.state === "unread";
  return (
    <InspectorSection title={t("templateSession")} testId="editor-template-session" whole
      info={<><p>{t("templateSessionInfo")}</p><p>{t("templateSessionInfoMap")}</p></>}>
      <div className="px-2.5 pb-2 space-y-1.5" data-testid="editor-template-session-body" data-state={p.state} data-armed={p.armed ? p.armed.join(",") : ""}>
        {p.name !== null && <p data-testid="editor-template-session-name" className="text-xs text-slate-700 truncate">{p.name}</p>}
        {/* The buttons come before every line that comes and goes, so that they never move under the pointer: a
            double-click's second click, or the click that answers the confirm, lands where the first did. */}
        <div className="flex items-center gap-1.5">
          {offered && (
            // One size whatever it says, and it stays (disabled) when a save back finds the template gone: a button
            // that moved, grew or left would hand a double-click's second click to *Done*.
            <button type="button" data-testid="editor-template-session-save" data-armed={p.armed ? "true" : "false"} disabled={!ready || p.held || p.busy}
              onKeyDown={once} onClick={(e) => p.onSave(e.detail > 1)}
              className={`${small} min-w-[9rem] text-left ${p.armed ? "border-amber-400 text-amber-800 hover:bg-amber-50" : "border-purple-300 text-purple-700 hover:bg-purple-50"}`}>
              {p.armed ? t("templateSessionSaveConfirm") : t("templateSessionSave")}
            </button>
          )}
          {/* Never held: a session can always be ended, also while a save back's read is out (it then sends nothing). */}
          <button type="button" data-testid="editor-template-session-done" onKeyDown={once} onClick={p.onDone} className={`${small} border-slate-200 text-slate-600 hover:bg-slate-50`}>
            {t("templateSessionDone")}
          </button>
        </div>
        {p.state !== "ready" && p.state !== "reading" && (
          <p data-testid="editor-template-session-state" role={alarming ? "alert" : undefined} className={`text-[11px] ${alarming ? "text-amber-700" : "text-slate-500"}`}>
            {t(`templateSession_${p.state}`)}
          </p>
        )}
        {ready && p.shared > 0 && (
          <p data-testid="editor-template-session-shared" data-count={p.shared} className="text-[11px] text-slate-500">{t("templateSessionShared", { count: p.shared })}</p>
        )}
        {ready && p.armed && (
          <ul data-testid="editor-template-session-reasons" role="alert" className="text-[11px] text-amber-700 space-y-0.5">
            {p.armed.map((r) => <li key={r} data-reason={r}>{t(`templateSessionAsk_${r}`, { map: p.mapName ?? "" })}</li>)}
          </ul>
        )}
        {p.failed && <p data-testid="editor-template-session-failed" role="alert" className="text-[11px] text-amber-700">{t("templateSessionFailed")}</p>}
        {p.saved && (
          <p data-testid="editor-template-session-saved" role="status" data-promoted={p.saved.promoted} data-skipped-images={p.saved.skippedImages} className="text-[11px] text-slate-500">
            {t("templateSessionSaved", { name: p.saved.name })}
            {p.saved.promoted > 0 && <span className="block">{t("layoutTemplateSavedPromoted", { count: p.saved.promoted })}</span>}
            {p.saved.skippedImages > 0 && <span className="block text-amber-700">{t("layoutTemplateSavedSkipped", { count: p.saved.skippedImages })}</span>}
          </p>
        )}
        <p><Link data-testid="editor-template-session-library" to="/settings?tab=templates" className="text-[11px] text-purple-700 hover:underline">{t("templateSessionLibrary")}</Link></p>
      </div>
    </InspectorSection>
  );
}
