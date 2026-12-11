/**
 * Layout mode's panel sections (docs/course-layout.md §2 "Inspector"; K3, K7a, K9a) for the shown map: **Paper** (the
 * map's name and actions, and its own page: paper, orientation, print scale and margin; a setter map's Show
 * names; one line when the map keeps overprint sizes of its own, and one when shared objects that name it are on
 * another paper), **Control description** (shown or not, the cell size), **Selection** (the selected object's
 * properties; for a shared page object also the maps that draw it, K6a) and **On this page** (the map's objects,
 * the shared page objects it draws, marked, and the sheet's validation issues, `validate.ts` codes). Which map
 * is shown is the Maps list's to choose (K1). Each section's explanation is behind its info button
 * (`InspectorSection` `info`). The graphics library is a section of its own while `I` is armed
 * (`GraphicsSection`, `LayoutRail.tsx`). **Template** (K9a, `TemplateSection.tsx`) is the second section, between
 * Paper and Control description, on a map the user may edit; while its gallery is open the gallery stands in
 * the sections' place.
 */

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, useParams } from "react-router-dom";
import { frozenKindOf, legacySizesOf, paperKeyOf, type CourseMapObject, type MapFillMode, type PageObjectScope, type PaperOrientation, type PaperSize, type SharedPageObject } from "@oxygen/shared";
import { MAP_PRINT_ANCHOR, overprintPct as pct } from "../../../lib/overprint-settings";
import { fillModePatch } from "../../../lib/map-layout-editor";
import { StyleFields } from "../StyleFields";
import { TransformButtons, type TransformOp } from "../TransformButtons";
import type { SheetGeometry } from "../../../lib/editor/layout";
import { InspectorSection } from "../Inspector";
import type { LayoutSelection, LayoutTool } from "./bindings";
import { FILL_MODES, namesSheet, styleGeometryOf, styleShowOf, withMargin, withPaper, type EditorSheet, type LayoutSnapshot } from "./model";
import { NumberField, TextField } from "./fields";

/** The papers the Paper section offers; a custom paper stays selectable on a map that has one. */
const PAPERS: Exclude<PaperSize, "custom">[] = ["A3", "A4", "A5"];
import { firstShareScope, withAllCourses, withCourse, withMapKind, type DrawnOn, type PaperOfMap, type ScopeMap } from "./shared";
import { ScopeEditor } from "../ScopeEditor";

type T = ReturnType<typeof useTranslation<"editor">>["t"];

function objectLabel(o: CourseMapObject, t: T): string {
  if (o.kind === "text") return o.text.trim() || t("layoutKind_text");
  if ((o.kind === "rectangle" || o.kind === "path") && o.fillMode !== "none" && o.fillMode !== "solid") return t(`layoutFill_${o.fillMode}`);
  return t(`layoutKind_${o.kind}`);
}

/** A paper as the "Drawn on" line names it: `A3 · Landscape`. */
function paperName(p: PaperOfMap, t: T): string {
  const size = p.paper === "custom" ? `${Math.round(p.paperWidthMm ?? 0)}×${Math.round(p.paperHeightMm ?? 0)} mm` : p.paper;
  return `${size} · ${t(p.orientation === "landscape" ? "layoutLandscape" : "layoutPortrait")}`;
}

/** At most this many skipped maps are named on the "Drawn on" line; the rest are a count. */
const DRAWN_ON_NAMED = 3;

export function LayoutInspector(p: {
  loading: boolean;
  data: EditorSheet | null;
  snap: LayoutSnapshot | null;
  geometry: SheetGeometry | null;
  selection: LayoutSelection;
  /** The selected number (K12, §8 "Moved numbers"): its text as drawn, and whether the map holds a place for it. */
  number?: { id: string; text: string; moved: boolean } | null;
  /** *Reset position*: the selected number back to automatic placement. */
  onNumberReset?: () => void;
  selectedObject: CourseMapObject | null;
  editable: CourseMapObject[];
  /** The shared page objects the map draws, in draw order (K6a). */
  shared: readonly SharedPageObject[];
  /** The selected shared object's maps (`drawnOn`), else null. */
  drawnOn: DrawnOn | null;
  /**
   * *Drawn with* for the selected object (K6b, §3): null when it has none (a map that shares nothing, no edit
   * right). `scope`: a shared object's, null for the map's own object.
   */
  drawnWith: {
    map: ScopeMap;
    scope: PageObjectScope<number> | null;
    courses: readonly { id: number; name: string }[];
    /** The scope would leave the object on no map: that box is disabled. */
    leaves: (scope: PageObjectScope<number>) => boolean;
    /** A share or an unshare is in flight. */
    busy: boolean;
  } | null;
  /** *This map only* set (`"this"`), or the scope the boxes give. */
  onDrawnWith: (next: "this" | PageObjectScope<number>) => void;
  /** How many shared objects name this map and are on another paper, so not drawn on it (Q12). */
  otherPaper: number;
  issues: { code: string; message: string; objectId?: string }[];
  coarse: boolean;
  tool: LayoutTool;
  purple: string;
  onSelect: (s: LayoutSelection) => void;
  /** A field's commit: the stored snapshot changed by `make`, one write, one undo entry (the same snapshot: no write). */
  onChange: (make: (s: LayoutSnapshot) => LayoutSnapshot) => void;
  onObject: (id: string, patch: Partial<CourseMapObject>) => void;
  /** A style field's commit (J8): the whole next object's style keys, and the box when a size or crop changed it. */
  onStyle: (id: string, next: { props?: CourseMapObject; geometry?: readonly { x: number; y: number }[] }) => void;
  aspectLock: boolean;
  onAspectLock: () => void;
  /** The image in crop mode on the page (J9); its button is not shown on a coarse pointer (handles are mouse only). */
  cropMode: string | null;
  onCropMode: (id: string | null) => void;
  /** A line's or path's turn or flip (J9). */
  onTransform: (id: string, op: TransformOp) => void;
  onDelete: () => void;
  /** No sheet to show: what creates one (`NoSheetActions`). */
  noSheet: ReactNode;
  /** The map's name and actions: rename, a second layout, recalculate, delete (`SheetActions`). */
  sheetActions: ReactNode;
  /** *Use the event's sizes* (K7c), shown under the own-sizes line; null without `courses.edit`. */
  ownSizesAction: ReactNode;
  /** *Move to this paper* (K7c): how many of the objects on another paper no map draws there, or null when none (or no right to move them). */
  moveShared: { count: number; busy: boolean; run: () => void } | null;
  /** The **Template** section (K9a, §9 "In Layout mode"), second in the panel; null where the map takes no template (no edit right). */
  template: ReactNode;
  /** The distribute view's section (K19b, §8 "Distributing controls"), first in the panel while the view is on; else null. */
  distribute?: ReactNode;
  /** How many controls are picked in the distribute view (the Selection section says so). */
  controls?: number;
  /** The template gallery while it is open (K9a): it takes the sections' place, so nothing floats over the page. */
  gallery: ReactNode;
  /** The template the page previews (its key), or null: the page then shows what a load would leave, not what is stored. */
  preview: string | null;
  /** Where the previewed template would go: the shown map, or every course's map (K9b); null with no preview. */
  previewTarget: "map" | "all" | null;
  canEdit: boolean;
  /** An old class row (K14, §6 "Old class rows"): the Paper section only, with what the row is and *Delete*. */
  frozen?: boolean;
}) {
  const { t } = useTranslation("editor");
  const { nameId } = useParams<{ nameId: string }>();
  const { data, snap } = p;
  if (!data || !snap) {
    return (
      <InspectorSection title={t("layoutPaper")} testId="editor-layout-sheet">
        {p.loading ? (
          <p data-testid="editor-layout-loading" className="px-2.5 pb-2 text-[11px] text-slate-500">{t("layoutLoading")}</p>
        ) : (
          <div data-testid="editor-layout-no-sheet" className="px-2.5 pb-2">{p.noSheet}</div>
        )}
      </InspectorSection>
    );
  }
  const l = snap.layout;
  const patchLayout = (patch: Partial<LayoutSnapshot["layout"]>) => p.onChange((s) => ({ ...s, layout: { ...s.layout, ...patch } }));
  const patchDescription = (patch: Partial<LayoutSnapshot["layout"]["description"]>) => p.onChange((s) => ({ ...s, layout: { ...s.layout, description: { ...s.layout.description, ...patch } } }));
  const o = p.selectedObject;
  const paperLine = `${l.paper === "custom" ? t("layoutPaperCustom") : l.paper} · ${l.orientation === "landscape" ? t("layoutLandscape") : t("layoutPortrait")}`;
  // What the page is and draws, for tests: the layout as the snapshot holds it, the shared rows it draws (in draw
  // order; a preview's placeholders have negative ids) and the overprint sizes the server answered (K13).
  const state = (
    <span hidden data-testid="editor-layout-state" data-centre={`${snap.centre.x},${snap.centre.y}`} data-print-scale={l.printScale}
      data-paper={paperKeyOf(l)} data-margin={l.printMarginMm} data-frame={JSON.stringify(l.mapFrame)}
      data-description={JSON.stringify(l.description)} data-overprint={JSON.stringify(data.appearance)}
      data-objects={l.objects.length} data-shared-rows={p.shared.map((r) => r.id).join(",")} data-preview={p.preview ?? ""} data-preview-target={p.previewTarget ?? ""} />
  );
  // A map with sizes of its own keeps them (a legacy value): said in one line, set nowhere here.
  const ownSizes = legacySizesOf(data.document.appearance);
  // The sizes are the event's (Q19): the way to the setting is behind Paper's info button.
  const overprintInfo = (
    <p>
      {t("layoutOverprintInfo")}{" "}
      {nameId && <Link data-testid="editor-layout-overprint-link" to={{ pathname: `/${nameId}/event`, hash: `#${MAP_PRINT_ANCHOR}` }} className="text-purple-700 hover:underline">{t("layoutOverprintLink")}</Link>}
    </p>
  );
  // `data-own`: the map stores its layout (false: an older map, until its first write).
  const scope = { "data-testid": "editor-layout-scope", "data-scope": "sheet", "data-sheet": data.sheet?.seq ?? "", "data-section": data.sheet?.sectionIndex ?? "", "data-own": String(snap.older === null) };
  // The gallery (K9a) takes the panel while it is open: its cards, the question and the confirm are all in it.
  if (p.gallery && !p.frozen) return <>{p.gallery}{state}</>;
  if (p.frozen) {
    return (
      <>
        <InspectorSection title={t("layoutPaper")} testId="editor-layout-sheet" aside={`${paperLine} · 1:${l.printScale.toLocaleString("sv-SE")}`}
          info={<p>{t(data.sheet && frozenKindOf({ kind: data.sheet.kind, courseId: data.sheet.courseSeq, classId: data.sheet.classSeq }) === "setter" ? "layoutFrozenSetterInfo" : "layoutFrozenClassInfo")}</p>}>
          <div className="px-2.5 pb-2 space-y-1.5" {...scope} data-frozen="true">
            {p.sheetActions}
          </div>
        </InspectorSection>
        {state}
      </>
    );
  }
  return (
    <>
      {p.distribute}
      {/* Paper: the map's own page (K7a). A change of paper or orientation puts the frame and the block on the new page's standard spots. */}
      <InspectorSection title={t("layoutPaper")} testId="editor-layout-sheet" aside={paperLine}
        info={<><p>{t("layoutPaperInfo")}</p>{overprintInfo}{ownSizes && <p data-testid="editor-layout-own-sizes-info">{t("layoutOwnSizesInfo")}</p>}{p.otherPaper > 0 && <p data-testid="editor-layout-other-paper-info">{t("layoutMoveSharedInfo")}</p>}</>}>
        <div className="px-2.5 pb-2 space-y-1.5" {...scope}>
          {p.sheetActions}
          <label className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
            <span>{t("layoutPaper")}</span>
            <select data-testid="editor-layout-paper-size" value={l.paper} disabled={!p.canEdit}
              onChange={(e) => { const paper = e.target.value as Exclude<PaperSize, "custom">; p.onChange((s) => withPaper(s, { paper, orientation: s.layout.orientation })); }}
              className="w-20 px-1 py-0.5 border border-slate-200 rounded bg-white text-xs">
              {PAPERS.map((v) => <option key={v} value={v}>{v}</option>)}
              {l.paper === "custom" && <option value="custom">{t("layoutPaperCustom")}</option>}
            </select>
          </label>
          <label className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
            <span>{t("layoutOrientation")}</span>
            <select data-testid="editor-layout-orientation" value={l.orientation} disabled={!p.canEdit}
              onChange={(e) => {
                const orientation = e.target.value as PaperOrientation;
                p.onChange((s) => withPaper(s, { paper: s.layout.paper, orientation, paperWidthMm: s.layout.paperWidthMm, paperHeightMm: s.layout.paperHeightMm }));
              }}
              className="w-24 px-1 py-0.5 border border-slate-200 rounded bg-white text-xs">
              <option value="portrait">{t("layoutPortrait")}</option>
              <option value="landscape">{t("layoutLandscape")}</option>
            </select>
          </label>
          <NumberField label={t("layoutPrintScale")} value={l.printScale} min={500} max={100_000} step={500} testId="editor-layout-print-scale"
            onCommit={(v) => patchLayout({ printScale: Math.round(v) })} />
          {/* The frame keeps its distance to the margin. */}
          <NumberField label={t("layoutMargin")} value={l.printMarginMm} min={0} max={50} step={0.5} testId="editor-layout-margin"
            onCommit={(v) => p.onChange((s) => withMargin(s, v))} />
          {namesSheet(data) && (
            <label className="flex items-center gap-1.5 text-[11px] text-slate-500">
              <input type="checkbox" data-testid="editor-layout-control-names" checked={snap.controlNames}
                onChange={(e) => { const controlNames = e.target.checked; p.onChange((s) => ({ ...s, controlNames })); }} />
              {t("showNames")}
            </label>
          )}
          {ownSizes && (
            <p data-testid="editor-layout-own-sizes" className="text-[11px] text-slate-500">
              {t("layoutOwnSizes", { circle: pct(ownSizes.circle), line: pct(ownSizes.line), number: pct(ownSizes.number) })}
            </p>
          )}
          {ownSizes && p.ownSizesAction}
          {p.otherPaper > 0 && (
            <p data-testid="editor-layout-other-paper" data-count={p.otherPaper} className="text-[11px] text-amber-700">
              {t("layoutOtherPaper", { count: p.otherPaper, paper: paperLine })}
            </p>
          )}
          {/* Q12 (K7c): the ones no map draws where they are; one write, one undo entry, no confirm. */}
          {p.otherPaper > 0 && p.moveShared && (
            <button type="button" data-testid="editor-layout-move-shared" data-count={p.moveShared.count} disabled={p.moveShared.busy}
              onClick={p.moveShared.run}
              className="block text-left text-[11px] text-purple-700 hover:underline cursor-pointer disabled:opacity-50">
              {t("layoutMoveShared", { count: p.moveShared.count, paper: paperLine })}
            </button>
          )}
        </div>
      </InspectorSection>
      {p.template}
      {/* Control description: the block on the page (its place is dragged on the page). */}
      <InspectorSection title={t("layoutBlock")} testId="editor-layout-block" info={<p>{t("layoutBlockInfo")}</p>}>
        <div className="px-2.5 pb-2 space-y-1.5">
          <label className="flex items-center gap-1.5 text-[11px] text-slate-500">
            <input type="checkbox" data-testid="editor-layout-description-visible" checked={l.description.visible}
              onChange={(e) => patchDescription({ visible: e.target.checked })} />
            {t("layoutBlockShow")}
          </label>
          <NumberField label={t("layoutCellSize")} value={l.description.cellSizeMm} min={3} max={15} step={0.5} testId="editor-layout-cell-size"
            onCommit={(v) => patchDescription({ cellSizeMm: v })} />
        </div>
      </InspectorSection>
      <InspectorSection title={t("selection")} testId="editor-layout-selection-panel"
        info={<><p>{t("layoutFrameHint")}</p><p>{t("layoutDescription")}</p><p>{t("layoutNumberInfo")}</p></>}>
        <div className="px-2.5 pb-2 space-y-1.5" data-testid="editor-layout-selected" data-kind={p.selection?.kind ?? ""} data-object-id={o?.id ?? ""}
          data-shared={p.selection?.kind === "shared" ? p.selection.id : ""} data-count={p.selection?.kind === "controls" ? p.selection.ids.length : ""}>
          {p.selection?.kind === "controls" && <p className="text-[11px] font-medium text-slate-600">{t("layoutSelControls", { count: p.controls ?? p.selection.ids.length })}</p>}
          {p.selection?.kind === "frame" && <p className="text-[11px] font-medium text-slate-600">{t("layoutSelFrame")}</p>}
          {p.selection?.kind === "description" && <p className="text-[11px] font-medium text-slate-600">{t("layoutSelBlock")}</p>}
          {p.selection?.kind === "number" && p.number && (
            <>
              <p className="text-[11px] font-medium text-slate-600" data-testid="editor-layout-number-name" data-number-id={p.number.id} data-moved={p.number.moved ? "true" : "false"}>
                {t("layoutSelNumber", { number: p.number.text })}
              </p>
              {/* Always in place: disabled while the number sits where it is placed automatically. */}
              <button type="button" data-testid="editor-layout-number-reset" disabled={!p.number.moved || !p.canEdit} onClick={p.onNumberReset}
                className="px-2 py-1 text-[11px] rounded border border-slate-300 text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-default">
                {t("layoutNumberReset")}
              </button>
            </>
          )}
          {!p.selection && <p className="text-[11px] text-slate-400">{t("nothingSelected")}</p>}
          {o && <ObjectProperties o={o} t={t} purple={p.purple} onPatch={(patch) => p.onObject(o.id, patch)} />}
          {o && (() => {
            const show = styleShowOf(o);
            return (
              <StyleFields
                props={o as never}
                geometry={styleGeometryOf(o)}
                show={show}
                aspectLock={show.lock ? p.aspectLock : false}
                onAspectLock={p.onAspectLock}
                onChange={(next) => p.onStyle(o.id, { ...(next.props ? { props: next.props as unknown as CourseMapObject } : {}), ...(next.geometry ? { geometry: next.geometry } : {}) })}
                testIdPrefix="editor-layout-style"
                {...(o.kind === "image" && !p.coarse ? { cropMode: { on: p.cropMode === o.id, onToggle: () => p.onCropMode(p.cropMode === o.id ? null : o.id) } } : {})}
              />
            );
          })()}
          {o && (o.kind === "line" || o.kind === "path") && (
            <TransformButtons testIdPrefix="editor-layout-transform" onTransform={(op) => p.onTransform(o.id, op)} />
          )}
          {o && p.drawnWith && (() => {
            const w = p.drawnWith;
            const scope = w.scope;
            // An own object's first share: every course, and the map's own kind (`firstShareScope`).
            const set = (next: PageObjectScope<number>) => p.onDrawnWith(next);
            return (
              <ScopeEditor
                testId="editor-layout-drawn-with" legend={t("scope")} allLabel={t("scopeAll")} disabled={w.busy}
                hideLists={!scope}
                all={scope?.courses === "all"}
                onAll={(on) => scope && set(withAllCourses(scope, on, w.map))}
                allDisabled={!!scope && scope.courses === "all" && w.leaves(withAllCourses(scope, false, w.map))}
                courses={w.courses}
                pickedCourses={scope && scope.courses !== "all" ? scope.courses : []}
                onCourse={(id) => scope && set(withCourse(scope, id))}
                courseDisabled={(id) => !!scope && scope.courses !== "all" && scope.courses.includes(id) && w.leaves(withCourse(scope, id))}
                before={(
                  <label className="flex items-center gap-1.5 text-slate-600">
                    <input type="checkbox" data-testid="editor-layout-drawn-with-this" checked={!scope}
                      onChange={(e) => p.onDrawnWith(e.target.checked ? "this" : firstShareScope(w.map))} />
                    {t("layoutDrawnWithThis")}
                  </label>
                )}
                after={scope && (["allControls", "setter"] as const).map((kind) => (
                  <label key={kind} className="flex items-center gap-1.5 text-slate-600">
                    <input type="checkbox" data-testid={`editor-layout-drawn-with-${kind === "allControls" ? "all-controls" : "setter"}`} checked={scope[kind] === true}
                      disabled={scope[kind] === true && w.leaves(withMapKind(scope, kind, false))}
                      onChange={(e) => set(withMapKind(scope, kind, e.target.checked))} />
                    {t(kind === "allControls" ? "layoutDrawnWithAllControls" : "layoutDrawnWithSetter")}
                  </label>
                ))}
              />
            );
          })()}
          {o && p.drawnOn && (
            <p data-testid="editor-layout-drawn-on" data-drawn={p.drawnOn.drawn} data-total={p.drawnOn.total} className="text-[11px] text-slate-500">
              {t("layoutDrawnOn", { drawn: p.drawnOn.drawn, total: p.drawnOn.total })}
              {p.drawnOn.skipped.length > 0 && (
                <span data-testid="editor-layout-drawn-on-skipped" className="block text-amber-700">
                  {t("layoutDrawnOnSkipped", {
                    maps: p.drawnOn.skipped.slice(0, DRAWN_ON_NAMED).map((m) => `${m.name} (${m.paper ? paperName(m.paper, t) : t("layoutDrawnOnNoPaper")})`).join(", "),
                  })}
                  {p.drawnOn.skipped.length > DRAWN_ON_NAMED && ` ${t("layoutDrawnOnMore", { count: p.drawnOn.skipped.length - DRAWN_ON_NAMED })}`}
                </span>
              )}
            </p>
          )}
          {(o || p.selection?.kind === "description") && (
            <button type="button" data-testid="editor-layout-delete" onClick={p.onDelete} className="text-[11px] text-red-600 hover:underline cursor-pointer">
              {o ? t(p.selection?.kind === "shared" ? "layoutDeleteShared" : "layoutDelete") : t("layoutHideDescription")}
            </button>
          )}
        </div>
      </InspectorSection>
      <InspectorSection title={t("layoutOnPage")} testId="editor-layout-objects" aside={String(p.editable.length + p.shared.length)}
        info={<><p>{t("layoutOnPageInfo")}</p>{p.shared.length > 0 && <p>{t("layoutSharedInfo")}</p>}</>}>
        <ul className="px-2.5 pb-2 space-y-0.5">
          {p.editable.length + p.shared.length === 0 && <li className="text-[11px] text-slate-400">{t("layoutNoObjects")}</li>}
          {p.editable.map((obj) => (
            <li key={obj.id}>
              <button type="button" data-testid="editor-layout-object-row" data-object-id={obj.id} data-kind={obj.kind}
                data-geometry={JSON.stringify(obj)}
                onClick={() => p.onSelect({ kind: "object", id: obj.id })}
                className={`w-full text-left truncate text-[11px] px-1 py-0.5 rounded cursor-pointer ${p.selection?.kind === "object" && p.selection.id === obj.id ? "bg-purple-50 text-purple-700" : "text-slate-600 hover:bg-slate-50"}`}>
                {objectLabel(obj, t)}
              </button>
            </li>
          ))}
          {/* The shared page objects the map draws (K6a): rows of their own, named by their seq. */}
          {p.shared.map((row) => (
            <li key={`shared-${row.id}`}>
              <button type="button" data-testid="editor-layout-object-row" data-shared={row.id} data-object-id={row.object.id} data-kind={row.object.kind}
                data-geometry={JSON.stringify(row.object)}
                onClick={() => p.onSelect({ kind: "shared", id: row.id })}
                className={`w-full flex items-baseline justify-between gap-2 text-left text-[11px] px-1 py-0.5 rounded cursor-pointer ${p.selection?.kind === "shared" && p.selection.id === row.id ? "bg-purple-50 text-purple-700" : "text-slate-600 hover:bg-slate-50"}`}>
                <span className="min-w-0 truncate">{objectLabel(row.object, t)}</span>
                <span className="shrink-0 text-[10px] text-slate-400">{t("layoutSharedMark")}</span>
              </button>
            </li>
          ))}
        </ul>
        <ul className="px-2.5 pb-2 space-y-0.5" data-testid="editor-layout-issues">
          {p.issues.map((i, n) => (
            <li key={`${i.code}-${n}`} data-testid="editor-layout-issue" data-code={i.code} className="text-[11px] text-amber-700">{t(`layoutIssue_${i.code}` as "layoutIssue_object_outside_page")}</li>
          ))}
        </ul>
      </InspectorSection>
      {state}
    </>
  );
}

function ObjectProperties({ o, t, purple, onPatch }: { o: CourseMapObject; t: T; purple: string; onPatch: (p: Partial<CourseMapObject>) => void }) {
  return (
    <div className="space-y-1">
      <p className="text-[11px] font-medium text-slate-600">{t(`layoutKind_${o.kind}`)}</p>
      {o.kind === "text" && (
        <>
          <TextField label={t("layoutText")} value={o.text} testId="editor-layout-text" onCommit={(text) => onPatch({ text })} />
          <NumberField label={t("layoutFontSize")} value={o.fontSizeMm} min={1} max={100} step={0.5} testId="editor-layout-font-size" onCommit={(fontSizeMm) => onPatch({ fontSizeMm })} />
          <label className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
            <span>{t("layoutAlign")}</span>
            <select data-testid="editor-layout-align" value={o.align ?? "left"} onChange={(e) => onPatch({ align: e.target.value as "left" })}
              className="w-24 px-1 py-0.5 border border-slate-200 rounded bg-white text-xs">
              {(["left", "center", "right"] as const).map((v) => <option key={v} value={v}>{t(`layoutAlign_${v}`)}</option>)}
            </select>
          </label>
          <label className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
            <span>{t("layoutColour")}</span>
            <input type="color" data-testid="editor-layout-colour" value={o.color} onChange={(e) => onPatch({ color: e.target.value })} />
          </label>
        </>
      )}
      {(o.kind === "rectangle" || o.kind === "path") && (
        <label className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
          <span>{t("layoutFill")}</span>
          <select data-testid="editor-layout-fill" value={o.fillMode} onChange={(e) => onPatch(fillModePatch(o, e.target.value as MapFillMode, purple) as Partial<CourseMapObject>)}
            className="w-32 px-1 py-0.5 border border-slate-200 rounded bg-white text-xs">
            {FILL_MODES.map((m) => <option key={m} value={m}>{t(`layoutFill_${m}`)}</option>)}
          </select>
        </label>
      )}
      {(o.kind === "line" || o.kind === "rectangle" || o.kind === "path") && (
        <>
          <label className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
            <span>{t("layoutStroke")}</span>
            <input type="color" data-testid="editor-layout-stroke" value={o.stroke ?? "#000000"} onChange={(e) => onPatch({ stroke: e.target.value })} />
          </label>
          <NumberField label={t("layoutStrokeWidth")} value={o.strokeWidthMm ?? 0.35} min={0.05} max={10} step={0.05} testId="editor-layout-stroke-width"
            onCommit={(strokeWidthMm) => onPatch({ strokeWidthMm })} />
        </>
      )}
    </div>
  );
}
