/**
 * Layout mode (docs/course-layout.md §2–4; research 08 §4.6, §5.3, §5.4;
 * 05 §5.12): the sheet as the view. The page is drawn on the GL canvas
 * through the composer's own input (`courseMap.resolveSheet` → the course
 * layer with the sheet's layout objects, the page part over it, the map
 * clipped to the frame), the paper, margin and frame on the UI layer.
 *
 * - Scope: a sheet — the shown entry of the Maps list (K1, §2 "What is
 *   shown": the entry last picked while it is in the list and the course is
 *   the one it was picked under, else the selected course's; `?sheet=` and
 *   a sheet a write opens are picked the same way) — edits its own objects,
 *   block, print scale and window centre; the template's objects are drawn
 *   locked, with a link to the template; a template (`?template=`) edits
 *   the template, previewed with the selected course, with Back to the map
 *   it was opened from.
 * - One gesture, one write, one undo entry (docs/course-editor.md §3):
 *   `courseMap.saveLayout` in sheet scope, `mapTemplate.update` in
 *   template scope — whole snapshots sent with the row's version token;
 *   a stale one is the refresh notice (docs/course-layout.md §2).
 * - Shared page objects (K6a, docs/course-layout.md §3 "In Layout mode"): a
 *   map draws the ones in its scope and on its paper under its own objects.
 *   Each is a row of its own: a gesture on one is one `pageObject.update`
 *   with its own undo entry, never part of the map's snapshot.
 * - Course edits are locked: the binding is exclusive and the keys are
 *   Layout's own.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { defaultMapAppearance, paperKeyOf, validateCourseMap, type CourseMapDocument, type CourseMapObject, type PageObjectScope, type SharedPageObject } from "@oxygen/shared";
import { trpc } from "../../../lib/trpc";
import { EditorConflict, UndoLost, UndoSkipped, type EditorWrites, type PageObjectShared, type PageObjectUnshared } from "../../../lib/editor/write-client";
import type { EventClient } from "../../../lib/trpc";
import type { MapViewerEditorProps, ToolPointer } from "../../../components/MapViewer";
import { descriptionRect, gridSnap, pageBounds, pathFromView, pathRule, toPage, type SheetGeometry } from "../../../lib/editor/layout";
import { readClipboard, refusal, writeClipboard, type Refusal } from "../../../lib/editor/clipboard";
import { deleteVertex, type Vertex } from "../../../lib/editor/geometry-edit";
import type { Gesture } from "../tools/bindings";
import { step as polygonStep } from "../tools/polygon";
import { constrainDescription } from "../../../lib/map-layout-editor";
import { useMediaQuery } from "../../../hooks/useMediaQuery";
import { checkInbound, fetchIfIdle } from "../../../lib/editor/url";
import { ALL_CONTROLS_KEY, canvasViewOf, entryOf, entryOfSheet, keptPick, mapsListOf, pickOf, setterScopeOfEntry, shownEntryOf, type MapsCourse, type MapsEntry, type MapsGroup, type MapsPick } from "../../../lib/editor/maps-list";
import { LAYOUT_KEYS, layoutBinding, type LayoutChange, type LayoutGesture, type LayoutSelection, type LayoutTarget, type LayoutTool, type PlaceKind } from "../layout/bindings";
import { LayoutInspector } from "../layout/LayoutInspector";
import { GraphicsSection, LayoutRail } from "../layout/LayoutRail";
import { ClubTemplatesSection, TemplateKeySection } from "../layout/KeySections";
import { NoSheetActions, SheetActions, TemplateActions } from "../layout/SheetActions";
import { SetterSection } from "../layout/SetterSection";
import { useCapabilities } from "../../../context/CapabilitiesContext";
import { NO_OVERLAY, canShare, drawnOn, leavesNoMap, sharedShown, withAdded, withPending, withRemoved, withReply, withoutPending, type ScopeMap, type SharedOverlay } from "../layout/shared";
import { duplicatePageObject, geometryOf, layoutRequestOf, pastePageObject, pathObject, placeObject, scopeObjects, sheetKeyOf, snapshotOf, styleChangeOf, templateWriteOf, transformPathOf, withEditable, type EditorSheet, type PathTransform, type LayoutSnapshot } from "../layout/model";

type Pt = { x: number; y: number };

export interface LayoutModeArgs {
  enabled: boolean;
  nameId: string;
  /** The editor's course (its seq): the template's preview course, a new sheet's name. */
  course: { id: number; name: string } | null;
  /** The editor's course as the Maps list has it (a variant course's root; its seq): whose entry is shown when nothing was picked. */
  selectedCourseId: number | null;
  /** `course.list` (the Maps list's courses); undefined until it has answered. */
  courses: readonly MapsCourse[] | undefined;
  /** The course list has answered or failed, and the URL's `course=` has been taken: a `sheet=` is picked only then. */
  courseReady: boolean;
  /** Picking a map that has a course selects that course for the other modes too. */
  onPickCourse: (courseId: number) => void;
  /** A root's variant the sheet is drawn as (F8; `courseMap.resolveSheet { variantKey }`); null otherwise. */
  variantKey?: string | null;
  /** One write, through the page's pending count and error line; `undefined` when it failed. */
  run: <T>(op: () => Promise<T>) => Promise<T | undefined>;
  /** The editor's writes (one per row in flight, D6 undo guard) and its client pinned to the editor's event (MC-17). */
  writes: EditorWrites;
  client: EventClient;
  /** `ranAs`: the op `run` ran for the entry, when not `redo` itself (its rows are the entry's D6 guard). */
  record: (undo: () => Promise<unknown>, redo: () => Promise<unknown>, ranAs?: () => Promise<unknown>) => unknown;
  /** Why a paste was refused (J12), shown on the page's error line; a course object's entry is `clipboardWrongTypePage`. */
  notify?: (why: Refusal | "clipboardWrongTypePage" | "clipboardGraphicsUnknown") => void;
  /** The viewer's centre in paper mm, where a paste lands with the pointer off the map (J12). */
  viewCentre?: () => Pt | null;
}

export interface LayoutMode {
  /** The viewer props Layout mode replaces Course mode's with. */
  editor: MapViewerEditorProps;
  rail: ReactNode;
  inspector: ReactNode;
  /** `I`'s graphics library while the tool is armed, else null: the page puts it first in the panel (K3). */
  graphics: ReactNode;
  /** The sheet's course only, as it prints (a course sheet); every control on the all-controls sheet. */
  courseOnly: boolean;
  /** Layout's keys; true when handled. */
  onKey: (e: KeyboardEvent) => boolean;
  /** Open a sheet or a template (deep links, the inspector's template link, a sheet a write made); null: back from a template. */
  open: (target: LayoutTarget | null) => void;
  /** The Maps list (K1): its groups, the shown entry (null with nothing shown or in a template), a pick. */
  maps: { groups: readonly MapsGroup[]; shown: MapsEntry | null; /** The lists have answered and nothing is waiting to be picked. */ ready: boolean; pick: (entry: MapsEntry) => void };
  /** Show *All controls* (an old `mode=layout&view=all` link; Layout entered from view All). */
  pickAllControls: () => void;
  /** The open template: its name and the entry Back returns to (null: none to return to). */
  template: { name: string; back: MapsEntry | null } | null;
  /** Whether the shown map prints a course (`canvasViewOf`, K2): "all" for All controls and every setter map. */
  canvasView: "course" | "all";
  /** The sheet key of the top bar's course-info popover (§2; P2). */
  sheetKey: string | null;
  /** The shown sheet (its seq) for Export ▾ "This sheet"; null on a template or without a sheet. */
  sheetSeq: number | null;
  /** What Layout shows, for the URL's `sheet=` / `template=` (F31); null until it has loaded or with nothing to show. */
  shown: LayoutTarget | null;
  /** False while an opened sheet or template is still being checked against the event's (F31). */
  settled: boolean;
}

/** Layout mode's silent offline-print refresh starts this long after the mode opens (G17). */
const LAYOUT_OFFLINE_DELAY_MS = 5_000;

interface WriteTarget { key: string; scope: "sheet" | "template"; sheetSeq: number | null; templateSeq: number }

export function useLayoutMode(a: LayoutModeArgs): LayoutMode {
  const utils = trpc.useUtils();
  const { client } = a;
  const coarse = useMediaQuery("(pointer: coarse)");
  const canEdit = useCapabilities().has("courses.edit");
  const { t } = useTranslation("editor");
  // ─── What is shown (K1, docs/course-layout.md §2): one pick, one rule ──
  const [pick, setPick] = useState<MapsPick | null>(null);
  /** The open template and the pick Back returns to (the map shown when the first template was opened). */
  const [template, setTemplate] = useState<{ seq: number; from: MapsPick | null } | null>(null);
  /** A sheet (a link's, or one a write just made) or an entry to pick once the list has it. */
  const [wanted, setWanted] = useState<{ sheet: number } | { key: string } | null>(null);

  // G17 (course-print.md §8.6 "Offline"): opening Layout mode refreshes the event's offline print store,
  // silently — online only, at most every 30 min, no sheet created — a moment after it opened.
  useEffect(() => {
    if (!a.enabled || !a.nameId) return;
    const timer = setTimeout(() => {
      void import("../../../print/offline-prepare")
        .then((m) => m.prepareOfflinePrint(a.nameId, { auto: true }))
        .catch((err: unknown) => console.warn("offline print: Layout mode's refresh failed", err));
    }, LAYOUT_OFFLINE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [a.enabled, a.nameId]);

  const sheets = trpc.courseMap.list.useQuery(undefined, { enabled: a.enabled });
  // F31: an opened sheet or template that is not this event's gives way to the default (and leaves the URL);
  // a miss in the persisted cache waits for a fetch (a sheet made since the last visit, `checkInbound`).
  const templates = trpc.mapTemplate.list.useQuery(undefined, { enabled: a.enabled && !!template });
  const templateKnown = !template ? true : checkInbound(!!templates.data?.some((r) => r.seq === template.seq), templates);
  useEffect(() => {
    if (templateKnown === false) setTemplate(null);
    else if (templateKnown === null && template && a.enabled) fetchIfIdle(templates);
  }, [templateKnown, template, templates, a.enabled]);
  const groups = useMemo(() => mapsListOf(sheets.data ?? [], a.courses ?? []), [sheets.data, a.courses]);
  /** Both lists have answered (or failed: the list is then what there is). */
  const listReady = (sheets.data !== undefined || sheets.isError) && a.courseReady;
  // A wanted sheet or entry is picked once the list has it, and brings its course; one that is not the event's is
  // dropped — after a fetch since the page mounted, as every inbound param (`checkInbound`).
  const { selectedCourseId, onPickCourse } = a;
  useEffect(() => {
    if (!wanted || !a.enabled || !listReady) return;
    const entry = "sheet" in wanted ? entryOfSheet(groups, wanted.sheet) : entryOf(groups, wanted.key);
    if (entry) {
      setPick(pickOf(entry, selectedCourseId));
      setWanted(null);
      if (entry.course !== null && entry.course !== selectedCourseId) onPickCourse(entry.course);
      return;
    }
    const known = checkInbound(false, sheets);
    if (known === false) setWanted(null);
    else fetchIfIdle(sheets);
  }, [wanted, a.enabled, listReady, groups, selectedCourseId, onPickCourse, sheets]);
  // A pick lapses when the editor's course moves away from the one it was made under (state adjusted while rendering:
  // a pick and the course it brings are set in one batch, so this never sees them apart).
  if (keptPick(pick, selectedCourseId) !== pick) setPick(null);
  const shownEntry = template || wanted || !listReady ? null : shownEntryOf(groups, pick, selectedCourseId);
  // A template is resolved only once it is known to be the event's (F31: no request for a stale link's template);
  // a sheet without a template has nothing to resolve (the inspector offers *Create sheet*).
  const input = !a.enabled ? null
    : template ? (templateKnown === true ? { templateSeq: template.seq, ...(a.course ? { courseSeq: a.course.id } : {}) } : null)
    : shownEntry && shownEntry.sheet !== null && !shownEntry.noLayout ? { seq: shownEntry.sheet, ...(a.variantKey ? { variantKey: a.variantKey } : {}) }
    : null;
  const key = input ? JSON.stringify(input) : "";
  const query = trpc.courseMap.resolveSheet.useQuery(input ?? { seq: 1 }, { enabled: a.enabled && !!input });
  const data: EditorSheet | null = input && query.data ? query.data : null;
  /** An old class row (K14, docs/course-layout.md §6 "Old class rows"): shown, printed and deleted, never changed. */
  const frozen = data ? data.scope === "sheet" && data.sheet?.classSeq != null : shownEntry?.frozen === true;

  // ─── The snapshot: stored, the last write until the refetch has it, a drag's preview ──
  // `seq`: the gesture (or undo step) the snapshot is from; a write's reply never replaces a newer gesture's (CRS-053).
  // `since`: the stored token the local chain of snapshots was built on (a gesture writes on this client's own chain from it).
  const [local, setLocal] = useState<{ key: string; snap: LayoutSnapshot; at: number; seq: number; since?: string } | null>(null);
  const localSeq = useRef(0);
  const [draft, setDraft] = useState<LayoutSnapshot | null>(null);
  const base = useMemo(() => (data ? snapshotOf(data) : null), [data]);
  const fromLocal = !!local && local.key === key && query.dataUpdatedAt <= local.at;
  const stored = fromLocal ? local!.snap : base;
  /** The token `stored` was built on (the write's `since`). */
  const storedSince = fromLocal ? local!.since : data ? (data.scope === "sheet" && data.sheet ? data.sheet.version : data.template.version) : undefined;
  const snap = draft ?? stored;
  const geometry: SheetGeometry | null = useMemo(() => (data && snap ? geometryOf(data, snap) : null), [data, snap]);
  const scoped = useMemo(() => (data && snap ? scopeObjects(data, snap) : { editable: [], locked: [] }), [data, snap]);

  // ─── Shared page objects (K6a): the read's rows, under what this client wrote since ──
  // Seqs are an event's: what this client wrote is kept with the event it wrote it in.
  const [overlayOf, setOverlayOf] = useState<{ event: string; overlay: SharedOverlay }>({ event: a.nameId, overlay: NO_OVERLAY });
  const overlay = overlayOf.event === a.nameId ? overlayOf.overlay : NO_OVERLAY;
  const { nameId } = a;
  const setOverlay = useCallback((next: (o: SharedOverlay) => SharedOverlay) => {
    setOverlayOf((s) => ({ event: nameId, overlay: next(s.event === nameId ? s.overlay : NO_OVERLAY) }));
  }, [nameId]);
  /** A drag's preview of one shared object. */
  const [sharedDraft, setSharedDraft] = useState<{ id: number; object: CourseMapObject } | null>(null);
  /** The shown map as a scope reads it (K6b): its kind and course, from the Maps list's rows. Null for a template's view. */
  const sheetSeq = data?.scope === "sheet" ? data.sheet?.seq ?? null : null;
  const scopeMap: ScopeMap | null = useMemo(() => {
    const row = sheetSeq === null ? undefined : (sheets.data ?? []).find((r) => r.seq === sheetSeq);
    return row ? { kind: row.kind, courseId: row.courseId, classId: row.class?.seq ?? null } : null;
  }, [sheets.data, sheetSeq]);
  /** The shared rows the page has: what a commit is built on. A template's view draws none. */
  const sharedStored = useMemo(
    () => (data?.scope === "sheet" ? sharedShown(data.sharedObjects, overlay, key, query.dataUpdatedAt, scopeMap ?? undefined) : []),
    [data, overlay, key, query.dataUpdatedAt, scopeMap],
  );
  /**
   * A share or an unshare is in flight (K6b): no gesture, field or key of the page writes until it has answered (a
   * drag shows and is dropped). Either moves an object between the map's own objects and the shared rows, and a
   * layout write built on the page as it was before would put the object back, or drop it, behind the move.
   */
  const [moving, setMoving] = useState(false);
  const movingRef = useRef(false);
  /** What *Drawn with* shows while its write is on its way: the scope asked for (null: this map only), for the selection it was asked on. */
  const [askedWith, setAskedWith] = useState<{ sel: string | null; scope: PageObjectScope<number> | null } | null>(null);
  /**
   * How many shares and unshares this page has seen through (a panel box, an undo, a redo). A layout write is built
   * on the page as one render showed it: one built before the last move is dropped, where it is asked for and again
   * where it is sent (a gesture waits behind an undo in flight, and a paste behind its graphics list).
   */
  const [moves, setMoves] = useState(0);
  const movesRef = useRef(0);
  /** A scope change of a shared object is on its way: the boxes wait for it, so each change is made on the stored scope. */
  const scopingRef = useRef(false);
  const keyRef = useRef(key);
  useEffect(() => { keyRef.current = key; }, [key]);
  /** As drawn: with a drag's preview. */
  const sharedDrawn = useMemo(
    () => (sharedDraft ? sharedStored.map((r) => (r.id === sharedDraft.id ? { ...r, object: sharedDraft.object } : r)) : sharedStored),
    [sharedStored, sharedDraft],
  );

  const [selection, setSelection] = useState<LayoutSelection>(null);
  const selectionRef = useRef(selection);
  useEffect(() => { selectionRef.current = selection; }, [selection]);
  /** The selection as a key: an own object by its id, a shared one by its row (their ids may be equal). */
  const selKey = selection?.kind === "object" ? `o:${selection.id}` : selection?.kind === "shared" ? `s:${selection.id}` : null;
  /** The selected object's body as drawn: the scope's own, or a shared row's. */
  const selectedObject = selection?.kind === "object" ? scoped.editable.find((o) => o.id === selection.id) ?? null
    : selection?.kind === "shared" ? sharedDrawn.find((r) => r.id === selection.id)?.object ?? null : null;
  /** The selected path's focused vertex (a click on its handle), keyed by the selection so a selection change drops it. */
  const [focus, setFocus] = useState<{ key: string; index: number } | null>(null);
  const [tool, setTool] = useState<LayoutTool>({ kind: "select" });
  const [snapping, setSnapping] = useState(false);
  /** The image size lock (J8): the style fields' size and an image corner drag (Shift inverts); Layout's own, on by default. */
  const [aspectLock, setAspectLock] = useState(true);
  /** The image in crop mode (J9), keyed by the selection: a selection or tool change ends it. Page state, not an undo step. */
  const [cropModeOf, setCropModeOf] = useState<string | null>(null);
  /** The id of the image in crop mode, as the binding and the panel name it. */
  const cropMode = cropModeOf !== null && cropModeOf === selKey && tool.kind === "select" && selectedObject ? selectedObject.id : null;
  const setCropMode = useCallback((id: string | null) => setCropModeOf(id === null ? null : selKey), [selKey]);
  // Another selection, a tool or a delete leaves crop mode for good (J9 review (2)), not until the image is reselected.
  useEffect(() => { if (cropModeOf !== null && cropMode === null) setCropModeOf(null); }, [cropModeOf, cropMode]);
  // The graphics' pixel sizes, for a placed image's aspect (the picker's query, cached).
  const graphicsList = trpc.graphics.list.useQuery(undefined, { enabled: a.enabled });
  const gesture = useRef<LayoutGesture>(null);
  /** `P`'s drawing (the course editor's area flow): its gesture and hover, paper mm. */
  const drawGesture = useRef<Gesture>(null);
  const [drawHover, setDrawHover] = useState<Pt | null>(null);
  const [viewRequest, setViewRequest] = useState<MapViewerEditorProps["viewRequest"]>(null);
  useEffect(() => { setSelection(null); setTool({ kind: "select" }); setDraft(null); setSharedDraft(null); }, [key]);

  const fit = useCallback(() => {
    if (geometry) setViewRequest((v) => ({ key: (v?.key ?? 0) + 1, bounds: pageBounds(geometry) }));
  }, [geometry]);
  // A new sheet opens fitted, upright.
  const fitted = useRef("");
  useEffect(() => {
    if (!a.enabled) { fitted.current = ""; return; }
    if (geometry && fitted.current !== key) { fitted.current = key; fit(); }
  }, [a.enabled, geometry, key, fit]);

  // ─── Writes ──────────────────────────────────────────────
  // The newest token seen per sheet / template (docs/course-layout.md §2): reads and write results raise it.
  // The editor's own writes and token book (CRS-053, D6): one sheet / template write in flight per row.
  const { writes } = a;
  const versions = writes.versions;
  useEffect(() => {
    if (!data) return;
    if (data.sheet) versions.seed("sheet", data.sheet.seq, data.sheet.version);
    versions.seed("template", data.template.seq, data.template.version);
    for (const r of data.sharedObjects) versions.seed("pageObject", r.id, r.version);
  }, [data, versions]);
  const writeTarget: WriteTarget | null = data
    ? { key, scope: data.scope, sheetSeq: data.sheet?.seq ?? null, templateSeq: data.template.seq }
    : null;
  const save = useCallback(async (w: WriteTarget, s: LayoutSnapshot, gesture?: number, since?: string) => {
    const seq = gesture ?? ++localSeq.current;
    const kind = w.scope === "sheet" && w.sheetSeq !== null ? "sheet" : "template";
    const id = kind === "sheet" ? w.sheetSeq! : w.templateSeq;
    let wrote: { version: string };
    try {
      if (kind === "sheet") {
        wrote = await writes.writeRow("sheet", id, (baseVersion) => client.courseMap.saveLayout.mutate({
          // The template's objects are locked here and not written: a sheet gesture never touches the template.
          id, windowCenter: s.centre, printScale: s.printScale, description: s.description, objects: s.sheetObjects,
          controlNames: s.controlNames,
          baseVersion,
        }), since);
      } else {
        wrote = await writes.writeRow("template", id, (baseVersion) => client.mapTemplate.update.mutate({ id, ...templateWriteOf(s), baseVersion }), since);
      }
    } catch (e) {
      // Another setter wrote the sheet or template: refresh and redo (no merge of whole snapshots), or the undo is skipped (D6).
      if (e instanceof EditorConflict || e instanceof UndoSkipped) void utils.courseMap.resolveSheet.invalidate();
      throw e;
    }
    // Writes of one sheet go one at a time: a later gesture's optimistic snapshot stays until its own reply.
    setLocal((l) => (l && l.seq > seq ? l : { key: w.key, snap: s, at: Date.now(), seq, since: (l?.key === w.key ? l.since : undefined) ?? since ?? wrote.version }));
    void utils.courseMap.resolveSheet.invalidate();
    void utils.courseMap.list.invalidate();
    void utils.mapTemplate.list.invalidate();
    return true;
  }, [client, utils, writes]);

  const { run, record } = a;
  /** One gesture: the whole snapshot written, one undo entry writing back the one it replaced. */
  const commit = useCallback(async (next: LayoutSnapshot) => {
    if (!writeTarget || !stored || frozen || movingRef.current || moves !== movesRef.current) return;
    const prev = stored, w = writeTarget, since = storedSince;
    const seq = ++localSeq.current;
    setLocal({ key: w.key, snap: next, at: Number.POSITIVE_INFINITY, seq, since });
    // Sent only if no share or unshare went through since `next` was built (an undo of one, while this waited).
    const first = async () => (moves === movesRef.current ? save(w, next, seq, since) : undefined);
    if ((await run(first)) === undefined) { setLocal((l) => (l?.seq === seq ? null : l)); return; }
    const redo = () => save(w, next);
    record(() => save(w, prev), redo, first);
  }, [writeTarget, stored, storedSince, save, run, record, moves, frozen]);

  const apply = useCallback((s: LayoutSnapshot, c: LayoutChange): LayoutSnapshot => {
    let next = s;
    if (c.centre) next = { ...next, centre: c.centre };
    if (c.description) next = { ...next, description: c.description };
    if (c.objects && data) next = withEditable(data, next, c.objects);
    return next;
  }, [data]);
  // ─── Shared page objects' writes (K6a): one row, one write, one undo entry ──
  /** Every map in the object's scope draws the new state: their reads and the list's issues are refetched. */
  const sharedWritten = useCallback(() => {
    void utils.courseMap.resolveSheet.invalidate();
    void utils.courseMap.list.invalidate();
  }, [utils]);
  const saveShared = useCallback(async (row: number, object: CourseMapObject, gesture?: number, since?: string) => {
    let wrote: SharedPageObject;
    try {
      // A row an undone delete made again is written as the row it is now (`EditorWrites.rowNow`).
      wrote = await writes.updatePageObject({ id: row, object }, since);
    } catch (e) {
      // Changed on another map or by another setter: refresh and redo (a body is never merged), or the undo is
      // skipped (D6). Any other refusal is read again too: the row may be gone (deleted by another setter).
      sharedWritten();
      throw e;
    }
    setOverlay((o) => withReply(o, wrote, gesture ?? ++localSeq.current));
    sharedWritten();
    return true;
  }, [writes, sharedWritten, setOverlay]);
  /** One gesture on a shared object: its body written, one undo entry writing back the one it replaced. */
  const commitShared = useCallback(async (id: number, next: CourseMapObject) => {
    const row = sharedStored.find((r) => r.id === id);
    if (!row || frozen || movingRef.current) return;
    // The row's token is the one its shown body was built on (a body in flight keeps the confirmed one).
    const prev = row.object, since = row.version;
    const seq = ++localSeq.current;
    setOverlay((o) => withPending(o, id, next, seq));
    const first = () => saveShared(id, next, seq, since);
    if ((await run(first)) === undefined) { setOverlay((o) => withoutPending(o, id, seq)); return; }
    record(() => saveShared(id, prev), () => saveShared(id, next), first);
  }, [sharedStored, saveShared, run, record, setOverlay, frozen]);
  /** Delete on a shared object (Q16): the row goes, from every map that draws it; undo makes it again (a new row). */
  const removeShared = useCallback(async (row: SharedPageObject) => {
    if (!data?.sheet || frozen || movingRef.current) return;
    const pageKey = key, body = { map: data.sheet.seq, object: row.object, scope: row.scope, z: row.z };
    const remove = async () => {
      const id = writes.rowNow("pageObject", row.id);
      try {
        await writes.removePageObject(id);
      } catch (e) {
        sharedWritten();
        throw e;
      }
      setOverlay((o) => withRemoved(o, id));
      sharedWritten();
      // `run` answers undefined for a write that failed.
      return true;
    };
    const remake = async () => {
      // Earlier undo steps of the object follow the new row, under D6 (`remakePageObject`).
      const made = await writes.remakePageObject(row.id, body);
      const at = Date.now();
      setOverlay((o) => withAdded(o, made, pageKey, at));
      sharedWritten();
      return true;
    };
    if ((await run(remove)) === undefined) return;
    record(remake, remove);
  }, [data, key, writes, sharedWritten, run, record, setOverlay, frozen]);

  // ─── Drawn with (K6b, §3): share, unshare, the scope ─────────────────────
  /** The page after a share: the object is a row, and no longer one of the map's own (`own`: the snapshot without it). */
  const shared = useCallback((w: WriteTarget, own: LayoutSnapshot, res: PageObjectShared) => {
    const at = Date.now();
    setMoves(++movesRef.current);
    setLocal({ key: w.key, snap: own, at, seq: ++localSeq.current, since: res.map.version });
    setOverlay((o) => withAdded(o, res.object, w.key, at));
    sharedWritten();
  }, [setOverlay, sharedWritten]);
  /** The page after an unshare: the row is gone and its body is the first of the map's own objects (`own`: the snapshot with it). */
  const unshared = useCallback((w: WriteTarget, own: LayoutSnapshot, row: number, res: PageObjectUnshared) => {
    setMoves(++movesRef.current);
    setLocal({ key: w.key, snap: own, at: Date.now(), seq: ++localSeq.current, since: res.map.version });
    setOverlay((o) => withRemoved(o, row));
    sharedWritten();
  }, [setOverlay, sharedWritten]);
  /**
   * An undo or redo step of a share or an unshare. Refused, the page reads again; refused for another reason than D6
   * (no network, a box without its cloud, a conflict, the row deleted elsewhere), the older steps of `rows` go with
   * it (`UndoLost`): they were made on the other side of the move, and the stack has dropped this step.
   */
  const step = useCallback((op: () => Promise<true>, rows: () => { kind: "sheet" | "pageObject"; id: number }[]) => async () => {
    try {
      return await op();
    } catch (e) {
      sharedWritten();
      void utils.courseMap.resolveSheet.invalidate();
      throw e instanceof UndoSkipped ? e : new UndoLost(rows(), e);
    }
  }, [sharedWritten, utils]);
  /** One share or unshare from the panel, with the page held until it has answered. */
  const move = useCallback(async <T,>(first: () => Promise<T>, asked: { sel: string | null; scope: PageObjectScope<number> | null }): Promise<T | undefined> => {
    movingRef.current = true;
    setMoving(true);
    setAskedWith(asked);
    try {
      const res = await run(first);
      // Refused: the page reads again (a stale token, or the object or the row is gone).
      if (res === undefined) sharedWritten();
      return res;
    } finally {
      movingRef.current = false;
      setMoving(false);
      setAskedWith(null);
    }
  }, [run, sharedWritten]);
  /**
   * *This map only* cleared: the map's own object becomes a shared row with `scope` (`pageObject.share`). Undo takes
   * it back (`unshare`, which puts it first among the map's own) and writes the layout as it was when the object was
   * not the bottom one; redo shares it again, as a new row the old one's steps follow.
   */
  const shareObject = useCallback(async (objectId: string, scope: PageObjectScope<number>) => {
    if (!data?.sheet || data.scope !== "sheet" || !stored || movingRef.current || scopingRef.current || moves !== movesRef.current) return;
    const w: WriteTarget = { key, scope: "sheet", sheetSeq: data.sheet.seq, templateSeq: data.template.seq };
    const map = data.sheet.seq, before = stored, since = storedSince;
    const own = scopeObjects(data, before).editable;
    const index = own.findIndex((o) => o.id === objectId);
    if (index < 0) return;
    const after = withEditable(data, before, own.filter((o) => o.id !== objectId));
    const at = { row: 0 };
    const first = async () => {
      // Asked before another share or unshare went through (an undo of one, while this waited): not sent, as `commit`.
      if (moves !== movesRef.current) return undefined;
      const res = await writes.sharePageObject({ map, objectId, scope }, { since });
      at.row = res.object.id;
      shared(w, after, res);
      return res;
    };
    const res = await move(first, { sel: `o:${objectId}`, scope });
    if (!res) return;
    // Still selected: it stays so, as the row it is now.
    const sel = selectionRef.current;
    if (keyRef.current === w.key && sel?.kind === "object" && sel.id === objectId) setSelection({ kind: "shared", id: res.object.id });
    const undo = async (): Promise<true> => {
      const row = writes.rowNow("pageObject", at.row);
      const back = await writes.unsharePageObject({ id: row, map });
      unshared(w, withEditable(data, before, [...own.filter((o) => o.id === objectId).map((o) => ({ ...o, id: back.objectId })), ...own.filter((o) => o.id !== objectId)]), row, back);
      // Where it was among the map's own, under the id it had.
      if (index > 0 || back.objectId !== objectId) await save(w, before);
      return true;
    };
    const redo = async (): Promise<true> => {
      const again = await writes.sharePageObject({ map, objectId, scope }, { was: at.row });
      shared(w, after, again);
      return true;
    };
    const rows = () => [{ kind: "sheet" as const, id: map }, { kind: "pageObject" as const, id: writes.rowNow("pageObject", at.row) }];
    record(step(undo, rows), step(redo, rows), first);
  }, [data, key, stored, storedSince, writes, move, shared, unshared, save, record, step, moves]);
  /**
   * *This map only* set on a shared object: the row is deleted and its body is the map's own (`pageObject.unshare`);
   * the other maps no longer draw it. Undo shares it again from this map with the scope and `z` it had, as a new row
   * the old one's steps follow.
   */
  const unshareObject = useCallback(async (row: SharedPageObject) => {
    if (!data?.sheet || data.scope !== "sheet" || !stored || movingRef.current || scopingRef.current || moves !== movesRef.current) return;
    const w: WriteTarget = { key, scope: "sheet", sheetSeq: data.sheet.seq, templateSeq: data.template.seq };
    const map = data.sheet.seq, before = stored, since = storedSince;
    const own = scopeObjects(data, before).editable;
    const at = { objectId: row.object.id };
    const withIt = (id: string) => withEditable(data, before, [{ ...row.object, id } as CourseMapObject, ...own]);
    const first = async () => {
      if (moves !== movesRef.current) return undefined;
      const res = await writes.unsharePageObject({ id: row.id, map }, { since });
      at.objectId = res.objectId;
      unshared(w, withIt(res.objectId), writes.rowNow("pageObject", row.id), res);
      return res;
    };
    const res = await move(first, { sel: `s:${row.id}`, scope: null });
    if (!res) return;
    const sel = selectionRef.current;
    if (keyRef.current === w.key && sel?.kind === "shared" && sel.id === row.id) setSelection({ kind: "object", id: res.objectId });
    const undo = async (): Promise<true> => {
      const res = await writes.sharePageObject({ map, objectId: at.objectId, scope: row.scope }, { was: row.id });
      // The object is a row again from here, whatever becomes of its place: the page follows before the second write.
      shared(w, before, res);
      // A share puts the row on top of the event's shared objects: back to the place it had.
      if (res.object.z !== row.z) {
        const placed = await writes.updatePageObject({ id: res.object.id, z: row.z });
        setOverlay((o) => withReply(o, placed));
        sharedWritten();
      }
      return true;
    };
    const redo = async (): Promise<true> => {
      const now = writes.rowNow("pageObject", row.id);
      const again = await writes.unsharePageObject({ id: now, map });
      at.objectId = again.objectId;
      unshared(w, withIt(again.objectId), now, again);
      return true;
    };
    const rows = () => [{ kind: "sheet" as const, id: map }, { kind: "pageObject" as const, id: writes.rowNow("pageObject", row.id) }];
    record(step(undo, rows), step(redo, rows), first);
  }, [data, key, stored, storedSince, writes, move, shared, unshared, record, step, moves, setOverlay, sharedWritten]);
  /** A box of *Drawn with* on a shared object: its scope, one `pageObject.update`, one undo entry. */
  const rescope = useCallback(async (row: SharedPageObject, scope: PageObjectScope<number>) => {
    if (movingRef.current || scopingRef.current) return;
    const write = (next: PageObjectScope<number>, since?: string) => async () => {
      let wrote: SharedPageObject;
      try {
        wrote = await writes.updatePageObject({ id: row.id, scope: next }, since);
      } catch (e) {
        sharedWritten();
        throw e;
      }
      setOverlay((o) => withReply(o, wrote));
      sharedWritten();
      return true;
    };
    const first = write(scope, row.version);
    const asked = { sel: `s:${row.id}`, scope };
    scopingRef.current = true;
    setAskedWith(asked);
    let ok: boolean | undefined;
    try {
      ok = await run(first);
    } finally {
      scopingRef.current = false;
      setAskedWith((a) => (a === asked ? null : a));
    }
    if (ok === undefined) return;
    record(write(row.scope), write(scope), first);
  }, [writes, run, record, setOverlay, sharedWritten]);

  const change = useCallback((c: LayoutChange) => {
    if (c.shared) { void commitShared(c.shared.id, c.shared.object); return; }
    if (stored) void commit(apply(stored, c));
  }, [stored, commit, apply, commitShared]);
  const patchSnapshot = useCallback((p: Partial<LayoutSnapshot>) => { if (stored) void commit({ ...stored, ...p }); }, [stored, commit]);

  const block = useMemo(
    () => (data && snap?.description.visible ? descriptionRect(snap.description, data.descriptionRowCount, data.descriptionHeaderRows) : null),
    [data, snap],
  );
  // The stroke a new out-of-bounds shape is seeded with: the IOF purple (Q9: no custom purple; K13).
  const purple = defaultMapAppearance.purple;
  const place = useCallback((what: Exclude<PlaceKind, "path">, at: Pt, graphicId?: number) => {
    if (!stored || !geometry || !data) return;
    // `I` before a graphic is picked: the click places nothing and the tool stays (J8).
    if (what === "image" && graphicId === undefined) return;
    const page = gridSnap(at, snapping);
    setTool({ kind: "select" });
    if (what === "description") {
      const size = descriptionRect({ ...stored.description, x: page.x, y: page.y }, data.descriptionRowCount, data.descriptionHeaderRows);
      change({ description: constrainDescription({ ...stored.description, visible: true, x: page.x, y: page.y }, size.width, size.height, geometry.printable) });
      setSelection({ kind: "description" });
      return;
    }
    const size = graphicId !== undefined ? graphicsList.data?.find((x) => x.id === graphicId) ?? null : null;
    const o = placeObject(what, page, geometry.printable, graphicId, size);
    if (!o) return;
    change({ objects: [...scopeObjects(data, stored).editable, o] });
    setSelection({ kind: "object", id: o.id });
  }, [stored, geometry, data, change, snapping, graphicsList.data]);
  /** `P` closed: one closed page path, one write, selected (docs/course-layout.md §3). */
  const finishPath = useCallback((points: Vertex[]) => {
    setTool({ kind: "select" });
    if (!stored || !geometry || !data) return;
    const o = pathObject(points, geometry.printable);
    change({ objects: [...scopeObjects(data, stored).editable, o] });
    setSelection({ kind: "object", id: o.id });
  }, [stored, geometry, data, change]);

  const selectedPath = selectedObject?.kind === "path" ? selectedObject : undefined;
  // Undo / redo may leave the index past the end: no focus then.
  const focusedVertex = focus && selectedPath && focus.key === selKey && focus.index < selectedPath.points.length ? focus.index : null;
  const onVertexFocus = useCallback((index: number | null) => {
    setFocus(index === null || selKey === null ? null : { key: selKey, index });
  }, [selKey]);

  // K1 (§2): what the page is, above its top-left corner — a template's name first, so its view cannot pass for a map's.
  const paperLine = useMemo(() => {
    if (!data || !snap) return undefined;
    const paper = snap.paper === "custom" ? `${Math.round(snap.paperWidthMm ?? 0)}×${Math.round(snap.paperHeightMm ?? 0)} mm` : snap.paper;
    const parts = [paper, t(snap.orientation === "landscape" ? "layoutLandscape" : "layoutPortrait"), `1:${snap.printScale.toLocaleString("sv-SE")}`];
    return [...(data.scope === "template" ? [t("mapsTemplateLine", { name: snap.templateName })] : []), ...parts].join(" · ");
  }, [data, snap, t]);

  const binding = useMemo(() => {
    if (!a.enabled || !geometry || !snap) return null;
    return layoutBinding({
      geometry, editable: scoped.editable, locked: scoped.locked, shared: sharedDrawn, description: snap.description, block, centre: snap.centre,
      // Align map stores a sheet's window; a template has none (its preview follows the course).
      selection: data?.scope === "template" && selection?.kind === "frame" ? null : selection,
      tool, snapping, gesture, aspectLock, cropMode, onCropMode: setCropMode, paperLine, readOnly: frozen,
      onPreview: (c) => {
        setSharedDraft(c?.shared ?? null);
        setDraft(c && !c.shared && stored ? apply(stored, c) : null);
      },
      onCommit: change,
      onSelect: setSelection,
      onPlace: place,
      focusedVertex, onVertexFocus,
      draw: tool.kind === "draw" ? {
        gesture: drawGesture, hover: drawHover,
        onHover: (p: ToolPointer | null) => setDrawHover(p?.pt ?? null),
        onPoly: (poly) => setTool({ kind: "draw", poly }),
        onPath: finishPath,
        onCancel: () => setTool({ kind: "select" }),
      } : undefined,
    });
  }, [a.enabled, geometry, snap, scoped, sharedDrawn, block, data?.scope, selection, tool, snapping, aspectLock, cropMode, setCropMode, stored, apply, change, place, drawHover, finishPath, focusedVertex, onVertexFocus, paperLine, frozen]);

  const sharedBodies = useMemo(() => sharedDrawn.map((r) => r.object), [sharedDrawn]);
  const layoutRequest = useMemo(() => (a.enabled && data && snap && geometry ? layoutRequestOf(data, snap, geometry, sharedBodies) : null), [a.enabled, data, snap, geometry, sharedBodies]);

  // ─── Selection helpers, keys ─────────────────────────────
  /**
   * The selected object's next body, one write: a shared object's own row (`id` is not asked: body ids are not
   * unique across shared and own objects), else the scope's objects with object `id` replaced. Null from `make`: no write.
   */
  const putObject = useCallback((id: string, make: (o: CourseMapObject) => CourseMapObject | null) => {
    if (!data || !stored) return;
    if (selection?.kind === "shared") {
      const row = sharedStored.find((r) => r.id === selection.id);
      const next = row ? make(row.object) : null;
      if (row && next) void commitShared(row.id, next);
      return;
    }
    const editable = scopeObjects(data, stored).editable;
    const o = editable.find((x) => x.id === id);
    const next = o ? make(o) : null;
    if (next) change({ objects: editable.map((x) => (x.id === id ? next : x)) });
  }, [data, stored, selection, sharedStored, commitShared, change]);
  const updateObject = useCallback((id: string, patch: Partial<CourseMapObject>) => {
    putObject(id, (o) => ({ ...o, ...patch }) as CourseMapObject);
  }, [putObject]);
  /** A line's or path's turn or flip from the inspector (J9): baked into its vertices, one write. */
  const transformObject = useCallback((id: string, op: PathTransform) => {
    if (geometry) putObject(id, (o) => transformPathOf(o, op, geometry.printable));
  }, [geometry, putObject]);
  /** A style field's commit (J8): the whole next object (default values removed), one write, one undo entry. */
  const styleObject = useCallback((id: string, next: { props?: CourseMapObject; geometry?: readonly Pt[] }) => {
    if (geometry) putObject(id, (o) => styleChangeOf(o, next, geometry.printable));
  }, [geometry, putObject]);
  const deleteSelected = useCallback(() => {
    if (!data || !stored) return;
    if (selection?.kind === "object") change({ objects: scopeObjects(data, stored).editable.filter((o) => o.id !== selection.id) });
    else if (selection?.kind === "shared") {
      // Q16: a shared object is deleted on every map that draws it.
      const row = sharedStored.find((r) => r.id === selection.id);
      if (row) void removeShared(row);
    }
    else if (selection?.kind === "description") change({ description: { ...stored.description, visible: false } });
    setSelection(null);
  }, [data, stored, selection, sharedStored, removeShared, change]);

  // ─── J12: duplicate, copy, cut, paste (docs/course-layout.md §2 "Keys") ──
  /** The pointer's last place on the map (paper mm), where a paste lands; null off the map. */
  const hoverPt = useRef<Pt | null>(null);
  const duplicateObject = useCallback((o: CourseMapObject) => {
    if (!data || !stored || !geometry) return;
    const copy = duplicatePageObject(o, geometry.printable);
    change({ objects: [...scopeObjects(data, stored).editable, copy] });
    setSelection({ kind: "object", id: copy.id });
  }, [data, stored, geometry, change]);
  const pasteObject = useCallback(async () => {
    if (!data || !stored || !geometry) return;
    const entry = readClipboard();
    if (!entry) return;
    let graphicIds: Set<number> | null = null;
    if (entry.type === "page" && entry.object.kind === "image") {
      // Fetched (cached) at paste time: a list not loaded yet must not let a foreign graphic through.
      const list = await utils.graphics.list.fetch().catch(() => null);
      if (!list) { a.notify?.("clipboardGraphicsUnknown"); return; }
      graphicIds = new Set(list.map((g) => g.id));
    }
    const why = refusal(entry, { event: a.nameId, mode: "page", graphicIds });
    if (why) { a.notify?.(why === "clipboardWrongType" ? "clipboardWrongTypePage" : why); return; }
    if (entry.type !== "page") return;
    const pt = hoverPt.current ?? a.viewCentre?.() ?? null;
    const b = geometry.printable;
    const at = pt ? toPage(pt, geometry) : { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    const copy = pastePageObject(entry.object, at, geometry.printable);
    change({ objects: [...scopeObjects(data, stored).editable, copy] });
    setSelection({ kind: "object", id: copy.id });
  }, [data, stored, geometry, change, utils, a.nameId, a.notify, a.viewCentre]);

  const onTool = useCallback((what: PlaceKind | "select", graphicId?: number) => {
    if (what === "select" || frozen) { setTool({ kind: "select" }); return; }
    if (what === "description" && snap?.description.visible) { setTool({ kind: "select" }); setSelection({ kind: "description" }); return; }
    if (what === "path") {
      // A fresh drawing: no gesture or hover left from an earlier one.
      drawGesture.current = null;
      setDrawHover(null);
      setTool({ kind: "draw", poly: { kind: "layout_path", vertices: [] } });
      return;
    }
    // `I` (key or rail) again while a graphic is armed keeps it; a pick arms the picked one.
    setTool((prev) => {
      const id = graphicId ?? (what === "image" && prev.kind === "place" && prev.what === "image" ? prev.graphicId : undefined);
      return { kind: "place", what, ...(id !== undefined ? { graphicId: id } : {}) };
    });
  }, [snap, frozen]);

  const onKey = useCallback((e: KeyboardEvent): boolean => {
    // A share or an unshare in flight holds the page's keys too (K6b).
    if (movingRef.current) return true;
    const key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    // The Maps list's own keys (K1, §2): Tab leaves the list, Enter / Space pick the focused entry (its button's click).
    if ((e.key === "Tab" || e.key === "Enter" || e.key === " ") && (e.target as Element | null)?.closest?.("[data-maps-list]")) return false;
    if (e.key === "Escape") {
      // A drag in flight is the viewer's (it cancels first); then crop mode, the tool, the selection.
      if (cropMode) { setCropMode(null); return true; }
      if (tool.kind !== "select") { setTool({ kind: "select" }); return true; }
      if (selection) { setSelection(null); return true; }
      return false;
    }
    // An old class row (K14): no tool, selection, delete or paste; `F` still fits the page.
    if (frozen) {
      if (plain && key === "F") { fit(); return true; }
      // Ctrl+D would otherwise be the browser's bookmark dialog (as on a page with nothing selected).
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && key === "D") { e.preventDefault(); return true; }
      return e.key === "Delete" || e.key === "Backspace" || (plain && (e.key === "Tab" || LAYOUT_KEYS[key] !== undefined));
    }
    if (e.key === "Enter" && plain && tool.kind === "draw") {
      // Through the flow, as Course mode's areas: the minimum and the smooth vertices' settling have one home.
      e.preventDefault();
      const r = polygonStep(tool.poly, { type: "enter" });
      if (r.done && geometry) finishPath(pathFromView(r.done, geometry, geometry.printable));
      return true;
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      // A focused vertex goes first, down to the path's minimum; there nothing happens (course-editor.md §7).
      if (selectedPath?.kind === "path" && focusedVertex !== null) {
        const points = deleteVertex(selectedPath.points, focusedVertex, pathRule(selectedPath).min);
        if (points) { updateObject(selectedPath.id, { points }); setFocus(null); }
        return true;
      }
      deleteSelected();
      return true;
    }
    if (e.key === "Tab" && plain) {
      e.preventDefault();
      // The page's list order (*On this page*): the map's own objects, then the shared ones.
      const list: Extract<LayoutSelection, { kind: "object" | "shared" }>[] = [
        ...scoped.editable.map((o) => ({ kind: "object" as const, id: o.id })),
        ...sharedDrawn.map((r) => ({ kind: "shared" as const, id: r.id })),
      ];
      if (list.length === 0) return true;
      const at = selection?.kind === "object" || selection?.kind === "shared" ? list.findIndex((s) => s.kind === selection.kind && s.id === selection.id) : -1;
      const n = list.length;
      setSelection(list[at < 0 ? (e.shiftKey ? n - 1 : 0) : (at + (e.shiftKey ? -1 : 1) + n) % n]);
      return true;
    }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && ["D", "C", "X", "V"].includes(key) && canEdit && tool.kind === "select") {
      // J12: the app clipboard (docs/course-layout.md §2 "Keys"); copy and cut leave a text selection to the browser.
      // A held key does not repeat a create.
      if (e.repeat && (key === "D" || key === "V")) { e.preventDefault(); return true; }
      if (key === "V") { e.preventDefault(); void pasteObject(); return true; }
      if (!selectedObject) { if (key === "D") e.preventDefault(); return key === "D"; }
      if (key === "D") { e.preventDefault(); duplicateObject(selectedObject); return true; }
      if (window.getSelection()?.toString()) return false;
      e.preventDefault();
      writeClipboard({ v: 1, type: "page", event: a.nameId, object: selectedObject });
      if (key === "X") deleteSelected();
      return true;
    }
    if (!plain) return false;
    if (key === "F") { fit(); return true; }
    const what = LAYOUT_KEYS[key];
    if (what) {
      // No picker without an event (the rail's button is disabled then): `I` does nothing.
      if (what === "image" && !a.nameId) return false;
      onTool(what);
      return true;
    }
    return false;
  }, [tool, selection, cropMode, setCropMode, deleteSelected, scoped, sharedDrawn, fit, onTool, geometry, finishPath, selectedPath, focusedVertex, updateObject, a.nameId, canEdit, selectedObject, duplicateObject, pasteObject, frozen]);

  // ─── Validation (validate.ts, unchanged codes) ───────────
  const issues = useMemo(() => {
    if (!data || !snap || !geometry) return [];
    const document: CourseMapDocument = {
      ...data.document,
      paper: snap.paper as CourseMapDocument["paper"], orientation: snap.orientation as CourseMapDocument["orientation"], printScale: snap.printScale,
      printMarginMm: snap.settings.printMarginMm, mapFrame: geometry.frame, description: snap.description, appearance: snap.settings.appearance,
      // As the Maps list validates it: a shared object off the page is this map's issue too.
      objects: [...snap.templateObjects, ...sharedBodies, ...snap.sheetObjects],
    };
    return validateCourseMap({
      document, mapScale: data.mapScale, window: geometry.window, windows: [geometry.window, ...data.windows.slice(1)],
      variants: [{ key: "", controls: data.controls }], descriptionRowCount: data.descriptionRowCount, descriptionHeaderRows: data.descriptionHeaderRows,
    }).issues;
  }, [data, snap, geometry, sharedBodies]);

  /** The selected shared object's row, and the maps that draw it (the panel's "Drawn on" line). */
  const sharedSelected = selection?.kind === "shared" ? sharedDrawn.find((r) => r.id === selection.id) ?? null : null;
  const drawn = useMemo(() => (sharedSelected ? drawnOn(sharedSelected.scope, sharedSelected.paper, sheets.data ?? []) : null), [sharedSelected, sheets.data]);

  /**
   * *Drawn with* for the selection (K6b): an own object of a map that can share, or a shared row. `leaves`: the
   * scope would leave the object on no map of its paper (the box is disabled).
   */
  const ownSelected = selection?.kind === "object" && data?.scope === "sheet" ? selectedObject : null;
  const pagePaper = snap ? paperKeyOf(snap) : null;
  const listRows = sheets.data;
  const drawnWith = useMemo(() => {
    if (!scopeMap || !canShare(scopeMap) || !canEdit || !pagePaper) return null;
    const row = sharedSelected;
    if (!row && !ownSelected) return null;
    const paper = row ? row.paper : pagePaper;
    return {
      map: scopeMap,
      // The scope asked for shows at once; the stored one when its write has answered or was refused.
      scope: askedWith && askedWith.sel === selKey ? askedWith.scope : row ? row.scope : null,
      courses: (a.courses ?? []).filter((c) => c.parentCourseId == null).map((c) => ({ id: c.id, name: c.name })),
      leaves: (scope: PageObjectScope<number>) => leavesNoMap(scope, paper, listRows ?? []),
      // A share or an unshare holds the page; a scope change holds the boxes until it has answered.
      busy: moving || askedWith !== null,
    };
  }, [scopeMap, canEdit, pagePaper, sharedSelected, ownSelected, a.courses, listRows, moving, askedWith, selKey]);
  const onDrawnWith = useCallback((next: "this" | PageObjectScope<number>) => {
    if (!scopeMap) return;
    if (sharedSelected) void (next === "this" ? unshareObject(sharedSelected) : rescope(sharedSelected, next));
    else if (ownSelected && next !== "this") void shareObject(ownSelected.id, next);
  }, [scopeMap, sharedSelected, ownSelected, shareObject, unshareObject, rescope]);

  const editor: MapViewerEditorProps = useMemo(() => ({
    actionLayout: "bar",
    contextActions: [],
    tool: binding ? { ...binding, onHover: (p: ToolPointer | null) => { hoverPt.current = p?.pt ?? null; binding.onHover?.(p); } } : null,
    layout: layoutRequest,
    viewRequest,
    onDismiss: () => setSelection(null),
  }), [binding, layoutRequest, viewRequest]);

  // What `open` and a pick read at the time of the call (both keep their identity: the page's URL effect depends on `open`).
  const now = useRef({ template, shownEntry, selectedCourseId, onPickCourse, groups, listReady });
  useEffect(() => { now.current = { template, shownEntry, selectedCourseId, onPickCourse, groups, listReady }; });
  const open = useCallback((next: LayoutTarget | null) => {
    const n = now.current;
    if (next === null) {
      // Back from a template: the map it was opened from. In sheet scope there is nothing to do: a deleted sheet's
      // entry is gone, so the rule shows the course's entry by itself.
      if (n.template) { if (n.template.from) setPick(n.template.from); setTemplate(null); }
      return;
    }
    if ("template" in next) {
      // The origin is the map shown when the first template was opened (a second template keeps it).
      setTemplate({ seq: next.template, from: n.template ? n.template.from : n.shownEntry ? pickOf(n.shownEntry, n.selectedCourseId) : null });
      return;
    }
    setTemplate(null);
    // A sheet the list already has is picked at once (no commit without a shown map); one a write just made waits for the list.
    const entry = n.listReady ? entryOfSheet(n.groups, next.sheet) : null;
    if (!entry) { setWanted({ sheet: next.sheet }); return; }
    setWanted(null);
    setPick(pickOf(entry, n.selectedCourseId));
    if (entry.course !== null && entry.course !== n.selectedCourseId) n.onPickCourse(entry.course);
  }, []);
  const pickEntry = useCallback((entry: MapsEntry) => {
    const n = now.current;
    setTemplate(null);
    setWanted(null);
    setPick(pickOf(entry, n.selectedCourseId));
    if (entry.course !== null && entry.course !== n.selectedCourseId) n.onPickCourse(entry.course);
  }, []);
  const pickAllControls = useCallback(() => { setTemplate(null); setWanted({ key: ALL_CONTROLS_KEY }); }, []);
  const mapsReady = listReady && !wanted;
  const maps = useMemo(() => ({ groups, shown: shownEntry, ready: mapsReady, pick: pickEntry }), [groups, shownEntry, mapsReady, pickEntry]);
  /** Back's entry: the origin while its rule still holds, else the selected course's. */
  const templateBack = template && listReady ? shownEntryOf(groups, template.from, selectedCourseId) : null;
  const setterScope = setterScopeOfEntry(shownEntry);

  const rail = <LayoutRail tool={tool} onTool={(w) => onTool(w)} snapping={snapping} onSnapping={() => setSnapping((v) => !v)} imageEnabled={!!a.nameId} disabled={frozen} />;
  // `I` armed: the graphics library, a section the page puts first in the panel (K3).
  const graphics = a.nameId && tool.kind === "place" && tool.what === "image"
    ? <GraphicsSection nameId={a.nameId} canEdit={canEdit} armed={tool.graphicId ?? null} onPick={(id) => onTool("image", id)} />
    : null;

  const siblings = (sheets.data ?? []).filter((r) => (data?.sheet ? r.courseId === data.sheet.courseSeq && r.kind === data.sheet.kind && (r.class?.seq ?? null) === data.sheet.classSeq : false));

  // The sections keep their height (the inspector scrolls) instead of squeezing into each other.
  const inspector = (
    <div className="shrink-0 flex flex-col">
    <LayoutInspector
      loading={a.enabled && (!listReady || !!wanted || templateKnown === null || (!!input && query.isLoading))}
      data={data}
      snap={snap}
      geometry={geometry}
      courseName={a.course?.name ?? null}
      selection={selection}
      selectedObject={selectedObject}
      editable={scoped.editable}
      shared={sharedDrawn}
      drawnOn={drawn}
      drawnWith={drawnWith}
      onDrawnWith={onDrawnWith}
      lockedCount={scoped.locked.length}
      issues={issues}
      coarse={coarse}
      tool={tool}
      purple={purple}
      onOpen={open}
      onSelect={setSelection}
      onPatch={patchSnapshot}
      onObject={updateObject}
      onStyle={styleObject}
      aspectLock={aspectLock}
      onAspectLock={() => setAspectLock((v) => !v)}
      cropMode={cropMode}
      onCropMode={setCropMode}
      onTransform={transformObject}
      onDelete={deleteSelected}
      canEdit={canEdit}
      frozen={frozen}
      templateActions={data ? <TemplateActions template={data.template} canEdit={canEdit} run={run} onOpen={open} /> : null}
      noSheet={<NoSheetActions entry={shownEntry} canEdit={canEdit} run={run} onOpen={open} />}
      sheetActions={data?.sheet ? (
        <SheetActions sheet={data.sheet} templateSeq={data.template.seq} siblings={siblings} courseName={a.course?.name ?? null}
          canEdit={canEdit} versions={versions} writes={writes} client={client} run={run} record={record} onOpen={open} />
      ) : null}
      templateExtra={data ? (
        <>
          <TemplateKeySection template={data.template} sheets={sheets.data ?? []} canEdit={canEdit} writes={writes} run={run} record={record} onOpen={open}
            sheetCourse={data.sheet?.kind === "course" && data.sheet.classSeq === null ? data.sheet.courseSeq : null} />
          <ClubTemplatesSection template={data.template} canEdit={canEdit} run={run} onOpen={open} />
        </>
      ) : null}
    />
    {!frozen && <SetterSection scope={setterScope} scopeName={setterScope === null ? null : a.courses?.find((c) => c.id === setterScope)?.name ?? null}
      rows={sheets.data ?? []} openSheet={data?.sheet?.seq ?? null}
      canEdit={canEdit} versions={versions} writes={writes} run={run} record={record} onOpen={open} />}
    </div>
  );

  return { editor, rail, inspector, graphics, courseOnly: data?.sheet?.kind === "course", onKey, open, maps, pickAllControls, sheetKey: snap ? sheetKeyOf(snap) : null, sheetSeq: data?.sheet?.seq ?? null,
    template: template ? { name: snap?.templateName ?? templates.data?.find((r) => r.seq === template.seq)?.name ?? "", back: templateBack } : null,
    // A template is previewed with the selected course.
    canvasView: template ? "course" : canvasViewOf(shownEntry),
    // What is being shown, before its resolve lands (no `sheet`-less URL in between): the template, else the shown entry's sheet.
    shown: template ? (templateKnown === true ? { template: template.seq } : null) : shownEntry?.sheet != null ? { sheet: shownEntry.sheet } : null,
    settled: !a.enabled || (listReady && !wanted && templateKnown === true && (!input || !!query.data || query.isError)) };
}
