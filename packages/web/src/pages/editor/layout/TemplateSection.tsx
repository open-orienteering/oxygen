/**
 * Layout mode's **Template** section and its gallery (docs/course-layout.md §9 "In Layout mode"; slice K row K9a).
 *
 * - `TemplateSection`: the panel's second section on a map a setter may edit: *Load template* and, after a load,
 *   what it did.
 * - `TemplateGallery`: the club's templates as cards, in the panel (nothing floats: the gallery takes the panel's
 *   place while it is open). A picked card is previewed on the page; *Use on <map>* loads it. Add or Replace is
 *   asked only when the maps to be written hold objects of their own (Q5); a load that changes a map's paper is
 *   confirmed by a second click on the same button (Q2).
 *
 *   *Use on all courses* (K9b) opens the block that says what that load will write and leave out; it cannot be
 *   undone, so it always goes on a second click.
 *
 * Both are views: what is listed, what a load will write and what it did are `useTemplateLoad`'s.
 */

import type { ReactNode, Ref } from "react";
import { useTranslation } from "react-i18next";
import type { ClubTemplateItem, TemplateRef } from "@oxygen/shared";
import { TemplateCard } from "../../../components/TemplateCard";
import { InspectorSection } from "../Inspector";
import { refKey, sameRef, type CoursesSummary, type GalleryGroups, type LoadSummary } from "./templates";
import { paperLabel, templateName } from "./template-names";

type T = ReturnType<typeof useTranslation<"editor">>["t"];

/** What a load did, as the section says it after the gallery has closed. */
export interface LoadResult {
  /** The shown map (and its course's parts), or every course's map (K9b). */
  target: "map" | "all";
  name: string;
  /** How many maps were written. */
  maps: number;
  /** `paper`: the paper a map left out for its paper is on. */
  skipped: { id: number; name: string; reason: "paper" | "noLayout" | "unreadable"; paper: string | null }[];
  skippedImages: number;
  sharedKept: number;
  /** Onto all courses: the shared objects the load made, and the ones a Replace took off the courses. */
  sharedMade: number;
  sharedRemoved: number;
}

/** The all-courses block of a picked card (K9b). */
export interface AllCoursesProps {
  /** The picked card may go onto all courses from the shown map. */
  offered: boolean;
  /** What the load will do, while the block is open; null while it is closed. */
  summary: CoursesSummary | null;
  /** The lists the summary is made from are being read again: nothing is sent meanwhile. */
  reading: boolean;
  namesOpen: boolean;
  onNames: () => void;
  onEnter: () => void;
  onLeave: () => void;
  /** `again`: the second (or later) click of a multi-click, which is never the confirm. */
  onUse: (button: ArmedButton, again: boolean) => void;
}

function Counts({ sharedKept, skippedImages, t }: { sharedKept: number; skippedImages: number; t: T }) {
  return (
    <>
      {sharedKept > 0 && <span className="block" data-testid="editor-layout-template-shared-kept" data-count={sharedKept}>{t("layoutTemplateSharedKept", { count: sharedKept })}</span>}
      {skippedImages > 0 && <span className="block text-amber-700" data-testid="editor-layout-template-skipped-images" data-count={skippedImages}>{t("layoutTemplateSkippedImages", { count: skippedImages })}</span>}
    </>
  );
}

/** *Save as template*'s form while it is open: the name as typed, the name the club refused as taken, a save on its way. */
export interface SaveForm {
  name: string;
  taken: string | null;
  busy: boolean;
}

/** What a save stored (`layout.saveAsTemplate`'s reply), for the section's line. */
export interface SavedResult {
  name: string;
  promoted: number;
  skippedImages: number;
  /** On a venue box: the template is in the cloud's library, which the box's gallery does not list. */
  venue: boolean;
}

export interface SaveTemplateProps {
  form: SaveForm | null;
  saved: SavedResult | null;
  onOpen: () => void;
  onName: (name: string) => void;
  onSave: () => void;
  onCancel: () => void;
}

/** The name field of *Save as template*, in the section (nothing floats): Enter saves, Escape closes. */
function SaveTemplateForm({ form, nameRef, onName, onSave, onCancel, t }: { form: SaveForm; nameRef?: Ref<HTMLInputElement>; onName: (name: string) => void; onSave: () => void; onCancel: () => void; t: T }) {
  const small = "px-1.5 py-0.5 rounded border text-[11px] cursor-pointer disabled:opacity-50 disabled:cursor-default";
  return (
    <form data-testid="editor-layout-save-template-form" className="space-y-1" onSubmit={(e) => { e.preventDefault(); onSave(); }}>
      <label className="flex flex-col gap-0.5 text-[11px] text-slate-500">
        <span>{t("layoutSaveTemplateName")}</span>
        <input ref={nameRef} data-testid="editor-layout-save-template-name" value={form.name} maxLength={120} readOnly={form.busy}
          aria-invalid={form.taken !== null} aria-describedby={form.taken !== null ? "editor-layout-save-template-taken" : undefined}
          onChange={(e) => onName(e.target.value)}
          // The page's keys do not reach a text field, so Escape is the field's own.
          onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); onCancel(); } }}
          className="px-1.5 py-0.5 border border-slate-200 rounded text-xs text-slate-700 aria-[invalid=true]:border-amber-500" />
      </label>
      {form.taken !== null && (
        <p id="editor-layout-save-template-taken" data-testid="editor-layout-save-template-taken" role="alert" className="text-[11px] text-amber-700">{t("layoutSaveTemplateTaken", { name: form.taken })}</p>
      )}
      <div className="flex flex-wrap gap-1.5">
        <button type="submit" data-testid="editor-layout-save-template-save" disabled={form.busy || form.name.trim() === ""} className={`${small} border-purple-300 text-purple-700 hover:bg-purple-50`}>{t("layoutSaveTemplateSave")}</button>
        <button type="button" data-testid="editor-layout-save-template-cancel" disabled={form.busy} onClick={onCancel} className={`${small} border-slate-200 text-slate-600 hover:bg-slate-50`}>{t("layoutSaveTemplateCancel")}</button>
      </div>
    </form>
  );
}

export function TemplateSection({ onOpen, result: r, openerRef, save, saverRef, nameRef }: {
  onOpen: () => void;
  result: LoadResult | null;
  openerRef?: Ref<HTMLButtonElement>;
  /** *Save as template* (K9b); absent where the section only loads. */
  save?: SaveTemplateProps;
  saverRef?: Ref<HTMLButtonElement>;
  nameRef?: Ref<HTMLInputElement>;
}) {
  const { t } = useTranslation("editor");
  const done = save?.saved ?? null;
  return (
    <InspectorSection title={t("layoutTemplate")} testId="editor-layout-template" info={<><p>{t("layoutTemplateInfo")}</p>{save && <p>{t("layoutSaveTemplateInfo")}</p>}</>}>
      <div className="px-2.5 pb-2 space-y-1.5">
        <button type="button" ref={openerRef} data-testid="editor-layout-load-template" onClick={onOpen} className="block text-left text-[11px] text-purple-700 hover:underline cursor-pointer">
          {t("layoutLoadTemplate")}
        </button>
        {save && !save.form && (
          <button type="button" ref={saverRef} data-testid="editor-layout-save-template" onClick={save.onOpen} className="block text-left text-[11px] text-purple-700 hover:underline cursor-pointer">
            {t("layoutSaveTemplate")}
          </button>
        )}
        {save?.form && <SaveTemplateForm form={save.form} nameRef={nameRef} onName={save.onName} onSave={save.onSave} onCancel={save.onCancel} t={t} />}
        {done && (
          <p data-testid="editor-layout-template-saved" role="status" data-promoted={done.promoted} data-skipped-images={done.skippedImages} className="text-[11px] text-slate-500">
            {t("layoutTemplateSaved", { name: done.name })}
            {done.promoted > 0 && <span className="block">{t("layoutTemplateSavedPromoted", { count: done.promoted })}</span>}
            {done.skippedImages > 0 && <span className="block text-amber-700">{t("layoutTemplateSavedSkipped", { count: done.skippedImages })}</span>}
            {done.venue && <span className="block">{t("layoutTemplateSavedVenue")}</span>}
          </p>
        )}
        {r && (
          <p data-testid="editor-layout-template-result" role="status" data-target={r.target} data-maps={r.maps} data-skipped={r.skipped.map((s) => `${s.id}:${s.reason}`).join(",")}
            data-skipped-images={r.skippedImages} data-shared-kept={r.sharedKept} data-shared-made={r.sharedMade} data-shared-removed={r.sharedRemoved} className="text-[11px] text-slate-500">
            {t(r.target === "all" ? "layoutTemplateAllResult" : "layoutTemplateResult", { count: r.maps, name: r.name })}
            {r.skipped.map((s) => (
              <span key={s.id} className="block text-amber-700">
                {r.target === "all" && s.reason === "paper" && s.paper !== null
                  ? t("layoutTemplateAllSkipped_paper", { name: s.name, paper: paperLabel(s.paper, t) })
                  : t(`layoutTemplateSkipped_${s.reason}`, { name: s.name })}
              </span>
            ))}
            {r.target === "all" && r.sharedMade > 0 && <span className="block">{t("layoutTemplateAllMade", { count: r.sharedMade })}</span>}
            {r.target === "all" && r.sharedRemoved > 0 && <span className="block">{t("layoutTemplateAllRemoved", { count: r.sharedRemoved })}</span>}
            {r.target === "all"
              ? <>{r.sharedKept > 0 && <span className="block">{t("layoutTemplateAllKept", { count: r.sharedKept })}</span>}<Counts sharedKept={0} skippedImages={r.skippedImages} t={t} /></>
              : <Counts sharedKept={r.sharedKept} skippedImages={r.skippedImages} t={t} />}
          </p>
        )}
      </div>
    </InspectorSection>
  );
}

/** Which of the gallery's buttons a click has armed: a load that changes a map's paper goes on the second click. */
export type ArmedButton = "use" | "add" | "replace";

export function TemplateGallery({ closeRef, allRef, useAllRef, ...p }: {
  /** `clubTemplate.list` as the gallery groups it; null while it is read. */
  groups: GalleryGroups | null;
  failed: boolean;
  /** The page's paper key: the first group's heading. */
  pagePaper: string;
  /** On a venue box: only the built-ins are listed, and a load needs the cloud. */
  venue: boolean;
  otherOpen: boolean;
  onOther: () => void;
  picked: TemplateRef | null;
  onPick: (item: ClubTemplateItem) => void;
  /** The picked template and what loading it will do; null with nothing picked. */
  pickedItem: ClubTemplateItem | null;
  summary: LoadSummary | null;
  /** The shown map's name: the button says where the template goes. */
  mapName: string;
  /** Add or Replace is being asked. */
  asking: boolean;
  armed: ArmedButton | null;
  busy: boolean;
  closeRef?: Ref<HTMLButtonElement>;
  /** The all-courses block's first control, and the button that opens the block: the keyboard's place as it opens and closes. */
  allRef?: Ref<HTMLButtonElement>;
  useAllRef?: Ref<HTMLButtonElement>;
  /** `again`: the click is the second (or later) of a multi-click, which never confirms a change of paper. */
  onUse: (button: ArmedButton, again: boolean) => void;
  /** The pointer or the focus is on *Replace* (the page previews it), or has left it. */
  onReplaceHover: (on: boolean) => void;
  /** *Use on all courses* (K9b); absent where the gallery only loads onto the shown map. */
  all?: AllCoursesProps;
  onClose: () => void;
  imageUrl: (graphicId: number) => string | null;
}) {
  const { t } = useTranslation("editor");
  const g = p.groups;
  const card = (item: ClubTemplateItem, withPaper: boolean) => {
    const on = sameRef(p.picked, item.ref);
    const name = templateName(item, t);
    return (
      <li key={refKey(item.ref)}>
        <button type="button" data-testid="editor-layout-template-card" data-ref={refKey(item.ref)} data-paper={item.paper} aria-pressed={on} disabled={p.busy}
          onClick={() => p.onPick(item)} title={name}
          className={`w-full rounded border p-1 text-left cursor-pointer disabled:opacity-50 ${on ? "border-purple-400 bg-purple-50" : "border-slate-200 hover:border-slate-300"}`}>
          <span className="flex h-24 items-center justify-center bg-slate-100">
            <TemplateCard template={item.template} imageUrl={p.imageUrl} className="max-h-full max-w-full shadow-sm" />
          </span>
          <span className="mt-1 block truncate text-[11px] text-slate-700">{name}</span>
          {withPaper && <span className="block truncate text-[10px] text-slate-400">{paperLabel(item.paper, t)}</span>}
        </button>
      </li>
    );
  };
  const cards = (items: readonly ClubTemplateItem[], withPaper: boolean, testId: string): ReactNode =>
    items.length > 0 && <ul data-testid={testId} className="grid grid-cols-2 gap-1.5">{items.map((i) => card(i, withPaper))}</ul>;
  const heading = (text: string) => <h4 className="text-[10px] uppercase tracking-wide text-slate-400">{text}</h4>;
  const s = p.summary;
  const item = p.pickedItem;
  const confirmText = (b: ArmedButton, plain: string, confirm: string) => (p.armed === b ? confirm : plain);
  const a = p.all?.summary ?? null;
  const button = (b: ArmedButton, testId: string, plain: string, confirm: string, replace = false, onUse = p.onUse, disabled = p.busy) => (
    <button type="button" data-testid={testId} data-armed={p.armed === b ? "true" : "false"} disabled={disabled} onClick={(e) => onUse(b, e.detail > 1)}
      onKeyDown={(e) => { if (e.repeat && (e.key === "Enter" || e.key === " ")) e.preventDefault(); }}
      {...(replace ? { onPointerEnter: () => p.onReplaceHover(true), onPointerLeave: () => p.onReplaceHover(false), onFocus: () => p.onReplaceHover(true), onBlur: () => p.onReplaceHover(false) } : {})}
      className={`rounded border px-2 py-0.5 text-[11px] cursor-pointer disabled:opacity-50 ${p.armed === b ? "border-amber-500 bg-amber-50 text-amber-800" : "border-purple-300 text-purple-700 hover:bg-purple-50"}`}>
      {confirmText(b, plain, confirm)}
    </button>
  );
  /** What a load onto all courses will do, and its buttons: said before anything is sent, for it cannot be undone. */
  const allBlock = (c: CoursesSummary, all: AllCoursesProps) => {
    const off = p.busy || all.reading || c.writes.length === 0;
    const leaving = c.sharedLeaving.deleted + c.sharedLeaving.kept;
    return (
      <div data-testid="editor-layout-template-all" data-reading={String(all.reading)} data-writes={c.writes.map((w) => w.seq).join(",")}
        data-left={c.left.map((l) => `${l.seq}:${l.paper ?? "noLayout"}`).join(",")} data-makes={c.makes} data-own={c.ownObjects}
        data-shared-deleted={c.sharedLeaving.deleted} data-shared-kept={c.sharedLeaving.kept} data-skipped-images={c.skippedImages} className="space-y-1">
        <div className="text-[11px] text-slate-500">
          <button type="button" ref={allRef} data-testid="editor-layout-template-all-maps" aria-expanded={all.namesOpen} onClick={all.onNames}
            className="flex w-full items-center gap-1 text-left hover:underline cursor-pointer">
            <span className="text-slate-400">{all.namesOpen ? "▾" : "▸"}</span>
            {t("layoutTemplateAllWrites", { count: c.writes.length })}
          </button>
          {all.namesOpen && (
            <ul data-testid="editor-layout-template-all-map-names" className="pl-3">
              {c.writes.map((w) => <li key={w.seq} className="truncate">{w.name}</li>)}
            </ul>
          )}
          {c.left.map((l) => (
            <span key={l.seq} className="block text-amber-700" data-testid="editor-layout-template-all-left" data-map={l.seq}>
              {l.paper === null ? t("layoutTemplateAllLeft_noLayout", { name: l.name }) : t("layoutTemplateAllLeft_paper", { name: l.name, paper: paperLabel(l.paper, t) })}
            </span>
          ))}
          <span className="block">{t("layoutTemplateAllMakes", { count: c.makes })}</span>
          {c.movesFrame && <span className="block">{t("layoutTemplateAllFrame")}</span>}
          <Counts sharedKept={0} skippedImages={c.skippedImages} t={t} />
          {c.ownObjects > 0 && <span className="block" data-testid="editor-layout-template-all-own">{t("layoutTemplateAllReplaceOwn", { count: c.ownObjects })}</span>}
          {leaving > 0 && (
            <span className="block" data-testid="editor-layout-template-all-shared">
              {t("layoutTemplateAllReplaceShared", { count: leaving })}
              {c.sharedLeaving.kept > 0 && <> {t("layoutTemplateAllReplaceKept", { count: c.sharedLeaving.kept })}</>}
            </span>
          )}
          <span className="block font-medium text-amber-700">{t("layoutTemplateAllFinal")}</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {!c.replaces && button("use", "editor-layout-template-all-use", t("layoutTemplateAllUse", { count: c.writes.length }), t("layoutTemplateAllUseConfirm"), false, all.onUse, off)}
          {c.replaces && button("add", "editor-layout-template-all-add", t("layoutTemplateAdd"), t("layoutTemplateAllAddConfirm"), false, all.onUse, off)}
          {c.replaces && button("replace", "editor-layout-template-all-replace", t("layoutTemplateReplace"), t("layoutTemplateAllReplaceConfirm"), true, all.onUse, off)}
          <button type="button" data-testid="editor-layout-template-all-back" disabled={p.busy} onClick={all.onLeave} className="text-[11px] text-slate-500 hover:underline cursor-pointer disabled:opacity-50">
            {t("layoutTemplateAllBack")}
          </button>
        </div>
      </div>
    );
  };
  return (
    <InspectorSection title={t("layoutTemplates")} testId="editor-layout-templates" info={<><p>{t("layoutTemplatesInfo")}</p><p>{t("layoutTemplatesInfoShared")}</p>{p.all && <p>{t("layoutTemplatesInfoAll")}</p>}</>}>
      <div className="px-2.5 pb-2 space-y-2">
        <button type="button" ref={closeRef} data-testid="editor-layout-templates-close" onClick={p.onClose} disabled={p.busy} className="block text-left text-[11px] text-slate-500 hover:underline cursor-pointer disabled:opacity-50">
          {t("layoutTemplatesClose")}
        </button>
        {p.venue && <p data-testid="editor-layout-templates-venue" className="text-[11px] text-slate-500">{t("layoutTemplatesVenue")}</p>}
        {/* The picked template: what using it will do, and the buttons. Above the lists, so that it is in view whatever card was picked. */}
        {item && s && (
          <div data-testid="editor-layout-template-apply" data-target={a ? "all" : "map"} className="rounded border border-purple-200 bg-purple-50/40 p-1.5 space-y-1">
            <p className="truncate text-[11px] font-medium text-slate-700">{templateName(item, t)} · {paperLabel(item.paper, t)}</p>
            {a && p.all && allBlock(a, p.all)}
            {!a && <>
            <p data-testid="editor-layout-template-summary" data-writes={s.writes.map((w) => w.seq).join(",")} data-left={s.left.map((l) => l.part).join(",")}
              data-changes-paper={String(s.changesPaper)} data-shared-kept={s.sharedKept} data-skipped-images={s.skippedImages} className="text-[11px] text-slate-500">
              {s.writes.length > 1 && <span className="block">{t("layoutTemplateWrites", { maps: s.writes.map((w) => w.name).join(", ") })}</span>}
              {s.left.length > 0 && (
                <span className="block" data-testid="editor-layout-template-left">
                  {t("layoutTemplateLeft", { parts: s.left.map((l) => (l.name === null ? t("layoutTemplatePart", { n: l.part + 1 }) : l.name)).join(", ") })}
                </span>
              )}
              {s.changesPaper && (
                <span className="block text-amber-700" data-testid="editor-layout-template-paper-change">
                  {t("layoutTemplatePaperChange", { maps: s.writes.filter((w) => w.leavesPaper).map((w) => `${w.name} (${paperLabel(w.paper, t)})`).join(", "), paper: paperLabel(item.paper, t) })}
                </span>
              )}
              <Counts sharedKept={s.sharedKept} skippedImages={s.skippedImages} t={t} />
            </p>
            {!p.asking && button("use", "editor-layout-template-use-map", t("layoutTemplateUse", { name: p.mapName }), t("layoutTemplateUseConfirm"))}
            {p.asking && (
              <div data-testid="editor-layout-template-ask" className="space-y-1">
                <p className="text-[11px] text-slate-600">{t("layoutTemplateAsk", { count: s.writes.reduce((n, w) => n + w.objects, 0) })}</p>
                <div className="flex flex-wrap gap-1.5">
                  {button("add", "editor-layout-template-add", t("layoutTemplateAdd"), t("layoutTemplateAddConfirm"))}
                  {button("replace", "editor-layout-template-replace", t("layoutTemplateReplace"), t("layoutTemplateReplaceConfirm"), true)}
                </div>
              </div>
            )}
            {!p.asking && p.all?.offered && (
              <button type="button" ref={useAllRef} data-testid="editor-layout-template-use-all" disabled={p.busy} onClick={p.all.onEnter}
                className="block text-left text-[11px] text-purple-700 hover:underline cursor-pointer disabled:opacity-50">
                {t("layoutTemplateUseAll")}
              </button>
            )}
            </>}
          </div>
        )}
        {!g && !p.failed && <p data-testid="editor-layout-templates-loading" className="text-[11px] text-slate-400">{t("layoutTemplatesLoading")}</p>}
        {p.failed && <p data-testid="editor-layout-templates-failed" role="alert" className="text-[11px] text-red-700">{t("layoutTemplatesFailed")}</p>}
        {g && (
          <>
            <div data-testid="editor-layout-templates-here" data-paper={p.pagePaper} className="space-y-1">
              {heading(t("layoutTemplatesHere", { paper: paperLabel(p.pagePaper, t) }))}
              {g.here.club.length + g.here.builtin.length === 0 && <p className="text-[11px] text-slate-400">{t("layoutTemplatesNoneHere")}</p>}
              {cards(g.here.club, false, "editor-layout-templates-club")}
              {g.here.builtin.length > 0 && heading(t("layoutTemplatesOxygen"))}
              {cards(g.here.builtin, false, "editor-layout-templates-builtin")}
            </div>
            {g.otherCount > 0 && (
              <div className="space-y-1">
                <button type="button" data-testid="editor-layout-templates-other" data-count={g.otherCount} aria-expanded={p.otherOpen} onClick={p.onOther}
                  className="flex w-full items-center gap-1 text-left text-[11px] text-slate-600 hover:underline cursor-pointer">
                  <span className="text-slate-400">{p.otherOpen ? "▾" : "▸"}</span>
                  {t("layoutTemplatesOther", { count: g.otherCount })}
                </button>
                {p.otherOpen && (
                  <div data-testid="editor-layout-templates-other-list" className="space-y-1">
                    {cards(g.other.club, true, "editor-layout-templates-other-club")}
                    {g.other.builtin.length > 0 && heading(t("layoutTemplatesOxygen"))}
                    {cards(g.other.builtin, true, "editor-layout-templates-other-builtin")}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </InspectorSection>
  );
}
