import { useState, useMemo, useEffect } from "react";
import { useNavigate, Link } from "react-router-dom";
import { Trans, useTranslation } from "react-i18next";
import type { EventInfo, EventKind } from "@oxygen/shared";
import { parseClockTime } from "@oxygen/shared";
import { trpc } from "../lib/trpc";
import { formatDate, formatDateTime } from "../lib/format";
import { loadEventList, saveEventList } from "../lib/offline/event-list-cache";
import { startSignIn } from "../lib/sign-in-navigation";
import { LanguageSelector } from "../components/LanguageSelector";
import { UserChip } from "../components/UserChip";
import { BuildInfoText } from "../components/BuildInfoLine";
import { useBuildInfo } from "../hooks/useBuildInfo";
import { displayVersion, versionUrl } from "../lib/app-update";
import { LiveCompassLogo } from "../components/OxygenLogo";
import { useCurrentUser } from "../context/CurrentUserContext";
import {
  EVENT_KIND_OPTIONS,
  eventKindDisplayLabel,
  eventKindLabelKey,
  eventListStatus,
  filterEvents,
  groupEvents,
  type EventKindFilter,
} from "../lib/event-list";

export function CompetitionSelector() {
  const navigate = useNavigate();
  const { t } = useTranslation("event");
  const buildInfo = useBuildInfo();
  const appVersion = displayVersion(buildInfo?.version, __APP_VERSION__);
  const appVersionUrl = versionUrl(appVersion);
  // "My events" only means something when there is a signed-in user to
  // own anything; with auth off every row reports ownedByMe=false.
  const { user, authEnabled, identityEmail, sessionState, isLoading: identityLoading, degraded } = useCurrentUser();
  // Cache-first (docs/system/offline-architecture.md "The saved event
  // list"): the last list this identity saw shows at once, however old,
  // and the server's answer replaces it in the background.
  const utils = trpc.useUtils();
  const saved = useMemo(() => loadEventList<EventInfo[]>(identityEmail), [identityEmail]);
  const [mountedAt] = useState(() => Date.now());
  const competitions = trpc.competition.list.useQuery(undefined, {
    initialData: saved?.data,
    initialDataUpdatedAt: saved?.savedAt,
  });
  // The page can mount before the identity is known (auth looks off while
  // `users.me` loads), so the saved list may only be found later: seed it
  // then, and ask the server again.
  useEffect(() => {
    if (!saved || competitions.data !== undefined) return;
    utils.competition.list.setData(undefined, saved.data, { updatedAt: saved.savedAt });
    void utils.competition.list.refetch();
  }, [saved, competitions.data, utils]);
  // The server answered since the page opened (a saved or restored list
  // carries its older time).
  const confirmed = competitions.isSuccess && competitions.dataUpdatedAt >= mountedAt;
  // Saved only under an identity the server has confirmed: while `users.me`
  // loads auth looks off (null), and a degraded identity is only remembered.
  const identityConfirmed = !identityLoading && !degraded;
  useEffect(() => {
    if (confirmed && identityConfirmed && competitions.data) saveEventList(competitions.data, identityEmail);
  }, [confirmed, identityConfirmed, competitions.data, competitions.dataUpdatedAt, identityEmail]);
  const listStatus = eventListStatus({
    hasData: competitions.data !== undefined,
    isFetching: competitions.isFetching,
    isError: competitions.isError,
    confirmed,
    ageMs: mountedAt - competitions.dataUpdatedAt,
    sessionState,
  });
  const selectMutation = trpc.competition.select.useMutation({
    onSuccess: (data) => {
      navigate(`/${data.nameId}`);
    },
  });

  const [deleteConfirm, setDeleteConfirm] = useState<{ nameId: string; name: string } | null>(null);
  const deleteMutation = trpc.competition.delete.useMutation({
    onSuccess: () => {
      setDeleteConfirm(null);
      competitions.refetch();
    },
  });

  const [showCreate, setShowCreate] = useState(false);
  const [showEventor, setShowEventor] = useState(false);
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<EventKindFilter>("all");
  const [onlyMine, setOnlyMine] = useState(false);

  const canFilterMine = authEnabled && user !== null;

  const events = useMemo(() => competitions.data ?? [], [competitions.data]);
  const filtered = useMemo(
    () =>
      filterEvents(events, {
        query: search,
        kind,
        onlyMine: canFilterMine && onlyMine,
      }),
    [events, search, kind, onlyMine, canFilterMine],
  );
  const grouped = useMemo(() => groupEvents(filtered, formatDate(new Date())), [filtered]);
  const hasFilters = search.trim() !== "" || kind !== "all" || onlyMine;
  const clearFilters = () => {
    setSearch("");
    setKind("all");
    setOnlyMine(false);
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-blue-50 flex items-center justify-center p-4">
      <div className="w-full max-w-2xl">
        {/* Logo / Header */}
        <div className="text-center mb-6 sm:mb-8">
          <div className="mb-4">
            <LiveCompassLogo className="w-16 h-16 drop-shadow-lg" />
          </div>
          <h1 className="text-3xl font-bold text-slate-900">
            {t("title")}
          </h1>
          {/* The tagline earns its space on a desktop; on a phone the list
              itself is the explanation. */}
          <p className="hidden sm:block text-slate-500 mt-2">{t("selectCompetition")}</p>
        </div>

        {/* Competition List */}
        <div className="bg-white rounded-2xl shadow-lg border border-slate-200 overflow-hidden">
          {competitions.isLoading && (
            <div className="p-12 text-center">
              <div className="inline-block w-8 h-8 border-4 border-blue-200 border-t-blue-600 rounded-full animate-spin" />
              <p className="text-slate-500 mt-4">{t("loadingCompetitions")}</p>
            </div>
          )}

          {(listStatus === "refreshing" || listStatus === "offline" || listStatus === "expired") && (
            <div
              data-testid="event-list-status"
              data-state={listStatus}
              className={`flex items-center justify-center gap-3 px-3 py-1.5 text-xs border-b ${
                listStatus === "refreshing"
                  ? "text-slate-400 border-slate-100"
                  : "text-amber-800 bg-amber-50 border-amber-100"
              }`}
            >
              <span>
                {listStatus === "refreshing"
                  ? t("eventListRefreshing")
                  : t(listStatus === "expired" ? "eventListExpired" : "eventListOffline", {
                      time: formatDateTime(competitions.dataUpdatedAt).slice(0, 16),
                    })}
              </span>
              {listStatus === "offline" && (
                <button
                  type="button"
                  data-testid="event-list-retry"
                  onClick={() => void competitions.refetch()}
                  className="font-medium underline cursor-pointer"
                >
                  {t("retry", { ns: "common" })}
                </button>
              )}
              {listStatus === "expired" && (
                <button
                  type="button"
                  data-testid="event-list-sign-in"
                  onClick={() => startSignIn()}
                  className="font-medium underline cursor-pointer"
                >
                  {t("signInAgain", { ns: "common" })}
                </button>
              )}
            </div>
          )}

          {competitions.isError && !competitions.data && (
            <div className="p-8 text-center">
              <div className="text-red-500 text-lg font-medium mb-2">
                {t("connectionError")}
              </div>
              <p className="text-slate-500 text-sm mb-4">
                {t("couldNotConnect")}
                <br />
                {t("ensureRunning")}
              </p>
              <button
                onClick={() => competitions.refetch()}
                className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors cursor-pointer"
              >
                {t("retry", { ns: "common" })}
              </button>
            </div>
          )}

          {competitions.data && competitions.data.length === 0 && (
            <div className="p-8 text-center text-slate-500">
              {t("noCompetitions")}
            </div>
          )}

          {competitions.data && competitions.data.length > 0 && (
            <>
              {/* Search on its own line on phones; the type select and the
                  "mine" toggle share the second line. A native <select>
                  refuses to shrink below its widest option unless min-w-0
                  lets it, which is what used to push it off-screen. */}
              <div
                data-testid="event-filters"
                className="flex flex-col sm:flex-row gap-2 p-3 border-b border-slate-100"
              >
                <input
                  type="search"
                  data-testid="event-search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t("searchPlaceholder")}
                  className="w-full sm:flex-1 min-w-0 px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                />
                <div className="flex gap-2 min-w-0">
                  <select
                    data-testid="event-type-filter"
                    value={kind}
                    onChange={(e) => setKind(e.target.value as EventKindFilter)}
                    className="flex-1 sm:flex-none min-w-0 px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="all">{t("typeFilterAll")}</option>
                    {EVENT_KIND_OPTIONS.map((option) => (
                      <option key={option} value={option}>
                        {t(eventKindLabelKey(option))}
                      </option>
                    ))}
                  </select>
                  {canFilterMine && (
                    <button
                      type="button"
                      data-testid="event-mine-filter"
                      aria-pressed={onlyMine}
                      onClick={() => setOnlyMine((v) => !v)}
                      className={`shrink-0 px-3 py-2 rounded-lg text-sm font-medium border transition-colors cursor-pointer ${
                        onlyMine
                          ? "bg-blue-600 border-blue-600 text-white hover:bg-blue-700"
                          : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50 hover:border-slate-300"
                      }`}
                    >
                      {t("filterMine")}
                    </button>
                  )}
                </div>
              </div>
              {filtered.length === 0 ? (
                <div className="p-8 text-center text-slate-500">
                  <p>{t("noMatches")}</p>
                  {hasFilters && (
                    <button
                      type="button"
                      data-testid="clear-event-filters"
                      onClick={clearFilters}
                      className="mt-3 text-sm text-blue-600 hover:text-blue-800 cursor-pointer"
                    >
                      {t("clearFilters")}
                    </button>
                  )}
                </div>
              ) : (
                <EventList
                  upcoming={grouped.upcoming}
                  past={grouped.past}
                  onDelete={(comp) =>
                    setDeleteConfirm({ nameId: comp.nameId, name: comp.name })
                  }
                />
              )}
            </>
          )}
        </div>

        {selectMutation.isError && (
          <div className="mt-4 p-4 bg-red-50 border border-red-200 rounded-xl text-red-700 text-sm">
            {t("failedToConnect", { message: selectMutation.error.message })}
          </div>
        )}

        {/* Action buttons */}
        <div className="mt-6 flex gap-3">
          <button
            onClick={() => { setShowCreate(true); setShowEventor(false); }}
            className="flex-1 px-4 py-3 bg-white border border-slate-200 rounded-xl text-sm font-medium text-slate-700 hover:bg-slate-50 hover:border-slate-300 transition-colors cursor-pointer flex items-center justify-center gap-2 shadow-sm"
          >
            <svg className="w-5 h-5 text-slate-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
            </svg>
            {t("newCompetition")}
          </button>
          <button
            onClick={() => { setShowEventor(true); setShowCreate(false); }}
            className="flex-1 px-4 py-3 bg-blue-600 text-white rounded-xl text-sm font-medium hover:bg-blue-700 transition-colors cursor-pointer flex items-center justify-center gap-2 shadow-sm"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
            </svg>
            {t("importFromEventor")}
          </button>
        </div>
        <div className="mt-3">
          <Link
            to="/settings"
            data-testid="settings-link"
            className="flex w-full px-4 py-3 bg-white border border-slate-200 rounded-xl text-sm font-medium text-slate-700 hover:bg-slate-50 hover:border-slate-300 transition-colors items-center justify-center gap-2 shadow-sm"
          >
            <svg className="w-5 h-5 text-slate-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
            {t("settingsLink", { ns: "common" })}
          </Link>
        </div>

        {/* Create new competition form */}
        {showCreate && (
          <CreateCompetitionForm
            onClose={() => setShowCreate(false)}
            onCreated={(nameId) => {
              competitions.refetch();
              setShowCreate(false);
              navigate(`/${nameId}`);
            }}
          />
        )}

        {/* Eventor import panel */}
        {showEventor && (
          <EventorImportPanel
            onClose={() => setShowEventor(false)}
            onImported={(nameId) => {
              competitions.refetch();
              setShowEventor(false);
              navigate(`/${nameId}`);
            }}
          />
        )}

        {/* Delete confirmation dialog */}
        {deleteConfirm && (
          <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
            <div
              data-testid="delete-event-dialog"
              className="bg-white rounded-2xl shadow-xl border border-slate-200 p-6 max-w-sm w-full"
            >
              <div className="flex items-center gap-3 mb-4">
                <div className="w-10 h-10 rounded-full bg-red-100 flex items-center justify-center flex-shrink-0">
                  <svg className="w-5 h-5 text-red-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
                  </svg>
                </div>
                <div>
                  <h3 className="text-lg font-semibold text-slate-900">{t("deleteCompetition")}</h3>
                  <p className="text-sm text-slate-500">{t("deleteCannotUndo")}</p>
                </div>
              </div>
              <p className="text-sm text-slate-600 mb-1">
                {t("deleteConfirm")}
              </p>
              <p className="text-sm font-semibold text-slate-900 mb-1">
                {deleteConfirm.name}
              </p>
              <p className="text-xs text-slate-400 font-mono mb-3">
                {t("eventId")}: {deleteConfirm.nameId}
              </p>
              <p className="text-xs text-slate-500 mb-5">
                {t("deleteSoftNote")}
              </p>
              <div className="flex gap-3 justify-end">
                <button
                  onClick={() => setDeleteConfirm(null)}
                  disabled={deleteMutation.isPending}
                  className="px-4 py-2 text-sm text-slate-600 hover:text-slate-800 cursor-pointer"
                >
                  {t("cancel", { ns: "common" })}
                </button>
                <button
                  data-testid="delete-event-confirm"
                  onClick={() => deleteMutation.mutate({ nameId: deleteConfirm.nameId })}
                  disabled={deleteMutation.isPending}
                  className="px-4 py-2 bg-red-600 text-white text-sm font-medium rounded-lg hover:bg-red-700 disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {deleteMutation.isPending ? t("deleting") : t("deletePermanently")}
                </button>
              </div>
              {deleteMutation.isError && (
                <div className="mt-3 text-sm text-red-600">
                  {deleteMutation.error.message}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Footer: who is signed in and which language, then build info.
            Both used to sit above the logo, where they competed with the
            header for the little vertical room a phone has. */}
        <footer
          data-testid="selector-footer"
          className="mt-6 flex flex-col items-center gap-3 text-sm text-slate-400"
        >
          <div className="flex items-center gap-3">
            <UserChip />
            <LanguageSelector />
          </div>
          <div className="text-center space-y-1">
            <div data-testid="app-version">
              <Trans
                t={t}
                i18nKey="footer"
                values={{ version: appVersion }}
                components={{
                  link: appVersionUrl ? (
                    <a
                      href={appVersionUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="app-version-link"
                      className="underline decoration-dotted hover:text-slate-600"
                    />
                  ) : (
                    <span />
                  ),
                }}
              />
            </div>
            <BuildInfoText info={buildInfo} className="text-xs" />
          </div>
        </footer>
      </div>
    </div>
  );
}

// ─── Event list (list view; calendar sibling can slot in later) ─

function EventList({
  upcoming,
  past,
  onDelete,
}: {
  upcoming: EventInfo[];
  past: EventInfo[];
  onDelete: (comp: EventInfo) => void;
}) {
  const { t } = useTranslation("event");
  return (
    <div>
      {upcoming.length > 0 && (
        <EventGroup
          title={t("upcoming")}
          testId="event-group-upcoming"
          events={upcoming}
          onDelete={onDelete}
        />
      )}
      {past.length > 0 && (
        <EventGroup
          title={t("past")}
          testId="event-group-past"
          events={past}
          onDelete={onDelete}
        />
      )}
    </div>
  );
}

function EventGroup({
  title,
  testId,
  events,
  onDelete,
}: {
  title: string;
  testId: string;
  events: EventInfo[];
  onDelete: (comp: EventInfo) => void;
}) {
  const { t } = useTranslation("event");
  return (
    <div data-testid={testId}>
      <div className="sticky top-0 z-10 px-4 py-1.5 bg-slate-50/95 backdrop-blur text-[11px] font-semibold uppercase tracking-wider text-slate-500 border-y border-slate-100">
        {title}
      </div>
      <ul className="divide-y divide-slate-100">
        {events.map((comp) => (
          <li key={comp.id}>
            <div className="flex items-center hover:bg-blue-50 transition-colors group">
              <Link
                to={`/${comp.nameId}`}
                className="flex-1 min-w-0 px-4 py-2.5 text-left cursor-pointer"
              >
                <div className="flex items-baseline justify-between gap-3">
                  <div className="font-semibold text-slate-900 group-hover:text-blue-700 transition-colors truncate">
                    {comp.name}
                  </div>
                  <div className="text-sm text-slate-500 tabular-nums flex-shrink-0">
                    {comp.date}
                  </div>
                </div>
                {/* Line 2: event type + badges hug the left; creator stays
                    visible on mobile and truncates against the badges. The
                    internal event slug is intentionally omitted here. */}
                <div className="flex items-center gap-2 mt-0.5 text-xs text-slate-400 min-w-0">
                  <span
                    data-testid="event-type"
                    className="inline-flex items-center px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-medium flex-shrink-0"
                  >
                    {eventKindDisplayLabel(comp, (key) => t(key))}
                  </span>
                  {comp.canManage && (
                    <span
                      data-testid="event-manager-badge"
                      className="flex-shrink-0 px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 font-medium uppercase tracking-wide"
                    >
                      {t("managerBadge")}
                    </span>
                  )}
                  {comp.eventorEnv === "test" && (
                    <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 text-[10px] font-bold uppercase tracking-wider flex-shrink-0">
                      {t("testEventor")}
                    </span>
                  )}
                  {comp.annotation && (
                    <span className="hidden sm:block truncate min-w-0">
                      {comp.annotation}
                    </span>
                  )}
                  {comp.owner && (
                    <span
                      data-testid="event-owner"
                      className="ml-auto min-w-0 max-w-[55%] truncate text-right"
                      title={t("eventOwner", { owner: comp.owner })}
                    >
                      {/* "Created by" is dead weight on a phone — the bare
                          name reads fine next to the type badge. */}
                      <span className="sm:hidden">{comp.owner}</span>
                      <span className="hidden sm:inline">
                        {t("eventOwner", { owner: comp.owner })}
                      </span>
                    </span>
                  )}
                </div>
              </Link>
              {/* `event.delete` is gated on `event.manage` server-side;
                  with auth off every row reports canManage.
                  Hover-reveal only where hover exists: on touch devices the
                  button is always visible, otherwise it is unreachable. */}
              {comp.canManage && (
                <button
                  data-testid="event-delete"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDelete(comp);
                  }}
                  className="px-3 py-4 text-slate-300 hover:text-red-500 transition-colors cursor-pointer [@media(hover:hover)]:opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                  title={t("deleteCompetitionTitle")}
                >
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                  </svg>
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ─── Create Competition Form ────────────────────────────────

function CreateCompetitionForm({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (nameId: string) => void;
}) {
  const { t } = useTranslation("event");
  const [name, setName] = useState("");
  const [date, setDate] = useState(formatDate(new Date()));
  const [kind, setKind] = useState<EventKind>("competition");
  const [kindCustom, setKindCustom] = useState("");
  const [isTestEvent, setIsTestEvent] = useState(false);
  // The planned first start sets ZeroTime (one hour before), so no start
  // lands on it (RES-04). 10:00 gives the old 09:00 default.
  const [firstStart, setFirstStart] = useState("10:00");
  const firstStartDs = parseClockTime(firstStart);

  const createMutation = trpc.competition.create.useMutation({
    onSuccess: (data) => onCreated(data.nameId),
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || firstStartDs === null) return;
    createMutation.mutate({
      name: name.trim(),
      date,
      kind,
      kindCustom: kind === "other" ? kindCustom.trim() : "",
      ...(isTestEvent ? { isTestEvent: true } : {}),
      // The time zone takes the server default (Europe/Stockholm); it is
      // changed under Event Info.
      ...(firstStartDs > 0 ? { firstStart: firstStartDs } : {}),
    });
  };

  return (
    <div className="mt-4 bg-white rounded-2xl shadow-lg border border-slate-200 p-6">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-slate-900">
          {t("newCompetition")}
        </h2>
        <button
          onClick={onClose}
          className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
        >
          <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-slate-600 mb-1">
            {t("competitionName")}
          </label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("competitionNamePlaceholder")}
            className="w-full px-4 py-2.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            autoFocus
            required
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-600 mb-1">
            {t("eventType")}
          </label>
          <select
            data-testid="new-event-type"
            value={kind}
            onChange={(e) => setKind(e.target.value as EventKind)}
            className="w-full px-4 py-2.5 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
          >
            {EVENT_KIND_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {t(eventKindLabelKey(option))}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-slate-400">{t("eventTypeHelp")}</p>
        </div>
        {kind === "other" && (
          <div>
            <label className="block text-sm font-medium text-slate-600 mb-1">
              {t("eventTypeCustom")}
            </label>
            <input
              type="text"
              data-testid="new-event-type-custom"
              value={kindCustom}
              onChange={(e) => setKindCustom(e.target.value)}
              placeholder={t("eventTypeCustomPlaceholder")}
              maxLength={80}
              required
              className="w-full px-4 py-2.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            />
          </div>
        )}
        <div>
          <label className="block text-sm font-medium text-slate-600 mb-1">
            {t("date", { ns: "common" })}
          </label>
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="w-full px-4 py-2.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            required
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-600 mb-1">
            {t("plannedFirstStart")}
          </label>
          <input
            type="text"
            inputMode="numeric"
            data-testid="new-event-first-start"
            value={firstStart}
            onChange={(e) => setFirstStart(e.target.value)}
            aria-invalid={firstStartDs === null || undefined}
            className={`w-full px-4 py-2.5 border rounded-lg text-sm tabular-nums focus:outline-none focus:ring-2 focus:border-transparent ${
              firstStartDs === null ? "border-red-400 focus:ring-red-400" : "border-slate-200 focus:ring-blue-500"
            }`}
          />
          <p className="mt-1 text-xs text-slate-400">{t("plannedFirstStartHelp")}</p>
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          <input
            type="checkbox"
            data-testid="new-event-is-test"
            checked={isTestEvent}
            onChange={(e) => setIsTestEvent(e.target.checked)}
            className="h-4 w-4 cursor-pointer"
          />
          {t("newEventTestEvent")}
        </label>
        <div className="flex gap-3 pt-1">
          <button
            type="submit"
            disabled={
              createMutation.isPending ||
              !name.trim() ||
              firstStartDs === null ||
              (kind === "other" && !kindCustom.trim())
            }
            className="px-6 py-2.5 bg-blue-600 text-white text-sm font-medium rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors cursor-pointer"
          >
            {createMutation.isPending ? t("creating", { ns: "common" }) : t("create", { ns: "common" })}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-6 py-2.5 text-slate-500 text-sm hover:text-slate-700 cursor-pointer"
          >
            {t("cancel", { ns: "common" })}
          </button>
        </div>
        {createMutation.isError && (
          <div className="text-sm text-red-600">
            {createMutation.error.message}
          </div>
        )}
      </form>
    </div>
  );
}

// ─── Eventor Import Panel ───────────────────────────────────

function EventorImportPanel({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: (nameId: string) => void;
}) {
  const { t } = useTranslation("event");
  const [env, setEnv] = useState<"prod" | "test">("prod");
  const keyStatus = trpc.eventor.keyStatus.useQuery({ env });

  // The key itself is entered on Settings → Eventor, which is admin-only
  // (and so are the mutations behind it). Here we only tell the user
  // where to go.
  const { user, authEnabled } = useCurrentUser();
  const canManageKeys = !authEnabled || Boolean(user?.isAdmin);

  return (
    <div className="mt-4 bg-white rounded-2xl shadow-lg border border-blue-200 p-6">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-blue-100 flex items-center justify-center">
            <svg className="w-4 h-4 text-blue-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
            </svg>
          </div>
          <h2 className="text-lg font-semibold text-slate-900">
            {t("importFromEventor")}
          </h2>
        </div>
        <button
          onClick={onClose}
          className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
        >
          <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      {/* Environment Selector — Always visible */}
      <div className="flex gap-2 mb-4 p-1 bg-slate-100 rounded-lg">
        <button
          onClick={() => setEnv("prod")}
          className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-all ${env === "prod"
            ? "bg-white shadow-sm text-blue-600"
            : "text-slate-500 hover:text-slate-700"
            }`}
        >
          {t("production")}
        </button>
        <button
          onClick={() => setEnv("test")}
          className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-all ${env === "test"
            ? "bg-amber-500 shadow-sm text-white"
            : "text-slate-500 hover:text-slate-700"
            }`}
        >
          {t("testEventor")}
        </button>
      </div>

      {keyStatus.isLoading && (
        <div className="p-6 text-center">
          <div className="inline-block w-6 h-6 border-3 border-blue-200 border-t-blue-600 rounded-full animate-spin" />
        </div>
      )}

      {keyStatus.isError && (
        <div className="text-sm text-red-600">{keyStatus.error.message}</div>
      )}

      {keyStatus.data && !keyStatus.data.connected && (
        <div
          data-testid="eventor-import-no-key"
          className="rounded-lg border border-dashed border-slate-200 bg-slate-50 p-4 text-sm text-slate-600 space-y-2"
        >
          <p>{t("importNoKey")}</p>
          {canManageKeys ? (
            <Link
              to="/settings?tab=eventor"
              data-testid="eventor-import-settings-link"
              className="inline-flex items-center gap-1 font-medium text-blue-600 hover:text-blue-800"
            >
              {t("importNoKeyAdmin")}
              <span aria-hidden="true">&rarr;</span>
            </Link>
          ) : (
            <p className="text-xs text-slate-500">{t("importNoKeyMember")}</p>
          )}
        </div>
      )}

      {keyStatus.data?.connected && (
        <EventorEventList
          env={env}
          orgName={keyStatus.data.organisationName ?? ""}
          onImported={onImported}
          canManageKeys={canManageKeys}
        />
      )}
    </div>
  );
}


// ─── Eventor Event List ─────────────────────────────────────

function EventorEventList({
  orgName,
  env,
  onImported,
  canManageKeys,
}: {
  orgName: string;
  env: "prod" | "test";
  onImported: (nameId: string) => void;
  canManageKeys: boolean;
}) {
  const { t } = useTranslation("event");
  const [search, setSearch] = useState("");
  const [importingEventId, setImportingEventId] = useState<number | null>(null);
  const events = trpc.eventor.events.useQuery({ env });

  const importMutation = trpc.eventor.importEvent.useMutation({
    onSettled: () => {
      // Clear importing ID on success or error so buttons reset
      if (!importMutation.isSuccess) {
        setImportingEventId(null);
      }
    },
  });

  const handleImport = (
    eventId: number,
    name: string,
    date: string,
    classificationId: number,
    organiserName?: string,
    organiserId?: number,
  ) => {
    setImportingEventId(eventId);
    importMutation.mutate({
      eventId,
      eventName: name,
      eventDate: date,
      classificationId,
      organiserName,
      organiserId,
      env,
    });
  };

  // Filter events by search term
  const filteredEvents = (events.data ?? []).filter(
    (ev) =>
      !search ||
      ev.name.toLowerCase().includes(search.toLowerCase()) ||
      ev.date.includes(search),
  );

  // If import succeeded, show success and navigate
  if (importMutation.isSuccess && importMutation.data) {
    return (
      <div className="text-center py-4">
        <div className="w-12 h-12 rounded-full bg-green-100 flex items-center justify-center mx-auto mb-3">
          <svg className="w-6 h-6 text-green-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
        </div>
        <h3 className="text-lg font-semibold text-slate-900 mb-1">
          {t("importComplete")}
        </h3>
        <p className="text-sm text-slate-500 mb-4">
          {t("importSummary", {
            runners: importMutation.data.runnerCount,
            classes: importMutation.data.classCount,
            clubs: importMutation.data.clubCount,
          })}
        </p>
        <button
          onClick={() => onImported(importMutation.data!.nameId)}
          className="px-6 py-2.5 bg-blue-600 text-white text-sm font-medium rounded-lg hover:bg-blue-700 transition-colors cursor-pointer"
        >
          {t("openCompetition")}
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Connected info */}
      <div className="flex items-center justify-between text-xs">
        <span className="text-green-600 font-medium flex items-center gap-1">
          <span className="w-2 h-2 rounded-full bg-green-500 inline-block" />
          {t("connectedTo", { name: orgName })}
        </span>
        {canManageKeys && (
          <Link
            to="/settings?tab=eventor"
            data-testid="eventor-manage-keys-link"
            className="text-slate-400 hover:text-slate-600"
          >
            {t("manageKeys")}
          </Link>
        )}
      </div>

      {/* Search */}
      <div className="relative">
        <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
        </svg>
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t("searchEvents")}
          className="w-full pl-10 pr-4 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
        />
      </div>

      {/* Event list */}
      <div className="max-h-80 overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100">
        {events.isLoading && (
          <div className="p-6 text-center">
            <div className="inline-block w-6 h-6 border-3 border-blue-200 border-t-blue-600 rounded-full animate-spin" />
            <p className="text-xs text-slate-400 mt-2">{t("loadingEvents")}</p>
          </div>
        )}

        {events.isError && (
          <div className="p-4 text-center text-red-600 text-sm">
            {events.error.message}
          </div>
        )}

        {filteredEvents.length === 0 && !events.isLoading && !events.isError && (
          <div className="p-6 text-center text-slate-400 text-sm">
            {t("noEventsFound")}
          </div>
        )}

        {filteredEvents.map((ev) => (
          <div
            key={ev.eventId}
            className="px-4 py-3 hover:bg-blue-50 transition-colors"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-slate-900 truncate">
                  {ev.name}
                </div>
                <div className="flex items-center gap-2 mt-1 text-xs text-slate-500">
                  <span>{ev.date}</span>
                  <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[10px] font-medium">
                    {ev.classification}
                  </span>
                </div>
              </div>
              <button
                onClick={() => handleImport(
                  ev.eventId,
                  ev.name,
                  ev.date,
                  ev.classificationId,
                  ev.organiserName,
                  ev.organiserId,
                )}
                disabled={importMutation.isPending}
                className="px-3 py-1.5 bg-blue-600 text-white text-xs font-medium rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap flex-shrink-0"
              >
                {importMutation.isPending && importingEventId === ev.eventId
                  ? t("importing", { ns: "common" })
                  : t("import", { ns: "common" })}
              </button>
            </div>
          </div>
        ))}
      </div>

      {importMutation.isError && (
        <div className="text-sm text-red-600 mt-2">
          {t("importFailed", { message: importMutation.error.message })}
        </div>
      )}
    </div>
  );
}

