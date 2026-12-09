/**
 * Layout mode's panel sections (docs/course-layout.md §2 "Inspector"; K3), the same five for a map and for a
 * template: **Paper** (a map: its name and actions, the print scale; a template: paper, orientation, scale, margin
 * and the overprint sizes), **Template** (the way into the map's template and the count of its locked objects; a
 * template: its name and actions; nested in both, the template key and the club's templates), **Control
 * description** (shown or not, the cell size), **Selection** (the selected object's properties; for a shared page
 * object also the maps that draw it, K6a) and **On this page** (the scope's objects, the shared page objects the
 * map draws, marked, and the sheet's validation issues, `validate.ts` codes). Which map is shown is the
 * Maps list's to choose (K1). Each section's explanation is behind its info button (`InspectorSection` `info`).
 * The graphics library is a section of its own while `I` is armed (`GraphicsSection`, `LayoutRail.tsx`).
 */

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { CourseMapObject, MapFillMode, MapTemplateSettings, PageObjectScope, SharedPageObject } from "@oxygen/shared";
import { fillModePatch } from "../../../lib/map-layout-editor";
import { StyleFields } from "../StyleFields";
import { TransformButtons, type TransformOp } from "../TransformButtons";
import type { SheetGeometry } from "../../../lib/editor/layout";
import { InspectorSection } from "../Inspector";
import type { LayoutSelection, LayoutTarget, LayoutTool } from "./bindings";
import { FILL_MODES, namesSheet, styleGeometryOf, styleShowOf, type EditorSheet, type LayoutSnapshot } from "./model";
import { NumberField, TextField } from "./fields";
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
  courseName: string | null;
  selection: LayoutSelection;
  selectedObject: CourseMapObject | null;
  editable: CourseMapObject[];
  /** The shared page objects the map draws, in draw order (K6a); none in a template's view. */
  shared: readonly SharedPageObject[];
  /** The selected shared object's maps (`drawnOn`), else null. */
  drawnOn: DrawnOn | null;
  /**
   * *Drawn with* for the selected object (K6b, §3): null when it has none (a template's view, a map that shares
   * nothing, no edit right). `scope`: a shared object's, null for the map's own object.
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
  lockedCount: number;
  issues: { code: string; message: string; objectId?: string }[];
  coarse: boolean;
  tool: LayoutTool;
  purple: string;
  onOpen: (target: LayoutTarget | null) => void;
  onSelect: (s: LayoutSelection) => void;
  onPatch: (p: Partial<LayoutSnapshot>) => void;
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
  /** Sheet scope: rename / add / delete (`SheetActions`). */
  sheetActions: ReactNode;
  /** Template scope: new / delete (`TemplateActions`). */
  templateActions: ReactNode;
  /** The Template section's nested sections, both scopes: the template key and the club's templates. */
  templateExtra: ReactNode;
  canEdit: boolean;
  /** An old class row (K14, §6 "Old class rows"): the Paper section only, with what the row is and *Delete*. */
  frozen?: boolean;
}) {
  const { t } = useTranslation("editor");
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
  const template = data.scope === "template";
  const settings = snap.settings;
  const patchSettings = (s: Partial<MapTemplateSettings>) => p.onPatch({ settings: { ...settings, ...s } });
  const o = p.selectedObject;
  const paperLine = `${snap.paper === "custom" ? t("layoutPaperCustom") : snap.paper} · ${snap.orientation === "landscape" ? t("layoutLandscape") : t("layoutPortrait")}`;
  const state = (
    <span hidden data-testid="editor-layout-state" data-centre={`${snap.centre.x},${snap.centre.y}`} data-print-scale={snap.printScale}
      data-description={JSON.stringify(snap.description)} />
  );
  if (p.frozen) {
    return (
      <>
        <InspectorSection title={t("layoutPaper")} testId="editor-layout-sheet" aside={`${paperLine} · 1:${snap.printScale.toLocaleString("sv-SE")}`}
          info={<p>{t("layoutFrozenClassInfo")}</p>}>
          <div className="px-2.5 pb-2 space-y-1.5" data-testid="editor-layout-scope" data-scope={data.scope} data-frozen="true" data-sheet={data.sheet?.seq ?? ""}
            data-section={data.sheet?.sectionIndex ?? ""} data-template={data.template.seq}>
            {p.sheetActions}
          </div>
        </InspectorSection>
        {state}
      </>
    );
  }
  return (
    <>
      {/* Paper: what the page is. On a map the paper is the template's, read in the header (until K7). */}
      <InspectorSection title={t("layoutPaper")} testId="editor-layout-sheet" aside={template ? undefined : paperLine}
        info={template
          ? <><p>{t("layoutPaperInfoTemplate")}</p><p>{p.courseName ? t("layoutPreviewWith", { course: p.courseName }) : t("layoutPreviewNone")}</p></>
          : <p>{t("layoutPaperInfo")}</p>}>
        <div className="px-2.5 pb-2 space-y-1.5" data-testid="editor-layout-scope" data-scope={data.scope} data-sheet={data.sheet?.seq ?? ""} data-section={data.sheet?.sectionIndex ?? ""} data-template={data.template.seq}>
          {template ? (
            <>
              {p.coarse && <p data-testid="editor-layout-desktop-note" className="text-[11px] text-amber-700">{t("layoutDesktopOnly")}</p>}
              <label className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                <span>{t("layoutPaper")}</span>
                <select data-testid="editor-layout-paper-size" value={snap.paper} onChange={(e) => p.onPatch({ paper: e.target.value })}
                  className="w-20 px-1 py-0.5 border border-slate-200 rounded bg-white text-xs">
                  {["A3", "A4", "A5"].map((v) => <option key={v} value={v}>{v}</option>)}
                  {snap.paper === "custom" && <option value="custom">{t("layoutPaperCustom")}</option>}
                </select>
              </label>
              <label className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                <span>{t("layoutOrientation")}</span>
                <select data-testid="editor-layout-orientation" value={snap.orientation} onChange={(e) => p.onPatch({ orientation: e.target.value })}
                  className="w-24 px-1 py-0.5 border border-slate-200 rounded bg-white text-xs">
                  <option value="portrait">{t("layoutPortrait")}</option>
                  <option value="landscape">{t("layoutLandscape")}</option>
                </select>
              </label>
            </>
          ) : p.sheetActions}
          <NumberField label={t("layoutPrintScale")} value={snap.printScale} min={500} max={100_000} step={500} testId="editor-layout-print-scale"
            onCommit={(v) => p.onPatch({ printScale: Math.round(v) })} />
          {template && (
            <NumberField label={t("layoutMargin")} value={settings.printMarginMm} min={0} max={50} step={0.5} testId="editor-layout-margin"
              onCommit={(v) => {
                // The frame keeps its distance to the margin, as the template table does.
                const d = v - settings.printMarginMm, f = settings.mapFrame;
                patchSettings({ printMarginMm: v, mapFrame: { x: f.x + d, y: f.y + d, width: Math.max(10, f.width - 2 * d), height: Math.max(10, f.height - 2 * d) } });
              }} />
          )}
          {namesSheet(data) && (
            <label className="flex items-center gap-1.5 text-[11px] text-slate-500">
              <input type="checkbox" data-testid="editor-layout-control-names" checked={snap.controlNames}
                onChange={(e) => p.onPatch({ controlNames: e.target.checked })} />
              {t("showNames")}
            </label>
          )}
          {template && (
            <div className="pt-1 space-y-1 border-t border-slate-100">
              <p className="text-[11px] font-medium text-slate-600">{t("layoutAppearance")}</p>
              <NumberField label={t("layoutCircle")} value={settings.appearance.circleRadiusMm} min={0.5} max={20} step={0.1} testId="editor-layout-circle"
                onCommit={(v) => patchSettings({ appearance: { ...settings.appearance, circleRadiusMm: v } })} />
              <NumberField label={t("layoutLineWidth")} value={settings.appearance.lineWidthMm} min={0.05} max={10} step={0.05} testId="editor-layout-line"
                onCommit={(v) => patchSettings({ appearance: { ...settings.appearance, lineWidthMm: v } })} />
              <NumberField label={t("layoutNumber")} value={settings.appearance.numberHeightMm} min={0.5} max={30} step={0.1} testId="editor-layout-number"
                onCommit={(v) => patchSettings({ appearance: { ...settings.appearance, numberHeightMm: v } })} />
              <label className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                <span>{t("layoutPurple")}</span>
                <input type="color" data-testid="editor-layout-purple" value={settings.appearance.purple}
                  onChange={(e) => patchSettings({ appearance: { ...settings.appearance, purple: e.target.value } })} />
              </label>
            </div>
          )}
        </div>
      </InspectorSection>
      {/* Template: which one the page is made on, and the way into it; the template's own name and actions in its view. */}
      <InspectorSection title={t("layoutTemplate")} testId="editor-layout-template" aside={template ? undefined : data.template.name}
        info={<><p>{t("layoutTemplateInfo")}</p>{!template && p.lockedCount > 0 && <p>{t("layoutTemplateLocked", { count: p.lockedCount })}</p>}</>}>
        <div className="px-2.5 pb-2 space-y-1.5">
          {template ? (
            <>
              {p.canEdit && (
                <TextField label={t("layoutTemplateName")} value={snap.templateName} testId="editor-layout-template-name"
                  onCommit={(v) => { const name = v.trim(); if (name && name !== snap.templateName) p.onPatch({ templateName: name }); }} />
              )}
              {p.templateActions}
            </>
          ) : (
            <div className="flex items-baseline justify-between gap-2">
              <button type="button" data-testid="editor-layout-edit-template" onClick={() => p.onOpen({ template: data.template.seq })}
                className="min-w-0 truncate text-left text-[11px] text-purple-700 hover:underline cursor-pointer">
                {t("layoutEditTemplate", { name: data.template.name })}
              </button>
              {p.lockedCount > 0 && <span data-testid="editor-layout-locked" data-count={p.lockedCount} className="shrink-0 text-[11px] text-slate-400">{t("layoutLocked", { count: p.lockedCount })}</span>}
            </div>
          )}
        </div>
        {p.templateExtra}
      </InspectorSection>
      {/* Control description: the block on the page (its place is dragged on the page). */}
      <InspectorSection title={t("layoutBlock")} testId="editor-layout-block" info={<p>{t("layoutBlockInfo")}</p>}>
        <div className="px-2.5 pb-2 space-y-1.5">
          <label className="flex items-center gap-1.5 text-[11px] text-slate-500">
            <input type="checkbox" data-testid="editor-layout-description-visible" checked={snap.description.visible}
              onChange={(e) => p.onPatch({ description: { ...snap.description, visible: e.target.checked } })} />
            {t("layoutBlockShow")}
          </label>
          <NumberField label={t("layoutCellSize")} value={snap.description.cellSizeMm} min={3} max={15} step={0.5} testId="editor-layout-cell-size"
            onCommit={(v) => p.onPatch({ description: { ...snap.description, cellSizeMm: v } })} />
        </div>
      </InspectorSection>
      <InspectorSection title={t("selection")} testId="editor-layout-selection-panel"
        info={<><p>{template ? t("layoutFrameTemplate") : t("layoutFrameHint")}</p><p>{t("layoutDescription")}</p></>}>
        <div className="px-2.5 pb-2 space-y-1.5" data-testid="editor-layout-selected" data-kind={p.selection?.kind ?? ""} data-object-id={o?.id ?? ""}
          data-shared={p.selection?.kind === "shared" ? p.selection.id : ""}>
          {p.selection?.kind === "frame" && <p className="text-[11px] font-medium text-slate-600">{t("layoutSelFrame")}</p>}
          {p.selection?.kind === "description" && <p className="text-[11px] font-medium text-slate-600">{t("layoutSelBlock")}</p>}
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
