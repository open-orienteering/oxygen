import { useEffect, useRef, useState, useCallback, useMemo, lazy, Suspense, type ReactNode } from "react";
import {
  useParams,
  useNavigate,
  useLocation,
  Routes,
  Route,
  Navigate,
  Link,
} from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { ensureEventCache } from "../lib/offline/persister";
import { usePageVisible } from "../hooks/usePageVisible";
import { isNetworkClassError } from "../lib/session-recovery";
import { canAutoSignIn, signInOrReload, startSignIn } from "../lib/sign-in-navigation";
import { probeSession } from "../lib/session-probe";
import { getActiveBaseUrl } from "../lib/node-discovery";
import { retryDelayMs } from "../lib/backoff";
import { decideShellEntry, shellIsOpen, shellRetries, type SelectState } from "../lib/shell-entry";
import { trpc } from "../lib/trpc";
import { retiredPageHref } from "../lib/editor/layout-href";
import { LanguageSelector } from "../components/LanguageSelector";
import { UserChip } from "../components/UserChip";
import { ForbiddenPane } from "../components/ForbiddenPane";
import { CapabilitiesProvider, useCapabilities } from "../context/CapabilitiesContext";
import { CoursesEmbargoPane } from "../components/CoursesEmbargoPane";
import type { Capability } from "@oxygen/shared";
import { useDeviceManager } from "../context/DeviceManager";
import { usePrinter } from "../context/PrinterContext";
import { fetchLogoRaster } from "../lib/receipt-printer/index.js";
import { PrinterSettingsDialog } from "../components/PrinterSettingsDialog";
import { getClubLogoUrl } from "../lib/club-logo";
import { CardNotification } from "../components/CardNotification";
import { RecentCards } from "../components/RecentCards";
import { RegistrationDialogProvider } from "../context/RegistrationDialogContext";
import { RegistrationDialog } from "../components/RegistrationDialog";
import { DbLoadIndicator } from "../components/DbLoadIndicator";
import { useExternalChanges } from "../hooks/useExternalChanges";
import { SyncStatusIndicator } from "../components/SyncStatusIndicator";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { LeaseBadge } from "../components/VenueLease";
import { ClockSkewBanner } from "../components/ClockSkewBanner";
import { RestoredBanner } from "../components/RestoredBanner";
import { useProjectionSync } from "../hooks/useProjectionSync";
import { useOfflineProjectionEnabled } from "../lib/feature-flags";
import { usePerformanceSensitive } from "../lib/performance-mode";
import { useIsWideViewport } from "../components/map-pane-shared";
import { useMapPanelProps } from "../lib/map-props-store";
import { MapPanel } from "../components/MapPanel";
import { MapPane } from "../components/MapPane";
import { useLocalStorage } from "../hooks/useLocalStorage";
import {
  ALL_TABS,
  computeTabLayout,
  shouldShowProgressiveHint,
  type ShellTabId,
} from "../lib/shell-tabs";

// Lazy-loaded page components — each becomes a separate chunk
const CompetitionDashboard = lazy(() => import("./CompetitionDashboard").then(m => ({ default: m.CompetitionDashboard })));
const RunnerManagement = lazy(() => import("./RunnerManagement").then(m => ({ default: m.RunnerManagement })));
const StartListPage = lazy(() => import("./StartListPage").then(m => ({ default: m.StartListPage })));
const ResultsPage = lazy(() => import("./ResultsPage").then(m => ({ default: m.ResultsPage })));
const StartStation = lazy(() => import("./StartStation").then(m => ({ default: m.StartStation })));
const FinishStation = lazy(() => import("./FinishStation").then(m => ({ default: m.FinishStation })));
const CardReadout = lazy(() => import("./CardReadout").then(m => ({ default: m.CardReadout })));
const ControlsPage = lazy(() => import("./ControlsPage").then(m => ({ default: m.ControlsPage })));
const CoursesPage = lazy(() => import("./CoursesPage").then(m => ({ default: m.CoursesPage })));
const EventMapReviewPage = lazy(() => import("./MapReviewPage").then(m => ({ default: m.EventMapReviewPage })));
const CourseEditorRoute = lazy(() => import("./editor/CourseEditorRoute").then(m => ({ default: m.CourseEditorRoute })));
const ClassesPage = lazy(() => import("./ClassesPage").then(m => ({ default: m.ClassesPage })));
const ClubsPage = lazy(() => import("./ClubsPage").then(m => ({ default: m.ClubsPage })));
const CardsPage = lazy(() => import("./CardsPage").then(m => ({ default: m.CardsPage })));
const EventPage = lazy(() => import("./EventPage").then(m => ({ default: m.EventPage })));
const TestLabPage = lazy(() => import("./TestLabPage").then(m => ({ default: m.TestLabPage })));
const BackupPunchesPage = lazy(() => import("./BackupPunchesPage").then(m => ({ default: m.BackupPunchesPage })));
const TracksPage = lazy(() => import("./TracksPage").then(m => ({ default: m.TracksPage })));
const RegistrationTrendsPage = lazy(() => import("./RegistrationTrendsPage").then(m => ({ default: m.RegistrationTrendsPage })));

type Tab = ShellTabId;

/** An old `/maps` or `/map-templates` link (E-pages): to the Courses page or Layout mode, its query kept. */
function RetiredPageRedirect({ page }: { page: "maps" | "map-templates" }) {
  const { nameId = "" } = useParams<{ nameId: string }>();
  const { search } = useLocation();
  return <Navigate to={retiredPageHref(nameId, page, search)} replace />;
}

const tabLabelKeys = {
  "dashboard": "dashboard",
  "runners": "runners",
  "startlist": "startList",
  "results": "results",
  "classes": "classes",
  "courses": "courses",
  "course-editor": "courseEditor",
  "controls": "controls",
  "cards": "cards",
  "event": "event",
  "clubs": "clubs",
  "start-station": "startStation",
  "finish-station": "finishStation",
  "card-readout": "cardReadout",
  "backup-punches": "backupPunches",
  "test-lab": "testLab",
  "tracks": "tracks",
  "registration-trends": "trends",
} as const satisfies Record<Tab, string>;

export function CompetitionShell() {
  return (
    <CapabilitiesProvider>
      <CompetitionShellInner />
    </CapabilitiesProvider>
  );
}

function CompetitionShellInner() {
  const { nameId } = useParams<{ nameId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useTranslation("nav");
  const { capabilities } = useCapabilities();

  // Determine active tab from current URL path
  const pathAfterNameId = location.pathname.split(`/${nameId}/`)[1] ?? "";
  const firstSegment = pathAfterNameId.split("/")[0] || "";
  const activeTab: Tab =
    ALL_TABS.find((t) => t.path === firstSegment)?.id ?? "dashboard";

  // Auto-select the competition on mount / nameId change
  const [competitionName, setCompetitionName] = useState<string>("");
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showPrinterSettings, setShowPrinterSettings] = useState(false);

  // Poll the event counter for external writes (other Oxygen nodes) and auto-invalidate
  // caches. Hosted in a sibling component so the query subscription's
  // re-renders never cascade into the routed page tree.
  const utils = trpc.useUtils();
  const queryClient = useQueryClient();
  const { setCompetitionNameId, getKioskChannel } = useDeviceManager();
  const { print: printerPrint } = usePrinter();
  // Keep the offline Dexie snapshot cache warm when the flag is on.
  useProjectionSync(nameId ?? "", useOfflineProjectionEnabled());
  // Opening the event (WEB-03, lib/shell-entry.ts): from the cached
  // dashboard at once when there is one, confirmed by `competition.select`
  // in the background. `networkMode: "always"`: after an `offline` event a
  // paused mutation never settles, and the shell must decide either way.
  const selectMutation = trpc.competition.select.useMutation({ networkMode: "always" });
  const [selectState, setSelectState] = useState<SelectState>({ status: "pending" });
  const [cachedName, setCachedName] = useState<string | null>(null);
  const [failures, setFailures] = useState(0);
  /** Bumped per event and per attempt: a late answer for an earlier one is ignored. */
  const selectGen = useRef(0);
  const nameIdRef = useRef(nameId);
  nameIdRef.current = nameId;
  const sessionProbed = useRef(false);
  const entry = decideShellEntry({ cachedName, select: selectState, failedBefore: failures > 0 });
  const ready = shellIsOpen(entry);
  /** The last failure of this event's select, kept while a retry is in flight. */
  const [lastSelectError, setLastSelectError] = useState<unknown>(null);
  const selectError = lastSelectError as { message?: string } | null;

  const runSelect = useCallback(
    (id: string) => {
      const gen = ++selectGen.current;
      const startedAt = Date.now();
      setSelectState({ status: "pending" });
      selectMutation.mutateAsync({ nameId: id }).then(
        (data) => {
          if (gen !== selectGen.current || nameIdRef.current !== id) return;
          setCompetitionName(data.name);
          setSelectState({ status: "success" });
          setLastSelectError(null);
          setFailures(0);
          // Whatever the cache showed and nothing has fetched since this
          // attempt started: fetch it fresh now (queries the open page
          // already refetched are left alone).
          void queryClient.invalidateQueries({
            predicate: (q) => Array.isArray(q.queryKey[0]) && q.state.dataUpdatedAt < startedAt,
          });
        },
        (error: unknown) => {
          if (gen !== selectGen.current || nameIdRef.current !== id) return;
          setSelectState({ status: "error", error });
          setLastSelectError(error);
          setFailures((n) => n + 1);
          // An expired IAP session looks like no network. Ask once per
          // event; only a page with nothing open reloads by itself.
          if (isNetworkClassError(error) && !sessionProbed.current) {
            sessionProbed.current = true;
            void probeSession(fetch, getActiveBaseUrl()).then((result) => {
              if (result !== "expired" || nameIdRef.current !== id) return;
              if (!cachedNameRef.current && canAutoSignIn({ pathname: window.location.pathname, activeBaseUrl: getActiveBaseUrl() })) {
                startSignIn();
              }
            });
          }
        },
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queryClient],
  );
  const cachedNameRef = useRef<string | null>(null);
  cachedNameRef.current = cachedName;

  // Retry while the server cannot be reached: backoff, and at once when the
  // browser says it is online again or the page becomes visible.
  const pageVisible = usePageVisible();
  const retrying = shellRetries(entry) && selectState.status === "error";
  useEffect(() => {
    if (!retrying || !nameId) return;
    const retry = () => runSelect(nameId);
    const timer = window.setTimeout(retry, retryDelayMs(failures - 1));
    window.addEventListener("online", retry);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("online", retry);
    };
  }, [retrying, failures, nameId, runSelect]);
  const wasVisible = useRef(pageVisible);
  useEffect(() => {
    const becameVisible = pageVisible && !wasVisible.current;
    wasVisible.current = pageVisible;
    if (becameVisible && retrying && nameId) runSelect(nameId);
  }, [pageVisible]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fetch dashboard data for counts and organizer logo
  const dashboard = trpc.competition.dashboard.useQuery(undefined, {
    enabled: ready,
    staleTime: 30_000,
  });
  const regConfig = trpc.competition.getRegistrationConfig.useQuery(undefined, {
    enabled: ready,
    staleTime: 60_000,
  });

  const counts: Record<string, number> = {
    runners: dashboard.data?.totalRunners ?? 0,
    clubs: dashboard.data?.totalClubs ?? 0,
    classes: dashboard.data?.classes.length ?? 0,
    courses: dashboard.data?.totalCourses ?? 0,
    controls: dashboard.data?.totalControls ?? 0,
    startlist: dashboard.data?.statusCounts?.startListCount ?? 0,
    results: dashboard.data?.statusCounts?.resultCount ?? 0,
  };

  const { primary: primaryTabs, overflow: overflowTabs } = useMemo(
    () =>
      computeTabLayout(
        dashboard.data?.contentSignals ?? null,
        capabilities,
        dashboard.data?.event.isTestEvent ?? false,
      ),
    [dashboard.data?.contentSignals, capabilities, dashboard.data?.event.isTestEvent],
  );
  const activeIsOverflow = overflowTabs.some((tab) => tab.id === activeTab);
  const showProgressiveHint = shouldShowProgressiveHint(overflowTabs);

  useEffect(() => {
    let cancelled = false;
    if (nameId) {
      selectGen.current++;
      sessionProbed.current = false;
      setSelectState({ status: "pending" });
      setCachedName(null);
      setLastSelectError(null);
      setFailures(0);
      setCompetitionNameId(nameId);
      void (async () => {
        // The persisted cache belongs to one event (MC-04): flush the old
        // event's data, drop it from memory and load this event's. This also
        // replaces the per-query resets that used to cover the map data. It
        // runs offline too: an event never opened on this device then starts
        // empty instead of showing the previous event's runners.
        await ensureEventCache(queryClient, nameId);
        if (cancelled) return;
        // After the swap the cache is this event's, so its dashboard name
        // can open the shell before the server answers.
        const name = utils.competition.dashboard.getData()?.competition?.name ?? null;
        if (name) {
          setCachedName(name);
          setCompetitionName(name);
        }
        runSelect(nameId);
      })();
    }
    return () => {
      cancelled = true;
      setCompetitionNameId(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nameId]);

  // Forward kiosk print requests to the local printer.
  // The kiosk only sends a runnerId; the admin shell fetches the full receipt
  // data itself (logo, QR, custom message) so the receipt is always complete.
  const dashboardRef = useRef(dashboard.data);
  const regConfigRef = useRef(regConfig.data);
  useEffect(() => { dashboardRef.current = dashboard.data; }, [dashboard.data]);
  useEffect(() => { regConfigRef.current = regConfig.data; }, [regConfig.data]);

  useEffect(() => {
    const channel = getKioskChannel();
    if (!channel) return;
    return channel.subscribe((msg) => {
      if (msg.type !== "kiosk-print-receipt") return;
      const { runnerId } = msg;
      const competitionInfo = dashboardRef.current?.competition;
      const eventorId = dashboardRef.current?.organizer?.eventorId;
      const finishMsg = regConfigRef.current?.finishReceiptMessage;
      utils.race.finishReceipt.fetch({ runnerId }).then(async (result) => {
        if (!result) return;
        const logoRaster = eventorId
          ? await fetchLogoRaster(getClubLogoUrl(eventorId), 250).catch(() => null)
          : null;
        return printerPrint({
          competitionName: competitionInfo?.name ?? "",
          competitionDate: competitionInfo?.date ?? undefined,
          runner: {
            name: result.runner.name,
            clubName: result.runner.clubName,
            className: result.runner.className,
            startNo: result.runner.startNo,
            cardNo: result.runner.cardNo,
          },
          timing: result.timing,
          splits: result.controls.map((c) => ({
            controlIndex: c.controlIndex,
            controlCode: c.controlCode,
            splitTime: c.splitTime,
            cumTime: c.cumTime,
            status: c.status,
            punchTime: c.punchTime,
            legLength: c.legLength,
          })),
          finish: result.finish,
          course: result.course ? { name: result.course.name, length: result.course.length } : null,
          position: result.position,
          siac: result.siac,
          classResults: result.classResults,
          logoRaster,
          qrUrl: competitionInfo?.eventorEventId
            ? `https://eventor.orientering.se/Events/Show/${competitionInfo.eventorEventId}`
            : "https://open-orienteering.org",
          customMessage: finishMsg || undefined,
        });
      }).catch(() => {});
    });
  }, [getKioskChannel, printerPrint, utils]);

  // ─── Two-pane (wide-screen) layout state ──────────────────
  // All of these hooks must be declared before the early returns below to
  // keep the hook count stable across renders.
  const isWide = useIsWideViewport();
  const [paneCollapsed, setPaneCollapsed] = useLocalStorage(
    "oxygen.mapPane.collapsed",
    false,
  );
  const [paneWidth, setPaneWidth] = useLocalStorage(
    "oxygen.mapPane.width",
    900,
  );

  // Visible width of the pane (clamped to a sane range against the
  // current viewport). The CSS variable is mirrored from this on every
  // render so external tweaks (e.g. resize handle's imperative DOM
  // writes) eventually converge with React state. The upper clamp is
  // viewport-relative so the user can grow the pane as much as their
  // monitor allows while still leaving the content column readable;
  // matches the bound in MapPane's drag handler.
  const MIN_PANE_WIDTH = 600;
  const MIN_CONTENT_WIDTH = 480;
  const viewportWidth =
    typeof window === "undefined" ? 1920 : window.innerWidth;
  const paneUpperBound = Math.max(
    MIN_PANE_WIDTH,
    viewportWidth - MIN_CONTENT_WIDTH,
  );
  const clampedPaneWidth = Math.max(
    MIN_PANE_WIDTH,
    Math.min(paneUpperBound, paneWidth),
  );
  const wideContainer = isWide && !paneCollapsed;

  if (entry === "not-found" || entry === "refused") {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="text-center">
          <div className="text-red-500 text-lg font-medium mb-2">
            {entry === "not-found" ? t("competitionNotFound") : t("connectionError")}
          </div>
          <p className="text-slate-500 text-sm mb-4">
            {t("couldNotConnect", { nameId })}
          </p>
          {entry === "refused" && selectError?.message ? (
            <p className="text-xs text-slate-400 mb-4 max-w-md mx-auto break-words">
              {selectError.message}
            </p>
          ) : null}
          <button
            onClick={() => navigate("/")}
            className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors cursor-pointer"
          >
            {t("backToCompetitionList")}
          </button>
        </div>
      </div>
    );
  }

  if (entry === "unreachable") {
    // No cache for this event and no server: retry by itself, never a dead end.
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4" data-testid="shell-unreachable">
        <div className="text-center max-w-md">
          <div className="text-slate-700 text-lg font-medium mb-2">
            {isNetworkClassError(selectError) ? t("serverUnreachable") : t("connectionError")}
          </div>
          <p className="text-slate-500 text-sm mb-2" data-testid="session-reconnecting">
            {t("reconnectingSession")}
          </p>
          <p className="text-slate-400 text-xs mb-4">{t("serverUnreachableHint")}</p>
          {selectError?.message ? (
            <p className="text-xs text-slate-400 mb-4 break-words">{selectError.message}</p>
          ) : null}
          <div className="flex items-center justify-center gap-2">
            <button
              type="button"
              data-testid="shell-retry"
              onClick={() => nameId && runSelect(nameId)}
              disabled={selectState.status === "pending"}
              className="px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-60 transition-colors cursor-pointer"
            >
              {t("retry", { ns: "common" })}
            </button>
            <button
              type="button"
              data-testid="session-reload"
              onClick={() => void signInOrReload(() => probeSession(fetch, getActiveBaseUrl()))}
              className="px-4 py-2 text-sm bg-white border border-slate-300 text-slate-700 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
            >
              {t("reloadToSignIn")}
            </button>
            <button
              type="button"
              onClick={() => navigate("/")}
              className="px-4 py-2 text-sm text-slate-600 hover:text-slate-800 cursor-pointer"
            >
              {t("backToCompetitionList")}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!ready) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="text-center">
          <div className="inline-block w-8 h-8 border-4 border-blue-200 border-t-blue-600 rounded-full animate-spin" />
          <p className="text-slate-500 mt-4" data-testid="session-loading">
            {t("loadingCompetition")}
          </p>
        </div>
      </div>
    );
  }

  // The course editor fills the window at every width (course-editor.md §2,
  // F28): its route gets the wide container's header and padding, not
  // `max-w-7xl`, even below the 2200 px two-pane breakpoint.
  const editorRoute = activeTab === "course-editor";
  const headerInnerClass = wideContainer || editorRoute
    ? "px-4 sm:px-6 lg:px-8 w-full"
    : "max-w-7xl mx-auto px-4 sm:px-6 lg:px-8";

  return (
    <div className="min-h-screen bg-slate-50" data-connection={entry === "cached" ? "cached" : "live"}>
      <ExternalChangesProbe enabled={entry !== "cached"} />
      <ClockSkewBanner />
      <RestoredBanner key={nameId} />
      {/* Header. z-40 (not z-10) because the overflow menus inside it are
          z-30 within *this* stacking context — a sibling context at the
          same z-10, like the MapPanel toolbar, would otherwise paint its
          buttons straight through an open menu. Full-screen modals are
          z-50 and still win. On narrow viewports only the tab row stays
          sticky so the event name row can scroll away. */}
      <header className="relative z-50 bg-white border-b border-slate-200 sm:sticky sm:top-0 sm:z-40">
        <div className={headerInnerClass} data-testid="shell-header-inner">
          <div className="relative flex items-center justify-between h-14 min-w-0">
            <div className="flex items-center gap-2 sm:gap-3 min-w-0">
              <button
                onClick={() => navigate("/")}
                className="p-2 -ml-2 flex-shrink-0 text-slate-500 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
                title={t("backToCompetitions")}
              >
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                </svg>
              </button>
              <Link
                to={`/${nameId}/event`}
                data-testid="event-header-link"
                aria-label={t("event")}
                className="flex items-center gap-2 min-w-0 max-w-[9rem] sm:max-w-none rounded-md hover:bg-slate-50 transition-colors"
                title={t("event")}
              >
                <h1 className="text-sm sm:text-lg font-semibold text-slate-800 sm:text-slate-900 leading-tight truncate">
                  {competitionName}
                </h1>
                {dashboard.data?.event.isTestEvent && (
                  <span
                    data-testid="test-event-badge"
                    className="flex-shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] sm:text-xs font-medium text-amber-800"
                  >
                    {t("testEventBadge", { ns: "common" })}
                  </span>
                )}
              </Link>
            </div>
            <div className="absolute right-0 sm:static flex items-center gap-0.5 sm:gap-2 flex-shrink-0 p-1 sm:p-0 bg-white rounded-l-lg sm:rounded-none shadow-[-8px_0_10px_4px_rgba(255,255,255,0.98)] sm:shadow-none">
              {isWide && paneCollapsed && (
                <ShellHeaderMapPaneButton
                  onShow={() => setPaneCollapsed(false)}
                />
              )}
              <div className="hidden sm:block"><UserChip /></div>
              <div className="hidden sm:block"><LeaseBadge /></div>
              <ReaderStatusIndicator />
              <PrinterStatusIndicator />
              <KioskLauncher nameId={nameId ?? ""} />
              <StartScreenLauncher nameId={nameId ?? ""} />
              <DbLoadIndicator enabled={entry !== "cached"} />
              {entry === "cached" && (
                <span
                  data-testid="shell-cached-mode"
                  title={t("serverUnreachableHint")}
                  className="hidden sm:inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-800 whitespace-nowrap"
                >
                  {t("cachedMode")}
                </span>
              )}
              <SyncStatusIndicator competitionId={nameId} />
            </div>
          </div>

          {/* Tabs — sticky on narrow viewports so navigation stays reachable */}
          <div className="flex items-center justify-between border-b border-slate-200 sticky top-0 z-40 bg-white sm:static sm:z-auto">
            <nav className="-mb-px flex flex-1 gap-1 overflow-x-auto min-w-0" aria-label="Tabs" style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}>
              {primaryTabs.map((tab) => {
                const path = tab.path ? `/${nameId}/${tab.path}` : `/${nameId}`;
                return (
                  <Link
                    key={tab.id}
                    to={path}
                    className={`px-3 py-2.5 text-sm font-medium border-b-2 transition-colors cursor-pointer whitespace-nowrap ${activeTab === tab.id
                      ? "border-blue-600 text-blue-600"
                      : "border-transparent text-slate-500 hover:text-slate-700 hover:border-slate-300"
                      }`}
                  >
                    {t(tabLabelKeys[tab.id])}
                    {tab.countKey && counts[tab.countKey] > 0 && (
                      <span aria-hidden="true" className={`ml-1 text-xs ${activeTab === tab.id ? "text-blue-400" : "text-slate-400"
                        }`}>
                        {counts[tab.countKey]}
                      </span>
                    )}
                  </Link>
                );
              })}
            </nav>

            {/* Active overflow tab — promoted into the top bar so the user can see
                what page they're on. Disappears as soon as activeTab is no longer overflow. */}
            {(() => {
              const activeOverflow = overflowTabs.find((tt) => tt.id === activeTab);
              if (!activeOverflow) return null;
              const path = activeOverflow.path
                ? `/${nameId}/${activeOverflow.path}`
                : `/${nameId}`;
              return (
                <div className="flex-shrink-0 -mb-px">
                  <Link
                    to={path}
                    data-testid={`active-overflow-tab-${activeOverflow.id}`}
                    className="px-3 py-2.5 text-sm font-medium border-b-2 border-blue-600 text-blue-600 whitespace-nowrap inline-flex items-center"
                  >
                    {t(tabLabelKeys[activeOverflow.id])}
                    {activeOverflow.countKey && counts[activeOverflow.countKey] > 0 && (
                      <span aria-hidden="true" className="ml-1 text-xs text-blue-400">
                        {counts[activeOverflow.countKey]}
                      </span>
                    )}
                  </Link>
                </div>
              );
            })()}

            {/* More Menu Dropdown - Outside scrollable area to prevent clipping */}
            <div className="flex-shrink-0 border-l border-slate-200 ml-2">
              <div className="relative -mb-px">
                <button
                  onClick={() => setShowMoreMenu(!showMoreMenu)}
                  data-testid="more-menu-button"
                  className={`px-3 py-2.5 text-sm font-medium border-b-2 transition-colors cursor-pointer whitespace-nowrap flex items-center gap-1 leading-none ${activeIsOverflow
                    ? "border-blue-600 text-blue-600"
                    : "border-transparent text-slate-500 hover:text-slate-700 hover:border-slate-300"
                    }`}
                >
                  {t("more")}
                  <svg className={`w-4 h-4 transition-transform ${showMoreMenu ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                  </svg>
                </button>

                {showMoreMenu && (
                  <>
                    <div
                      className="fixed inset-0 z-20"
                      onClick={() => setShowMoreMenu(false)}
                    />
                    <div
                      data-testid="more-menu-content"
                      className="absolute right-0 top-full mt-1 z-30 bg-white border border-slate-200 rounded-lg shadow-lg py-1 min-w-[200px]"
                    >
                      {showProgressiveHint && (
                        <p
                          data-testid="progressive-hint"
                          className="px-4 py-2 text-xs text-slate-400 leading-snug"
                        >
                          {t("progressiveHint")}
                        </p>
                      )}
                      {overflowTabs.map((tab) => {
                        const path = tab.path ? `/${nameId}/${tab.path}` : `/${nameId}`;
                        return (
                          <Link
                            key={tab.id}
                            to={path}
                            onClick={() => setShowMoreMenu(false)}
                            className={`w-full text-left px-4 py-2 text-sm transition-colors cursor-pointer flex items-center justify-between ${activeTab === tab.id
                              ? "bg-blue-50 text-blue-700 font-semibold"
                              : "text-slate-700 hover:bg-slate-50"
                              }`}
                          >
                            <span className="flex items-center gap-2">
                              {tab.group === "race" && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />}
                              {tab.group === "dev" && <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />}
                              {t(tabLabelKeys[tab.id])}
                            </span>
                            {tab.countKey && counts[tab.countKey] > 0 && (
                              <span className="text-xs text-slate-400">
                                {counts[tab.countKey]}
                              </span>
                            )}
                          </Link>
                        );
                      })}
                      <div className="my-1 border-t border-slate-100" />
                      <div className="px-2 py-1">
                        <StartScreenLauncher nameId={nameId ?? ""} onLaunch={() => setShowMoreMenu(false)} />
                      </div>
                      <div className="px-2 py-1">
                        <PrinterSettingsLauncher
                          onLaunch={() => {
                            setShowPrinterSettings(true);
                            setShowMoreMenu(false);
                          }}
                        />
                      </div>
                      <div className="my-1 border-t border-slate-100" />
                      <div className="px-4 py-1.5">
                        <LanguageSelector />
                      </div>
                      <div className="sm:hidden my-1 border-t border-slate-100" />
                      <div className="sm:hidden px-4 py-1.5">
                        <UserChip />
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      </header>

      {/* Global card notification banner */}
      <RegistrationDialogProvider>
        <CardNotification />

        {/* Tab Content via nested routes. PaneContainer owns the wide-screen
            grid layout AND the store subscription that drives pane visibility,
            so a `setMapProps(...)` in any page only re-renders PaneContainer's
            leaf subtree — not the whole route tree. */}
        <PaneContainer
          wideContainer={wideContainer}
          editorRoute={editorRoute}
          clampedPaneWidth={clampedPaneWidth}
          onCollapse={() => setPaneCollapsed(true)}
          onWidthCommit={setPaneWidth}
        >
          {/* WEB-15: a page that throws leaves the header, tabs, card
              notifications and an open registration in place; another tab
              renders again. */}
          <ErrorBoundary resetKey={firstSegment} variant="page">
          <Suspense fallback={<div className="flex justify-center py-12"><div className="w-8 h-8 border-4 border-blue-200 border-t-blue-600 rounded-full animate-spin" /></div>}>
          <Routes>
            <Route index element={<Guarded cap="event.view"><CompetitionDashboard /></Guarded>} />
            <Route path="event" element={<Guarded cap="event.view"><EventPage /></Guarded>} />
            <Route path="runners" element={<Guarded cap="event.view"><RunnerManagement /></Guarded>} />
            <Route path="startlist" element={<Guarded cap="event.view"><StartListPage /></Guarded>} />
            <Route path="results" element={<Guarded cap="results.view"><ResultsPage /></Guarded>} />
            <Route path="classes" element={<Guarded cap="event.view"><ClassesPage /></Guarded>} />
            <Route path="courses" element={<Guarded cap="courses.view"><CoursesPage /></Guarded>} />
            {/* Retired pages (E-pages): the Courses page and Layout mode hold what they did. */}
            <Route path="maps" element={<Guarded cap="courses.view"><RetiredPageRedirect page="maps" /></Guarded>} />
            <Route path="map-templates" element={<Guarded cap="courses.view"><RetiredPageRedirect page="map-templates" /></Guarded>} />
            <Route path="course-editor" element={<Guarded cap="courses.view"><CourseEditorRoute /></Guarded>} />
            <Route path="map-review/:documentHash" element={<Guarded cap="courses.view"><EventMapReviewPage /></Guarded>} />
            <Route path="controls" element={<Guarded cap="courses.view"><ControlsPage /></Guarded>} />
            <Route path="clubs" element={<Guarded cap="event.view"><ClubsPage /></Guarded>} />
            <Route path="cards" element={<Guarded cap="race.operate"><CardsPage /></Guarded>} />
            <Route path="start-station" element={<Guarded cap="race.operate"><StartStation /></Guarded>} />
            <Route path="finish-station" element={<Guarded cap="race.operate"><FinishStation /></Guarded>} />
            <Route path="card-readout" element={<Guarded cap="race.operate"><CardReadout /></Guarded>} />
            <Route path="registration" element={<Navigate to="" replace />} />
            <Route path="backup-punches" element={<Guarded cap="race.operate"><BackupPunchesPage /></Guarded>} />
            <Route path="test-lab" element={<Guarded cap="event.manage"><TestLabPage /></Guarded>} />
            <Route path="tracks" element={<Guarded cap="results.view"><TracksPage /></Guarded>} />
            <Route path="registration-trends" element={<Guarded cap="event.view"><RegistrationTrendsPage /></Guarded>} />
            <Route path="*" element={<Navigate to="" replace />} />
          </Routes>
          </Suspense>
          </ErrorBoundary>
        </PaneContainer>

        {/* Floating recent cards panel */}
        <RecentCards />

        {/* Global registration dialog */}
        <RegistrationDialog />
      </RegistrationDialogProvider>

      {/* Printer settings dialog */}
      <PrinterSettingsDialog
        open={showPrinterSettings}
        onClose={() => setShowPrinterSettings(false)}
      />
    </div>
  );
}

// ─── PaneContainer ──────────────────────────────────────────
//
// Isolates the subscription to `map-props-store` from the shell. Without
// this split, a `setMapProps(...)` from any page would force the shell
// (and therefore `<Routes>` + every sibling) to re-render. PaneContainer
// is the only thing that re-renders on store updates; the route subtree
// it receives as `children` is referentially stable across those updates
// (same JSX element from the shell's last render), so React skips the
// reconciliation.

interface PaneContainerProps {
  wideContainer: boolean;
  /** The course editor's route: `w-full` and `py-3` at every width (F28). */
  editorRoute: boolean;
  clampedPaneWidth: number;
  onCollapse: () => void;
  onWidthCommit: (px: number) => void;
  children: React.ReactNode;
}

function PaneContainer({
  wideContainer,
  editorRoute,
  clampedPaneWidth,
  onCollapse,
  onWidthCommit,
  children,
}: PaneContainerProps) {
  const mapProps = useMapPanelProps();
  const paneVisible = wideContainer && mapProps != null;

  // The ref + imperative setter mirror what was previously held by the
  // shell: the resize handle writes `--map-pane-width` to this element
  // during drag (no React re-renders), and on pointer-up the committed
  // width gets reflected back into React state via `onWidthCommit`.
  const containerRef = useRef<HTMLDivElement>(null);
  const setLivePaneWidth = useCallback((px: number) => {
    if (containerRef.current) {
      containerRef.current.style.setProperty("--map-pane-width", `${px}px`);
    }
  }, []);

  // The editor's height (EditorPage.tsx) subtracts this `py-3`.
  const containerClass = editorRoute
    ? "px-4 sm:px-6 lg:px-8 py-3 w-full"
    : wideContainer
    ? "px-4 sm:px-6 lg:px-8 py-6 w-full"
    : "max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6";
  const containerStyle: React.CSSProperties = {
    ["--map-pane-width" as never]: `${clampedPaneWidth}px`,
    ...(paneVisible
      ? {
          display: "grid",
          gridTemplateColumns: "minmax(0,1fr) var(--map-pane-width, 900px)",
          gap: "1.5rem",
          alignItems: "start",
        }
      : {}),
  };

  return (
    <div
      ref={containerRef}
      className={containerClass}
      style={containerStyle}
      data-testid="shell-container"
      data-pane-visible={paneVisible ? "true" : "false"}
    >
      <main className="min-w-0">{children}</main>
      {wideContainer && (
        <MapPane
          visible={paneVisible}
          onLiveResize={setLivePaneWidth}
          onWidthCommit={onWidthCommit}
        >
          {/* Persistent MapPanel — mounted once for the wide-screen pane's
              lifetime, regardless of route changes. Pages drive it via
              `useMapState(...)` through `<MapSlot>`. `fillContainer` makes
              MapPanel fill the pane's flex height. The collapse button
              is hosted inside MapPanel's own (now unified) toolbar via
              `onPaneCollapse`, so MapPane itself has no chrome of its
              own — one consistent header across pages. */}
          {mapProps && (
            <MapPanel
              {...mapProps}
              fillContainer
              onPaneCollapse={onCollapse}
            />
          )}
        </MapPane>
      )}
    </div>
  );
}

// ─── Shell Header Map Pane Button ───────────────────────────
//
// Subscribes to the store to know whether *any* page is currently
// driving the pane; if so AND the user has collapsed it, surface the
// "show map" pill in the header. Lives in a leaf component so the
// subscription doesn't re-render the rest of the header.

function ShellHeaderMapPaneButton({ onShow }: { onShow: () => void }) {
  const mapProps = useMapPanelProps();
  if (mapProps == null) return null;
  return <ShowMapPaneButton onShow={onShow} />;
}

// ─── Show Map Pane Button ───────────────────────────────────

function ShowMapPaneButton({ onShow }: { onShow: () => void }) {
  const { t } = useTranslation("nav");
  return (
    <button
      onClick={onShow}
      data-testid="show-map-pane"
      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-500 hover:text-slate-700 hover:bg-slate-100 rounded-full transition-colors cursor-pointer"
      title={t("showMapPaneTitle")}
    >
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
          d="M9 20l-5.447-2.724A1 1 0 013 16.382V5.618a1 1 0 011.447-.894L9 7m0 13l6-3m-6 3V7m6 10l4.553 2.276A1 1 0 0021 18.382V7.618a1 1 0 00-.553-.894L15 4m0 13V4m0 0L9 7"
        />
      </svg>
      <span className="hidden sm:inline">{t("showMapPane")}</span>
    </button>
  );
}

// ─── Kiosk Launcher ─────────────────────────────────────────

function KioskLauncher({ nameId }: { nameId: string }) {
  const { t } = useTranslation("nav");
  const { getKioskChannel } = useDeviceManager();
  const [connected, setConnected] = useState(false);
  const performanceSensitive = usePerformanceSensitive();

  useEffect(() => {
    let cancelled = false;

    const checkConnection = async () => {
      const channel = getKioskChannel();
      if (!channel) {
        setConnected(false);
        return;
      }
      const alive = await channel.ping("admin", 1500);
      if (!cancelled) setConnected(alive);
    };

    checkConnection();
    if (performanceSensitive) {
      return () => { cancelled = true; };
    }
    const interval = setInterval(checkConnection, 5000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [getKioskChannel, performanceSensitive]);

  const handleLaunch = useCallback(() => {
    const url = `/${nameId}/kiosk`;
    window.open(url, "oxygen-kiosk", "popup");
  }, [nameId]);

  return (
    <button
      onClick={handleLaunch}
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-full transition-colors cursor-pointer ${connected
        ? "text-emerald-700 bg-emerald-50 hover:bg-emerald-100"
        : "text-slate-500 hover:text-slate-700 hover:bg-slate-100"
        }`}
      title={connected ? t("kioskConnectedTitle") : t("openKioskTitle")}
      data-testid="kiosk-launcher"
    >
      {connected && (
        <span className="w-2 h-2 bg-emerald-500 rounded-full animate-pulse" />
      )}
      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
      </svg>
      <span className="hidden sm:inline">{t("kiosk")}</span>
    </button>
  );
}

// ─── Printer Settings Launcher ──────────────────────────────

function PrinterSettingsLauncher({ onLaunch }: { onLaunch: () => void }) {
  const { t } = useTranslation("devices");
  return (
    <button
      onClick={onLaunch}
      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-500 hover:text-slate-700 hover:bg-slate-100 rounded-full transition-colors cursor-pointer"
      title={t("printerSettingsLauncherTitle")}
      data-testid="printer-settings-launcher"
    >
      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
        <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
      </svg>
      <span className="hidden sm:inline">{t("printerSettingsLauncher")}</span>
    </button>
  );
}

// ─── Start Screen Launcher ──────────────────────────────────

function StartScreenLauncher({ nameId, onLaunch }: { nameId: string; onLaunch?: () => void }) {
  const { t } = useTranslation("nav");
  const handleLaunch = useCallback(() => {
    const url = `/${nameId}/start-screen`;
    window.open(url, "oxygen-start-screen", "popup");
    onLaunch?.();
  }, [nameId, onLaunch]);

  return (
    <button
      onClick={handleLaunch}
      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-500 hover:text-slate-700 hover:bg-slate-100 rounded-full transition-colors cursor-pointer"
      title={t("openStartScreenTitle")}
      data-testid="start-screen-launcher"
    >
      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
      <span className="hidden sm:inline">{t("startScreen")}</span>
    </button>
  );
}

// ─── Printer Status Indicator ───────────────────────────────

function PrinterStatusIndicator() {
  const { t } = useTranslation("nav");
  const { supported, connected, connect, disconnect, lastError } = usePrinter();
  const [showMenu, setShowMenu] = useState(false);

  if (!supported) return null;

  if (!connected) {
    return (
      <button
        onClick={() => connect().catch((err) => {
          // Don't crash the UI, but surface enough that the operator can
          // copy/paste an actionable message from DevTools.
          console.warn("[Printer] Connect failed:", err);
        })}
        className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-full transition-colors cursor-pointer ${
          lastError
            ? "text-red-600 hover:text-red-700 hover:bg-red-50"
            : "text-slate-500 hover:text-slate-700 hover:bg-slate-100"
        }`}
        title={lastError ? `${t("connectPrinterTitle")} — last error: ${lastError}` : t("connectPrinterTitle")}
      >
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4a2 2 0 00-2-2H9a2 2 0 00-2 2v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z" />
        </svg>
        <span className="hidden sm:inline">{t("connectPrinter")}</span>
      </button>
    );
  }

  return (
    <div className="relative">
      <button
        onClick={() => setShowMenu(!showMenu)}
        className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded-full transition-colors cursor-pointer"
        title={t("printerConnectedTitle")}
      >
        <span className="w-2 h-2 bg-emerald-500 rounded-full animate-pulse" />
        <span className="hidden sm:inline">{t("printer")}</span>
      </button>
      {showMenu && (
        <>
          <div
            className="fixed inset-0 z-20"
            onClick={() => setShowMenu(false)}
          />
          <div className="absolute right-0 top-full mt-1 z-30 bg-white border border-slate-200 rounded-lg shadow-lg p-3 min-w-[180px]">
            <div className="text-xs text-slate-500 mb-2">{t("receiptPrinterConnected")}</div>
            <button
              onClick={() => {
                disconnect();
                setShowMenu(false);
              }}
              className="w-full text-left text-sm text-red-600 hover:bg-red-50 px-2 py-1.5 rounded transition-colors cursor-pointer"
            >
              {t("disconnect", { ns: "common" })}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// ─── Reader Status Indicator ────────────────────────────────

function ReaderStatusIndicator() {
  const { t } = useTranslation("nav");
  const { supported, readerStatus, readers, openReaderDialog } = useDeviceManager();

  if (!supported) return null;

  const isActive = readerStatus === "connected" || readerStatus === "reading";
  const liveCount = readers.filter(
    (r) => r.status === "connected" || r.status === "reading",
  ).length;

  if (!isActive) {
    return (
      <button
        onClick={openReaderDialog}
        className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-500 hover:text-slate-700 hover:bg-slate-100 rounded-full transition-colors cursor-pointer"
        data-testid="reader-menu"
        title={t("connectReaderTitle")}
      >
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
        </svg>
        <span className="hidden sm:inline">{t("connectReader")}</span>
      </button>
    );
  }

  return (
    <button
      onClick={openReaderDialog}
      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded-full transition-colors cursor-pointer"
      data-testid="reader-status"
      title={t("readerMenuTitle")}
    >
      <span className="w-2 h-2 bg-emerald-500 rounded-full animate-pulse" />
      <span className="hidden sm:inline">
        {liveCount > 1 ? t("readersConnected", { count: liveCount }) : t("siReader")}
      </span>
    </button>
  );
}

function Guarded({
  cap,
  children,
}: {
  cap: Capability;
  children: ReactNode;
}) {
  const { has, loaded } = useCapabilities();
  if (loaded && !has(cap)) {
    // Course pages: before the release only an explicit grant opens them
    // (docs/system/authentication.md "Course release"); say so, list the
    // course names and offer a manager the grant.
    return cap.startsWith("courses.") ? <CoursesEmbargoPane /> : <ForbiddenPane />;
  }
  return children;
}

// ─── External changes probe ────────────────────────────────
// Hosting `useExternalChanges` here (not directly in `CompetitionShell`)
// keeps any re-renders triggered by the hook's underlying `useQuery`
// subscription confined to this no-output component, instead of cascading
// through the shell into the routed page tree.
function ExternalChangesProbe({ enabled }: { enabled: boolean }) {
  useExternalChanges(enabled);
  return null;
}
