/**
 * Layout mode (docs/course-layout.md §2–4; research 08 §4.6, §5.3, §5.4;
 * 05 §5.12): the sheet as the view. The page is drawn on the GL canvas
 * through the composer's own input (`courseMap.resolveSheet` → the course
 * layer with the sheet's layout objects, the page part over it, the map
 * clipped to the frame), the paper, margin and frame on the UI layer.
 *
 * - What is edited: a map, the shown entry of the Maps list (K1, §2 "What
 *   is shown": the entry last picked while it is in the list and the course
 *   is the one it was picked under, else the selected course's; `?sheet=`
 *   and a sheet a write opens are picked the same way). The map owns its
 *   layout (K7a): paper, orientation, scale, margin, frame, block, objects
 *   and window centre are all its own, and nothing on the page is locked.
 * - One gesture, one write, one undo entry (docs/course-editor.md §3):
 *   the whole layout sent with `courseMap.saveLayout` and the row's version
 *   token; a stale one is the refresh notice (docs/course-layout.md §2).
 *   The first write of an older map (one made on a template) stores the
 *   layout it had on the map; its template is not followed after that.
 * - Shared page objects (K6a, docs/course-layout.md §3 "In Layout mode"): a
 *   map draws the ones in its scope and on its paper under its own objects.
 *   Each is a row of its own: a gesture on one is one `pageObject.update`
 *   with its own undo entry, never part of the map's snapshot.
 * - Course edits are locked: the binding is exclusive and the keys are
 *   Layout's own.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { defaultMapAppearance, inverseAssignments, isFrozenMapRow, labelBoxSize, pageObjectInScope, paperKeyOf, validateCourseMap, type ClubTemplateItem, type CourseMapDocument, type CourseMapLayoutInput, type CourseMapObject, type PageObjectScope, type SharedPageObject } from "@oxygen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import { trpc } from "../../../lib/trpc";
import { EditorConflict, UndoLost, UndoSkipped, type EditorWrites, type PageObjectShared, type PageObjectUnshared, type PageObjectsMoved, type TemplateLoaded, type TemplateSaved } from "../../../lib/editor/write-client";
import { isNameTaken } from "../layout/templates";
import type { EventClient } from "../../../lib/trpc";
import type { MapViewerEditorProps, ToolPointer } from "../../../components/MapViewer";
import { descriptionRect, gridSnap, pageBounds, pathFromView, pathRule, toPage, type SheetGeometry } from "../../../lib/editor/layout";
import { readClipboard, refusal, writeClipboard, type Refusal } from "../../../lib/editor/clipboard";
import { deleteVertex, type Vertex } from "../../../lib/editor/geometry-edit";
import { withPress, type Gesture } from "../tools/bindings";
import { step as polygonStep } from "../tools/polygon";
import { constrainDescription } from "../../../lib/map-layout-editor";
import { useMediaQuery } from "../../../hooks/useMediaQuery";
import { checkInbound, fetchIfIdle } from "../../../lib/editor/url";
import { ALL_CONTROLS_KEY, canvasViewOf, entryOf, entryOfSheet, keptPick, mapsListOf, pickOf, shownEntryOf, type MapsCourse, type MapsEntry, type MapsGroup, type MapsPick } from "../../../lib/editor/maps-list";
import { LAYOUT_KEYS, layoutBinding, type DistributeSite, type LayoutChange, type LayoutGesture, type LayoutSelection, type LayoutTarget, type LayoutTool, type PlaceKind } from "../layout/bindings";
import { LayoutInspector } from "../layout/LayoutInspector";
import { GraphicsSection, LayoutRail } from "../layout/LayoutRail";
import { NoSheetActions, SheetActions, UseEventSizes } from "../layout/SheetActions";
import { SetterControls, SetterHeader } from "../layout/SetterSection";
import { DistributeSection } from "../layout/DistributeSection";
import { recalculateSheetWrite, useRefresh } from "../layout/refresh";
import { emphasisOf, moveHereOf, recalculateClick, setterSheetsOf, setterToolsOf, setterViewOf, type SetterTools } from "../../../lib/editor/setter-maps";
import { useTemplateLoad } from "../layout/useTemplateLoad";
import { useTemplateEdit } from "../layout/useTemplateEdit";
import { useCapabilities } from "../../../context/CapabilitiesContext";
import { NO_OVERLAY, canShare, drawnOn, leavesNoMap, movableToPaper, sharedListed, sharedShown, withAdded, withOffCourses, withPending, withRemoved, withReply, withoutPending, type ScopeMap, type SharedOverlay } from "../layout/shared";
import { drawnObjects, duplicatePageObject, geometryOf, layoutRequestOf, numbersSheet, onOtherPaper, pastePageObject, pathObject, placeObject, sheetKeyOf, snapshotOf, styleChangeOf, transformPathOf, withLabelOffset, withObjects, written, type EditorSheet, type PathTransform, type LayoutSnapshot } from "../layout/model";

type Pt = { x: number; y: number };
/** The sites a canvas drew, as far as the number drag reads them (K12, docs/course-layout.md §8 "Moved numbers"). */
type DrawnSites = readonly { id: string; x: number; y: number; label?: { text: string; x: number; y: number } }[];

export interface LayoutModeArgs {
  enabled: boolean;
  nameId: string;
  /** The editor's course (its seq): a second layout's name. */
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
  /** The undo entries of `rows` go, without a notice: a load onto all courses wrote them and cannot be undone (K9b). */
  forget: (rows: { kind: "sheet" | "pageObject"; id: number }[]) => void;
  /** Why a paste was refused (J12), shown on the page's error line; a course object's entry is `clipboardWrongTypePage`. */
  notify?: (why: Refusal | "clipboardWrongTypePage" | "clipboardGraphicsUnknown") => void;
  /** The viewer's centre in paper mm, where a paste lands with the pointer off the map (J12). */
  viewCentre?: () => Pt | null;
  /** A club template's edit session (K10b, §9 "Editing a template on a map"): its uuid from the URL; null or absent: none. */
  editTemplate?: string | null;
  /** The session's *Done*. */
  onEditDone?: () => void;
}

export interface LayoutMode {
  /** The viewer props Layout mode replaces Course mode's with. */
  editor: MapViewerEditorProps;
  rail: ReactNode;
  inspector: ReactNode;
  /** `I`'s graphics library while the tool is armed, else null: the page puts it first in the panel (K3). */
  graphics: ReactNode;
  /** The section of a club template's edit session (K10b), first in the panel in every state of it; null without a session. */
  editSession: ReactNode;
  /** The sheet's course only, as it prints (a course sheet); every control on the all-controls sheet. */
  courseOnly: boolean;
  /** Layout's keys; true when handled. */
  onKey: (e: KeyboardEvent) => boolean;
  /** A template's preview is on the page (§9 "In Layout mode"): the page's undo and redo are held, as every other edit is. */
  previewing: boolean;
  /** Open a sheet (a deep link, a sheet a write made); null: whatever the Maps list's rule shows (after a delete). */
  open: (target: LayoutTarget | null) => void;
  /** The Maps list (K1): its groups, the shown entry (null with nothing shown), a pick. */
  maps: { groups: readonly MapsGroup[]; shown: MapsEntry | null; /** The lists have answered and nothing is waiting to be picked. */ ready: boolean; pick: (entry: MapsEntry) => void };
  /** The Maps list's Setter maps group (K11, §8 "In the Maps list"): what goes under its heading and under the shown setter map's entry. */
  setterParts: { tools: SetterTools | null; header: ReactNode; controls: ReactNode; /** The setter maps' colours by sheet while the distribute view is on (K19b), else null. */ swatches: ReadonlyMap<number, string> | null };
  /** Show *All controls* (an old `mode=layout&view=all` link; Layout entered from view All). */
  pickAllControls: () => void;
  /** Whether the shown map prints a course (`canvasViewOf`, K2): "all" for All controls and every setter map. */
  canvasView: "course" | "all";
  /** The sheet key of the top bar's course-info popover (§2; P2). */
  sheetKey: string | null;
  /** The shown sheet (its seq) for Export ▾ "This sheet"; null without a sheet. */
  sheetSeq: number | null;
  /** What Layout shows, for the URL's `sheet=` (F31); null until it has loaded or with nothing to show. */
  shown: LayoutTarget | null;
  /** False while an opened sheet is still being checked against the event's (F31). */
  settled: boolean;
}

/** Layout mode's silent offline-print refresh starts this long after the mode opens (G17). */
const LAYOUT_OFFLINE_DELAY_MS = 5_000;

interface WriteTarget { key: string; sheetSeq: number }

const NO_OBJECTS: CourseMapObject[] = [];
const noOp = () => undefined;

export function useLayoutMode(a: LayoutModeArgs): LayoutMode {
  const utils = trpc.useUtils();
  const { client } = a;
  const coarse = useMediaQuery("(pointer: coarse)");
  const canEdit = useCapabilities().has("courses.edit");
  const { t } = useTranslation("editor");
  // ─── What is shown (K1, docs/course-layout.md §2): one pick, one rule ──
  const [pick, setPick] = useState<MapsPick | null>(null);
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
  // F31: an opened sheet that is not this event's gives way to the default (and leaves the URL); a miss in the
  // persisted cache waits for a fetch (a sheet made since the last visit, `checkInbound`).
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
  const shownEntry = wanted || !listReady ? null : shownEntryOf(groups, pick, selectedCourseId);
  // A sheet without a layout to read has nothing to resolve (the inspector offers *Create sheet*).
  const input = !a.enabled ? null
    : shownEntry && shownEntry.sheet !== null && !shownEntry.noLayout ? { seq: shownEntry.sheet, ...(a.variantKey ? { variantKey: a.variantKey } : {}) }
    : null;
  const key = input ? JSON.stringify(input) : "";
  const query = trpc.courseMap.resolveSheet.useQuery(input ?? { seq: 1 }, { enabled: a.enabled && !!input });
  const data: EditorSheet | null = input && query.data?.sheet ? query.data : null;
  /**
   * A frozen row (`isFrozenMapRow`): an old class row (K14, docs/course-layout.md §6 "Old class rows") or an old
   * setter map of one course (K11, §8). Shown, printed and deleted, never changed.
   */
  const frozen = data?.sheet
    ? isFrozenMapRow({ kind: data.sheet.kind, courseId: data.sheet.courseSeq, classId: data.sheet.classSeq })
    : !data && shownEntry?.frozen === true;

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
  const storedSince = fromLocal ? local!.since : data?.sheet?.version;
  // The newest token seen per sheet (docs/course-layout.md §2): reads and write results raise it.
  // The editor's own writes and token book (CRS-053, D6): one sheet write in flight per row.
  const { writes } = a;
  const versions = writes.versions;
  // ─── Shared page objects (K6a): the read's rows, under what this client wrote since ──
  // Seqs are an event's: what this client wrote is kept with the event it wrote it in.
  const [overlayOf, setOverlayOf] = useState<{ event: string; overlay: SharedOverlay }>({ event: a.nameId, overlay: NO_OVERLAY });
  const overlay = overlayOf.event === a.nameId ? overlayOf.overlay : NO_OVERLAY;
  const { nameId } = a;
  const setOverlay = useCallback((next: (o: SharedOverlay) => SharedOverlay) => {
    setOverlayOf((s) => ({ event: nameId, overlay: next(s.event === nameId ? s.overlay : NO_OVERLAY) }));
  }, [nameId]);
  // The event's shared rows, whatever map draws them (`pageObject.list`): the ones left on another paper (K7c),
  // and the ones a page of another paper would draw (a template's preview, K9a).
  const pageObjects = trpc.pageObject.list.useQuery(undefined, { enabled: a.enabled });
  // Their tokens too: a move names rows the shown map's read does not have (D6, the server's token check).
  useEffect(() => {
    for (const r of pageObjects.data ?? []) versions.seed("pageObject", r.id, r.version);
  }, [pageObjects.data, versions]);
  /** The event's shared rows as this client last wrote them: a move shows in the count before the list is read again. */
  const sharedList = useMemo(() => (pageObjects.data ? sharedListed(pageObjects.data, overlay) : null), [pageObjects.data, overlay]);
  // The graphics' pixel sizes, for a placed image's aspect (the picker's query, cached).
  const graphicsList = trpc.graphics.list.useQuery(undefined, { enabled: a.enabled });

  // ─── Template (K9a, §9 "In Layout mode"): the gallery, and the page a picked template would leave ──
  /** The load itself, defined with the page's writes below; the gallery's state calls it through this. */
  const loadRef = useRef<(item: ClubTemplateItem, mode: "add" | "replace", parts: readonly number[], changePaper: boolean, applied: LayoutSnapshot) => Promise<TemplateLoaded | undefined>>(async () => undefined);
  /** *Save as template* (K9b), defined with the page's writes below. */
  const saveRef = useRef<(name: string) => Promise<{ saved: TemplateSaved } | { taken: true } | undefined>>(async () => undefined);
  /** *Use on all courses* (K9b), defined with the page's writes below. */
  const loadAllRef = useRef<(item: ClubTemplateItem, mode: "add" | "replace", maps: readonly number[], applied: LayoutSnapshot, landed: () => void) => Promise<TemplateLoaded | undefined>>(async () => undefined);
  const courseIds = useMemo(() => (a.courses ? new Set(a.courses.map((c) => c.id)) : null), [a.courses]);
  // A club template's edit session (K10b): the maps that hold the template in this page load (a load of it wrote
  // them or a save back stored them; a load's undo takes its maps out, its redo puts them back).
  const editId = a.editTemplate ?? null;
  const [editLoadedOn, setEditLoadedOn] = useState<ReadonlySet<number>>(() => new Set());
  const onEditLoaded = useCallback((maps: readonly number[]) => setEditLoadedOn((was) => new Set([...was, ...maps])), []);
  const onEditSaved = useCallback((seq: number) => setEditLoadedOn((was) => (was.has(seq) ? was : new Set(was).add(seq))), []);
  const editArg = useMemo(() => (editId !== null ? { id: editId, onLoaded: onEditLoaded } : null), [editId, onEditLoaded]);
  const templates = useTemplateLoad({
    edit: editArg,
    enabled: a.enabled && canEdit && !!data?.sheet && !frozen,
    nameId: a.nameId,
    pageKey: key,
    sheetSeq: data?.sheet?.seq ?? null,
    stored,
    maps: sheets.data,
    shared: sharedList,
    graphics: graphicsList.data,
    courses: courseIds,
    load: useCallback((...args) => loadRef.current(...args), []),
    loadAll: useCallback((...args) => loadAllRef.current(...args), []),
    save: useCallback((name) => saveRef.current(name), []),
  });
  /** A template is previewed: the page shows what a load would leave, and nothing on it is edited. */
  const previewing = templates.preview !== null;
  const snap = templates.preview ?? draft ?? stored;
  const geometry: SheetGeometry | null = useMemo(() => (data && snap ? geometryOf(data, snap) : null), [data, snap]);
  /** The map's objects: every one of them its own, none locked (K7a). */
  const objects = snap?.layout.objects ?? NO_OBJECTS;

  /** A drag's preview of one shared object. */
  const [sharedDraft, setSharedDraft] = useState<{ id: number; object: CourseMapObject } | null>(null);
  /** The shown map as a scope reads it (K6b): its kind and course, from the Maps list's rows. */
  const sheetSeq = data?.sheet?.seq ?? null;
  const scopeMap: ScopeMap | null = useMemo(() => {
    const row = sheetSeq === null ? undefined : (sheets.data ?? []).find((r) => r.seq === sheetSeq);
    return row ? { kind: row.kind, courseId: row.courseId, classId: row.class?.seq ?? null } : null;
  }, [sheets.data, sheetSeq]);
  /** The page's paper as the snapshot has it: a paper change shows before its write and the next read. */
  const pagePaper = snap ? paperKeyOf(snap.layout) : null;
  /** The shared rows the page has: what a commit is built on. Only the rows on the page's paper (K7c). */
  const storedPaper = stored ? paperKeyOf(stored.layout) : null;
  const previewShared = templates.previewShared;
  const sharedStored = useMemo(() => {
    if (!data) return [];
    // A load onto all courses is previewed (K9b): the rows the page would keep and the template's, as placeholders.
    if (previewShared) return [...previewShared];
    // A template of another paper is previewed (K9a): the read has the stored paper's rows, so the page draws the
    // ones the map would draw on the template's paper, from the event's list, in draw order.
    if (previewing && pagePaper !== storedPaper && sharedList && scopeMap) {
      return sharedList.filter((o) => o.paper === pagePaper && pageObjectInScope(o.scope, scopeMap)).sort((x, y) => x.z - y.z || x.id - y.id);
    }
    return sharedShown(data.sharedObjects, overlay, key, query.dataUpdatedAt, scopeMap ?? undefined, pagePaper ?? undefined);
  }, [data, overlay, key, query.dataUpdatedAt, scopeMap, pagePaper, previewing, storedPaper, sharedList, previewShared]);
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
  const selectedObject = selection?.kind === "object" ? objects.find((o) => o.id === selection.id) ?? null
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
  const gesture = useRef<LayoutGesture>(null);
  /** `P`'s drawing (the course editor's area flow): its gesture and hover, paper mm. */
  const drawGesture = useRef<Gesture>(null);
  const [drawHover, setDrawHover] = useState<Pt | null>(null);
  const [viewRequest, setViewRequest] = useState<MapViewerEditorProps["viewRequest"]>(null);
  useEffect(() => { setSelection(null); setTool({ kind: "select" }); setDraft(null); setSharedDraft(null); }, [key]);
  // A previewed page is looked at, not edited (K9a): no selection, tool or drag is carried onto it (state adjusted while rendering).
  const [wasPreviewing, setWasPreviewing] = useState(false);
  if (previewing !== wasPreviewing) {
    setWasPreviewing(previewing);
    if (previewing) { setSelection(null); setTool({ kind: "select" }); setDraft(null); setSharedDraft(null); }
  }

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
  useEffect(() => {
    if (!data) return;
    if (data.sheet) versions.seed("sheet", data.sheet.seq, data.sheet.version);
    for (const r of data.sharedObjects) versions.seed("pageObject", r.id, r.version);
  }, [data, versions]);
  // The other maps' tokens too (K9a): a load writes the same layout of a course's other parts, and the undo of it
  // is checked against what the list last read of each (D6).
  useEffect(() => {
    for (const r of sheets.data ?? []) versions.seed("sheet", r.seq, r.version);
  }, [sheets.data, versions]);
  const writeTarget: WriteTarget | null = useMemo(() => (sheetSeq === null ? null : { key, sheetSeq }), [key, sheetSeq]);
  /**
   * The map's whole layout, stored on the map (`courseMap.saveLayout`'s whole-layout form, K7a). The first such
   * write of an older map makes it the map's own: its template is not followed after it.
   */
  const save = useCallback(async (w: WriteTarget, s: LayoutSnapshot, gesture?: number, since?: string) => {
    const seq = gesture ?? ++localSeq.current;
    const id = w.sheetSeq;
    let wrote: { version: string };
    try {
      wrote = await writes.writeRow("sheet", id, (baseVersion) => client.courseMap.saveLayout.mutate({
        id, layout: s.layout, windowCenter: s.centre, controlNames: s.controlNames, labelOffsets: s.labelOffsets, baseVersion,
      }), since);
    } catch (e) {
      // Another setter wrote the sheet: refresh and redo (no merge of whole snapshots), or the undo is skipped (D6).
      if (e instanceof EditorConflict || e instanceof UndoSkipped) void utils.courseMap.resolveSheet.invalidate();
      throw e;
    }
    // Writes of one sheet go one at a time: a later gesture's optimistic snapshot stays until its own reply.
    setLocal((l) => (l && l.seq > seq ? l : { key: w.key, snap: written(s), at: Date.now(), seq, since: (l?.key === w.key ? l.since : undefined) ?? since ?? wrote.version }));
    void utils.courseMap.resolveSheet.invalidate();
    void utils.courseMap.list.invalidate();
    return true;
  }, [client, utils, writes]);

  const { run, record } = a;
  /**
   * One gesture: the whole snapshot written, one undo entry writing back the one it replaced. `pressedOn`: the map's
   * token when a drag began, for a map somebody changed while it was dragged (§2 "Version tokens").
   */
  const commit = useCallback(async (edited: LayoutSnapshot, pressedOn?: string) => {
    if (!writeTarget || !stored || frozen || movingRef.current || moves !== movesRef.current) return;
    // Once written the layout is the map's own: every object of it is drawn above the shared ones.
    const prev = stored, w = writeTarget, since = pressedOn ?? storedSince, next = written(edited);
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
    if (c.description) next = { ...next, layout: { ...next.layout, description: c.description } };
    if (c.objects) next = withObjects(next, c.objects);
    if (c.labelOffset) next = withLabelOffset(next, c.labelOffset.id, c.labelOffset.offset);
    return next;
  }, []);
  // ─── Shared page objects' writes (K6a): one row, one write, one undo entry ──
  /**
   * The cached reads of the maps that are not shown go (K9b): a load wrote maps this page does not show, and a
   * read from before it, shown while the map's next read is on its way, is a page a gesture could be built on.
   */
  const queryClient = useQueryClient();
  const dropOtherReads = useCallback(() => {
    queryClient.removeQueries({ queryKey: getQueryKey(trpc.courseMap.resolveSheet), type: "inactive" });
  }, [queryClient]);
  /** Every map in the object's scope draws the new state: their reads and the list's issues are refetched. */
  const sharedWritten = useCallback(() => {
    void utils.courseMap.resolveSheet.invalidate();
    void utils.courseMap.list.invalidate();
    void utils.pageObject.list.invalidate();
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
  /** One gesture on a shared object: its body written, one undo entry writing back the one it replaced. `pressedOn` as `commit`'s. */
  const commitShared = useCallback(async (id: number, next: CourseMapObject, pressedOn?: string) => {
    const row = sharedStored.find((r) => r.id === id);
    if (!row || frozen || movingRef.current) return;
    // The row's token is the one its shown body was built on (a body in flight keeps the confirmed one).
    const prev = row.object, since = pressedOn ?? row.version;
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

  // ─── Left on another paper (K7c, §3; research 11 §7 Q12) ─────────────────
  // The shared objects that name this map and are on another paper are not drawn on it (`sharedList`, read above).
  const otherPaper = useMemo(
    () => (scopeMap && snap && sharedList ? onOtherPaper(sharedList.filter((o) => pageObjectInScope(o.scope, scopeMap)), snap.layout) : 0),
    [scopeMap, snap, sharedList],
  );
  /** The ones *Move to this paper* offers: no map draws them where they are (the server checks each again). */
  const movable = useMemo(
    () => (scopeMap && sheetSeq !== null && pagePaper && sharedList && sheets.data ? movableToPaper(sharedList, { seq: sheetSeq, map: scopeMap, paper: pagePaper }, sheets.data) : []),
    [scopeMap, sheetSeq, pagePaper, sharedList, sheets.data],
  );
  const [movingToPaper, setMovingToPaper] = useState(false);
  const movingToPaperRef = useRef(false);
  /**
   * *Move to this paper*: one `pageObject.moveToPaper` for every offered row, behind the sheet's writes (a paper
   * change in flight is stored first). The map's row is not written and the page is not held. One undo entry of
   * its own: `pageObject.moveBack` puts each row on the paper it was on.
   */
  const moveShared = useCallback(async () => {
    if (sheetSeq === null || frozen || movingToPaperRef.current || movable.length === 0) return;
    const map = sheetSeq, pageKey = key, ids = movable.map((r) => r.id);
    let from: { id: number; paper: string }[] = [];
    const forward = async () => {
      let res: PageObjectsMoved;
      try {
        res = await writes.movePageObjects(map, ids);
      } catch (e) {
        // Refused whole: another setter changed one of them, or a map draws one again. Read again.
        sharedWritten();
        throw e;
      }
      from = res.moved.map((m) => ({ id: m.object.id, paper: m.from }));
      const at = Date.now();
      setOverlay((o) => res.moved.reduce((acc, m) => withAdded(acc, m.object, pageKey, at), o));
      sharedWritten();
      return true;
    };
    const back = async () => {
      let res: PageObjectsMoved;
      try {
        res = await writes.movePageObjectsBack(from);
      } catch (e) {
        sharedWritten();
        throw e;
      }
      setOverlay((o) => res.moved.reduce((acc, m) => withReply(acc, m.object), o));
      sharedWritten();
      return true;
    };
    movingToPaperRef.current = true;
    setMovingToPaper(true);
    let ok: boolean | undefined;
    try {
      ok = await run(forward);
    } finally {
      movingToPaperRef.current = false;
      setMovingToPaper(false);
    }
    if (ok === undefined) return;
    record(back, forward);
  }, [sheetSeq, frozen, movable, key, writes, run, record, setOverlay, sharedWritten]);

  // ─── Drawn with (K6b, §3): share, unshare, the scope ─────────────────────
  /** The page after a share: the object is a row, and no longer one of the map's own (`own`: the snapshot without it). */
  const shared = useCallback((w: WriteTarget, own: LayoutSnapshot, res: PageObjectShared) => {
    const at = Date.now();
    setMoves(++movesRef.current);
    setLocal({ key: w.key, snap: written(own), at, seq: ++localSeq.current, since: res.map.version });
    setOverlay((o) => withAdded(o, res.object, w.key, at));
    sharedWritten();
  }, [setOverlay, sharedWritten]);
  /** The page after an unshare: the row is gone and its body is the first of the map's own objects (`own`: the snapshot with it). */
  const unshared = useCallback((w: WriteTarget, own: LayoutSnapshot, row: number, res: PageObjectUnshared) => {
    setMoves(++movesRef.current);
    setLocal({ key: w.key, snap: written(own), at: Date.now(), seq: ++localSeq.current, since: res.map.version });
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
    if (!data?.sheet || !stored || movingRef.current || scopingRef.current || moves !== movesRef.current) return;
    const w: WriteTarget = { key, sheetSeq: data.sheet.seq };
    const map = data.sheet.seq, before = stored, since = storedSince;
    const own = before.layout.objects;
    const index = own.findIndex((o) => o.id === objectId);
    if (index < 0) return;
    const after = withObjects(before, own.filter((o) => o.id !== objectId));
    const at = { row: 0 };
    const first = async () => {
      // Asked before another share or unshare went through (an undo of one, while this waited): not sent, as `commit`.
      if (moves !== movesRef.current) return undefined;
      // An older map's layout is stored on the map first (K7a): the object is then the map's own, whatever it was
      // before, and the share goes on the token that write answered (this client's own chain from `since`).
      if (before.older !== null) await save(w, before, undefined, since);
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
      unshared(w, withObjects(before, [...own.filter((o) => o.id === objectId).map((o) => ({ ...o, id: back.objectId })), ...own.filter((o) => o.id !== objectId)]), row, back);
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
    if (!data?.sheet || !stored || movingRef.current || scopingRef.current || moves !== movesRef.current) return;
    const w: WriteTarget = { key, sheetSeq: data.sheet.seq };
    const map = data.sheet.seq, before = stored, since = storedSince;
    const own = before.layout.objects;
    const at = { objectId: row.object.id };
    const withIt = (id: string) => withObjects(before, [{ ...row.object, id } as CourseMapObject, ...own]);
    const first = async () => {
      if (moves !== movesRef.current) return undefined;
      // An older map's layout is stored on the map first, as for a share (K7a).
      if (before.older !== null) await save(w, before, undefined, since);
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
  }, [data, key, stored, storedSince, writes, move, shared, unshared, save, record, step, moves, setOverlay, sharedWritten]);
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

  // ─── Template (K9a, §9 "In Layout mode"): *Use on this map* ──────────────
  /**
   * A template loaded onto the shown map (`layout.loadTemplate`), and onto the same layout of its course's other
   * parts (`parts`, as the gallery's summary named them; the server decides). The page is held, as for a share,
   * until the load has answered and the page has read again: the stored objects have the server's ids. One undo
   * entry: undo writes back, map by map, the layout each written map had (the shown map's from the page, a part's
   * from the list read just before the load was sent); redo writes the layouts the load left. The maps of one load
   * are tied (`EditorWrites.tiedRows`): a step of it that is skipped or lost takes the older steps of all of them.
   * An undone load takes its result line with it.
   */
  const forgetLoad = templates.forget;
  const loadTemplate = useCallback(async (item: ClubTemplateItem, mode: "add" | "replace", parts: readonly number[], changePaper: boolean, applied: LayoutSnapshot): Promise<TemplateLoaded | undefined> => {
    if (!writeTarget || !stored || frozen || movingRef.current || moves !== movesRef.current) return undefined;
    const w = writeTarget, before = stored, since = storedSince, map = w.sheetSeq;
    type Listed = Awaited<ReturnType<typeof client.courseMap.list.query>>;
    /** A map's layout as a whole-layout save writes it back. */
    type Kept = { id: number; layout: CourseMapLayoutInput; windowCenter: Pt | null };
    const keptOf = (rows: Listed, ids: readonly number[]): Kept[] => rows.filter((r) => ids.includes(r.seq)).flatMap((r) => {
      const held = r.layout ?? r.resolved?.document;
      if (!held) return [];
      const { appearance: _sizes, ...layout } = held;
      return [{ id: r.seq, layout, windowCenter: r.windowCenter }];
    });
    /** What each written map but the shown one held before the load, and what the load left on every one. */
    const was: Kept[] = [], left: Kept[] = [];
    let wrote: number[] = [];
    const shownAs = (res: TemplateLoaded) => {
      setMoves(++movesRef.current);
      setLocal({ key: w.key, snap: written(applied), at: Date.now(), seq: ++localSeq.current, since: res.maps.find((m) => m.id === map)?.version });
    };
    /**
     * The list, read inside the load's queue just before the send, whether or not the summary named a part: the
     * server may write one it did not (a part made since). The other maps' tokens as read now are the ones the
     * reply is linked from, so a change another setter made to a part since this page's last list read is not
     * taken for this client's own (D6). Not the named map's: its token is the one the page was built on.
     */
    const readOthers = async (): Promise<Listed> => {
      const rows = await client.courseMap.list.query();
      for (const r of rows) if (r.seq !== map) versions.seed("sheet", r.seq, r.version);
      return rows;
    };
    const first = async () => {
      // Asked before a share or an unshare went through: not sent, as `commit`.
      if (moves !== movesRef.current) return undefined;
      let listed: Listed = [];
      let res: TemplateLoaded;
      try {
        res = await writes.loadTemplateOnMap({ template: item.ref, map, mode, changePaper }, parts, since, async () => { listed = await readOthers(); });
      } catch (e) {
        // Not loaded as far as this page knows. A stale token is the refresh notice; a template deleted meanwhile leaves the gallery.
        void utils.courseMap.resolveSheet.invalidate();
        void utils.clubTemplate.list.invalidate();
        throw e;
      }
      wrote = res.maps.map((m) => m.id);
      was.push(...keptOf(listed, wrote.filter((id) => id !== map)));
      shownAs(res);
      // What the load left on each map (a redo writes it back), then the reads: the page is held until they have answered.
      const after = await client.courseMap.list.query().catch(() => null);
      if (after) left.push(...keptOf(after, wrote));
      dropOtherReads();
      await Promise.all([utils.courseMap.resolveSheet.invalidate(), utils.courseMap.list.invalidate(), utils.pageObject.list.invalidate()]).catch(() => undefined);
      return res;
    };
    movingRef.current = true;
    setMoving(true);
    let res: TemplateLoaded | undefined;
    try {
      res = await run(first);
    } finally {
      movingRef.current = false;
      setMoving(false);
    }
    if (!res) return undefined;
    /** Each written map gets a layout back, in the order the load locked them; the shown one through the page's own save. */
    const putBack = async (rows: readonly Kept[], shown: LayoutSnapshot): Promise<true> => {
      for (const id of [...wrote].sort((x, y) => x - y)) {
        if (id === map) { await save(w, shown); continue; }
        const k = rows.find((r) => r.id === id);
        if (k) await writes.writeRow("sheet", id, (baseVersion) => client.courseMap.saveLayout.mutate({ id, layout: k.layout, windowCenter: k.windowCenter, baseVersion }));
      }
      sharedWritten();
      return true;
    };
    // An edit session's template (K10b): undone, its maps no longer hold it, so a save back from one asks first again.
    const ofSession = editId !== null && item.ref.source === "club" && item.ref.id === editId;
    const sessionHolds = (holds: boolean) => {
      if (ofSession) setEditLoadedOn((on) => { const next = new Set(on); for (const id of wrote) { if (holds) next.add(id); else next.delete(id); } return next; });
    };
    const undo = async (): Promise<true> => {
      // Before the write: from the moment the undo is asked the maps are not known to hold the template, so a
      // save back clicked while the undo is out asks first (and so does one after an undo that failed halfway).
      sessionHolds(false);
      const done = await putBack(was, before);
      if (res) forgetLoad(res);
      return done;
    };
    const redo = async (): Promise<true> => {
      const k = left.find((r) => r.id === map);
      if (k) { const done = await putBack(left, { centre: k.windowCenter ?? before.centre, layout: k.layout, controlNames: before.controlNames, labelOffsets: before.labelOffsets, older: null }); sessionHolds(true); return done; }
      // The read after the load failed, so what it left is not known: the load is sent again.
      shownAs(await writes.loadTemplateOnMap({ template: item.ref, map, mode, changePaper }, wrote.filter((id) => id !== map), undefined, readOthers));
      sharedWritten();
      sessionHolds(true);
      return true;
    };
    const rows = () => wrote.map((id) => ({ kind: "sheet" as const, id }));
    record(step(undo, rows), step(redo, rows), first);
    return res;
  }, [writeTarget, stored, storedSince, frozen, moves, writes, versions, client, utils, run, record, save, step, sharedWritten, forgetLoad, dropOtherReads, editId]);
  useEffect(() => { loadRef.current = loadTemplate; }, [loadTemplate]);

  /**
   * *Use on all courses* (K9b, §9 "In Layout mode"): one `layout.loadTemplate` onto every course's map of the
   * template's paper (`maps`, as the gallery's summary named them; the server decides), the template's objects
   * as one shared set. The page is held, as for a share, until the load has answered and the page has read again.
   * At the reply the page is the load's: the shown map's own objects as it left them, the rows it made, and the
   * rows a Replace took off the courses read with no course until a read from after the load has them
   * (`withOffCourses`). There is no undo of it: the entries of the maps it wrote and of the shared rows it took
   * away go (`forget`), without a notice, and nothing is recorded.
   */
  const { forget } = a;
  const loadOnCourses = useCallback(async (item: ClubTemplateItem, mode: "add" | "replace", maps: readonly number[], applied: LayoutSnapshot, landed: () => void): Promise<TemplateLoaded | undefined> => {
    if (!writeTarget || !stored || frozen || movingRef.current || moves !== movesRef.current) return undefined;
    const w = writeTarget, map = w.sheetSeq, since = storedSince;
    // A Replace takes these rows off the courses: the load waits for this client's writes of them.
    const leaving = mode === "replace" ? (sharedList ?? []).filter((o) => o.paper === item.paper && (o.scope.courses === "all" || o.scope.courses.length > 0)).map((o) => o.id) : [];
    const first = async () => {
      // Asked before a share or an unshare went through: not sent, as `commit`.
      if (moves !== movesRef.current) return undefined;
      let res: TemplateLoaded;
      try {
        // The load takes no token, and the page becomes the load's at the reply: the maps are read inside the load's
        // queue just before the send, and a shown map somebody else has written since this page was read is a
        // refresh (the notice, the page read again), with nothing sent.
        res = await writes.loadTemplateOnCourses({ template: item.ref, mode }, { sheets: maps, objects: leaving }, { id: map, since }, async () => {
          for (const r of await client.courseMap.list.query()) versions.seed("sheet", r.seq, r.version);
        });
      } catch (e) {
        // Not loaded as far as this page knows: what the summary was made from is read again, and a template deleted meanwhile leaves the gallery.
        sharedWritten();
        void utils.clubTemplate.list.invalidate();
        throw e;
      }
      const at = Date.now();
      setMoves(++movesRef.current);
      // The shown map as the load left it, when the server wrote it (it decides: the map may have left the paper meanwhile).
      const mine = res.maps.find((m) => m.id === map);
      if (mine) setLocal({ key: w.key, snap: written(applied), at, seq: ++localSeq.current, since: mine.version });
      // The token this client knew of each row the load took off the courses: the row is read without a course up to it.
      const off = res.removedShared.flatMap((id) => {
        const version = versions.get("pageObject", id);
        return version === undefined ? [] : [{ id, version }];
      });
      setOverlay((o) => withOffCourses(res.shared.reduce((acc, row) => withAdded(acc, row, w.key, at), o), off));
      landed();
      // No step from before the load is this client's to undo on a map it wrote or a row it took away.
      forget([...res.maps.map((m) => ({ kind: "sheet" as const, id: m.id })), ...res.removedShared.map((id) => ({ kind: "pageObject" as const, id }))]);
      // The reads: the page is held until they have answered. The other maps are read anew when they are opened.
      dropOtherReads();
      await Promise.all([utils.courseMap.resolveSheet.invalidate(), utils.courseMap.list.invalidate(), utils.pageObject.list.invalidate()]).catch(() => undefined);
      return res;
    };
    movingRef.current = true;
    setMoving(true);
    try {
      return await run(first);
    } finally {
      movingRef.current = false;
      setMoving(false);
    }
  }, [writeTarget, stored, storedSince, frozen, moves, sharedList, writes, versions, client, utils, run, forget, setOverlay, sharedWritten, dropOtherReads]);
  useEffect(() => { loadAllRef.current = loadOnCourses; }, [loadOnCourses]);

  /**
   * *Save as template* (K9b, §9 "In Layout mode"): the shown map's page stored in the club's library under a name,
   * by one `layout.saveAsTemplate` behind this client's writes of the map and of the shared rows it draws. The map
   * is read, not written: no token moves and nothing is recorded for undo. A name the club has already is answered
   * as a value (the form says it at the field); any other refusal is the page's error line.
   */
  const saveTemplate = useCallback(async (name: string) => {
    if (!writeTarget || frozen || movingRef.current) return undefined;
    const map = writeTarget.sheetSeq, rows = sharedDrawn.map((r) => r.id);
    return run(async () => {
      try {
        const saved = await writes.saveAsTemplate({ map, name }, rows);
        // The gallery reads its list each time it opens; a picture copied to the club's graphics is in the library's list now.
        void utils.clubTemplate.list.invalidate();
        if (saved.promoted > 0) void utils.graphics.list.invalidate();
        return { saved } as const;
      } catch (e) {
        if (isNameTaken(e)) return { taken: true } as const;
        throw e;
      }
    });
  }, [writeTarget, frozen, sharedDrawn, run, writes, utils]);
  useEffect(() => { saveRef.current = saveTemplate; }, [saveTemplate]);

  /**
   * *Save back* of a template's edit session (K10b, §9 "Editing a template on a map"): the shown map's own objects
   * stored over the club template, by one `layout.saveAsTemplate { replace, own: true }` behind this client's
   * writes of the map. The map is read, not written: no token moves and nothing is recorded for undo. The page is
   * held meanwhile (`moving`), as for a load. A template the server no longer has, or a name taken meanwhile, is
   * answered as `again`: the session reads the club's list again and says what it finds.
   */
  const saveBack = useCallback(async (id: string, name: string) => {
    if (!writeTarget || frozen || movingRef.current) return undefined;
    const map = writeTarget.sheetSeq;
    movingRef.current = true;
    setMoving(true);
    try {
      return await run(async () => {
        try {
          const saved = await writes.saveAsTemplate({ map, name, replace: id, own: true }, []);
          void utils.clubTemplate.list.invalidate();
          if (saved.promoted > 0) void utils.graphics.list.invalidate();
          return { saved } as const;
        } catch (e) {
          const code = (e as { data?: { code?: unknown } | null } | null)?.data?.code;
          if (code !== "NOT_FOUND" && !isNameTaken(e)) throw e;
          // The template is gone, or its name was taken meanwhile: the session reads the list again and says so.
          // A `NOT_FOUND` with the template still in the library is the map's (deleted elsewhere): that is said
          // on the error line in the server's words, as any refusal.
          const listed = await utils.clubTemplate.list.fetch(undefined, { staleTime: 0 }).catch(() => null);
          if (code === "NOT_FOUND" && (!listed || listed.some((i) => i.ref.source === "club" && i.ref.id === id))) throw e;
          return { again: true } as const;
        }
      });
    } finally {
      movingRef.current = false;
      setMoving(false);
    }
  }, [writeTarget, frozen, run, writes, utils]);

  /** The tokens the page showed when the pointer went down: a drag is written on them. */
  const pressed = useRef<{ key: string | null; sheet?: string; shared: ReadonlyMap<number, string> } | null>(null);
  const change = useCallback((c: LayoutChange, dragged = false) => {
    const from = dragged && pressed.current?.key === key ? pressed.current : null;
    if (c.shared) { void commitShared(c.shared.id, c.shared.object, from?.shared.get(c.shared.id)); return; }
    if (stored) void commit(apply(stored, c), from?.sheet);
  }, [stored, commit, apply, commitShared, key]);
  /** A field of the panel: the stored snapshot changed by `make`, one write, one undo entry; the same snapshot is no write. */
  const changeSnapshot = useCallback((make: (s: LayoutSnapshot) => LayoutSnapshot) => {
    if (!stored) return;
    const next = make(stored);
    if (next !== stored) void commit(next);
  }, [stored, commit]);

  const description = snap?.layout.description;
  const block = useMemo(
    () => (data && description?.visible ? descriptionRect(description, data.descriptionRowCount, data.descriptionHeaderRows) : null),
    [data, description],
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
      const d = stored.layout.description;
      const size = descriptionRect({ ...d, x: page.x, y: page.y }, data.descriptionRowCount, data.descriptionHeaderRows);
      change({ description: constrainDescription({ ...d, visible: true, x: page.x, y: page.y }, size.width, size.height, geometry.printable) });
      setSelection({ kind: "description" });
      return;
    }
    const size = graphicId !== undefined ? graphicsList.data?.find((x) => x.id === graphicId) ?? null : null;
    const o = placeObject(what, page, geometry.printable, graphicId, size);
    if (!o) return;
    change({ objects: [...stored.layout.objects, o] });
    setSelection({ kind: "object", id: o.id });
  }, [stored, geometry, data, change, snapping, graphicsList.data]);
  /** `P` closed: one closed page path, one write, selected (docs/course-layout.md §3). */
  const finishPath = useCallback((points: Vertex[]) => {
    setTool({ kind: "select" });
    if (!stored || !geometry) return;
    const o = pathObject(points, geometry.printable);
    change({ objects: [...stored.layout.objects, o] });
    setSelection({ kind: "object", id: o.id });
  }, [stored, geometry, change]);

  const selectedPath = selectedObject?.kind === "path" ? selectedObject : undefined;
  // Undo / redo may leave the index past the end: no focus then.
  const focusedVertex = focus && selectedPath && focus.key === selKey && focus.index < selectedPath.points.length ? focus.index : null;
  const onVertexFocus = useCallback((index: number | null) => {
    setFocus(index === null || selKey === null ? null : { key: selKey, index });
  }, [selKey]);

  const previewName = templates.previewed?.name ?? null;
  // K1 (§2): what the page is, above its top-left corner.
  const paperLine = useMemo(() => {
    if (!data || !snap) return undefined;
    const l = snap.layout;
    const paper = l.paper === "custom" ? `${Math.round(l.paperWidthMm ?? 0)}×${Math.round(l.paperHeightMm ?? 0)} mm` : l.paper;
    const line = [paper, t(l.orientation === "landscape" ? "layoutLandscape" : "layoutPortrait"), `1:${l.printScale.toLocaleString("sv-SE")}`].join(" · ");
    // A previewed template is named where the page says what it is (K9a): what is drawn is not stored yet.
    return previewName ? `${t("layoutTemplatePreview", { name: previewName })} · ${line}` : line;
  }, [data, snap, t, previewName]);

  // ─── Moved numbers (K12, §8 "Moved numbers") ─────────────
  /**
   * The numbers of the shown map as the canvas drew them, by control id: on All controls and an event's setter
   * map only, for someone who may edit, and not on a frozen row or a previewed template.
   */
  // Layout mode's own canvas reports what it drew (`MapViewer.onCourseInfo`): where each control and its number are,
  // and the em its numbers are set in.
  const [canvas, setCanvas] = useState<{ sites: DrawnSites; em: number; circleMm: number } | null>(null);
  const onCourseInfo = useCallback<NonNullable<MapViewerEditorProps["onCourseInfo"]>>((info) => {
    setCanvas(info?.derivation ? { sites: info.derivation.sites, em: info.metrics?.numberEmMm ?? 0, circleMm: info.metrics?.circleRadiusMm ?? 0 } : null);
  }, []);
  // ─── Distributing controls between setter maps (K19b, §8 "Distributing controls") ───
  /**
   * The view: on All controls, every control ringed in its setter map's colour. Page state, off at first and
   * never in the URL; it goes off when another map is shown and when Layout mode is left. While it is on a number is not dragged: a click on
   * a control's number picks the control.
   */
  const [distributing, setDistributing] = useState(false);
  if (distributing && (!a.enabled || (shownEntry && shownEntry.kind !== "all-controls"))) setDistributing(false);
  const distributeOn = distributing && data?.sheet?.kind === "all_controls" && !frozen && !previewing;
  const setterView = useMemo(() => setterViewOf(sheets.data ?? []), [sheets.data]);
  /** The lasso's outline in flight (K19c), paper mm; the binding reports it, this page draws it. */
  const [lasso, setLasso] = useState<Array<{ x: number; y: number }> | null>(null);
  /** The setter map emphasised from its row (K19c): drawing only. Gone with the view and with the map. */
  const [emphasised, setEmphasised] = useState<number | null>(null);
  /**
   * The row's *Recalculate* that was clicked once (K19c): the next click on it sends. Armed on what the row
   * said then (`outside`): the confirm is for that, so a count that changed, a line that went, and every move,
   * undo and redo disarm it.
   */
  const [recalcArmed, setRecalcArmed] = useState<{ sheet: number; outside: number } | null>(null);
  /** What the last *Move here* did, as the server answered it (K19c): the section's result line. */
  const [moveResult, setMoveResult] = useState<{ sheet: number; moved: number; skipped: number } | null>(null);
  if (!distributeOn && (lasso || emphasised !== null || recalcArmed !== null || moveResult)) {
    setLasso(null); setEmphasised(null); setRecalcArmed(null); setMoveResult(null);
  }
  if (emphasised !== null && distributeOn && sheets.data && !setterView.sheets.some((x) => x.seq === emphasised)) setEmphasised(null);
  if (recalcArmed !== null && distributeOn && sheets.data && !setterView.sheets.some((x) => x.seq === recalcArmed.sheet && x.outside > 0 && x.outside === recalcArmed.outside)) setRecalcArmed(null);
  // The result line names a setter map: gone with it (a *Regenerate*).
  if (moveResult !== null && distributeOn && sheets.data && !setterView.sheets.some((x) => x.seq === moveResult.sheet)) setMoveResult(null);
  const distributeSites = useMemo<DistributeSite[] | null>(() => {
    if (!distributeOn || !canvas) return null;
    // A little outside the control's own circle, whatever the site draws (a start's triangle, a finish's rings).
    const rMm = (canvas.circleMm || 3) * 1.45;
    return canvas.sites.map((s) => {
      const of = setterView.of.get(Number(s.id));
      const emphasis = emphasisOf(setterView, emphasised, Number(s.id));
      const box = s.label ? labelBoxSize(s.label.text, canvas.em) : null;
      return {
        id: s.id, x: s.x, y: s.y, rMm,
        badge: s.label && box ? { x: s.label.x + box.w / 2, y: s.label.y } : { x: s.x + rMm, y: s.y },
        setter: of ? { index: of.index, colour: of.colour } : null,
        ...(emphasis ? { emphasis } : {}),
      };
    });
  }, [distributeOn, canvas, setterView, emphasised]);
  // Picked controls are the view's: gone with it, and a control the canvas no longer draws is no longer picked.
  if (selection?.kind === "controls") {
    if (!distributeOn) setSelection(null);
    else if (distributeSites) {
      const drawn = selection.ids.filter((id) => distributeSites.some((x) => x.id === id));
      if (drawn.length !== selection.ids.length) setSelection(drawn.length > 0 ? { kind: "controls", ids: drawn } : null);
    }
  }
  const pickedControls = useMemo(() => (selection?.kind === "controls" ? selection.ids.map(Number) : []), [selection]);

  const takesNumbers = !!data && numbersSheet(data) && canEdit && !frozen && !previewing && !distributeOn;
  const numbers = useMemo(() => {
    if (!takesNumbers || !canvas) return null;
    return new Map(canvas.sites.flatMap((s) => (s.label
      ? [[s.id, { site: { x: s.x, y: s.y }, label: { x: s.label.x, y: s.label.y }, size: labelBoxSize(s.label.text, canvas.em), text: s.label.text }] as const]
      : [])));
  }, [takesNumbers, canvas]);
  const numberAt = useMemo(() => (numbers ? (id: string) => numbers.get(id) ?? null : undefined), [numbers]);
  // A selected number that is no longer drawn (its control went to another setter map, or was deleted) is no selection.
  if (selection?.kind === "number" && (!takesNumbers || (numbers && !numbers.has(selection.id)))) setSelection(null);
  const selectedNumber = useMemo(() => {
    if (selection?.kind !== "number" || !snap) return null;
    return { id: selection.id, text: numbers?.get(selection.id)?.text ?? selection.id, moved: selection.id in snap.labelOffsets };
  }, [selection, numbers, snap]);
  /** *Reset position*: the number goes back to automatic placement, one write, one undo entry. */
  const resetNumber = useCallback(() => {
    const sel = selectionRef.current;
    if (sel?.kind === "number") changeSnapshot((s) => withLabelOffset(s, sel.id, null));
  }, [changeSnapshot]);

  const binding = useMemo(() => {
    if (!a.enabled || !geometry || !snap) return null;
    const layout = layoutBinding({
      geometry, editable: objects, shared: sharedDrawn, description: snap.layout.description, block, centre: snap.centre,
      selection, tool, snapping, gesture, aspectLock, cropMode, onCropMode: setCropMode, paperLine, readOnly: frozen || previewing,
      numbers: numberAt,
      distribute: distributeSites ? { sites: distributeSites, select: canEdit, lasso, onLasso: setLasso } : undefined,
      onPreview: (c) => {
        setSharedDraft(c?.shared ?? null);
        setDraft(c && !c.shared && stored ? apply(stored, c) : null);
      },
      onCommit: (c) => change(c, true),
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
    return withPress(layout, () => {
      pressed.current = { key, sheet: storedSince, shared: new Map(sharedStored.map((r) => [r.id, r.version])) };
    });
  }, [a.enabled, geometry, snap, objects, sharedDrawn, block, selection, tool, snapping, aspectLock, cropMode, setCropMode, stored, storedSince, sharedStored, key, apply, change, place, drawHover, finishPath, focusedVertex, onVertexFocus, paperLine, frozen, previewing, numberAt, distributeSites, canEdit, lasso]);

  const sharedBodies = useMemo(() => sharedDrawn.map((r) => r.object), [sharedDrawn]);
  const layoutRequest = useMemo(() => (a.enabled && data && snap && geometry ? layoutRequestOf(data, snap, geometry, sharedBodies) : null), [a.enabled, data, snap, geometry, sharedBodies]);

  // ─── Selection helpers, keys ─────────────────────────────
  /**
   * The selected object's next body, one write: a shared object's own row (`id` is not asked: body ids are not
   * unique across shared and own objects), else the map's objects with object `id` replaced. Null from `make`: no write.
   */
  const putObject = useCallback((id: string, make: (o: CourseMapObject) => CourseMapObject | null) => {
    if (!stored) return;
    if (selection?.kind === "shared") {
      const row = sharedStored.find((r) => r.id === selection.id);
      const next = row ? make(row.object) : null;
      if (row && next) void commitShared(row.id, next);
      return;
    }
    const own = stored.layout.objects;
    const o = own.find((x) => x.id === id);
    const next = o ? make(o) : null;
    if (next) change({ objects: own.map((x) => (x.id === id ? next : x)) });
  }, [stored, selection, sharedStored, commitShared, change]);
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
    if (!stored) return;
    if (selection?.kind === "object") change({ objects: stored.layout.objects.filter((o) => o.id !== selection.id) });
    else if (selection?.kind === "shared") {
      // Q16: a shared object is deleted on every map that draws it.
      const row = sharedStored.find((r) => r.id === selection.id);
      if (row) void removeShared(row);
    }
    else if (selection?.kind === "description") change({ description: { ...stored.layout.description, visible: false } });
    // A number is not deleted (K12): it stays selected, and *Reset position* puts it back.
    else if (selection?.kind === "number") return;
    // Nor are picked controls (K19b): Delete is not a way to take a control out of the event.
    else if (selection?.kind === "controls") return;
    setSelection(null);
  }, [stored, selection, sharedStored, removeShared, change]);

  // ─── J12: duplicate, copy, cut, paste (docs/course-layout.md §2 "Keys") ──
  /** The pointer's last place on the map (paper mm), where a paste lands; null off the map. */
  const hoverPt = useRef<Pt | null>(null);
  const duplicateObject = useCallback((o: CourseMapObject) => {
    if (!stored || !geometry) return;
    const copy = duplicatePageObject(o, geometry.printable);
    change({ objects: [...stored.layout.objects, copy] });
    setSelection({ kind: "object", id: copy.id });
  }, [stored, geometry, change]);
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
    change({ objects: [...stored.layout.objects, copy] });
    setSelection({ kind: "object", id: copy.id });
  }, [data, stored, geometry, change, utils, a.nameId, a.notify, a.viewCentre]);

  const onTool = useCallback((what: PlaceKind | "select", graphicId?: number) => {
    if (what === "select" || frozen || previewing) { setTool({ kind: "select" }); return; }
    if (what === "description" && snap?.layout.description.visible) { setTool({ kind: "select" }); setSelection({ kind: "description" }); return; }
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
  }, [snap, frozen, previewing]);

  const templateEscape = templates.escape;
  const templateTakesTab = templates.takesTab;
  const onKey = useCallback((e: KeyboardEvent): boolean => {
    // A share or an unshare in flight holds the page's keys too (K6b).
    if (movingRef.current) return true;
    const key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    // The Maps list's own keys (K1, §2): Tab leaves the list, Enter / Space pick the focused entry (its button's click).
    if ((e.key === "Tab" || e.key === "Enter" || e.key === " ") && (e.target as Element | null)?.closest?.("[data-maps-list]")) return false;
    if (e.key === "Escape") {
      // The template gallery first (K9a): its confirm, its question, the preview, then the gallery itself.
      if (templateEscape()) return true;
      // A drag in flight is the viewer's (it cancels first); then crop mode, the tool, the selection.
      if (cropMode) { setCropMode(null); return true; }
      if (tool.kind !== "select") { setTool({ kind: "select" }); return true; }
      if (selection) { setSelection(null); return true; }
      // Then the distribute view itself (K19b).
      if (distributing) { setDistributing(false); return true; }
      return false;
    }
    // An old class row (K14), and a page that previews a template (K9a): no tool, selection, delete or paste; `F` still fits the page.
    if (frozen || previewing) {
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
    // The gallery and the save form are in the panel: Tab is the browser's there (their cards and buttons), not the page's objects'.
    if (e.key === "Tab" && templateTakesTab) return false;
    if (e.key === "Tab" && plain) {
      e.preventDefault();
      // The page's list order (*On this page*): the map's own objects, then the shared ones.
      const list: Extract<LayoutSelection, { kind: "object" | "shared" }>[] = [
        ...objects.map((o) => ({ kind: "object" as const, id: o.id })),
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
  }, [tool, selection, cropMode, setCropMode, deleteSelected, objects, sharedDrawn, fit, onTool, geometry, finishPath, selectedPath, focusedVertex, updateObject, a.nameId, canEdit, selectedObject, duplicateObject, pasteObject, frozen, previewing, templateEscape, templateTakesTab, distributing, setDistributing]);

  // ─── Validation (validate.ts, unchanged codes) ───────────
  const issues = useMemo(() => {
    if (!data || !snap || !geometry) return [];
    // As the Maps list validates it: a shared object off the page is this map's issue too.
    const document: CourseMapDocument = { ...snap.layout, appearance: data.document.appearance, objects: drawnObjects(snap, sharedBodies) };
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
  const ownSelected = selection?.kind === "object" ? selectedObject : null;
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
    onCourseInfo,
  }), [binding, layoutRequest, viewRequest, onCourseInfo]);

  // What `open` and a pick read at the time of the call (both keep their identity: the page's URL effect depends on `open`).
  const now = useRef({ selectedCourseId, onPickCourse, groups, listReady });
  useEffect(() => { now.current = { selectedCourseId, onPickCourse, groups, listReady }; });
  const open = useCallback((next: LayoutTarget | null) => {
    const n = now.current;
    // Null: nothing to do. A deleted sheet's entry is gone, so the rule shows the course's entry by itself.
    if (next === null) return;
    // A sheet the list already has is picked at once (no commit without a shown map); one a write just made waits for the list.
    const entry = n.listReady ? entryOfSheet(n.groups, next.sheet) : null;
    if (!entry) { setWanted({ sheet: next.sheet }); return; }
    setWanted(null);
    setPick(pickOf(entry, n.selectedCourseId));
    if (entry.course !== null && entry.course !== n.selectedCourseId) n.onPickCourse(entry.course);
  }, []);
  const pickEntry = useCallback((entry: MapsEntry) => {
    const n = now.current;
    setWanted(null);
    setPick(pickOf(entry, n.selectedCourseId));
    if (entry.course !== null && entry.course !== n.selectedCourseId) n.onPickCourse(entry.course);
  }, []);
  const pickAllControls = useCallback(() => { setWanted({ key: ALL_CONTROLS_KEY }); }, []);
  const mapsReady = listReady && !wanted;
  const maps = useMemo(() => ({ groups, shown: shownEntry, ready: mapsReady, pick: pickEntry }), [groups, shownEntry, mapsReady, pickEntry]);
  // The Maps list's Setter maps group (K11): the event's, whatever map is shown. The heading's part for an editor
  // always (it is where setter maps are made), for a reader only with a warning to read; the controls under the
  // shown entry when that is one of the event's setter maps.
  const eventSetters = useMemo(() => setterSheetsOf(sheets.data ?? []), [sheets.data]);
  const [setterControlsOpen, setSetterControlsOpen] = useState(false);
  const setterHeld = templates.open || moving;
  const shownSetter = shownEntry?.kind === "setter" && !shownEntry.frozen && shownEntry.sheet !== null && eventSetters.some((r) => r.seq === shownEntry.sheet) ? shownEntry.sheet : null;
  // *Distribute controls* (K19b): the press shows All controls with the view on, a second press turns it off.
  const hasAllControls = (sheets.data ?? []).some((r) => r.kind === "all_controls");
  const toggleDistribute = useCallback(() => {
    if (!distributing) pickAllControls();
    setDistributing(!distributing);
  }, [distributing, setDistributing, pickAllControls]);
  const swatches = useMemo(() => new Map(setterView.sheets.map((x) => [x.seq, x.colour])), [setterView]);
  const refreshSheets = useRefresh();
  const [assigning, setAssigning] = useState(false);
  /** *Move here*: the picked controls to that setter map, one write, one undo entry built from what the server moved. */
  const moveHere = useCallback(async (sheet: number) => {
    const sel = selectionRef.current;
    const plan = moveHereOf(setterView, sel?.kind === "controls" ? sel.ids.map(Number) : [], sheet);
    if ("blocked" in plan) return;
    const send = async (moves: Array<{ sheet: number | null; controls: number[] }>) => {
      // Every move, undo and redo disarms a row's *Recalculate*: it was armed on the groups as they were.
      setRecalcArmed(null);
      const r = await client.layout.assignToSetters.mutate({ moves });
      writes.adoptOwn("sheet", r.sheets);
      await refreshSheets();
      return r;
    };
    // What the last run of the move changed, as the server answered it: the undo turns that round, so an undo
    // after a redo puts back what the redo found (a control may have been moved by a step without an undo
    // entry in between, *Add to nearest setter map* for one).
    let last: Array<{ control: number; from: number | null; to: number | null }> = [];
    const redo = async () => {
      const r = await send([{ sheet, controls: plan.controls }]);
      last = r.moved.map((m) => ({ control: m.controlId, from: m.from, to: m.to }));
      // The result line (K19c) says what the server did, not what was picked; a later move replaces it.
      // An answer with nothing moved and nothing skipped (the controls were there already) has nothing to say.
      setMoveResult(r.moved.length + r.skipped.length > 0 ? { sheet, moved: r.moved.length, skipped: r.skipped.length } : null);
      return r;
    };
    const undo = async () => {
      const back = inverseAssignments(last);
      if (back.length > 0) await send(back);
      setMoveResult(null);
    };
    // A move that fails must not leave the line of the one before it.
    setMoveResult(null);
    setAssigning(true);
    try {
      const r = await run(redo);
      // A move of which the server made nothing records no undo entry.
      if (r && r.moved.length > 0) record(undo, redo);
    } finally {
      setAssigning(false);
    }
  }, [setterView, client, writes, refreshSheets, run, record]);
  /**
   * *Recalculate* on a row of the distribute view (K19c): the map is not the one shown and the refit has no undo,
   * so the first click arms the button and a later click of its own sends (`recalculateClick`). The Paper
   * section's write, no undo entry; the lists are read again, and the row's line goes with the issue.
   */
  const recalculateRow = useCallback(async (sheet: number, again: boolean) => {
    const step = recalculateClick(recalcArmed?.sheet ?? null, sheet, again);
    if (step === "ignore") return;
    if (step === "arm") { setRecalcArmed({ sheet, outside: setterView.sheets.find((x) => x.seq === sheet)?.outside ?? 0 }); return; }
    setRecalcArmed(null);
    setAssigning(true);
    try {
      await run(async () => {
        const r = await recalculateSheetWrite(writes, client, sheet);
        await refreshSheets();
        return r;
      });
    } finally {
      setAssigning(false);
    }
  }, [recalcArmed, setterView, run, writes, client, refreshSheets]);
  // Nothing before the list has answered (not `listReady`, which a failed read also sets: Regenerate would go out as Generate).
  const setterTools = a.courseReady ? setterToolsOf(sheets.data, canEdit) : null;
  const setterParts = {
    tools: setterTools,
    header: setterTools
      ? <SetterHeader tools={setterTools} disabled={setterHeld} writes={writes} run={run} onOpen={open}
          distribute={{ on: distributing, blocked: eventSetters.length === 0 ? "noMaps" : hasAllControls ? null : "noAll", onToggle: toggleDistribute }} />
      : null,
    controls: shownSetter !== null
      ? <SetterControls rows={sheets.data ?? []} sheet={shownSetter} open={setterControlsOpen} onToggle={() => setSetterControlsOpen((v) => !v)}
          canEdit={canEdit} disabled={setterHeld} writes={writes} run={run} record={record} />
      : null,
    swatches: distributeOn ? swatches : null,
  };

  // ─── A club template's edit session (K10b) ───
  const shownSeq = shownEntry?.sheet ?? null;
  const editMapPaper = stored && data?.sheet && data.sheet.seq === shownSeq ? paperKeyOf(stored.layout) : null;
  const editMap = useMemo(() => {
    if (shownSeq === null || !shownEntry) return null;
    const name = sheets.data?.find((m) => m.seq === shownSeq)?.name ?? "";
    return { seq: shownSeq, name, frozen: shownEntry.frozen, hasLayout: !shownEntry.noLayout, paper: editMapPaper };
  }, [shownSeq, shownEntry, sheets.data, editMapPaper]);
  const templateEdit = useTemplateEdit({
    id: editId,
    enabled: a.enabled,
    canEdit,
    map: wanted || !listReady ? null : editMap,
    // Also while the shown map's page is still being read: there is nothing to store yet.
    held: setterHeld || previewing || (editMap !== null && editMap.hasLayout && !editMap.frozen && editMapPaper === null),
    shared: sharedDrawn.length,
    loadedOn: editLoadedOn,
    onSaved: onEditSaved,
    saveBack,
    onDone: a.onEditDone ?? noOp,
  });

  const rail = <LayoutRail tool={tool} onTool={(w) => onTool(w)} snapping={snapping} onSnapping={() => setSnapping((v) => !v)} imageEnabled={!!a.nameId} disabled={frozen || previewing} />;
  // `I` armed: the graphics library, a section the page puts first in the panel (K3).
  const graphics = a.nameId && tool.kind === "place" && tool.what === "image"
    ? <GraphicsSection nameId={a.nameId} canEdit={canEdit} armed={tool.graphicId ?? null} onPick={(id) => onTool("image", id)} />
    : null;

  // The sections keep their height (the inspector scrolls) instead of squeezing into each other.
  const inspector = (
    <div className="shrink-0 flex flex-col">
    <LayoutInspector
      loading={a.enabled && (!listReady || !!wanted || (!!input && query.isLoading))}
      data={data}
      snap={snap}
      geometry={geometry}
      selection={selection}
      number={selectedNumber}
      onNumberReset={resetNumber}
      selectedObject={selectedObject}
      editable={objects}
      shared={sharedDrawn}
      drawnOn={drawn}
      drawnWith={drawnWith}
      onDrawnWith={onDrawnWith}
      otherPaper={otherPaper}
      moveShared={canEdit && !frozen && movable.length > 0 ? { count: movable.length, busy: movingToPaper, run: () => void moveShared() } : null}
      issues={issues}
      coarse={coarse}
      tool={tool}
      purple={purple}
      onSelect={setSelection}
      onChange={changeSnapshot}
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
      noSheet={<NoSheetActions entry={shownEntry} canEdit={canEdit} run={run} onOpen={open} />}
      sheetActions={data?.sheet ? (
        <SheetActions sheet={data.sheet}
          canEdit={canEdit} versions={versions} writes={writes} client={client} run={run} record={record} onOpen={open} />
      ) : null}
      ownSizesAction={data?.sheet && canEdit && !frozen ? <UseEventSizes sheet={data.sheet} writes={writes} client={client} run={run} /> : null}
      distribute={distributeOn
        ? <DistributeSection view={setterView} selected={pickedControls} canEdit={canEdit} held={setterHeld || assigning} onMove={(sheet) => void moveHere(sheet)}
            emphasised={emphasised} onEmphasise={(sheet) => setEmphasised((was) => (was === sheet ? null : sheet))}
            recalcArmed={recalcArmed?.sheet ?? null} onRecalculate={(sheet, again) => void recalculateRow(sheet, again)} result={moveResult} />
        : null}
      controls={pickedControls.length}
      template={templates.section}
      gallery={templates.gallery}
      preview={templates.previewed?.ref ?? null}
      previewTarget={templates.previewed?.target ?? null}
    />
    </div>
  );

  return { editor, rail, inspector, graphics, editSession: templateEdit.section, courseOnly: data?.sheet?.kind === "course", onKey, previewing, open, maps, setterParts, pickAllControls, sheetKey: snap ? sheetKeyOf(snap.layout) : null, sheetSeq,
    canvasView: canvasViewOf(shownEntry),
    // What is being shown, before its resolve lands (no `sheet`-less URL in between): the shown entry's sheet.
    shown: shownEntry?.sheet != null ? { sheet: shownEntry.sheet } : null,
    settled: !a.enabled || (listReady && !wanted && (!input || !!query.data || query.isError)) };
}
