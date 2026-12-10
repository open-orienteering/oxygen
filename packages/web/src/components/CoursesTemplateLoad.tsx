/**
 * The block the Courses page's *Load template…* opens in the page, and the line that says what a load did
 * (docs/course-layout.md §9 "On the Courses page"; slice K rows K15a, K15b). Nothing here floats: the block stands
 * above the table, in the page's flow. The cards are the gallery's sketches; what a load will do is said by the
 * same component as Layout mode's *Use on all courses* (`TemplateAllCourses`). The switch under the header says
 * what the load is sent onto: all courses, or the courses ticked in the table (K15b).
 */

import { useState, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";
import type { ClubTemplateItem } from "@oxygen/shared";
import { TemplateCard } from "./TemplateCard";
import { TemplateAllCourses } from "./TemplateAllCourses";
import { refKey } from "../lib/template-library";
import { paperLabel, templateName } from "../lib/template-names";
import type { CoursesSummary, LoadButton, LoadGroups } from "../lib/template-load";

/** What a load from the Courses page did, as the page says it once the block has closed. */
export interface CoursesLoadResult {
  name: string;
  maps: number;
  skipped: { id: number; name: string; reason: "paper" | "noLayout" | "unreadable"; paper: string | null }[];
  skippedImages: number;
  sharedKept: number;
  sharedMade: number;
  sharedRemoved: number;
  /** What the load was sent onto. */
  target: "all" | "ticked";
  /** Shared objects a Replace onto ticked courses took off those courses and left on others. */
  sharedNarrowed: number;
}

export function CoursesTemplateLoad({ closeRef, ...p }: {
  /** `clubTemplate.list` as the page groups it; null while it is read. */
  groups: LoadGroups | null;
  failed: boolean;
  /** On a venue box: only the built-ins are listed, and a load needs the cloud. */
  venue: boolean;
  /** What a load is sent onto, and how many courses are ticked in the table. */
  target: "all" | "ticked";
  tickedCount: number;
  onTarget: (target: "all" | "ticked") => void;
  picked: string | null;
  pickedItem: ClubTemplateItem | null;
  summary: CoursesSummary | null;
  reading: boolean;
  busy: boolean;
  armed: LoadButton | null;
  namesOpen: boolean;
  otherOpen: boolean;
  closeRef: Ref<HTMLButtonElement>;
  imageUrl: (graphicId: number) => string | null;
  onPick: (item: ClubTemplateItem) => void;
  onUse: (button: LoadButton, again: boolean) => void;
  onNames: () => void;
  onOther: () => void;
  onEscape: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("courses");
  const te = useTranslation("editor").t;
  const [told, setTold] = useState(false);
  const g = p.groups;
  const card = (item: ClubTemplateItem) => {
    const on = p.picked === refKey(item.ref);
    const name = templateName(item, te);
    return (
      <li key={refKey(item.ref)}>
        <button type="button" data-testid="courses-template-card" data-ref={refKey(item.ref)} data-paper={item.paper} aria-pressed={on} disabled={p.busy}
          onClick={() => p.onPick(item)} title={name}
          className={`w-full rounded border p-1.5 text-left cursor-pointer disabled:opacity-50 ${on ? "border-purple-400 bg-purple-50" : "border-slate-200 hover:border-slate-300"}`}>
          <span className="flex h-28 items-center justify-center bg-slate-100">
            <TemplateCard template={item.template} imageUrl={p.imageUrl} className="max-h-full max-w-full shadow-sm" />
          </span>
          <span className="mt-1 block truncate text-xs text-slate-700">{name}</span>
          <span className="block truncate text-[11px] text-slate-400">{paperLabel(item.paper, te)}</span>
        </button>
      </li>
    );
  };
  const cards = (items: readonly ClubTemplateItem[], testId: string): ReactNode =>
    items.length > 0 && <ul data-testid={testId} className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-2">{items.map(card)}</ul>;
  const heading = (text: string) => <h4 className="text-[10px] uppercase tracking-wide text-slate-400">{text}</h4>;
  // *Selected courses (0)* cannot be chosen; when it is the target already (the ticks were taken off since) it stays, and nothing can be sent.
  const option = (value: "all" | "ticked", text: string, why?: string) => {
    const on = p.target === value;
    return (
      <button type="button" role="radio" aria-checked={on} data-testid={`courses-template-target-${value}`} {...(value === "ticked" ? { "data-count": p.tickedCount } : {})}
        disabled={p.busy || (value === "ticked" && p.tickedCount === 0 && !on)} title={why} onClick={() => { if (!on) p.onTarget(value); }}
        className={`rounded border px-2 py-0.5 text-xs cursor-pointer disabled:cursor-default disabled:opacity-50 ${on ? "border-purple-400 bg-purple-50 text-purple-800" : "border-slate-200 text-slate-600 hover:border-slate-300"}`}>
        {text}
      </button>
    );
  };
  return (
    <section data-testid="courses-template-load" aria-label={t("loadTemplate")} className="mb-4 rounded-lg border border-slate-200 bg-white p-4 space-y-3"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        // The load's buttons go with the pick: the keyboard goes back to the card (to the close button when the
        // card is behind the closed disclosure), so a further Escape still reaches the block.
        if (p.picked !== null && p.armed === null) {
          const at = e.currentTarget;
          (at.querySelector<HTMLElement>('[data-testid="courses-template-card"][aria-pressed="true"]') ?? at.querySelector<HTMLElement>('[data-testid="courses-template-load-close"]'))?.focus();
        }
        p.onEscape();
      }}>
      <div className="flex items-center gap-2">
        <h3 className="flex-1 text-sm font-medium text-slate-700">{t("loadTemplateTitle")}</h3>
        <button type="button" data-testid="courses-template-load-info" aria-expanded={told} aria-controls="courses-template-load-info-text" aria-label={t("loadTemplateAbout")}
          onClick={() => setTold((v) => !v)} className={`h-5 w-5 rounded-full border text-[11px] leading-none cursor-pointer ${told ? "border-purple-400 text-purple-700" : "border-slate-300 text-slate-500 hover:bg-slate-50"}`}>
          i
        </button>
        <button type="button" ref={closeRef} data-testid="courses-template-load-close" onClick={p.onClose} disabled={p.busy} className="text-xs text-slate-500 hover:underline cursor-pointer disabled:opacity-50">
          {t("loadTemplateClose")}
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div role="radiogroup" aria-label={t("loadTemplateTarget")} data-testid="courses-template-target" data-target={p.target} className="flex items-center gap-1.5">
          <span aria-hidden className="text-xs text-slate-500">{t("loadTemplateTarget")}</span>
          {option("all", t("loadTemplateTargetAll"))}
          {option("ticked", t("loadTemplateTargetTicked", { count: p.tickedCount }), p.tickedCount === 0 ? t("loadTemplateTargetTickedNone") : undefined)}
        </div>
        {p.target === "ticked" && p.tickedCount === 0 && <span data-testid="courses-template-target-none" className="text-xs text-amber-700">{t("loadTemplateNoneTicked")}</span>}
      </div>
      {told && (
        <div id="courses-template-load-info-text" data-testid="courses-template-load-info-text" className="space-y-1 text-xs text-slate-500">
          <p>{t("loadTemplateInfo")}</p>
          <p>{t("loadTemplateInfoPaper")}</p>
        </div>
      )}
      {p.venue && <p data-testid="courses-templates-venue" className="text-xs text-slate-500">{te("layoutTemplatesVenue")}</p>}
      {!g && !p.failed && <p data-testid="courses-templates-loading" className="text-xs text-slate-400">{te("layoutTemplatesLoading")}</p>}
      {p.failed && <p data-testid="courses-templates-failed" role="alert" className="text-xs text-red-700">{te("layoutTemplatesFailed")}</p>}
      {g && (
        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_18rem]">
          <div className="space-y-2">
            <div data-testid="courses-templates-here" className="space-y-1">
              {g.here.club.length + g.here.builtin.length === 0 && <p className="text-xs text-slate-400">{t("loadTemplateNoneHere")}</p>}
              {cards(g.here.club, "courses-templates-club")}
              {g.here.builtin.length > 0 && heading(te("layoutTemplatesOxygen"))}
              {cards(g.here.builtin, "courses-templates-builtin")}
            </div>
            {g.otherCount > 0 && (
              <div className="space-y-1">
                <button type="button" data-testid="courses-templates-other" data-count={g.otherCount} aria-expanded={p.otherOpen} onClick={p.onOther}
                  className="flex w-full items-center gap-1 text-left text-xs text-slate-600 hover:underline cursor-pointer">
                  <span className="text-slate-400">{p.otherOpen ? "▾" : "▸"}</span>
                  {te("layoutTemplatesOther", { count: g.otherCount })}
                </button>
                {p.otherOpen && (
                  <div data-testid="courses-templates-other-list" className="space-y-1">
                    {cards(g.other.club, "courses-templates-other-club")}
                    {g.other.builtin.length > 0 && heading(te("layoutTemplatesOxygen"))}
                    {cards(g.other.builtin, "courses-templates-other-builtin")}
                  </div>
                )}
              </div>
            )}
          </div>
          {/* The picked card's column keeps its place whether or not a card is picked, so the cards never move under the pointer. */}
          <div data-testid="courses-template-picked" data-ref={p.picked ?? ""} className="space-y-1">
            {p.pickedItem && p.summary ? (
              <>
                <p className="text-xs font-medium text-slate-700">{templateName(p.pickedItem, te)}</p>
                <TemplateAllCourses prefix="courses-template" summary={p.summary} reading={p.reading} busy={p.busy} armed={p.armed} namesOpen={p.namesOpen}
                  onNames={p.onNames} onUse={p.onUse} steady />
              </>
            ) : (
              <p data-testid="courses-template-pick-hint" className="text-xs text-slate-400">{t("loadTemplatePick")}</p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/** One line on what the load did, in the page. */
export function CoursesTemplateResult({ result: r, onDismiss }: { result: CoursesLoadResult; onDismiss: () => void }) {
  const { t } = useTranslation("courses");
  const te = useTranslation("editor").t;
  return (
    <div role="status" data-testid="courses-template-result" data-maps={r.maps} data-skipped={r.skipped.map((s) => `${s.id}:${s.reason}`).join(",")}
      data-skipped-images={r.skippedImages} data-shared-kept={r.sharedKept} data-shared-made={r.sharedMade} data-shared-removed={r.sharedRemoved}
      data-target={r.target} data-shared-narrowed={r.sharedNarrowed}
      className="mb-4 flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
      <span className="flex-1">
        {te("layoutTemplateAllResult", { count: r.maps, name: r.name })}
        {r.skipped.map((s) => (
          <span key={s.id} className="block text-amber-700">
            {s.reason === "paper" && s.paper !== null ? te("layoutTemplateAllSkipped_paper", { name: s.name, paper: paperLabel(s.paper, te) }) : te(`layoutTemplateSkipped_${s.reason}`, { name: s.name })}
          </span>
        ))}
        {r.sharedMade > 0 && <span className="block">{te("layoutTemplateAllMade", { count: r.sharedMade })}</span>}
        {r.sharedNarrowed > 0 && <span className="block">{te("layoutTemplateTickedNarrowedResult", { count: r.sharedNarrowed })}</span>}
        {r.sharedRemoved > 0 && <span className="block">{te(r.target === "ticked" ? "layoutTemplateTickedRemovedResult" : "layoutTemplateAllRemoved", { count: r.sharedRemoved })}</span>}
        {r.sharedKept > 0 && <span className="block">{te("layoutTemplateAllKept", { count: r.sharedKept })}</span>}
        {r.skippedImages > 0 && <span className="block text-amber-700">{te("layoutTemplateSkippedImages", { count: r.skippedImages })}</span>}
      </span>
      <button type="button" onClick={onDismiss} className="cursor-pointer text-emerald-500 hover:text-emerald-700">{t("dismiss")}</button>
    </div>
  );
}
