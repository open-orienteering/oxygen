/**
 * The object inspector (docs/course-editor.md §7; 08 §4.5, §5.2): a
 * selected course object's kind props and scope, plus the filter region's
 * symbol picker — the document's symbols grouped by heading
 * (`symbol-groups.ts`), or its colours, the eyedropper, and `invert`
 * ("show only these"), and the style fields (J7) of an image, a map text
 * and a white-out. Every change is one write (`courseObject.update`)
 * and one undo entry; the page writes.
 */

import { TransformButtons, type TransformOp } from "../TransformButtons";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { vertexRule } from "../../../lib/editor/geometry-edit";
import { TONER_MARGIN_MM } from "../tools/toner-saver";
import { render, type course, type mapDocument, type MapWindow } from "@oxygen/shared";
import { filterGroups, groupState, toggleGroup, type SymbolGroup } from "../../../lib/editor/symbol-groups";
import { StyleFields } from "../StyleFields";
import { stylePatch } from "../../../lib/editor/style-fields";
import { allState, entryState, toggleAll, toggleEntry, type Scope, type ScopeKey, type TriState } from "../../../lib/editor/multi-scope";

type Obj = course.CourseObject;
type Props = Obj["props"];
type FilterProps = Extract<Obj, { kind: "filter_region" }>["props"];

export interface ObjectSectionProps {
  object: Obj;
  /** The document's symbols and colours (filter regions); null until the document is loaded. */
  document: Pick<mapDocument.MapDocumentHeader, "symbols" | "colours"> | null;
  courses: { id: number; name: string }[];
  classes: { id: number; name: string }[];
  onProps: (props: Props) => void;
  /**
   * A style field's write (J7): props (style), geometry (size) or both (crop); `shownProps` are the props the
   * inspector showed (an optimistic edit included), the undo's "before".
   */
  onStyle?: (next: { props?: Props; geometry?: Obj["geometry"]; shownProps: Props }) => void;
  /** Bumped when a write failed: the inspector drops its optimistic values. */
  resetKey?: number;
  /** The image size lock (editor state). */
  aspectLock?: boolean;
  onAspectLock?: () => void;
  onScope: (scope: Obj["scope"]) => void;
  /**
   * Attachment (J10, docs/course-editor.md §7 "Attached objects"): the control it follows (its code, or null), and
   * the actions; absent for a kind that cannot attach (the toner saver).
   */
  attach?: {
    code: string | null;
    /** A drawn control to attach to exists. */
    canAttach: boolean;
    picking: boolean;
    onAttachNearest: () => void;
    onPickToggle: () => void;
    onCentre: () => void;
    onDetach: () => void;
  };
  /**
   * Fit to the map frame (J23, docs/course-editor.md §7): an image only; `window` is the default sheet's print
   * window, null when the view has no sheet (the button is disabled); `fit` the write it makes, null when fitted.
   */
  fitFrame?: { window: MapWindow | null; loading?: boolean; fit: (o: { geometry: readonly { x: number; y: number }[]; props: ImageProps }) => { geometry: [{ x: number; y: number }, { x: number; y: number }]; props: ImageProps } | null };
  /** Crop mode on the selected image (J11): the button beside the crop fields; absent on a coarse pointer. */
  cropMode?: { on: boolean; onToggle: () => void };
  /** Turn and flip baked into the vertices of a line or area (J11); absent for the other kinds. */
  onTransform?: (op: TransformOp) => void;
  onRegenerate?: () => void;
  onDelete: () => void;
  /** A filter region's grouped symbol list and eyedropper (§6.4, §7); absent until the document is loaded. */
  filter?: {
    groups: SymbolGroup[];
    swatchUrl: (g: SymbolGroup) => string | null;
    /** The eyedropper is armed. */
    picking: boolean;
    onPickToggle: () => void;
    /** What the last pick did: added `label`, found it already in the region, or nothing under the click. */
    note: { kind: "added" | "already"; label: string } | { kind: "miss" } | null;
  };
}

const FIELD = "w-full px-1.5 py-1 border border-slate-200 rounded-md bg-white text-xs";

export function ObjectSection(props: ObjectSectionProps) {
  const { t } = useTranslation("editor");
  // Optimistic: the inspector shows an edit at once; the stored object (its token) takes over when it arrives.
  const [pending, setPending] = useState<{ version: string; props?: Props; scope?: Obj["scope"] } | null>(null);
  useEffect(() => { setPending(null); }, [props.resetKey]);
  const live = pending && pending.version === props.object.version ? pending : null;
  const o = { ...props.object, ...(live?.props ? { props: live.props } : {}), ...(live?.scope ? { scope: live.scope } : {}) } as Obj;
  const p: ObjectSectionProps = {
    ...props,
    object: o,
    onProps: (next) => { setPending({ version: props.object.version, scope: live?.scope, props: next }); props.onProps(next); },
    onScope: (next) => { setPending({ version: props.object.version, props: live?.props, scope: next }); props.onScope(next); },
  };
  return (
    <div data-testid="editor-object" data-object-id={o.id} data-object-kind={o.kind} className="px-2.5 py-1.5 space-y-2">
      <div className="flex items-center gap-2">
        <span className="font-medium text-slate-700">{t(`kind_${o.kind}` as "kind_oob_area")}</span>
        <button type="button" data-testid="editor-object-delete" onClick={p.onDelete}
          className="ml-auto px-2 py-0.5 rounded-md border border-red-200 text-red-600 hover:bg-red-50 cursor-pointer">
          {t("delete")}
        </button>
      </div>
      <KindProps {...p} />
      <Style {...p} onStyle={(next) => {
        if (next.props) setPending({ version: props.object.version, scope: live?.scope, props: next.props });
        if (props.onStyle) props.onStyle(next);
        else if (next.props) props.onProps(next.props);
      }} />
      {p.fitFrame && o.kind === "image" && <FitFrame f={p.fitFrame} o={o} onStyle={(next) => {
        if (next.props) setPending({ version: props.object.version, scope: live?.scope, props: next.props });
        props.onStyle?.(next);
      }} />}
      {p.onTransform && <TransformButtons testIdPrefix="editor-object-transform" onTransform={p.onTransform} />}
      {p.attach && <AttachBlock a={p.attach} hides={o.kind === "image" && p.attach.code ? { props: o.props, onProps: (next) => p.onProps(next as Props) } : undefined} />}
      {vertexRule(o.kind).curves && <p data-testid="editor-geometry-hint" className="text-[10px] text-slate-400">{t("geometryHint")}</p>}
      <ScopeEditor scope={o.scope} courses={p.courses} classes={p.classes} onScope={p.onScope} />
    </div>
  );
}

/** J23: one write of the image's box and rotation to the default sheet's map frame; disabled without a sheet. */
function FitFrame({ f, o, onStyle }: { f: NonNullable<ObjectSectionProps["fitFrame"]>; o: Extract<Obj, { kind: "image" }>; onStyle: NonNullable<ObjectSectionProps["onStyle"]> }) {
  const { t } = useTranslation("editor");
  return (
    <button type="button" data-testid="editor-object-fit-frame" disabled={!f.window} title={f.window || f.loading ? t("fitFrameHint") : t("fitFrameNoSheet")}
      onClick={() => {
        const next = f.window ? f.fit(o) : null;
        if (next) onStyle({ props: next.props as Props, geometry: next.geometry, shownProps: o.props });
      }}
      className="w-full px-2 py-1 rounded-md border border-slate-200 text-xs text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-40 disabled:cursor-default">
      {t("fitFrame")}
    </button>
  );
}

const LINK = "text-[11px] text-purple-700 hover:underline cursor-pointer disabled:text-slate-300 disabled:no-underline disabled:cursor-default";

type ImageProps = Extract<Obj, { kind: "image" }>["props"];

/**
 * *Attach to control* (the nearest, or a picked one), *Centre on control*, *Detach* (J10); on an attached image,
 * *Hide control circle* and *Hide control number* (J18), each one write.
 */
function AttachBlock({ a, hides }: { a: NonNullable<ObjectSectionProps["attach"]>; hides?: { props: ImageProps; onProps: (next: ImageProps) => void } }) {
  const { t } = useTranslation("editor");
  return (
    <div data-testid="editor-object-attach" data-attached={a.code ?? ""} className="space-y-0.5">
      <p className="text-[11px] text-slate-500">{a.code ? t("attachedTo", { code: a.code }) : t("attachNone")}</p>
      <div className="flex flex-wrap gap-x-3 gap-y-0.5">
        <button type="button" data-testid="editor-object-attach-nearest" disabled={!a.canAttach} onClick={a.onAttachNearest} className={LINK}>{t("attachNearest")}</button>
        <button type="button" data-testid="editor-object-attach-pick" aria-pressed={a.picking} disabled={!a.canAttach} onClick={a.onPickToggle} className={LINK}>
          {a.picking ? t("attachPicking") : t("attachPick")}
        </button>
        <button type="button" data-testid="editor-object-centre" disabled={!a.canAttach} onClick={a.onCentre} className={LINK}>{t("attachCentre")}</button>
        {a.code && <button type="button" data-testid="editor-object-detach" onClick={a.onDetach} className={LINK}>{t("attachDetach")}</button>}
      </div>
      {hides && (
        <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-slate-600">
          <label className="flex items-center gap-1">
            <input type="checkbox" data-testid="editor-object-hide-circle" checked={!!hides.props.hideControlCircle} onChange={(e) => hides.onProps(stylePatch(hides.props, { hideControlCircle: e.target.checked }))} />{t("attachHideCircle")}
          </label>
          <label className="flex items-center gap-1">
            <input type="checkbox" data-testid="editor-object-hide-number" checked={!!hides.props.hideControlNumber} onChange={(e) => hides.onProps(stylePatch(hides.props, { hideControlNumber: e.target.checked }))} />{t("attachHideNumber")}
          </label>
        </div>
      )}
    </div>
  );
}

/** Opacity on an image, a map text and a white-out; blend and rotation on the first two; flip, size, crop on an image (J7); knockout on an image (J15); keep clear of cut-outs on a white-out (J22). */
function Style(p: ObjectSectionProps & { onStyle: NonNullable<ObjectSectionProps["onStyle"]> }) {
  const o = p.object;
  if (o.kind !== "image" && o.kind !== "text" && o.kind !== "whiteout") return null;
  const image = o.kind === "image";
  return (
    <StyleFields
      props={o.props}
      geometry={image ? o.geometry : undefined}
      show={{ blend: o.kind !== "whiteout", rotation: o.kind !== "whiteout", flip: image, size: image, crop: image, knockout: image, exceptCutouts: o.kind === "whiteout" }}
      aspectLock={p.aspectLock ?? true}
      onAspectLock={() => p.onAspectLock?.()}
      {...(image && p.cropMode ? { cropMode: p.cropMode } : {})}
      onChange={(next) => p.onStyle({ ...(next.props ? { props: next.props as Props } : {}), ...(next.geometry ? { geometry: next.geometry } : {}), shownProps: o.props })}
    />
  );
}

function KindProps(p: ObjectSectionProps) {
  const { t } = useTranslation("editor");
  const o = p.object;
  switch (o.kind) {
    case "oob_area":
      return (
        <div className="space-y-1">
          <label className="block text-[11px] text-slate-500">{t("propHatch")}
            <select data-testid="editor-prop-hatch" className={FIELD} value={o.props.hatch ?? "709"}
              onChange={(e) => p.onProps({ ...o.props, hatch: e.target.value as "709" | "710" })}>
              <option value="709">{t("hatch709")}</option>
              <option value="710">{t("hatch710")}</option>
            </select>
          </label>
          <label className="block text-[11px] text-slate-500">{t("propBorder")}
            <select data-testid="editor-prop-border" className={FIELD} value={o.props.border ?? "none"}
              onChange={(e) => p.onProps({ ...o.props, border: e.target.value as "none" | "solid" | "dashed" })}>
              <option value="none">{t("borderNone")}</option>
              <option value="solid">{t("borderSolid")}</option>
              <option value="dashed">{t("borderDashed")}</option>
            </select>
          </label>
        </div>
      );
    case "oob_line":
      return (
        <label className="block text-[11px] text-slate-500">{t("propSymbol")}
          <select data-testid="editor-prop-symbol" className={FIELD} value={o.props.symbol ?? "708"}
            onChange={(e) => p.onProps({ symbol: e.target.value as "708" | "711" })}>
            <option value="708">{t("symbol708")}</option>
            <option value="711">{t("symbol711")}</option>
          </select>
        </label>
      );
    case "text":
      return <TextProps props={o.props} onProps={p.onProps} />;
    case "toner_saver":
      return (
        <div className="space-y-1">
          <label className="block text-[11px] text-slate-500">{t("propMargin")}
            <input data-testid="editor-prop-margin" type="number" min={0} step={1} className={FIELD} defaultValue={o.props.marginMm ?? TONER_MARGIN_MM}
              onBlur={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v >= 0 && v !== o.props.marginMm) p.onProps({ ...o.props, marginMm: v }); }} />
          </label>
          {p.onRegenerate && (
            <button type="button" data-testid="editor-toner-regenerate" onClick={p.onRegenerate}
              className="w-full px-2 py-1 rounded-md border border-purple-200 text-purple-700 hover:bg-purple-50 cursor-pointer">
              {t("regenerateHull")}
            </button>
          )}
        </div>
      );
    case "filter_region":
      return <FilterProps props={o.props} document={p.document} filter={p.filter} onProps={p.onProps} />;
    default:
      return null;
  }
}

function TextProps({ props, onProps }: { props: Extract<Obj, { kind: "text" }>["props"]; onProps: (p: Props) => void }) {
  const { t } = useTranslation("editor");
  return (
    <div className="space-y-1">
      <label className="block text-[11px] text-slate-500">{t("propText")}
        <input data-testid="editor-prop-text" className={FIELD} defaultValue={props.text} key={props.text}
          onBlur={(e) => { if (e.target.value !== props.text) onProps({ ...props, text: e.target.value }); }}
          onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
      </label>
      <label className="block text-[11px] text-slate-500">{t("propFontSize")}
        <input data-testid="editor-prop-font-size" type="number" min={0.5} max={100} step={0.5} className={FIELD} defaultValue={props.fontSizeMm} key={props.fontSizeMm}
          onBlur={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v > 0 && v <= 100 && v !== props.fontSizeMm) onProps({ ...props, fontSizeMm: v }); }} />
      </label>
    </div>
  );
}

type Pick3 = "all" | "symbols" | "colours";

/** A ref callback setting a checkbox's `indeterminate` (React has no prop for it). */
const indeterminate = (on: boolean) => (el: HTMLInputElement | null) => { if (el) el.indeterminate = on; };

function FilterProps({ props, document, filter, onProps }: { props: FilterProps; document: ObjectSectionProps["document"]; filter: ObjectSectionProps["filter"]; onProps: (p: Props) => void }) {
  const { t } = useTranslation("editor");
  const [query, setQuery] = useState("");
  const [otherOpen, setOtherOpen] = useState(false);
  const by: Pick3 = props.symbols === "all" ? "all" : Array.isArray(props.symbols) ? "symbols" : "colours";
  const pickedList = Array.isArray(props.symbols) ? props.symbols : typeof props.symbols === "object" ? props.symbols.colours : [];
  const picked = new Set(pickedList);
  // One entry per heading (§7 "filter region"): variants and duplicates merged, hidden / unused symbols left out.
  const shown = useMemo(() => filterGroups(filter?.groups ?? [], query), [filter?.groups, query]);
  const main = shown.filter((g) => !g.other);
  const other = shown.filter((g) => g.other);
  const set = (next: Partial<FilterProps>) => onProps({ ...props, ...next });
  const toggleColour = (i: number) => {
    const next = new Set(picked);
    if (next.has(i)) next.delete(i); else next.add(i);
    set({ symbols: { colours: [...next].sort((a, b) => a - b) } });
  };
  const row = (g: SymbolGroup) => {
    const state = groupState(g, picked);
    const src = filter?.swatchUrl(g) ?? null;
    return (
      <li key={g.code}>
        <label className="flex items-center gap-1.5 px-1.5 py-0.5 hover:bg-slate-50" title={g.members.map((i) => document?.symbols[i]?.code).join(", ")}>
          <input type="checkbox" data-testid={`editor-filter-symbol-${g.code}`} data-members={g.members.join(",")} checked={state === "all"}
            ref={indeterminate(state === "some")} onChange={() => set({ symbols: toggleGroup(pickedList, g) })} />
          {src
            ? <img data-testid="editor-filter-swatch" src={src} alt="" loading="lazy" className="w-5 h-5 shrink-0 object-contain" />
            : <span className="w-5 h-5 shrink-0" />}
          <span className="font-mono text-[10px] text-slate-500">{g.code}</span>
          <span className="truncate">{g.name}</span>
        </label>
      </li>
    );
  };
  return (
    <div className="space-y-1.5">
      <label className="block text-[11px] text-slate-500">{t("propMode")}
        <select data-testid="editor-filter-mode" className={FIELD} value={props.mode} onChange={(e) => set({ mode: e.target.value as "clip" | "hide" })}>
          <option value="hide">{t("filterHide")}</option>
          <option value="clip">{t("filterClip")}</option>
        </select>
      </label>
      <label className="block text-[11px] text-slate-500">{t("filterBy")}
        <select data-testid="editor-filter-by" className={FIELD} value={by}
          onChange={(e) => set({ symbols: e.target.value === "all" ? "all" : e.target.value === "colours" ? { colours: [] } : [] })}>
          <option value="all">{t("filterAll")}</option>
          <option value="symbols">{t("filterSymbols")}</option>
          <option value="colours">{t("filterColours")}</option>
        </select>
      </label>
      <label className="flex items-center gap-1.5 text-[11px] text-slate-600">
        <input data-testid="editor-filter-invert" type="checkbox" checked={!!props.invert} onChange={(e) => set({ invert: e.target.checked || undefined })} />
        {t("filterInvert")}
      </label>
      <label className="flex items-center gap-1.5 text-[11px] text-slate-600" title={t("filterExceptCutoutsHint")}>
        <input data-testid="editor-filter-except-cutouts" type="checkbox" checked={!!props.exceptCutouts} onChange={(e) => set({ exceptCutouts: e.target.checked || undefined })} />
        {t("filterExceptCutouts")}
      </label>
      {filter && (
        <div>
          <button type="button" data-testid="editor-filter-pick" aria-pressed={filter.picking} onClick={filter.onPickToggle}
            className={`w-full px-2 py-1 rounded-md border cursor-pointer ${filter.picking ? "border-purple-400 bg-purple-50 text-purple-800" : "border-slate-200 text-slate-700 hover:bg-slate-50"}`}>
            {t("filterPick")}
          </button>
          {filter.picking && <p data-testid="editor-filter-pick-hint" className="mt-0.5 text-[10px] text-slate-500">{t("filterPickHint")}</p>}
          {filter.note && <p data-testid="editor-filter-pick-note" data-kind={filter.note.kind} className={`mt-0.5 text-[10px] ${filter.note.kind === "miss" ? "text-amber-700" : "text-slate-600"}`}>
            {filter.note.kind === "miss" ? t("filterPickMiss") : t(filter.note.kind === "added" ? "filterPickAdded" : "filterPickAlready", { label: filter.note.label })}
          </p>}
        </div>
      )}
      {by === "symbols" && (
        <div>
          <input data-testid="editor-filter-search" className={FIELD} placeholder={t("filterSearch")} value={query} onChange={(e) => setQuery(e.target.value)} />
          <ul data-testid="editor-filter-symbols" className="mt-1 max-h-48 overflow-y-auto border border-slate-100 rounded-md">
            {main.map(row)}
            {other.length > 0 && (
              <li>
                <button type="button" data-testid="editor-filter-other" aria-expanded={otherOpen || !!query} onClick={() => setOtherOpen((v) => !v)}
                  className="w-full text-left px-1.5 py-0.5 text-[10px] text-slate-500 hover:bg-slate-50 cursor-pointer">
                  {otherOpen || query ? "▾" : "▸"} {t("filterOther", { count: other.length })}
                </button>
                {(otherOpen || !!query) && <ul>{other.map(row)}</ul>}
              </li>
            )}
            {shown.length === 0 && <li className="px-1.5 py-0.5 text-[10px] text-slate-400">{t("filterNoMatch")}</li>}
          </ul>
        </div>
      )}
      {by === "colours" && (
        <ul className="max-h-40 overflow-y-auto border border-slate-100 rounded-md">
          {(document?.colours ?? []).map((c, index) => (
            <li key={index}>
              <label className="flex items-center gap-1.5 px-1.5 py-0.5 hover:bg-slate-50">
                <input type="checkbox" data-testid={`editor-filter-colour-${index}`} checked={picked.has(index)} onChange={() => toggleColour(index)} />
                <span className="w-3 h-3 shrink-0 rounded-sm border border-slate-300" style={{ background: render.cmykToHex(c.cmyk) }} />
                <span className="truncate">{c.name}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ScopeEditor({ scope, courses, classes, onScope }: {
  scope: Obj["scope"]; courses: ObjectSectionProps["courses"]; classes: ObjectSectionProps["classes"]; onScope: (s: Obj["scope"]) => void;
}) {
  const { t } = useTranslation("editor");
  const all = "all" in scope;
  const named = all ? { courses: [], classes: [] } : scope;
  const toggle = (key: "courses" | "classes", id: number) => {
    const list = named[key].includes(id) ? named[key].filter((x) => x !== id) : [...named[key], id];
    onScope({ ...named, [key]: list });
  };
  return (
    <fieldset data-testid="editor-scope" className="space-y-1">
      <legend className="text-[11px] text-slate-500">{t("scope")}</legend>
      <label className="flex items-center gap-1.5 text-slate-600">
        <input type="checkbox" data-testid="editor-scope-all" checked={all}
          onChange={(e) => onScope(e.target.checked ? { all: true } : { courses: [], classes: [] })} />
        {t("scopeAll")}
      </label>
      {!all && (
        <div className="max-h-32 overflow-y-auto border border-slate-100 rounded-md px-1.5 py-0.5">
          {courses.map((c) => (
            <label key={`c${c.id}`} className="flex items-center gap-1.5">
              <input type="checkbox" data-testid={`editor-scope-course-${c.id}`} checked={named.courses.includes(c.id)} onChange={() => toggle("courses", c.id)} />
              {c.name}
            </label>
          ))}
          {classes.length > 0 && <div className="text-[10px] text-slate-400 mt-1">{t("scopeClasses")}</div>}
          {classes.map((c) => (
            <label key={`k${c.id}`} className="flex items-center gap-1.5">
              <input type="checkbox" data-testid={`editor-scope-class-${c.id}`} checked={named.classes.includes(c.id)} onChange={() => toggle("classes", c.id)} />
              {c.name}
            </label>
          ))}
          {named.courses.length === 0 && named.classes.length === 0 && <p className="text-[10px] text-amber-700">{t("scopeParked")}</p>}
        </div>
      )}
    </fieldset>
  );
}

/**
 * Several course objects selected (J16, docs/course-editor.md §7 "Multi-selection"): the count, the style fields
 * the objects share when they are all one styled kind (an edit sets that field on every one; the fields show the
 * first object's values), the scope they share (which courses and classes they appear in), *Duplicate* and *Delete*.
 * Each action is one undo entry; the page writes.
 */
export function ObjectMultiSection({ objects, courses, classes, listsReady, onStyleAll, onScopeAll, resetKey, onDuplicate, onDelete, busy }: {
  objects: readonly Obj[];
  courses: ObjectSectionProps["courses"];
  classes: ObjectSectionProps["classes"];
  /** The course and class lists have loaded: until then the scope boxes are off (an *All courses* member's expansion needs them). */
  listsReady: boolean;
  /** The props the first object would get from the edit; the page applies the difference to all of them. */
  onStyleAll: (next: Props) => void;
  /** Each member's scope after a click, in the members' order; the page writes the ones that changed. */
  onScopeAll: (next: Scope[]) => void;
  /** Bumped when a write failed: the scope boxes drop their optimistic values. */
  resetKey?: number;
  onDuplicate: () => void;
  onDelete: () => void;
  busy: boolean;
}) {
  const { t } = useTranslation("editor");
  const first = objects[0];
  const kind = first && objects.every((o) => o.kind === first.kind) ? first.kind : null;
  const styled = kind === "image" || kind === "text" || kind === "whiteout";
  const btn = "w-full px-2 py-1 rounded-md border text-xs cursor-pointer disabled:opacity-40";
  return (
    <div data-testid="editor-object-multi" data-count={objects.length} data-kind={kind ?? "mixed"} className="px-2.5 py-1.5 space-y-1.5">
      <p className="text-slate-600">{t("objectsSelected", { count: objects.length })}</p>
      {styled && first && (
        <StyleFields
          props={first.props as never}
          show={{ blend: kind !== "whiteout", rotation: kind !== "whiteout", flip: kind === "image", knockout: kind === "image", exceptCutouts: kind === "whiteout" }}
          aspectLock
          onAspectLock={() => {}}
          testIdPrefix="editor-object-multi-style"
          onChange={(next) => { if (next.props) onStyleAll(next.props as Props); }}
        />
      )}
      <MultiScopeEditor objects={objects} courses={courses} classes={classes} onScopeAll={onScopeAll} resetKey={resetKey} disabled={busy || !listsReady} />
      <button type="button" data-testid="editor-object-multi-duplicate" disabled={busy} onClick={onDuplicate} className={`${btn} border-slate-200 text-slate-700 hover:bg-slate-50`}>
        {t("objectsDuplicate", { count: objects.length })}
      </button>
      <button type="button" data-testid="editor-object-multi-delete" disabled={busy} onClick={onDelete} className={`${btn} border-red-200 text-red-600 hover:bg-red-50`}>
        {t("objectsDelete", { count: objects.length })}
      </button>
    </div>
  );
}

/**
 * The scope boxes of a multi-selection (docs/course-editor.md §7 "Multi-selection"): as the single object's, each box
 * on when every member is on it and mixed (indeterminate) when some are (`lib/editor/multi-scope.ts`); a click sets
 * it on every member. Optimistic until the members' tokens change; off while a write is in flight (a second click
 * would start from scopes the page has not seen yet). A click leaves the focus on the map's keys (Ctrl+Z, Delete).
 */
function MultiScopeEditor({ objects, courses, classes, onScopeAll, resetKey, disabled }: {
  objects: readonly Obj[]; courses: ObjectSectionProps["courses"]; classes: ObjectSectionProps["classes"];
  onScopeAll: (next: Scope[]) => void; resetKey?: number; disabled: boolean;
}) {
  const { t } = useTranslation("editor");
  const versions = objects.map((o) => `${o.id}:${o.version}`).join(",");
  const [pending, setPending] = useState<{ versions: string; scopes: Scope[] } | null>(null);
  useEffect(() => { setPending(null); }, [resetKey]);
  const scopes = pending && pending.versions === versions ? pending.scopes : objects.map((o) => o.scope);
  const every = { courses: courses.map((c) => c.id), classes: classes.map((c) => c.id) };
  const apply = (next: Scope[]) => { setPending({ versions, scopes: next }); onScopeAll(next); };
  const all = allState(scopes);
  const box = (testId: string, state: TriState, onChange: () => void) => (
    <input type="checkbox" data-testid={testId} data-state={state} checked={state === "on"} disabled={disabled} ref={indeterminate(state === "some")}
      onChange={(e) => { e.currentTarget.blur(); onChange(); }} />
  );
  const entry = (key: ScopeKey, c: { id: number; name: string }, prefix: string) => (
    <label key={`${key}${c.id}`} className="flex items-center gap-1.5">
      {box(`editor-object-multi-scope-${prefix}-${c.id}`, entryState(scopes, key, c.id), () => apply(toggleEntry(scopes, key, c.id, every)))}
      {c.name}
    </label>
  );
  const parked = scopes.some((s) => !("all" in s) && s.courses.length === 0 && s.classes.length === 0);
  return (
    <fieldset data-testid="editor-object-multi-scope" className="space-y-1">
      <legend className="text-[11px] text-slate-500">{t("scope")}</legend>
      <label className="flex items-center gap-1.5 text-slate-600">
        {box("editor-object-multi-scope-all", all, () => apply(toggleAll(scopes)))}
        {t("scopeAll")}
      </label>
      {all !== "on" && (
        <div className="max-h-32 overflow-y-auto border border-slate-100 rounded-md px-1.5 py-0.5">
          {courses.map((c) => entry("courses", c, "course"))}
          {classes.length > 0 && <div className="text-[10px] text-slate-400 mt-1">{t("scopeClasses")}</div>}
          {classes.map((c) => entry("classes", c, "class"))}
          {parked && <p className="text-[10px] text-amber-700">{t("scopeParked")}</p>}
        </div>
      )}
    </fieldset>
  );
}
