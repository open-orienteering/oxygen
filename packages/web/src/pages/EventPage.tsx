import { useState, useEffect, useRef, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import type { EventInfo, EventKind } from "@oxygen/shared";
import { formatMeosTime, parseClockTime, isValidTimeZone } from "@oxygen/shared";
import { trpc } from "../lib/trpc";
import {
  EVENT_KIND_OPTIONS,
  eventKindDisplayLabel,
  eventKindLabelKey,
} from "../lib/event-list";
import { formatDateTime } from "../lib/format";
import { useTimeAgo } from "../hooks/useTimeAgo";
import { ClubLogo } from "../components/ClubLogo";
import { VenueLeasePanel } from "../components/VenueLease";
import { PermissionsPanel } from "../components/PermissionsPanel";
import { useCapabilities } from "../context/CapabilitiesContext";
import { OverprintSettings } from "../components/OverprintSettings";
import { RestorePoints } from "../components/RestorePoints";
import { downloadSameOriginFile } from "../lib/download-api";
import { SyncCounts } from "../components/EventorSyncCounts";

export function EventPage() {
  const { t } = useTranslation("event");
  const { has, loaded } = useCapabilities();
  const canManage = loaded && has("event.manage");
  const dashboard = trpc.competition.dashboard.useQuery();
  const syncStatus = trpc.eventor.syncStatus.useQuery(undefined, {
    enabled: canManage,
  });

  if (dashboard.isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="inline-block w-8 h-8 border-4 border-blue-200 border-t-blue-600 rounded-full animate-spin" />
      </div>
    );
  }

  if (!dashboard.data) return null;

  const d = dashboard.data;

  return (
    <div className="space-y-6">
      {/* Competition Info */}
      <div>
        <h2 className="text-sm font-semibold text-slate-500 uppercase tracking-wider mb-3">
          {t("competitionInfo")}
        </h2>
        <div className="bg-white rounded-xl border border-slate-200 p-5">
          <div className="flex items-start gap-5">
            {d.organizer && d.organizer.eventorId > 0 && (
              <ClubLogo
                eventorId={d.organizer.eventorId}
                size="lg"
                className="rounded flex-shrink-0 mt-0.5"
              />
            )}
            <div className="flex-1 min-w-0">
              <h3 className="text-lg font-semibold text-slate-900 leading-tight">
                {d.competition.name}
              </h3>
              <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-500">
                <span>{d.competition.date}</span>
                {d.organizer && (
                  <span>{d.organizer.name}</span>
                )}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400">
                <span>{t("eventId")}: <span className="font-mono">{d.competition.nameId}</span></span>
                {d.competition.annotation && (
                  <span>{d.competition.annotation}</span>
                )}
              </div>
              <EventTypeEditor
                key={d.event.nameId}
                event={d.event}
                canManage={canManage}
              />
              <TestEventSwitch
                key={`test-${d.event.nameId}`}
                event={d.event}
                canManage={canManage}
              />
              <EventTimeSettings key={`time-${d.event.nameId}`} canManage={canManage} />
              <div className="mt-3">
                <RegistrationTrendsLink />
              </div>
            </div>
          </div>
        </div>
      </div>

      <PermissionsPanel />

      {/* Map print: the event's overprint sizes (K13). Its own capability (courses), not event.manage. */}
      <OverprintSettings />

      {canManage && (
        <>
      {/* Venue lease (single-writer checkout) */}
      <VenueLeasePanel nameId={d.competition.nameId} />

      {/* Sync Section */}
      <div>
        <h2 className="text-sm font-semibold text-slate-500 uppercase tracking-wider mb-3">
          {t("dataSync")}
        </h2>
        <div className="space-y-4">
          {/* Eventor Sync */}
          {syncStatus.data?.linked && (
            <EventorSyncPanel
              nameId={d.competition.nameId}
              eventorEventId={syncStatus.data.eventorEventId}
              lastSync={syncStatus.data.lastSync}
              apiKeyConfigured={syncStatus.data.apiKeyConfigured}
              env={syncStatus.data.env}
              onSynced={() => {
                dashboard.refetch();
                syncStatus.refetch();
              }}
            />
          )}

          {/* Global Runner Database */}
          {canManage && syncStatus.data?.apiKeyConfigured && (
            <RunnerDbPanel env={syncStatus.data.env} />
          )}

          {/* Club sync (from clubs page) */}
          <ClubSyncPanel env={syncStatus.data?.env} />

          {/* LiveResults Sync */}
          <LiveResultsPanel />

          {/* Online Input (ROC) */}
          <OnlineInputPanel />

        </div>
      </div>


      {/* Registration & Payment */}
      <RegistrationPaymentSettings />

      {/* Receipts & Printing */}
      <ReceiptSettings />

      {/* Google Sheets Backup */}
      <GoogleSheetsBackup />

      {/* Event Backup (pg_dump download) */}
      <DatabaseBackup nameId={d.competition.nameId} />
        </>
      )}

      {/* The event's courses and maps as they were */}
      <RestorePoints canRestore={canManage} />
    </div>
  );
}

function EventTypeEditor({
  event,
  canManage,
}: {
  event: EventInfo;
  canManage: boolean;
}) {
  const { t } = useTranslation("event");
  const utils = trpc.useUtils();
  const [kind, setKind] = useState<EventKind>(event.kind);
  const [kindCustom, setKindCustom] = useState(event.kindCustom);
  const [saved, setSaved] = useState(false);
  const updateType = trpc.event.updateType.useMutation({
    onSuccess: async () => {
      setSaved(true);
      await Promise.all([
        utils.event.list.invalidate(),
        utils.event.dashboard.invalidate(),
      ]);
    },
  });

  if (!canManage) {
    return (
      <div className="mt-3 text-sm text-slate-600">
        <span className="font-medium">{t("eventType")}:</span>{" "}
        {eventKindDisplayLabel(event, (key) => t(key))}
      </div>
    );
  }

  const dirty =
    kind !== event.kind ||
    (kind === "other" ? kindCustom.trim() : "") !== event.kindCustom;

  return (
    <div className="mt-3 max-w-md" data-testid="event-type-editor">
      <label className="block text-xs font-medium text-slate-500 mb-1">
        {t("eventType")}
      </label>
      <div className="flex flex-col sm:flex-row gap-2">
        <select
          data-testid="event-type-select"
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as EventKind);
            setSaved(false);
          }}
          className="flex-1 px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
        >
          {EVENT_KIND_OPTIONS.map((option) => (
            <option key={option} value={option}>
              {t(eventKindLabelKey(option))}
            </option>
          ))}
        </select>
        <button
          type="button"
          data-testid="event-type-save"
          disabled={
            updateType.isPending ||
            !dirty ||
            (kind === "other" && !kindCustom.trim())
          }
          onClick={() =>
            updateType.mutate({
              kind,
              kindCustom: kind === "other" ? kindCustom.trim() : "",
            })
          }
          className="px-4 py-2 bg-blue-600 text-white text-sm font-medium rounded-lg hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
        >
          {updateType.isPending ? t("saving") : t("save")}
        </button>
      </div>
      {kind === "other" && (
        <input
          type="text"
          data-testid="event-type-custom"
          value={kindCustom}
          onChange={(e) => {
            setKindCustom(e.target.value);
            setSaved(false);
          }}
          placeholder={t("eventTypeCustomPlaceholder")}
          maxLength={80}
          className="mt-2 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
      )}
      <p className="mt-1 text-xs text-slate-400">{t("eventTypeHelp")}</p>
      {saved && <p className="mt-1 text-xs text-green-600">{t("eventTypeSaved")}</p>}
      {updateType.isError && (
        <p className="mt-1 text-xs text-red-600">
          {t("eventTypeSaveFailed", { message: updateType.error.message })}
        </p>
      )}
    </div>
  );
}

// ─── Test event mark (API-06) ───────────────────────────────

function TestEventSwitch({ event, canManage }: { event: EventInfo; canManage: boolean }) {
  const { t } = useTranslation("event");
  const utils = trpc.useUtils();
  const setTestEvent = trpc.event.setTestEvent.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.event.list.invalidate(),
        utils.event.dashboard.invalidate(),
        utils.competition.dashboard.invalidate(),
      ]);
    },
  });
  const on = event.isTestEvent;
  return (
    <div className="mt-3 max-w-md" data-testid="test-event-section">
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input
          type="checkbox"
          role="switch"
          data-testid="test-event-switch"
          checked={on}
          disabled={!canManage || setTestEvent.isPending}
          onChange={() => {
            if (window.confirm(on ? t("testEventDisableConfirm") : t("testEventEnableConfirm"))) {
              setTestEvent.mutate({ enabled: !on });
            }
          }}
          className="h-4 w-4 cursor-pointer"
        />
        <span className="font-medium">{t("testEvent")}</span>
      </label>
      <p className="mt-1 text-xs text-slate-400">{t("testEventHelp")}</p>
      {setTestEvent.isError && (
        <p className="mt-1 text-xs text-red-600" data-testid="test-event-error">
          {t("testEventFailed", { message: setTestEvent.error.message })}
        </p>
      )}
    </div>
  );
}

// ─── Zero time and time zone (RES-04, RES-06) ───────────────

/** HH:MM:SS, with 00:00:00 for midnight (`formatMeosTime` prints "-" for 0). */
function formatClock(ds: number): string {
  return ds > 0 ? formatMeosTime(ds) : "00:00:00";
}

function timeZoneOptions(): string[] {
  try {
    return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    return [];
  }
}

function EventTimeSettings({ canManage }: { canManage: boolean }) {
  const { t } = useTranslation("event");
  const utils = trpc.useUtils();
  const settings = trpc.event.getTimeSettings.useQuery();
  const [dateText, setDateText] = useState<string | null>(null);
  const [zeroText, setZeroText] = useState<string | null>(null);
  const [zone, setZone] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const save = trpc.event.setTimeSettings.useMutation({
    onSuccess: async (_res, vars) => {
      setSaved(true);
      setDateText(null);
      setZeroText(null);
      setZone(null);
      // A new date can change who sees what (the course release and the
      // post-race view rule hang on it) and is shown on many pages: refetch
      // everything.
      if (vars.date !== undefined) {
        void utils.invalidate();
        return;
      }
      await Promise.all([
        utils.event.getTimeSettings.invalidate(),
        utils.event.dashboard.invalidate(),
        utils.draw.defaults.invalidate(),
        utils.runner.list.invalidate(),
      ]);
    },
  });
  const zones = useMemo(timeZoneOptions, []);

  if (!settings.data) return null;
  const s = settings.data;
  const zeroShown = zeroText ?? formatClock(s.zeroTime);
  const zoneShown = zone ?? s.timeZone;
  const dateShown = s.dateLocked ? s.date : (dateText ?? s.date);
  // `<input type="date">` gives YYYY-MM-DD or "" while incomplete.
  const dateValid = /^\d{4}-\d{2}-\d{2}$/.test(dateShown);
  const dateChanged = dateValid && dateShown !== s.date;
  // A locked zero time is not edited, so it never blocks saving the zone.
  const zeroDs = s.zeroTimeLocked ? s.zeroTime : parseClockTime(zeroShown);
  const zoneValid = isValidTimeZone(zoneShown.trim());
  const dirty =
    dateChanged || (zeroDs !== null && zeroDs !== s.zeroTime) || zoneShown.trim() !== s.timeZone;

  if (!canManage) {
    return (
      <div className="mt-3 text-sm text-slate-600" data-testid="event-time-settings">
        <span className="font-medium">{t("eventDate")}:</span> {s.date} ·{" "}
        <span className="font-medium">{t("zeroTime")}:</span> {formatClock(s.zeroTime)} ·{" "}
        <span className="font-medium">{t("timeZone")}:</span> {s.timeZone}
      </div>
    );
  }

  return (
    <div className="mt-3 max-w-md" data-testid="event-time-settings">
      <div className="flex flex-col sm:flex-row gap-2 items-end">
        <div className="flex-1">
          <label className="block text-xs font-medium text-slate-500 mb-1" htmlFor="event-date-input">
            {t("eventDate")}
          </label>
          <input
            id="event-date-input"
            type="date"
            data-testid="event-date"
            value={dateShown}
            disabled={s.dateLocked}
            onChange={(e) => {
              setDateText(e.target.value);
              setSaved(false);
            }}
            aria-invalid={!dateValid || undefined}
            className={`w-full px-3 py-2 border rounded-lg text-sm tabular-nums focus:outline-none focus:ring-2 disabled:bg-slate-50 disabled:text-slate-500 ${
              dateValid ? "border-slate-200 focus:ring-blue-500" : "border-red-400 focus:ring-red-400"
            }`}
          />
        </div>
        <div className="flex-1">
          <label className="block text-xs font-medium text-slate-500 mb-1">{t("zeroTime")}</label>
          <input
            type="text"
            data-testid="event-zero-time"
            value={zeroShown}
            disabled={s.zeroTimeLocked}
            onChange={(e) => {
              setZeroText(e.target.value);
              setSaved(false);
            }}
            aria-invalid={zeroDs === null || undefined}
            className={`w-full px-3 py-2 border rounded-lg text-sm tabular-nums focus:outline-none focus:ring-2 disabled:bg-slate-50 disabled:text-slate-500 ${
              zeroDs === null ? "border-red-400 focus:ring-red-400" : "border-slate-200 focus:ring-blue-500"
            }`}
          />
        </div>
        <div className="flex-1">
          <label className="block text-xs font-medium text-slate-500 mb-1">{t("timeZone")}</label>
          <input
            type="text"
            list="event-time-zones"
            data-testid="event-time-zone"
            value={zoneShown}
            onChange={(e) => {
              setZone(e.target.value);
              setSaved(false);
            }}
            aria-invalid={!zoneValid || undefined}
            className={`w-full px-3 py-2 border rounded-lg text-sm focus:outline-none focus:ring-2 ${
              zoneValid ? "border-slate-200 focus:ring-blue-500" : "border-red-400 focus:ring-red-400"
            }`}
          />
          <datalist id="event-time-zones">
            {zones.map((z) => (
              <option key={z} value={z} />
            ))}
          </datalist>
        </div>
        <button
          type="button"
          data-testid="event-time-save"
          disabled={save.isPending || !dirty || zeroDs === null || !zoneValid || !dateValid}
          onClick={() =>
            zeroDs !== null &&
            save.mutate({
              zeroTime: zeroDs,
              timeZone: zoneShown.trim(),
              ...(dateChanged ? { date: dateShown } : {}),
            })
          }
          className="px-4 py-2 bg-blue-600 text-white text-sm font-medium rounded-lg hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
        >
          {save.isPending ? t("saving") : t("save")}
        </button>
      </div>
      <p className="mt-1 text-xs text-slate-400">
        {s.zeroTimeLocked ? t("zeroTimeLockedHelp") : t("zeroTimeHelp")}
      </p>
      <p className="mt-1 text-xs text-slate-400" data-testid="event-date-help">
        {s.dateLocked ? t("eventDateLockedHelp") : t("eventDateHelp")}
      </p>
      {saved && <p className="mt-1 text-xs text-green-600">{t("timeSettingsSaved")}</p>}
      {save.isError && (
        <p className="mt-1 text-xs text-red-600" role="alert">
          {save.error.message.replace(/^[A-Z_]+: /, "")}
        </p>
      )}
    </div>
  );
}

// ─── Registration Trends Link ───────────────────────────────

function RegistrationTrendsLink() {
  const { t } = useTranslation("trends");
  return (
    <Link
      to="../registration-trends"
      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors"
    >
      <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 3v18h18M7 17l4-4 4 4 6-6" />
      </svg>
      {t("viewTrends")}
    </Link>
  );
}

// ─── Sync Behavior Help ─────────────────────────────────────

function SyncBehaviorHelp() {
  const { t } = useTranslation("event");
  const [open, setOpen] = useState(false);

  return (
    <div className="mt-2">
      <button
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 text-[11px] text-blue-600 hover:text-blue-800 cursor-pointer"
      >
        <svg width={13} height={13} viewBox="0 0 20 20" fill="currentColor" className="shrink-0">
          <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a.75.75 0 000 1.5h.253a.25.25 0 01.244.304l-.459 2.066A1.75 1.75 0 0010.747 15H11a.75.75 0 000-1.5h-.253a.25.25 0 01-.244-.304l.459-2.066A1.75 1.75 0 009.253 9H9z" clipRule="evenodd" />
        </svg>
        {open ? t("hideSyncDetails") : t("howDoesSyncWork")}
      </button>

      {open && (
        <div className="mt-2 p-3 bg-white border border-blue-100 rounded-lg space-y-3 text-xs text-slate-700">
          <p className="text-[11px] text-slate-500 uppercase tracking-wide font-medium">{t("whatGetsSyncedFromEventor")}</p>

          <div className="space-y-2">
            <SyncRow icon="👤" label={t("syncRunners")} detail={t("syncRunnersDetail")} />
            <SyncRow icon="💳" label={t("syncFees")} detail={t("syncFeesDetail")} />
            <SyncRow icon="🏷️" label={t("syncBib")} detail={t("syncBibDetail")} />
            <SyncRow icon="🏅" label={t("syncRanking")} detail={t("syncRankingDetail")} />
            <SyncRow icon="⏱️" label={t("results")} detail={t("syncResultsDetail")} />
            <SyncRow icon="🔵" label={t("syncClassesClubs")} detail={t("syncClassesClubsDetail")} />
          </div>

          <div className="border-t border-slate-100 pt-2 space-y-2">
            <p className="text-[11px] text-slate-500 uppercase tracking-wide font-medium">{t("specialStatusHandling")}</p>
            <SyncRow icon="🚫" label={t("syncWithdrawn")} detail={t("syncWithdrawnDetail")} />
            <SyncRow icon="🔇" label={t("syncNoTiming")} detail={t("syncNoTimingDetail")} />
          </div>

          <div className="border-t border-slate-100 pt-2 space-y-2">
            <p className="text-[11px] text-slate-500 uppercase tracking-wide font-medium">{t("whatGetsPushedToEventor")}</p>
            <SyncRow icon="⏱️" label={t("results")} detail={t("pushResultsDetail")} />
            <SyncRow icon="🔀" label={t("pushSplitTimes")} detail={t("pushSplitTimesDetail")} />
            <SyncRow icon="💳" label={t("syncFees")} detail={t("pushFeesDetail")} />
            <SyncRow icon="👤" label={t("pushPersonDetails")} detail={t("pushPersonDetailsDetail")} />
            <SyncRow icon="⛰️" label={t("pushCourse")} detail={t("pushCourseDetail")} />
          </div>

          <div className="border-t border-slate-100 pt-2 space-y-2">
            <p className="text-[11px] text-slate-500 uppercase tracking-wide font-medium">{t("whatIsNotSynced")}</p>
            <SyncRow icon="🌊" label={t("syncStartGroups")} detail={t("syncStartGroupsDetail")} />
          </div>

          <p className="text-[10px] text-slate-400 border-t border-slate-100 pt-2">
            {t("syncExplanation")}
          </p>
        </div>
      )}
    </div>
  );
}

function SyncRow({ icon, label, detail }: { icon: string; label: string; detail: string }) {
  return (
    <div className="flex gap-2">
      <span className="shrink-0 text-base leading-none mt-0.5">{icon}</span>
      <div>
        <span className="font-semibold text-slate-700">{label}</span>
        <span className="text-slate-500"> — {detail}</span>
      </div>
    </div>
  );
}

// ─── Eventor Sync Panel ─────────────────────────────────────

/** The push's "send course length and climb" choice, kept per browser and event (docs/course-elevation.md §8). */
function useIncludeCourse(nameId: string): [boolean, (v: boolean) => void] {
  const key = `oxygen:eventor-include-course:${nameId}`;
  const read = () => {
    try {
      return window.localStorage.getItem(key) !== "0";
    } catch {
      return true;
    }
  };
  const [value, setValue] = useState(read);
  useEffect(() => setValue(read()), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return [
    value,
    (v) => {
      setValue(v);
      try {
        window.localStorage.setItem(key, v ? "1" : "0");
      } catch {
        // Not remembered; the choice still holds for this page.
      }
    },
  ];
}

function EventorSyncPanel({
  nameId,
  eventorEventId,
  lastSync,
  apiKeyConfigured,
  env,
  onSynced,
}: {
  nameId: string;
  eventorEventId: number;
  lastSync: string | null;
  apiKeyConfigured: boolean;
  env: string;
  onSynced: () => void;
}) {
  const { t } = useTranslation("event");
  const timeAgo = useTimeAgo();
  // The sync is previewed first (dry run: same counts, nothing written), then
  // applied on confirm (docs/system/eventor-sync.md).
  const previewMutation = trpc.eventor.sync.useMutation();
  const syncMutation = trpc.eventor.sync.useMutation({
    onSuccess: () => {
      previewMutation.reset();
      onSynced();
    },
  });
  const syncError = syncMutation.error ?? previewMutation.error;
  const syncErrorText = (message: string) =>
    message.startsWith("EVENT_CHECKED_OUT")
      ? t("syncCheckedOut")
      : message.startsWith("EVENTOR_PREVIEW_REQUIRED")
        ? t("syncPreviewRequired")
        : message.startsWith("EVENTOR_PREVIEW_CHANGED")
        ? t("syncPreviewChanged")
        : message.startsWith("EVENTOR_EMPTY_RESPONSE")
        ? t("syncEmptyResponse")
        : message.startsWith("EVENTOR_TIMEOUT")
        ? t("eventorTimeout")
        : message;
  const [includeCourse, setIncludeCourse] = useIncludeCourse(nameId);
  const pushResultsMutation = trpc.eventor.pushResults.useMutation();
  const pushStartListMutation = trpc.eventor.pushStartList.useMutation();
  // A push that timed out may still have landed: say so in amber, not red.
  const pushNotice = (message: string, failedKey: "pushStartListFailed" | "pushResultsFailed") => {
    if (message.startsWith("EVENTOR_OUTCOME_UNKNOWN")) return { tone: "unknown" as const, text: t("pushOutcomeUnknown") };
    if (message.startsWith("EVENTOR_PUSH_IN_PROGRESS")) return { tone: "info" as const, text: t("pushInProgress") };
    if (message.startsWith("EVENTOR_TIMEOUT")) return { tone: "error" as const, text: t("eventorTimeout") };
    return { tone: "error" as const, text: t(failedKey, { message }) };
  };
  const noticeClass = (tone: "unknown" | "info" | "error") =>
    tone === "error"
      ? "bg-red-50 border-red-100 text-red-600"
      : tone === "unknown"
        ? "bg-amber-50 border-amber-200 text-amber-800"
        : "bg-slate-50 border-slate-200 text-slate-700";

  const [, setTick] = useState(0);
  useEffect(() => {
    if (!lastSync) return;
    const id = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(id);
  }, [lastSync]);

  return (
    <div className="bg-blue-50 rounded-xl border border-blue-200 p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-blue-100 flex items-center justify-center flex-shrink-0">
            <svg className="w-4 h-4 text-blue-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
          </div>
          <div>
            <div className="text-sm font-semibold text-slate-900">
              {t("eventorLinked")}
              <span className="ml-2 text-xs font-normal text-slate-500">
                {t("eventNumber", { id: eventorEventId })}
              </span>
              {env === "test" && (
                <span className="ml-2 px-1 rounded bg-amber-100 text-amber-700 text-[10px] font-bold uppercase">
                  {t("testEventor")}
                </span>
              )}
            </div>
            <div className="text-xs text-slate-500">
              {t("lastSync")}:{" "}
              {lastSync
                ? <>{formatDateTime(lastSync)} <span className="text-slate-400">({timeAgo(lastSync)})</span></>
                : t("lastSyncNever")}
            </div>
          </div>

          <SyncBehaviorHelp />
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <button
            onClick={() => {
              syncMutation.reset();
              previewMutation.mutate({ dryRun: true });
            }}
            data-testid="eventor-sync-button"
            disabled={syncMutation.isPending || previewMutation.isPending || !apiKeyConfigured}
            className="px-4 py-2 bg-blue-600 text-white text-sm font-medium rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors cursor-pointer flex items-center gap-2 whitespace-nowrap"
          >
            {syncMutation.isPending || previewMutation.isPending ? (
              <>
                <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                {t("syncing")}
              </>
            ) : (
              <>
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                </svg>
                {t("syncFromEventor")}
              </>
            )}
          </button>

          <button
            data-testid="eventor-push-startlist"
            onClick={() => pushStartListMutation.mutate({ includeCourse })}
            disabled={pushStartListMutation.isPending || !apiKeyConfigured}
            className="px-4 py-2 bg-slate-600 text-white text-sm font-medium rounded-lg hover:bg-slate-700 disabled:opacity-50 transition-colors cursor-pointer flex items-center gap-2 whitespace-nowrap"
          >
            {pushStartListMutation.isPending ? (
              <>
                <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                {t("pushing")}
              </>
            ) : (
              <>
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                </svg>
                {t("pushStartList")}
              </>
            )}
          </button>

          <button
            data-testid="eventor-push-results"
            onClick={() => pushResultsMutation.mutate({ includeCourse })}
            disabled={pushResultsMutation.isPending || !apiKeyConfigured}
            className="px-4 py-2 bg-amber-600 text-white text-sm font-medium rounded-lg hover:bg-amber-700 disabled:opacity-50 transition-colors cursor-pointer flex items-center gap-2 whitespace-nowrap"
          >
            {pushResultsMutation.isPending ? (
              <>
                <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                {t("pushing")}
              </>
            ) : (
              <>
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                </svg>
                {t("pushResults")}
              </>
            )}
          </button>
        </div>
      </div>

      <label className="mt-2 flex items-center justify-end gap-2 text-xs text-slate-600 cursor-pointer">
        <input
          type="checkbox"
          data-testid="eventor-push-include-course"
          checked={includeCourse}
          onChange={(e) => setIncludeCourse(e.target.checked)}
        />
        {t("pushIncludeCourse")}
      </label>

      {previewMutation.data && !syncMutation.isSuccess && (
        <SyncCounts
          result={previewMutation.data}
          title={t("syncPreviewTitle")}
          testId="eventor-sync-preview"
        >
          <div className="mt-3 flex gap-2">
            <button
              onClick={() => syncMutation.mutate({ confirmCancelIds: previewMutation.data?.cancelIds ?? [] })}
              disabled={syncMutation.isPending}
              data-testid="eventor-sync-confirm"
              className="px-3 py-1.5 bg-blue-600 text-white text-xs font-medium rounded-lg hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
            >
              {t("syncApply")}
            </button>
            <button
              onClick={() => previewMutation.reset()}
              disabled={syncMutation.isPending}
              data-testid="eventor-sync-cancel"
              className="px-3 py-1.5 bg-white text-slate-600 text-xs font-medium rounded-lg border border-slate-200 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
            >
              {t("syncCancel")}
            </button>
          </div>
        </SyncCounts>
      )}

      {syncMutation.isSuccess && syncMutation.data && (
        <SyncCounts
          result={syncMutation.data}
          title={t("syncComplete")}
          testId="eventor-sync-result"
          done
        />
      )}

      {syncError && (
        <div
          data-testid="eventor-sync-error"
          className="mt-3 p-3 bg-red-50 rounded-lg border border-red-100 text-xs text-red-600"
        >
          {t("syncFailed", { message: syncErrorText(syncError.message) })}
        </div>
      )}

      {pushStartListMutation.isSuccess && pushStartListMutation.data && (
        <div className="mt-3 p-3 bg-slate-50 rounded-lg border border-slate-200 text-xs text-slate-700">
          <span className="font-medium">{t("pushComplete")}</span> {t("pushStartListComplete", { count: pushStartListMutation.data.runnerCount })}
        </div>
      )}

      {pushStartListMutation.isError && (() => {
        const n = pushNotice(pushStartListMutation.error.message, "pushStartListFailed");
        return (
          <div
            role="alert"
            data-testid="eventor-push-notice"
            data-tone={n.tone}
            className={`mt-3 p-3 rounded-lg border text-xs ${noticeClass(n.tone)}`}
          >
            {n.text}
          </div>
        );
      })()}

      {pushResultsMutation.isSuccess && pushResultsMutation.data && (
        <div className="mt-3 p-3 bg-amber-50 rounded-lg border border-amber-200 text-xs text-amber-800">
          <span className="font-medium">{t("pushComplete")}</span> {t("pushResultsComplete", { count: pushResultsMutation.data.runnerCount })}
        </div>
      )}

      {pushResultsMutation.isError && (() => {
        const n = pushNotice(pushResultsMutation.error.message, "pushResultsFailed");
        return (
          <div
            role="alert"
            data-testid="eventor-push-notice"
            data-tone={n.tone}
            className={`mt-3 p-3 rounded-lg border text-xs ${noticeClass(n.tone)}`}
          >
            {n.text}
          </div>
        );
      })()}

      {!apiKeyConfigured && (
        <div className="mt-3 text-xs text-amber-700 bg-amber-50 p-2 rounded-lg">
          {t("eventorApiKeyNotConfigured")}
        </div>
      )}
    </div>
  );
}

// ─── Runner Database Panel ──────────────────────────────────

export function RunnerDbPanel({ env }: { env?: string }) {
  const { t } = useTranslation("event");
  const timeAgo = useTimeAgo();
  // `runnerDbStatus` needs event.manage: other users do not run it (and see no error).
  const { has, loaded } = useCapabilities();
  const dbStatus = trpc.eventor.runnerDbStatus.useQuery(undefined, {
    staleTime: 60_000,
    enabled: loaded && has("event.manage"),
  });
  const utils = trpc.useUtils();
  const syncMutation = trpc.eventor.syncRunnerDb.useMutation({
    onSuccess: () => {
      dbStatus.refetch();
      // Invalidate cached runner DB dump so offline caches pick up the new data
      utils.eventor.runnerDbDump.invalidate();
    },
  });

  const handleSync = () => {
    syncMutation.mutate({ env: env === "test" ? "test" : "prod" });
  };

  const [, setTick] = useState(0);
  useEffect(() => {
    if (!dbStatus.data?.lastSync) return;
    const id = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(id);
  }, [dbStatus.data?.lastSync]);

  return (
    <div className="bg-purple-50 rounded-xl border border-purple-200 p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-purple-100 flex items-center justify-center flex-shrink-0">
            <svg className="w-4 h-4 text-purple-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
            </svg>
          </div>
          <div>
            <div className="text-sm font-semibold text-slate-900">
              {t("runnerDatabase")}
              <span className="ml-2 text-xs font-normal text-slate-500">
                {t("runnerDatabaseGlobal")}
              </span>
            </div>
            <div className="text-xs text-slate-500">
              {dbStatus.data?.runnerCount
                ? (
                  <>
                    {t("runnerDbStats", { runners: dbStatus.data.runnerCount.toLocaleString(), clubs: dbStatus.data.clubCount.toLocaleString() })}
                    {dbStatus.data.lastSync && (
                      <span className="text-slate-400">
                        {" "}— {t("runnerDbSynced", { ago: timeAgo(dbStatus.data.lastSync) })}
                      </span>
                    )}
                  </>
                )
                : t("runnerDbNotSynced")}
            </div>
          </div>
        </div>

        <button
          onClick={handleSync}
          disabled={syncMutation.isPending}
          className="px-4 py-2 bg-purple-600 text-white text-sm font-medium rounded-lg hover:bg-purple-700 disabled:opacity-50 transition-colors cursor-pointer flex items-center gap-2"
        >
          {syncMutation.isPending ? (
            <>
              <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
              {t("syncing")}
            </>
          ) : (
            <>
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
              </svg>
              {dbStatus.data?.runnerCount ? t("reSync") : t("download")}
            </>
          )}
        </button>
      </div>

      {syncMutation.isPending && (
        <div className="mt-3 p-3 bg-white rounded-lg border border-purple-100 text-xs text-slate-600 flex items-center gap-2">
          <div className="w-3 h-3 border-2 border-purple-400 border-t-transparent rounded-full animate-spin" />
          {t("downloadingRunnerDb")}
        </div>
      )}

      {syncMutation.isSuccess && syncMutation.data && (
        <div className="mt-3 p-3 bg-white rounded-lg border border-purple-100 text-xs text-slate-600">
          <span className="font-medium text-green-700">{t("syncComplete")}</span>{" "}
          {t("runnerDbSyncComplete", { runners: syncMutation.data.runners.toLocaleString(), clubs: syncMutation.data.clubs.toLocaleString() })}
          {syncMutation.data.logosAdded > 0 && (
            <>, {t("logosDownloaded", { count: syncMutation.data.logosAdded })}</>
          )}
        </div>
      )}

      {syncMutation.isError && (
        <div className="mt-3 p-3 bg-red-50 rounded-lg border border-red-100 text-xs text-red-600">
          {t("syncFailed", { message: syncMutation.error.message })}
        </div>
      )}
    </div>
  );
}

// ─── LiveResults Panel ────────────────────────────────────────

function LiveResultsPanel() {
  const { t } = useTranslation("event");
  const timeAgo = useTimeAgo();
  const config = trpc.liveresults.getConfig.useQuery(undefined, {
    refetchInterval: 5000,
  });
  const status = trpc.liveresults.getStatus.useQuery(undefined, {
    refetchInterval: 5000,
  });
  const enableMut = trpc.liveresults.enable.useMutation({
    onSuccess: () => { config.refetch(); status.refetch(); },
  });
  const disableMut = trpc.liveresults.disable.useMutation({
    onSuccess: () => { config.refetch(); status.refetch(); },
  });
  const saveMut = trpc.liveresults.saveConfig.useMutation({
    onSuccess: () => config.refetch(),
  });
  const pushNowMut = trpc.liveresults.pushNow.useMutation({
    onSuccess: () => status.refetch(),
  });

  const [intervalSeconds, setIntervalSeconds] = useState<number | null>(null);
  const [country, setCountry] = useState<string | null>(null);
  const [isPublic, setIsPublic] = useState<boolean | null>(null);

  useEffect(() => {
    if (config.data && intervalSeconds === null) {
      setIntervalSeconds(config.data.intervalSeconds);
      setCountry(config.data.country);
      setIsPublic(config.data.isPublic);
    }
  }, [config.data, intervalSeconds]);

  const running = status.data?.running ?? false;
  const tavid = status.data?.tavid ?? config.data?.tavid ?? null;
  const publicUrl = status.data?.publicUrl ?? config.data?.publicUrl ?? null;
  const isBusy =
    enableMut.isPending || disableMut.isPending || saveMut.isPending || pushNowMut.isPending;

  const handleToggle = async () => {
    if (running) {
      disableMut.mutate();
    } else {
      if (
        intervalSeconds !== config.data?.intervalSeconds ||
        country !== config.data?.country ||
        isPublic !== config.data?.isPublic
      ) {
        await saveMut.mutateAsync({
          intervalSeconds: intervalSeconds ?? 30,
          country: country ?? "SE",
          isPublic: isPublic ?? false,
        });
      }
      enableMut.mutate();
    }
  };

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4">
      {/* Header */}
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <svg className="w-4 h-4 text-orange-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
              d="M8.111 16.404a5.5 5.5 0 017.778 0M12 20h.01m-7.08-7.071c3.904-3.905 10.236-3.905 14.14 0M1.394 9.393c5.857-5.857 15.355-5.857 21.213 0" />
          </svg>
          <span className="text-sm font-semibold text-slate-800">{t("liveResults")}</span>
          {tavid && <span className="text-xs text-slate-400 font-mono">#{tavid}</span>}
        </div>
        <button
          onClick={() => void handleToggle()}
          disabled={isBusy}
          className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none ${running ? "bg-green-500" : "bg-slate-200"
            } disabled:opacity-50`}
        >
          <span
            className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${running ? "translate-x-6" : "translate-x-1"
              }`}
          />
        </button>
      </div>

      {/* Live status bar */}
      {running && (
        <div className="mb-3 flex items-center gap-2 text-xs text-slate-500">
          <span className="inline-block w-2 h-2 rounded-full bg-green-400 animate-pulse" />
          <span>{t("live")}</span>
          {status.data?.pushedByCloud && (
            <span className="text-slate-400" data-testid="liveresults-pushed-by-cloud">
              · {t("liveResultsPushedByCloud")}
            </span>
          )}
          {status.data?.lastPush && (
            <span className="text-slate-400">
              · {t("lastPush", { ago: timeAgo(status.data.lastPush) })} · {t("totalPushes", { count: status.data.pushCount })}
            </span>
          )}
          {publicUrl && (
            <a
              href={publicUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="ml-auto text-blue-600 hover:underline flex items-center gap-1"
            >
              {t("viewLive")}
              <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                  d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
              </svg>
            </a>
          )}
        </div>
      )}

      {/* Error */}
      {status.data?.lastError && (
        <div className="mb-3 p-2 bg-red-50 border border-red-100 rounded text-xs text-red-600">
          {status.data.lastError}
        </div>
      )}

      {/* Form */}
      <div className="grid grid-cols-2 gap-3 text-sm">
        <div>
          <label className="block text-xs text-slate-500 mb-1">{t("pushInterval")}</label>
          <select
            value={intervalSeconds ?? 30}
            onChange={(e) => setIntervalSeconds(parseInt(e.target.value, 10))}
            disabled={running || isBusy}
            className="w-full border border-slate-200 rounded px-2 py-1 text-xs text-slate-700 disabled:bg-slate-50 disabled:text-slate-400"
          >
            <option value={10}>{t("seconds", { count: 10 })}</option>
            <option value={15}>{t("seconds", { count: 15 })}</option>
            <option value={30}>{t("seconds", { count: 30 })}</option>
            <option value={60}>{t("seconds", { count: 60 })}</option>
          </select>
        </div>
        <div>
          <label className="block text-xs text-slate-500 mb-1">{t("country")}</label>
          <select
            value={country ?? "SE"}
            onChange={(e) => setCountry(e.target.value)}
            disabled={isBusy}
            className="w-full border border-slate-200 rounded px-2 py-1 text-xs text-slate-700 disabled:bg-slate-50"
          >
            <option value="SE">{t("sweden")}</option>
            <option value="NO">{t("norway")}</option>
            <option value="FI">{t("finland")}</option>
            <option value="DK">{t("denmark")}</option>
            <option value="CH">{t("switzerland")}</option>
            <option value="AT">{t("austria")}</option>
            <option value="DE">{t("germany")}</option>
            <option value="GB">{t("unitedKingdom")}</option>
            <option value="CZ">{t("czechRepublic")}</option>
            <option value="FR">{t("france")}</option>
            <option value="IT">{t("italy")}</option>
            <option value="SK">{t("slovakia")}</option>
          </select>
        </div>
      </div>

      {/* Bottom row: public checkbox + action buttons */}
      <div className="mt-3 flex items-center gap-3">
        <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={isPublic ?? false}
            onChange={(e) => setIsPublic(e.target.checked)}
            disabled={isBusy}
            className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
          />
          {t("publicCompetition")}
        </label>

        <div className="ml-auto flex items-center gap-2">
          {!running && (
            <button
              onClick={() =>
                saveMut.mutate({
                  intervalSeconds: intervalSeconds ?? 30,
                  country: country ?? "SE",
                  isPublic: isPublic ?? false,
                })
              }
              disabled={isBusy}
              className="text-xs text-slate-500 hover:text-slate-700 disabled:opacity-50"
            >
              {t("save")}
            </button>
          )}
          {tavid && (
            <button
              onClick={() => pushNowMut.mutate()}
              disabled={isBusy}
              className="flex items-center gap-1 px-3 py-1 text-xs font-medium text-white bg-orange-500 hover:bg-orange-600 rounded-md disabled:opacity-50 transition-colors"
            >
              {pushNowMut.isPending ? (
                <span className="inline-block w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin" />
              ) : (
                <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                    d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                </svg>
              )}
              {t("pushNow")}
            </button>
          )}
        </div>
      </div>

      {/* Push result */}
      {pushNowMut.isSuccess && pushNowMut.data && (
        <div className="mt-2 text-xs text-emerald-600">
          {t("pushedStats", { runners: pushNowMut.data.stats.runners, results: pushNowMut.data.stats.results, splitcontrols: pushNowMut.data.stats.splitcontrols })}
        </div>
      )}

      {/* Enable error */}
      {(enableMut.isError || disableMut.isError) && (
        <div className="mt-2 text-xs text-red-600">
          {enableMut.error?.message ?? disableMut.error?.message}
        </div>
      )}

      {/* First-time help */}
      {!tavid && !running && (
        <p className="mt-2 text-xs text-slate-400">
          {t("liveresultsHelp")}
        </p>
      )}
    </div>
  );
}

// ─── Online Input (ROC) Panel ─────────────────────────────────

const SPECIAL_PUNCH_OPTIONS = [
  { value: 1, key: "specialStart" },
  { value: 2, key: "specialFinish" },
  { value: 3, key: "specialCheck" },
] as const;

function OnlineInputPanel() {
  const { t } = useTranslation("event");
  const timeAgo = useTimeAgo();

  const config = trpc.onlineInput.getConfig.useQuery(undefined, { refetchInterval: 5000 });
  const status = trpc.onlineInput.getStatus.useQuery(undefined, { refetchInterval: 5000 });

  const refetchAll = () => {
    config.refetch();
    status.refetch();
  };

  const enableMut = trpc.onlineInput.enable.useMutation({ onSuccess: refetchAll });
  const disableMut = trpc.onlineInput.disable.useMutation({ onSuccess: refetchAll });
  const saveMut = trpc.onlineInput.saveConfig.useMutation({ onSuccess: () => config.refetch() });
  const pollNowMut = trpc.onlineInput.pollNow.useMutation({ onSuccess: refetchAll });
  const clearLastIdMut = trpc.onlineInput.clearLastId.useMutation({ onSuccess: () => config.refetch() });
  const addMappingMut = trpc.onlineInput.addMapping.useMutation({ onSuccess: () => config.refetch() });
  const removeMappingMut = trpc.onlineInput.removeMapping.useMutation({ onSuccess: () => config.refetch() });

  const [unitId, setUnitId] = useState<string | null>(null);
  const [endpointUrl, setEndpointUrl] = useState<string | null>(null);
  const [intervalSeconds, setIntervalSeconds] = useState<number | null>(null);
  const [newCode, setNewCode] = useState("");
  const [newTarget, setNewTarget] = useState<1 | 2 | 3>(1);

  useEffect(() => {
    if (config.data && unitId === null) {
      setUnitId(config.data.unitId);
      setEndpointUrl(config.data.endpointUrl);
      setIntervalSeconds(config.data.intervalSeconds);
    }
  }, [config.data, unitId]);

  const running = status.data?.running ?? false;
  const isBusy =
    enableMut.isPending ||
    disableMut.isPending ||
    saveMut.isPending ||
    pollNowMut.isPending ||
    clearLastIdMut.isPending;

  const dirty =
    config.data !== undefined &&
    (unitId !== config.data.unitId ||
      endpointUrl !== config.data.endpointUrl ||
      intervalSeconds !== config.data.intervalSeconds);

  const saveCurrent = async () => {
    await saveMut.mutateAsync({
      unitId: unitId ?? "",
      endpointUrl: endpointUrl ?? "",
      intervalSeconds: intervalSeconds ?? 10,
    });
  };

  const handleToggle = async () => {
    if (running) {
      disableMut.mutate();
    } else {
      if (dirty) {
        await saveCurrent();
      }
      enableMut.mutate();
    }
  };

  const handleAddMapping = () => {
    const code = parseInt(newCode, 10);
    if (!Number.isFinite(code) || code <= 0) return;
    addMappingMut.mutate({ rawCode: code, target: newTarget });
    setNewCode("");
  };

  const mapping = config.data?.mapping ?? {};
  const mappingEntries = Object.entries(mapping)
    .map(([k, v]) => [parseInt(k, 10), v as 1 | 2 | 3] as const)
    .sort(([a], [b]) => a - b);

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4">
      {/* Header */}
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <svg className="w-4 h-4 text-purple-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
              d="M5.636 18.364a9 9 0 010-12.728m12.728 0a9 9 0 010 12.728m-9.9-2.829a5 5 0 010-7.07m7.072 0a5 5 0 010 7.07M13 12a1 1 0 11-2 0 1 1 0 012 0z" />
          </svg>
          <span className="text-sm font-semibold text-slate-800">{t("onlineInput.title")}</span>
        </div>
        <button
          onClick={() => void handleToggle()}
          disabled={isBusy || !unitId}
          className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none ${running ? "bg-green-500" : "bg-slate-200"
            } disabled:opacity-50`}
        >
          <span
            className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${running ? "translate-x-6" : "translate-x-1"
              }`}
          />
        </button>
      </div>

      {/* Live status bar */}
      {running && (
        <div className="mb-3 flex items-center gap-2 text-xs text-slate-500">
          <span className="inline-block w-2 h-2 rounded-full bg-green-400 animate-pulse" />
          <span>{t("live")}</span>
          {status.data?.lastPoll && (
            <span className="text-slate-400">
              · {t("onlineInput.lastPoll", { ago: timeAgo(status.data.lastPoll) })}
              {" · "}
              {t("onlineInput.totalPolls", { count: status.data.pollCount })}
              {" · "}
              {t("onlineInput.totalImported", { count: status.data.punchesImported })}
            </span>
          )}
        </div>
      )}

      {/* Error */}
      {status.data?.lastError && (
        <div className="mb-3 p-2 bg-red-50 border border-red-100 rounded text-xs text-red-600">
          {status.data.lastError}
        </div>
      )}

      {/* Form */}
      <div className="grid grid-cols-2 gap-3 text-sm">
        <div>
          <label className="block text-xs text-slate-500 mb-1">{t("onlineInput.protocol")}</label>
          <select
            value="roc"
            disabled
            className="w-full border border-slate-200 rounded px-2 py-1 text-xs text-slate-700 disabled:bg-slate-50"
          >
            <option value="roc">{t("onlineInput.protocolRoc")}</option>
          </select>
        </div>
        <div>
          <label className="block text-xs text-slate-500 mb-1">{t("onlineInput.unitId")}</label>
          <input
            type="text"
            value={unitId ?? ""}
            onChange={(e) => setUnitId(e.target.value)}
            disabled={running || isBusy}
            placeholder={t("onlineInput.unitIdPlaceholder")}
            className="w-full border border-slate-200 rounded px-2 py-1 text-xs text-slate-700 disabled:bg-slate-50 disabled:text-slate-400"
            data-testid="online-input-unit-id"
          />
        </div>
        <div className="col-span-2">
          <label className="block text-xs text-slate-500 mb-1">{t("onlineInput.endpointUrl")}</label>
          <input
            type="text"
            value={endpointUrl ?? ""}
            onChange={(e) => setEndpointUrl(e.target.value)}
            disabled={running || isBusy}
            className="w-full border border-slate-200 rounded px-2 py-1 text-xs font-mono text-slate-700 disabled:bg-slate-50 disabled:text-slate-400"
          />
        </div>
        <div>
          <label className="block text-xs text-slate-500 mb-1">{t("onlineInput.pollInterval")}</label>
          <select
            value={intervalSeconds ?? 10}
            onChange={(e) => setIntervalSeconds(parseInt(e.target.value, 10))}
            disabled={running || isBusy}
            className="w-full border border-slate-200 rounded px-2 py-1 text-xs text-slate-700 disabled:bg-slate-50 disabled:text-slate-400"
          >
            <option value={5}>{t("seconds", { count: 5 })}</option>
            <option value={10}>{t("seconds", { count: 10 })}</option>
            <option value={15}>{t("seconds", { count: 15 })}</option>
            <option value={30}>{t("seconds", { count: 30 })}</option>
            <option value={60}>{t("seconds", { count: 60 })}</option>
          </select>
        </div>
        <div>
          <label className="block text-xs text-slate-500 mb-1">{t("onlineInput.lastId")}</label>
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs text-slate-600">
              {config.data?.lastId ?? 0}
            </span>
            <button
              onClick={() => clearLastIdMut.mutate()}
              disabled={isBusy || (config.data?.lastId ?? 0) === 0}
              className="text-xs text-slate-500 hover:text-slate-700 disabled:opacity-50"
              title={t("onlineInput.resetLastIdHelp")}
              data-testid="online-input-reset-last-id"
            >
              {t("onlineInput.resetLastId")}
            </button>
          </div>
        </div>
      </div>

      {/* Action buttons */}
      <div className="mt-3 flex items-center gap-2">
        <div className="ml-auto flex items-center gap-2">
          {!running && dirty && (
            <button
              onClick={() => void saveCurrent()}
              disabled={isBusy}
              className="text-xs text-slate-500 hover:text-slate-700 disabled:opacity-50"
              data-testid="online-input-save"
            >
              {t("save")}
            </button>
          )}
          <button
            onClick={() => pollNowMut.mutate()}
            disabled={isBusy || !unitId}
            className="flex items-center gap-1 px-3 py-1 text-xs font-medium text-white bg-purple-500 hover:bg-purple-600 rounded-md disabled:opacity-50 transition-colors"
            data-testid="online-input-poll-now"
          >
            {pollNowMut.isPending ? (
              <span className="inline-block w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin" />
            ) : (
              <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                  d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
            )}
            {t("onlineInput.pollNow")}
          </button>
        </div>
      </div>

      {/* Poll result */}
      {pollNowMut.isSuccess && pollNowMut.data && (
        <div className="mt-2 text-xs text-emerald-600">
          {t("onlineInput.pollStats", {
            fetched: pollNowMut.data.stats.fetched,
            inserted: pollNowMut.data.stats.inserted,
          })}
        </div>
      )}

      {/* Mutation errors */}
      {(enableMut.isError || disableMut.isError || saveMut.isError || pollNowMut.isError) && (
        <div className="mt-2 text-xs text-red-600">
          {enableMut.error?.message ??
            disableMut.error?.message ??
            saveMut.error?.message ??
            pollNowMut.error?.message}
        </div>
      )}

      {/* Control mapping */}
      <div className="mt-4 pt-4 border-t border-slate-100">
        <h4 className="text-xs font-semibold text-slate-700 mb-2">
          {t("onlineInput.mappingTitle")}
        </h4>
        <p className="text-xs text-slate-500 mb-3">{t("onlineInput.mappingHelp")}</p>

        {mappingEntries.length > 0 && (
          <div className="mb-3 space-y-1">
            {mappingEntries.map(([code, target]) => (
              <div
                key={code}
                className="flex items-center gap-2 text-xs bg-slate-50 rounded px-2 py-1"
                data-testid={`online-input-mapping-${code}`}
              >
                <span className="font-mono w-12 text-slate-700">{code}</span>
                <span className="text-slate-400">→</span>
                <span className="text-slate-700">
                  {t(`onlineInput.${SPECIAL_PUNCH_OPTIONS.find((o) => o.value === target)?.key ?? "specialStart"}`)}
                </span>
                <button
                  onClick={() => removeMappingMut.mutate({ rawCode: code })}
                  disabled={isBusy}
                  className="ml-auto text-slate-400 hover:text-red-600 disabled:opacity-50"
                  aria-label={t("onlineInput.removeMapping")}
                >
                  <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="flex items-center gap-2">
          <input
            type="number"
            value={newCode}
            onChange={(e) => setNewCode(e.target.value)}
            placeholder={t("onlineInput.mappingCodePlaceholder")}
            min={1}
            max={1023}
            className="w-24 border border-slate-200 rounded px-2 py-1 text-xs font-mono text-slate-700"
            data-testid="online-input-new-code"
          />
          <select
            value={newTarget}
            onChange={(e) => setNewTarget(parseInt(e.target.value, 10) as 1 | 2 | 3)}
            className="border border-slate-200 rounded px-2 py-1 text-xs text-slate-700"
            data-testid="online-input-new-target"
          >
            {SPECIAL_PUNCH_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {t(`onlineInput.${o.key}`)}
              </option>
            ))}
          </select>
          <button
            onClick={handleAddMapping}
            disabled={isBusy || !newCode}
            className="text-xs px-2 py-1 bg-slate-100 hover:bg-slate-200 rounded disabled:opacity-50"
            data-testid="online-input-add-mapping"
          >
            {t("onlineInput.addMapping")}
          </button>
        </div>
      </div>

      {/* First-time help */}
      {!unitId && !running && (
        <p className="mt-3 text-xs text-slate-400">{t("onlineInput.help")}</p>
      )}
    </div>
  );
}

// ─── Club Sync Panel ────────────────────────────────────────

// ─── Registration & Payment Settings ────────────────────────

const ALL_PAYMENT_METHODS = [
  { key: "billed", labelKey: "paymentInvoice" },
  { key: "on-site", labelKey: "paymentOnSite" },
  { key: "card", labelKey: "paymentCard" },
  { key: "swish", labelKey: "paymentSwish" },
  { key: "cash", labelKey: "paymentCash" },
] as const;

type MethodItem = { key: string; enabled: boolean };

function buildOrderedList(enabledKeys: string[]): MethodItem[] {
  const items: MethodItem[] = enabledKeys.map((key) => ({ key, enabled: true }));
  for (const { key } of ALL_PAYMENT_METHODS) {
    if (!enabledKeys.includes(key)) items.push({ key, enabled: false });
  }
  return items;
}

function RegistrationPaymentSettings() {
  const { t } = useTranslation("event");
  const config = trpc.competition.getRegistrationConfig.useQuery();
  const updateConfig = trpc.competition.setRegistrationConfig.useMutation({
    onSuccess: () => config.refetch(),
  });
  const cardFeeQuery = trpc.competition.getCardFee.useQuery();
  const setCardFee = trpc.competition.setCardFee.useMutation({
    onSuccess: () => cardFeeQuery.refetch(),
  });
  const [cardFeeInput, setCardFeeInput] = useState("");

  const [items, setItems] = useState<MethodItem[]>([]);
  const [swishNumber, setSwishNumber] = useState("");
  const initialized = useRef(false);
  const cardFeeInitialized = useRef(false);

  useEffect(() => {
    if (!config.data || initialized.current) return;
    initialized.current = true;
    setItems(buildOrderedList(config.data.paymentMethods));
    setSwishNumber(config.data.swishNumber);
  }, [config.data]);

  useEffect(() => {
    if (cardFeeQuery.data === undefined || cardFeeInitialized.current) return;
    cardFeeInitialized.current = true;
    setCardFeeInput(String(cardFeeQuery.data.cardFee));
  }, [cardFeeQuery.data]);

  const save = (patch: Parameters<typeof updateConfig.mutate>[0]) => {
    updateConfig.mutate(patch);
  };

  const saveItems = (next: MethodItem[]) => {
    setItems(next);
    save({ paymentMethods: next.filter((m) => m.enabled).map((m) => m.key) });
  };

  const toggleMethod = (key: string) => {
    const next = items.map((m) => m.key === key ? { ...m, enabled: !m.enabled } : m);
    saveItems(next);
  };

  const moveItem = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    [next[idx], next[target]] = [next[target], next[idx]];
    saveItems(next);
  };

  const labelMap = Object.fromEntries(ALL_PAYMENT_METHODS.map(({ key, labelKey }) => [key, labelKey]));
  const firstEnabled = items.find((m) => m.enabled)?.key;

  return (
    <div>
      <h2 className="text-sm font-semibold text-slate-500 uppercase tracking-wider mb-3">
        {t("registrationSettings")}
      </h2>
      <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-2">
            {t("paymentMethods")}
          </label>
          <div className="space-y-1">
            {items.map((item, idx) => (
              <div
                key={item.key}
                className={`flex items-center gap-2 px-3 py-1.5 rounded-lg border transition-colors ${
                  item.enabled
                    ? "bg-blue-50/50 border-blue-200"
                    : "border-slate-100 bg-slate-50/50"
                }`}
              >
                <button
                  type="button"
                  onClick={() => moveItem(idx, -1)}
                  disabled={idx === 0}
                  className="text-slate-400 hover:text-slate-600 disabled:opacity-20 cursor-pointer disabled:cursor-default text-xs leading-none"
                  aria-label="Move up"
                >▲</button>
                <button
                  type="button"
                  onClick={() => moveItem(idx, 1)}
                  disabled={idx === items.length - 1}
                  className="text-slate-400 hover:text-slate-600 disabled:opacity-20 cursor-pointer disabled:cursor-default text-xs leading-none"
                  aria-label="Move down"
                >▼</button>
                <label className="flex items-center gap-2 flex-1 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={item.enabled}
                    onChange={() => toggleMethod(item.key)}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                  />
                  <span className={`text-sm ${item.enabled ? "text-slate-700 font-medium" : "text-slate-400"}`}>
                    {t(labelMap[item.key] ?? item.key)}
                  </span>
                </label>
                {item.key === firstEnabled && (
                  <span className="text-xs text-blue-500 font-medium">{t("defaultMethod")}</span>
                )}
              </div>
            ))}
          </div>
        </div>

        {items.some((m) => m.key === "swish" && m.enabled) && (
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              {t("swishNumber")}
            </label>
            <input
              type="text"
              value={swishNumber}
              onChange={(e) => setSwishNumber(e.target.value)}
              onBlur={() => save({ swishNumber })}
              placeholder={t("swishNumberPlaceholder")}
              className="w-full max-w-xs px-3 py-1.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <p className="text-xs text-slate-400 mt-1">
              {t("swishPaymentMessage")}
            </p>
          </div>
        )}

        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">
            {t("rentalCardFee")}
          </label>
          <input
            type="number"
            min={0}
            value={cardFeeInput}
            onChange={(e) => setCardFeeInput(e.target.value)}
            onBlur={() => {
              const val = parseInt(cardFeeInput, 10);
              if (!isNaN(val) && val >= 0) setCardFee.mutate({ cardFee: val });
            }}
            data-testid="rental-card-fee-input"
            className="w-28 px-3 py-1.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <p className="text-xs text-slate-400 mt-1">
            {t("rentalCardFeeHelp")}
          </p>
        </div>
      </div>
    </div>
  );
}

function ReceiptSettings() {
  const { t } = useTranslation("event");
  const config = trpc.competition.getRegistrationConfig.useQuery();
  const updateConfig = trpc.competition.setRegistrationConfig.useMutation({
    onSuccess: () => config.refetch(),
  });

  const [orgNumber, setOrgNumber] = useState("");
  const [vatExempt, setVatExempt] = useState(true);
  const [friskvardNote, setFriskvardNote] = useState(false);
  const [printReceipt, setPrintReceipt] = useState(false);
  const [regReceiptMsg, setRegReceiptMsg] = useState("");
  const [finishReceiptMsg, setFinishReceiptMsg] = useState("");
  const initialized = useRef(false);

  useEffect(() => {
    if (!config.data || initialized.current) return;
    initialized.current = true;
    setOrgNumber(config.data.orgNumber);
    setVatExempt(config.data.vatExempt);
    setFriskvardNote(config.data.receiptFriskvardNote);
    setPrintReceipt(config.data.printRegistrationReceipt);
    setRegReceiptMsg(config.data.registrationReceiptMessage);
    setFinishReceiptMsg(config.data.finishReceiptMessage);
  }, [config.data]);

  const save = (patch: Parameters<typeof updateConfig.mutate>[0]) => {
    updateConfig.mutate(patch);
  };

  return (
    <div>
      <h2 className="text-sm font-semibold text-slate-500 uppercase tracking-wider mb-3">
        {t("receiptSettings")}
      </h2>
      <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">
            {t("orgNumber")}
          </label>
          <input
            type="text"
            value={orgNumber}
            onChange={(e) => setOrgNumber(e.target.value)}
            onBlur={() => save({ orgNumber })}
            placeholder={t("orgNumberPlaceholder")}
            className="w-full max-w-xs px-3 py-1.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <p className="text-xs text-slate-400 mt-1">
            {t("orgNumberHelp")}
          </p>
        </div>

        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={vatExempt}
            onChange={(e) => {
              setVatExempt(e.target.checked);
              save({ vatExempt: e.target.checked });
            }}
            className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
          />
          <span className="text-sm text-slate-700">{t("vatExempt")}</span>
        </label>

        {orgNumber && (
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={friskvardNote}
              onChange={(e) => {
                setFriskvardNote(e.target.checked);
                save({ receiptFriskvardNote: e.target.checked });
              }}
              className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
            />
            <span className="text-sm text-slate-700">{t("friskvardNote")}</span>
          </label>
        )}

        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={printReceipt}
            onChange={(e) => {
              setPrintReceipt(e.target.checked);
              save({ printRegistrationReceipt: e.target.checked });
            }}
            className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
          />
          <span className="text-sm text-slate-700">{t("printRegistrationReceipt")}</span>
        </label>

        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">
            {t("registrationReceiptMessage")} <span className="text-slate-400 font-normal">({t("registrationReceiptMessageOptional")})</span>
          </label>
          <textarea
            value={regReceiptMsg}
            onChange={(e) => setRegReceiptMsg(e.target.value)}
            onBlur={() => save({ registrationReceiptMessage: regReceiptMsg })}
            placeholder={t("registrationReceiptPlaceholder")}
            rows={2}
            className="w-full px-3 py-1.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">
            {t("finishReceiptMessage")} <span className="text-slate-400 font-normal">({t("finishReceiptMessageOptional")})</span>
          </label>
          <textarea
            value={finishReceiptMsg}
            onChange={(e) => setFinishReceiptMsg(e.target.value)}
            onBlur={() => save({ finishReceiptMessage: finishReceiptMsg })}
            placeholder={t("finishReceiptPlaceholder")}
            rows={2}
            className="w-full px-3 py-1.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none"
          />
        </div>
      </div>
    </div>
  );
}

// ─── Club Sync ──────────────────────────────────────────────

function ClubSyncPanel(_props: { env?: string }) {
  const { t } = useTranslation("event");
  const syncStatus = trpc.eventor.syncStatus.useQuery();
  const syncMutation = trpc.eventor.syncClubs.useMutation();

  if (!syncStatus.data?.apiKeyConfigured) return null;

  return (
    <div className="bg-emerald-50 rounded-xl border border-emerald-200 p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-emerald-100 flex items-center justify-center flex-shrink-0">
            <svg className="w-4 h-4 text-emerald-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
            </svg>
          </div>
          <div>
            <div className="text-sm font-semibold text-slate-900">
              {t("clubSync")}
            </div>
            <div className="text-xs text-slate-500">
              {t("clubSyncDescription")}
            </div>
          </div>
        </div>

        <button
          onClick={() => syncMutation.mutate()}
          disabled={syncMutation.isPending}
          className="px-4 py-2 bg-emerald-600 text-white text-sm font-medium rounded-lg hover:bg-emerald-700 disabled:opacity-50 transition-colors cursor-pointer flex items-center gap-2"
        >
          {syncMutation.isPending ? (
            <>
              <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
              {t("syncing")}
            </>
          ) : (
            <>
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
              {t("syncClubs")}
            </>
          )}
        </button>
      </div>

      {syncMutation.isSuccess && syncMutation.data && (
        <div className="mt-3 p-3 bg-white rounded-lg border border-emerald-100 text-xs text-slate-600">
          <span className="font-medium text-green-700">{t("syncComplete")}</span>{" "}
          {t("clubSyncComplete", { added: syncMutation.data.added, updated: syncMutation.data.updated, total: syncMutation.data.total })}
        </div>
      )}

      {syncMutation.isError && (
        <div className="mt-3 p-3 bg-red-50 rounded-lg border border-red-100 text-xs text-red-600">
          {t("syncFailed", { message: syncMutation.error.message })}
        </div>
      )}
    </div>
  );
}

// ─── Google Sheets Backup ────────────────────────────────────

const APPS_SCRIPT_TEMPLATE = `function doPost(e) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var data = JSON.parse(e.postData.contents);
  var sheetName = data.sheet || "Readouts";
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) sheet = ss.insertSheet(sheetName);

  if (sheetName === "Registrations") {
    if (sheet.getLastRow() === 0) {
      sheet.appendRow(["Timestamp","RunnerId","Name","Class","Club","CardNo",
        "StartNo","BirthYear","Sex","Nationality","Phone","Fee","Paid","PayMode"]);
    }
    sheet.appendRow([data.timestamp, data.runnerId, data.name, data.className,
      data.clubName, data.cardNo, data.startNo, data.birthYear, data.sex,
      data.nationality, data.phone, data.fee, data.paid, data.payMode]);
  } else {
    if (sheet.getLastRow() === 0) {
      sheet.appendRow(["Timestamp","CardNo","CardType","Runner","Class","Club",
        "StartNo","CheckTime","StartTime","FinishTime","PunchCount","Punches",
        "PunchesRelevant","BatteryVoltage"]);
    }
    sheet.appendRow([data.timestamp, data.cardNo, data.cardType, data.runnerName,
      data.className, data.clubName, data.startNo, data.checkTime, data.startTime,
      data.finishTime, data.punchCount, data.punches, data.punchesRelevant,
      data.batteryVoltage]);
  }

  return ContentService.createTextOutput('{"status":"ok"}')
    .setMimeType(ContentService.MimeType.JSON);
}`;

// ─── Event Backup (pg_dump download) ────────────────────────

function DatabaseBackup({ nameId }: { nameId: string }) {
  const { t } = useTranslation("event");
  const href = `/api/backup/event?name=${encodeURIComponent(nameId)}`;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A dump that cannot start answers an error; one that fails midway
  // aborts the transfer. Either way the download rejects: say so.
  const download = async () => {
    setBusy(true);
    setError(null);
    try {
      await downloadSameOriginFile(href);
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      let message = text;
      try {
        message = (JSON.parse(text) as { error?: string }).error ?? text;
      } catch {
        // Not JSON: the text as it is.
      }
      setError(message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <h2 className="text-sm font-semibold text-slate-500 uppercase tracking-wider mb-3">
        {t("databaseBackup")}
      </h2>
      <div className="bg-white rounded-xl border border-slate-200 p-5">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-lg bg-slate-100 flex items-center justify-center flex-shrink-0">
            <svg className="w-5 h-5 text-slate-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s8 1.79 8 4" />
            </svg>
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-sm font-semibold text-slate-900">
              {t("databaseBackup")}
            </div>
            <div className="text-xs text-slate-500">
              {t("databaseBackupDescription")}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void download()}
            disabled={busy}
            className="inline-flex items-center gap-2 px-4 py-2 bg-slate-700 text-white text-sm font-medium rounded-lg hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-60 disabled:cursor-wait"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
            </svg>
            {busy ? t("downloadBackupBusy") : t("downloadBackup")}
          </button>
        </div>
        {error && (
          <p role="alert" data-testid="backup-error" className="mt-3 text-sm text-red-600">
            {t("downloadBackupFailed", { message: error })}
          </p>
        )}
      </div>
    </div>
  );
}

function GoogleSheetsBackup() {
  const { t } = useTranslation("event");
  const config = trpc.competition.getGoogleSheetsConfig.useQuery();
  const setConfig = trpc.competition.setGoogleSheetsConfig.useMutation({
    onSuccess: () => config.refetch(),
  });
  const testWebhook = trpc.competition.testGoogleSheetsWebhook.useMutation();

  const [url, setUrl] = useState("");
  const [showInstructions, setShowInstructions] = useState(false);
  const [copyLabel, setCopyLabel] = useState<string | null>(null);
  const [saveLabel, setSaveLabel] = useState<string | null>(null);
  const initialized = useRef(false);

  useEffect(() => {
    if (!config.data || initialized.current) return;
    initialized.current = true;
    setUrl(config.data.webhookUrl);
  }, [config.data]);

  const handleSave = () => {
    setConfig.mutate({ webhookUrl: url }, {
      onSuccess: () => {
        setSaveLabel(t("saved"));
        setTimeout(() => setSaveLabel(null), 2000);
      },
    });
  };

  const handleTest = () => {
    if (!url) return;
    testWebhook.mutate({ webhookUrl: url });
  };

  const handleCopy = async () => {
    await navigator.clipboard.writeText(APPS_SCRIPT_TEMPLATE);
    setCopyLabel(t("copied"));
    setTimeout(() => setCopyLabel(null), 2000);
  };

  const isConfigured = !!config.data?.webhookUrl;

  return (
    <div>
      <h2 className="text-sm font-semibold text-slate-500 uppercase tracking-wider mb-3">
        {t("googleSheetsBackup")}
      </h2>
      <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-lg bg-green-50 flex items-center justify-center flex-shrink-0">
            <svg className="w-5 h-5 text-green-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 15a4 4 0 004 4h9a5 5 0 10-.1-9.999 5.002 5.002 0 10-9.78 2.096A4.001 4.001 0 003 15z" />
            </svg>
          </div>
          <div className="flex-1">
            <div className="text-sm font-semibold text-slate-900">
              {t("googleSheetsBackup")}
            </div>
            <div className="text-xs text-slate-500">
              {t("googleSheetsDescription")}
            </div>
          </div>
          {isConfigured && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-green-50 text-green-700">
              <span className="w-1.5 h-1.5 rounded-full bg-green-500" />
              Active
            </span>
          )}
        </div>

        {/* URL input + buttons */}
        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">
            {t("webhookUrl")}
          </label>
          <div className="flex gap-2">
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={t("webhookUrlPlaceholder")}
              className="flex-1 px-3 py-1.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <button
              onClick={handleSave}
              disabled={setConfig.isPending}
              className="px-3 py-1.5 bg-blue-600 text-white text-sm font-medium rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors cursor-pointer"
            >
              {saveLabel ?? t("save")}
            </button>
            <button
              onClick={handleTest}
              disabled={!url || testWebhook.isPending}
              className="px-3 py-1.5 bg-slate-100 text-slate-700 text-sm font-medium rounded-lg hover:bg-slate-200 disabled:opacity-50 transition-colors cursor-pointer"
            >
              {testWebhook.isPending ? t("testing") : t("testConnection")}
            </button>
          </div>
        </div>

        {/* Test result */}
        {testWebhook.isSuccess && testWebhook.data.ok && (
          <div className="p-3 bg-green-50 rounded-lg border border-green-100 text-xs text-green-700">
            {t("testSuccess")}
          </div>
        )}
        {testWebhook.isSuccess && !testWebhook.data.ok && (
          <div className="p-3 bg-red-50 rounded-lg border border-red-100 text-xs text-red-600">
            {t("testFailed", { message: testWebhook.data.error || `HTTP ${testWebhook.data.status}` })}
          </div>
        )}
        {testWebhook.isError && (
          <div className="p-3 bg-red-50 rounded-lg border border-red-100 text-xs text-red-600">
            {t("testFailed", { message: testWebhook.error.message })}
          </div>
        )}

        {/* Setup instructions */}
        <button
          onClick={() => setShowInstructions(!showInstructions)}
          className="text-xs text-blue-600 hover:text-blue-700 font-medium cursor-pointer"
        >
          {showInstructions ? "▾" : "▸"} {t("setupInstructions")}
        </button>

        {showInstructions && (
          <div className="p-4 bg-slate-50 rounded-lg border border-slate-200 space-y-2 text-xs text-slate-600">
            <p>{t("setupStep1")}</p>
            <p>{t("setupStep2")}</p>
            <p>{t("setupStep3")}</p>
            <p>{t("setupStep4")}</p>
            <p>{t("setupStep5")}</p>
            <p>{t("setupStep6")}</p>

            <div className="mt-3">
              <div className="flex items-center justify-between mb-1">
                <span className="font-medium text-slate-700">Apps Script:</span>
                <button
                  onClick={handleCopy}
                  className="text-xs text-blue-600 hover:text-blue-700 font-medium cursor-pointer"
                >
                  {copyLabel ?? t("copyScript")}
                </button>
              </div>
              <pre className="p-3 bg-white rounded border border-slate-200 text-[11px] text-slate-700 overflow-x-auto whitespace-pre-wrap">
                {APPS_SCRIPT_TEMPLATE}
              </pre>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

