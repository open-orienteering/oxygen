import { memo, useId, useState, useRef, useMemo, useEffect, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router-dom";
import { trpc } from "../lib/trpc";
import { MapViewer, type ControlOverlay, type CourseOverlay, type MapViewerEditorProps } from "./MapViewer";
import { requestMapFullscreen, useIsWideViewport } from "./map-pane-shared";
import { courseObjectsForView, overlayTypeOf as overlayType } from "../lib/course-layer-request";
import { courseOverlayIds } from "../lib/course-overlay-ids";
import {
  IconDescriptions,
  IconEye,
  IconEyeOff,
  IconFullscreenEnter,
  IconFullscreenExit,
  IconProgress,
} from "./map-icons";
import { ToolbarButton } from "./ToolbarButton";
import { ClubMapPicker } from "./ClubMapPicker";
import { useMapReplace } from "./useMapReplace";
import { MapImportState } from "./MapImportState";
import { CoursesHiddenNotice } from "./CoursesEmbargoPane";
import { useCoursesHidden } from "../context/CapabilitiesContext";
import { TOP_BAR_TIER1_HIDE } from "./top-bar-collapse";

/**
 * Public prop surface for `<MapPanel>`. Exported so the shell-owned
 * persistent panel and the props-pushing `<MapSlot>` share a single
 * source of truth for the contract.
 */
export interface MapPanelPublicProps {
  /** Highlight a specific control by DB ID */
  highlightControlId?: number;
  /**
   * Highlight multiple controls by DB ID. When non-empty, overrides
   * `highlightControlId` and filters the map to these controls (plus
   * start/finish). Used by the Controls page multi-select.
   */
  highlightControlIds?: number[];
  /** Highlight a specific course by name */
  highlightCourseName?: string;
  /** Highlight multiple courses by name (for forked classes) */
  highlightCourseNames?: string[];
  /** Callback when a control is clicked. Stabilize via `useCallback` to keep `memo` effective. */
  onControlClick?: (controlId: number) => void;
  /** CSS class */
  className?: string;
  /** Height for the map container (ignored when `fillContainer` is true). */
  height?: string;
  /** Auto-zoom to fit the controls area */
  fitToControls?: boolean;
  /** Initial state of the descriptions toggle (default off) */
  defaultShowDescriptions?: boolean;
  /**
   * Allow the descriptions toggle (and sheet) with no course highlighted:
   * the sheet then lists every positioned control. Used by the course
   * editor, where descriptions matter before a course is picked.
   */
  descriptionsAllControls?: boolean;
  /**
   * No on-map description sheet and no switch for it (the course editor's Layout mode, K3: the page's own block
   * is the description there). The switch's state is kept for when this is lifted.
   */
  hideDescriptions?: boolean;
  /** Show only controls belonging to the highlighted course (when a course is highlighted) */
  filterMode?: "all" | "course" | "single-control";
  /**
   * Draw only these controls (by id); wins over `filterMode`. Crossing and map-issue points keep their own rule.
   * The course editor's Field mode with a setter map picked (docs/course-editor.md §9 "Setter map on the map").
   */
  onlyControlIds?: ReadonlySet<number> | null;
  /** Show completion status overlay on controls */
  showCompletion?: boolean;
  /** Callback when completion toggle changes. Stabilize via `useCallback`. */
  onCompletionToggle?: (enabled: boolean) => void;
  /** Course ID to filter completion data by */
  completionCourseId?: number;
  /** Render a toolbar above the map (for class selectors, toggles, etc.). Stabilize via `useMemo`. */
  toolbar?: React.ReactNode;
  /**
   * Floating card rendered over the map's top-left corner. Unlike
   * `toolbar` it lives inside the map box, so it stays visible in
   * fullscreen. Stabilize via `useMemo`.
   */
  mapOverlay?: React.ReactNode;
  /** `fill`: the overlay spans the whole map box (the editor's phone chrome, docs/course-editor.md §10). */
  mapOverlayLayout?: "corner" | "fill";
  /**
   * Fixed modal content that must remain inside the browser fullscreen
   * subtree. Rendered as a direct child of the MapPanel fullscreen element.
   */
  fullscreenOverlay?: React.ReactNode;
  /**
   * A panel under the map, inside the fullscreen subtree (the course editor's elevation profile,
   * docs/course-elevation.md §5): the map gives it its height. Stabilize via `useMemo`.
   */
  bottomPanel?: React.ReactNode;
  /**
   * A column docked at the map's left, inside the fullscreen subtree (the course editor's Maps list in Layout mode,
   * docs/course-layout.md §2, K1): it brings its own width and the map takes the rest. Only with `fillContainer`
   * or in fullscreen. Showing or hiding it does not remount the map.
   */
  leftPanel?: React.ReactNode;
  /**
   * A column docked at the map's right, as `leftPanel` at its left (the course editor's panel in Layout mode,
   * docs/course-layout.md §2, K3). It follows the map box in the row, so the map keeps its place in the tree.
   */
  rightPanel?: React.ReactNode;
  /** Per-control punch status for mispunch visualization (keyed by control code string e.g. "67") */
  punchStatusByCode?: Record<string, "ok" | "missing" | "extra">;
  /** Focus/zoom to controls with these codes (e.g. mispunched controls) */
  focusControlCodes?: string[];
  /** Hide the toolbar (filter/description/fullscreen buttons) entirely */
  hideToolbar?: boolean;
  /** Offer the viewer's 3D mode (docs/map-rendering.md §5.4 "3D mode"); the kiosk passes false. */
  allow3d?: boolean;
  /** GPS route traces to overlay on the map. */
  gpsRoutes?: Array<{ color: string; points: Array<{ lat: number; lng: number }> }>;
  /**
   * Fill the available height of the parent container instead of using
   * the fixed pixel `height` prop. Set by the shell-owned persistent
   * panel; inline call sites leave this `false` so they keep their
   * caller-defined height.
   */
  fillContainer?: boolean;
  /**
   * When set, render a small "collapse pane" button at the right edge
   * of the toolbar (after the fullscreen toggle). Only the shell-owned
   * persistent panel passes this — pages leave it `undefined`. Wired to
   * `data-testid="map-pane-collapse"` for the existing E2E tests.
   */
  onPaneCollapse?: () => void;
  /**
   * Course-editor gesture hooks, forwarded to the viewer. Only the
   * course-editor page passes this. Memoize the object (and stabilize
   * its callbacks) — MapPanel is memoized with shallow equality.
   */
  editor?: MapViewerEditorProps;
}

function MapPanelImpl({
  highlightControlId,
  highlightControlIds,
  highlightCourseName,
  highlightCourseNames,
  onControlClick,
  className = "",
  height = "600px",
  fitToControls = false,
  defaultShowDescriptions = false,
  descriptionsAllControls = false,
  hideDescriptions = false,
  filterMode: externalFilterMode,
  onlyControlIds = null,
  showCompletion = false,
  onCompletionToggle,
  completionCourseId,
  toolbar,
  mapOverlay,
  mapOverlayLayout = "corner",
  fullscreenOverlay,
  bottomPanel,
  leftPanel,
  rightPanel,
  punchStatusByCode,
  focusControlCodes,
  hideToolbar = false,
  allow3d = true,
  gpsRoutes,
  fillContainer = false,
  onPaneCollapse,
  editor,
}: MapPanelPublicProps) {
  const { nameId } = useParams<{ nameId: string }>();
  const { t } = useTranslation("dashboard");
  const { t: tl } = useTranslation("library");
  // Stable for the lifetime of this MapPanel instance. Exposed as
  // `data-instance-id` on every render-path root so the E2E suite can
  // assert the persistent shell-pane MapPanel doesn't remount across
  // route changes — the value rotates when (and only when) the React
  // fibre is torn down and a new one is mounted.
  const instanceId = useId();
  const isWide = useIsWideViewport();
  // When rendered inside the persistent right pane, strip caller-provided
  // layout margins (typically `mt-6`) and let the map fill the available
  // height of the pane instead of using the fixed pixel `height` prop.
  const effectiveClassName = fillContainer
    ? className.replace(/\bmt-\S+/g, "").trim()
    : className;
  const effectiveHeight = fillContainer ? "100%" : height;
  // Merge single + multi course names into a set for unified handling
  const effectiveCourseNames = useMemo(() => {
    const names = new Set<string>();
    if (highlightCourseName) names.add(highlightCourseName);
    if (highlightCourseNames) highlightCourseNames.forEach((n) => names.add(n));
    return names;
  }, [highlightCourseName, highlightCourseNames]);
  // Merge single + multi control IDs into a set for unified handling.
  // When the multi array is populated, it drives the filter (a user selecting
  // rows on the Controls page); otherwise we fall back to the single id which
  // represents the currently expanded row.
  const effectiveControlIds = useMemo(() => {
    const ids = new Set<number>();
    if (highlightControlIds && highlightControlIds.length > 0) {
      highlightControlIds.forEach((id) => ids.add(id));
    } else if (highlightControlId !== undefined) {
      ids.add(highlightControlId);
    }
    return ids;
  }, [highlightControlId, highlightControlIds]);
  // These four describe the competition's map + control layout and don't
  // change during a session except via explicit user actions (uploading a
  // new map, editing controls, adding courses) — and each of those paths
  // already invalidates the relevant cache. `staleTime: Infinity` keeps
  // the cache warm for the whole session so navigation between pages
  // doesn't refetch.
  const mapInfo = trpc.course.mapFileInfo.useQuery(undefined, {
    staleTime: Number.POSITIVE_INFINITY,
  });
  const mapMetadata = trpc.course.mapMetadata.useQuery(undefined, {
    staleTime: Number.POSITIVE_INFINITY,
    enabled: !!mapInfo.data,
  });
  // The event's automatic cuts (course-layer.md §3.4): the GL course layer
  // follows the toggle as the stored geometry does. The editors' toggle
  // refetches this same query. Until it answers, cuts are on.
  const overprintCuts = trpc.course.getOverprintCuts.useQuery(undefined, {
    staleTime: Number.POSITIVE_INFINITY,
    enabled: !!mapMetadata.data?.documentHash,
  });
  // The event's overprint sizes (K13, course-layout.md §10): every panel's course layer draws them, as print
  // does. The event's setting invalidates this query in its own browser; another device reads it again when
  // the panel is mounted, the window gets the focus or the network is back, once the answer is a minute old.
  // Until it answers, the IOF sizes.
  const overprint = trpc.course.getOverprint.useQuery(undefined, {
    staleTime: 60_000,
    enabled: !!mapMetadata.data?.documentHash,
  });
  const controlCoords = trpc.course.controlCoordinates.useQuery(undefined, {
    staleTime: Number.POSITIVE_INFINITY,
  });
  const courses = trpc.course.list.useQuery(undefined, {
    staleTime: Number.POSITIVE_INFINITY,
  });
  // Event name for the description sheet's first header row. Same query
  // key as the shell's dashboard call, so this normally hits the cache.
  const dashboard = trpc.competition.dashboard.useQuery(undefined, {
    staleTime: Number.POSITIVE_INFINITY,
  });
  const eventName = dashboard.data?.event?.name ?? undefined;
  // Class → course assignments, so multi-course display can label each
  // course's legs with the classes that run it.
  const classList = trpc.class.list.useQuery(undefined, {
    staleTime: Number.POSITIVE_INFINITY,
  });
  // Course objects (docs/course-layer.md §8): those in scope of the
  // highlighted courses, or the `all`-scoped ones when none is (the kiosk
  // shows the runner's course, so it gets both).
  const courseObjectList = trpc.courseObject.list.useQuery(undefined, {
    staleTime: Number.POSITIVE_INFINITY,
  });
  const courseObjectsInView = useMemo(() => {
    if (!courseObjectList.data?.length) return undefined;
    return courseObjectsForView(courseObjectList.data, effectiveCourseNames, courses.data ?? []);
  }, [courseObjectList.data, effectiveCourseNames, courses.data]);
  const classNamesByCourse = useMemo(() => {
    const byCourse = new Map<string, string[]>();
    if (!classList.data) return byCourse;
    for (const cls of classList.data) {
      // courseNames carries every course the class runs (forked classes
      // and course pools included); courseName is the single-course case.
      const names = cls.courseNames.length > 0 ? cls.courseNames : [cls.courseName];
      for (const courseName of names) {
        if (!courseName) continue;
        const arr = byCourse.get(courseName) ?? [];
        arr.push(cls.name);
        byCourse.set(courseName, arr);
      }
    }
    return byCourse;
  }, [classList.data]);
  // Completion status data
  const completionStatus = trpc.course.controlCompletionStatus.useQuery(
    completionCourseId ? { courseId: completionCourseId } : undefined,
    { staleTime: 10_000, refetchInterval: showCompletion ? 15_000 : false, enabled: showCompletion },
  );

  const highlightedCourseNamesList = useMemo(
    () => Array.from(effectiveCourseNames),
    [effectiveCourseNames],
  );

  const [isFullscreen, setIsFullscreen] = useState(false);
  const fullscreenRef = useRef<HTMLDivElement>(null);

  // On narrow viewports, cap inline map height to nearly fill the screen
  // so the user gets maximum map real estate while one-finger page scroll
  // (over the map) still reaches content above.
  const inlineHeightStyle = useMemo((): React.CSSProperties | undefined => {
    if (fillContainer || isFullscreen) return undefined;
    if (isWide) return { height: effectiveHeight };
    const match = /^(\d+(?:\.\d+)?)px$/.exec(effectiveHeight);
    const callerPx = match ? Number(match[1]) : 600;
    return { height: `min(${callerPx}px, calc(100dvh - 8rem))` };
  }, [fillContainer, isFullscreen, isWide, effectiveHeight]);

  // Upload / replace / club library (docs/map-storage.md §5): the drop zone's; the course editor's map-info
  // dialog has its own instance (P6).
  const replace = useMapReplace();
  const [dragOver, setDragOver] = useState(false);
  // Default to hiding unrelated controls when there's a highlighted selection
  const [showOnlyRelevant, setShowOnlyRelevant] = useState(true);
  const [showDescriptions, setShowDescriptions] = useState(defaultShowDescriptions);

  const { handleFile } = replace;
  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files[0];
    if (file) handleFile(file);
  }, [handleFile]);

  const libraryPicker = <ClubMapPicker library={replace.library} />;

  // Determine which control IDs belong to the highlighted course(s)
  const courseControlIds = useMemo(() => {
    if (effectiveCourseNames.size === 0 || !courses.data) return new Set<string>();
    const ids = new Set<string>();
    for (const course of courses.data) {
      if (effectiveCourseNames.has(course.name)) {
        for (const id of course.controls.split(";").filter(Boolean)) ids.add(id);
      }
    }
    return ids;
  }, [effectiveCourseNames, courses.data]);

  // Effective filter mode
  const filterMode = externalFilterMode ?? (
    effectiveCourseNames.size > 0 ? "course" :
      effectiveControlIds.size > 0 ? "single-control" :
        "all"
  );

  // Build control overlays from DB data
  const controlOverlays: ControlOverlay[] = useMemo(() => {
    if (!controlCoords.data) return [];
    return controlCoords.data.map((c) => {
      const id = String(c.id);
      const isHighlighted = effectiveControlIds.has(c.id);

      // Determine visibility based on filter mode and toggle
      let visible = true;
      // Crossing and map-issue points are never items: the course layer decides when they draw (course-layer.md §10.3).
      const mark = c.kind === "crossing_point" || c.kind === "map_issue";
      if (onlyControlIds && !mark) {
        visible = onlyControlIds.has(c.id);
      } else if (showOnlyRelevant && !mark) {
        if (filterMode === "course" && courseControlIds.size > 0) {
          visible = courseControlIds.has(id) || c.status === 4 || c.status === 5;
          // Extra punch controls are not in the course but should still be visible
          if (!visible && punchStatusByCode?.[c.code] === "extra") visible = true;
        } else if (filterMode === "single-control" && effectiveControlIds.size > 0) {
          // Keep start/finish visible so the map still has useful anchor points
          // when the user is just inspecting a handful of regular controls.
          visible = effectiveControlIds.has(c.id) || c.status === 4 || c.status === 5;
        }
      }

      // Completion data for this control
      let completionPct: number | undefined;
      if (showCompletion && completionStatus.data) {
        const cs = completionStatus.data.find((s) => s.controlId === c.id);
        if (cs && cs.total > 0) {
          completionPct = cs.passed / cs.total;
        }
      }

      return {
        id,
        code: c.code,
        ...(c.name ? { name: c.name } : {}),
        x: c.mapX,
        y: c.mapY,
        lat: c.lat,
        lng: c.lng,
        type: overlayType(c),
        ...(c.kind === "map_exchange" ? { exchange: true } : {}),
        highlight: isHighlighted,
        visible,
        completionPct,
        punchStatus: punchStatusByCode?.[c.code],
        description: c.description,
        circleGaps: c.circleGaps,
      };
    });
  }, [controlCoords.data, effectiveControlIds, filterMode, showOnlyRelevant, courseControlIds, showCompletion, completionStatus.data, punchStatusByCode, onlyControlIds]);

  // Build course overlays: each course's own start and finish around its
  // controls, whatever its control count (docs/course-editor.md §6.1, P5).
  const courseOverlays: CourseOverlay[] = useMemo(() => {
    if (!courses.data || !controlCoords.data) return [];
    const coords = controlCoords.data;

    return courses.data.map((c) => {
      const controlIds = courseOverlayIds(c, coords);

      return {
        name: c.name,
        controls: controlIds,
        highlight: effectiveCourseNames.has(c.name),
        classNames: classNamesByCourse.get(c.name) ?? [],
        lengthM: c.length,
        climbM: c.climb,
        orderMode: c.orderMode ?? "ordered",
        descriptionInstructions: c.descriptionInstructions ?? null,
        labelOffsets: c.labelOffsets,
        legs: c.legs,
        hiddenNumbers: c.hiddenNumbers,
      };
    });
  }, [courses.data, controlCoords.data, effectiveCourseNames, classNamesByCourse]);

  // Compute the set of control IDs to focus on when selection changes
  const focusControlIds = useMemo(() => {
    // Editor mode: never auto-pan/zoom. The user is actively working on
    // the map, and every sequence edit would otherwise change the focus
    // set and yank the viewport around.
    if (editor) return null;
    // Mispunch focus: zoom to specific control codes
    if (focusControlCodes && focusControlCodes.length > 0 && controlCoords.data) {
      const ids = controlCoords.data
        .filter((c) => focusControlCodes.includes(c.code))
        .map((c) => String(c.id));
      if (ids.length > 0) return ids;
    }
    if (effectiveCourseNames.size > 0 && courseControlIds.size > 0 && controlCoords.data) {
      const ids = Array.from(courseControlIds);
      // Also include start/finish controls (status 4/5) so the bounding box fits the full course
      for (const c of controlCoords.data) {
        if (c.status === 4 || c.status === 5) ids.push(String(c.id));
      }
      return ids;
    }
    if (effectiveControlIds.size > 0) {
      return Array.from(effectiveControlIds, (id) => String(id));
    }
    return null;
  }, [editor, focusControlCodes, controlCoords.data, effectiveCourseNames, courseControlIds, effectiveControlIds]);

  const handleControlClick = useCallback((controlId: string) => {
    const numId = parseInt(controlId, 10);
    if (!isNaN(numId)) onControlClick?.(numId);
  }, [onControlClick]);

  const hasMap = !!mapInfo.data;
  const isLoadingMap = mapInfo.isLoading || (mapInfo.data && mapMetadata.isLoading);
  // A map without a pinned document (its import is running, failed, or
  // never ran) shows the import state, not a viewer: there is nothing to
  // draw (docs/map-rendering.md §5.4).
  const documentHash = mapMetadata.data?.documentHash ?? null;
  const awaitingDocument = hasMap && !isLoadingMap && !documentHash;
  const refetchMapMetadata = mapMetadata.refetch;
  const onDocumentReady = useCallback(() => {
    void refetchMapMetadata();
  }, [refetchMapMetadata]);
  const canFilter = filterMode === "course" || filterMode === "single-control";

  // Fullscreen hooks — MUST be before any early returns to respect hook ordering rules
  const toggleFullscreen = useCallback(() => {
    if (!fullscreenRef.current) return;
    if (!document.fullscreenElement) {
      void requestMapFullscreen(fullscreenRef.current);
    } else {
      document.exitFullscreen().catch(() => { });
    }
  }, []);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  // While the editor is fullscreen, capture Escape via the Keyboard Lock
  // API (Chromium; Oxygen targets Chromium anyway for WebSerial) so a
  // short Esc press reaches the editor's dismissal cascade — phantom →
  // selection → course — instead of instantly dropping out of
  // fullscreen. Holding Esc still exits (browser-enforced escape hatch),
  // and the editor exits programmatically once the cascade is empty.
  // No-op where the API is unavailable. Keyed on *whether* there is an
  // editor, not on the editor object: that object is rebuilt on every
  // editor render (a hover with an armed tool, a selection), and each
  // re-lock makes Chrome show its "press Esc to exit full screen" bubble
  // again (docs/bugfixes/fullscreen-bubble-flicker.md).
  const hasEditor = !!editor;
  useEffect(() => {
    if (!hasEditor || !isFullscreen) return;
    const kb = (
      navigator as Navigator & {
        keyboard?: { lock?: (keys: string[]) => Promise<void>; unlock?: () => void };
      }
    ).keyboard;
    if (!kb?.lock) return;
    void kb.lock(["Escape"]).catch(() => {
      /* unsupported / denied — Esc keeps its default fullscreen-exit */
    });
    return () => kb.unlock?.();
  }, [hasEditor, isFullscreen]);

  // Highlight attribute (intent, not render outcome) — also surfaced on
  // the upload-prompt / loading-state paths so E2E tests can observe the
  // requested highlight regardless of map upload state.
  const dataHighlightCourse =
    highlightedCourseNamesList.length > 0
      ? highlightedCourseNamesList.join(",")
      : "";

  // Unified toolbar — renders on the happy path AND on the upload-prompt /
  // loading paths whenever in pane mode, so the collapse pill is always
  // accessible. Inline-mode call sites keep the legacy condition
  // (render only when the page supplied a toolbar or we're fullscreen).
  const renderToolbar = !hideToolbar && (fillContainer || toolbar || isFullscreen);
  const paneToolbar = renderToolbar ? (
    <div
      data-testid="map-toolbar"
      className="@container/toolbar relative z-10 flex items-center gap-2 sm:gap-3 px-2 sm:px-3 py-1.5 sm:py-2 border-b border-slate-200 flex-shrink-0"
    >
      {fillContainer && !toolbar && (
        <h2 className="text-sm font-semibold text-slate-500 uppercase tracking-wider">
          {t("map")}
        </h2>
      )}
      {toolbar}
      {/* Every toggle here is icon + label from `sm` up and icon-only on
          a phone (ToolbarButton), so the row fits a 390px screen without
          the buttons overlapping each other. The row is the `toolbar`
          container: in the editor the descriptions label also goes when
          the row is short (F29, top-bar-collapse.ts). */}
      <div className="ml-auto flex items-center gap-1 sm:gap-2 shrink-0">
        {/* In editor mode the page drives filtering through `filterMode`
            and renders its own toggle — a second, internal toggle here
            would fight it (two buttons, diverging state). */}
        {canFilter && !editor && (
          <ToolbarButton
            icon={showOnlyRelevant ? <IconEye /> : <IconEyeOff />}
            label={showOnlyRelevant ? t("showAllControls") : t("hideOtherControls")}
            active={showOnlyRelevant}
            onClick={() => setShowOnlyRelevant((v) => !v)}
          />
        )}
        {!hideDescriptions && (highlightedCourseNamesList.length > 0 || descriptionsAllControls) && (
          <ToolbarButton
            testId="map-toggle-descriptions"
            icon={<IconDescriptions />}
            label={showDescriptions ? t("hideDescriptions") : t("descriptions")}
            labelClassName={editor ? TOP_BAR_TIER1_HIDE : ""}
            active={showDescriptions}
            onClick={() => setShowDescriptions((v) => !v)}
          />
        )}
        {onCompletionToggle && (
          <ToolbarButton
            icon={<IconProgress />}
            label={showCompletion ? t("hideProgress") : t("showProgress")}
            active={showCompletion}
            tone="emerald"
            onClick={() => onCompletionToggle(!showCompletion)}
          />
        )}
        <ToolbarButton
          iconOnly
          icon={isFullscreen ? <IconFullscreenExit /> : <IconFullscreenEnter />}
          label={isFullscreen ? t("exitFullscreen") : t("enterFullscreen")}
          onClick={toggleFullscreen}
        />
        {onPaneCollapse && (
          <button
            onClick={onPaneCollapse}
            data-testid="map-pane-collapse"
            title={t("hideMapPaneTitle", { ns: "nav" })}
            className="text-xs p-2 sm:px-2 sm:py-1 rounded-md text-slate-500 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <span className="sr-only">{t("hideMapPane", { ns: "nav" })}</span>
            <svg
              className="w-4 h-4"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M13 5l7 7-7 7M5 5l7 7-7 7"
              />
            </svg>
          </button>
        )}
      </div>
    </div>
  ) : null;

  // Show upload prompt only if we're done loading and there's no map
  if (!hasMap && !isLoadingMap) {
    return (
      <div
        data-testid="map-panel"
        data-instance-id={instanceId}
        data-highlight-course={dataHighlightCourse}
        className={`${effectiveClassName} ${fillContainer ? "h-full flex flex-col" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
      >
        {paneToolbar}
        <div className={fillContainer ? "flex-1 p-4 overflow-auto" : ""}>
          <div
            className={`border-2 border-dashed rounded-xl p-6 text-center transition-colors ${dragOver ? "border-blue-400 bg-blue-50" : "border-slate-200 bg-slate-50"
              }`}
          >
            <svg className="mx-auto w-10 h-10 text-slate-300 mb-2" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 20l-5.447-2.724A1 1 0 013 16.382V5.618a1 1 0 011.447-.894L9 7m0 13l6-3m-6 3V7m6 10l4.553 2.276A1 1 0 0021 18.382V7.618a1 1 0 00-.553-.894L15 4m0 13V4m0 0L9 7" />
            </svg>
            <p className="text-sm text-slate-500 mb-2">{t("dropMapHere")}</p>
            <button
              onClick={replace.openFilePicker}
              className="px-3 py-1.5 text-xs bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors cursor-pointer"
            >
              {t("uploadMap")}
            </button>
            {replace.library.available && (
              <button
                type="button"
                data-testid="use-club-map"
                onClick={() => replace.library.setOpen(true)}
                className="ml-2 px-3 py-1.5 text-xs border border-blue-200 text-blue-700 rounded-lg hover:bg-blue-50 transition-colors cursor-pointer"
              >
                {tl("fromClubLibrary")}
              </button>
            )}
            <input {...replace.fileInput} />
            {replace.uploading && (
              <div className="mt-2 text-xs text-blue-600">{t("uploading")}</div>
            )}
            {replace.error && (
              <div className="mt-2 text-xs text-red-600">{replace.error}</div>
            )}
          </div>
        </div>
        {libraryPicker}
      </div>
    );
  }

  // Loading state
  if (isLoadingMap) {
    return (
      <div
        data-testid="map-panel"
        data-instance-id={instanceId}
        data-highlight-course={dataHighlightCourse}
        className={`${effectiveClassName} ${fillContainer ? "h-full flex flex-col" : ""}`}
      >
        {paneToolbar}
        <div
          className={`flex items-center justify-center bg-slate-50 rounded-lg border border-slate-200 ${fillContainer ? "flex-1" : ""}`}
          style={fillContainer ? undefined : { height: effectiveHeight }}
        >
          <div className="text-center">
            <div className="w-6 h-6 border-2 border-blue-300 border-t-blue-600 rounded-full animate-spin mx-auto mb-2" />
            <p className="text-xs text-slate-400">{t("loadingMap")}</p>
          </div>
        </div>
      </div>
    );
  }

  if (awaitingDocument || !documentHash) {
    return (
      <div
        data-testid="map-panel"
        data-instance-id={instanceId}
        data-highlight-course={dataHighlightCourse}
        className={`${effectiveClassName} ${fillContainer ? "h-full flex flex-col" : ""}`}
      >
        {paneToolbar}
        <MapImportState
          className={fillContainer ? "flex-1" : ""}
          style={fillContainer ? undefined : { height: effectiveHeight }}
          onDocumentReady={onDocumentReady}
        />
      </div>
    );
  }

  return (
    <div
      ref={fullscreenRef}
      data-testid="map-panel"
      data-instance-id={instanceId}
      data-highlight-course={dataHighlightCourse}
      className={`${effectiveClassName} ${
        fillContainer || isFullscreen ? "bg-white flex flex-col" : ""
      } ${fillContainer ? "h-full" : ""}`}
    >
      {paneToolbar}

      {/* Map viewer + floating overlays. The wrapper keeps the viewer's
          own flex sizing intact and gives absolutely positioned overlays
          (e.g. the editor's course selector) a containing block that
          follows the map into fullscreen. */}
      <div className={isFullscreen || fillContainer ? "flex min-h-0 flex-1 basis-0" : ""}>
      {/* Always the row's first child, shown or not, so the map keeps its place in the tree (no remount). */}
      {isFullscreen || fillContainer ? leftPanel ?? null : null}
      <div
        className={`relative ${isFullscreen || fillContainer ? "flex flex-col min-h-0 min-w-0" : ""}`}
        style={{ flex: isFullscreen || fillContainer ? "1 1 0" : undefined }}
      >
        <MapViewer
          key={`${nameId ?? "current"}:${mapMetadata.data?.uploadedAt ?? "loading"}:${documentHash}`}
          northOffset={mapMetadata.data?.northOffset}
          cutRotationDeg={mapMetadata.data?.cutRotationDeg}
          documentHash={documentHash}
          mapBudget={mapMetadata.data?.clubMapVersionId ? "club" : "event"}
          rotationCorrection={mapMetadata.data?.rotationCorrection}
          patchVersion={mapMetadata.data?.patchVersion}
          controls={controlOverlays}
          courses={courseOverlays}
          courseObjects={courseObjectsInView}
          autoCuts={overprintCuts.data?.enabled !== false}
          overprint={overprint.data?.overprint}
          highlightControlId={highlightControlId ? String(highlightControlId) : undefined}
          highlightCourseName={highlightCourseName}
          onControlClick={handleControlClick}
          className="w-full"
          style={{
            height: isFullscreen || fillContainer ? undefined : effectiveHeight,
            flex: isFullscreen || fillContainer ? "1 1 0" : undefined,
            ...inlineHeightStyle,
          }}
          initialFitControls={fitToControls}
          focusControlIds={focusControlIds}
          showDescriptions={showDescriptions && !hideDescriptions}
          descriptionsAllControls={descriptionsAllControls}
          allControlsTitle={descriptionsAllControls ? t("allControls") : undefined}
          eventName={eventName}
          onToggleFullscreen={toggleFullscreen}
          isFullscreen={isFullscreen}
          hideControls={false}
          gpsRoutes={gpsRoutes}
          editor={editor}
          terrain={mapMetadata.data?.terrain ?? null}
          allow3d={allow3d}
          onTerrainFetched={refetchMapMetadata}
        />
        {mapOverlay && (
          // Spans the map's full height so a tall overlay (the editor's
          // course panel) can scroll internally instead of overflowing;
          // pointer events pass through everywhere the overlay isn't.
          // z-[8] keeps it under the editor's context menus (zIndex 9).
          <div className={`absolute ${mapOverlayLayout === "fill" ? "inset-0" : "top-3 left-3 bottom-3 flex flex-col items-start"} z-[8] pointer-events-none`}>
            {mapOverlay}
          </div>
        )}
      </div>
      {isFullscreen || fillContainer ? rightPanel ?? null : null}
      </div>

      {bottomPanel}

      {/* The drop zone's upload feedback, still showing once its map is in (the map-info dialog shows its own). */}
      {replace.uploading && (
        <div className="mt-1 text-xs text-blue-600">{t("uploadingNewMap")}</div>
      )}
      {replace.error && (
        <div className="mt-1 text-xs text-red-600">{replace.error}</div>
      )}
      {replace.notice && (
        <div
          data-testid="map-upload-notice"
          className="mt-1 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-xs text-amber-800"
        >
          <span className="flex-1">{replace.notice}</span>
          <button
            type="button"
            className="cursor-pointer text-amber-700 hover:text-amber-900"
            aria-label={tl("cancel")}
            onClick={replace.dismissNotice}
          >
            ×
          </button>
        </div>
      )}
      {libraryPicker}
      {fullscreenOverlay}
    </div>
  );
}

/**
 * Default-equality `memo`. The public prop surface is mostly primitives,
 * plus a few arrays/records and React callbacks/nodes (`toolbar`,
 * `onControlClick`, `onCompletionToggle`). Callers that pass those must
 * stabilize them via `useCallback` / `useMemo`, or `memo` won't help —
 * `CompetitionDashboard` is the only current caller in that boat, and is
 * updated alongside this change.
 */
function MapPanelGate(props: MapPanelPublicProps) {
  // Before the course release a user without an explicit course grant gets
  // no course layout at all (docs/system/authentication.md "Course release"):
  // show a notice instead of firing queries that would be refused.
  const hidden = useCoursesHidden();
  if (hidden) {
    return (
      <div className={props.className ?? ""}>
        <CoursesHiddenNotice style={props.fillContainer ? undefined : { height: props.height ?? "600px" }} />
      </div>
    );
  }
  return <MapPanelImpl {...props} />;
}

export const MapPanel = memo(MapPanelGate);
