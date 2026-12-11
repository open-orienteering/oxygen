import { useState, useMemo, useCallback, useEffect, useRef } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { trpc } from "../lib/trpc";
import {
  ControlStatus,
  controlStatusLabel,
  CONTROL_STATUS_OPTIONS,
  type ControlStatusValue,
  type ControlInfo,
  type ControlUnit,
  type RadioType,
  type AirPlusOverride,
  type AutosendMode,
} from "@oxygen/shared";
import { useNumericSearchParam } from "../hooks/useSearchParam";
import { SortHeader } from "../components/SortHeader";
import { useSort } from "../hooks/useSort";
import { MapSlot } from "../components/MapSlot";
import { BulkActionBar } from "../components/BulkActionBar";
import { useDeviceManager } from "../context/DeviceManager";
import { STATION_MODE } from "../lib/si-protocol";
import { toRecordProgrammingInput } from "../lib/control-programming-payload";
import {
  resolveAutosendMode,
  statusSupportsAutosend,
} from "../lib/control-station-config";
import {
  compareByControlNumber,
  sortByControlNumber,
} from "../lib/control-order";
import { StructuredSearchBar } from "../components/structured-search/StructuredSearchBar";
import { useStructuredSearch } from "../hooks/useStructuredSearch";
import {
  createControlAnchors,
  controlFieldState,
  type ControlFieldState,
  buildControlOrdinals,
  focusedCourse,
  courseControlPositions,
} from "../lib/structured-search/anchors/control-anchors";
import { runBackupFlow } from "../lib/backup-readout";
import { ControlStatusHelp } from "../components/ControlStatusHelp";

// ─── Types ────────────────────────────────────────────────

type StationMode = null | "programming" | "readout";

interface ProgramResult {
  controlId: number;
  code: number;
  batteryVoltage: number;
  batteryCapMah?: number; // battery capacity consumed %
  batteryLow: boolean;
  success: boolean;
  error?: string;
  timeDriftMs?: number | null;
  backupCleared?: number;
  poweredOff?: boolean;
  timestamp: Date;
}

// ─── Main component ──────────────────────────────────────

export function ControlsPage() {
  const { t } = useTranslation("controls");
  const [expandedId, setExpandedId] = useNumericSearchParam("control");
  const [showCreateForm, setShowCreateForm] = useState(false);

  // Multi-select
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());

  // Station mode
  const [stationMode, setStationMode] = useState<StationMode>(null);

  const utils = trpc.useUtils();

  // Course control sequences drive the ordinal: filter (position of a
  // control within a course, negative = counted from the finish).
  const courses = trpc.course.list.useQuery(undefined, {
    staleTime: Number.POSITIVE_INFINITY,
  });
  const ordinalsById = useMemo(
    () => buildControlOrdinals(courses.data ?? []),
    [courses.data],
  );

  // Field marks (docs/course-editor.md §9 "Field tasks", slice L): placed in the forest, collected.
  const fieldMarks = trpc.fieldMark.list.useQuery();
  const marksById = useMemo(
    () => new Map((fieldMarks.data?.controls ?? []).map((m) => [m.controlId, m])),
    [fieldMarks.data],
  );
  const anchors = useMemo(
    () => createControlAnchors((key) => t(key as never), ordinalsById, courses.data, marksById),
    [t, ordinalsById, courses.data, marksById],
  );
  const { tokens, setTokens, filterItems } = useStructuredSearch<ControlInfo>(
    anchors,
    ["name", "codes"],
  );

  const controls = trpc.control.list.useQuery();

  const airPlusConfig = trpc.control.getAirPlusConfig.useQuery();

  const deleteMutation = trpc.control.delete.useMutation({
    onSuccess: () => {
      utils.control.list.invalidate();
      utils.control.detail.invalidate();
    },
  });

  const upsertConfigMutation = trpc.control.upsertConfig.useMutation({
    onSuccess: () => {
      utils.control.list.invalidate();
      utils.control.detail.invalidate();
    },
  });

  const setAirPlusMutation = trpc.control.setAirPlusConfig.useMutation({
    onSuccess: () => {
      utils.control.getAirPlusConfig.invalidate();
    },
  });

  const handleDelete = (id: number) => {
    if (window.confirm(t("removeConfirm", { id }))) {
      deleteMutation.mutate({ id });
    }
  };

  const handleToggleExpand = (id: number) => {
    setExpandedId(expandedId === id ? undefined : id);
  };

  // Multi-select handlers
  const toggleSelect = useCallback((id: number, e: React.MouseEvent) => {
    e.stopPropagation();
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // Bulk actions
  const handleBulkRadioType = (type: RadioType) => {
    if (selectedIds.size === 0) return;
    upsertConfigMutation.mutate({
      controlIds: Array.from(selectedIds),
      radioType: type,
    });
  };

  const handleBulkAirPlus = (value: AirPlusOverride) => {
    if (selectedIds.size === 0) return;
    upsertConfigMutation.mutate({
      controlIds: Array.from(selectedIds),
      airPlus: value,
    });
  };

  type Ctrl = NonNullable<typeof controls.data>[number];
  const comparators = useMemo(() => ({
    code: compareByControlNumber,
    name: (a: Ctrl, b: Ctrl) => a.name.localeCompare(b.name),
    codes: (a: Ctrl, b: Ctrl) => a.codes.localeCompare(b.codes),
    status: (a: Ctrl, b: Ctrl) => a.status - b.status,
    runners: (a: Ctrl, b: Ctrl) => a.runnerCount - b.runnerCount,
    radio: (a: Ctrl, b: Ctrl) =>
      (a.config?.radioType ?? "normal").localeCompare(b.config?.radioType ?? "normal"),
    checked: (a: Ctrl, b: Ctrl) =>
      (a.config?.checkedAt ?? "").localeCompare(b.config?.checkedAt ?? ""),
    placed: (a: Ctrl, b: Ctrl) => FIELD_ORDER[controlFieldState(marksById.get(a.id)) ?? "none"] - FIELD_ORDER[controlFieldState(marksById.get(b.id)) ?? "none"],
    // Battery: missing voltage sorts last in ascending order (large
    // sentinel) and first in descending — matches the table's "—" UX.
    battery: (a: Ctrl, b: Ctrl) => {
      const av = a.config?.batteryVoltage ?? Number.POSITIVE_INFINITY;
      const bv = b.config?.batteryVoltage ?? Number.POSITIVE_INFINITY;
      return av - bv;
    },
    // Type: distinct model names joined with " / " (same string the
    // UnitTypeSummary cell renders), case-insensitive locale sort.
    type: (a: Ctrl, b: Ctrl) =>
      unitTypeSortKey(a.units ?? []).localeCompare(unitTypeSortKey(b.units ?? [])),
  }), [marksById]);

  const filteredControls = useMemo(
    () => filterItems(controls.data ?? []),
    [controls.data, filterItems],
  );

  // One course picked with `course:` (a single, not negated filter that
  // names exactly one course): the list shows each control's place on that
  // course and is in course order until a column header is clicked.
  const focusCourse = useMemo(
    () => focusedCourse(tokens, courses.data ?? []),
    [tokens, courses.data],
  );
  // A newly picked course starts in course order: a column sort chosen
  // before (or on another course) is dropped when the picked course changes.
  const [, setSearchParams] = useSearchParams();
  const focusName = focusCourse?.name ?? null;
  const prevFocusName = useRef(focusName);
  useEffect(() => {
    if (prevFocusName.current === focusName) return;
    prevFocusName.current = focusName;
    if (focusName === null) return;
    setSearchParams(
      (prev) => {
        if (!prev.has("sort")) return prev;
        const p = new URLSearchParams(prev);
        p.delete("sort");
        return p;
      },
      { replace: true },
    );
  }, [focusName, setSearchParams]);
  const positionsById = useMemo(
    () => (focusCourse ? courseControlPositions(focusCourse.controls) : null),
    [focusCourse],
  );
  const sortComparators = useMemo(() => {
    if (!positionsById) return comparators;
    const first = (c: Ctrl) => positionsById.get(c.id)?.[0] ?? Number.MAX_SAFE_INTEGER;
    return { ...comparators, position: (a: Ctrl, b: Ctrl) => first(a) - first(b) };
  }, [comparators, positionsById]);
  const defaultSort = useMemo(
    () => ({ key: positionsById ? "position" : "code", dir: "asc" as const }),
    [positionsById],
  );
  const { sorted: items, sort, toggle } = useSort(filteredControls, defaultSort, sortComparators);

  // Select-all operates on the currently filtered/sorted view, not the full
  // dataset — declared after `items` so the closure captures it without a TDZ.
  const toggleSelectAll = useCallback(() => {
    const selectableIds = items.map((c) => c.id);
    setSelectedIds((prev) =>
      prev.size === selectableIds.length ? new Set() : new Set(selectableIds),
    );
  }, [items]);

  const selectableItems = items;

  return (
    <>
      {/* Toolbar */}
      <div className="flex flex-col sm:flex-row gap-3 mb-4">
        <StructuredSearchBar
          tokens={tokens}
          onTokensChange={setTokens}
          anchors={anchors}
          suggestionData={controls.data ?? []}
          placeholder={t("searchPlaceholder")}
        />
        <button
          onClick={() => setShowCreateForm(true)}
          className="px-4 py-2 bg-blue-600 text-white text-sm font-medium rounded-lg hover:bg-blue-700 transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap"
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
          </svg>
          {t("newControl")}
        </button>
      </div>

      {/* AIR+ toggle + station mode buttons. Both groups wrap so the row
          never runs past a phone screen: the station buttons drop to their
          own line, and inside each group the items reflow. */}
      <div
        data-testid="controls-toolbar"
        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 mb-4"
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="text-sm text-slate-500">
            {t("controlsCount", { count: items.length })}
          </span>
          <label className="flex items-center gap-2 text-sm">
            <span className="text-slate-600 font-medium">{t("airPlus")}</span>
            <button
              onClick={() => setAirPlusMutation.mutate({ enabled: !airPlusConfig.data?.airPlusEnabled })}
              className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors cursor-pointer ${
                airPlusConfig.data?.airPlusEnabled ? "bg-blue-600" : "bg-slate-300"
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
                  airPlusConfig.data?.airPlusEnabled ? "translate-x-4.5" : "translate-x-0.5"
                }`}
              />
            </button>
          </label>
          <label className="flex items-center gap-2 text-sm">
            <span className="text-slate-600 font-medium">{t("awake")}</span>
            <select
              value={airPlusConfig.data?.awakeHours ?? 6}
              onChange={(e) => setAirPlusMutation.mutate({ awakeHours: parseInt(e.target.value, 10) })}
              className="px-2 py-0.5 border border-slate-200 rounded-lg text-sm bg-white cursor-pointer"
            >
              {Array.from({ length: 12 }, (_, i) => i + 1).map((h) => (
                <option key={h} value={h}>{h}h</option>
              ))}
            </select>
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setStationMode(stationMode === "programming" ? null : "programming")}
            className={`px-3 py-1.5 text-sm font-medium rounded-lg transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap ${
              stationMode === "programming"
                ? "bg-blue-600 text-white"
                : "bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
            }`}
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
            {t("programControls")}
          </button>
          <button
            onClick={() => setStationMode(stationMode === "readout" ? null : "readout")}
            className={`px-3 py-1.5 text-sm font-medium rounded-lg transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap ${
              stationMode === "readout"
                ? "bg-amber-600 text-white"
                : "bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
            }`}
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
            </svg>
            {t("readControls")}
          </button>
        </div>
      </div>

      {/* Station panel */}
      {stationMode === "programming" && (
        <ProgrammingPanel
          controls={controls.data ?? []}
          airPlusEnabled={airPlusConfig.data?.airPlusEnabled ?? false}
          awakeHours={airPlusConfig.data?.awakeHours ?? 6}
          onProgrammed={() => utils.control.list.invalidate()}
          onClose={() => setStationMode(null)}
        />
      )}
      {stationMode === "readout" && (
        <ReadoutPanel
          controls={controls.data ?? []}
          onClose={() => setStationMode(null)}
        />
      )}

      {/* Create form */}
      {showCreateForm && (
        <CreateControlForm
          onClose={() => setShowCreateForm(false)}
          onCreated={() => {
            setShowCreateForm(false);
            utils.control.list.invalidate();
          }}
        />
      )}

      {/* Controls table */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        {controls.isLoading && (
          <div className="p-8 text-center">
            <div className="inline-block w-6 h-6 border-3 border-blue-200 border-t-blue-600 rounded-full animate-spin" />
          </div>
        )}
        {items.length === 0 && !controls.isLoading && (
          <div className="p-8 text-center text-slate-400 text-sm">
            {t("noControls")}
          </div>
        )}
        {items.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200">
                  <th className="px-3 py-2.5 w-10">
                    <input
                      type="checkbox"
                      checked={selectedIds.size > 0 && selectedIds.size === selectableItems.length}
                      ref={(el) => {
                        if (el) el.indeterminate = selectedIds.size > 0 && selectedIds.size < selectableItems.length;
                      }}
                      onChange={toggleSelectAll}
                      className="rounded border-slate-300 cursor-pointer"
                    />
                  </th>
                  {positionsById && (
                    <SortHeader label={t("coursePosition")} active={sort.key === "position"} direction={sort.dir} onClick={() => toggle("position")} className="w-14" />
                  )}
                  <SortHeader label={t("code")} active={sort.key === "code"} direction={sort.dir} onClick={() => toggle("code")} className="w-20" />
                  <SortHeader label={t("name")} active={sort.key === "name"} direction={sort.dir} onClick={() => toggle("name")} />
                  <SortHeader label={t("status")} active={sort.key === "status"} direction={sort.dir} onClick={() => toggle("status")} className="w-28" />
                  <SortHeader label={t("radio")} active={sort.key === "radio"} direction={sort.dir} onClick={() => toggle("radio")} className="w-28" />
                  <SortHeader label={t("runners")} active={sort.key === "runners"} direction={sort.dir} onClick={() => toggle("runners")} className="w-24" />
                  <SortHeader label={t("fieldState")} active={sort.key === "placed"} direction={sort.dir} onClick={() => toggle("placed")} className="w-24" />
                  <SortHeader label={t("checked")} active={sort.key === "checked"} direction={sort.dir} onClick={() => toggle("checked")} className="hidden lg:table-cell w-32" />
                  <SortHeader label={t("battery")} active={sort.key === "battery"} direction={sort.dir} onClick={() => toggle("battery")} className="hidden lg:table-cell w-24" />
                  <SortHeader label={t("type")} active={sort.key === "type"} direction={sort.dir} onClick={() => toggle("type")} className="hidden xl:table-cell w-32" />
                  <th className="px-4 py-2.5 text-right font-medium text-slate-500 w-24">{t("actions")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((ctrl) => (
                  <ControlRow
                    key={ctrl.id}
                    ctrl={ctrl}
                    expanded={expandedId === ctrl.id}
                    selected={selectedIds.has(ctrl.id)}
                    onToggleExpand={() => handleToggleExpand(ctrl.id)}
                    onToggleSelect={(e) => toggleSelect(ctrl.id, e)}
                    onDelete={() => handleDelete(ctrl.id)}
                    coursePositions={positionsById ? (positionsById.get(ctrl.id) ?? []) : undefined}
                    fieldState={controlFieldState(marksById.get(ctrl.id))}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Map — selection drives the filter when non-empty, otherwise the
          expanded row is highlighted as before. */}
      <MapSlot
        className="mt-6"
        fitToControls
        highlightControlId={selectedIds.size === 0 ? (expandedId ?? undefined) : undefined}
        highlightControlIds={selectedIds.size > 0 ? Array.from(selectedIds) : undefined}
      />

      {/* Bulk action bar — floating at bottom, same as Classes/Runners */}
      <BulkActionBar count={selectedIds.size} onDeselectAll={() => setSelectedIds(new Set())}>
        <select
          defaultValue=""
          onChange={(e) => {
            if (e.target.value) handleBulkRadioType(e.target.value as RadioType);
            e.target.value = "";
          }}
          className="px-3 py-1.5 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
        >
          <option value="" disabled>{t("setRadioType")}</option>
          <option value="normal">{t("normal")}</option>
          <option value="internal_radio">{t("internalRadio")}</option>
          <option value="public_radio">{t("publicRadio")}</option>
        </select>
        <select
          defaultValue=""
          onChange={(e) => {
            if (e.target.value) handleBulkAirPlus(e.target.value as AirPlusOverride);
            e.target.value = "";
          }}
          className="px-3 py-1.5 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
        >
          <option value="" disabled>{t("setAirPlus")}</option>
          <option value="default">{t("airPlusDefault")}</option>
          <option value="on">{t("airPlusOn")}</option>
          <option value="off">{t("airPlusOff")}</option>
        </select>
      </BulkActionBar>
    </>
  );
}

// ─── Control row ──────────────────────────────────────────

function ControlRow({
  ctrl,
  expanded,
  selected,
  onToggleExpand,
  onToggleSelect,
  onDelete,
  coursePositions,
  fieldState = null,
}: {
  ctrl: ControlInfo;
  /** Placed in the forest or collected (slice L). */
  fieldState?: ControlFieldState;
  expanded: boolean;
  selected: boolean;
  onToggleExpand: () => void;
  onToggleSelect: (e: React.MouseEvent) => void;
  onDelete: () => void;
  /** Places on the course picked with `course:`; undefined = no column. */
  coursePositions?: number[];
}) {
  const { t } = useTranslation("controls");
  const { nameId } = useParams<{ nameId: string }>();
  const config = ctrl.config;
  const firstCode = ctrl.codes.split(";")[0]?.trim() ?? "";

  return (
    <>
      <tr
        className={`transition-colors cursor-pointer ${
          expanded ? "bg-blue-50" : "hover:bg-slate-50"
        }`}
        onClick={onToggleExpand}
      >
        <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
          <input
            type="checkbox"
            checked={selected}
            onClick={onToggleSelect}
            onChange={() => {}}
            className="rounded border-slate-300 cursor-pointer"
          />
        </td>
        {coursePositions && (
          <td
            className="px-4 py-2.5 text-slate-600 tabular-nums"
            data-testid="control-course-position"
            title={t("coursePositionTitle")}
          >
            {coursePositions.length > 0 ? coursePositions.join(", ") : <span className="text-slate-300">—</span>}
          </td>
        )}
        <td className="px-4 py-2.5 font-mono font-bold text-blue-700 tabular-nums">
          <span className="inline-flex items-center gap-1.5">
            {firstCode ? firstCode : <span className="text-slate-300">—</span>}
            {(ctrl.units ?? []).length > 1 && (
              <span
                className="px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-indigo-100 text-indigo-700"
                title={t("unitsCountTooltip", { count: ctrl.units.length })}
              >
                {t("unitsCount", { count: ctrl.units.length })}
              </span>
            )}
          </span>
        </td>
        <td className="px-4 py-2.5 text-slate-700">
          {ctrl.name || <span className="text-slate-300">—</span>}
        </td>
        <td className="px-4 py-2.5">
          <ControlStatusBadge status={ctrl.status as ControlStatusValue} />
          <ControlKindBadge kind={ctrl.kind} />
        </td>
        <td className="px-4 py-2.5">
          <RadioTypeBadge type={config?.radioType ?? "normal"} />
        </td>
        <td className="px-4 py-2.5 text-slate-600 tabular-nums">
          {ctrl.runnerCount > 0 ? ctrl.runnerCount : <span className="text-slate-300">—</span>}
        </td>
        <td className="px-4 py-2.5" data-testid="control-field-state" data-state={fieldState ?? ""}>
          <FieldStateBadge state={fieldState} />
        </td>
        <td className="px-4 py-2.5 hidden lg:table-cell">
          <CheckedIndicator checkedAt={config?.checkedAt ?? null} />
        </td>
        <td className="px-4 py-2.5 hidden lg:table-cell">
          <BatteryIndicator voltage={config?.batteryVoltage ?? null} low={config?.batteryLow ?? null} />
        </td>
        <td className="px-4 py-2.5 hidden xl:table-cell">
          <UnitTypeSummary units={ctrl.units ?? []} />
        </td>
        <td className="px-4 py-2.5" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center justify-end gap-0.5">
          <Link
            to={`/${nameId}/course-editor?control=${ctrl.id}`}
            data-testid="control-edit-link"
            className="p-1.5 text-slate-400 hover:text-purple-600 hover:bg-purple-50 rounded transition-colors flex items-center"
            title={t("openInCourseEditor")}
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
            </svg>
          </Link>
          <button
            onClick={onDelete}
            className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded transition-colors cursor-pointer flex items-center"
            title={t("removeControl")}
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
          </button>
          </div>
        </td>
      </tr>
      {expanded && (
        <tr key={`detail-${ctrl.id}`}>
          <td colSpan={coursePositions ? 12 : 11} className="p-0">
            <ControlInlineDetail controlId={ctrl.id} />
          </td>
        </tr>
      )}
    </>
  );
}

// ─── Badges & indicators ──────────────────────────────────

function ControlStatusBadge({ status }: { status: ControlStatusValue }) {
  const label = controlStatusLabel(status);
  let cls = "px-2 py-0.5 rounded-full text-xs font-medium ";
  if (status === 0) cls += "bg-green-100 text-green-800";
  else if (status === 1 || status === 9) cls += "bg-red-100 text-red-800";
  else if (status === 2) cls += "bg-purple-100 text-purple-800";
  else if (status === 4 || status === 5 || status === 11) cls += "bg-blue-100 text-blue-800";
  else cls += "bg-slate-100 text-slate-600";
  return <span className={cls}>{label}</span>;
}

/** The slice-F site kinds (docs/course-layer.md §6.3): a crossing point, a map-issue point, a map exchange. */
function ControlKindBadge({ kind }: { kind: string }) {
  const { t } = useTranslation("controls");
  if (kind !== "crossing_point" && kind !== "map_issue" && kind !== "map_exchange") return null;
  return (
    <span data-testid="control-kind-badge" data-kind={kind} className="ml-1 px-2 py-0.5 rounded-full text-xs font-medium bg-purple-50 text-purple-700">
      {t(kind === "crossing_point" ? "kindCrossingPoint" : kind === "map_issue" ? "kindMapIssue" : "kindMapExchange")}
    </span>
  );
}

function RadioTypeBadge({ type }: { type: RadioType }) {
  const { t } = useTranslation("controls");
  if (type === "normal") return <span className="text-slate-300">—</span>;
  if (type === "internal_radio") {
    return <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-800">{t("internalRadio")}</span>;
  }
  return <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-800">{t("publicRadio")}</span>;
}

const FIELD_ORDER: Record<"out" | "collected" | "none", number> = { out: 0, collected: 1, none: 2 };

/** Placed in the forest / collected (§9 "Field tasks", slice L); a dash for neither. */
function FieldStateBadge({ state }: { state: ControlFieldState }) {
  const { t } = useTranslation("controls");
  if (!state) return <span className="text-slate-300">—</span>;
  return state === "out"
    ? <span className="text-xs font-medium text-orange-700">{t("fieldStateOut")}</span>
    : <span className="text-xs font-medium text-slate-500">{t("fieldStateCollected")}</span>;
}

function CheckedIndicator({ checkedAt }: { checkedAt: string | null }) {
  if (!checkedAt) return <span className="text-slate-300">—</span>;
  const ago = relativeTime(new Date(checkedAt));
  return (
    <span className="flex items-center gap-1.5 text-xs text-green-700">
      <span className="w-2 h-2 rounded-full bg-green-500" />
      {ago}
    </span>
  );
}

function BatteryIndicator({ voltage, low }: { voltage: number | null; low: boolean | null }) {
  if (voltage === null) return <span className="text-slate-300">—</span>;
  const color = low ? "text-red-600" : voltage < 3.0 ? "text-amber-600" : "text-green-600";
  return <span className={`text-xs font-mono tabular-nums ${color}`}>{voltage.toFixed(2)}V</span>;
}

/** Distinct unit model names joined with " / ". Used both for the
 *  UnitTypeSummary cell and as the sort key for the "Type" column so
 *  that display order matches sort order. Empty/missing -> empty string
 *  (sorts before any model name, matching the "—" placeholder shown
 *  for those rows). */
function unitTypeSortKey(units: ControlUnit[]): string {
  const names = Array.from(
    new Set(
      units
        .map((u) => u.modelName)
        .filter((n): n is string => typeof n === "string" && n.length > 0),
    ),
  );
  return names.join(" / ");
}

/** Summarise a control's physical units' hardware models for the main table.
 *  Distinct names joined by " / " (e.g. "BSF8 / BSF9") so that controls
 *  fulfilled by mismatched hardware are visible at a glance. */
function UnitTypeSummary({ units }: { units: ControlUnit[] }) {
  const key = unitTypeSortKey(units);
  if (!key) return <span className="text-slate-300">—</span>;
  return (
    <span className="text-xs font-mono text-slate-700">
      {key}
    </span>
  );
}

/** Small AIR+ / SRR+ capability badge shown next to a unit's model name. */
function CapabilityBadge({ kind }: { kind: "airPlus" | "srrPlus" }) {
  const { t } = useTranslation("controls");
  const label = kind === "airPlus" ? t("airPlusBadge") : t("srrPlusBadge");
  const cls =
    kind === "airPlus"
      ? "bg-violet-100 text-violet-700"
      : "bg-emerald-100 text-emerald-700";
  return (
    <span
      className={`px-1.5 py-0.5 rounded-full text-[10px] font-medium ${cls}`}
    >
      {label}
    </span>
  );
}

/** Per-unit "Type" cell: model name + AIR+/SRR+ capability badges.
 *
 *  AIR+ badge: shown whenever the model is a BS11 family (these are the only
 *  stations that handle SIAC/Air+ punching).
 *
 *  SRR+ badge: shown when the `srr_cfg` bit captured at programming time
 *  is set. We can't rely on MODEL_ID alone to distinguish BSF8-SRR
 *  variants from non-SRR BSF8s, so the persisted runtime configuration
 *  is the truth here — see `control.recordProgramming`. */
function UnitTypeCell({ unit }: { unit: ControlUnit }) {
  const name = unit.modelName ?? "";
  if (!name) return <span className="text-slate-300">—</span>;
  const isAirPlus = name.startsWith("BS11");
  return (
    <span className="inline-flex items-center gap-1">
      <span className="font-mono text-slate-700">{name}</span>
      {isAirPlus && <CapabilityBadge kind="airPlus" />}
      {unit.srrCfg && <CapabilityBadge kind="srrPlus" />}
    </span>
  );
}

// ─── Helpers ─────────────────────────────────────────────

function relativeTime(date: Date): string {
  const diff = Date.now() - date.getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

// ─── Inline detail (expanded view) ──────────────────────

function ControlInlineDetail({ controlId }: { controlId: number }) {
  const { t } = useTranslation("controls");
  const utils = trpc.useUtils();
  const detail = trpc.control.detail.useQuery({ id: controlId });
  const updateMutation = trpc.control.update.useMutation({
    onSuccess: () => {
      utils.control.list.invalidate();
      utils.control.detail.invalidate();
    },
  });
  const upsertConfigMutation = trpc.control.upsertConfig.useMutation({
    onSuccess: () => {
      utils.control.list.invalidate();
      utils.control.detail.invalidate();
    },
  });

  const [editName, setEditName] = useState<string | null>(null);
  const [editCodes, setEditCodes] = useState<string | null>(null);
  const [editStatus, setEditStatus] = useState<number | null>(null);

  if (detail.isLoading) {
    return (
      <div className="bg-blue-50/60 p-6 text-center">
        <div className="inline-block w-5 h-5 border-2 border-blue-200 border-t-blue-600 rounded-full animate-spin" />
      </div>
    );
  }

  if (!detail.data) {
    return (
      <div className="bg-blue-50/60 p-6 text-center text-slate-400 text-sm">
        {t("controlNotFound")}
      </div>
    );
  }

  const d = detail.data;
  const config = d.config;

  const handleSave = (field: string, value: string | number) => {
    updateMutation.mutate({ id: controlId, [field]: value });
  };

  return (
    <div className="bg-blue-50/60 border-t border-blue-100 p-5">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {/* Editable fields */}
        <div className="space-y-4">
          <h4 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
            {t("controlSettings")}
          </h4>

          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">{t("name")}</label>
            <input
              type="text"
              value={editName ?? d.name}
              onChange={(e) => setEditName(e.target.value)}
              onBlur={() => {
                if (editName !== null && editName !== d.name) {
                  handleSave("name", editName);
                }
                setEditName(null);
              }}
              className="w-full px-3 py-1.5 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              placeholder={t("namePlaceholder")}
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">{t("punchCodes")}</label>
            <input
              type="text"
              value={editCodes ?? d.codes}
              onChange={(e) => setEditCodes(e.target.value)}
              onBlur={() => {
                if (editCodes !== null && editCodes !== d.codes) {
                  handleSave("codes", editCodes);
                }
                setEditCodes(null);
              }}
              className="w-full px-3 py-1.5 border border-slate-200 rounded-lg text-sm font-mono bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              placeholder={t("punchCodesPlaceholder")}
            />
            <p className="text-xs text-slate-400 mt-1">
              {t("punchCodesHelp")}
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">{t("status")}</label>
            <select
              data-testid="control-status-select"
              value={editStatus ?? d.status}
              onChange={(e) => {
                const val = parseInt(e.target.value, 10);
                setEditStatus(val);
                handleSave("status", val);
              }}
              className="w-full px-3 py-1.5 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
            >
              {CONTROL_STATUS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label} — {opt.description}
                </option>
              ))}
            </select>
            {/* Inline help: explains how each status affects the matcher /
                time accounting. Mirrors DrawMethodHelp on the Draw screen. */}
            <ControlStatusHelp />
          </div>
        </div>

        {/* Radio/AIR+ config */}
        <div className="space-y-4">
          <h4 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
            {t("radioAirPlusConfig")}
          </h4>

          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">{t("radioType")}</label>
            <select
              data-testid="radio-type-select"
              value={config?.radioType ?? "normal"}
              onChange={(e) => {
                upsertConfigMutation.mutate({
                  controlIds: [controlId],
                  radioType: e.target.value as RadioType,
                });
              }}
              className="w-full px-3 py-1.5 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
            >
              <option value="normal">{t("normal")}</option>
              <option value="internal_radio">{t("internalRadioSRR")}</option>
              <option value="public_radio">{t("publicRadioSRR")}</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">{t("airPlusOverride")}</label>
            <select
              value={config?.airPlus ?? "default"}
              onChange={(e) => {
                upsertConfigMutation.mutate({
                  controlIds: [controlId],
                  airPlus: e.target.value as AirPlusOverride,
                });
              }}
              className="w-full px-3 py-1.5 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
            >
              <option value="default">{t("airPlusDefaultDesc")}</option>
              <option value="on">{t("airPlusOn")}</option>
              <option value="off">{t("airPlusOff")}</option>
            </select>
          </div>

          {(() => {
            const radioType = config?.radioType ?? "normal";
            const status = editStatus ?? d.status;
            const applies = statusSupportsAutosend(status);
            const autosendDisabled = radioType === "normal" || !applies;
            const disabledHint = !applies
              ? t("autosendNotApplicableHint")
              : t("autosendDisabledHint");
            const autosendValue = config?.autosendMode ?? "last";
            return (
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1">{t("autosendMode")}</label>
                <select
                  data-testid="autosend-mode-select"
                  value={autosendValue}
                  disabled={autosendDisabled}
                  onChange={(e) => {
                    upsertConfigMutation.mutate({
                      controlIds: [controlId],
                      autosendMode: e.target.value as AutosendMode,
                    });
                  }}
                  className={`w-full px-3 py-1.5 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 ${
                    autosendDisabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer"
                  }`}
                  title={autosendDisabled ? disabledHint : undefined}
                >
                  <option value="last">{t("autosendLast")}</option>
                  <option value="unsent">{t("autosendUnsent")}</option>
                  <option value="all">{t("autosendAll")}</option>
                </select>
              </div>
            );
          })()}

          {(d.units ?? []).length === 0 && config?.checkedAt && (
            <div className="text-xs text-slate-500 space-y-1">
              <div>{t("checkedLabel", { time: relativeTime(new Date(config.checkedAt)) })}</div>
              {config.batteryVoltage !== null && (
                <div>{t("batteryLabel", { voltage: config.batteryVoltage.toFixed(2) })} {config.batteryLow ? t("batteryLow") : ""}</div>
              )}
            </div>
          )}
        </div>

        {/* Course usage */}
        <div>
          <h4 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-3">
            {t("usedInCourses")}
          </h4>
          {d.courses.length === 0 ? (
            <p className="text-sm text-slate-400">{t("notUsedInAnyCourse")}</p>
          ) : (
            <div className="bg-white rounded-lg border border-slate-200 divide-y divide-slate-100">
              {d.courses.map((cu) => (
                <div key={cu.courseId} className="px-4 py-2.5 flex items-center justify-between">
                  <div>
                    <span className="text-sm font-medium text-slate-700">
                      {cu.courseName}
                    </span>
                    {cu.occurrences > 1 && (
                      <span className="ml-2 text-xs text-amber-600 font-medium">
                        ×{cu.occurrences}
                      </span>
                    )}
                  </div>
                  <span className="text-xs text-slate-500">
                    {t("runnerCount", { count: cu.runnerCount })}
                  </span>
                </div>
              ))}
              <div className="px-4 py-2 bg-slate-50 text-xs text-slate-500">
                {t("totalRunnersAcrossCourses", { runners: d.courses.reduce((sum, c) => sum + c.runnerCount, 0), courses: d.courses.length })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Physical units — spans full width below the 3-col grid */}
      <div className="mt-6">
        <h4 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-3">
          {t("physicalUnits")}
        </h4>
        {(d.units ?? []).length === 0 ? (
          <p className="text-sm text-slate-400">{t("noUnitsRecorded")}</p>
        ) : (
          <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-3 py-1.5 text-left font-medium">{t("serial")}</th>
                  <th className="px-3 py-1.5 text-left font-medium">{t("code")}</th>
                  <th className="px-3 py-1.5 text-left font-medium">{t("type")}</th>
                  <th className="px-3 py-1.5 text-left font-medium">{t("battery")}</th>
                  <th className="px-3 py-1.5 text-left font-medium">{t("checked")}</th>
                  <th className="px-3 py-1.5 text-left font-medium">{t("firmware")}</th>
                  <th className="px-3 py-1.5 text-left font-medium">{t("lastSeen")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(d.units ?? []).map((u) => (
                  <tr key={u.stationSerial}>
                    <td className="px-3 py-1.5 font-mono text-slate-700 tabular-nums">{u.stationSerial}</td>
                    <td className="px-3 py-1.5 font-mono text-slate-700 tabular-nums">
                      {u.lastProgrammedCode ?? <span className="text-slate-300">—</span>}
                    </td>
                    <td className="px-3 py-1.5">
                      <UnitTypeCell unit={u} />
                    </td>
                    <td className="px-3 py-1.5">
                      <BatteryIndicator voltage={u.batteryVoltage} low={u.batteryLow} />
                    </td>
                    <td className="px-3 py-1.5">
                      <CheckedIndicator checkedAt={u.checkedAt} />
                    </td>
                    <td className="px-3 py-1.5 text-slate-500 font-mono">
                      {u.firmwareVersion ?? <span className="text-slate-300">—</span>}
                    </td>
                    <td className="px-3 py-1.5 text-slate-500">
                      {u.lastSeenAt
                        ? relativeTime(new Date(u.lastSeenAt))
                        : <span className="text-slate-300">—</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Create control form ─────────────────────────────────

function CreateControlForm({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: () => void;
}) {
  const { t } = useTranslation("controls");
  const [codes, setCodes] = useState("");
  const [name, setName] = useState("");
  const [status, setStatus] = useState(0);

  const createMutation = trpc.control.create.useMutation({
    onSuccess: () => onCreated(),
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!codes.trim()) return;
    createMutation.mutate({ codes: codes.trim(), name: name.trim(), status });
  };

  return (
    <div className="bg-white rounded-xl border border-blue-200 shadow-sm p-5 mb-6">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-sm font-semibold text-slate-900">{t("newControl")}</h3>
        <button
          onClick={onClose}
          className="p-1 text-slate-400 hover:text-slate-600 rounded cursor-pointer"
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
      <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-3">
        <div className="flex-1">
          <label className="block text-xs font-medium text-slate-500 mb-1">
            {t("punchCodes")}
          </label>
          <input
            type="text"
            value={codes}
            onChange={(e) => setCodes(e.target.value)}
            placeholder={t("codesPlaceholder")}
            className="w-full px-3 py-1.5 border border-slate-200 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
            autoFocus
            required
          />
        </div>
        <div className="flex-1">
          <label className="block text-xs font-medium text-slate-500 mb-1">{t("name")}</label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("nameCreatePlaceholder")}
            className="w-full px-3 py-1.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
        <div className="sm:w-40">
          <label className="block text-xs font-medium text-slate-500 mb-1">{t("status")}</label>
          <select
            value={status}
            onChange={(e) => setStatus(parseInt(e.target.value, 10))}
            className="w-full px-3 py-1.5 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
          >
            {CONTROL_STATUS_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <ControlStatusHelp />
        </div>
        <div className="flex items-end gap-2">
          <button
            type="submit"
            disabled={createMutation.isPending || !codes.trim()}
            className="px-4 py-1.5 bg-blue-600 text-white text-sm font-medium rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors cursor-pointer"
          >
            {createMutation.isPending ? t("creating") : t("create")}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-slate-500 text-sm hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
          >
            {t("cancel")}
          </button>
        </div>
      </form>
      {createMutation.isError && (
        <div className="mt-3 text-sm text-red-600">
          {createMutation.error.message}
        </div>
      )}
    </div>
  );
}

// ─── Programming panel ───────────────────────────────────

function ProgrammingPanel({
  controls,
  airPlusEnabled,
  awakeHours,
  onProgrammed,
  onClose,
}: {
  controls: ControlInfo[];
  airPlusEnabled: boolean;
  awakeHours: number;
  onProgrammed: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("controls");
  const { serialStatus: readerStatus, getReaderConnection, connectReader } = useDeviceManager();
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<ProgramResult[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [autoPowerOff, setAutoPowerOff] = useState(false);
  const [autoMode, setAutoMode] = useState(false);
  const [targetControlId, setTargetControlId] = useState<number | "auto">("auto");
  // The picker is scanned by eye, so it follows control number rather than
  // the import order `control.list` hands back.
  const pickerControls = useMemo(() => sortByControlNumber(controls), [controls]);
  const [ntpStatus, setNtpStatus] = useState<{
    browserToServerMs: number;
    serverNtpMs: number | null;
    ntpSource: string | null;
  } | "checking" | "failed" | null>("checking");
  const utils = trpc.useUtils();

  // Clock verification on mount — API returns server time + its own NTP check
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const t1 = Date.now();
        const result = await utils.control.serverTime.fetch();
        const t2 = Date.now();
        if (cancelled) return;
        const localMidpoint = (t1 + t2) / 2;
        const browserToServerMs = Math.round(localMidpoint - result.unixMs);
        setNtpStatus({
          browserToServerMs,
          serverNtpMs: result.ntpDriftMs ?? null,
          ntpSource: result.ntpSource ?? null,
        });
      } catch {
        if (!cancelled) setNtpStatus("failed");
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // Restore direct mode on unmount (navigation away, panel toggle, etc.)
  useEffect(() => {
    return () => {
      try { getReaderConnection().restoreDirectMode().catch(() => {}); } catch { /* reader already gone */ }
    };
  }, [getReaderConnection]);

  // Track last programmed serial to avoid re-programming the same control
  const lastProgrammedSerial = useRef<number | null>(null);
  const pollingRef = useRef(false);
  const pollCooldownRef = useRef(0);
  const autoModeRef = useRef(false);
  autoModeRef.current = autoMode;
  const autoPowerOffRef = useRef(false);
  autoPowerOffRef.current = autoPowerOff;

  const connected = readerStatus === "connected" || readerStatus === "reading";

  // A failed record leaves the station programmed but the Controls list
  // without battery / checked values, so the operator has to be told.
  const recordMutation = trpc.control.recordProgramming.useMutation({
    onSuccess: () => onProgrammed(),
    onError: (err) => setError(t("recordProgrammingFailed", { error: err.message })),
  });

  const programStation = useCallback(async (
    reader: ReturnType<typeof getReaderConnection>,
    rawData: Uint8Array,
    stationInfo: { stationCode: number; batteryVoltage: number; serialNo: number; backupCount: number; firmwareVersion: string },
  ) => {
    const readCode = stationInfo.stationCode;

    // Resolve target control: explicit selection or auto-match by station code
    let matchedControl: ControlInfo | undefined;
    if (targetControlId !== "auto") {
      matchedControl = controls.find((c) => c.id === targetControlId);
    } else {
      matchedControl = controls.find((c) => {
        const codes = c.codes.split(";").map((s) => parseInt(s.trim(), 10));
        return codes.includes(readCode);
      });
    }

    if (!matchedControl) {
      // Remember this serial so the auto-poll loop doesn't keep flagging
      // the same offending control on every probe cycle (~600 ms apart).
      // The error stays visible in the results list until the user lifts
      // the control off the coupling stick and replaces a different one.
      lastProgrammedSerial.current = stationInfo.serialNo;
      const result: ProgramResult = {
        controlId: 0,
        code: readCode,
        batteryVoltage: stationInfo.batteryVoltage,
        batteryLow: false,
        success: false,
        error: t("controlNotInCompetition", { code: readCode }),
        timestamp: new Date(),
      };
      setResults((prev) => [result, ...prev].slice(0, 20));
      return;
    }

    // Use the target control's first code (for reprogramming scenarios)
    const targetCode = parseInt(matchedControl.codes.split(";")[0].trim(), 10);

    // Determine settings
    const config = matchedControl.config;
    const radioType = config?.radioType ?? "normal";
    const enableSRR = radioType === "internal_radio" || radioType === "public_radio";
    const airPlusOverride = config?.airPlus ?? "default";
    const isNonAirPlusType =
      matchedControl.status === ControlStatus.Check ||
      matchedControl.status === ControlStatus.Clear ||
      matchedControl.status === ControlStatus.Readout;
    const enableAirPlus = isNonAirPlusType
      ? false
      : airPlusOverride === "on" || (airPlusOverride === "default" && airPlusEnabled);

    // Compute SI station mode from control status
    let stationMode: number | undefined;
    switch (matchedControl.status) {
      case ControlStatus.Start:
        stationMode = enableAirPlus ? STATION_MODE.BC_START : STATION_MODE.START;
        break;
      case ControlStatus.Finish:
        stationMode = enableAirPlus ? STATION_MODE.BC_FINISH : STATION_MODE.FINISH;
        break;
      case ControlStatus.Check:
        stationMode = STATION_MODE.CHECK;
        break;
      case ControlStatus.Clear:
        stationMode = STATION_MODE.CLEAR;
        break;
      case ControlStatus.Readout:
        stationMode = STATION_MODE.READOUT;
        break;
    }

    const autosendMode = resolveAutosendMode({
      status: matchedControl.status,
      radioType,
      autosendMode: config?.autosendMode,
    });

    // Program the field control (pass rawData to skip redundant read)
    const { batteryVoltage, stationInfo: progInfo, timeDriftMs } = await reader.programControl({
      code: targetCode,
      enableSRR,
      enableAirPlus,
      autosendMode,
      awakeHours: awakeHours ?? 6,
      beep: false,
      stationMode,
    }, rawData);

    const batteryLow = batteryVoltage < 2.5;

    // Power off if enabled (read from ref for guaranteed freshness in auto-poll)
    let poweredOff = false;
    if (autoPowerOffRef.current) {
      try {
        await reader.powerOffStation();
        poweredOff = true;
        // Suppress polling for 2s so the coupling coil doesn't wake
        // the field control before it finishes powering down
        pollCooldownRef.current = Date.now() + 2000;
      } catch {
        // Ignore power-off failure
      }
    }

    // Record in DB — keyed by station serial so two physical units fulfilling
    // the same logical control keep independent battery / checked state.
    // The builder owns the volts → millivolts conversion and also carries
    // the hardware SRR_CFG bit that drives the list's "SRR+" badge.
    recordMutation.mutate(
      toRecordProgrammingInput({
        controlId: matchedControl.id,
        programmedCode: targetCode,
        batteryVoltage,
        stationInfo: { ...progInfo, serialNo: stationInfo.serialNo },
      }),
    );

    lastProgrammedSerial.current = stationInfo.serialNo;

    const result: ProgramResult = {
      controlId: matchedControl.id,
      code: targetCode,
      batteryVoltage,
      batteryCapMah: progInfo.batteryCapMah,
      batteryLow,
      success: true,
      timeDriftMs,
      poweredOff,
      timestamp: new Date(),
    };
    setResults((prev) => [result, ...prev].slice(0, 20));
  }, [controls, airPlusEnabled, awakeHours, targetControlId, recordMutation, t]);

  const handleProgram = async () => {
    const reader = getReaderConnection();
    setBusy(true);
    setError(null);

    try {
      const { rawData, ...info } = await reader.readConnectedStation();
      await programStation(reader, rawData, info);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Programming failed");
    } finally {
      setBusy(false);
    }
  };

  // Auto-polling loop
  useEffect(() => {
    if (!autoMode || !connected) return;

    let cancelled = false;

    const poll = async () => {
      if (pollingRef.current || cancelled) return;
      // After power-off, pause polling so the coupling coil doesn't
      // wake the field control before it finishes powering down
      if (Date.now() < pollCooldownRef.current) return;
      pollingRef.current = true;

      try {
        const reader = getReaderConnection();
        const result = await reader.probeConnectedStation();

        if (cancelled || !autoModeRef.current) return;

        if (result && result.serialNo !== lastProgrammedSerial.current) {
          // New control detected — program it
          setBusy(true);
          setError(null);
          try {
            await programStation(reader, result.rawData, result);
          } catch (err) {
            setError(err instanceof Error ? err.message : "Programming failed");
          } finally {
            setBusy(false);
          }
        }
      } catch {
        // Probe failed — ignore, will retry
      } finally {
        pollingRef.current = false;
      }
    };

    poll();
    // Tight poll cadence — matches Config+'s wake cadence. Each probe blocks
    // up to ~550 ms on GET_SYS_VAL timeout (via probeConnectedStation), so
    // a 50 ms tick just bridges the gap between consecutive probes; the
    // pollingRef guard prevents overlapping invocations.
    const interval = setInterval(poll, 50);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [autoMode, connected, getReaderConnection, programStation]);

  const handleClose = async () => {
    // Restore BSM8 to direct mode for normal card readout
    try {
      const reader = getReaderConnection();
      await reader.restoreDirectMode();
    } catch {
      // Ignore — reader may not be connected
    }
    onClose();
  };

  return (
    <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 mb-4">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <span className={`w-2.5 h-2.5 rounded-full ${connected ? "bg-green-500 animate-pulse" : "bg-slate-300"}`} />
          <h3 className="text-sm font-semibold text-slate-800">{t("preCompProgramming")}</h3>
        </div>
        <div className="flex items-center gap-2">
          {!connected ? (
            <button
              onClick={() => connectReader()}
              className="px-3 py-1.5 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 cursor-pointer"
            >
              {t("connectStation")}
            </button>
          ) : (
            <button
              onClick={handleProgram}
              disabled={busy || autoMode}
              className="px-3 py-1.5 text-sm bg-green-600 text-white rounded-lg hover:bg-green-700 disabled:opacity-50 cursor-pointer"
            >
              {busy ? t("programmingStation") : t("readAndProgram")}
            </button>
          )}
          <label className="flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={autoMode}
              onChange={(e) => {
                setAutoMode(e.target.checked);
                if (!e.target.checked) lastProgrammedSerial.current = null;
              }}
              disabled={!connected}
              className="rounded"
            />
            {t("auto")}
          </label>
          <label className="flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={autoPowerOff}
              onChange={(e) => setAutoPowerOff(e.target.checked)}
              className="rounded"
            />
            {t("powerOff")}
          </label>
          <button
            onClick={handleClose}
            className="px-3 py-1.5 text-sm bg-slate-200 text-slate-700 rounded-lg hover:bg-slate-300 cursor-pointer"
          >
            {t("close")}
          </button>
        </div>
      </div>

      {/* Target control selector */}
      <div className="flex items-center gap-2 mb-2">
        <label className="text-xs text-slate-600">{t("targetControl")}:</label>
        <select
          data-testid="target-control-select"
          value={targetControlId}
          onChange={(e) => setTargetControlId(e.target.value === "auto" ? "auto" : Number(e.target.value))}
          className="text-xs border border-slate-300 rounded-lg px-2 py-1 bg-white"
        >
          <option value="auto">{t("targetAuto")}</option>
          {pickerControls.map((c) => (
            <option key={c.id} value={c.id}>
              {c.codes}{c.name ? ` — ${c.name}` : ""} ({controlStatusLabel(c.status)})
            </option>
          ))}
        </select>
      </div>

      {/* Clock verification */}
      {ntpStatus === "checking" && (
        <div className="text-xs text-slate-500 px-3 py-1.5 mb-2">{t("verifyingClocks")}</div>
      )}
      {ntpStatus === "failed" && (
        <div className="text-xs text-amber-700 bg-amber-50 px-3 py-1.5 rounded-lg mb-2">
          {t("clockVerifyFailed")}
        </div>
      )}
      {typeof ntpStatus === "object" && ntpStatus !== null && (() => {
        const { browserToServerMs, serverNtpMs, ntpSource } = ntpStatus;
        // Total drift = browser vs NTP (if available), otherwise browser vs server
        const totalDriftMs = serverNtpMs !== null ? browserToServerMs + serverNtpMs : browserToServerMs;
        const hasNtp = serverNtpMs !== null;
        const isOk = Math.abs(totalDriftMs) <= 2000;
        const serverNtpOk = hasNtp && Math.abs(serverNtpMs) <= 2000;

        if (!isOk) {
          return (
            <div className="text-sm text-red-700 bg-red-50 px-3 py-2 rounded-lg mb-2 font-medium">
              {t("clockOffBy", { drift: Math.abs(totalDriftMs) >= 1000 ? `${(totalDriftMs / 1000).toFixed(1)}s` : `${Math.abs(totalDriftMs)}ms` })}
            </div>
          );
        }

        return (
          <div className="text-xs text-green-700 px-3 py-1 mb-2">
            {t("clockOk")}
            {hasNtp
              ? ` (${serverNtpOk ? "verified" : "unverified server"} via ${ntpSource}, drift: ${totalDriftMs >= 0 ? "+" : ""}${totalDriftMs}ms)`
              : ` (vs API server, drift: ${browserToServerMs >= 0 ? "+" : ""}${browserToServerMs}ms — NTP unavailable)`
            }
          </div>
        );
      })()}

      {error && (
        <div className="text-sm text-red-600 bg-red-50 px-3 py-2 rounded-lg mb-3">{error}</div>
      )}

      {results.length > 0 && (
        <div className="space-y-1.5 max-h-48 overflow-y-auto">
          {results.map((r, i) => (
            <div
              key={i}
              className={`flex items-center justify-between px-3 py-2 rounded-lg text-sm ${
                r.success ? "bg-white" : "bg-red-50"
              }`}
            >
              <div className="flex items-center gap-2">
                <span className={`w-2 h-2 rounded-full ${r.success ? "bg-green-500" : "bg-red-500"}`} />
                <span className="font-mono font-bold">{r.code}</span>
                {r.success ? (
                  <span className="text-green-700">{t("programmed")}</span>
                ) : (
                  <span className="text-red-600">{r.error}</span>
                )}
              </div>
              <div className="flex items-center gap-3 text-xs text-slate-500">
                {r.timeDriftMs != null && (
                  <span className={`font-mono ${Math.abs(r.timeDriftMs) > 2000 ? "text-amber-600 font-bold" : ""}`}>
                    {t("drift")}: {r.timeDriftMs >= 0 ? "+" : ""}{Math.abs(r.timeDriftMs) < 1000
                      ? `${Math.round(r.timeDriftMs)}ms`
                      : `${(r.timeDriftMs / 1000).toFixed(1)}s`}
                  </span>
                )}
                <span className={`font-mono ${r.batteryLow ? "text-red-600 font-bold" : ""}`}>
                  {t("bat")}: {r.batteryVoltage.toFixed(2)}V
                </span>
                {r.poweredOff && <span className="text-slate-400">{t("off")}</span>}
                <span>{r.timestamp.toLocaleTimeString(undefined, { hour12: false })}</span>
              </div>
            </div>
          ))}
        </div>
      )}

      {connected && results.length === 0 && (
        <p className="text-sm text-slate-500">
          {autoMode
            ? t("autoModeActiveProgramming")
            : t("manualModeProgramming")}
        </p>
      )}
    </div>
  );
}

// ─── Readout panel ───────────────────────────────────────

interface ReadoutResult {
  code: number;
  /** Control-mode: punches in backup. Readout-mode: cards in backup. */
  punchCount: number;
  /** Control-mode: punches imported. Readout-mode: card backups imported. */
  newPunches: number;
  /** Readout-mode: duplicates skipped by the (eventId, punchesHash) constraint. */
  duplicates?: number;
  batteryVoltage: number;
  success: boolean;
  /** Discriminates which kind of station the result came from. */
  mode?: "control" | "readout";
  error?: string;
  poweredOff?: boolean;
  cleared?: boolean;
  /** Shown under the row, e.g. slots that were not decoded (nothing was cleared). */
  warning?: string;
  timestamp: Date;
}

function ReadoutPanel({
  controls,
  onClose,
}: {
  controls: ControlInfo[];
  onClose: () => void;
}) {
  const { t } = useTranslation("controls");
  const { serialStatus: readerStatus, getReaderConnection, connectReader } = useDeviceManager();
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<ReadoutResult[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [beep, setBeep] = useState(true);
  const [autoMode, setAutoMode] = useState(false);
  const [autoPowerOff, setAutoPowerOff] = useState(false);
  const [autoClear, setAutoClear] = useState(false);
  // Slots the last read could not decode. Manual "Clear memory" asks first
  // while this is above zero: the clear would destroy the only copy.
  const [lastSkippedCount, setLastSkippedCount] = useState(0);
  const [confirmClear, setConfirmClear] = useState(false);

  // Restore direct mode on unmount (navigation away, panel toggle, etc.)
  useEffect(() => {
    return () => {
      try { getReaderConnection().restoreDirectMode().catch(() => {}); } catch { /* reader already gone */ }
    };
  }, [getReaderConnection]);

  const lastReadSerial = useRef<number | null>(null);
  const pollingRef = useRef(false);
  const autoModeRef = useRef(false);
  autoModeRef.current = autoMode;

  const connected = readerStatus === "connected" || readerStatus === "reading";

  const utils = trpc.useUtils();
  const importMutation = trpc.control.importBackupPunches.useMutation({
    onSuccess: () => {
      utils.control.list.invalidate();
    },
  });
  const importReadoutBackupsMutation = trpc.cardReadout.importReadoutBackups.useMutation({
    onSuccess: () => {
      utils.cardReadout.listReadoutBackups.invalidate();
    },
  });

  const readStation = useCallback(async (
    reader: ReturnType<typeof getReaderConnection>,
    stationData: { stationCode: number; batteryVoltage: number; serialNo: number; rawData: Uint8Array },
  ) => {
    setConfirmClear(false);
    const code = stationData.stationCode;

    // The read -> import -> clear decision lives in runBackupFlow: the station
    // is erased only after a complete read, a decoded record for every slot
    // and a successful import. The result's `mode` tells us whether this is
    // a control station (look up the control and import punches) or a
    // readout station (stage the parsed card readouts for the BackupPunches
    // page's Card readouts tab; no control-code match needed).
    let poweredOff = false;
    const flow = await runBackupFlow({
      read: () => reader.readBackupMemory(stationData.rawData),
      autoClear,
      clear: () => reader.clearBackupMemory(),
      importBackup: async (backup) => {
        if (backup.mode === "readout") {
          // Each record carries a full card image; we ship them to the server
          // which stages them in `card_readout_backups` for review.
          const records = backup.records.map((r) => ({
            slotAddress: r.slotAddress,
            cardNo: r.card.cardNumber,
            cardType: r.card.cardType,
            punches: r.card.punches.map((p) => ({
              controlCode: p.controlCode,
              // SI card times are seconds-since-midnight; the server stores
              // punches in deciseconds (same unit as live storeReadout).
              time: p.time * 10,
            })),
            startTime: r.card.startTime != null ? r.card.startTime * 10 : null,
            finishTime: r.card.finishTime != null ? r.card.finishTime * 10 : null,
            checkTime: r.card.checkTime != null ? r.card.checkTime * 10 : null,
            clearTime: r.card.clearTime != null ? r.card.clearTime * 10 : null,
            ownerData: r.card.ownerData
              ? (r.card.ownerData as unknown as Record<string, unknown>)
              : undefined,
            rawBytesHex: Array.from(r.rawBytes)
              .map((b) => b.toString(16).padStart(2, "0"))
              .join(""),
          }));
          let inserted = 0;
          let duplicates = 0;
          if (records.length > 0) {
            const result = await importReadoutBackupsMutation.mutateAsync({
              stationSerial: stationData.serialNo,
              records,
            });
            inserted = result.inserted;
            duplicates = result.duplicates;
          }
          return { punchCount: records.length, newPunches: inserted, duplicates };
        }

        // Control-mode backup: look up the control by its station code first.
        const matchedControl = controls.find((c) => {
          const codes = c.codes.split(";").map((s) => parseInt(s.trim(), 10));
          return codes.includes(code);
        });
        if (!matchedControl) return null;

        const records = backup.records;
        let newPunches = 0;
        if (records.length > 0) {
          const punches = records.map((r) => ({
            cardNo: r.cardNo,
            punchTime: r.punchTimeSecs * 10, // seconds → deciseconds for MeOS
            punchDatetime: r.punchDatetime,
            subSecond: r.subSecond,
          }));
          const result = await new Promise<{ count: number }>((resolve, reject) => {
            importMutation.mutate(
              { controlId: matchedControl.id, stationSerial: stationData.serialNo, punches },
              { onSuccess: resolve, onError: reject },
            );
          });
          newPunches = result.count;
        }
        return { punchCount: records.length, newPunches, duplicates: 0 };
      },
    });

    if (flow.outcome === "incomplete") {
      // A page was missing: what arrived is not the whole record, so nothing
      // is imported and nothing is cleared. Marking the serial as seen keeps
      // auto mode from re-reading the same station in a loop; reading it
      // again by hand stays possible.
      lastReadSerial.current = stationData.serialNo;
      setResults((prev) => [{
        code, punchCount: 0, newPunches: 0,
        batteryVoltage: stationData.batteryVoltage,
        success: false,
        error: t("backupReadIncomplete", { address: flow.error.address.toString(16) }),
        timestamp: new Date(),
      }, ...prev].slice(0, 20));
      return;
    }
    if (flow.outcome === "import-failed") throw flow.error;
    if (flow.outcome === "not-imported") {
      // Mark this serial as "seen" so the auto-poll loop doesn't keep
      // emitting the same error on every probe cycle.
      lastReadSerial.current = stationData.serialNo;
      setResults((prev) => [{
        code, punchCount: 0, newPunches: 0,
        batteryVoltage: stationData.batteryVoltage,
        success: false, error: t("controlNotInCompetition", { code }),
        timestamp: new Date(),
      }, ...prev].slice(0, 20));
      return;
    }

    const skippedCount = flow.skippedSlots.length;
    setLastSkippedCount(skippedCount);
    setConfirmClear(false);
    if (beep) {
      // Three beeps instead of the success beep when slots were not decoded.
      await reader.beep(skippedCount > 0 ? 3 : 1);
    }
    // A station that was read with undecoded slots stays on so the operator
    // sees the warning and the card data is not lost to a power cycle.
    if (autoPowerOff && skippedCount === 0) {
      try {
        await reader.powerOffStation();
        poweredOff = true;
      } catch {
        // Ignore power-off failure
      }
    }
    lastReadSerial.current = stationData.serialNo;

    setResults((prev) => [{
      code,
      punchCount: flow.imported.punchCount,
      newPunches: flow.imported.newPunches,
      ...(flow.backup.mode === "readout" ? { duplicates: flow.imported.duplicates } : {}),
      batteryVoltage: stationData.batteryVoltage,
      success: true,
      mode: flow.backup.mode,
      poweredOff,
      cleared: flow.cleared,
      warning: skippedCount > 0
        ? t("backupSlotsSkipped", {
            count: skippedCount,
            addresses: flow.skippedSlots.map((s) => `0x${s.slotAddress.toString(16)}`).join(", "),
          })
        : undefined,
      timestamp: new Date(),
    }, ...prev].slice(0, 20));
  }, [controls, beep, autoPowerOff, autoClear, importMutation, importReadoutBackupsMutation, t]);

  const handleReadMemory = async () => {
    const reader = getReaderConnection();
    setBusy(true);
    setError(null);

    try {
      const { rawData, ...info } = await reader.readConnectedStation();
      await readStation(reader, { ...info, rawData });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Read failed");
    } finally {
      setBusy(false);
    }
  };

  /**
   * Read the directly-connected station's *own* backup memory — different
   * from `handleReadMemory` which reads a field control coupled to a USB
   * master station. Used when a BSM-family readout station that was
   * deployed at the finish is now plugged in via USB and we want to
   * recover the card readouts it stored to its own flash.
   */
  const handleReadLocalMemory = async () => {
    const reader = getReaderConnection();
    setBusy(true);
    setError(null);
    try {
      const { rawData, ...info } = await reader.readLocalStation();
      await readStation(reader, { ...info, rawData });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Read failed");
    } finally {
      setBusy(false);
    }
  };

  // Auto-polling loop
  useEffect(() => {
    if (!autoMode || !connected) return;

    let cancelled = false;

    const poll = async () => {
      if (pollingRef.current || cancelled) return;
      pollingRef.current = true;

      try {
        const reader = getReaderConnection();
        const result = await reader.probeConnectedStation();

        if (cancelled || !autoModeRef.current) return;

        if (result && result.serialNo !== lastReadSerial.current) {
          setBusy(true);
          setError(null);
          try {
            await readStation(reader, result);
          } catch (err) {
            setError(err instanceof Error ? err.message : "Read failed");
          } finally {
            setBusy(false);
          }
        }
      } catch {
        // Probe failed — ignore
      } finally {
        pollingRef.current = false;
      }
    };

    poll();
    // Tight poll cadence — matches Config+'s wake cadence. Each probe blocks
    // up to ~550 ms on GET_SYS_VAL timeout (via probeConnectedStation), so
    // a 50 ms tick just bridges the gap between consecutive probes; the
    // pollingRef guard prevents overlapping invocations.
    const interval = setInterval(poll, 50);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [autoMode, connected, getReaderConnection, readStation]);

  const handleClearMemory = async (confirmed = false) => {
    if (lastSkippedCount > 0 && !confirmed) {
      setConfirmClear(true);
      return;
    }
    setConfirmClear(false);
    try {
      const reader = getReaderConnection();
      setBusy(true);
      setError(null);
      await reader.clearBackupMemory();
      setLastSkippedCount(0);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Clear failed");
    } finally {
      setBusy(false);
    }
  };

  const handlePowerOff = async () => {
    try {
      const reader = getReaderConnection();
      await reader.powerOffStation();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Power off failed");
    }
  };

  const handleClose = async () => {
    try {
      const reader = getReaderConnection();
      await reader.restoreDirectMode();
    } catch {
      // Ignore
    }
    onClose();
  };

  return (
    <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 mb-4">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <span className={`w-2.5 h-2.5 rounded-full ${connected ? "bg-green-500 animate-pulse" : "bg-slate-300"}`} />
          <h3 className="text-sm font-semibold text-slate-800">{t("postCompReadout")}</h3>
        </div>
        <div className="flex items-center gap-2">
          {!connected ? (
            <button
              onClick={() => connectReader()}
              className="px-3 py-1.5 text-sm bg-amber-600 text-white rounded-lg hover:bg-amber-700 cursor-pointer"
            >
              {t("connectStation")}
            </button>
          ) : (
            <>
              <button
                onClick={handleReadMemory}
                disabled={busy || autoMode}
                className="px-3 py-1.5 text-sm bg-amber-600 text-white rounded-lg hover:bg-amber-700 disabled:opacity-50 cursor-pointer"
                title={t("readMemoryHint")}
              >
                {busy ? t("reading") : t("readMemory")}
              </button>
              <button
                onClick={handleReadLocalMemory}
                disabled={busy || autoMode}
                className="px-3 py-1.5 text-sm bg-amber-700 text-white rounded-lg hover:bg-amber-800 disabled:opacity-50 cursor-pointer"
                title={t("readLocalMemoryHint")}
              >
                {busy ? t("reading") : t("readLocalMemory")}
              </button>
              <button
                onClick={() => handleClearMemory()}
                disabled={busy || autoMode}
                className="px-3 py-1.5 text-sm bg-orange-600 text-white rounded-lg hover:bg-orange-700 disabled:opacity-50 cursor-pointer"
              >
                {t("clearMemory")}
              </button>
              <button
                onClick={handlePowerOff}
                disabled={busy}
                className="px-3 py-1.5 text-sm bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-50 cursor-pointer"
              >
                {t("powerOff")}
              </button>
            </>
          )}
          <label className="flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={autoMode}
              onChange={(e) => {
                setAutoMode(e.target.checked);
                if (!e.target.checked) lastReadSerial.current = null;
              }}
              disabled={!connected}
              className="rounded"
            />
            {t("auto")}
          </label>
          <label className="flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={autoClear}
              onChange={(e) => setAutoClear(e.target.checked)}
              disabled={!connected}
              className="rounded"
            />
            {t("clear")}
          </label>
          <label className="flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={autoPowerOff}
              onChange={(e) => setAutoPowerOff(e.target.checked)}
              className="rounded"
            />
            {t("powerOff")}
          </label>
          <label className="flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={beep}
              onChange={(e) => setBeep(e.target.checked)}
              className="rounded"
            />
            {t("beep")}
          </label>
          <button
            onClick={handleClose}
            className="px-3 py-1.5 text-sm bg-slate-200 text-slate-700 rounded-lg hover:bg-slate-300 cursor-pointer"
          >
            {t("close")}
          </button>
        </div>
      </div>

      {error && (
        <div className="text-sm text-red-600 bg-red-50 px-3 py-2 rounded-lg mb-3">{error}</div>
      )}

      {confirmClear && (
        <div role="alertdialog" aria-label={t("clearAnyway")} className="text-sm text-amber-900 bg-amber-50 border border-amber-300 px-3 py-2 rounded-lg mb-3">
          <p className="mb-2">{t("clearSkippedConfirm", { count: lastSkippedCount })}</p>
          <div className="flex gap-2">
            <button
              onClick={() => handleClearMemory(true)}
              disabled={busy || autoMode}
              className="px-3 py-1 text-sm bg-orange-600 text-white rounded-lg hover:bg-orange-700 cursor-pointer"
            >
              {t("clearAnyway")}
            </button>
            <button
              onClick={() => setConfirmClear(false)}
              className="px-3 py-1 text-sm bg-slate-200 text-slate-700 rounded-lg hover:bg-slate-300 cursor-pointer"
            >
              {t("cancel")}
            </button>
          </div>
        </div>
      )}

      {results.length > 0 && (
        <div className="space-y-1.5 max-h-48 overflow-y-auto">
          {results.map((r, i) => (
            <div
              key={i}
              className={`flex items-center justify-between px-3 py-2 rounded-lg text-sm ${
                !r.success ? "bg-red-50" : r.warning ? "bg-amber-50" : "bg-white"
              }`}
            >
              <div className="flex items-center gap-2">
                <span className={`w-2 h-2 rounded-full ${!r.success ? "bg-red-500" : r.warning ? "bg-amber-500" : "bg-green-500"}`} />
                {r.code > 0 && <span className="font-mono font-bold">{r.code}</span>}
                {r.success ? (
                  r.code === 0 && r.cleared ? (
                    <span className="text-orange-600">{t("memoryClearedResult")}</span>
                  ) : r.mode === "readout" ? (
                    <span className="text-green-700">
                      {t("readoutCardsImported", {
                        total: r.punchCount,
                        new: r.newPunches,
                        dup: r.duplicates ?? 0,
                      })}
                    </span>
                  ) : (
                    <span className="text-green-700">
                      {t("punchesResult", { total: r.punchCount })}{r.newPunches > 0 ? ` ${t("punchesNew", { new: r.newPunches })}` : ` ${t("punchesAllKnown")}`}
                      {r.punchCount === 0 && ` ${t("punchesEmpty")}`}
                    </span>
                  )
                ) : (
                  <span className="text-red-600">{r.error}</span>
                )}
                {r.warning && <span className="text-amber-700 font-medium">{r.warning}</span>}
              </div>
              <div className="flex items-center gap-3 text-xs text-slate-500">
                <span className={`font-mono ${r.batteryVoltage < 2.5 ? "text-red-600 font-bold" : ""}`}>
                  {t("bat")}: {r.batteryVoltage.toFixed(2)}V
                </span>
                {r.cleared && <span className="text-orange-500">{t("cleared")}</span>}
                {r.poweredOff && <span className="text-slate-400">{t("off")}</span>}
                <span>{r.timestamp.toLocaleTimeString(undefined, { hour12: false })}</span>
              </div>
            </div>
          ))}
        </div>
      )}

      {connected && results.length === 0 && (
        <p className="text-sm text-slate-500">
          {autoMode
            ? t("autoModeActiveReadout")
            : t("manualModeReadout")}
        </p>
      )}
    </div>
  );
}

