/**
 * What a load of a club template onto the maps of all courses will do, and its buttons: said before anything is
 * sent, for it cannot be undone (docs/course-layout.md §9 "In Layout mode" *Use on all courses*, "On the Courses
 * page"; slice K rows K9b, K15a). One component for Layout mode's gallery and the Courses page's block; the test
 * ids take the caller's prefix (`<prefix>-all`, `-all-maps`, `-all-map-names`, `-all-left`, `-all-own`,
 * `-all-shared`, `-all-use`, `-all-add`, `-all-replace`, `-all-back`, `-skipped-images`).
 *
 * The Courses page also loads onto the ticked courses (K15b): the summary then carries its target, and the block
 * says the courses without a map (`-all-no-map`) and what Replace takes off the ticked courses alone
 * (`-all-narrowed`). Layout mode never has that target.
 */

import type { ReactNode, Ref } from "react";
import { useTranslation } from "react-i18next";
import type { CoursesSummary, LoadButton } from "../lib/template-load";
import { paperLabel } from "../lib/template-names";

export function TemplateAllCourses({ prefix, summary: c, reading, busy, armed, namesOpen, onNames, onUse, onReplaceHover, onLeave, steady, firstRef }: {
  prefix: string;
  summary: CoursesSummary;
  /** The lists the summary is made from are being read again: nothing is sent meanwhile. */
  reading: boolean;
  /** A write is on its way: every button is off. */
  busy: boolean;
  /** The button a first click has armed; the load goes on the second. */
  armed: LoadButton | null;
  namesOpen: boolean;
  onNames: () => void;
  /** `again`: the second (or later) click of a multi-click, which is never the confirm. */
  onUse: (button: LoadButton, again: boolean) => void;
  /** The pointer or the focus is on Replace (Layout mode previews it); absent where nothing is previewed. */
  onReplaceHover?: (on: boolean) => void;
  /** *Back* to what the block was opened from; absent where the block stands alone. */
  onLeave?: () => void;
  /**
   * An armed button keeps its box: both of its texts are laid out in the same cell, so a second click lands on
   * the button it was aimed at and nothing beside it moves.
   */
  steady?: boolean;
  /** The block's first control (the disclosure of the maps written), for the caller's focus. */
  firstRef?: Ref<HTMLButtonElement>;
}) {
  const { t } = useTranslation("editor");
  const off = busy || reading || c.writes.length === 0;
  const leaving = c.sharedLeaving.deleted + c.sharedLeaving.kept;
  const ticked = c.target !== "all";
  const label = (b: LoadButton, plain: string, confirm: string): ReactNode => {
    if (!steady) return armed === b ? confirm : plain;
    const on = armed === b;
    return (
      <span className="grid">
        <span className={`col-start-1 row-start-1 ${on ? "invisible" : ""}`} aria-hidden={on}>{plain}</span>
        <span className={`col-start-1 row-start-1 ${on ? "" : "invisible"}`} aria-hidden={!on}>{confirm}</span>
      </span>
    );
  };
  const button = (b: LoadButton, plain: string, confirm: string, replace = false) => (
    <button type="button" data-testid={`${prefix}-all-${b}`} data-armed={armed === b ? "true" : "false"} disabled={off} onClick={(e) => onUse(b, e.detail > 1)}
      onKeyDown={(e) => { if (e.repeat && (e.key === "Enter" || e.key === " ")) e.preventDefault(); }}
      {...(replace && onReplaceHover ? { onPointerEnter: () => onReplaceHover(true), onPointerLeave: () => onReplaceHover(false), onFocus: () => onReplaceHover(true), onBlur: () => onReplaceHover(false) } : {})}
      className={`rounded border px-2 py-0.5 text-[11px] cursor-pointer disabled:opacity-50 ${armed === b ? "border-amber-500 bg-amber-50 text-amber-800" : "border-purple-300 text-purple-700 hover:bg-purple-50"}`}>
      {label(b, plain, confirm)}
    </button>
  );
  return (
    <div data-testid={`${prefix}-all`} data-reading={String(reading)} data-writes={c.writes.map((w) => w.seq).join(",")}
      data-left={c.left.map((l) => `${l.seq}:${l.paper ?? "noLayout"}`).join(",")} data-makes={c.makes} data-own={c.ownObjects}
      data-shared-deleted={c.sharedLeaving.deleted} data-shared-kept={c.sharedLeaving.kept} data-skipped-images={c.skippedImages}
      data-target={c.target === "all" ? "all" : c.target.join(",")} data-no-map={c.noMap.map((n) => n.id).join(",")}
      data-shared-narrowed={c.sharedNarrowed.rows} data-shared-from-all={c.sharedNarrowed.fromAll} className="space-y-1">
      <div className="text-[11px] text-slate-500">
        <button type="button" ref={firstRef} data-testid={`${prefix}-all-maps`} aria-expanded={namesOpen} onClick={onNames}
          className="flex w-full items-center gap-1 text-left hover:underline cursor-pointer">
          <span className="text-slate-400">{namesOpen ? "▾" : "▸"}</span>
          {t("layoutTemplateAllWrites", { count: c.writes.length })}
        </button>
        {namesOpen && (
          <ul data-testid={`${prefix}-all-map-names`} className="pl-3">
            {c.writes.map((w) => <li key={w.seq} className="truncate">{w.name}</li>)}
          </ul>
        )}
        {c.left.map((l) => (
          <span key={l.seq} className="block text-amber-700" data-testid={`${prefix}-all-left`} data-map={l.seq}>
            {l.paper === null ? t("layoutTemplateAllLeft_noLayout", { name: l.name }) : t("layoutTemplateAllLeft_paper", { name: l.name, paper: paperLabel(l.paper, t) })}
          </span>
        ))}
        {c.noMap.map((n) => (
          <span key={n.id} className="block text-amber-700" data-testid={`${prefix}-all-no-map`} data-course={n.id}>{t("layoutTemplateTickedNoMap", { name: n.name })}</span>
        ))}
        <span className="block">{t(ticked ? "layoutTemplateTickedMakes" : "layoutTemplateAllMakes", { count: c.makes })}</span>
        {c.movesFrame && <span className="block">{t("layoutTemplateAllFrame")}</span>}
        {c.skippedImages > 0 && <span className="block text-amber-700" data-testid={`${prefix}-skipped-images`} data-count={c.skippedImages}>{t("layoutTemplateSkippedImages", { count: c.skippedImages })}</span>}
        {c.ownObjects > 0 && <span className="block" data-testid={`${prefix}-all-own`}>{t("layoutTemplateAllReplaceOwn", { count: c.ownObjects })}</span>}
        {leaving > 0 && (
          <span className="block" data-testid={`${prefix}-all-shared`}>
            {t(ticked ? "layoutTemplateTickedReplaceShared" : "layoutTemplateAllReplaceShared", { count: leaving })}
            {c.sharedLeaving.kept > 0 && <> {t("layoutTemplateAllReplaceKept", { count: c.sharedLeaving.kept })}</>}
          </span>
        )}
        {c.sharedNarrowed.rows > 0 && (
          <span className="block" data-testid={`${prefix}-all-narrowed`}>
            {t("layoutTemplateTickedNarrowed", { count: c.sharedNarrowed.rows })}
            {c.sharedNarrowed.fromAll > 0 && <> {t("layoutTemplateTickedFromAll", { count: c.sharedNarrowed.fromAll })}</>}
          </span>
        )}
        <span className="block font-medium text-amber-700">{t("layoutTemplateAllFinal")}</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {!c.replaces && button("use", t("layoutTemplateAllUse", { count: c.writes.length }), t(ticked ? "layoutTemplateTickedUseConfirm" : "layoutTemplateAllUseConfirm"))}
        {c.replaces && button("add", t("layoutTemplateAdd"), t("layoutTemplateAllAddConfirm"))}
        {c.replaces && button("replace", t("layoutTemplateReplace"), t("layoutTemplateAllReplaceConfirm"), true)}
        {onLeave && (
          <button type="button" data-testid={`${prefix}-all-back`} disabled={busy} onClick={onLeave} className="text-[11px] text-slate-500 hover:underline cursor-pointer disabled:opacity-50">
            {t("layoutTemplateAllBack")}
          </button>
        )}
      </div>
    </div>
  );
}
