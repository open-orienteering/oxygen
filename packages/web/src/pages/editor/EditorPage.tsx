/**
 * The course editor (docs/course-editor.md), mounted on
 * `/:nameId/course-editor` for every event (`CourseEditorRoute`). One GL canvas (`MapPanel` → `MapViewer` over
 * `VectorMapLayer`) with the shell around it: top bar, tool rail,
 * contextual action bar, inspector; the save indicator and the course-info popover in the top bar (§2; P2).
 *
 * - Selection is the legacy model (`lib/editor/state.ts`); the viewer
 *   hit-tests the course layer's symbolised shapes (§5).
 * - Every gesture is one write and one undo entry (`UndoStack`, 50).
 * - Sequence edits are `course.setStructure` with the course's token; the
 *   first save makes start and finish explicit (course-layer.md §6.2).
 *   Control writes are `control.update` with the control's token.
 *   `EditorWrites` applies the G1 client rules (§3); a conflict the user
 *   must see becomes the notice above the inspector.
 * - Autosave: there is no save button; the top bar's save indicator says saved /
 *   saving / not saved / changed elsewhere (the phone: the sheet's peek line).
 *
 * Course mode, Layout mode (`modes/LayoutMode.tsx`, docs/course-layout.md:
 * the sheet as the view, course edits locked) and Field mode (§9; the phone default, with the bottom
 * sheet and the compact chrome of §10). The tools (§6: the armed
 * `S` / `K` / `M`, `A` areas, `T` text, `G` gaps, snapping, Shift-click /
 * lasso multi-select) and course objects (§7) are D5's: each tool is a
 * viewer binding (`tools/bindings.ts`) built here from the state.
 */

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { course as courseShared, type ControlDescription, type ControlKind, type course } from "@oxygen/shared";
import { trpc, trpcClientForEvent } from "../../lib/trpc";
import { defaultSheetFor } from "../../lib/editor/frame-fit";
import { geometryOf, snapshotOf } from "./layout/model";
import { MapPanel } from "../../components/MapPanel";
import { ControlDescriptionEditor } from "../../components/ControlDescriptionEditor";
import type { EditorDescriptionSuggestion, EditorToolBinding, MapLabel, MapViewerEditorProps, ToolPointer } from "../../components/MapViewer";
import { useCoursePresence } from "../../hooks/useCoursePresence";
import { clockTime, courseChangedElsewhere } from "../../lib/editor/presence";
import { PresenceChips } from "./PresenceChips";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { nativeChannel, onAppBack } from "../../lib/native-bridge";
import { appMarkEntries } from "../../lib/native-marks";
import { mmToGeo } from "../../lib/map-viewport";
import { useNativeMarks } from "./useNativeMarks";
import { PLACEMENT_LOUPE_KEY } from "../../lib/editor/touch";
import { transformVertices } from "../../lib/editor/transform-gestures";
import { courseEntry, duplicateBody, pasteAt, pasteOnSite, pasteScope, readClipboard, refusal, writeClipboard, type Refusal } from "../../lib/editor/clipboard";
import { applyPropsDiff, propsDiff, stylePatch, type StyleValue } from "../../lib/editor/style-fields";
import { draftsAfterList } from "../../lib/editor/object-drafts";
import { isExternalHeld, useEditHold } from "../../lib/external-hold";
import { nearestSite, objectCentre, shownObject, shownObjects, attachPatch, centrePatch, detachPatch } from "../../lib/editor/attach";
import { useOnlineStatus } from "../../hooks/useOnlineStatus";
import { useCapabilities } from "../../context/CapabilitiesContext";
import { paperFrameOf } from "../../lib/vector-map";
import { FIELD_SETTER_ONLY_KEY, FIELD_SETTER_PICK_KEY, FIELD_TASK_KEY, bandCentreOffsetPx, fieldRows, fixToPaper, hereFor, initialModeFor, markedFor, nextForTask, taskCount, type Detent, type FieldRow, type FieldTask } from "../../lib/editor/field";
import { unlockFieldAudio } from "../../lib/editor/field-feedback";
import { useAutoMark } from "./useAutoMark";
import { useWakeLock } from "../../hooks/useWakeLock";
import { BottomSheet } from "../../components/editor/BottomSheet";
import { IOF_SYMBOLS } from "../../iof-symbols";
import { iofSymbolName } from "../../iof-symbol-meta";
import { ocadToIof } from "../../lib/control-description-options";
import {
  buildInventoryView, codesHaveSrr, courseMembership, courselessClassNames, matchCourselessClass,
  nextFreeSrrCode, nextSeriesControlCode, sequenceLegMeters,
} from "../../lib/course-editor";
import { UndoStack } from "../../lib/undo-stack";
import { useMapDocument, useMapPatch } from "../../lib/map-document-cache";
import { courseObjectsForView, provisionalDrawn, type ProvisionalVisit } from "../../lib/course-layer-request";
import { snapIndexForDocument } from "../../lib/editor/snap";
import { pickIndexForDocument } from "../../lib/editor/symbol-pick";
import { groupOfSymbol, swatchUrl, symbolGroups, type SymbolGroup } from "../../lib/editor/symbol-groups";
import { deleteVertex, vertexRule, type Vertex } from "../../lib/editor/geometry-edit";
import { legLengthLabel, type LegClimbOf } from "../../lib/editor/leg-length";
import { EditorConflict, EditorWrites, UndoLost, UndoSkipped, type EditorClient, type WrittenRow } from "../../lib/editor/write-client";
import { clearsNotice, createdControlElsewhere, writesRow, type EditorNotice } from "../../lib/editor/undo-guard";
import { WriteGate, queuedEditAction, serialQueue } from "../../lib/editor/write-gate";
import { instructionsOnCourse, type Instructions } from "../../lib/editor/instructions";
import { areaTool, editorReducer, escapeHasWork, hasDismissable, initialEditorState, type EditorMode, type EditorTool } from "../../lib/editor/state";
import {
  addAlternative, appendSite, canCreateGroup, createGroup, displayPath, insertSite, itemAtPath, moveToAlternative, moveVisit, removeAlternative, removeOneVisit, removeVisit,
  renameAlternative, setLegGaps, setLegProps, setLoop, setNumberHidden, setRole, DEFAULT_CORRIDOR, type GroupOrders, type KindOf, type LegPatch,
} from "../../lib/editor/structure-edit";
import { allVariationDraws, courseDrawOf, shownLegDraftOf, type HeldLegDraft } from "../../lib/editor/variation-view";
import { alternativeEndAt, courseViewOrders, displaySequence, effectiveEnds, explicitStructure, insertIndexForLeg, kindOfSites, legForInsert, legIndexForInsert, legMeterInputs, routeMarks, variationBlocks, type SiteRow } from "../../lib/editor/sequence";
import { insertBendAt, legPolyline, projectOnPolyline, setBendKind, type Bend } from "../../lib/editor/bends";
import { courseActions } from "./ActionBar";
import { TopBar, type TopBarProps } from "./TopBar";
import { ToolRail, type AreaChoice } from "./ToolRail";
import { areaChoiceOfKey, isCorridorKey } from "./tools/rail";
import { afterPlaced, afterUndo, armPlacement, endsChain, ghostInfo, isVisitTool, switchTool, type PlacementState, type PlacementTool } from "./tools/placement";
import { step as polygonStep, type AreaKind } from "./tools/polygon";
import { TONER_MARGIN_MM, tonerSaverGeometry } from "./tools/toner-saver";
import { mergeCircleGaps, mergeLegGaps, type AngularGap, type FractionGap } from "./tools/gaps";
import { areaBinding, gapBinding, imageBinding, pickSymbolBinding, placeBinding, selectBinding, textBinding, withCorridorGuides, withPress, type CorridorGuide, type GapTarget, type Gesture } from "./tools/bindings";
import { imageAt, imageBoxAt } from "../../lib/editor/image-box";
import { ObjectMultiSection, ObjectSection } from "./modes/ObjectSection";
import { sameScope } from "../../lib/editor/multi-scope";
import { LegSection } from "./modes/LegSection";
import { ChecksSection, Inspector, InspectorSection, InventorySection } from "./Inspector";
import { StatusBar } from "./StatusBar";
import type { SaveState, StatusInput } from "../../lib/editor/status";
import type { MapInfoInput } from "../../lib/editor/map-info";
import { useCourseChecks } from "./useCourseChecks";
import { useCourseElevation } from "./useCourseElevation";
import { IntervalBanner } from "./ContourInterval";
import { legElevation, lineClimbStatus, sequenceLegClimbs } from "../../lib/editor/elevation";
import { chosenRouteMap, pairRoutes, routeItems, routeNumbers, routeShapes, type RouteDraft, lineIsShortest, noLegalRoute } from "../../lib/editor/leg-routes";
import { DEFAULT_PACE_S_PER_KM, alternativeColor, alternativeItems, alternativeLabelAnchors, alternativeLabelText, alternativeShapes, courseRouteTotals, flatPaceSPerKm, formatClock, oobFeatures, parsePace } from "../../lib/editor/leg-alternatives";
import { createRouteFinder } from "../../lib/route/finder";
import { DEFAULT_COST_MODEL, SHORTEST_COST_MODEL, type CostModelNote, type LegCorridor, type RouteAlternative } from "@oxygen/shared/src/route/index.js";
import { legAt, legBounds, readProfileOpen, writeProfileOpen } from "../../lib/editor/profile-graph";
import { pointAtDistance } from "@oxygen/shared/src/terrain/profile/index.js";
import { ProfileMini, ProfilePanel } from "./ProfilePanel";
import { createHoverDotStore } from "../../lib/editor/hover-dot";
import type { EditorCheck } from "../../lib/editor/checks";
import { CourseSection, MultiSection, SelectionSection } from "./modes/CourseMode";
import { AddMenu, FieldHere, FieldQueueNotice, FieldSection, FieldSelection, FieldTopBar, FixStatus, OverflowMenu, type AddChoice } from "./modes/FieldMode";
import { useFieldSetters } from "./useFieldSetters";
import { MARKS_POLL_MS } from "./useFieldOutbox";
import { useFieldFix, useFieldGpsStop } from "./useFieldFix";
import { useSessionState } from "../../hooks/useSessionState";
import { useFieldOutbox } from "./useFieldOutbox";
import type { ControlMoveEntry } from "../../lib/offline/control-outbox";
import { useLayoutMode } from "./modes/LayoutMode";
import { MapsList } from "./layout/MapsList";
import { MAPS_LIST_ID, MAPS_LIST_KEY, mapsEntryLabel } from "../../lib/editor/maps-list";
import { useMapMode } from "./modes/MapMode";
import { checkInbound, editorSearchFor, fetchIfIdle, parseEditorUrl, type EditorUrlState } from "../../lib/editor/url";

/** The app's Back with its GPS running: a second press within this leaves the editor (and stops the GPS). */
const BACK_AGAIN_MS = 3_000;

/** How often the leg routes are asked again while a course is open: the server writes the automatic ones after an edit. */
const AUTO_ROUTE_POLL_MS = 8000;

type Pt = { x: number; y: number };
type Structure = course.WireCourseStructure;
type CourseObject = course.CourseObject;

const NO_DRAFTS: CourseObject[] = [];

/** The viewer's centre in paper mm (its published `data-centre-x/y`, µm), where a paste lands with the pointer off the map. */
function viewCentreMm(): Pt | null {
  const el = document.querySelector('[data-testid="map-viewer"]');
  const x = Number(el?.getAttribute("data-centre-x")), y = Number(el?.getAttribute("data-centre-y"));
  return el && Number.isFinite(x) && Number.isFinite(y) ? { x: x / 1000, y: y / 1000 } : null;
}

/** The kinds the inspector turns and flips (J11; user answer 4, "lines and areas"): not the toner saver, whose shape is the course's hull. */
const TURNABLE_PATH_KINDS: ReadonlySet<string> = new Set(["oob_area", "oob_line", "whiteout", "marked_route", "filter_region"]);
/** New map text: size on paper (§7). */
const TEXT_SIZE_MM = 4;

/** Props a new object of each drawn kind starts with (§7). */
function defaultProps(kind: AreaKind): CourseObject["props"] {
  return kind === "filter_region" ? { mode: "hide", symbols: [] } : {};
}

/** A conflict the user sees (docs/course-editor.md §3). */
type Notice = EditorNotice;

export function EditorPage() {
  const { t } = useTranslation("editor");
  const { t: tc, i18n } = useTranslation("courses");
  const isMobile = useMediaQuery("(max-width: 639px)");
  /** Under 900 px the docked Maps list and Layout mode's panel do not both fit beside a usable canvas (docs/course-layout.md §2, K3). */
  const narrow = useMediaQuery("(max-width: 899px)");
  const utils = trpc.useUtils();
  const [searchParams, setSearchParams] = useSearchParams();
  const { nameId } = useParams<{ nameId: string }>();
  // The URL as the editor opened (§1 "URL"; F31), read once.
  const [inbound] = useState(() => parseEditorUrl(searchParams));
  // A phone opens in Field mode (§9, §10); the URL's `mode` wins, but Layout is not a phone mode.
  const [state, dispatch] = useReducer(editorReducer, isMobile, (phone: boolean) => ({ ...initialEditorState, mode: initialModeFor({ phone, url: inbound.mode }) }));
  const fieldMode = state.mode === "field";
  const online = useOnlineStatus();
  const caps = useCapabilities();
  const canReview = caps.has("courses.review");
  const canEdit = caps.has("courses.edit");

  // Every write goes to the event the editor was opened on (MC-17, CRS-015): a client pinned to it, never the page
  // URL's event at send time. The route keys the page on the event, so a new event is a new page (`CourseEditorRoute`).
  const [client] = useState(() => trpcClientForEvent(nameId ?? ""));
  const [writes] = useState(() => new EditorWrites(client as unknown as EditorClient));
  // Ordinary writes side by side, an undo / redo step alone (D6: its guard sees only its own writes).
  const [gate] = useState(() => new WriteGate());
  // Field mode's entries go through the outbox under its own rules (§9 "Offline"); set before any entry is recorded.
  const fieldEntries = useRef(new WeakSet<object>());
  // Every other entry undoes and redoes under D6 (docs/course-editor.md §3): only while its rows are still as this
  // client left them, its rows renewed by each step.
  // The step runs holding the gate alone (`lock`): the entry is picked only once the writes asked for before have settled.
  const [undoStack] = useState(() => new UndoStack(50, async (entry, step, which) => {
    if (fieldEntries.current.has(entry)) { await step(); return undefined; }
    try {
      return await writes.guarded((entry.rows ?? []) as WrittenRow[], async () => step());
    } catch (e) {
      if (e instanceof UndoSkipped) e.step = which;
      throw e;
    }
  }, (op) => gate.runStep(op)));
  const [, setHistVersion] = useState(0);
  const bumpHistory = useCallback(() => setHistVersion((v) => v + 1), []);
  const [moveEpoch, setMoveEpoch] = useState(0);

  const [pendingOps, setPendingOps] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  /**
   * The sequence-list row the selected control was picked from (§4: *Remove from course* takes that visit), with
   * the path it was picked on (`key`: course, structure version, view and shown alternatives). It counts only while
   * the same control is selected on the same path; a map pick of the control drops it.
   */
  const [pickedRow, setPickedRow] = useState<{ id: number; seqIndex: number; key: string } | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [lastMovedId, setLastMovedId] = useState<number | null>(null);
  const [radioSwapOffer, setRadioSwapOffer] = useState<{ controlId: number; from: string; to: number; series: string } | null>(null);
  const exhaustedShown = useRef(false);
  const [showExhausted, setShowExhausted] = useState(false);
  const [allocSeriesId, setAllocSeriesId] = useState<string | null>(null);
  const [descControlId, setDescControlId] = useState<number | null>(null);

  // ─── Data ────────────────────────────────────────────────
  const controlList = trpc.control.list.useQuery();
  const seriesAllocation = trpc.controlSeries.allocation.useQuery(undefined, { staleTime: 60_000 });
  const controlCoords = trpc.course.controlCoordinates.useQuery(undefined, { staleTime: Number.POSITIVE_INFINITY });
  const courses = trpc.course.list.useQuery();
  const classes = trpc.class.list.useQuery();
  const mapInfo = trpc.course.mapFileInfo.useQuery(undefined, { staleTime: Number.POSITIVE_INFINITY });
  const mapMetadata = trpc.course.mapMetadata.useQuery(undefined, { staleTime: Number.POSITIVE_INFINITY, enabled: !!mapInfo.data });
  const mapScale = mapMetadata.data?.scale ?? null;
  const detail = trpc.course.detail.useQuery(
    { id: state.selectedCourseId ?? 0 },
    { enabled: state.selectedCourseId !== null },
  );

  const objectList = trpc.courseObject.list.useQuery(undefined, { staleTime: Number.POSITIVE_INFINITY });
  const documentHash = mapMetadata.data?.documentHash ?? null;
  const { state: docState } = useMapDocument(documentHash, nameId ?? null);
  const mapDoc = docState.status === "ready" ? docState.doc : null;
  // The event's patch (docs/map-patches.md §2.4): snapping and the eyedropper read the effective document.
  const mapPatch = useMapPatch(nameId ?? null, mapMetadata.data?.patchVersion);
  /** The layer's derivation and symbol sizes (the viewer reports them): ghost size, effective gaps. */
  const [courseInfo, setCourseInfo] = useState<Parameters<NonNullable<MapViewerEditorProps["onCourseInfo"]>>[0]>(null);

  useEffect(() => { if (objectList.data) writes.versions.seedAll("object", objectList.data); }, [objectList.data, writes]);
  useEffect(() => { if (courses.data) writes.versions.seedAll("course", courses.data); }, [courses.data, writes]);
  useEffect(() => { if (controlList.data) writes.versions.seedAll("control", controlList.data); }, [controlList.data, writes]);
  useEffect(() => { if (detail.data) writes.versions.seed("course", detail.data.id, detail.data.version); }, [detail.data, writes]);

  const sites: SiteRow[] = useMemo(
    () => (controlCoords.data ?? []).map((c) => ({ id: c.id, code: c.code, status: c.status, mapX: c.mapX, mapY: c.mapY, kind: c.kind })),
    [controlCoords.data],
  );
  const kindOf = useMemo(() => kindOfSites(sites), [sites]);
  /** A site's kind (course-layer.md §6.3): crossing and map-issue points are never items, `kindOf` reads them as controls. */
  const siteKindOf = useMemo(() => {
    const byId = new Map((controlCoords.data ?? []).map((c) => [c.id, c.kind as ControlKind] as const));
    return (id: number): ControlKind => byId.get(id) ?? "control";
  }, [controlCoords.data]);
  // A site this client just created counts before the coordinates refetch (`created`, below).
  const isMark = useCallback((id: number) => { if (created.current.get(id)?.mark) return true; const k = siteKindOf(id); return k === "crossing_point" || k === "map_issue"; }, [siteKindOf]);
  /** A crossing point's position, for the legs through it (§6.8). */
  const crossingPt = useCallback((leg: { crossing?: { controlId: number } } | undefined) => {
    const c = leg?.crossing ? (controlCoords.data ?? []).find((x) => x.id === leg.crossing!.controlId) : undefined;
    return c && (c.mapX !== 0 || c.mapY !== 0) && c.kind === "crossing_point" ? { x: c.mapX, y: c.mapY } : null;
  }, [controlCoords.data]);
  const coordsById = useMemo(() => new Map((controlCoords.data ?? []).map((c) => [c.id, c] as const)), [controlCoords.data]);
  const controlRowsById = useMemo(() => new Map((controlList.data ?? []).map((c) => [c.id, c] as const)), [controlList.data]);
  const selectedCourse = useMemo(
    () => (state.selectedCourseId !== null ? courses.data?.find((c) => c.id === state.selectedCourseId) ?? null : null),
    [state.selectedCourseId, courses.data],
  );

  /** Names for the D6 "undo skipped" notice, read when an undo is refused. */
  const latestNames = useRef({ courses: [] as readonly { id: number; name: string }[], coords: new Map<number, { code: string | null }>() });
  useEffect(() => { latestNames.current = { courses: courses.data ?? [], coords: coordsById }; }, [courses.data, coordsById]);
  /** The courses as last polled, for the D6 check of an undo whose `control.delete` cascades (below). */
  const latestCourses = useRef<readonly { id: number; version: string; controls: string; startControlId?: number | null; finishControlId?: number | null; parentCourseId?: number | null }[]>([]);
  useEffect(() => { latestCourses.current = courses.data ?? []; }, [courses.data]);
  /**
   * D6 for an undo that deletes a control this client created (§3): the delete cascades out of every course that
   * visits it, so the undo is skipped when a course other than `courseId` (the entry's own, if any) visits it now.
   */
  const onlyIn = useCallback((id: number, courseId: number | null) => {
    // The rule (the list's row stale behind this client's newer token, variants judged by their root): `undo-guard.ts`.
    const other = createdControlElsewhere(latestCourses.current, id, courseId, (c) => writes.versions.get("course", c));
    // Skipped as the control's undo: the other course's own entries stay.
    if (other) throw new UndoSkipped("control", id);
  }, [writes]);

  // Presence (D11): who else has a course open. Heartbeat on the poll's cadence while a course is open.
  const presence = useCoursePresence(state.selectedCourseId, state.mode);
  // A course token this client did not write moved: re-render has happened by the poll's invalidation; say so (never silent).
  const [external, setExternal] = useState<{ who: string | null; at: string | null } | null>(null);
  const seenCourse = useRef<{ id: number; version: string } | null>(null);
  const courseVersion = selectedCourse?.version;
  const courseSeq = selectedCourse?.id ?? null;
  useEffect(() => {
    const prev = seenCourse.current;
    seenCourse.current = courseSeq !== null && courseVersion !== undefined ? { id: courseSeq, version: courseVersion } : null;
    if (!prev || courseSeq !== prev.id) { setExternal(null); return; }
    if (!courseChangedElsewhere(prev.version, courseVersion, writes.ownCourseVersions)) return;
    setExternal({ who: null, at: null });
    void client.course.lastChange.query({ courseId: courseSeq }).then(
      (by) => setExternal((x) => (x ? { who: by?.name || null, at: by?.at ?? null } : x)),
      () => undefined,
    );
  }, [courseSeq, courseVersion, writes, client]);
  /**
   * The structure this client last wrote, until the course's detail catches up with it: placements
   * follow each other faster than the refetch (§6.1), so each one builds on its predecessor's result.
   */
  const localStructure = useRef<{ courseId: number; structure: Structure; version: string } | null>(null);
  const [, setLocalEpoch] = useState(0);
  /** The selected course's structure as stored (or read from its columns), while its detail is current. */
  const detailStructure: Structure | null = detail.data && detail.data.id === state.selectedCourseId ? (detail.data.structure as Structure) : null;
  const local = localStructure.current;
  const structure: Structure | null = local && local.courseId === state.selectedCourseId && detailStructure && BigInt(detail.data!.version) < BigInt(local.version)
    ? local.structure
    : detailStructure;
  /** The structure as drawn, start and finish explicit: each row's `path` names its item here (the leg into it is its `leg`). */
  const explicit = useMemo(() => (structure ? explicitStructure(structure, sites) : null), [structure, sites]);
  // ─── Variations (§12): the displayed alternatives, the variants, the view's orders ──
  const variants = useMemo(() => (structure ? courseShared.variantOrders(structure) : []), [structure]);
  const hasGroups = variants.length > 0;
  const variantKeys = useMemo(() => variants.map((v) => v.key), [variants]);
  // An edit that drops the shown variant's key (Loop, a removed alternative, undo) returns to Course view (§12).
  useEffect(() => {
    if (state.view === "variant" && structure && !variantKeys.includes(state.variantKey ?? "")) dispatch({ type: "variant", key: null });
  }, [state.view, state.variantKey, structure, variantKeys]);
  /** How the view shows each group: Variant view the variant's order, else the active alternatives (default the first). */
  const orders: GroupOrders | undefined = useMemo(() => {
    if (!structure || !hasGroups) return undefined;
    const variant = state.view === "variant" ? variants.find((v) => v.key === state.variantKey) : undefined;
    return variant ? variant.orders : courseViewOrders(structure, state.activeAlternatives);
  }, [structure, hasGroups, state.view, state.variantKey, state.activeAlternatives, variants]);
  /** The displayed path's identity (§4 *Remove from course*): a row index means the same visit only on it. */
  const structureVersion = structure && local && structure === local.structure ? local.version : (detail.data?.version ?? null);
  const pathKey = `${state.selectedCourseId}|${structureVersion}|${state.view}|${JSON.stringify(orders ?? null)}`;
  const pickedSeq = pickedRow && pickedRow.id === state.selectedControlId && pickedRow.key === pathKey ? pickedRow.seqIndex : null;
  /**
   * The variant Layout mode draws a root as (F8; course-editor.md §12, course-print.md §4.6):
   * the remembered key while the structure has it, else the first — a root prints only as its variants.
   */
  const sheetVariant = hasGroups && state.mode === "layout"
    ? (state.variantKey && variantKeys.includes(state.variantKey) ? state.variantKey : variantKeys[0])
    : null;
  const rows = useMemo(() => (structure ? displaySequence(structure, sites, orders) : []), [structure, sites, orders]);
  const blocks = useMemo(() => (structure && hasGroups ? variationBlocks(structure, sites, rows, orders) : []), [structure, hasGroups, sites, rows, orders]);
  const sequenceIds = useMemo(() => rows.filter((r) => r.kind === "control").map((r) => r.id), [rows]);
  /** Every site the course visits, in any alternative (§12: on the course, not faded). */
  const memberIds = useMemo(() => {
    const out = new Set(sequenceIds);
    for (const item of structure?.items ?? []) if (item.kind === "variation") for (const a of item.alternatives) for (const c of a.items) out.add(c.siteId);
    return out;
  }, [structure, sequenceIds]);
  /** The item a row names (undefined for a loop's anchor visit, §12). */
  const itemOfRow = useCallback((i: number) => (explicit && rows[i] ? itemAtPath(explicit, rows[i].path) : undefined), [explicit, rows]);
  const inventory = useMemo(
    () => buildInventoryView(seriesAllocation.data ?? [], (controlList.data ?? []).map((c) => c.codes)),
    [seriesAllocation.data, controlList.data],
  );
  const activeSeriesId = allocSeriesId !== null && inventory.some((s) => s.seriesId === allocSeriesId) ? allocSeriesId : null;
  // A materialised variant's controls are its root's (course-layer.md §12): it counts as the root, once.
  const membership = useMemo(() => {
    const list = courses.data ?? [];
    const nameOf = new Map(list.map((c) => [c.id, c.name] as const));
    const m = courseMembership(list.map((c) => (c.parentCourseId != null ? { ...c, name: nameOf.get(c.parentCourseId) ?? c.name } : c)));
    for (const [id, names] of m) m.set(id, [...new Set(names)]);
    return m;
  }, [courses.data]);
  /** The crossing points some course's leg runs through (§6.6: their kind stays). */
  const crossingRefs = useMemo(() => new Set((courses.data ?? []).flatMap((c) => Object.values(c.legs ?? {}).flatMap((l) => (l.crossing ? [Number(l.crossing.controlId)] : [])))), [courses.data]);

  // ─── Field mode (§9): the fix on paper, distance / bearing, check-off ─
  const rotationCorrection = mapMetadata.data?.rotationCorrection;
  const paperFrame = useMemo(() => (mapDoc ? paperFrameOf(mapDoc.header, rotationCorrection) : null), [mapDoc, rotationCorrection]);
  const checkedIds = useMemo(() => new Set((controlList.data ?? []).filter((c) => c.checkedAt).map((c) => c.id)), [controlList.data]);
  // Field tasks (§9 "Field tasks", slice L): the marks (put out, collected), what the setter is out doing, the list
  // in scope (the picked setter map's, else the course's).
  // On a venue box the marks table is empty (cloud-owned, not in the snapshot): Field mode offers Check only there.
  const lease = trpc.lease.status.useQuery(undefined, { staleTime: 60_000, refetchOnWindowFocus: false });
  const marksOn = !!nameId && lease.data?.nodeRole !== "venue";
  const fieldMarks = trpc.fieldMark.list.useQuery(undefined, { enabled: marksOn, refetchInterval: fieldMode ? MARKS_POLL_MS : false });
  const marksById = useMemo(() => new Map((fieldMarks.data?.controls ?? []).map((m) => [m.controlId, m])), [fieldMarks.data]);
  const [storedTask, setFieldTask] = useLocalStorage<FieldTask>(FIELD_TASK_KEY, "check");
  const fieldTask: FieldTask = marksOn ? storedTask : "check";
  // The GPS (§9); inside the Oxygen app placing and collecting take the app's GPS, which keeps going with the
  // screen off (docs/system/android-app.md).
  const geo = useFieldFix(fieldMode, fieldTask);
  const fix = fieldMode ? geo.position : null;
  const paperFix = useMemo(() => (fix ? fixToPaper(paperFrame, fix) : null), [fix, paperFrame]);
  // Kept for the tab (a reload, the app's page coming back) per event: a reload does not widen the scope to the course.
  const [setterSeq, setSetterSeq] = useSessionState<number | null>(`${FIELD_SETTER_PICK_KEY}:${nameId ?? ""}`, null);
  const fieldList = useMemo(() => fieldRows(rows, paperFix, mapScale, checkedIds, marksById), [rows, paperFix, mapScale, checkedIds, marksById]);
  const fieldSetters = useFieldSetters({ setterSeq, fix: paperFix, mapScale, marks: marksById });
  /** The list the toggles, the counts, the Next line and the GPS marks are about. */
  const scopeRows = fieldSetters.rows ?? fieldList;
  // With a setter map picked, the map draws only its controls unless the setter asks for all (the user's ask,
  // 2026-12-12; §9 "Setter map on the map"). Kept per browser.
  const [setterOnly, setSetterOnly] = useLocalStorage<boolean>(FIELD_SETTER_ONLY_KEY, true);
  // The selected control and controls in no setter map (CRS-002: one just placed, say) stay drawn too.
  const setterOnlyIds = useMemo(() => {
    const setter = fieldMode && setterOnly ? fieldSetters.picked?.setter : null;
    if (!setter) return null;
    const ids = new Set([...setter.controls, ...setter.unassigned]);
    if (state.selectedControlId !== null) ids.add(state.selectedControlId);
    return ids;
  }, [fieldMode, setterOnly, fieldSetters.picked, state.selectedControlId]);
  // A locked phone gets no GPS in a browser: the screen stays on while placing or collecting (row L3). The app's
  // GPS goes on with the screen off, so the app needs no lock.
  const screen = useWakeLock(fieldMode && fieldTask !== "check" && !geo.native);

  // ─── Write plumbing ──────────────────────────────────────
  const invalidate = useCallback(() => {
    void utils.course.controlCoordinates.invalidate();
    void utils.control.list.invalidate();
    void utils.course.list.invalidate();
    void utils.course.detail.invalidate();
    // Course objects are cached until reload in MapPanel: every write invalidates them (course-layer.md §8.3).
    void utils.courseObject.list.invalidate();
    void utils.course.checks.invalidate();
    // A structure write re-materialises the variants and deals their runners (F6b): Export ▾'s counts (F8).
    void utils.course.variantList.invalidate();
  }, [utils]);

  /** The rows each gesture's write produced tokens for, by the op `run` ran (`record` reads them for the entry). */
  const ranRows = useRef(new WeakMap<() => Promise<unknown>, WrittenRow[]>());
  /** The undo entries of `rows` go, and with them those of the rows a share or an unshare tied to them (K6b, `EditorWrites.tiedRows`). */
  const dropEntries = useCallback((rows: Pick<WrittenRow, "kind" | "id">[]) => {
    const gone = rows.flatMap((r) => [r, ...writes.tiedRows(r.kind, r.id)]);
    undoStack.remove((entry) => gone.some((g) => writesRow(entry, g, (r) => (r.kind === "pageObject" ? writes.rowNow("pageObject", r.id) : r.id))));
    bumpHistory();
  }, [undoStack, bumpHistory, writes]);
  /** An undo / redo refused under D6: its row's entries go, and the notice says who changed it and when. */
  const undoSkipped = useCallback((e: UndoSkipped) => {
    const row = { kind: e.kind, id: e.id };
    dropEntries([row]);
    const { courses: list, coords } = latestNames.current;
    const name = e.kind === "course" ? list.find((c) => c.id === e.id)?.name ?? null : e.kind === "control" ? coords.get(e.id)?.code ?? String(e.id) : null;
    setNotice({ kind: "undoSkipped", row, name, step: e.step });
    const same = (n: Notice | null) => n?.kind === "undoSkipped" && n.row.kind === row.kind && n.row.id === row.id;
    const by = e.kind === "course" ? client.course.lastChange.query({ courseId: e.id })
      : e.kind === "control" ? client.control.lastChange.query({ id: e.id }) : null;
    void by?.then((who) => setNotice((n) => (same(n) ? { ...(n as Extract<Notice, { kind: "undoSkipped" }>), by: who } : n)), () => undefined);
  }, [dropEntries, client]);

  /**
   * One write (or an undo / redo): pending count, the conflict notice or the error, then a reload. A success clears
   * a notice only when it wrote the notice's row (CRS-065, `clearsNotice`).
   */
  const run = useCallback(async <T,>(op: () => Promise<T>, move?: { controlId: number; mine: Pt }, opts?: { gated?: false; reload?: false }): Promise<T | undefined> => {
    setPendingOps((n) => n + 1);
    setErrorMsg(null);
    try {
      // `gated: false`: an undo / redo (its step takes the gate itself), or a write inside a held one (`queueStructure`).
      const { value: out, rows } = await (opts?.gated === false ? writes.collect(op) : gate.runShared(() => writes.collect(op)));
      ranRows.current.set(op, rows);
      setNotice((n) => (clearsNotice(n, rows, move) ? null : n));
      return out;
    } catch (thrown) {
      // A failed undo or redo of a share or an unshare (K6b): the older steps of its rows go, then the cause as any other.
      if (thrown instanceof UndoLost) dropEntries(thrown.rows);
      const e = thrown instanceof UndoLost ? thrown.cause : thrown;
      if (e instanceof UndoSkipped) undoSkipped(e);
      else if (e instanceof EditorConflict) {
        if (e.decision.kind === "moved" && move) {
          const { controlId, mine } = move;
          setNotice({ kind: "moved", controlId, mine, theirs: e.decision.theirs });
          // "Moved by X at T" (D11): the actor and clock of the control's last write.
          void client.control.lastChange.query({ id: controlId }).then(
            (by) => setNotice((n) => (n?.kind === "moved" && n.controlId === controlId ? { ...n, by } : n)),
            () => undefined,
          );
        }
        else setNotice({ kind: "refresh", items: e.decision.kind === "refresh" ? e.decision.differing : null, row: { kind: e.kind, id: e.id } });
      } else {
        setErrorMsg(e instanceof Error ? e.message : String(e));
      }
      return undefined;
    } finally {
      setPendingOps((n) => n - 1);
      // `reload: false`: a field mark, which reloads only the marks itself (the outbox): not every list on each mark.
      if (opts?.reload !== false) invalidate();
    }
  }, [invalidate, client, writes, undoSkipped, dropEntries, gate]);

  /**
   * Push an undo entry for a write that succeeded. `ranAs`: the op `run` ran for it, when not `redo` itself; the
   * rows it wrote become the entry's D6 guard (none known: its first step collects them, guarded from then on).
   */
  const record = useCallback((undo: () => Promise<unknown>, redo: () => Promise<unknown>, ranAs: () => Promise<unknown> = redo) => {
    // No rows known (the gesture wrote no token it was told of): guarded from its first step on, which collects them.
    const entry = { undo, redo, rows: ranRows.current.get(ranAs) ?? [] };
    undoStack.push(entry);
    bumpHistory();
    return entry;
  }, [undoStack, bumpHistory]);

  // Field mode's writes through the device's outbox (§9 "Offline", D9c): moves and check-offs queue while
  // offline and replay on reconnect. Their undo entries go through it too, so they alone undo while offline.
  // Inside the Oxygen app (0.2) the app's GPS marks by itself, with the screen off (docs/system/android-app.md
  // "Marking in the app"): it gets the task's controls here and its marks show through the outbox's overlay.
  const gpsActivityRef = useRef<() => void>(() => {});
  const nativeToGeo = useCallback((pt: { x: number; y: number }) => mmToGeo(paperFrame, pt.x, pt.y), [paperFrame]);
  const nativeMarks = useNativeMarks({
    enabled: fieldMode && canReview && marksOn && !!nameId && !!paperFrame
      && scopeRows.length > 0 && fieldMarks.data !== undefined && (setterSeq === null || fieldSetters.loaded),
    event: nameId ?? "",
    task: fieldTask === "check" ? null : fieldTask,
    scope: setterSeq !== null ? `setter:${setterSeq}` : `course:${selectedCourse?.id ?? ""}`,
    rows: scopeRows, toGeo: nativeToGeo, watching: geo.native && geo.watching,
    onSent: () => { void utils.fieldMark.list.invalidate(); },
    onNew: () => gpsActivityRef.current(),
  });
  const appMarks = useMemo(() => appMarkEntries(nativeMarks.marks, nameId ?? ""), [nativeMarks.marks, nameId]);
  const outbox = useFieldOutbox({ competitionId: nameId ?? "", writes, online, onSettled: invalidate, marksOn, fieldMode, appMarks });
  // No D6 rows: a queued entry's replay keeps the outbox's own conflict rules (§9 "Offline", docs/course-editor.md §3 Pending).
  const recordField = useCallback((undo: () => Promise<unknown>, redo: () => Promise<unknown>) => {
    const entry = { undo, redo };
    undoStack.push(entry);
    bumpHistory();
    fieldEntries.current.add(entry);
  }, [undoStack, bumpHistory]);
  // A queued move that met a move elsewhere on replay becomes the moved notice (§3), one at a time; settled
  // (Keep mine / Keep theirs, or moved again), it goes and the next follows.
  useEffect(() => {
    if (notice?.kind === "moved" && notice.queueSeq !== undefined) {
      if (!outbox.entries.some((e) => e.seq === notice.queueSeq && e.status === "conflict")) setNotice(null);
      return;
    }
    const c = outbox.entries.find((e): e is ControlMoveEntry => e.kind === "move" && e.status === "conflict");
    if (notice || !c || c.seq === undefined) return;
    const { controlId, seq } = c;
    setNotice({ kind: "moved", controlId, mine: { x: c.input.xpos, y: c.input.ypos }, theirs: c.theirs ?? null, queueSeq: seq });
    // "Moved by X at T" (D11), as for a direct write.
    void client.control.lastChange.query({ id: controlId }).then(
      (by) => setNotice((n) => (n?.kind === "moved" && n.queueSeq === seq ? { ...n, by } : n)),
      () => undefined,
    );
  }, [outbox.entries, notice, client]);

  const layoutNotify = useCallback((why: Refusal | "clipboardWrongTypePage" | "clipboardGraphicsUnknown") => setErrorMsg(t(why)), [t]);
  // The URL's hydration (below, "The URL"): its state is here because Layout picks a link's sheet only once the course is taken.
  const [hydration, setHydration] = useState<"course" | "view" | "control" | "done">("course");
  const pickCourse = useCallback((id: number) => dispatch({ type: "select-course", id }), []);
  // A club template's edit session (K10b, docs/course-layout.md §9 "Editing a template on a map"): the page's
  // while the editor is open, whatever mode is shown; the URL carries it with `mode=layout` only, and a phone
  // has no Layout mode. *Done* ends it.
  const [editTemplate, setEditTemplate] = useState<string | null>(() => (isMobile ? null : inbound.editTemplate));
  const endTemplateEdit = useCallback(() => setEditTemplate(null), []);
  const layoutMode = useLayoutMode({
    enabled: state.mode === "layout",
    nameId: nameId ?? "",
    course: selectedCourse ? { id: selectedCourse.id, name: selectedCourse.name } : null,
    // The Maps list has roots and plain courses (K1): a variant course counts as its root.
    selectedCourseId: selectedCourse?.parentCourseId ?? state.selectedCourseId,
    courses: courses.data,
    courseReady: hydration !== "course" && (courses.data !== undefined || courses.isError),
    onPickCourse: pickCourse,
    variantKey: sheetVariant,
    run,
    record,
    forget: dropEntries,
    writes,
    client,
    editTemplate,
    onEditDone: endTemplateEdit,
    notify: layoutNotify,
    viewCentre: viewCentreMm,
  });
  /** No course is drawn: view All controls; in Layout mode a map that prints none (All controls, a setter map: K2, `canvasViewOf`). */
  const canvasAll = state.mode === "layout" ? layoutMode.canvasView === "all" : state.view === "all";
  // Layout has no view (K1): entered from view All controls it opens the Maps list's All controls.
  const pickAllControls = layoutMode.pickAllControls;
  const setMode = useCallback((mode: EditorMode) => {
    if (mode === "layout" && state.mode !== "layout" && state.view === "all") pickAllControls();
    dispatch({ type: "mode", mode });
  }, [state.mode, state.view, pickAllControls]);
  /** The Maps list is shown (a preference; open by default; K1). */
  const [mapsOpen, setMapsOpen] = useLocalStorage(MAPS_LIST_KEY, true);
  // Map mode (§13): the event's map corrections, course edits locked — its own props, rail, inspector and keys.
  /** Drops undo entries (a promote drops Map mode's patch entries, §13 "Promote"). */
  const forget = useCallback((drop: (entry: object) => boolean) => {
    if (undoStack.remove(drop) > 0) bumpHistory();
  }, [undoStack, bumpHistory]);
  // While someone drags, types or a write is on its way, what others changed waits (§11).
  useEditHold(pendingOps > 0);
  const mapMode = useMapMode({ enabled: state.mode === "map", nameId: nameId ?? "", mapDoc, patch: mapPatch, canEdit, writes, run, record, forget });
  // A root's variants as stored, with their runners (F6b): Export ▾'s variant entries (F8).
  const variantList = trpc.course.variantList.useQuery({ courseId: selectedCourse?.id ?? 1 }, { enabled: !!selectedCourse && hasGroups });
  // The keys of the structure being edited (a new key has no runners until the write lands and they are dealt).
  const exportVariants = useMemo(() => {
    const counts = new Map((variantList.data ?? []).map((v) => [v.variantKey, v.runnerCount]));
    return variantKeys.map((key) => ({ key, runnerCount: counts.get(key) ?? 0 }));
  }, [variantKeys, variantList.data]);
  // The selected course's classes: Export ▾ lists them (docs/course-layout.md §7; K14).
  const courseClasses = trpc.layout.classOverrides.useQuery(
    { courseId: selectedCourse?.id ?? 1 },
    { enabled: !!selectedCourse },
  );

  // Sites this client created since the last refetch: their kind, position and code, for the writes and the
  // ghost that follow before `controlCoordinates` / `control.list` have them (§6.1).
  const created = useRef(new Map<number, { kind: "control" | "start" | "finish"; pt: Pt; code: number | null; mark?: boolean }>());
  useEffect(() => {
    if (pendingOps === 0) created.current.clear();
  }, [controlCoords.data, controlList.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const kindOfLatest: KindOf = useCallback((id: number) => created.current.get(id)?.kind ?? kindOf(id), [kindOf]);

  // The latest values for writes queued behind each other (a chain of placements runs one at a time).
  const latest = useRef({ detailStructure, detailVersion: detail.data?.version ?? null, selectedCourse, sites, kindOf: kindOfLatest, rows, siteKindOf, isMark, orders });
  latest.current = { detailStructure, detailVersion: detail.data?.version ?? null, selectedCourse, sites, kindOf: kindOfLatest, rows, siteKindOf, isMark, orders };

  /**
   * The structure as of now, read from refs: the one this client wrote last unless the course's detail
   * already holds a newer one. A queued placement can run before React re-renders after its predecessor.
   */
  const currentVersioned = useCallback((): { structure: Structure; version: string } | null => {
    const { detailStructure: d, detailVersion, selectedCourse: course } = latest.current;
    const mine = localStructure.current;
    if (mine && course && mine.courseId === course.id && d && detailVersion !== null && BigInt(detailVersion) < BigInt(mine.version)) return { structure: mine.structure, version: mine.version };
    return d && detailVersion !== null ? { structure: d, version: detailVersion } : null;
  }, []);
  const currentStructure = useCallback((): Structure | null => currentVersioned()?.structure ?? null, [currentVersioned]);

  /** The structure edits start from: the current one with its start and finish explicit. */
  const baseStructure = useCallback((): Structure | null => {
    const s = currentStructure();
    return s ? explicitStructure(s, latest.current.sites) : null;
  }, [currentStructure]);

  /**
   * `setStructure`, remembering the result as the local structure (every structure write and its undo / redo).
   * `since`: the course token the structure was built from (CRS-049), so a newer one from elsewhere is refused.
   */
  const writeStructure = useCallback(async (courseId: number, next: Structure, since?: string) => {
    const res = await writes.setStructure(courseId, next, since !== undefined ? { since } : undefined);
    localStructure.current = { courseId, structure: next, version: res.version };
    setLocalEpoch((v) => v + 1);
    return res;
  }, [writes]);

  /**
   * Structure edits run one at a time (CRS-018): each is built only once its predecessor's write has settled and
   * the local structure holds its result, so a second edit made while the first is in flight builds on it.
   */
  const [structureQueue] = useState(() => serialQueue());
  // Inside the gate (an undo / redo step never runs while an edit is built and sent, nor an edit while a step runs).
  const queueStructure = useCallback(<T,>(op: () => Promise<T>): Promise<T> => structureQueue(() => gate.runShared(op)), [structureQueue, gate]);

  /**
   * One sequence edit: `setStructure(next)`, undo writes back the structure it replaced. Queued (CRS-018), it is
   * built on the structure as the previous edit left it — on the course selected when it was asked for (another
   * course selected since drops it). `positional`: the edit names rows or legs by their place (a row's index, a
   * leg's path), which only mean the same on the structure it was clicked on: when an edit of this client changed
   * it meanwhile, the edit is dropped with "Do it again" (`structureMovedRetry`) rather than applied to another row.
   * An edit that leaves the structure as it was writes nothing; `refusal` is then shown (an add that would repeat a
   * control, `repeatRefused`, docs/course-editor.md §4).
   */
  const applyStructure = useCallback((edit: (s: Structure) => Structure, opts?: { positional?: boolean; refusal?: "repeatRefused" }): Promise<boolean> => {
    const courseId = latest.current.selectedCourse?.id ?? null;
    const clickedOn = currentVersioned()?.version ?? null;
    return queueStructure(async () => {
      const course = latest.current.selectedCourse;
      const cur = currentVersioned();
      const base = baseStructure();
      const action = queuedEditAction({ courseId, version: clickedOn }, { courseId: course?.id ?? null, version: cur?.version ?? null }, !!opts?.positional);
      if (action === "again") setErrorMsg(t("structureMovedRetry"));
      if (action !== "apply" || !course || !cur || !base) return false;
      const prev = cur.structure;
      const next = edit(base);
      if (next === base) {
        if (opts?.refusal) setErrorMsg(t(opts.refusal));
        return false;
      }
      const first = () => writeStructure(course.id, next, cur.version);
      if ((await run(first, undefined, { gated: false })) === undefined) return false;
      record(() => writeStructure(course.id, prev), () => writeStructure(course.id, next), first);
      return true;
    });
  }, [queueStructure, currentVersioned, baseStructure, writeStructure, run, record, t]);

  // ─── The selected leg (§6.7): the leg-click phantom on the selected course ──
  const selectedLeg = useMemo(() => {
    const insertAt = state.phantom?.insertAt;
    if (insertAt == null || !structure || state.mode !== "course" || state.view === "all" || state.view === "all-variations" || structure.orderMode !== "ordered") return null;
    const leg = legForInsert(rows, insertAt);
    // A loop's anchor visit has no item, so no leg props (§12).
    const item = leg && explicit ? itemAtPath(explicit, leg.path) : undefined;
    if (!leg || !leg.from.pt || !leg.to.pt || !item) return null;
    return { itemIndex: leg.itemIndex, path: leg.path, from: leg.from, to: leg.to, fromPt: leg.from.pt, toPt: leg.to.pt, props: item.leg ?? {} };
  }, [state.phantom, state.mode, state.view, structure, rows, explicit]);
  /** Leg editing is desktop and tablet; the phone shows the section read-only (08 §5.5). */
  const legEditable = !!selectedLeg && !isMobile;
  /** Desktop and tablet: a selected leg draws no click ring and opens no action bar (§6.7). */
  const legQuiet = legEditable;

  // ─── Leg routes (docs/course-elevation.md §7.4): a route per directed control pair, one of them chosen ───
  // The automatic routes (§7.5) land a moment after an edit, written by the server: the list is asked again while a course is open.
  const legRoutes = trpc.legRoute.list.useQuery(undefined, { enabled: !!nameId && state.mode === "course", refetchInterval: selectedCourse ? AUTO_ROUTE_POLL_MS : false });
  // A route that landed changed the stored climb of the courses running its pair.
  const autoRoutesKey = useMemo(() => (legRoutes.data ?? []).filter((r) => r.auto).map((r) => `${r.id}:${r.chosen ? 1 : 0}:${r.points.map((p) => `${p.x},${p.y}`).join(" ")}`).join("|"), [legRoutes.data]);
  const seenAutoRoutes = useRef<string | null>(null);
  useEffect(() => {
    if (!legRoutes.data) return;
    if (seenAutoRoutes.current !== null && seenAutoRoutes.current !== autoRoutesKey) void utils.course.list.invalidate();
    seenAutoRoutes.current = autoRoutesKey;
  }, [autoRoutesKey, legRoutes.data, utils]);
  const chosenRoutes = useMemo(() => chosenRouteMap(legRoutes.data), [legRoutes.data]);
  const selectedLegFrom = selectedLeg?.from.id ?? null;
  const selectedLegTo = selectedLeg?.to.id ?? null;
  const selectedPairRoutes = useMemo(
    () => (selectedLegFrom !== null && selectedLegTo !== null ? pairRoutes(legRoutes.data, selectedLegFrom, selectedLegTo) : []),
    [legRoutes.data, selectedLegFrom, selectedLegTo],
  );
  /** The route being drawn for the selected leg; it ends with the selection. */
  const [routeDraft, setRouteDraft] = useState<RouteDraft | null>(null);
  useEffect(() => {
    if (routeDraft && (selectedLegFrom !== routeDraft.from || selectedLegTo !== routeDraft.to)) setRouteDraft(null);
  }, [routeDraft, selectedLegFrom, selectedLegTo]);
  // A route write changes the stored climb of every course running the pair (§7.2).
  const afterRouteWrite = useCallback(() => { void utils.legRoute.list.invalidate(); void utils.course.list.invalidate(); }, [utils]);
  const saveRoute = trpc.legRoute.save.useMutation({ onSuccess: () => { setRouteDraft(null); afterRouteWrite(); } });
  const chooseRoute = trpc.legRoute.choose.useMutation({ onSuccess: afterRouteWrite });
  const deleteRoute = trpc.legRoute.delete.useMutation({ onSuccess: afterRouteWrite });
  const routeBusy = saveRoute.isPending || chooseRoute.isPending || deleteRoute.isPending;
  const startRoute = useCallback(() => {
    if (selectedLeg) setRouteDraft({ from: selectedLeg.from.id, to: selectedLeg.to.id, fromPt: selectedLeg.fromPt, toPt: selectedLeg.toPt, points: [] });
  }, [selectedLeg]);
  const saveRouteNow = saveRoute.mutate;
  const finishRoute = useCallback(() => {
    if (routeDraft && routeDraft.points.length > 0 && !routeBusy) saveRouteNow({ fromControlId: routeDraft.from, toControlId: routeDraft.to, points: routeDraft.points });
  }, [routeDraft, routeBusy, saveRouteNow]);
  const addRoutePoint = useCallback((pt: Pt) => setRouteDraft((d) => {
    const last = d?.points[d.points.length - 1];
    // A double click's second click lands on the first.
    if (!d || d.points.length >= courseShared.LEG_ROUTE_MAX_POINTS || (last && Math.hypot(last.x - pt.x, last.y - pt.y) < 1e-6)) return d;
    return { ...d, points: [...d.points, { x: pt.x, y: pt.y }] };
  }), []);
  const chooseRouteNow = chooseRoute.mutate;
  const chooseLegRoute = useCallback((id: string | null) => {
    if (id !== null) chooseRouteNow({ id, chosen: true });
    else { const chosen = selectedPairRoutes.find((r) => r.chosen); if (chosen) chooseRouteNow({ id: chosen.id, chosen: false }); }
  }, [chooseRouteNow, selectedPairRoutes]);
  const deleteRouteNow = deleteRoute.mutate;
  const deleteLegRoute = useCallback((id: string) => deleteRouteNow({ id }), [deleteRouteNow]);
  const drawingRoute = routeDraft !== null;
  // While a route is drawn its keys come first: Enter saves, Esc cancels, Backspace takes the last point back.
  useEffect(() => {
    if (!drawingRoute) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable) && e.key !== "Escape") return;
      // A focused button or link keeps its Enter: it presses what it is on.
      if (e.key === "Enter" && el && (el.tagName === "BUTTON" || el.tagName === "A")) return;
      if (e.key === "Enter") finishRoute();
      else if (e.key === "Escape") setRouteDraft(null);
      else if (e.key === "Backspace" || e.key === "Delete") setRouteDraft((d) => (d ? { ...d, points: d.points.slice(0, -1) } : d));
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [drawingRoute, finishRoute]);
  /** One leg edit: a patch of the item's `LegProps`, one `setStructure`, one undo entry. False when nothing was written. */
  const writeLeg = useCallback((patch: LegPatch): Promise<boolean> => {
    if (!selectedLeg) return Promise.resolve(false);
    const path = selectedLeg.path;
    return applyStructure((s) => setLegProps(s, path, patch), { positional: true });
  }, [selectedLeg, applyStructure]);
  /** The selected leg's identity: its course, item and sites (F21: a live draft belongs to one). */
  const legIdentity = selectedLeg && selectedCourse ? `${selectedCourse.id}/${selectedLeg.itemIndex}/${selectedLeg.from.id}>${selectedLeg.to.id}` : null;
  /**
   * The selected leg's live bends while a bend or grip drag is in flight (§6.7, F21): the layer redraws the course per
   * move. `live` during the drag, shown while its leg is selected; `held` from the release, shown until the course drawn
   * under it carries the written bends or leaves the ones it showed at the release (the `pendingMoves` rule), so the
   * band does not jump back while the list catches up. Dropped on a cancelled drag, Escape and a failed write; undo /
   * redo (`moveEpoch`) end it. `shownLegDraft` (below the course override) applies these rules (`shownLegDraftOf`).
   */
  const [legDraft, setLegDraft] = useState<HeldLegDraft | null>(null);
  /** The bends the canvas draws for a course's leg without a draft (set below, once the override is known). */
  const drawnLegBendsRef = useRef<(course: string, key: string) => readonly Bend[] | undefined>(() => undefined);
  const draftLegBends = useCallback((bends: Bend[] | null) => {
    if (!bends) return setLegDraft((d) => (d?.phase === "live" ? null : d));
    if (!selectedLeg || !selectedCourse || !legIdentity) return;
    setLegDraft({ course: selectedCourse.name, key: `${selectedLeg.from.id}>${selectedLeg.to.id}`, bends, leg: legIdentity, phase: "live", epoch: moveEpoch });
  }, [selectedLeg, selectedCourse, legIdentity, moveEpoch]);
  /** A bend gesture's one write (a drag's release, an Alt-click): its bends held as a draft until the list has them. */
  const writeLegBends = useCallback((bends: Bend[]) => {
    if (!selectedLeg || !selectedCourse || !legIdentity) return;
    const key = `${selectedLeg.from.id}>${selectedLeg.to.id}`;
    const draft: HeldLegDraft = { course: selectedCourse.name, key, bends, leg: legIdentity, phase: "held", from: drawnLegBendsRef.current(selectedCourse.name, key), epoch: moveEpoch };
    setLegDraft(draft);
    void writeLeg({ bends }).then((ok) => { if (!ok) setLegDraft((d) => (d === draft ? null : d)); });
  }, [selectedLeg, selectedCourse, legIdentity, writeLeg, moveEpoch]);
  /** The selected leg's focused bend (a click on its handle or row): `Delete` removes it. Keyed by the leg's item. */
  const [bendFocus, setBendFocus] = useState<{ itemIndex: number; index: number } | null>(null);
  const focusedBend = bendFocus && selectedLeg && bendFocus.itemIndex === selectedLeg.itemIndex && bendFocus.index < (selectedLeg.props.bends?.length ?? 0)
    ? bendFocus.index : null;
  const focusBend = useCallback((index: number | null) => {
    setBendFocus(index === null || !selectedLeg ? null : { itemIndex: selectedLeg.itemIndex, index });
  }, [selectedLeg]);
  /** **Add bend** in the Leg section and `B` (§6.7): a focused bend half way along the leg's longest straight part. */
  const addBendMid = useCallback((corner = false) => {
    if (!selectedLeg || !legEditable) return;
    const pts = courseShared.legPolylineOf(selectedLeg.fromPt, selectedLeg.props.bends ?? [], selectedLeg.toPt);
    let at = pts[0], longest = -1;
    for (let i = 1; i < pts.length; i++) {
      const d = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
      if (d > longest) { longest = d; at = { x: (pts[i].x + pts[i - 1].x) / 2, y: (pts[i].y + pts[i - 1].y) / 2 }; }
    }
    const { bends, index } = insertBendAt(selectedLeg.fromPt, selectedLeg.props.bends, selectedLeg.toPt, at, corner);
    writeLeg({ bends });
    setBendFocus({ itemIndex: selectedLeg.itemIndex, index });
  }, [selectedLeg, legEditable, writeLeg]);
  /** The bend row's **Smooth** / **Corner** (§6.7, tablets): one write. */
  const setBendCurve = useCallback((index: number, kind: "smooth" | "corner") => {
    if (!selectedLeg) return;
    const before = selectedLeg.props.bends ?? [];
    const bends = setBendKind(selectedLeg.fromPt, before, selectedLeg.toPt, index, kind);
    if (bends.some((b, i) => b !== before[i])) writeLeg({ bends });
  }, [selectedLeg, writeLeg]);
  // ─── Variation authoring (§12; 08 §5.3) ──────────────────
  /** *Create variation here*: on a selected top-level leg in Course view, desktop and tablet. */
  const variationHere = legEditable && state.view === "course" && !!explicit && !!state.phantom && state.phantom.insertAt !== null
    && canCreateGroup(explicit, state.phantom.insertAt, kindOf, orders);
  const createVariation = useCallback(() => {
    const at = state.phantom?.insertAt;
    if (at == null) return;
    let made: string | null = null;
    void applyStructure((s) => {
      const out = createGroup(s, at, latest.current.kindOf, latest.current.orders);
      made = out?.groupId ?? null;
      return out?.structure ?? s;
    }, { positional: true }).then((ok) => {
      // The new group's A is displayed and active: `K` places into it (§12).
      if (ok && made) dispatch({ type: "alternative", groupId: made, label: "A" });
    });
  }, [state.phantom, applyStructure]);
  /** One group edit: one `setStructure`, one undo entry. */
  const editGroup = useCallback((fn: (s: Structure) => Structure) => { void applyStructure(fn); }, [applyStructure]);
  const variationHandlers = useMemo(() => ({
    readOnly: isMobile,
    onTab: (groupId: string, label: string) => dispatch({ type: "alternative", groupId, label }),
    onAdd: (groupId: string) => {
      let label: string | null = null;
      void applyStructure((s) => {
        const out = addAlternative(s, groupId);
        label = out?.label ?? null;
        return out?.structure ?? s;
      }).then((ok) => { if (ok && label) dispatch({ type: "alternative", groupId, label }); });
    },
    onRemove: (groupId: string, label: string) => editGroup((s) => removeAlternative(s, groupId, label)),
    onRename: (groupId: string, label: string, next: string) => {
      void applyStructure((s) => renameAlternative(s, groupId, label, next)).then((ok) => {
        if (ok) dispatch({ type: "alternative", groupId, label: next.trim() });
      });
    },
    onLoop: (groupId: string, loop: boolean) => editGroup((s) => setLoop(s, groupId, loop)),
    onMoveTo: (seqIndex: number, groupId: string, label: string) =>
      void applyStructure((s) => moveToAlternative(s, seqIndex, groupId, label, latest.current.kindOf, latest.current.orders), { positional: true, refusal: "repeatRefused" }),
  }), [isMobile, applyStructure, editGroup]);
  /** The group the selection is in (a row, a leg into a group row, or the last activated): `1–9` picks its alternative. */
  const selectionGroup = useMemo(() => {
    const legRow = selectedLeg ? rows[selectedLeg.itemIndex] : undefined;
    const selRow = state.selectedControlId !== null ? rows.find((r) => r.id === state.selectedControlId && r.group) : undefined;
    const id = legRow?.group?.id ?? selRow?.group?.id ?? state.focusGroupId;
    return id ? blocks.find((b) => b.id === id) ?? null : null;
  }, [selectedLeg, rows, state.selectedControlId, state.focusGroupId, blocks]);
  /** `K` with an alternative activated and nothing selected (§12): the end of that alternative. */
  const focusInsertAt = useMemo(() => {
    const b = state.focusGroupId ? blocks.find((x) => x.id === state.focusGroupId) : undefined;
    return b && state.view === "course" ? alternativeEndAt(rows, b.itemIndex, b.active) : null;
  }, [state.focusGroupId, state.view, blocks, rows]);

  const canCorridor = legEditable && !selectedLeg?.props.corridor;
  const addCorridor = useCallback(() => { if (canCorridor) writeLeg({ corridor: DEFAULT_CORRIDOR }); }, [canCorridor, writeLeg]);

  /**
   * Description instructions (§4): the value this client wrote last, until `course.list` has it (a second
   * edit right after the first builds on the first); `version` is null while the write is in flight.
   */
  const [localInstructions, setLocalInstructions] = useState<{ courseId: number; value: Instructions; version: string | null } | null>(null);
  const instructionsBase: Instructions =
    localInstructions && selectedCourse && localInstructions.courseId === selectedCourse.id &&
    (localInstructions.version === null || BigInt(selectedCourse.version) < BigInt(localInstructions.version))
      ? localInstructions.value
      : selectedCourse?.descriptionInstructions ?? null;
  const shownInstructions = useMemo(() => instructionsOnCourse(instructionsBase, sequenceIds), [instructionsBase, sequenceIds]);
  /**
   * One instructions write — a gesture, its undo or its redo: the value shows at once and until `course.list`
   * carries it; refused, it is dropped (the refetch shows the stored one). Layout mode's block reads the
   * course's value through `resolveSheet`, so that is refetched.
   */
  const writeInstructions = useCallback(async (courseId: number, value: Instructions) => {
    setLocalInstructions({ courseId, value, version: null });
    const mine = (l: typeof localInstructions) => !!l && l.courseId === courseId && l.value === value;
    try {
      const res = await writes.setInstructions(courseId, value);
      setLocalInstructions((l) => (mine(l) ? { ...l!, version: res.version } : l));
      void utils.courseMap.resolveSheet.invalidate();
      return res;
    } catch (e) {
      setLocalInstructions((l) => (mine(l) ? null : l));
      throw e;
    }
  }, [writes, utils]);
  /**
   * Gestures queue behind each other (§3: a write sends its predecessor's token); a gesture queued behind
   * one that was refused is dropped with it, since it was built on the refused value.
   */
  const instructionsQueue = useRef<Promise<boolean>>(Promise.resolve(true));
  // `next` was built from this render's `shownInstructions` (the block's prop), so that is the value it replaces.
  const handleInstructions = useCallback((next: Instructions) => {
    const course = selectedCourse;
    const prev = shownInstructions;
    if (!course || JSON.stringify(prev) === JSON.stringify(next)) return;
    setLocalInstructions({ courseId: course.id, value: next, version: null });
    const redo = () => writeInstructions(course.id, next);
    instructionsQueue.current = instructionsQueue.current.then(async (predecessorOk) => {
      if (!predecessorOk) {
        setLocalInstructions((l) => (l && l.value === next ? null : l));
        return true;
      }
      if ((await run(redo)) === undefined) return false;
      record(() => writeInstructions(course.id, prev), redo);
      return true;
    });
  }, [selectedCourse, shownInstructions, writeInstructions, run, record]);

  /**
   * Create a site at `pt` — a control (code from the club allocation; SRR codes get radio) or a code-less
   * start / finish — and, with a course, write `edit(base, id)` into its structure: one undo entry (§4, §6.1).
   */
  const createSite = useCallback(async (pt: Pt, kind: "control" | "start" | "finish" | "crossing_point" | "map_issue" | "map_exchange", edit: ((s: Structure, id: number) => Structure) | null, positional = true): Promise<number | null> => {
    // The course and structure version the click was made on (positional insert, §3 "Structure edits").
    const courseId = latest.current.selectedCourse?.id ?? null;
    const clickedOn = currentVersioned()?.version ?? null;
    let code: number | null = null;
    let srr = false;
    // A map exchange takes a code like a control (§6.9).
    if (kind === "control" || kind === "map_exchange") {
      if (!controlList.data) return null;
      const allocation = seriesAllocation.data ?? [];
      const used = [...controlList.data.map((c) => c.codes), ...[...created.current.values()].flatMap((c) => (c.code !== null ? [String(c.code)] : []))];
      const next = nextSeriesControlCode(allocation, used, activeSeriesId);
      if (!next.entry && allocation.length > 0 && !exhaustedShown.current) {
        exhaustedShown.current = true;
        setShowExhausted(true);
      }
      code = next.code;
      srr = next.entry?.type === "srr";
    }
    const made = await run(() => (kind === "control" || kind === "map_exchange"
      ? client.control.create.mutate({ codes: String(code), status: 0, xpos: pt.x, ypos: pt.y, autoDescribe: true, ...(kind === "map_exchange" ? { kind } : {}) })
      : kind === "start" || kind === "finish"
        ? client.control.create.mutate({ status: kind === "start" ? 4 : 5, xpos: pt.x, ypos: pt.y })
        // Code-less, named "Passeringspunkt N" / "Kartutdelning N" by the server (course-layer.md §6.3).
        : client.control.create.mutate({ kind, xpos: pt.x, ypos: pt.y })));
    if (!made) return null;
    const id = made.id;
    created.current.set(id, { kind: kind === "start" || kind === "finish" ? kind : "control", pt, code, ...(kind === "crossing_point" || kind === "map_issue" ? { mark: true } : {}) });
    if (srr) await run(() => client.control.upsertConfig.mutate({ controlIds: [id], radioType: "internal_radio" }));
    // The structure part queues with the other structure edits (CRS-018), built on the structure as it is then.
    // An insert names its place in the structure as it was clicked on (positional, §3 "Structure edits").
    let again = false as boolean;
    const placed = edit && courseId !== null ? await queueStructure(async () => {
      const course = latest.current.selectedCourse;
      const cur = currentVersioned();
      const base = baseStructure();
      const action = queuedEditAction({ courseId, version: clickedOn }, { courseId: course?.id ?? null, version: cur?.version ?? null }, positional);
      if (action === "again") again = true;
      if (action !== "apply" || !course || !cur || !base) return false;
      const prev = cur.structure;
      const next = edit(base, id);
      const first = () => writeStructure(course.id, next, cur.version);
      if ((await run(first, undefined, { gated: false })) === undefined) return false;
      record(
        async () => { onlyIn(id, course.id); await writeStructure(course.id, prev); await writes.deleteControl(id); },
        async () => { await client.control.restore.mutate({ id }); await writeStructure(course.id, next); },
        first,
      );
      return true;
    }) : false;
    if (placed) return id;
    if (again) {
      // "Do it again": the control made for this placement goes too, so doing it again leaves one control, not two.
      if ((await run(() => writes.deleteControl(id))) !== undefined) {
        created.current.delete(id);
        setErrorMsg(t("structureMovedRetry"));
        return null;
      }
      // The delete failed (its error stays on the line): the control is kept with its delete as the undo.
    }
    record(async () => { onlyIn(id, null); await writes.deleteControl(id); }, () => client.control.restore.mutate({ id }));
    return id;
  }, [controlList.data, seriesAllocation.data, activeSeriesId, run, client, queueStructure, currentVersioned, baseStructure, writeStructure, writes, record, onlyIn, t]);

  /** Create a control at `pt`; with `insertAt` also into the selected course at that position (one undo entry). */
  const createControl = useCallback(async (pt: Pt, insertAt: number | null) => {
    const id = await createSite(pt, "control", insertAt !== null ? (s, newId) => insertSite(s, insertAt, newId, kindOfLatest, latest.current.orders) : null);
    if (id !== null) dispatch({ type: "placed", id });
  }, [createSite, kindOfLatest]);

  /** A code-less start / finish (named "Start N" / "Mål N" by the server), or a free map-issue point (§6.8). */
  const createRoleControl = useCallback(async (pt: Pt, role: "start" | "finish" | "map_issue") => {
    const id = await createSite(pt, role, null);
    if (id !== null) dispatch({ type: "placed", id });
  }, [createSite]);

  // ─── Gestures (stable: they flow through MapPanel's memo) ─
  /** The objects drawn in the view and whether `V` is the tool, for the map click (J7: a click inside an image selects it). */
  const clickContext = useRef<{ objects: readonly CourseObject[]; select: boolean; legQuiet: boolean }>({ objects: [], select: false, legQuiet: false });
  const handleMapClick = useCallback((pt: Pt) => {
    setRadioSwapOffer(null);
    const c = clickContext.current;
    // An image takes no press (a drag inside it pans); a click inside it, off every other target, selects it (§5, §7).
    const image = c.select ? imageAt(c.objects, pt) : null;
    if (image) return dispatch({ type: "select-object", id: image.id });
    // Off a selected leg the click only deselects (§6.7): no ring, no bar to dismiss.
    if (c.legQuiet) return dispatch({ type: "escape" });
    dispatch({ type: "map-click", x: pt.x, y: pt.y });
  }, []);

  const handleSelect = useCallback((idStr: string | null) => {
    setRadioSwapOffer(null);
    setPickedRow(null);
    const id = idStr === null ? null : parseInt(idStr, 10);
    if (id === null || !Number.isNaN(id)) dispatch({ type: "select", id });
  }, []);

  const handleMoveEnd = useCallback((idStr: string, pt: Pt) => {
    const id = parseInt(idStr, 10);
    if (Number.isNaN(id)) return;
    const prev = coordsById.get(id);
    dispatch({ type: "select", id });
    setLastMovedId(id);
    void (async () => {
      const from = prev ? { x: prev.mapX, y: prev.mapY } : undefined;
      // Field mode (§9 "Offline", D9c), or a control whose move already waits in the outbox (any mode: the newer
      // position merges into its entry instead of racing it): through the outbox, which sends at once when it can.
      if (fieldMode || outbox.entries.some((e) => e.kind === "move" && e.controlId === id)) {
        const redo = () => outbox.write({ kind: "move", input: { id, xpos: pt.x, ypos: pt.y, autoDescribe: true }, from });
        if ((await run(redo, { controlId: id, mine: pt })) === undefined || !prev) return;
        recordField(() => outbox.write({ kind: "move", input: { id, xpos: prev.mapX, ypos: prev.mapY, description: prev.description ?? null } }), redo);
        return;
      }
      const redo = () => writes.updateControl({ id, xpos: pt.x, ypos: pt.y, autoDescribe: true }, from);
      if ((await run(redo, { controlId: id, mine: pt })) === undefined || !prev) return;
      record(() => writes.updateControl({ id, xpos: prev.mapX, ypos: prev.mapY, description: prev.description ?? null }), redo);
    })();
  }, [coordsById, writes, run, record, fieldMode, outbox, recordField]);

  const handleLabelMoveEnd = useCallback((idStr: string, offset: { dx: number; dy: number }) => {
    const id = parseInt(idStr, 10);
    const course = selectedCourse;
    if (Number.isNaN(id) || !course) return;
    const prev = course.labelOffsets?.[idStr] ?? null;
    dispatch({ type: "select", id });
    void (async () => {
      const redo = () => writes.setLabelOffset(course.id, id, offset);
      if ((await run(redo)) === undefined) return;
      record(() => writes.setLabelOffset(course.id, id, prev), redo);
    })();
  }, [selectedCourse, writes, run, record]);

  const handleLegClick = useCallback((courseName: string, legIndex: number, pt: Pt) => {
    if (!selectedCourse || courseName !== selectedCourse.name) return;
    setRadioSwapOffer(null);
    setBendFocus(null);
    dispatch({ type: "leg-click", x: pt.x, y: pt.y, insertAt: insertIndexForLeg(rows, legIndex) });
  }, [selectedCourse, rows]);

  const handleDismiss = useCallback(() => {
    setRadioSwapOffer(null);
    dispatch({ type: "escape" });
  }, []);

  // ─── Selection actions ───────────────────────────────────
  const resetLabel = useCallback(() => {
    const course = selectedCourse, id = state.selectedControlId;
    if (!course || id === null) return;
    const prev = course.labelOffsets?.[String(id)] ?? null;
    if (!prev) return;
    void (async () => {
      const redo = () => writes.setLabelOffset(course.id, id, null);
      if ((await run(redo)) === undefined) return;
      record(() => writes.setLabelOffset(course.id, id, prev), redo);
    })();
  }, [selectedCourse, state.selectedControlId, writes, run, record]);

  /** Delete controls (one, or a multi-selection's): confirm, the server cascades; one undo entry restores all. */
  const deleteControls = useCallback((ids: number[]) => {
    if (ids.length === 0 || pendingOps > 0) return;
    const message = ids.length === 1
      ? tc("editor.deleteConfirm", { code: coordsById.get(ids[0])?.code ?? String(ids[0]) })
      : t("bulkDeleteConfirm", { count: ids.length });
    if (!window.confirm(message)) return;
    // The server cascades the delete out of every structure; undo puts the structures back.
    const affected = (courses.data ?? []).filter((c) => ids.some((sel) => c.controls.split(";").filter(Boolean).map(Number).includes(sel)
      || c.startControlId === sel || c.finishControlId === sel));
    void (async () => {
      const before = await Promise.all(affected.map((c) => utils.course.detail.fetch({ id: c.id }).then((d) => ({ id: c.id, structure: d.structure as Structure }))));
      const redo = async () => { for (const id of ids) await writes.deleteControl(id); return true; };
      if ((await run(redo)) === undefined) return;
      record(async () => {
        for (const id of ids) await client.control.restore.mutate({ id });
        for (const c of before) await writeStructure(c.id, c.structure);
      }, redo);
      for (const id of ids) dispatch({ type: "deleted", id });
      dispatch({ type: "set-multi", ids: [] });
    })();
  }, [pendingOps, coordsById, tc, t, courses.data, utils, writes, run, record, client, writeStructure]);
  const handleDelete = useCallback(() => {
    if (state.selectedControlId !== null) deleteControls([state.selectedControlId]);
  }, [state.selectedControlId, deleteControls]);

  const setRadioType = useCallback(async (controlId: number, radioType: "normal" | "internal_radio") => {
    await run(() => client.control.upsertConfig.mutate({ controlIds: [controlId], radioType }));
  }, [client, run]);

  const handleRadio = useCallback(() => {
    const id = state.selectedControlId;
    const control = id !== null ? controlRowsById.get(id) : undefined;
    if (!control) return;
    if ((control.config?.radioType ?? "normal") !== "normal") return void setRadioType(control.id, "normal");
    const allocation = seriesAllocation.data ?? [];
    if (allocation.length === 0 || codesHaveSrr(control.codes, allocation)) return void setRadioType(control.id, "internal_radio");
    const replacement = nextFreeSrrCode(allocation, (controlList.data ?? []).map((c) => c.codes));
    if (replacement) {
      setRadioSwapOffer({ controlId: control.id, from: control.codes, to: replacement.code, series: replacement.seriesName });
      return;
    }
    void setRadioType(control.id, "internal_radio");
  }, [state.selectedControlId, controlRowsById, seriesAllocation.data, controlList.data, setRadioType]);

  const confirmSwap = useCallback(() => {
    const offer = radioSwapOffer;
    if (!offer) return;
    setRadioSwapOffer(null);
    void (async () => {
      if ((await run(() => writes.updateControl({ id: offer.controlId, codes: String(offer.to) }))) === undefined) return;
      await setRadioType(offer.to, "internal_radio");
      dispatch({ type: "select", id: offer.to });
    })();
  }, [radioSwapOffer, run, writes, setRadioType]);

  const declineSwap = useCallback(() => {
    const offer = radioSwapOffer;
    if (!offer) return;
    setRadioSwapOffer(null);
    void setRadioType(offer.controlId, "internal_radio");
  }, [radioSwapOffer, setRadioType]);

  // ─── Descriptions ────────────────────────────────────────
  const descControl = descControlId !== null ? coordsById.get(descControlId) ?? null : null;
  const saveDescription = useCallback((next: ControlDescription | null) => {
    const id = descControlId;
    setDescControlId(null);
    if (id === null) return;
    setLastMovedId((v) => (v === id ? null : v));
    const prev = coordsById.get(id)?.description ?? null;
    void (async () => {
      const redo = () => writes.updateControl({ id, description: next });
      if ((await run(redo)) === undefined) return;
      record(() => writes.updateControl({ id, description: prev }), redo);
    })();
  }, [descControlId, coordsById, writes, run, record]);
  const closeDescription = useCallback(() => setDescControlId(null), []);

  useEffect(() => {
    if (lastMovedId !== null && state.selectedControlId !== lastMovedId) setLastMovedId(null);
  }, [state.selectedControlId, lastMovedId]);
  const selectedCoord = state.selectedControlId !== null ? coordsById.get(state.selectedControlId) ?? null : null;
  const suggestFor = selectedCoord && selectedCoord.id === lastMovedId && !!selectedCoord.description && !state.phantom && descControlId === null
    ? selectedCoord : null;
  const suggestQuery = trpc.control.suggestDescription.useQuery(
    { x: suggestFor?.mapX ?? 0, y: suggestFor?.mapY ?? 0 },
    { enabled: !!suggestFor && !!mapInfo.data, staleTime: Number.POSITIVE_INFINITY },
  );
  const suggestions = useMemo<EditorDescriptionSuggestion[]>(() => {
    const id = suggestFor?.id;
    const top = suggestQuery.data?.candidates?.[0];
    if (id == null || !top) return [];
    const next: ControlDescription = { d: top.d, ...(top.c ? { c: top.c } : {}), ...(top.e ? { e: top.e } : {}), ...(top.f ? { f: top.f } : {}), ...(top.g ? { g: top.g } : {}) };
    const cur = suggestFor?.description;
    if (cur && cur.d === next.d && cur.g === next.g && cur.c === next.c && cur.f === next.f && cur.e === next.e) return [];
    const iofD = ocadToIof("d", top.d);
    if (!iofD) return [];
    const parts = (["c", "d", "e", "f", "g"] as const).flatMap((col) => {
      const v = top[col];
      const iof = v ? ocadToIof(col, v) : null;
      return iof ? [iofSymbolName(iof, i18n.language)] : [];
    });
    const iofG = top.g ? ocadToIof("g", top.g) : null;
    const prev = suggestFor?.description ?? null;
    return [{
      id: String(top.isom),
      label: tc("editor.suggestedSingle", { label: parts.join(" · ") }),
      symbolSvg: IOF_SYMBOLS[iofD] ?? null,
      sideSvg: iofG ? IOF_SYMBOLS[iofG] ?? null : null,
      onApply: () => {
        setLastMovedId(null);
        void (async () => {
          const redo = () => writes.updateControl({ id, description: next });
          if ((await run(redo)) === undefined) return;
          record(() => writes.updateControl({ id, description: prev }), redo);
        })();
      },
    }];
  }, [suggestFor, suggestQuery.data, i18n.language, tc, writes, run, record]);

  // ─── Site fields (§6.6): kind, notes, hidden number ─────
  const updateField = useCallback((id: number, patch: { kind?: ControlKind; notes?: string }, prev: typeof patch) => {
    void (async () => {
      const redo = () => writes.updateControl({ id, ...patch });
      if ((await run(redo)) === undefined) return;
      record(() => writes.updateControl({ id, ...prev }), redo);
    })();
  }, [writes, run, record]);

  /** Check-off (§9; `courses.review`): one write, one undo entry (undo is the opposite check); through the outbox (D9c). */
  const checkControl = useCallback((id: number, checked: boolean) => {
    void (async () => {
      const redo = () => outbox.write({ kind: "check", controlId: id, checked });
      if ((await run(redo)) === undefined) return;
      recordField(() => outbox.write({ kind: "check", controlId: id, checked: !checked }), redo);
    })();
  }, [outbox, run, recordField]);

  /**
   * A field mark (§9 "Field tasks", slice L; `courses.review`): put out or collected, set or cleared. One write, one
   * undo entry (undo is the opposite mark), through the outbox: it waits offline and is replayed by its op id.
   */
  const setMark = useCallback((id: number, mark: "out" | "collected", on: boolean, opts: { via?: "tap" | "gps"; at?: string; fix?: { lat: number; lng: number; accuracyM: number; distanceM: number } | null } = {}) => {
    void (async () => {
      const at = opts.at ?? new Date().toISOString();
      const redo = () => outbox.write({ kind: "mark", controlId: id, mark, on, at: new Date().toISOString(), via: "tap", fix: null });
      const first = () => outbox.write({ kind: "mark", controlId: id, mark, on, at, via: opts.via ?? "tap", fix: opts.fix ?? null });
      if ((await run(first, undefined, { reload: false })) === undefined) return;
      recordField(() => outbox.write({ kind: "mark", controlId: id, mark, on: !on, at: new Date().toISOString(), via: "tap", fix: null }), redo);
    })();
  }, [outbox, run, recordField]);
  /** The row's toggle: the task's state (a check-off, or a mark). */
  const toggleForTask = useCallback((id: number, value: boolean) => {
    if (fieldTask === "check") checkControl(id, value);
    else setMark(id, fieldTask, value);
  }, [fieldTask, checkControl, setMark]);
  /** The task picker's tap: also lets the GPS mark's beep play later (iOS needs a tap). */
  const pickFieldTask = useCallback((task: FieldTask) => {
    if (task !== "check") {
      unlockFieldAudio();
      // In the app a tap starts its GPS: from Check through the task's swap, else (Place ↔ Collect, the same task
      // again after the app stopped it) at once.
      if (fieldTask === "check") geo.tap();
      else geo.restart();
    }
    setFieldTask(task);
  }, [setFieldTask, fieldTask, geo.tap, geo.restart]);
  // The task may be Place or Collect from an earlier visit (kept per device), and iOS suspends the audio when the
  // screen goes off: any tap while placing or collecting makes or resumes the context the beep needs.
  useEffect(() => {
    if (!fieldMode || fieldTask === "check") return;
    document.addEventListener("pointerdown", unlockFieldAudio, { passive: true });
    return () => document.removeEventListener("pointerdown", unlockFieldAudio);
  }, [fieldMode, fieldTask]);
  // GPS marks while placing or collecting (row L4): at once, buzz or beep; undo is the toggle or Undo.
  const fieldNext = useMemo(() => (fieldMode ? nextForTask(scopeRows, fieldTask) : null), [fieldMode, scopeRows, fieldTask]);
  // The control the setter stands at (§9 "At a control"): named large on the card, marked or not, until they walk
  // out of its circle. The last answer is kept for the hysteresis.
  const hereId = useRef<number | null>(null);
  const fieldHere = useMemo<FieldRow | null>(() => {
    const r = fieldMode ? hereFor(scopeRows, fix?.accuracy ?? null, hereId.current) : null;
    hereId.current = r?.id ?? null;
    return r;
  }, [fieldMode, scopeRows, fix]);
  const autoMark = useAutoMark({
    active: fieldMode && canReview && !geo.paused, task: fieldTask, rows: scopeRows, fix, takeFixes: geo.takeFixes,
    ready: scopeRows.length > 0 && (!marksOn || fieldMarks.data !== undefined) && (setterSeq === null || fieldSetters.loaded) && nativeMarks.settled,
    decide: !nativeMarks.deciding,
    toPaper: (f) => fixToPaper(paperFrame, f), mapScale,
    onMark: (task, made) => { gpsActivityRef.current(); setMark(made.id, task, true, { via: "gps", at: made.at, fix: made.fix }); },
  });
  // In the Oxygen app the GPS notification carries the same line (docs/system/android-app.md "Notification"), with
  // the time the app got it: a time that stops moving on the lock screen says the page stopped.
  const fieldNote = !fieldMode || fieldTask === "check" || !geo.native || !geo.watching ? null
    : fieldHere ? t("fieldNoteHere", { code: fieldHere.code, m: fieldHere.distanceM ?? 0, state: t(markedFor(fieldHere, fieldTask) ? `fieldHereDone_${fieldTask}` : `fieldHereTodo_${fieldTask}`) })
      : fieldNext?.row ? (fieldNext.row.distanceM !== null ? t("fieldNext", { code: fieldNext.row.code, m: fieldNext.row.distanceM, deg: fieldNext.row.bearingDeg }) : t("fieldNextNoFix", { code: fieldNext.row.code }))
        : fieldNext?.allDone ? t(fieldTask === "out" ? "fieldAllDone_out" : "fieldAllDone_collected") : null;
  // With the screen off the notification is all the setter sees: a fix too poor to mark, and marks not sent yet.
  // The app's refused marks are not waiting (nothing sends them again); its pending ones are.
  const fieldWaiting = outbox.counts.pending + outbox.counts.failed + nativeMarks.counts.pending;
  const fieldNoteFull = fieldNote === null ? null
    : [fieldNote, autoMark.weak ? t("fieldNoteWeak") : null, nativeMarks.auth === "expired" && nativeMarks.counts.pending > 0 ? t("fieldNoteSignIn", { count: nativeMarks.counts.pending }) : null, fieldWaiting > 0 ? t("fieldNoteWaiting", { count: fieldWaiting }) : null].filter(Boolean).join(" · ");
  const noteSent = useRef<{ text: string; at: number }>({ text: "", at: 0 });
  useEffect(() => {
    const fieldNote = fieldNoteFull;
    if (!fieldNote) return;
    const now = Date.now();
    const sent = noteSent.current;
    // A change of control or state at once; else (the metres counting) at most every 3 s, and the same line again
    // every 5 s so the app's time on it keeps moving while the page runs.
    const onlyMetres = (a: string) => a.replace(/\d+ m\b/, "").replace(/\d+°/, "");
    const changed = onlyMetres(fieldNote) !== onlyMetres(sent.text);
    if (!changed && now - sent.at < (fieldNote === sent.text ? 5000 : 3000)) return;
    noteSent.current = { text: fieldNote, at: now };
    nativeChannel()?.post({ type: "gps.note", text: fieldNote });
  }, [fieldNoteFull, fix]);
  // The page's own stops of the app's GPS (useFieldFix.ts): all done, or no mark, touch or control at hand for long.
  const gpsStop = useFieldGpsStop({ appGps: fieldMode && fieldTask !== "check" && geo.native, watching: geo.watching, allDone: !!fieldNext?.allDone, stopFor: geo.stopFor, fix });
  const gpsActivity = gpsStop.activity;
  gpsActivityRef.current = gpsActivity;
  useEffect(() => { if (fieldHere) gpsActivity(); }, [fieldHere, gpsActivity]);

  /**
   * The nudge pad (§9): each press is one move with undo, queued behind the previous so presses faster than
   * the refetch build on each other; `nudged` holds the newest position until `controlCoordinates` has it.
   */
  const [nudged, setNudged] = useState<{ id: number; pt: Pt } | null>(null);
  const nudgeQueue = useRef<Promise<unknown>>(Promise.resolve());
  const nudgeTo = useCallback((id: number, from: Pt, to: Pt) => {
    setNudged({ id, pt: to });
    setLastMovedId(id);
    const description = coordsById.get(id)?.description ?? null;
    nudgeQueue.current = nudgeQueue.current.then(async () => {
      // Through the outbox (D9c): queued while offline, sent at once otherwise.
      const redo = () => outbox.write({ kind: "move", input: { id, xpos: to.x, ypos: to.y, autoDescribe: true }, from });
      if ((await run(redo, { controlId: id, mine: to })) === undefined) { setNudged(null); return; }
      recordField(() => outbox.write({ kind: "move", input: { id, xpos: from.x, ypos: from.y, description } }), redo);
    }).catch(() => {});
  }, [outbox, run, recordField, coordsById]);
  useEffect(() => {
    if (!nudged) return;
    const c = coordsById.get(nudged.id);
    if (state.selectedControlId !== nudged.id || (c && Math.abs(c.mapX - nudged.pt.x) < 1e-6 && Math.abs(c.mapY - nudged.pt.y) < 1e-6)) setNudged(null);
  }, [nudged, coordsById, state.selectedControlId]);

  // ─── Course objects (§7) ─────────────────────────────────
  const objects = useMemo(() => objectList.data ?? [], [objectList.data]);
  const highlighted = useMemo(() => new Set(!canvasAll && selectedCourse ? [selectedCourse.name] : []), [canvasAll, selectedCourse]);
  // J10: an attached object is worked on where it is drawn (`shownObject`): its control's drawn position (the
  // layer's derivation; before it reports, the stored coordinates). Keyed by the positions' text, so a report that
  // changes nothing keeps every object as it was.
  const drawnKey = courseInfo?.derivation
    ? courseInfo.derivation.sites.map((d) => `${d.id}:${d.x}:${d.y}`).join(";")
    : `stored:${(controlCoords.data ?? []).filter((c) => c.mapX !== 0 || c.mapY !== 0).map((c) => `${c.id}:${c.mapX}:${c.mapY}`).join(";")}`;
  const drawnSites = useMemo(() => {
    const out: { id: number; x: number; y: number }[] = [];
    if (drawnKey.startsWith("stored:")) {
      for (const part of drawnKey.slice(7).split(";").filter(Boolean)) { const [id, x, y] = part.split(":").map(Number); out.push({ id, x, y }); }
    } else {
      for (const part of drawnKey.split(";").filter(Boolean)) { const [id, x, y] = part.split(":").map(Number); if (Number.isFinite(id)) out.push({ id, x, y }); }
    }
    return out;
  }, [drawnKey]);
  const sitePos = useMemo(() => {
    const m = new Map(drawnSites.map((d) => [d.id, { x: d.x, y: d.y }] as const));
    return (id: number) => m.get(id) ?? null;
  }, [drawnSites]);
  const objectsInView = useMemo(() => shownObjects(courseObjectsForView(objects, highlighted, courses.data ?? []), sitePos), [objects, highlighted, courses.data, sitePos]);
  /** An object as drawn (J10 `shownObject`), the stored one when its control is not drawn. */
  const shownById = (id: number): CourseObject | undefined => {
    const raw = objects.find((x) => x.id === id);
    return raw ? shownObject(raw, sitePos) ?? raw : undefined;
  };
  clickContext.current = { objects: objectsInView, select: state.mode === "course" && state.tool.kind === "select", legQuiet };
  const rawSelectedObject = state.selectedObjectId !== null ? objects.find((o) => o.id === state.selectedObjectId) ?? null : null;
  // J10: an attached object whose control is not drawn in the view is not selectable: it is dropped from the selection.
  const selectedObject = useMemo(() => (rawSelectedObject ? shownObject(rawSelectedObject, sitePos) : null), [rawSelectedObject, sitePos]);
  // J23 (docs/course-editor.md §7 "Fit to the map frame"): the print window of the sheet Layout mode opens by default
  // for this view, read while an image is selected in Course mode.
  const fitWanted = state.mode === "course" && selectedObject?.kind === "image";
  const fitSheets = trpc.courseMap.list.useQuery(undefined, { enabled: fitWanted });
  const fitSeq = fitWanted ? defaultSheetFor(fitSheets.data ?? [], { view: state.view, courseId: selectedCourse?.id ?? null }) : null;
  const fitSheet = trpc.courseMap.resolveSheet.useQuery({ seq: fitSeq ?? 1 }, { enabled: fitWanted && fitSeq !== null });
  const fitWindow = useMemo(() => (fitSeq !== null && fitSheet.data ? geometryOf(fitSheet.data, snapshotOf(fitSheet.data)).window : null), [fitSeq, fitSheet.data]);
  // So does one no longer in the list (deleted by an undo or by somebody else), but not one this page just made,
  // before the refetch brings it (`awaited`).
  // `run` asked for the list again before the id is put here, so an answer newer than it that lacks the object means
  // it is gone (undone or deleted meanwhile).
  const awaited = useRef(new Map<number, number>());
  const listedAt = objectList.dataUpdatedAt;
  const isAwaited = useCallback((id: number) => listedAt <= (awaited.current.get(id) ?? -1), [listedAt]);
  const selectedHidden = rawSelectedObject !== null ? selectedObject === null
    : state.selectedObjectId !== null && objectList.data !== undefined && !isAwaited(state.selectedObjectId);
  useEffect(() => { if (selectedHidden) dispatch({ type: "select-object", id: null }); }, [selectedHidden]);
  // J16: the object multi-selection as drawn. A member not drawn in the view leaves it, as above, and so does one no
  // longer in the list — except a duplicate's copies before the refetch (`awaited`).
  const multiObjects = useMemo(() => state.objectMulti.flatMap((id) => {
    const raw = objects.find((x) => x.id === id);
    const shown = raw ? shownObject(raw, sitePos) : null;
    return shown ? [shown] : [];
  }), [state.objectMulti, objects, sitePos]);
  const multiHidden = useMemo(() => state.objectMulti.filter((id) => {
    const raw = objects.find((x) => x.id === id);
    if (raw === undefined) return !isAwaited(id);
    return shownObject(raw, sitePos) === null;
  }), [state.objectMulti, objects, sitePos, isAwaited]);
  /** The multi-selection as shown now: a drag's or style edit's drafts, else the props last sent (as `selectedObject`'s keys). */
  const shownMulti = () => multiObjects.map((o) => ({
    ...o, geometry: drafts.get(o.id) ?? o.geometry, props: propDrafts.get(o.id) ?? sentProps.current.get(o.id) ?? o.props,
  }) as CourseObject);
  useEffect(() => {
    if (multiHidden.length > 0) dispatch({ type: "set-object-multi", ids: state.objectMulti.filter((id) => !multiHidden.includes(id)) });
  }, [multiHidden, state.objectMulti]);
  /** Geometry being dragged (vertex or body) or drawn, drawn instead of the stored one until the list catches up. */
  const [drafts, setDrafts] = useState<Map<number, CourseObject["geometry"]>>(new Map());
  /** Props shown with a geometry draft (J7: a crop writes both, so the canvas draws the new crop in the new box). */
  const [propDrafts, setPropDrafts] = useState<Map<number, CourseObject["props"]>>(new Map());
  /** Bumped when an inspector write failed: its optimistic values go (`ObjectSection.resetKey`). */
  const [styleReset, setStyleReset] = useState(0);
  useEffect(() => {
    // A gesture that ended without its last call leaves an entry: with no pointer down it is over.
    if (!isExternalHeld()) { gestureBefore.current.clear(); styleBefore.current.clear(); }
    const dragging = (id: number) => gestureBefore.current.has(id) || styleBefore.current.has(id);
    setDrafts((d) => draftsAfterList(d, dragging));
    setPropDrafts((d) => draftsAfterList(d, dragging));
    sentProps.current.clear();
  }, [objectList.data]);
  /** The selected object's focused vertex (a click on its handle): `Delete` removes it (§7 "Editing geometry"). */
  // Keyed by the object it belongs to, so a selection change drops it.
  const [focus, setFocus] = useState<{ objectId: number; index: number } | null>(null);
  const focusedVertex = focus && focus.objectId === state.selectedObjectId ? focus.index : null;
  const selectedObjectId = state.selectedObjectId;
  const setFocusedVertex = (index: number | null) =>
    setFocus(index === null || selectedObjectId === null ? null : { objectId: selectedObjectId, index });
  /** Per object, the geometry shown when the gesture in progress drew its first draft (`onObjectDraft`). */
  const gestureBefore = useRef(new Map<number, { geometry: CourseObject["geometry"]; version?: string }>());
  /**
   * Per object, the drafts a knob or crop drag found (J11): a cancel puts back only drafts that were there before it
   * (an earlier gesture's, still waiting for the list), never its own (J11 review (2)).
   */
  const styleBefore = useRef(new Map<number, { version: string; geometry?: CourseObject["geometry"]; props?: CourseObject["props"] }>());
  /**
   * Per object, the props of the last write sent (an inspector edit committed on blur, during a canvas press included),
   * until the list catches up: a knob or crop drag applies its change to these, so it never sends older props (J11 review (1)).
   */
  const sentProps = useRef(new Map<number, CourseObject["props"]>());
  /**
   * Crop mode (J11, §7 "Transform handles"): the selected image's edges crop. Page state, not an undo step; it holds
   * only while that image stays selected in Course mode with `V`, and is never offered on a coarse pointer.
   */
  const coarsePointer = useMediaQuery("(pointer: coarse)");
  const [cropModeId, setCropModeId] = useState<number | null>(null);
  const cropMode = cropModeId !== null && cropModeId === state.selectedObjectId && state.mode === "course" && state.tool.kind === "select" && !coarsePointer;
  useEffect(() => { if (cropModeId !== null && !cropMode) setCropModeId(null); }, [cropModeId, cropMode]);
  const setDraft = useCallback((id: number, geometry: CourseObject["geometry"] | null) => {
    setDrafts((prev) => {
      const next = new Map(prev);
      if (geometry) next.set(id, geometry); else next.delete(id);
      return next;
    });
  }, []);
  /** The object list when the pointer went down: a drag's edit is made on what it showed. */
  const pressedOn = useRef<readonly CourseObject[]>([]);
  const versionPressed = (id: number) => pressedOn.current.find((o) => o.id === id)?.version;
  /** A drag's first draft: what was shown before it (J10: an attached object's drawn place), and the row it is drawn from. */
  const startGesture = (id: number, geometry: CourseObject["geometry"]) => {
    const o = shownById(id);
    gestureBefore.current.set(id, { geometry: drafts.get(id) ?? o?.geometry ?? geometry, version: versionPressed(id) ?? o?.version });
  };
  /**
   * A drag's end: the object the write starts from, null when it is gone. The shown object (J10), so an attached one
   * is written with its drawn `at`; the geometry is what the gesture started from, for its undo (a previous gesture's
   * draft while the list catches up); so is the token, for a row somebody changed while it was dragged.
   */
  const endGesture = (id: number): CourseObject | null => {
    const o = shownById(id);
    const start = gestureBefore.current.get(id);
    gestureBefore.current.delete(id);
    return o ? ({ ...o, version: start?.version ?? o.version, geometry: start?.geometry ?? drafts.get(id) ?? o.geometry } as CourseObject) : null;
  };

  /** Create an object: one undo entry (undo deletes it; redo creates it again, under a new id). */
  const createObject = useCallback(async (body: Pick<CourseObject, "kind" | "geometry" | "props" | "scope"> & { attach?: CourseObject["attach"] }): Promise<number | null> => {
    const first = () => writes.createObject(body);
    const made = await run(first);
    if (!made) return null;
    // Its caller selects it before the list has it.
    awaited.current.set(made.id, Date.now());
    const box = { id: made.id };
    record(
      () => writes.deleteObject(box.id),
      async () => { box.id = (await writes.createObject(body)).id; },
      first,
    );
    return made.id;
  }, [run, writes, record]);

  const updateObject = useCallback((o: CourseObject, given: { geometry?: CourseObject["geometry"]; props?: CourseObject["props"]; scope?: CourseObject["scope"]; attach?: CourseObject["attach"] | null }, onFail?: () => void) => {
    // J10: geometry is where the object is drawn, so an attached one sends the drawn `at` with it (`o` is shown).
    const patch = given.geometry && o.attach && !("attach" in given) ? { ...given, attach: o.attach } : given;
    if (patch.props) sentProps.current.set(o.id, patch.props);
    const prev = { geometry: o.geometry, props: o.props, scope: o.scope, attach: o.attach ?? null };
    const before = Object.fromEntries(Object.keys(patch).map((k) => [k, prev[k as keyof typeof prev]]));
    void (async () => {
      const redo = () => writes.updateObject({ id: o.id, ...patch }, o.version);
      if ((await run(redo)) === undefined) return onFail?.();
      record(() => writes.updateObject({ id: o.id, ...before }), redo);
    })();
  }, [writes, run, record]);

  /**
   * *Attach to a control I click* (J10): armed for one object; the next control selected is the one it follows,
   * and the object is selected again. Another object's selection, or the button again, cancels it.
   */
  const [attachPick, setAttachPick] = useState<number | null>(null);
  useEffect(() => {
    if (attachPick === null) return;
    // Cancelled by another object's selection, by a selection cleared to nothing (Escape, an empty-map click), and by
    // leaving Course mode or `V`: the armed button is gone then, so nothing may attach out of sight.
    const controlId = state.selectedControlId;
    const cleared = state.selectedObjectId === null && controlId === null;
    if ((state.selectedObjectId !== null && state.selectedObjectId !== attachPick) || cleared || state.mode !== "course" || state.tool.kind !== "select") {
      setAttachPick(null);
      return;
    }
    if (controlId === null) return;
    const raw = objects.find((x) => x.id === attachPick);
    const site = drawnSites.find((d) => d.id === controlId);
    setAttachPick(null);
    if (!raw || !site) return;
    const shown = shownObject(raw, sitePos) ?? raw;
    updateObject(shown, attachPatch(shown, site));
    dispatch({ type: "select-object", id: attachPick });
  }, [attachPick, state.selectedControlId, state.selectedObjectId, state.mode, state.tool.kind, objects, drawnSites, sitePos, updateObject]);

  // ─── Duplicate, copy, cut, paste (J12, §7 "Duplicate, copy, cut, paste") ──
  const hoverPt = useRef<Pt | null>(null);
  /** The graphics a pasted image may name (`graphics.list`: the event's and the club's), fetched when needed; null when it failed. */
  const graphicIdsNow = useCallback(async (): Promise<Set<number> | null> => {
    const list = await utils.graphics.list.fetch().catch(() => null);
    return list ? new Set(list.map((g) => g.id)) : null;
  }, [utils]);

  /** `Ctrl+D`: a copy 3 mm down-right (an attachment kept), selected; one create, one undo entry. */
  const duplicateObject = useCallback(async (o: CourseObject) => {
    const body = duplicateBody(o);
    const id = await createObject({ ...body, scope: o.scope });
    if (id !== null) dispatch({ type: "select-object", id });
  }, [createObject]);

  /** `Ctrl+V`: the clipboard's object at the pointer (or the view centre), or onto each selected drawn control. */
  const pasteObject = useCallback(async () => {
    const entry = readClipboard();
    if (!entry || !nameId) return;
    const controlIds = state.multi.length > 0 ? state.multi : state.selectedControlId !== null ? [state.selectedControlId] : [];
    let graphicIds: Set<number> | null = null;
    if (entry.type === "course" && entry.object.kind === "image") {
      // Unknown graphics refuse nothing in `refusal`: a failed list is said, not let through or blamed on the graphic.
      graphicIds = await graphicIdsNow();
      if (!graphicIds) return setErrorMsg(t("clipboardGraphicsUnknown"));
    }
    const why = refusal(entry, { event: nameId, mode: "course", graphicIds, onControls: controlIds.length > 0 });
    if (why) return setErrorMsg(t(why));
    if (entry.type !== "course") return;
    const scope = pasteScope(entry, {
      event: nameId,
      drawnCourseIds: (courses.data ?? []).filter((c) => highlighted.has(c.name)).map((c) => c.id),
      currentCourseId: state.view !== "all" && selectedCourse ? selectedCourse.id : null,
    });
    if (controlIds.length > 0) {
      const targets = controlIds.flatMap((id) => drawnSites.find((d) => d.id === id) ?? []);
      if (targets.length === 0) return setErrorMsg(t("clipboardNoDrawnControl"));
      // One copy per control, attached; one undo entry for the batch (a failure rolls the made ones back).
      const bodies = targets.map((site) => ({ ...pasteOnSite(entry.object, site), scope }));
      const first = () => writes.createObjects(bodies);
      const made = await run(first);
      if (!made) return;
      const box = { ids: made.map((o) => o.id) };
      record(
        async () => { for (const id of box.ids) await writes.deleteObject(id); },
        async () => { box.ids = (await writes.createObjects(bodies)).map((o) => o.id); },
        first,
      );
      return;
    }
    const pt = hoverPt.current ?? viewCentreMm();
    if (!pt) return;
    const id = await createObject({ ...pasteAt(entry.object, pt), scope });
    if (id !== null) dispatch({ type: "select-object", id });
  }, [nameId, state.multi, state.selectedControlId, state.view, graphicIdsNow, t, courses.data, highlighted, selectedCourse, drawnSites, run, writes, record, createObject]);

  const deleteObject = useCallback((o: CourseObject) => {
    const body = { kind: o.kind, geometry: o.geometry, props: o.props, scope: o.scope, ...(o.attach ? { attach: o.attach } : {}) } as Pick<CourseObject, "kind" | "geometry" | "props" | "scope"> & { attach?: CourseObject["attach"] };
    const box = { id: o.id };
    void (async () => {
      const redo = async () => { await writes.deleteObject(box.id); return true; };
      if ((await run(redo)) === undefined) return;
      record(async () => { box.id = (await writes.createObject(body)).id; }, redo);
      dispatch({ type: "select-object", id: null });
    })();
  }, [writes, run, record]);

  /**
   * J16: several objects' updates as one write and one undo entry (a group move, a style field or the scope on a
   * multi-selection).
   * As `updateObject` per object: an attached one's geometry goes with its drawn `at` (J10).
   */
  const updateObjects = useCallback((items: { o: CourseObject; given: { geometry?: CourseObject["geometry"]; props?: CourseObject["props"]; scope?: CourseObject["scope"] } }[], onFail?: () => void) => {
    const changes = items.map(({ o, given }) => {
      const patch = given.geometry && o.attach ? { ...given, attach: o.attach } : given;
      if (patch.props) sentProps.current.set(o.id, patch.props);
      const prev = { geometry: o.geometry, props: o.props, scope: o.scope, attach: o.attach ?? null };
      const before = Object.fromEntries(Object.keys(patch).map((k) => [k, prev[k as keyof typeof prev]]));
      return { input: { id: o.id, ...patch }, undo: { id: o.id, ...before }, since: o.version };
    });
    if (changes.length === 0) return;
    void (async () => {
      const redo = () => writes.updateObjects(changes);
      if ((await run(redo)) === undefined) return onFail?.();
      record(() => writes.updateObjects(changes.map((c) => ({ input: c.undo, undo: c.input }))), redo);
    })();
  }, [writes, run, record]);

  /** J16: `Delete` on an object multi-selection: one write per object, one undo entry (undo creates them again). */
  const deleteObjectsMany = useCallback((list: readonly CourseObject[]) => {
    if (list.length === 0) return;
    const bodies = list.map((o) => ({ kind: o.kind, geometry: o.geometry, props: o.props, scope: o.scope, ...(o.attach ? { attach: o.attach } : {}) }) as Pick<CourseObject, "kind" | "geometry" | "props" | "scope"> & { attach?: CourseObject["attach"] });
    const box = { ids: list.map((o) => o.id) };
    void (async () => {
      const redo = async () => { await writes.deleteObjects(box.ids.map((id, i) => ({ id, body: bodies[i] }))); return true; };
      if ((await run(redo)) === undefined) return;
      record(async () => { box.ids = (await writes.createObjects(bodies)).map((o) => o.id); }, redo);
      dispatch({ type: "set-object-multi", ids: [] });
    })();
  }, [writes, run, record]);

  /** J16: `Ctrl+D` on an object multi-selection: a copy of each 3 mm down-right, the copies selected; one undo entry. */
  const duplicateObjectsMany = useCallback(async (list: readonly CourseObject[]) => {
    if (list.length === 0) return;
    const bodies = list.map((o) => ({ ...duplicateBody(o), scope: o.scope }));
    const first = () => writes.createObjects(bodies);
    const made = await run(first);
    if (!made) return;
    const box = { ids: made.map((o) => o.id) };
    record(
      async () => { for (const id of box.ids) await writes.deleteObject(id); },
      async () => { box.ids = (await writes.createObjects(bodies)).map((o) => o.id); },
      first,
    );
    // The copies are selected before the list has them: they wait for it rather than leave the selection.
    for (const id of box.ids) awaited.current.set(id, Date.now());
    dispatch({ type: "set-object-multi", ids: box.ids });
  }, [run, writes, record]);

  // ─── Snapping (§6.2) ──────────────────────────────────────
  const snapIndex = useMemo(
    () => (state.snapping && mapDoc ? snapIndexForDocument(mapDoc.hash, mapDoc.bytes, mapPatch) : null),
    [state.snapping, mapDoc, mapPatch],
  );
  const snap = useCallback((pt: Pt): Pt => snapIndex?.nearest(pt) ?? pt, [snapIndex]);

  // ─── The filter region's symbol list and eyedropper (§6.4, §7) ─────
  const filterSelected = selectedObject?.kind === "filter_region";
  const pickIndex = useMemo(() => (filterSelected && mapDoc ? pickIndexForDocument(mapDoc.hash, mapDoc.bytes, mapPatch) : null), [filterSelected, mapDoc, mapPatch]);
  const filterGroups = useMemo(
    () => (pickIndex && mapDoc ? symbolGroups(mapDoc.header, pickIndex.objectsPerSymbol, i18n.language) : null),
    [pickIndex, mapDoc, i18n.language],
  );
  /** What the last pick did, for the region it was made on. */
  const [pickNote, setPickNote] = useState<{ objectId: number; note: { kind: "added" | "already"; label: string } | { kind: "miss" } } | null>(null);
  /** The props the last pick wrote, until the stored object catches up: consecutive picks build on each other. */
  const pickBase = useRef<{ id: number; version: string; props: CourseObject["props"] } | null>(null);
  const pickAt = useCallback((pt: Pt, toleranceMm: number) => {
    const o = selectedObject;
    if (o?.kind !== "filter_region" || !pickIndex || !filterGroups || !mapDoc) return;
    const base = (pickBase.current?.id === o.id && pickBase.current.version === o.version ? pickBase.current.props : o.props) as typeof o.props;
    const hit = pickIndex.symbolAt(pt, toleranceMm);
    let next: typeof o.props | null = null;
    let label = "";
    if (hit && typeof base.symbols === "object" && !Array.isArray(base.symbols)) {
      // Colours mode: the colour of the pass under the click joins.
      if (hit.colour !== null) {
        next = { ...base, symbols: { colours: [...new Set([...base.symbols.colours, hit.colour])].sort((a, b) => a - b) } };
        label = mapDoc.header.colours[hit.colour]?.name ?? String(hit.colour);
      }
    } else if (hit) {
      // The hit symbol's whole group joins (§7: one entry per heading); "all" becomes a pick of that group.
      const g: SymbolGroup | null = groupOfSymbol(filterGroups, hit.symbolIdx);
      if (g) {
        const cur = Array.isArray(base.symbols) ? base.symbols : [];
        next = { ...base, symbols: [...new Set([...cur, ...g.members])].sort((a, b) => a - b) };
        label = `${g.code} ${g.name}`;
      }
    }
    if (!next) { setPickNote({ objectId: o.id, note: { kind: "miss" } }); return; }
    if (JSON.stringify(next.symbols) === JSON.stringify(base.symbols)) { setPickNote({ objectId: o.id, note: { kind: "already", label } }); return; }
    setPickNote({ objectId: o.id, note: { kind: "added", label } });
    pickBase.current = { id: o.id, version: o.version, props: next };
    updateObject({ ...o, props: base } as CourseObject, { props: next });
  }, [selectedObject, pickIndex, filterGroups, mapDoc, updateObject]);

  // ─── Tools (§6) ──────────────────────────────────────────
  const gesture = useRef<Gesture>(null);
  const [, setRedraw] = useState(0);
  const redraw = useCallback(() => setRedraw((v) => v + 1), []);
  /** The armed chain, kept in a ref as well: queued placements read the newest. */
  const chainRef = useRef<PlacementState | null>(null);
  const placeQueue = useRef<Promise<unknown>>(Promise.resolve());
  /** The undo entries of placements (`Ctrl+Z` steps the chain back only for one of them). */
  const placementEntries = useRef(new WeakSet<object>());
  const [hover, setHover] = useState<{ pt: Pt; target: ToolPointer["target"] } | null>(null);
  /** F27: the placement loupe toggle (top-bar magnifier, the phone's overflow, `L`) — a per-browser preference, off by default. */
  const [placementLoupe, setPlacementLoupe] = useLocalStorage(PLACEMENT_LOUPE_KEY, false);
  const togglePlacementLoupe = useCallback(() => setPlacementLoupe((v) => !v), [setPlacementLoupe]);
  const onHover = useCallback((p: ToolPointer | null) => {
    setHover((prev) => {
      if (!p) return prev === null ? prev : null;
      const pt = snap(p.pt);
      const same = prev && Math.abs(prev.pt.x - pt.x) < 1e-6 && Math.abs(prev.pt.y - pt.y) < 1e-6 && prev.target?.kind === p.target?.kind
        && (prev.target as { id?: unknown } | null)?.id === (p.target as { id?: unknown } | null)?.id;
      return same ? prev : { pt, target: p.target };
    });
  }, [snap]);

  // §12: with an alternative activated and nothing selected, a visit tool starts at the end of that alternative.
  const armContext = useCallback((tool?: PlacementTool) => ({
    rows, course: !!(selectedCourse && structure), selectedControlId: state.selectedControlId,
    legInsertAt: state.phantom?.insertAt
      ?? (tool !== undefined && isVisitTool(tool) && state.selectedControlId === null ? focusInsertAt : null),
  }), [rows, selectedCourse, structure, state.selectedControlId, state.phantom, focusInsertAt]);

  const setTool = useCallback((tool: EditorTool) => {
    gesture.current = null;
    chainRef.current = tool.kind === "place" ? tool.chain : null;
    setHover(null);
    dispatch({ type: "tool", tool });
  }, []);

  const armPlace = useCallback((tool: PlacementTool) => {
    const current = chainRef.current;
    const chain = current ? switchTool(current, tool, armContext(tool)) : armPlacement(tool, armContext(tool));
    setTool({ kind: "place", chain });
  }, [armContext, setTool]);

  const exitTool = useCallback(() => setTool({ kind: "select" }), [setTool]);
  // The eyedropper belongs to the selected filter region (§6.4): another selection ends it.
  useEffect(() => { if (state.tool.kind === "pick-symbol" && !filterSelected) exitTool(); }, [state.tool.kind, filterSelected, exitTool]);

  const setChain = useCallback((chain: PlacementState) => {
    chainRef.current = chain;
    dispatch({ type: "chain", chain });
  }, []);

  /** One click of an armed tool (08 §5.3): a new site, or an existing one reused; one write chain, one undo entry. */
  const place = useCallback((p: ToolPointer) => {
    const pt = snap(p.pt);
    const targetId = p.target?.kind === "site" ? Number(p.target.id) : null;
    placeQueue.current = placeQueue.current.then(async () => {
      const chain = chainRef.current;
      if (!chain) return;
      const kindOfL = latest.current.kindOf;
      const targetKind = targetId !== null ? kindOfL(targetId) : null;
      let id: number | null;
      if (chain.tool === "crossing") {
        // §6.8: on a selected leg the site is created (or an existing crossing point reused) and the leg
        // routed through it, one undo entry; without a leg a free site.
        const legAt = chain.insertAt;
        const leg = legAt !== null ? legForInsert(latest.current.rows, legAt) : null;
        const route = leg ? (s: Structure, siteId: number) => setLegProps(s, leg.path, { crossing: { controlId: siteId } }) : null;
        if (targetId !== null) {
          if (latest.current.siteKindOf(targetId) !== "crossing_point") return;
          if (!route) { dispatch({ type: "select", id: targetId }); return; }
          if (!(await applyStructure((s) => route(s, targetId), { positional: true }))) return;
          id = targetId;
        } else {
          id = await createSite(pt, "crossing_point", route);
        }
      } else if (isVisitTool(chain.tool)) {
        // `K` reuses a control (an exchange too: it is one), `X` only an exchange (§6.9).
        const exchange = chain.tool === "exchange";
        if (targetId !== null) {
          if (targetKind !== "control" || latest.current.isMark(targetId)) return;
          if (exchange && latest.current.siteKindOf(targetId) !== "map_exchange") return;
          // Reuse the site: into the course at the insertion point, no new site.
          if (chain.insertAt === null) { dispatch({ type: "select", id: targetId }); return; }
          const at = chain.insertAt;
          if (!(await applyStructure((s) => insertSite(s, at, targetId, kindOfL, latest.current.orders), { positional: true, refusal: "repeatRefused" }))) return;
          id = targetId;
        } else {
          const at = chain.insertAt;
          id = await createSite(pt, exchange ? "map_exchange" : "control", at !== null ? (s, newId) => insertSite(s, at, newId, kindOfL, latest.current.orders) : null);
        }
      } else {
        const role = chain.tool;
        const edit = chain.insertAt !== null ? (s: Structure, siteId: number) => setRole(s, role, siteId, kindOfL) : null;
        if (targetId !== null) {
          if (targetKind !== role) return;
          if (edit && !(await applyStructure((s) => edit(s, targetId)))) return;
          id = targetId;
        } else {
          // A role names its site, not a place: built on the structure as it is then.
          id = await createSite(pt, role, edit, false);
        }
      }
      if (id === null || chainRef.current !== chain) return;
      if (undoStack.top) placementEntries.current.add(undoStack.top);
      dispatch({ type: "placed", id });
      const next = afterPlaced(chain, id);
      if (endsChain(chain)) exitTool(); // a finish ends the chain, as does a crossing point on a leg
      else setChain(next);
    }).catch(() => {});
  }, [snap, applyStructure, createSite, setChain, exitTool, undoStack]);

  /** `A` → a kind: the polygon flow, or the toner saver's hull from the course straight away. */
  const startArea = useCallback((kind: AreaChoice) => {
    if (kind !== "toner_saver") return setTool(areaTool(kind));
    const pts = rows.flatMap((r) => (r.pt ? [r.pt] : []));
    const hull = tonerSaverGeometry(pts, TONER_MARGIN_MM);
    if (!hull || !selectedCourse) return;
    void (async () => {
      const id = await createObject({ kind: "toner_saver", geometry: hull, props: { marginMm: TONER_MARGIN_MM }, scope: { courses: [selectedCourse.id], classes: [] } });
      setTool({ kind: "select" });
      if (id !== null) dispatch({ type: "select-object", id });
    })();
  }, [rows, selectedCourse, createObject, setTool]);

  const finishArea = useCallback((kind: AreaKind, vertices: Vertex[]) => {
    setTool({ kind: "select" });
    void (async () => {
      const id = await createObject({ kind, geometry: vertices, props: defaultProps(kind), scope: { all: true } } as Pick<CourseObject, "kind" | "geometry" | "props" | "scope">);
      if (id !== null) dispatch({ type: "select-object", id });
    })();
  }, [createObject, setTool]);

  // `I` (J7): the graphics' pixel sizes, for the placed box's aspect (the picker's query, cached).
  const graphicsList = trpc.graphics.list.useQuery(undefined, { enabled: state.mode === "course" && !!nameId });
  const imageBox = useCallback((graphicId: number, pt: Pt) => {
    const g = graphicsList.data?.find((x) => x.id === graphicId);
    return imageBoxAt(pt, g?.widthPx, g?.heightPx);
  }, [graphicsList.data]);
  const placeImage = useCallback((graphicId: number, pt: Pt) => {
    setTool({ kind: "select" });
    void (async () => {
      const id = await createObject({ kind: "image", geometry: imageBox(graphicId, pt), props: { graphicId }, scope: { all: true } });
      if (id !== null) dispatch({ type: "select-object", id });
    })();
  }, [createObject, setTool, imageBox]);

  const placeText = useCallback((pt: Pt) => {
    setTool({ kind: "select" });
    void (async () => {
      const id = await createObject({ kind: "text", geometry: [pt], props: { text: t("newText"), fontSizeMm: TEXT_SIZE_MM }, scope: { all: true } });
      if (id !== null) dispatch({ type: "select-object", id });
    })();
  }, [createObject, setTool, t]);

  /** `G`'s target: the selected control's circle, or the clicked leg (§6.3). */
  const gapTarget = useMemo((): GapTarget | null => {
    const radiusMm = courseInfo?.metrics?.circleRadiusMm ?? 2.5;
    const sel = state.selectedControlId;
    if (sel !== null) {
      const c = coordsById.get(sel);
      if (!c || kindOf(sel) !== "control" || (c.mapX === 0 && c.mapY === 0)) return null;
      const stored = controlRowsById.get(sel)?.circleGaps ?? [];
      const effective = courseInfo?.derivation?.sites.find((d) => d.id === String(sel))?.cuts ?? [];
      return { kind: "circle", siteId: sel, centre: { x: c.mapX, y: c.mapY }, radiusMm, gaps: stored.length ? stored : effective, stored: stored.length > 0 };
    }
    const insertAt = state.tool.kind === "gap" ? state.tool.legInsertAt : state.phantom?.insertAt;
    if (insertAt == null || !structure) return null;
    const leg = legForInsert(rows, insertAt);
    const fromPt = leg?.from.pt, toPt = leg?.to.pt;
    if (!leg || !fromPt || !toPt) return null;
    const { itemIndex, from, to } = leg;
    // A loop's anchor visit has no item (§12): no leg target rather than another item's leg.
    const item = explicit ? itemAtPath(explicit, leg.path) : undefined;
    if (!item) return null;
    const stored = item.leg?.gaps ?? [];
    const via = crossingPt(item.leg);
    const bends = via ? courseShared.routedBends(fromPt, item.leg?.bends, via, toPt) : item.leg?.bends;
    const effective = courseInfo?.derivation?.courses[0]?.legs.find((l) => l.from === String(from.id) && l.to === String(to.id))?.gaps ?? [];
    // Fractions of the bent length (§6.3): the target is the leg's polyline through its bends.
    return { kind: "leg", itemIndex, points: legPolyline(fromPt, bends, toPt), gaps: stored.length ? stored : effective, stored: stored.length > 0 };
  }, [courseInfo, state.selectedControlId, state.phantom, state.tool, coordsById, kindOf, controlRowsById, structure, rows, explicit, crossingPt]);

  const writeGaps = useCallback((target: GapTarget, gaps: AngularGap[] | FractionGap[]) => {
    if (target.kind === "circle") {
      const id = target.siteId;
      const prev = controlRowsById.get(id)?.circleGaps ?? [];
      void (async () => {
        const redo = () => writes.updateControl({ id, circleGaps: gaps } as Parameters<typeof writes.updateControl>[0]);
        if ((await run(redo)) === undefined) return;
        record(() => writes.updateControl({ id, circleGaps: prev } as Parameters<typeof writes.updateControl>[0]), redo);
      })();
    } else {
      // The target's row (its index) names the leg's item by its path (§12).
      const path = latest.current.rows[target.itemIndex]?.path;
      if (path) void applyStructure((s) => setLegGaps(s, path, gaps as FractionGap[]), { positional: true });
    }
  }, [controlRowsById, writes, run, record, applyStructure]);

  // The ghost's description: the top autodetect candidate under the cursor (08 §5.3), asked once the pointer rests.
  const [ghostAsk, setGhostAsk] = useState<Pt | null>(null);
  const placing = state.tool.kind === "place" ? state.tool.chain : null;
  useEffect(() => {
    if (!placing || !isVisitTool(placing.tool) || !hover || hover.target) { setGhostAsk(null); return; }
    const h = setTimeout(() => setGhostAsk({ x: Math.round(hover.pt.x * 10) / 10, y: Math.round(hover.pt.y * 10) / 10 }), 150);
    return () => clearTimeout(h);
  }, [placing, hover]);
  const ghostSuggest = trpc.control.suggestDescription.useQuery(
    { x: ghostAsk?.x ?? 0, y: ghostAsk?.y ?? 0 },
    { enabled: !!ghostAsk && !!mapInfo.data, staleTime: Number.POSITIVE_INFINITY },
  );
  const ghostDescription = useMemo(() => {
    const top = ghostAsk ? ghostSuggest.data?.candidates?.[0] : undefined;
    if (!top) return null;
    const parts = (["c", "d", "e", "g"] as const).flatMap((col) => {
      const v = top[col];
      const iof = v ? ocadToIof(col, v) : null;
      return iof ? [iofSymbolName(iof, i18n.language)] : [];
    });
    return parts.length ? parts.join(" · ") : null;
  }, [ghostAsk, ghostSuggest.data, i18n.language]);

  const nextCode = useMemo(() => {
    if (!controlList.data) return null;
    const used = [...controlList.data.map((c) => c.codes), ...[...created.current.values()].flatMap((c) => (c.code !== null ? [String(c.code)] : []))];
    return nextSeriesControlCode(seriesAllocation.data ?? [], used, activeSeriesId).code;
  }, [controlList.data, seriesAllocation.data, activeSeriesId, pendingOps]); // eslint-disable-line react-hooks/exhaustive-deps

  const ptOf = useCallback((id: number): Pt | null => {
    const c = coordsById.get(id);
    if (c && (c.mapX !== 0 || c.mapY !== 0)) return { x: c.mapX, y: c.mapY };
    return created.current.get(id)?.pt ?? null;
  }, [coordsById]);

  /** The climb along a leg's line while it is placed or dragged (docs/course-elevation.md §4.5): set once heights are read, below. */
  const legClimbRef = useRef<LegClimbOf | null>(null);
  const ghost = useMemo(() => {
    if (!placing || !hover) return null;
    const reuseId = hover.target?.kind === "site" ? Number(hover.target.id) : null;
    const crossing = placing.tool === "crossing";
    const reusable = (id: number) => (crossing
      ? siteKindOf(id) === "crossing_point"
      : placing.tool === "exchange"
        ? siteKindOf(id) === "map_exchange"
        : !isMark(id) && kindOfLatest(id) === placing.tool);
    const reuse = reuseId !== null && reusable(reuseId) ? reuseId : null;
    const at = reuse !== null ? ptOf(reuse) ?? hover.pt : hover.pt;
    const info = ghostInfo(placing, rows, at, ptOf);
    const radiusMm = placing.tool === "finish" ? courseInfo?.metrics?.finishRadiusMm ?? 3 : placing.tool === "start" ? courseInfo?.metrics?.startRadiusMm ?? 3.5 : courseInfo?.metrics?.circleRadiusMm ?? 2.5;
    const code = reuse !== null ? coordsById.get(reuse)?.code ?? String(reuse) : null;
    const label = reuse !== null
      ? t("ghostReuse", { code })
      : isVisitTool(placing.tool)
        ? [info.number !== null ? String(info.number) : null, nextCode !== null ? String(nextCode) : null].filter(Boolean).join("-")
        : t(placing.tool === "start" ? "kindStart" : placing.tool === "crossing" ? "kind_crossing_point" : "kindFinish");
    const legLabel = info.legs[0] ? legLengthLabel(info.legs[0][0], info.legs[0][1], mapScale, [], legClimbRef.current) : null;
    // §6.8: the ghost 710 turns along the selected leg's segment nearest the cursor; north without a leg.
    let angleDeg: number | undefined;
    if (crossing && placing.insertAt !== null) {
      const leg = legForInsert(rows, placing.insertAt);
      const item = leg && explicit ? itemAtPath(explicit, leg.path) : undefined;
      if (leg?.from.pt && leg.to.pt) {
        const pts = legPolyline(leg.from.pt, item?.leg?.bends, leg.to.pt);
        const near = projectOnPolyline(pts, at);
        if (near) {
          const a = pts[near.segment], b = pts[near.segment + 1];
          angleDeg = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
        }
      }
    }
    const role = crossing ? "crossing_point" as const : isVisitTool(placing.tool) ? "control" as const : placing.tool as "start" | "finish";
    return { at, radiusMm, role, angleDeg, label, labelOnLayer: reuse === null && isVisitTool(placing.tool), description: reuse === null && !crossing ? ghostDescription : null, legs: info.legs, legMm: info.legMm, legLabel, reuse };
  }, [placing, hover, kindOfLatest, siteKindOf, isMark, ptOf, rows, explicit, courseInfo, coordsById, t, nextCode, ghostDescription, mapScale]);

  // The visit the click would write, drawn by the layer (§6.1): one course request per hover. Keyed by
  // primitives: the ghost itself changes with every course reply (its radius), which must not re-request.
  const ghostX = ghost?.at.x, ghostY = ghost?.at.y, ghostReuse = ghost?.reuse ?? null;
  const ghostLayerLabel = ghost?.labelOnLayer ? ghost.label : "";
  const provisional = useMemo((): ProvisionalVisit | null => {
    // A crossing point is no visit (§6.8): the layer draws nothing provisional for it.
    if (!placing || placing.tool === "crossing" || placing.insertAt === null || ghostX === undefined || ghostY === undefined) return null;
    return {
      role: placing.tool === "exchange" ? "map_exchange" : placing.tool, insertAt: placing.insertAt, pt: { x: ghostX, y: ghostY },
      ...(ghostReuse !== null ? { reuseId: String(ghostReuse) } : { code: nextCode !== null ? String(nextCode) : "" }),
      ...(ghostLayerLabel ? { label: ghostLayerLabel } : {}),
    };
  }, [placing, ghostX, ghostY, ghostReuse, nextCode, ghostLayerLabel]);

  const sitesForTools = useMemo(() => sites.filter((x) => x.mapX !== 0 || x.mapY !== 0)
    .map((x) => ({ id: x.id, x: x.mapX, y: x.mapY, kind: kindOf(x.id) })), [sites, kindOf]);

  // All variations' numbers (F15): the items the layer numbers — role control, positioned.
  const positionedIds = useMemo(() => new Set(sitesForTools.map((x) => x.id)), [sitesForTools]);

  const insertOnLeg = useCallback((target: { courseId: string; index: number }, pt: Pt) => {
    // All variations is a read-only overlay (§12): its spine's legs are not the rows'.
    if (!selectedCourse || target.courseId !== selectedCourse.name || state.view === "all-variations") return;
    void createControl(snap(pt), insertIndexForLeg(rows, target.index));
  }, [selectedCourse, rows, createControl, snap, state.view]);

  const courseView = !canvasAll;
  /** The one course the layer highlights — and the only one it splices the provisional visit into. */
  // With a setter map picked and only its controls drawn (§9 "Setter map on the map"), the map is the setter
  // sheet's view: codes, no course line (the user's pick, 2026-12-12).
  const highlightCourseName = courseView && !setterOnlyIds ? selectedCourse?.name : undefined;

  const tool = state.tool;
  const toolBinding: EditorToolBinding | null = (() => {
    switch (tool.kind) {
      case "place":
        // The layer draws the visit only under the highlighted course (Course view).
        return placeBinding({
          ghost, provisionalDrawn: !!highlightCourseName && provisionalDrawn(provisional),
          onHover, onPlace: place, onExit: exitTool, touch: { placeLabel: t("touchPlace"), doneLabel: t("touchDone") },
        });
      case "area":
        return areaBinding({
          gesture, poly: tool.poly, hover: hover?.pt ?? null, onHover, snap,
          onPoly: (poly) => dispatch({ type: "polygon", poly }),
          onDone: (vertices) => finishArea(tool.poly.kind, vertices),
          onCancel: exitTool,
        });
      case "text":
        return textBinding({ onPlace: placeText, onExit: exitTool, snap, hover: hover?.pt ?? null, onHover });
      case "image": {
        const graphicId = tool.graphicId;
        return imageBinding({
          graphicId, box: (pt) => imageBox(graphicId ?? 0, pt), onPlace: (pt) => { if (graphicId !== null) placeImage(graphicId, pt); },
          onExit: exitTool, snap, hover: hover?.pt ?? null, onHover,
        });
      }
      case "pick-symbol":
        return pickIndex ? pickSymbolBinding({ onPick: pickAt, onExit: exitTool }) : null;
      case "gap":
        return gapTarget ? gapBinding({
          gesture, target: gapTarget, redraw,
          onAdd: (gap) => writeGaps(gapTarget, gapTarget.kind === "circle" ? mergeCircleGaps([...gapTarget.gaps, gap as AngularGap]) : mergeLegGaps([...gapTarget.gaps, gap as FractionGap])),
          onRemove: (i) => writeGaps(gapTarget, (gapTarget.gaps as (AngularGap | FractionGap)[]).filter((_, k) => k !== i) as AngularGap[] | FractionGap[]),
          onExit: exitTool,
        }) : null;
      case "select":
        return withPress(selectBinding({
          gesture, redraw, selected: selectedObject, focusedVertex, onVertexFocus: setFocusedVertex,
          objects: objectsInView.map((o) => (drafts.has(o.id) || propDrafts.has(o.id) ? { ...o, geometry: drafts.get(o.id) ?? o.geometry, props: propDrafts.get(o.id) ?? o.props } as CourseObject : o)),
          sites: sitesForTools, multi: state.multi, ringMm: courseInfo?.metrics?.circleRadiusMm ?? 2.5, aspectLock: state.aspectLock,
          cropMode: cropMode && selectedObject?.kind === "image",
          onCropMode: (on) => setCropModeId(on ? selectedObjectId : null),
          onObjectStyleDraft: (id, change) => {
            const o = shownById(id);
            if (!o) return;
            if (!change) {
              // A cancel: back to the drafts found at the first draft, or none.
              const found = styleBefore.current.get(id);
              styleBefore.current.delete(id);
              setDraft(id, found?.geometry ?? null);
              setPropDrafts((d) => { const n = new Map(d); if (found?.props) n.set(id, found.props); else n.delete(id); return n; });
              return;
            }
            if (!styleBefore.current.has(id)) styleBefore.current.set(id, { version: versionPressed(id) ?? o.version, geometry: drafts.get(id), props: propDrafts.get(id) });
            const found = styleBefore.current.get(id)!;
            const base = found.props ?? sentProps.current.get(id) ?? o.props;
            if (change.geometry) setDraft(id, change.geometry);
            setPropDrafts((d) => new Map(d).set(id, stylePatch(base as StyleValue, change.patch) as CourseObject["props"]));
          },
          onObjectStyled: (id, change) => {
            const o = shownById(id);
            const found = styleBefore.current.get(id);
            styleBefore.current.delete(id);
            if (!o) return;
            // What is shown now (an earlier gesture's draft, else the props last sent, else the list's): the undo's
            // "before" and the base the change applies to.
            const before = { ...o, version: found?.version ?? o.version, geometry: found?.geometry ?? o.geometry, props: found?.props ?? sentProps.current.get(id) ?? o.props } as CourseObject;
            const props = stylePatch(before.props as StyleValue, change.patch) as CourseObject["props"];
            const given = { props, ...(change.geometry ? { geometry: change.geometry } : {}) };
            if (change.geometry) setDraft(id, change.geometry);
            setPropDrafts((d) => new Map(d).set(id, props));
            // One write, one undo entry; a props-only change (the knob) sends no geometry, so no `attach` (J10's rule).
            updateObject(before, given, () => {
              setDraft(id, null);
              setPropDrafts((d) => { const n = new Map(d); n.delete(id); return n; });
              setStyleReset((k) => k + 1);
            });
          },
          onToggleMulti: (id) => dispatch({ type: "toggle-multi", id }),
          onLasso: (ids) => dispatch({ type: "set-multi", ids }),
          onSelectObject: (id) => dispatch({ type: "select-object", id }),
          objectMulti: state.objectMulti,
          onToggleObject: (id) => dispatch({ type: "toggle-object", id }),
          onObjectsDraft: (next) => {
            // J16: a group move's drafts, as `onObjectDraft` per member; null (a cancel) drops them.
            for (const id of state.objectMulti) {
              const geometry = next?.get(id) ?? null;
              if (geometry && !gestureBefore.current.has(id)) startGesture(id, geometry);
              if (!geometry) gestureBefore.current.delete(id);
              setDraft(id, geometry);
            }
          },
          onObjectsMoved: (moves) => {
            const items = moves.flatMap(({ id, geometry }) => {
              const from = endGesture(id);
              setDraft(id, geometry);
              return from ? [{ o: from, given: { geometry } }] : [];
            });
            updateObjects(items, () => { for (const m of moves) setDraft(m.id, null); });
          },
          onObjectDraft: (id, geometry) => {
            // The first draft of a gesture keeps what was shown before it: the undo's "before".
            // J10: the shown geometry (an attached object's drawn place), as the binding's.
            if (geometry && !gestureBefore.current.has(id)) startGesture(id, geometry);
            if (!geometry) gestureBefore.current.delete(id);
            setDraft(id, geometry);
          },
          onObjectMoved: (id, geometry) => {
            const from = endGesture(id);
            setDraft(id, geometry);
            if (from) updateObject(from, { geometry });
          },
          onLegDoubleClick: insertOnLeg,
          leg: legEditable && selectedLeg ? {
            from: selectedLeg.fromPt, to: selectedLeg.toPt, bends: selectedLeg.props.bends ?? [], focused: focusedBend,
            onBendsChange: writeLegBends, onBendsDraft: draftLegBends, onBendFocus: focusBend, snap,
            onPress: (pt) => { const at = state.phantom?.insertAt; setBendFocus(null); if (at != null) dispatch({ type: "leg-click", x: pt.x, y: pt.y, insertAt: at }); },
          } : null,
        }), () => { pressedOn.current = objects; });
    }
  })();

  // §6.7 (F14): the layer draws no line inside a corridor, so a blue dashed guide marks every corridor leg of the
  // selected course wherever its legs are clickable (Course mode; Course / Class / Variant view), whatever the tool.
  // The selected leg's own outline (V, desktop and tablet) replaces its guide.
  const outlinedLegAt = state.tool.kind === "select" && legEditable ? state.phantom?.insertAt ?? null : null;
  const corridorGuides = useMemo((): CorridorGuide[] => {
    if (state.mode !== "course" || !selectedCourse || !courseView || state.view === "all-variations") return [];
    const derived = courseInfo?.derivation?.courses.find((c) => c.id === selectedCourse.name);
    return (derived?.legs ?? []).flatMap((l, index) =>
      l.corridor && l.points.length >= 2 && !(outlinedLegAt !== null && insertIndexForLeg(rows, index) === outlinedLegAt)
        ? [{ course: derived!.id, index, points: l.points }] : []);
  }, [state.mode, state.view, selectedCourse, courseView, courseInfo, rows, outlinedLegAt]);
  // J12: the pointer's last paper point over the map (null off it), where a paste lands; kept in a ref, no re-render.
  const corridorBinding = withCorridorGuides(toolBinding, corridorGuides);
  // Drawing a route takes the map (§7.4): every click is a vertex, nothing else is hit.
  const routeBinding: EditorToolBinding | null = routeDraft ? {
    exclusive: true,
    cursor: "crosshair",
    onHover,
    onClick: (p) => addRoutePoint(p.pt),
    onDoubleClick: () => finishRoute(),
    onContextMenu: () => setRouteDraft(null),
    shapes: routeShapes({ from: routeDraft.fromPt, to: routeDraft.toPt, routes: [], draft: routeDraft, hover: hover?.pt ?? null }),
  } : null;
  const shownBinding = routeBinding ? routeBinding : corridorBinding ? {
    ...corridorBinding,
    onHover: (p: ToolPointer | null) => { hoverPt.current = p?.pt ?? null; corridorBinding.onHover?.(p); },
  } : null;

  // Drafts: objects being dragged (a region's drag is live, 08 §5.3). A region being drawn picks nothing yet (§6.4).
  const draftObjects = useMemo(() => {
    if (drafts.size === 0 && propDrafts.size === 0) return NO_DRAFTS;
    const out: CourseObject[] = [];
    for (const id of new Set([...drafts.keys(), ...propDrafts.keys()])) {
      // Drafts are in drawn geometry (J10): over the shown object, whose `at` is its control's drawn position.
      const raw = objects.find((x) => x.id === id);
      const o = raw ? shownObject(raw, sitePos) ?? raw : undefined;
      if (o) out.push({ ...o, geometry: drafts.get(id) ?? o.geometry, props: propDrafts.get(id) ?? o.props } as CourseObject);
    }
    return out;
  }, [drafts, propDrafts, objects, sitePos]);
  const draftFast = [...drafts.keys()].some((id) => objects.find((o) => o.id === id)?.kind === "filter_region");

  const [viewRequest, setViewRequest] = useState<MapViewerEditorProps["viewRequest"]>(null);

  // ─── The phone's bottom sheet (§10) ──────────────────────
  const [detent, setDetent] = useState<Detent>("peek");
  const [sheetPx, setSheetPx] = useState(0);
  const sheetPxRef = useRef(0);
  sheetPxRef.current = isMobile ? sheetPx : 0;
  /** Centre on `pt`, in the band above the sheet on a phone (§10: the sheet never covers the selection). */
  const centreOn = useCallback((pt: Pt, sheet = sheetPxRef.current) => {
    setViewRequest((v) => ({ key: (v?.key ?? 0) + 1, centre: pt, offsetPx: bandCentreOffsetPx(sheet) }));
  }, []);
  // Field mode centres on the first fix once (the viewer's locate button follows, if the user wants that).
  const centredOnFix = useRef(false);
  useEffect(() => {
    if (!fieldMode) { centredOnFix.current = false; return; }
    if (paperFix && !centredOnFix.current) {
      centredOnFix.current = true;
      centreOn(paperFix);
    }
  }, [fieldMode, paperFix, centreOn]);

  // ─── Checks and KPIs (§8) ────────────────────────────────
  const courseChecks = useCourseChecks({
    // Of the course that is drawn: none in view All, nor in Layout on a map that prints no course (All controls, a setter map).
    course: !canvasAll && selectedCourse ? { id: selectedCourse.id, name: selectedCourse.name } : null,
    structure, sites, controls: controlList.data, document: mapDoc, mapScale, objects: objectsInView,
    derivation: courseInfo?.derivation, ringMm: courseInfo?.metrics?.circleRadiusMm ?? 2.5, orders,
  });
  // Heights along the course (docs/course-elevation.md §4.1): an ordered course in Course mode's Course view, where
  // the rows and the drawn legs are one path.
  const elevationActive = state.mode === "course" && state.view === "course" && !!selectedCourse && structure?.orderMode === "ordered";
  const drawnLegs = elevationActive ? courseChecks.legs : null;
  // Each leg along its pair's chosen route when it has one (§7.3), else as drawn.
  // A corridor leg keeps its line where the route leaves the corridor.
  const elevationLegs = useMemo(
    () => (drawnLegs ? courseShared.routedLegs(drawnLegs.map((l) => ({ from: l.from, to: l.to, points: l.points, style: l.style, corridorHalfMm: l.corridor ? l.corridor.widthMm / 2 : null })), chosenRoutes) : null),
    [drawnLegs, chosenRoutes],
  );
  const { elevation, sampler: elevationSampler, field: elevationField, retry: retryElevation } = useCourseElevation({ terrain: mapMetadata.data?.terrain, active: elevationActive, legs: elevationLegs, nameId: nameId ?? null });
  /** The climb along a polyline for the placing and dragging labels (docs/course-elevation.md §4.5). */
  const legClimb = useMemo((): LegClimbOf | null => (elevation.state === "ready" && elevationSampler && mapScale ? (pts) => {
    const n = routeNumbers(pts, mapScale, elevationSampler);
    return n.climbM === null ? null : { m: n.climbM, approx: n.approx };
  } : null), [elevation.state, elevationSampler, mapScale]);
  legClimbRef.current = legClimb;
  const selectedLegIndex = useMemo(() => {
    const insertAt = state.phantom?.insertAt;
    return selectedLeg && insertAt != null && elevationLegs ? legIndexForInsert(rows, insertAt) : null;
  }, [selectedLeg, state.phantom, elevationLegs, rows]);
  const selectedLegRouted = selectedLegIndex !== null && !!elevationLegs?.[selectedLegIndex]?.routed;
  const selectedLegElevation = useMemo(() => legElevation(elevation, selectedLegIndex, selectedLegRouted), [elevation, selectedLegIndex, selectedLegRouted]);
  const selectedLegLine = selectedLegIndex !== null ? drawnLegs?.[selectedLegIndex]?.points ?? null : null;
  /** The selected leg's Routes list: the drawn line and the pair's routes with their own numbers. */
  const legRouteItems = useMemo(
    () => (selectedLegLine && mapScale ? routeItems({ line: selectedLegLine, routes: selectedPairRoutes, mapScale, sampler: elevationSampler }) : null),
    [selectedLegLine, selectedPairRoutes, mapScale, elevationSampler],
  );
  /** The selected leg's stored routes on the map, screen only. */
  const routeMarkers = useMemo(
    () => (selectedLegLine && !routeDraft && selectedPairRoutes.length > 0
      ? routeShapes({ from: selectedLegLine[0], to: selectedLegLine[selectedLegLine.length - 1], routes: selectedPairRoutes, draft: null, hover: null }) : []),
    [selectedLegLine, routeDraft, selectedPairRoutes],
  );

  // ─── Computed alternatives for the selected leg (docs/course-elevation.md §7.8) ───
  const routeFinder = useMemo(() => createRouteFinder(), []);
  useEffect(() => () => routeFinder.dispose(), [routeFinder]);
  const selectedLegVia = useMemo(() => (selectedLeg ? crossingPt(selectedLeg.props) ?? null : null), [selectedLeg, crossingPt]);
  const patchForDoc = mapDoc && mapPatch?.patch && mapPatch.patch.documentHash === mapDoc.hash ? mapPatch : null;
  /** The course's out-of-bounds objects the search may not cross, and what tells one set from another. */
  const oobExtra = useMemo(() => oobFeatures(objectsInView), [objectsInView]);
  const oobKey = useMemo(() => oobExtra.map((f) => `${f.kind}:${f.parts.map((part) => Array.from(part).join(",")).join(";")}`).join("/"), [oobExtra]);
  /** The selected leg's corridor (§7.6): the routes stay inside it. Its line is the drawn leg, bends included. */
  const selectedLegCorridor = useMemo((): LegCorridor | null => {
    // The drawn leg's own width, as the climb reads it (`elevationLegs`): one scale for both.
    const drawn = selectedLegIndex !== null ? drawnLegs?.[selectedLegIndex] : undefined;
    const halfMm = selectedLeg?.props.corridor && drawn?.corridor ? drawn.corridor.widthMm / 2 : null;
    return halfMm && drawn && drawn.points.length >= 2 ? { line: drawn.points.map((p) => ({ x: p.x, y: p.y })), halfMm } : null;
  }, [selectedLeg, selectedLegIndex, drawnLegs]);
  const corridorKey = selectedLegCorridor ? `${selectedLegCorridor.halfMm}:${selectedLegCorridor.line.map((p) => `${p.x},${p.y}`).join(" ")}` : "";
  /** What a search of the selected leg rests on: a result is this key's alone. */
  const alternativesKey = selectedLeg && mapDoc && mapScale ? [
    mapDoc.hash, patchForDoc?.version ?? "0", elevationField?.key ?? "", selectedLeg.from.id, selectedLeg.to.id,
    selectedLeg.fromPt.x, selectedLeg.fromPt.y, selectedLeg.toPt.x, selectedLeg.toPt.y, selectedLegVia?.x ?? "", selectedLegVia?.y ?? "",
    oobKey, corridorKey,
  ].join("|") : null;
  const [alternatives, setAlternatives] = useState<{ key: string; status: "running" | "done" | "error"; routes: RouteAlternative[]; model?: CostModelNote } | null>(null);
  const alternativesNow = alternatives && alternatives.key === alternativesKey ? alternatives : null;
  const [pointedAlternative, setPointedAlternative] = useState<number | null>(null);
  /** The alternative a press on its label or its row picked: it stays lit, with **Use** on its label. */
  const [pickedAlternative, setPickedAlternative] = useState<number | null>(null);
  useEffect(() => { setPointedAlternative(null); setPickedAlternative(null); }, [alternativesKey]);
  const activeAlternative = pointedAlternative ?? pickedAlternative;
  // One search runs at a time and the latest asked waits behind it (the worker has no cancel); a leg searched before
  // shows its result at once.
  const altCache = useRef(new Map<string, { routes: RouteAlternative[]; model?: CostModelNote }>());
  const altBusy = useRef(false);
  const altQueued = useRef<(() => void) | null>(null);
  const findAlternatives = useCallback((again = false) => {
    if (!alternativesKey || !selectedLeg || !mapDoc || !mapScale) return;
    const key = alternativesKey;
    const cached = again ? undefined : altCache.current.get(key);
    if (cached) { setAlternatives({ key, status: "done", ...cached }); return; }
    setAlternatives({ key, status: "running", routes: [] });
    const ask = {
      doc: { key: `${mapDoc.hash}:${patchForDoc?.version ?? "0"}`, bytes: mapDoc.bytes, patch: patchForDoc?.patch ?? null },
      field: elevationField,
      req: { from: selectedLeg.fromPt, to: selectedLeg.toPt, ...(selectedLegVia ? { via: [selectedLegVia] } : {}), groundMPerMm: mapScale / 1000, extra: oobExtra, ...(selectedLegCorridor ? { corridor: selectedLegCorridor } : {}) },
    };
    const job = () => {
      altBusy.current = true;
      const next = () => { altBusy.current = false; const queued = altQueued.current; altQueued.current = null; queued?.(); };
      routeFinder.find(ask).then(
        (result) => {
          altCache.current.set(key, { routes: result.routes, model: result.model });
          if (altCache.current.size > 20) altCache.current.delete(altCache.current.keys().next().value!);
          setAlternatives((now) => (now?.key === key ? { key, status: "done", routes: result.routes, model: result.model } : now));
          next();
        },
        () => { setAlternatives((now) => (now?.key === key ? { key, status: "error", routes: [] } : now)); next(); },
      );
    };
    if (altBusy.current) altQueued.current = job; else job();
  }, [alternativesKey, selectedLeg, mapDoc, mapScale, routeFinder, patchForDoc, elevationField, selectedLegVia, oobExtra, selectedLegCorridor]);
  // docs/course-elevation.md §7.8: the search starts by itself a moment after a leg is selected (or its ends settle).
  const findAlternativesRef = useRef(findAlternatives);
  findAlternativesRef.current = findAlternatives;
  const autoSearch = !!alternativesKey && !isMobile && (selectedLeg?.props.style ?? "line") !== "marked_route";
  useEffect(() => {
    if (!autoSearch) return;
    const timer = setTimeout(() => findAlternativesRef.current(), 300);
    return () => clearTimeout(timer);
  }, [alternativesKey, autoSearch]);
  // The course's expected winner pace (§7.8), stored with the course; the typed one shows at once.
  const [typedPace, setTypedPace] = useState<{ courseId: number; s: number } | null>(null);
  const winnerPace = (typedPace && typedPace.courseId === selectedCourse?.id ? typedPace.s : selectedCourse?.winnerPaceSPerKm) ?? DEFAULT_PACE_S_PER_KM;
  const winnerPaceIsDefault = !(typedPace && typedPace.courseId === selectedCourse?.id) && selectedCourse?.winnerPaceSPerKm == null;
  const setPaceText = useCallback((text: string): boolean => {
    const s = parsePace(text);
    const course = selectedCourse;
    if (s === null || !course) return false;
    setTypedPace({ courseId: course.id, s });
    void run(() => writes.setWinnerPace(course.id, s)).then((res) => {
      if (res === undefined) setTypedPace((p) => (p && p.courseId === course.id && p.s === s ? null : p));
      else void utils.course.list.invalidate();
    });
    return true;
  }, [selectedCourse, run, writes, utils]);
  // What each leg costs along the polyline it is read along: the winner's time is shared over the legs by these.
  const costsKey = elevationLegs && mapDoc && mapScale && selectedCourse ? [
    selectedCourse.id, mapDoc.hash, patchForDoc?.version ?? "0", mapScale, elevationField?.key ?? "", oobKey,
    elevationLegs.map((l) => l.points.map((p) => `${p.x},${p.y}`).join(" ")).join("/"),
  ].join("|") : null;
  const [legCosts, setLegCosts] = useState<{ key: string; costs: number[] } | null>(null);
  useEffect(() => {
    if (!costsKey || !elevationLegs || !mapDoc || !mapScale) return;
    let live = true;
    const key = costsKey;
    // A moment after the last change: a drag of a control asks once.
    const timer = setTimeout(() => {
      routeFinder.costs({
        doc: { key: `${mapDoc.hash}:${patchForDoc?.version ?? "0"}`, bytes: mapDoc.bytes, patch: patchForDoc?.patch ?? null },
        field: elevationField,
        req: { legs: elevationLegs.map((l) => ({ points: l.points.map((p) => ({ x: p.x, y: p.y })) })), groundMPerMm: mapScale / 1000, extra: oobExtra },
      }).then((costs) => { if (live) setLegCosts({ key, costs }); }, () => undefined);
    }, 400);
    return () => { live = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `costsKey` names everything the costs rest on
  }, [costsKey, routeFinder]);
  const flatPace = useMemo(
    () => flatPaceSPerKm(winnerPace, selectedCourse?.length ?? 0, legCosts && legCosts.key === costsKey ? legCosts.costs : null),
    [winnerPace, selectedCourse, legCosts, costsKey],
  );
  const routeTotals = useMemo(() => courseRouteTotals(elevationLegs, mapScale ?? null, selectedCourse?.length ?? null, winnerPace), [elevationLegs, mapScale, selectedCourse, winnerPace]);
  const alternativeList = useMemo(
    () => (alternativesNow?.status === "done" && mapScale ? alternativeItems(alternativesNow.routes, mapScale, elevationSampler, flatPace) : []),
    [alternativesNow, mapScale, elevationSampler, flatPace],
  );
  const applyAlternative = useCallback((index: number) => {
    const a = alternativeList[index];
    if (a && selectedLeg && a.interior.length > 0) saveRouteNow({ fromControlId: selectedLeg.from.id, toControlId: selectedLeg.to.id, points: a.interior, source: "computed", model: a.kind === "shortest" ? SHORTEST_COST_MODEL.id : alternativesNow?.model?.id ?? DEFAULT_COST_MODEL.id });
  }, [alternativeList, selectedLeg, saveRouteNow, alternativesNow]);
  const alternativeMarkers = useMemo(() => (routeDraft ? [] : alternativeShapes(alternativeList, activeAlternative)), [alternativeList, activeAlternative, routeDraft]);
  const applyAlternativeRef = useRef<(index: number) => void>(() => undefined);
  applyAlternativeRef.current = applyAlternative;
  const useLabel = t("legAlternativeUse"), isLineTitle = t("legAlternativeIsLine");
  const alternativeLabels = useMemo((): MapLabel[] => {
    if (routeDraft || alternativeList.length === 0) return [];
    const anchors = alternativeLabelAnchors(alternativeList);
    return alternativeList.map((a, i): MapLabel => ({
      x: anchors[i].x, y: anchors[i].y, text: alternativeLabelText(a), color: alternativeColor(a.index), active: a.index === activeAlternative,
      testId: "editor-route-alternative-label", data: { index: String(a.index), kind: a.kind, m: String(a.lengthM), climb: a.climbM === null ? "" : String(a.climbM), time: a.timeS === null ? "" : String(a.timeS) },
      onPress: () => setPickedAlternative((now) => (now === a.index ? null : a.index)),
      onPoint: (over) => setPointedAlternative((now) => (over ? a.index : now === a.index ? null : now)),
      action: legEditable ? { label: useLabel, testId: "editor-route-alternative-label-use", disabled: routeBusy || a.interior.length === 0, title: a.interior.length === 0 ? isLineTitle : undefined, onPress: () => applyAlternativeRef.current(a.index) } : null,
    }));
  }, [alternativeList, activeAlternative, routeDraft, legEditable, routeBusy, useLabel, isLineTitle]);
  const shownMarkers = useMemo(
    () => (routeMarkers.length + alternativeMarkers.length > 0 ? [...courseChecks.markers, ...alternativeMarkers, ...routeMarkers] : courseChecks.markers),
    [courseChecks.markers, routeMarkers, alternativeMarkers],
  );

  // ─── The elevation profile under the map (docs/course-elevation.md §5): desktop and tablet ───
  const [profileOpen, setProfileOpen] = useState(() => readProfileOpen(typeof localStorage === "undefined" ? null : localStorage));
  const toggleProfile = useCallback(() => setProfileOpen((open) => {
    writeProfileOpen(typeof localStorage === "undefined" ? null : localStorage, !open);
    return !open;
  }), []);
  const profileShown = profileOpen && !isMobile && elevation.state === "ready";
  /** The paper point of a distance along the course's legs. */
  const profilePlace = useCallback((d: number): { leg: number; pt: Pt } | null => {
    if (elevation.state !== "ready" || !elevationLegs) return null;
    const leg = legAt(legBounds(elevation.profile), d);
    const points = elevationLegs[leg]?.points;
    const pt = points ? pointAtDistance(points, elevation.groundMPerMm, d - elevation.profile.legs[leg].offsetM) : null;
    return pt ? { leg, pt } : null;
  }, [elevation, elevationLegs]);
  /** The place the graph's pointer reads, for the map's dot: a store, so a moving pointer does not render the page. */
  const profileDot = useMemo(() => createHoverDotStore(), []);
  const hoverProfile = useCallback((d: number | null) => {
    const at = d === null ? null : profilePlace(d);
    profileDot.set(at ? { x: at.pt.x, y: at.pt.y, leg: at.leg } : null);
  }, [profilePlace, profileDot]);
  useEffect(() => { if (!profileShown) profileDot.set(null); }, [profileShown, profileDot]);
  const selectProfileLeg = useCallback((leg: number, d: number) => {
    const at = profilePlace(d);
    if (!at) return;
    setRadioSwapOffer(null);
    setBendFocus(null);
    dispatch({ type: "leg-click", x: at.pt.x, y: at.pt.y, insertAt: insertIndexForLeg(rows, leg) });
    // §5: the map follows only when the leg is not in sight.
    const reveal = elevationLegs?.[leg]?.points.map((q) => ({ x: q.x, y: q.y }));
    if (reveal?.length) setViewRequest((v) => ({ key: (v?.key ?? 0) + 1, reveal }));
  }, [profilePlace, rows, elevationLegs]);
  const profileLabels = useMemo(() => {
    const marks = routeMarks(rows);
    return { legs: marks.legs, bounds: marks.bounds.map((b) => (b.kind === "control" ? b.label : t(b.kind === "start" ? "profileStart" : "profileFinish"))) };
  }, [rows, t]);
  // docs/course-elevation.md §6 "When": heights that arrived after the course's last edit — the stored climb is
  // empty though the editor computes one — are caught up once per course opened.
  const refreshClimbs = trpc.course.refreshClimbs.useMutation({ onSuccess: (r) => { if (r.written > 0) void utils.course.list.invalidate(); } });
  const climbCaughtUp = useRef(new Set<number>());
  const computedShownM = elevation.state === "ready" && !elevation.profile.partial ? Math.round(elevation.profile.climbM) : 0;
  const refreshClimbsNow = refreshClimbs.mutate;
  useEffect(() => {
    if (!canEdit || !selectedCourse || selectedCourse.climb !== 0 || computedShownM <= 0 || pendingOps > 0) return;
    if (climbCaughtUp.current.has(selectedCourse.id)) return;
    const id = selectedCourse.id;
    climbCaughtUp.current.add(id);
    // A failed catch-up is tried again the next time this course's numbers change.
    refreshClimbsNow(undefined, { onError: () => { climbCaughtUp.current.delete(id); } });
  }, [canEdit, selectedCourse, computedShownM, pendingOps, refreshClimbsNow]);
  // docs/course-elevation.md §7.5: a map or a map correction that changed since the last course edit — the
  // automatic routes are brought up to date once per opening of the course mode.
  const autoRoutesAsked = useRef(false);
  useEffect(() => {
    if (!canEdit || state.mode !== "course" || !selectedCourse || pendingOps > 0 || autoRoutesAsked.current) return;
    autoRoutesAsked.current = true;
    refreshClimbsNow();
  }, [canEdit, state.mode, selectedCourse, pendingOps, refreshClimbsNow]);
  const profilePanel = useMemo(() => (profileShown && elevation.state === "ready" ? (
    <ProfilePanel profile={elevation.profile} datum={elevation.datum} basis={elevation.basis} legLabels={profileLabels.legs} boundLabels={profileLabels.bounds}
      selectedLeg={selectedLegIndex} onHover={hoverProfile} onSelectLeg={selectProfileLeg} onClose={toggleProfile} />
  ) : null), [profileShown, elevation, profileLabels, selectedLegIndex, hoverProfile, selectProfileLeg, toggleProfile]);
  const locateSite = courseChecks.locate;
  const locateCheck = useCallback((c: EditorCheck) => {
    const { selectId, centre } = locateSite(c);
    if (selectId !== null) dispatch({ type: "select", id: selectId });
    if (centre) setViewRequest((v) => ({ key: (v?.key ?? 0) + 1, centre }));
  }, [locateSite]);

  // ─── The action bar ──────────────────────────────────────
  const ends = useMemo(() => (structure ? effectiveEnds(structure, sites) : { start: null, finish: null }), [structure, sites]);
  const contextActions = useMemo(() => {
    // An armed tool opens no action bar (08 §5.3: it would cover the map on every placement).
    if (state.tool.kind !== "select") return [];
    const sel = state.selectedControlId;
    const coord = sel !== null ? coordsById.get(sel) : undefined;
    const role = coord ? kindOf(coord.id) : "control";
    const mark = coord ? isMark(coord.id) : false;
    return courseActions(
      {
        // A selected leg opens no bar on desktop and tablet (§6.7): its actions are the Leg section's.
        phantom: state.phantom && !legQuiet ? { insertAt: state.phantom.insertAt } : null,
        selected: coord ? {
          id: coord.id,
          role,
          onCourse: memberIds.has(coord.id),
          // Another visit is not offered where it would repeat the control (§4: free order never, ordered not twice in a row).
          canAppend: !!explicit && appendSite(explicit, coord.id, kindOf) !== explicit,
          otherRole: role === "start" ? ends.start !== coord.id : role === "finish" ? ends.finish !== coord.id : false,
          hasLabelOffset: !!selectedCourse?.labelOffsets?.[String(coord.id)],
          radioOn: (controlRowsById.get(coord.id)?.config?.radioType ?? "normal") !== "normal",
          swapOffer: radioSwapOffer?.controlId === coord.id,
          mark,
        } : null,
        course: selectedCourse && structure ? selectedCourse.name : null,
        codesReady: !!controlList.data,
        busy: pendingOps > 0,
      },
      {
        insert: () => { const p = state.phantom; if (p) void createControl({ x: p.x, y: p.y }, p.insertAt); },
        addToCourse: () => { const p = state.phantom; if (p) void createControl({ x: p.x, y: p.y }, sequenceIds.length); },
        add: () => { const p = state.phantom; if (p) void createControl({ x: p.x, y: p.y }, null); },
        addStart: () => { const p = state.phantom; if (p) void createRoleControl({ x: p.x, y: p.y }, "start"); },
        addFinish: () => { const p = state.phantom; if (p) void createRoleControl({ x: p.x, y: p.y }, "finish"); },
        addMapIssue: () => { const p = state.phantom; if (p) void createRoleControl({ x: p.x, y: p.y }, "map_issue"); },
        useAsRole: (r) => { if (sel !== null) void applyStructure((s) => setRole(s, r, sel, kindOf)); },
        append: () => { if (sel !== null) void applyStructure((s) => appendSite(s, sel, kindOf), { refusal: "repeatRefused" }); },
        // One visit (§4): the row picked in the sequence list, else the control's last visit.
        removeFromCourse: () => {
          if (sel === null) return;
          const row = pickedSeq;
          void applyStructure((s) => removeOneVisit(s, sel, row, kindOf, latest.current.orders), { positional: row !== null });
        },
        resetLabel,
        radio: handleRadio,
        confirmSwap,
        declineSwap,
        description: () => { if (sel !== null) setDescControlId(sel); },
        delete: handleDelete,
      },
      (key, opts) => tc(key as "editor.actionAdd", opts),
    );
  }, [state.tool.kind, state.selectedControlId, state.phantom, coordsById, kindOf, sequenceIds, ends, selectedCourse, structure, controlRowsById,
    radioSwapOffer, controlList.data, pendingOps, createControl, createRoleControl, applyStructure, resetLabel, handleRadio,
    confirmSwap, declineSwap, handleDelete, tc, isMark, memberIds, explicit, pickedSeq]);

  const contextInfo = useMemo(() => {
    const sel = state.selectedControlId;
    if (sel === null) return null;
    if (radioSwapOffer?.controlId === sel) return tc("radioSwapConfirm", { from: radioSwapOffer.from, to: radioSwapOffer.to, series: radioSwapOffer.series });
    const names = membership.get(sel) ?? [];
    const others = selectedCourse ? names.filter((n) => n !== selectedCourse.name) : names;
    return others.length > 0 ? tc("editor.alsoIn", { names: others.join(", ") }) : null;
  }, [state.selectedControlId, radioSwapOffer, membership, selectedCourse, tc]);

  const moveWarnings = useMemo(() => {
    const m = new Map<string, string>();
    for (const [id, names] of membership) {
      const others = selectedCourse ? names.filter((n) => n !== selectedCourse.name) : names;
      if (others.length > 0) m.set(String(id), tc("editor.affects", { names: others.join(", ") }));
    }
    return m;
  }, [membership, selectedCourse, tc]);

  const srrBadge = useMemo(() => {
    if (!selectedCoord) return null;
    const e = (seriesAllocation.data ?? []).find((x) => x.code === Number(selectedCoord.code) && x.type === "srr");
    return e ? { label: tc("editor.srrBadge"), title: e.seriesName } : null;
  }, [selectedCoord, seriesAllocation.data, tc]);
  const radioOn = selectedCoord ? (controlRowsById.get(selectedCoord.id)?.config?.radioType ?? "normal") !== "normal" : false;

  /**
   * A course with variation groups as the view shows it (§12): `course.list` has the root's first
   * alternatives, so Course and Variant view draw the displayed path, All variations the spine and the
   * tinted branches. Layout mode draws the sheet as it prints: one variant (`sheetVariant`, F8).
   */
  const courseOverride = useMemo(() => {
    if (!hasGroups || !selectedCourse || !explicit) return null;
    // K2: a map that prints no course (All controls, a setter map) gets no course's draw.
    if (state.mode === "layout" && canvasAll) return null;
    if (sheetVariant !== null) {
      const v = variants.find((x) => x.key === sheetVariant);
      return v ? [courseDrawOf(selectedCourse.name, displayPath(explicit, kindOf, v.orders).items)] : null;
    }
    if (state.mode === "layout") return null;
    if (state.view === "all-variations") {
      return allVariationDraws(selectedCourse.name, explicit, (item) => (item.role ?? kindOf(item.siteId)) === "control" && positionedIds.has(item.siteId));
    }
    if (state.view !== "course" && state.view !== "variant") return null;
    return [courseDrawOf(selectedCourse.name, displayPath(explicit, kindOf, orders).items)];
  }, [hasGroups, selectedCourse, explicit, state.mode, state.view, kindOf, positionedIds, orders, sheetVariant, variants, canvasAll]);

  // F21: the bends drawn under a leg draft — the override's own draw (a course with groups draws from the structure),
  // else `course.list`'s leg.
  const drawnLegBends = useCallback((name: string, key: string): readonly Bend[] | undefined => {
    const own = courseOverride?.[0]?.name === name ? courseOverride[0] : null;
    return own ? own.legs[key]?.bends : courses.data?.find((c) => c.name === name)?.legs?.[key]?.bends;
  }, [courseOverride, courses.data]);
  useEffect(() => { drawnLegBendsRef.current = drawnLegBends; }, [drawnLegBends]);
  /** The leg draft the viewer draws (§6.7, F21): see `legDraft`. */
  const shownLegDraft = useMemo(
    () => shownLegDraftOf(legDraft, { epoch: moveEpoch, leg: legIdentity, drawn: drawnLegBends }),
    [legDraft, moveEpoch, legIdentity, drawnLegBends],
  );
  // Along the stored bends and the crossing point (course-layer.md §10.1, §10.3; docs/course-editor.md §6.7, §6.8); a
  // leg draft of this course (F21, live or held) in its leg's place, so the metres follow a held bend or grip (F25).
  const meterDraft = shownLegDraft && shownLegDraft.course === selectedCourse?.name ? shownLegDraft : null;
  const legMeters = useMemo(() => sequenceLegMeters(legMeterInputs(rows, (i) => {
    const leg = itemOfRow(i)?.leg;
    return { bends: leg?.bends, via: crossingPt(leg) };
  }, meterDraft), mapScale), [rows, itemOfRow, mapScale, crossingPt, meterDraft]);
  const sequenceClimbs = useMemo(() => sequenceLegClimbs(rows, elevation), [rows, elevation]);
  const totalMeters = useMemo(() => legMeters.reduce<number>((sum, m) => sum + (m ?? 0), 0), [legMeters]);

  // Offline, Field mode queues its moves and check-offs (§9 "Offline", D9c); `+` (a create) still needs a connection.
  const fieldOffline = fieldMode && !online;
  const fieldMoveEnd = handleMoveEnd;

  const courseControlIds = useMemo(() => new Set([...memberIds].map(String)), [memberIds]);
  const toolActive = state.tool.kind !== "select";
  const editor: MapViewerEditorProps = useMemo(() => ({
    selectedControlId: state.selectedControlId !== null ? String(state.selectedControlId) : null,
    // A selected leg is lit as a leg (§6.7): no ring at the click.
    phantom: state.phantom && !legQuiet ? { x: state.phantom.x, y: state.phantom.y } : null,
    contextActions,
    // An active tool opens no action bar (§6): nothing in it, not even the info line and badges.
    contextInfo: toolActive ? null : contextInfo,
    contextBadge: toolActive ? null : srrBadge,
    contextRadioBadge: radioOn && !toolActive ? { label: tc("editor.radioBadge") } : null,
    suggestions: toolActive ? [] : suggestions,
    suggestionsHeading: tc("editor.suggestedHeading"),
    courseControlIds,
    fadeNonCourse: courseView && !!selectedCourse,
    // §10.3: the Course and All-controls views are setter views (702, every crossing point).
    setterMarks: state.mode === "course",
    moveWarnings,
    moveEpoch,
    onMapClick: handleMapClick,
    onMoveEnd: fieldMoveEnd,
    onLabelMoveEnd: handleLabelMoveEnd,
    onSelect: handleSelect,
    onDismiss: handleDismiss,
    // A phone docks the action bar in the bottom sheet's peek row (§10).
    actionLayout: isMobile ? "host" : "bar",
    fix,
    bottomInsetPx: isMobile ? sheetPx : 0,
    fullBleed: isMobile,
    ...(selectedCourse && courseView && state.view !== "all-variations" && !setterOnlyIds ? { onLegClick: handleLegClick } : {}),
    tool: shownBinding,
    placementLoupe,
    snap: snapIndex ? snap : null,
    draftObjects,
    draftFast,
    viewRequest,
    provisional,
    onCourseInfo: setCourseInfo,
    markers: shownMarkers,
    hoverDot: profileDot,
    mapLabels: alternativeLabels,
    legClimb,
    courseOverride,
    legDraft: shownLegDraft,
  }), [alternativeLabels, legClimb, profileDot, shownLegDraft, shownMarkers, isMobile, fix, sheetPx, fieldMoveEnd, state.selectedControlId, state.phantom, contextActions, contextInfo, srrBadge, radioOn, suggestions, tc, courseControlIds, toolActive,
    courseView, selectedCourse, moveWarnings, moveEpoch, handleMapClick, handleLabelMoveEnd, handleSelect,
    handleDismiss, handleLegClick, shownBinding, placementLoupe, snapIndex, snap, draftObjects, draftFast, viewRequest, provisional, courseOverride, state.view]);

  // Layout mode draws a root's sheet as one variant (F8): its path over the root's first alternatives.
  const layoutEditor = useMemo(
    () => (state.mode === "layout" && courseOverride ? { ...layoutMode.editor, courseOverride } : layoutMode.editor),
    [state.mode, courseOverride, layoutMode.editor],
  );

  // ─── Undo / redo, keyboard, deep links ───────────────────
  // Offline, only Field mode's queued writes undo / redo (D9c): any other entry's write would fail and be dropped.
  const undoable = online || (!!undoStack.top && fieldEntries.current.has(undoStack.top));
  const redoable = online || (!!undoStack.nextRedo && fieldEntries.current.has(undoStack.nextRedo));
  // Read when the queued undo / redo picks its entry (CRS-050), not when the key was pressed.
  const onlineRef = useRef(online);
  useEffect(() => { onlineRef.current = online; }, [online]);
  const mayStep = useCallback((entry: object) => onlineRef.current || fieldEntries.current.has(entry), []);
  // A template's preview is on the page (course-layout.md §9 "The preview"): nothing is written, an undo neither.
  const undoHeld = state.mode === "layout" && layoutMode.previewing;
  const runUndo = useCallback(() => {
    if (!undoable || undoHeld) return;
    setMoveEpoch((v) => v + 1);
    setFocus(null); // its index may name another vertex now
    setBendFocus(null);
    // Queued in the stack behind an undo / redo in flight (CRS-050): a held Ctrl+Z steps back one entry at a time.
    void run(async () => { try { await undoStack.undo(mayStep); } finally { bumpHistory(); } }, undefined, { gated: false });
  }, [run, undoStack, bumpHistory, undoable, undoHeld, mayStep]);
  const runRedo = useCallback(() => {
    if (!redoable || undoHeld) return;
    setMoveEpoch((v) => v + 1);
    setFocus(null);
    setBendFocus(null);
    void run(async () => { try { await undoStack.redo(mayStep); } finally { bumpHistory(); } }, undefined, { gated: false });
  }, [run, undoStack, bumpHistory, redoable, undoHeld, mayStep]);

  /** Tab / Shift+Tab: the next / previous control of the course, centred (§6.5). */
  const stepSelection = useCallback((dir: 1 | -1) => {
    const controls = rows.filter((r) => r.kind === "control");
    if (controls.length === 0) return;
    const at = controls.findIndex((r) => r.id === state.selectedControlId);
    const next = controls[at < 0 ? (dir > 0 ? 0 : controls.length - 1) : (at + dir + controls.length) % controls.length];
    dispatch({ type: "select", id: next.id });
    if (next.pt) setViewRequest((v) => ({ key: (v?.key ?? 0) + 1, centre: next.pt! }));
  }, [rows, state.selectedControlId]);

  /** F: fit the selected course, else every positioned control. */
  const fitView = useCallback(() => {
    const ids = rows.length > 0 ? rows.filter((r) => r.pt).map((r) => String(r.id)) : sitesForTools.map((x) => String(x.id));
    setViewRequest((v) => ({ key: (v?.key ?? 0) + 1, fit: ids }));
  }, [rows, sitesForTools]);

  const [areaOpen, setAreaOpen] = useState(false);
  const canGap = state.selectedControlId !== null ? kindOf(state.selectedControlId) === "control" : (state.phantom?.insertAt ?? null) !== null;
  const canTonerSaver = !!selectedCourse && rows.some((r) => r.pt);

  const layoutKey = layoutMode.onKey;
  const mapKey = mapMode.onKey;
  /**
   * The Oxygen app's Back (docs/system/android-app.md "Back"; §9 "The selection"): Escape's step in Course and
   * Field mode — the description dialog, crop mode, a drag in flight, a tool (through `exitTool`, so the chain and
   * hover go too), then a phantom, an object or a control (`dismiss`, which never drops the course). True when it
   * took something away; false lets the app go back.
   */
  const backArmedAt = useRef(0);
  const [backHint, setBackHint] = useState(false);
  useEffect(() => {
    if (!backHint) return;
    const t = setTimeout(() => setBackHint(false), BACK_AGAIN_MS);
    return () => clearTimeout(t);
  }, [backHint]);
  const appBack = useRef<() => boolean>(() => false);
  appBack.current = () => {
    if (state.mode !== "course" && state.mode !== "field") return false;
    if (descControlId !== null) { closeDescription(); return true; }
    if (cropMode) { setCropModeId(null); return true; }
    if (!hasDismissable(state)) {
      // Leaving the editor stops the app's GPS: while it runs, the first Back only says so, a second one within
      // BACK_AGAIN_MS leaves (a stray edge swipe while panning does not end the placing).
      if (state.mode === "field" && geo.native && geo.watching && Date.now() - backArmedAt.current > BACK_AGAIN_MS) {
        backArmedAt.current = Date.now();
        setBackHint(true);
        return true;
      }
      return false;
    }
    setAreaOpen(false);
    if (gesture.current?.kind === "bend" || gesture.current?.kind === "bend-grip") {
      gesture.current = null;
      redraw();
    }
    setLegDraft((d) => (d?.phase === "live" ? null : d));
    setRadioSwapOffer(null);
    if (state.tool.kind !== "select") exitTool();
    else dispatch({ type: "dismiss" });
    return true;
  };
  useEffect(() => onAppBack(() => appBack.current()), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (descControlId !== null) return;
      const target = e.target as HTMLElement;
      const mod = e.ctrlKey || e.metaKey;
      // A tick box holds no text, so undo and redo are the page's there too (a *Drawn with* box, then Ctrl+Z); its
      // other keys stay the box's.
      const box = target.tagName === "INPUT" && ["checkbox", "radio"].includes((target as HTMLInputElement).type);
      const undoKey = mod && !e.altKey && ["z", "Z", "y", "Y"].includes(e.key);
      if ((target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable) && !(box && undoKey)) return;
      const plain = !mod && !e.altKey;
      const key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
      if (state.mode === "layout" || state.mode === "map") {
        // Layout's and Map mode's own keys (docs/course-layout.md §2, course-editor.md §13); undo / redo are the page's.
        const modeKey = state.mode === "layout" ? layoutKey : mapKey;
        if (mod && (e.key === "z" || e.key === "Z")) { e.preventDefault(); if (e.shiftKey) runRedo(); else runUndo(); }
        else if (mod && (e.key === "y" || e.key === "Y")) { e.preventDefault(); runRedo(); }
        else if (!modeKey(e) && e.key === "Escape" && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
        return;
      }
      if (mod && (e.key === "z" || e.key === "Z")) {
        e.preventDefault();
        if (e.shiftKey) runRedo();
        else {
          // Ctrl+Z while armed: the anchor goes back with the last placement (08 §5.3) — only when the entry
          // about to be undone is that placement: an inspector edit made meanwhile leaves the chain alone.
          const chain = chainRef.current;
          const top = undoStack.top;
          const stepsChain = state.tool.kind === "place" && !!chain && chain.placed.length > 0 && !!top && placementEntries.current.has(top);
          runUndo();
          if (stepsChain && chain) setChain(afterUndo(chain));
        }
      } else if (mod && (e.key === "y" || e.key === "Y")) {
        e.preventDefault();
        runRedo();
      } else if (mod && !e.shiftKey && !e.altKey && ["D", "C", "X", "V"].includes(key) && state.mode === "course" && canEdit && state.tool.kind === "select") {
        // J12: the app clipboard (§7 "Duplicate, copy, cut, paste"). Copy and cut leave a text selection to the browser.
        // As shown: a drag's geometry or props draft, else the props last sent (J11's window before the refetch).
        const o = selectedObject ? {
          ...selectedObject,
          geometry: drafts.get(selectedObject.id) ?? selectedObject.geometry,
          props: propDrafts.get(selectedObject.id) ?? sentProps.current.get(selectedObject.id) ?? selectedObject.props,
        } as CourseObject : null;
        // A held key does not repeat a create.
        if (e.repeat && (key === "D" || key === "V")) { e.preventDefault(); return; }
        if (key === "D") {
          e.preventDefault();
          if (state.objectMulti.length > 0) void duplicateObjectsMany(shownMulti());
          else if (o) void duplicateObject(o);
        } else if (key === "V") {
          e.preventDefault();
          void pasteObject();
        } else if (o && !window.getSelection()?.toString()) {
          e.preventDefault();
          writeClipboard(courseEntry(o, nameId ?? ""));
          if (key === "X") deleteObject(o);
        }
      } else if (e.key === "Escape") {
        setAreaOpen(false);
        // Crop mode is the cascade's first step (J11): the image stays selected.
        if (cropMode) { setCropModeId(null); return; }
        // A bend or grip drag in flight ends here (§6.7): its draft drops, the release then writes nothing.
        if (gesture.current?.kind === "bend" || gesture.current?.kind === "bend-grip") {
          gesture.current = null;
          redraw();
        }
        setLegDraft((d) => (d?.phase === "live" ? null : d));
        // The cascade first; with nothing left, Esc leaves fullscreen (MapPanel holds the Keyboard Lock).
        if (!escapeHasWork(state) && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
        else {
          setRadioSwapOffer(null);
          if (state.tool.kind !== "select") exitTool();
          else dispatch({ type: "escape" });
        }
      } else if (e.key === "Enter" && plain) {
        if (state.tool.kind === "area") {
          e.preventDefault();
          // Through the flow, so the minimum and the smooth vertices' settling (flags stripped) have one home.
          const r = polygonStep(state.tool.poly, { type: "enter" });
          if (r.done) finishArea(state.tool.poly.kind, r.done);
        } else if (state.tool.kind !== "select") {
          e.preventDefault();
          exitTool();
        }
      } else if (e.key === "Tab" && !mod) {
        e.preventDefault();
        stepSelection(e.shiftKey ? -1 : 1);
      } else if (areaOpen && plain && areaChoiceOfKey(key)) {
        // The `A` chord: `A` opened the menu, this key picks the kind (§6.4).
        e.preventDefault();
        const kind = areaChoiceOfKey(key)!;
        setAreaOpen(false);
        if (kind !== "toner_saver" || canTonerSaver) startArea(kind);
      } else if (areaOpen && plain && isCorridorKey(key)) {
        // *Corridor on selected leg* (§6.4, §6.7).
        e.preventDefault();
        setAreaOpen(false);
        addCorridor();
      } else if (plain && /^[1-9]$/.test(e.key) && selectionGroup && state.tool.kind === "select") {
        // §12 (08 §5.3): `1–9` on a variation group switches the displayed alternative.
        const label = selectionGroup.labels[Number(e.key) - 1];
        if (label) dispatch({ type: "alternative", groupId: selectionGroup.id, label });
      } else if (plain && key === "H") {
        dispatch({ type: "toggle-hide-others" });
      } else if (plain && key === "L") {
        // F27: the placement loupe toggle (§6 key table, §10 "Loupe").
        togglePlacementLoupe();
      } else if (plain && key === "B" && legEditable && state.tool.kind === "select") {
        // §6.7: a bend on the selected leg.
        e.preventDefault();
        addBendMid(false);
      } else if (plain && key === "V") {
        exitTool();
      } else if (plain && (key === "S" || key === "K" || key === "M")) {
        armPlace(key === "S" ? "start" : key === "M" ? "finish" : "control");
      } else if (plain && key === "C") {
        // The crossing point (§6.8); with the `A` menu open, `C` was its corridor entry (above).
        armPlace("crossing");
      } else if (plain && key === "X") {
        // The map exchange (§6.9): a control in the chain.
        armPlace("exchange");
      } else if (plain && key === "A") {
        setAreaOpen((v) => !v);
      } else if (plain && key === "T") {
        setTool({ kind: "text" });
      } else if (plain && key === "I" && state.mode === "course") {
        // J7: the picker opens beside the rail's I; a picked graphic arms the click.
        setTool({ kind: "image", graphicId: null });
      } else if (plain && key === "G") {
        if (canGap) setTool({ kind: "gap", legInsertAt: state.selectedControlId === null ? state.phantom?.insertAt ?? null : null });
      } else if (plain && key === "F") {
        fitView();
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        if (state.multi.length > 0) deleteControls(state.multi);
        else if (state.objectMulti.length > 0) deleteObjectsMany(shownMulti());
        else if (selectedLeg && focusedBend !== null && legEditable) {
          // The selected leg's focused bend (§6.7).
          const bends = selectedLeg.props.bends ?? [];
          writeLeg({ bends: bends.filter((_, i) => i !== focusedBend) });
          setBendFocus(null);
        } else if (selectedObject && focusedVertex !== null) {
          // A focused vertex goes first, down to the kind's minimum; there nothing happens (§7 "Editing geometry").
          const shown = { ...selectedObject, geometry: drafts.get(selectedObject.id) ?? selectedObject.geometry } as CourseObject;
          const geometry = deleteVertex(shown.geometry, focusedVertex, vertexRule(shown.kind).min);
          if (geometry) {
            setDraft(shown.id, geometry);
            updateObject(shown, { geometry });
            setFocus(null);
          }
        } else if (selectedObject) deleteObject(selectedObject);
        else handleDelete();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [descControlId, runUndo, runRedo, undoStack, state, handleDelete, deleteControls, deleteObject, duplicateObject, pasteObject, deleteObjectsMany, duplicateObjectsMany, multiObjects, canEdit, nameId, propDrafts, selectedObject, focusedVertex, drafts, setDraft, cropMode, updateObject, setChain, exitTool, finishArea,
    stepSelection, armPlace, setTool, canGap, fitView, areaOpen, canTonerSaver, startArea, layoutKey, mapKey, selectedLeg, focusedBend, legEditable, addBendMid, writeLeg, addCorridor, selectionGroup, redraw, togglePlacementLoupe]);

  // ─── The URL (docs/course-editor.md §1 "URL"; F31) ─────────
  // Read once, then taken step by step as the data that checks each param loads: Layout's sheet or template
  // at once (Layout checks it), the course with the course list, the view with the course's
  // structure, an inbound `control=` with the controls. What fails a check stays out of the state. Only then
  // is the URL written, always by `replace` (Back leaves the editor in one step), from the state alone.
  // (`hydration` is declared above `useLayoutMode`.) A link's sheet brings its course once Layout has picked it
  // (K1, course-layout.md §2 "What is shown"); an old `mode=layout&view=all` link opens *All controls*.
  const openLayout = layoutMode.open;
  const openAllControls = layoutMode.pickAllControls;
  useEffect(() => {
    if (inbound.mode !== "layout") return;
    if (inbound.layout) openLayout(inbound.layout);
    else if (inbound.layoutAllControls) openAllControls();
  }, [inbound, openLayout, openAllControls]);

  useEffect(() => {
    if (hydration === "course") {
      if (inbound.course === null) return void setHydration("view");
      const known = checkInbound(!!courses.data?.some((c) => c.id === inbound.course), courses);
      if (known === null) return void fetchIfIdle(courses);
      if (known) dispatch({ type: "select-course", id: inbound.course });
      setHydration("view");
    } else if (hydration === "view") {
      const wantsVariant = inbound.variantKey !== null;
      if (state.selectedCourseId === null || (inbound.view === "course" && !wantsVariant) || inbound.view === "all") {
        if (inbound.view === "all") dispatch({ type: "view", view: "all" });
        return void setHydration("control");
      }
      // A variant (and All variations) is checked against the course's structure.
      const structureFound = !!detailStructure && (inbound.view === "all-variations" ? variantKeys.length > 0 : !wantsVariant || variantKeys.includes(inbound.variantKey!));
      const structureKnown = wantsVariant || inbound.view === "all-variations" ? checkInbound(structureFound, detail) : false;
      if (structureKnown === null) return void fetchIfIdle(detail);
      if (structureKnown && inbound.view === "all-variations") dispatch({ type: "view", view: "all-variations" });
      if (structureKnown && wantsVariant) dispatch({ type: "variant", key: inbound.variantKey });
      setHydration("control");
    } else if (hydration === "control") {
      // An opened sheet or template is checked by Layout itself.
      if (!layoutMode.settled) return;
      if (inbound.control !== null) {
        const known = checkInbound(!!controlCoords.data?.some((c) => c.id === inbound.control), controlCoords);
        if (known === null) return void fetchIfIdle(controlCoords);
        if (known) dispatch({ type: "select", id: inbound.control });
      }
      setHydration("done");
    }
  }, [hydration, inbound, courses, state.selectedCourseId, detailStructure, detail, variantKeys, controlCoords, layoutMode.settled]);

  const urlState: EditorUrlState = {
    course: state.selectedCourseId,
    mode: state.mode,
    view: state.view,
    // Variant view's key; in Layout the drawn variant (omitted when it is the first, F8).
    variantKey: state.view === "variant" ? state.variantKey : state.variantKey !== null && sheetVariant === state.variantKey ? state.variantKey : null,
    layout: state.mode === "layout" ? layoutMode.shown : null,
    editTemplate,
  };
  const search = hydration === "done" ? editorSearchFor(urlState, searchParams, { phone: isMobile, firstVariant: variantKeys[0] ?? null }) : null;
  useEffect(() => {
    if (search !== null && search !== searchParams.toString()) setSearchParams(search, { replace: true });
  }, [search, searchParams, setSearchParams]);

  // ─── Course-level writes from the inspector ──────────────
  const versions = writes.versions;
  const handleCreateCourse = useCallback((name: string) => {
    void (async () => {
      // Not undoable (no course.restore); the Courses page deletes courses.
      const created = await run(() => client.course.create.mutate({ name, linkClassId: matchCourselessClass(name, classes.data ?? []) ?? undefined }));
      if (!created) return;
      versions.seed("course", created.id, created.version);
      void utils.class.list.invalidate();
      dispatch({ type: "select-course", id: created.id });
    })();
  }, [run, client, classes.data, versions, utils]);

  const handleClone = useCallback((name: string) => {
    if (!selectedCourse) return;
    void (async () => {
      const cloned = await run(() => client.course.clone.mutate({ id: selectedCourse.id, name }));
      if (!cloned) return;
      versions.seed("course", cloned.id, cloned.version);
      dispatch({ type: "select-course", id: cloned.id });
    })();
  }, [selectedCourse, run, client, versions]);

  const handleEditCode = useCallback((id: number, current: string, nextRaw: string) => {
    const next = nextRaw.trim();
    if (!next || next === current) return;
    const first = parseInt(next.split(";")[0] ?? "", 10);
    const publicNew = Number.isFinite(first) && first > 0 ? first : id;
    const currentCodes = controlRowsById.get(id)?.codes ?? current;
    void (async () => {
      const redo = () => writes.updateControl({ id, codes: next });
      if ((await run(redo)) === undefined) return;
      // After the edit the control's public id is the new first code; after an undo the old one again.
      record(() => writes.updateControl({ id: publicNew, codes: currentCodes }), redo);
      dispatch({ type: "select", id: publicNew });
    })();
  }, [controlRowsById, writes, run, record]);

  const cutsQuery = trpc.course.getOverprintCuts.useQuery(undefined, { staleTime: Number.POSITIVE_INFINITY });
  const setCuts = trpc.course.setOverprintCuts.useMutation({
    onSuccess: async () => {
      await cutsQuery.refetch();
      await utils.course.list.invalidate();
    },
  });
  const cutsEnabled = cutsQuery.data?.enabled !== false;

  // ─── Chrome ──────────────────────────────────────────────
  const canUndo = undoStack.canUndo && undoable && !undoHeld, canRedo = undoStack.canRedo && redoable && !undoHeld;
  // Materialised variants are edited through their root (course-layer.md §12): the picker lists roots and plain courses.
  const courseOptions = useMemo(() => (courses.data ?? []).filter((c) => c.parentCourseId == null).map((c) => ({ id: c.id, name: c.name })), [courses.data]);
  // The map-info dialog's values (§2, P6): the queries above and the loaded document's header.
  const mapInfoInput: MapInfoInput = {
    fileName: mapInfo.data?.fileName ?? null,
    uploadedAt: mapInfo.data?.uploadedAt ?? null,
    sizeBytes: mapInfo.data?.size ?? null,
    scale: mapInfo.data ? mapScale : null,
    meridianStalenessDeg: mapMetadata.data?.meridianStalenessDeg ?? null,
    documentHash,
    header: mapDoc?.header ?? null,
  };
  // The save state and the course-info values (§2, §3): the top bar's indicator and popover (no map scale since P6),
  // the phone's peek line (with it).
  // Field mode's outbox (D9c): refused entries are "Not saved", waiting ones "Waiting to send" — never "Saved".
  const save: SaveState = pendingOps > 0 ? "saving" : notice ? "conflict" : errorMsg || outbox.counts.failed > 0 ? "error"
    : outbox.counts.total > 0 ? "queued" : "saved";
  const status: StatusInput = {
    controls: selectedCourse ? sequenceIds.length : null,
    lengthM: selectedCourse ? courseChecks.lengthM ?? totalMeters : null,
    climbM: selectedCourse?.climb ?? null,
    // A typed or imported climb is the course's (docs/course-elevation.md §6); a stored computed one is the live value's copy.
    climbManual: !!selectedCourse?.climb && selectedCourse.climbSource !== "computed",
    line: selectedCourse ? lineClimbStatus(elevation) : null,
    scale: mapScale,
    sheetKey: state.mode === "layout" ? layoutMode.sheetKey : null,
    snapping: state.snapping,
    checks: courseChecks.checks.length,
  };
  // Layout mode's top bar (K1, course-layout.md §2): the Maps toggle and the shown map's name; Variant ▾ only for a
  // map that prints a course (a root is drawn as one variant, F8).
  const shownMap = layoutMode.maps.shown;
  const shownMapHasVariants = !!shownMap && shownMap.course !== null && shownMap.kind !== "setter" && shownMap.kind !== "other";
  const layoutBar: TopBarProps["layout"] = state.mode !== "layout" ? null : {
    listOpen: mapsOpen,
    onToggleList: () => setMapsOpen((v) => !v),
    listId: MAPS_LIST_ID,
    ...(shownMap ? { kind: "map" as const, name: mapsEntryLabel(shownMap, t) }
      // Nothing to name while the lists load.
      : { kind: "none" as const, name: layoutMode.maps.ready ? t("mapsNone") : "" }),
  };
  const mapsList = state.mode === "layout" && !isMobile && mapsOpen
    ? <MapsList groups={layoutMode.maps.groups} shownKey={shownMap?.key ?? null} onPick={layoutMode.maps.pick} setter={layoutMode.setterParts} />
    : undefined;
  const toolbar = isMobile ? (
    <FieldTopBar
      backTo={`/${nameId ?? ""}/courses`}
      courses={courseOptions}
      selectedCourseId={state.selectedCourseId}
      onSelectCourse={(id) => dispatch({ type: "select-course", id })}
      mode={state.mode}
      onMode={setMode}
      overflow={(
        <OverflowMenu
          view={state.view} onView={(view) => dispatch({ type: "view", view })}
          canUndo={canUndo} canRedo={canRedo} onUndo={runUndo} onRedo={runRedo}
          hideOthers={state.hideOthers} canHideOthers={state.selectedCourseId !== null} onToggleHideOthers={() => dispatch({ type: "toggle-hide-others" })}
          cutsEnabled={cutsEnabled} cutsBusy={setCuts.isPending || cutsQuery.isLoading} onToggleCuts={() => setCuts.mutate({ enabled: !cutsEnabled })}
          placementLoupe={placementLoupe} onTogglePlacementLoupe={togglePlacementLoupe}
        />
      )}
      presence={<PresenceChips compact others={presence} selectedCourseId={state.selectedCourseId} />}
    />
  ) : (
    <TopBar
      courses={courseOptions}
      selectedCourseId={state.selectedCourseId}
      onSelectCourse={(id) => dispatch({ type: "select-course", id })}
      view={state.view}
      onView={(view) => dispatch({ type: "view", view })}
      variants={state.mode === "course" || (state.mode === "layout" && shownMapHasVariants) ? variantKeys : []}
      variantKey={state.view === "variant" ? state.variantKey : sheetVariant}
      onVariant={(key) => dispatch({ type: "variant", key })}
      allVariations={state.mode === "course"}
      layout={layoutBar}
      exportState={{
        nameId: nameId ?? "",
        courseSeq: selectedCourse?.id ?? null,
        classes: selectedCourse ? (courseClasses.data ?? []).map((c) => ({ seq: c.seq, name: c.name })) : [],
        sheetSeq: state.mode === "layout" ? layoutMode.sheetSeq : null,
        canEdit,
        variants: exportVariants,
        variantKey: state.view === "variant" ? state.variantKey : sheetVariant,
      }}
      onExportError={setErrorMsg}
      mode={state.mode}
      onMode={setMode}
      canUndo={canUndo}
      canRedo={canRedo}
      onUndo={runUndo}
      onRedo={runRedo}
      hideOthers={state.hideOthers}
      onToggleHideOthers={() => dispatch({ type: "toggle-hide-others" })}
      hideOverprint={mapMode.hideCourse}
      onToggleHideOverprint={mapMode.toggleHideCourse}
      cutsEnabled={cutsEnabled}
      cutsBusy={setCuts.isPending || cutsQuery.isLoading}
      onToggleCuts={() => setCuts.mutate({ enabled: !cutsEnabled })}
      placementLoupe={placementLoupe}
      onTogglePlacementLoupe={togglePlacementLoupe}
      presence={<PresenceChips others={presence} selectedCourseId={state.selectedCourseId} />}
      save={save}
      status={status}
      onRetryElevation={retryElevation}
      profile={elevation.state === "ready" ? { open: profileOpen, onToggle: toggleProfile } : null}
      pace={elevationActive && selectedCourse ? {
        text: formatClock(winnerPace), isDefault: winnerPaceIsDefault, readOnly: !canEdit, onPace: setPaceText, totals: routeTotals,
      } : null}
      map={mapInfoInput}
    />
  );

  const suggestionsForNew = useMemo(
    () => courselessClassNames(classes.data ?? [], (courses.data ?? []).map((c) => c.name)),
    [classes.data, courses.data],
  );
  const radioIds = useMemo(
    () => new Set((controlList.data ?? []).filter((c) => (c.config?.radioType ?? "normal") !== "normal").map((c) => c.id)),
    [controlList.data],
  );
  const selectedInfo = selectedCoord ? {
    code: selectedCoord.code,
    role: kindOf(selectedCoord.id),
    kind: siteKindOf(selectedCoord.id),
    // §6.6: an item cannot become a crossing / map-issue point, a crossing point a leg runs through cannot change.
    onCourse: (membership.get(selectedCoord.id) ?? []).length > 0 || ends.start === selectedCoord.id || ends.finish === selectedCoord.id,
    routed: crossingRefs.has(selectedCoord.id),
    x: selectedCoord.mapX,
    y: selectedCoord.mapY,
    description: selectedCoord.description ? describe(selectedCoord.description, i18n.language) : null,
    alsoIn: (membership.get(selectedCoord.id) ?? []).filter((n) => n !== selectedCourse?.name),
    badges: [
      ...(srrBadge ? [{ label: srrBadge.label, title: srrBadge.title, testId: "editor-toolbar-srr" }] : []),
      ...(radioOn ? [{ label: tc("editor.radioBadge"), testId: "editor-selection-radio" }] : []),
    ],
    notes: controlRowsById.get(selectedCoord.id)?.notes ?? "",
    numberHidden: structure && sequenceIds.includes(selectedCoord.id)
      ? structure.items.some((i) => i.kind !== "variation" && i.siteId === selectedCoord.id && !!i.numberHidden)
      : null,
  } : null;

  const bulkAddToCourse = useCallback(() => {
    const ids = state.multi;
    // A control that would repeat (§4) is skipped; when none is added, the page says why.
    void applyStructure((s) => ids.reduce((acc, id) => (kindOf(id) === "control" ? appendSite(acc, id, kindOf) : acc), s), { refusal: "repeatRefused" });
  }, [state.multi, applyStructure, kindOf]);
  const bulkRadio = useCallback(() => {
    const ids = state.multi.filter((id) => kindOf(id) === "control");
    if (ids.length) void run(() => client.control.upsertConfig.mutate({ controlIds: ids, radioType: "internal_radio" }));
  }, [state.multi, kindOf, run, client]);


  // ─── Field mode's parts (§9) ─────────────────────────────
  const selectedFieldPt: Pt | null = selectedCoord
    ? (nudged?.id === selectedCoord.id ? nudged.pt : { x: selectedCoord.mapX, y: selectedCoord.mapY })
    : null;
  const selectedFieldRow = selectedCoord
    ? fieldList.find((r) => r.id === selectedCoord.id)
      ?? scopeRows.find((r) => r.id === selectedCoord.id)
      ?? fieldRows([{ id: selectedCoord.id, code: selectedCoord.code, kind: kindOf(selectedCoord.id), pt: selectedFieldPt }], paperFix, mapScale, checkedIds, marksById)[0]
    : null;
  // The app's GPS off while placing or collecting (stopped by the app or the page, or not yet started on this page):
  // why, and Start GPS. The Back hint while the GPS runs.
  const fieldGpsLine = fieldMode && fieldTask !== "check" && geo.native && !geo.watching ? (
    <div data-testid="editor-field-gps-off" data-reason={geo.stopped ?? ""} className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-slate-100 text-sm text-slate-700">
      <span className="min-w-0">{t(geo.stopped === "done" ? `fieldGpsStoppedDone_${fieldTask}` : geo.stopped === "idle" ? "fieldGpsStoppedIdle" : "fieldGpsOff")}</span>
      <button type="button" data-testid="editor-field-gps-start" onClick={() => { unlockFieldAudio(); geo.restart(); }}
        className="ml-auto shrink-0 min-h-11 px-3 rounded-lg bg-emerald-600 text-white font-medium cursor-pointer">{t("fieldGpsStart")}</button>
    </div>
  ) : null;
  const fieldBackHint = backHint ? <div data-testid="editor-field-back-hint" className="px-2.5 py-1 rounded-lg bg-amber-50 text-amber-900 text-sm">{t("fieldBackAgain")}</div> : null;
  const fieldSelection = fieldMode && selectedCoord && selectedFieldPt ? (
    <FieldSelection row={selectedFieldRow} pt={selectedFieldPt} mapScale={mapScale}
      onNudge={(to) => nudgeTo(selectedCoord.id, selectedFieldPt, to)}
      onToggle={(value) => toggleForTask(selectedCoord.id, value)} task={fieldTask}
      canToggle={canReview} canMove onClose={() => dispatch({ type: "select", id: null })} />
  ) : null;
  const selectRow = (id: number) => {
    dispatch({ type: "select", id });
    const pt = ptOf(id);
    if (pt) centreOn(pt);
  };
  const fieldSection = (
    <>
      <div className="px-2.5 py-1"><FixStatus accuracyM={fix?.accuracy ?? null} error={geo.error} watching={geo.watching} paused={geo.paused} screen={fieldTask === "check" ? null : geo.native ? (geo.watching ? "app" : null) : screen} weak={autoMark.weak} close={autoMark.close} /></div>
      {!isMobile && fieldGpsLine}
      {!isMobile && fieldBackHint}
      {/* On a phone the sheet's top part (always shown) names it instead. */}
      {!isMobile && fieldHere && <div className="px-2.5 py-1"><FieldHere row={fieldHere} task={fieldTask} weak={autoMark.weak} /></div>}
      <FieldSection rows={fieldList} setters={fieldSetters} onPickSetter={setSetterSeq} task={fieldTask} onTask={marksOn ? pickFieldTask : null} next={fieldNext} hideNextOf={fieldHere?.id ?? null}
        setterOnly={setterOnly} onSetterOnly={setSetterOnly}
        selectedControlId={state.selectedControlId} onSelectRow={selectRow}
        onToggle={toggleForTask} canToggle={canReview} hasCourse={!!(selectedCourse && structure)} />
    </>
  );
  // The peek line's count: the task's, over the list in scope (the picked setter map's, else the course's).
  // While placing or collecting, the peek line names the next control too.
  const fieldKpi = fieldMode && (selectedCourse || fieldSetters.rows)
    ? [t(`fieldKpi_${fieldTask}`, taskCount(scopeRows, fieldTask)), fieldNext?.row ? fieldNext.row.code : null].filter(Boolean).join(" · ")
    : null;

  // ─── Shared by both layouts ──────────────────────────────
  /* The course objects as DOM, for tests: what the editor holds (§7). */
  const objectsDom = (
    <ul data-testid="editor-objects" hidden>
      {objects.map((o) => (
        <li key={o.id} data-testid="editor-object-row" data-object-id={o.id} data-object-kind={o.kind}
          data-geometry={o.geometry.map((v) => `${v.x},${v.y}`).join(" ")} data-geometry-json={JSON.stringify(o.geometry)} data-props={JSON.stringify(o.props)} data-scope={JSON.stringify(o.scope)}
          data-attach={o.attach ? JSON.stringify(o.attach) : ""} data-drawn={(() => { const d = o.attach ? shownObject(o, sitePos) : o; return d ? d.geometry.map((v) => `${v.x},${v.y}`).join(" ") : ""; })()} />
      ))}
    </ul>
  );
  const courseSection = (
    <CourseSection
      course={selectedCourse && structure ? { id: selectedCourse.id, name: selectedCourse.name, orderMode: structure.orderMode } : null}
      rows={rows}
      legMeters={legMeters}
      legClimbs={sequenceClimbs}
      profileMini={!isMobile && elevation.state === "ready" ? <ProfileMini profile={elevation.profile} selectedLeg={selectedLegIndex} open={profileOpen} onToggle={toggleProfile} /> : null}
      totalMeters={totalMeters}
      suggestions={suggestionsForNew}
      onCreate={handleCreateCourse}
      onClone={handleClone}
      onOrderMode={(mode) => void applyStructure((s) => ({ ...s, orderMode: mode }))}
      onMove={(from, to) => void applyStructure((s) => moveVisit(s, from, to, kindOf, latest.current.orders), { positional: true, refusal: "repeatRefused" })}
      onRemove={(seqIndex) => void applyStructure((s) => removeVisit(s, seqIndex, kindOf, latest.current.orders), { positional: true })}
      onEditCode={handleEditCode}
      onSelectRow={(id, seqIndex) => { setPickedRow(seqIndex !== undefined ? { id, seqIndex, key: pathKey } : null); dispatch({ type: "select", id }); }}
      pickedSeq={pickedSeq}
      selectedControlId={state.selectedControlId}
      radioIds={radioIds}
      instructions={shownInstructions}
      onInstructions={handleInstructions}
      blocks={state.view === "all-variations" ? [] : blocks}
      variation={variationHandlers}
    />
  );
  const selectionSection = multiObjects.length > 1 ? (
    <ObjectMultiSection objects={shownMulti()} busy={pendingOps > 0}
      courses={courseOptions}
      classes={(classes.data ?? []).map((c) => ({ id: c.id, name: c.name }))}
      listsReady={courses.data !== undefined && classes.data !== undefined}
      resetKey={styleReset}
      onScopeAll={(next) => {
        // Only the members whose scope the click changed are written: one batch, one undo entry.
        const items = shownMulti().flatMap((o, i) => (next[i] && !sameScope(o.scope, next[i]) ? [{ o, given: { scope: next[i] } }] : []));
        updateObjects(items, () => setStyleReset((k) => k + 1));
      }}
      onDuplicate={() => void duplicateObjectsMany(shownMulti())}
      onDelete={() => deleteObjectsMany(shownMulti())}
      onStyleAll={(next) => {
        // The edit made on the first object's shown props, applied as a difference to each (J16): one write, one undo.
        const list = shownMulti();
        const diff = propsDiff(list[0].props, next);
        if (Object.keys(diff).length === 0) return;
        const items = list.map((o) => ({ o, given: { props: applyPropsDiff(o.props, diff) } }));
        setPropDrafts((d) => { const n = new Map(d); for (const it of items) n.set(it.o.id, it.given.props); return n; });
        updateObjects(items, () => {
          setPropDrafts((d) => { const n = new Map(d); for (const it of items) n.delete(it.o.id); return n; });
          setStyleReset((k) => k + 1);
        });
      }} />
  ) : state.multi.length > 1 ? (
    <MultiSection count={state.multi.length} course={selectedCourse && structure ? selectedCourse.name : null} busy={pendingOps > 0}
      onDelete={() => deleteControls(state.multi)} onAddToCourse={bulkAddToCourse} onRadio={bulkRadio} />
  ) : selectedObject ? (
    <ObjectSection
      object={drafts.has(selectedObject.id) || propDrafts.has(selectedObject.id)
        ? { ...selectedObject, geometry: drafts.get(selectedObject.id) ?? selectedObject.geometry, props: propDrafts.get(selectedObject.id) ?? selectedObject.props } as CourseObject
        : selectedObject}
      cropMode={selectedObject.kind === "image" && !coarsePointer ? { on: cropMode, onToggle: () => setCropModeId(cropMode ? null : selectedObject.id) } : undefined}
      onTransform={TURNABLE_PATH_KINDS.has(selectedObject.kind) ? (op) => {
        // J11: a line's or area's turn or flip bakes into its vertices, about the centre of their bounds (as *Centre
        // on control*); one write, one undo entry; a whole turn writes nothing.
        const id = selectedObject.id;
        const shownNow = { ...selectedObject, geometry: drafts.get(id) ?? selectedObject.geometry } as CourseObject;
        const geometry = transformVertices(shownNow.geometry, op, objectCentre(shownNow));
        if (!geometry) return;
        setDraft(id, geometry);
        updateObject(shownNow, { geometry }, () => setDraft(id, null));
      } : undefined}
      document={mapDoc?.header ?? null}
      courses={courseOptions}
      classes={(classes.data ?? []).map((c) => ({ id: c.id, name: c.name }))}
      onProps={(props) => updateObject(selectedObject, { props })}
      resetKey={styleReset}
      onStyle={({ props, geometry, shownProps }) => {
        // J7: a style field writes props, a size field geometry, a crop both; the canvas shows it at once, and undo
        // restores what the inspector showed. A failed write drops the drafts and the inspector's optimistic values.
        const id = selectedObject.id;
        const shown = { ...selectedObject, geometry: drafts.get(id) ?? selectedObject.geometry, props: shownProps } as CourseObject;
        if (geometry) setDraft(id, geometry);
        if (geometry && props) setPropDrafts((d) => new Map(d).set(id, props));
        updateObject(shown, { ...(props ? { props } : {}), ...(geometry ? { geometry } : {}) }, () => {
          setDraft(id, null);
          setPropDrafts((d) => { const n = new Map(d); n.delete(id); return n; });
          setStyleReset((k) => k + 1);
        });
      }}
      fitFrame={selectedObject.kind === "image" ? { window: fitWindow, loading: fitSheets.isLoading || (fitSeq !== null && fitSheet.isLoading), fit: (o) => courseShared.fitPatch(o, fitWindow!) } : undefined}
      aspectLock={state.aspectLock}
      onAspectLock={() => dispatch({ type: "toggle-aspect-lock" })}
      onScope={(scope) => updateObject(selectedObject, { scope })}
      attach={courseShared.UNATTACHABLE_KINDS.includes(selectedObject.kind) ? undefined : (() => {
        const attachedId = selectedObject.attach?.controlId ?? null;
        const nearest = () => nearestSite(objectCentre(selectedObject), drawnSites);
        const target = () => (attachedId !== null ? drawnSites.find((d) => d.id === attachedId) ?? null : nearest());
        return {
          code: attachedId !== null ? coordsById.get(attachedId)?.code ?? String(attachedId) : null,
          canAttach: drawnSites.length > 0,
          picking: attachPick === selectedObject.id,
          onAttachNearest: () => { const s = nearest(); if (s) updateObject(selectedObject, attachPatch(selectedObject, s)); },
          onPickToggle: () => setAttachPick((v) => (v === selectedObject.id ? null : selectedObject.id)),
          onCentre: () => { const s = target(); if (s) updateObject(selectedObject, centrePatch(selectedObject, s)); },
          onDetach: () => updateObject(selectedObject, detachPatch(selectedObject)),
        };
      })()}
      onRegenerate={selectedObject.kind === "toner_saver" ? () => {
        const margin = (selectedObject.props as { marginMm?: number }).marginMm ?? TONER_MARGIN_MM;
        const hull = tonerSaverGeometry(rows.flatMap((r) => (r.pt ? [r.pt] : [])), margin);
        if (hull) updateObject(selectedObject, { geometry: hull });
      } : undefined}
      onDelete={() => deleteObject(selectedObject)}
      filter={filterGroups && mapDoc ? {
        groups: filterGroups,
        swatchUrl: (g) => swatchUrl(g.swatch, mapDoc.hash, nameId ?? null),
        picking: state.tool.kind === "pick-symbol",
        onPickToggle: () => setTool(state.tool.kind === "pick-symbol" ? { kind: "select" } : { kind: "pick-symbol" }),
        note: pickNote?.objectId === selectedObject.id ? pickNote.note : null,
      } : undefined}
    />
  ) : selectedLeg ? (
    <LegSection
      title={`${selectedLeg.from.code} → ${selectedLeg.to.code}`}
      leg={selectedLeg.props}
      crossingCode={selectedLeg.props.crossing ? coordsById.get(selectedLeg.props.crossing.controlId)?.code ?? String(selectedLeg.props.crossing.controlId) : null}
      elevation={selectedLegElevation}
      routes={legRouteItems && legRoutes.data ? {
        items: legRouteItems, drawing: routeDraft ? { points: routeDraft.points.length } : null, busy: routeBusy,
        lineIsShortest: selectedLegFrom !== null && selectedLegTo !== null && lineIsShortest(legRoutes.data, selectedLegFrom, selectedLegTo),
        noLegalRoute: selectedLegFrom !== null && selectedLegTo !== null && noLegalRoute(legRoutes.data, selectedLegFrom, selectedLegTo),
        onDraw: startRoute, onDone: finishRoute, onCancel: () => setRouteDraft(null), onChoose: chooseLegRoute, onDelete: deleteLegRoute,
        alternatives: alternativesKey ? {
          status: alternativesNow?.status ?? "idle", items: alternativeList,
          onFind: () => findAlternatives(true), onUse: applyAlternative, onPoint: setPointedAlternative,
          active: activeAlternative, onPick: (index) => setPickedAlternative((now) => (now === index ? null : index)),
          measured: alternativesNow?.model ? { state: alternativesNow.model.state, classes: alternativesNow.model.classes } : { state: "none", classes: [] },
        } : null,
      } : null}
      focusedBend={focusedBend}
      actions={legEditable ? { onAddBend: addBendMid, onInsert: () => armPlace("control"), onVariation: variationHere ? createVariation : null } : null}
      readOnly={!legEditable}
      onPatch={writeLeg}
      onFocusBend={focusBend}
      onBendKind={setBendCurve}
    />
  ) : (
    <>
      {fieldSelection}
      <SelectionSection
        selected={selectedInfo}
        onKind={(kind) => { if (selectedCoord) updateField(selectedCoord.id, { kind }, { kind: siteKindOf(selectedCoord.id) }); }}
        onNotes={(notes) => { if (selectedCoord) updateField(selectedCoord.id, { notes }, { notes: controlRowsById.get(selectedCoord.id)?.notes ?? "" }); }}
        onNumberHidden={(hidden) => { if (selectedCoord) { const id = selectedCoord.id; void applyStructure((s) => setNumberHidden(s, id, hidden)); } }}
      />
    </>
  );

  const externalNode = external ? (
    <div data-testid="editor-external-change" className="pointer-events-auto w-64 rounded-lg border border-amber-300 bg-amber-50 text-amber-900 text-xs p-2 shadow-sm flex items-start gap-1.5">
      <p className="flex-1">
        {external.at
          ? t("externalChange", { who: external.who ?? t("presenceAnonymous"), time: clockTime(external.at, i18n.language) })
          : t("externalChangeUnknown")}
      </p>
      <button type="button" data-testid="editor-external-dismiss" className="px-1.5 rounded border border-amber-300 cursor-pointer" onClick={() => setExternal(null)}>{t("dismiss")}</button>
    </div>
  ) : null;
  const noticeNode = notice ? (
    <div data-testid="editor-conflict" data-kind={notice.kind} className="pointer-events-auto w-64 rounded-lg border border-amber-300 bg-amber-50 text-amber-900 text-xs p-2 shadow-sm">
      {notice.kind === "refresh" ? (
        <p>{notice.items?.length ? t("conflictRefreshItems", { items: notice.items.join(", ") }) : t("conflictRefresh")}</p>
      ) : notice.kind === "undoSkipped" ? (
        <p data-testid="editor-undo-skipped">{notice.by
          ? t(notice.step === "redo" ? "redoSkipped" : "undoSkipped", { name: notice.name ?? t("undoSkippedThis"), who: notice.by.name || t("presenceAnonymous"), time: clockTime(notice.by.at, i18n.language) })
          : t(notice.step === "redo" ? "redoSkippedUnknown" : "undoSkippedUnknown", { name: notice.name ?? t("undoSkippedThis") })}</p>
      ) : (
        <p>{notice.theirs
          ? notice.by
            ? t("conflictMovedBy", { who: notice.by.name || t("presenceAnonymous"), time: clockTime(notice.by.at, i18n.language), x: notice.theirs.x.toFixed(1), y: notice.theirs.y.toFixed(1) })
            : t("conflictMoved", { x: notice.theirs.x.toFixed(1), y: notice.theirs.y.toFixed(1) })
          : t("conflictRefresh")}</p>
      )}
      <div className="flex gap-1.5 mt-1.5">
        {notice.kind === "moved" && (
          <button type="button" data-testid="editor-conflict-keep-mine" className="px-2 py-0.5 rounded bg-amber-600 text-white cursor-pointer"
            onClick={() => {
              const n = notice;
              // A queued write's conflict (D9c): its entry goes out again from their position on the server's token.
              if (n.queueSeq !== undefined) void outbox.resolve(n.queueSeq, "mine");
              else void run(() => writes.updateControl({ id: n.controlId, xpos: n.mine.x, ypos: n.mine.y }), { controlId: n.controlId, mine: n.mine });
            }}>
            {t("keepMine")}
          </button>
        )}
        <button type="button" data-testid="editor-conflict-dismiss" className="px-2 py-0.5 rounded border border-amber-300 cursor-pointer"
          onClick={() => {
            // A queued write's conflict goes when its entry does (the effect above).
            if (notice.kind === "moved" && notice.queueSeq !== undefined) void outbox.resolve(notice.queueSeq, "theirs");
            else setNotice(null);
            setMoveEpoch((v) => v + 1);
          }}>
          {notice.kind === "moved" ? t("keepTheirs") : t("dismiss")}
        </button>
      </div>
    </div>
  ) : null;

  // Field mode's outbox (§9 "Offline", D9c): shown offline in Field mode and whenever writes wait or were refused.
  const firstFailed = outbox.entries.find((e) => e.status === "failed");
  const queueNode = (fieldOffline || outbox.counts.total > 0) ? (
    <FieldQueueNotice online={online} waiting={outbox.counts.pending + outbox.counts.conflict} failed={outbox.counts.failed}
      reason={firstFailed?.error ?? null} onRetry={() => { void outbox.retryFailed(); }} onDiscard={() => { void outbox.discardFailed(); }} />
  ) : null;

  /** The `+` menu (§10): an armed tool runs the pin-drop flow; the sheet drops to peek so the map shows. */
  const pickAdd = (c: AddChoice) => {
    setDetent("peek");
    if (c.kind === "place") armPlace(c.tool);
    else if (c.kind === "area") startArea(c.area);
    else setTool({ kind: "text" });
  };
  /** The sheet settled at a new height: past peek, the selected control is moved into the band above it. */
  const onSheetHeight = (px: number) => {
    setSheetPx(px);
    const pt = state.selectedControlId !== null ? ptOf(state.selectedControlId) : null;
    if (pt && detent !== "peek") centreOn(pt, px);
  };

  /** The phone (§10): full-bleed map, the bottom sheet (peek: KPIs, selection, action bar), the floating `+`. */
  const phoneOverlay = () => {
    const actions = (
      <div data-testid="editor-action-bar" className="flex gap-1 overflow-x-auto -mx-1 px-1">
        {contextActions.map((a) => (
          <button key={a.id} type="button" data-testid={`editor-action-${a.id}`} title={a.title} onClick={a.onClick} disabled={a.disabled}
            className={`shrink-0 min-h-11 px-3 rounded-lg border text-sm whitespace-nowrap cursor-pointer disabled:opacity-40 ${a.variant === "danger" ? "border-red-200 text-red-600" : "border-slate-200 text-slate-700"}`}>
            {a.label}
          </button>
        ))}
      </div>
    );
    const selectionName = selectedCoord
      ? `${selectedCoord.code}${selectedInfo?.description ? ` · ${selectedInfo.description}` : ""}`
      : selectedObject ? t(`kind_${selectedObject.kind}`) : null;
    const peek = (
      <div className="flex flex-col gap-1.5 pb-2">
        <div className="flex items-center gap-2 min-w-0 text-xs">
          <StatusBar status={status} save={save} />
          {fieldKpi && <span data-testid="editor-field-kpi" className="shrink-0 text-emerald-700">{fieldKpi}</span>}
        </div>
        {fieldBackHint}
        {fieldGpsLine}
        {fieldHere && <FieldHere row={fieldHere} task={fieldTask} weak={autoMark.weak} />}
        {selectionName && !fieldHere && <div data-testid="editor-sheet-selection" className="truncate text-slate-700 font-medium">{selectionName}</div>}
        {!toolActive && (contextActions.length > 0 || suggestions.length > 0) && actions}
      </div>
    );
    return (
      <div className="relative w-full h-full">
        {objectsDom}
        <div className="absolute top-2 inset-x-2 z-30 flex flex-col gap-1.5 pointer-events-none">
          {noticeNode}
          {externalNode}
          {queueNode}
          {errorMsg && <span data-testid="editor-error" className="pointer-events-auto w-fit text-[11px] text-red-600 bg-white/95 rounded px-1.5">{errorMsg}</span>}
          {showExhausted && <span data-testid="series-exhausted" className="pointer-events-auto w-fit text-[11px] text-amber-700 bg-white/95 rounded px-1.5">{tc("seriesExhausted")}</span>}
        </div>
        {!toolActive && (
          <AddMenu bottomPx={sheetPx} disabled={fieldOffline} canTonerSaver={canTonerSaver} onPick={pickAdd} />
        )}
        <BottomSheet detent={detent} onDetent={setDetent} onHeight={onSheetHeight} peek={peek} label={t("sheet")}>
          {suggestions.length > 0 && !toolActive && (
            <div className="px-2.5 py-1 flex flex-col gap-1">
              {suggestions.map((sg) => (
                <button key={sg.id} type="button" data-testid={`editor-suggestion-${sg.id}`} onClick={sg.onApply}
                  className="min-h-11 px-3 rounded-lg border border-purple-200 text-left text-sm text-purple-700 cursor-pointer">{sg.label}</button>
              ))}
            </div>
          )}
          <div data-testid="editor-inspector-selection">{selectionSection}</div>
          <div className="border-t border-slate-100 mt-1 pt-1" data-testid={fieldMode ? "editor-inspector-field" : "editor-inspector-course"}>
            {fieldMode ? fieldSection : courseSection}
          </div>
          <ChecksSection checks={courseChecks.checks} onLocate={locateCheck} />
        </BottomSheet>
      </div>
    );
  };

  // Layout mode on the desktop (K3, docs/course-layout.md §2 "The rail and the panel"): the rail and the panel are
  // docked beside the canvas, so the in-map strip holds nothing but the hidden test mirror.
  const docked = state.mode === "layout" && !isMobile;
  const errorLine = errorMsg && <span data-testid="editor-error" className={`${docked ? "px-2.5 py-1 border-b border-slate-100" : "pointer-events-auto w-64 bg-white/95 rounded px-1.5"} text-[11px] text-red-600`}>{errorMsg}</span>;
  // A narrow window: the open Maps list takes the panel's place (the Maps toggle brings the panel back); the notices,
  // the error line and `I`'s graphics library, which are the panel's, then stand under the list. Never over the page.
  const panelShown = docked && !(narrow && mapsOpen);
  const notices = (queueNode || noticeNode || externalNode) && (
    <div className="shrink-0 flex flex-col gap-2 p-2 border-b border-slate-100 [&>div]:!w-full">{queueNode}{noticeNode}{externalNode}</div>
  );
  const layoutPanel = panelShown ? (
    <aside data-testid="editor-layout-panel" aria-label={t("layoutPanel")} className="w-64 shrink-0 min-h-0 flex flex-col border-l border-slate-200 bg-white">
      {notices}
      {/* The session's "series exhausted" line showed in every mode's strip before K3: the panel keeps it. */}
      {showExhausted && <span data-testid="series-exhausted" className="px-2.5 py-1 border-b border-slate-100 text-[11px] text-amber-700">{tc("seriesExhausted")}</span>}
      {errorLine}
      <Inspector docked>{layoutMode.editSession}{layoutMode.graphics}{layoutMode.inspector}</Inspector>
    </aside>
  ) : undefined;
  const leftDock = docked ? (
    <div className="flex min-h-0 shrink-0">
      {/* The list keeps its place in the tree whether or not something stands under it (no remount, its scroll and focus stay). */}
      {mapsList && (
        <div className="shrink-0 min-h-0 flex flex-col bg-white text-xs [&>nav]:flex-1">
          {mapsList}
          {!panelShown && (notices || errorLine || layoutMode.graphics) && (
            <div data-testid="editor-layout-notices" className="w-56 shrink min-h-0 max-h-[60%] overflow-y-auto flex flex-col border-t border-r border-slate-200">{notices}{errorLine}{layoutMode.graphics}</div>
          )}
        </div>
      )}
      {layoutMode.rail}
    </div>
  ) : mapsList;
  const overlay = isMobile ? phoneOverlay() : docked ? objectsDom : (
    <div className="flex gap-2 h-full min-h-0 items-stretch">
      {objectsDom}
      {/* Field mode has no tool rail: it plans nothing new from the desk (§9); the keys still arm the tools. */}
      {state.mode === "map" ? mapMode.rail : !fieldMode && <ToolRail
        tool={state.tool}
        onTool={(key) => {
          if (key === "V") exitTool();
          else if (key === "S" || key === "K" || key === "M") armPlace(key === "S" ? "start" : key === "M" ? "finish" : "control");
          else if (key === "C") armPlace("crossing");
          else if (key === "X") armPlace("exchange");
          else if (key === "T") setTool({ kind: "text" });
          else if (key === "I") setTool({ kind: "image", graphicId: null });
          else if (key === "G") setTool({ kind: "gap", legInsertAt: state.selectedControlId === null ? state.phantom?.insertAt ?? null : null });
        }}
        onArea={startArea}
        areaOpen={areaOpen}
        onAreaOpen={setAreaOpen}
        canGap={canGap}
        canTonerSaver={canTonerSaver}
        canCorridor={canCorridor}
        onCorridor={addCorridor}
        snapping={state.snapping}
        onSnapping={() => dispatch({ type: "toggle-snapping" })}
        imagePicker={nameId ? { nameId, canEdit, onPick: (graphicId) => setTool({ kind: "image", graphicId }) } : null}
      />}
      <div className="flex flex-col gap-2 min-h-0 h-full">
        {queueNode && <div className="w-64">{queueNode}</div>}
        {noticeNode}
        {externalNode}
        <Inspector>
          {state.mode === "map" ? mapMode.inspector : <>
          {fieldMode ? (
            <InspectorSection title={t("fieldControls")} testId="editor-inspector-field" aside={selectedCourse?.name}>{fieldSection}</InspectorSection>
          ) : (
            <InspectorSection title={t("sequence")} testId="editor-inspector-course" aside={selectedCourse?.name}>{courseSection}</InspectorSection>
          )}
          <InspectorSection title={t("selection")} testId="editor-inspector-selection">{selectionSection}</InspectorSection>
          <InventorySection inventory={inventory} activeSeriesId={activeSeriesId} onSeries={setAllocSeriesId} />
          <ChecksSection checks={courseChecks.checks} onLocate={locateCheck} />
          </>}
        </Inspector>
        <div className="mt-auto flex flex-col gap-1">
          {state.tool.kind === "gap" && gapTarget?.stored && (
            // Stored gaps replace the automatic ones (§6.3): an empty list is automatic again.
            <button type="button" data-testid="editor-gap-reset" onClick={() => writeGaps(gapTarget, [])}
              className="pointer-events-auto w-fit px-2 py-1 rounded-md bg-white/95 border border-purple-200 text-purple-700 text-[11px] shadow-sm hover:bg-purple-50 cursor-pointer">
              {t("resetGaps")}
            </button>
          )}
          {showExhausted && <span data-testid="series-exhausted" className="pointer-events-auto w-fit text-[11px] text-amber-700 bg-white/95 rounded px-1.5">{tc("seriesExhausted")}</span>}
          {errorLine}
        </div>
      </div>
    </div>
  );

  return (
    // A phone gets the whole screen (§10: full-bleed canvas, the compact top bar's back leaves the editor).
    // The desktop takes the window less the shell's chrome (§2, F28): the header's 99 px (the 56 px row,
    // the 42 px tabs row, the header's 1 px border) and the container's `py-3` (1.5rem).
    <div data-testid="editor-page" data-mode={state.mode} data-layout={isMobile ? "phone" : "desktop"}
      className={isMobile ? "fixed inset-0 z-[60] bg-white" : "h-[calc(100dvh-99px-1.5rem)] min-h-[420px]"}>
      <div className={isMobile ? "h-full overflow-hidden" : "relative h-full bg-white rounded-xl border border-slate-200 overflow-hidden"}>
        {/* §0.43: asked once while the map has contours and no confirmed interval. */}
        {!isMobile && state.mode === "course" && <IntervalBanner nameId={nameId ?? null} />}
        <MapPanel
          fillContainer
          fitToControls
          filterMode={(state.mode === "layout" ? layoutMode.courseOnly : state.hideOthers) && selectedCourse && courseView ? "course" : "all"}
          onlyControlIds={setterOnlyIds}
          defaultShowDescriptions={!isMobile}
          descriptionsAllControls
          hideDescriptions={state.mode === "layout"}
          toolbar={toolbar}
          mapOverlay={overlay}
          bottomPanel={profilePanel}
          leftPanel={leftDock}
          rightPanel={layoutPanel}
          mapOverlayLayout={isMobile ? "fill" : "corner"}
          fullscreenOverlay={descControl ? (
            <ControlDescriptionEditor controlCode={descControl.code} initial={descControl.description} onSave={saveDescription} onCancel={closeDescription} />
          ) : null}
          editor={state.mode === "layout" ? layoutEditor : state.mode === "map" ? mapMode.editor : editor}
          highlightCourseName={highlightCourseName}
        />
      </div>
    </div>
  );
}

/** A one-line description summary for the inspector: the column-D symbol's name (+ G). */
function describe(d: ControlDescription, lang: string): string {
  const parts = (["c", "d", "e", "g"] as const).flatMap((col) => {
    const v = d[col];
    const iof = v ? ocadToIof(col, v) : null;
    return iof ? [iofSymbolName(iof, lang)] : [];
  });
  return parts.join(" · ");
}
