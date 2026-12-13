/**
 * Field mode and the phone chrome (docs/course-editor.md §9, §10; 08 §5.5):
 *
 * - the GPS watch is `useFieldFix` (the viewer draws the fix and its
 *   accuracy ring);
 * - `FieldSection` — the task (Check · Place · Collect, §9 "Field tasks"),
 *   the selected course's or setter map's controls with distance and bearing
 *   from the fix and the task's toggle, and the "Next" line;
 * - `FieldSelection` — the selected control's distance / bearing, the task's
 *   toggle and the nudge pad (±0.1 mm, ±1 m, numeric x / y);
 * - `FieldTopBar`, `AddMenu` — the phone's compact top bar and the floating
 *   `+` that opens the creation tools;
 * - `FieldQueueNotice` — offline, or with writes waiting in the device's
 *   outbox: the count, and Retry / Discard for those the server refused
 *   (§9 "Offline", row D9c).
 */

import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { FIELD_TASKS, NUDGE_FINE_MM, markedFor, metreStepMm, nudge, taskCount, type FieldRow, type FieldTask, type NudgeDir } from "../../../lib/editor/field";
import type { WakeLockState } from "../../../lib/wake-lock";
import type { EditorMode, EditorView } from "../../../lib/editor/state";
import { AREA_CHOICES, type AreaChoice } from "../tools/rail";
import type { FieldSetters } from "../useFieldSetters";
import { AUTO_MARK } from "../../../lib/editor/auto-mark";
import { CHANGED_ELSEWHERE } from "../../../lib/offline/control-outbox";

type Pt = { x: number; y: number };

/** The fix's state as one line: accuracy, waiting, paused, or why there is none; and, in Place / Collect, the screen lock. */
export function FixStatus({ accuracyM, error, watching, paused = false, screen = null, weak = false, close = false }: {
  accuracyM: number | null;
  error: string | null;
  watching: boolean;
  /** The page was hidden (screen off): no fix since it came back (row L3). */
  paused?: boolean;
  /** The screen wake lock while placing or collecting (row L3); null when not asked for; `app`: the Oxygen app's
   *  GPS, which goes on with the screen off (docs/system/android-app.md). */
  screen?: WakeLockState | "app" | null;
  /** Placing or collecting: the fix is too poor for a GPS mark (row L4). */
  weak?: boolean;
  /** Placing or collecting: two controls within the radius, so the GPS marks neither (`autoStep`'s `close`). */
  close?: boolean;
}) {
  const { t } = useTranslation("editor");
  const text = paused ? t("fieldFixPaused")
    : weak && accuracyM !== null && accuracyM > AUTO_MARK.maxAccuracyM ? t("fieldAutoWeak", { m: Math.round(accuracyM) })
    : weak ? t("fieldAutoStale")
    : close ? t("fieldAutoClose")
    : accuracyM !== null && error !== "denied"
      ? t("fieldFixAccuracy", { m: Math.round(accuracyM) })
      : error === "denied" ? t("fieldFixDenied")
        : error ? t("fieldFixUnavailable")
          : watching ? t("fieldFixWaiting") : t("fieldFixOff");
  const state = paused ? "paused" : accuracyM !== null && error !== "denied" ? "fix" : error === "denied" ? "denied" : error ? "unavailable" : watching ? "waiting" : "off";
  return (
    <span data-testid="editor-field-fix" data-state={state} data-screen={screen ?? ""} data-auto={weak ? "weak" : close ? "close" : ""} className={weak || close ? "text-amber-700" : "text-slate-500"}>
      {text}{screen === "on" && <> · {t("fieldScreenOn")}</>}{screen === "app" && <> · {t("fieldAppGps")}</>}
    </span>
  );
}

const ROW = "min-h-11 w-full flex items-center gap-2 px-2.5 text-left";

/**
 * The control the setter stands at (§9 "At a control", `hereFor`): its code large, the distance, and whether it is
 * done for the task, even when it was marked already; gone again when the setter walks out of its circle.
 */
export function FieldHere({ row, task, weak = false }: { row: FieldRow; task: FieldTask; /** The fix is too poor for a GPS mark. */ weak?: boolean }) {
  const { t } = useTranslation("editor");
  const done = markedFor(row, task);
  return (
    <div data-testid="editor-field-here" data-control-id={row.id} data-done={done ? "true" : "false"}
      className={`px-3 py-1.5 rounded-lg flex items-center gap-3 tabular-nums ${done ? "bg-emerald-50 text-emerald-800 border border-emerald-200" : "bg-amber-50 text-amber-900 border border-amber-200"}`}>
      <span className="text-2xl font-bold leading-none" data-testid="editor-field-here-code">{row.code}</span>
      <span className="text-lg font-semibold" data-testid="editor-field-here-distance">{t("fieldHereM", { m: row.distanceM ?? 0 })}</span>
      <span className="ml-auto text-sm font-medium text-right">{t(done ? `fieldHereDone_${task}` : weak && task !== "check" ? "fieldHereWeak" : `fieldHereTodo_${task}`)}</span>
    </div>
  );
}


/**
 * The control list (§9): course order, distance and bearing from the fix, one toggle per control row. Above it
 * the task (§9 "Field tasks", slice L: Check · Place · Collect — what the toggle and the counts are about) and the
 * setter-map picker (F10; 08 §5.5 "the selected course or setter map"): with a setter map picked the list is
 * that setter's controls in the sheet's code order — the same rows, distances and toggles — with its own
 * "Setter n · k/m …" line; *None* is the course's list. The pick is this list's; the course stays selected.
 * While placing or collecting, the first line names the nearest control not done yet ("Next").
 */
export function FieldSection({ rows, setters, onPickSetter, setterOnly = true, onSetterOnly, task, onTask, next = null, hideNextOf = null, selectedControlId, onSelectRow, onToggle, canToggle, hasCourse }: {
  rows: FieldRow[];
  setters: FieldSetters;
  onPickSetter: (seq: number | null) => void;
  /** With a setter map picked: the map draws only its controls (§9 "Setter map on the map"). */
  setterOnly?: boolean;
  onSetterOnly?: (on: boolean) => void;
  task: FieldTask;
  /** Null: Check only (a venue box has no marks), no picker. */
  onTask: ((task: FieldTask) => void) | null;
  /** Place / Collect: the nearest row not done (L4); null otherwise or when all are done. */
  next?: { row: FieldRow; allDone: false } | { row: null; allDone: true } | null;
  /** The control the setter stands at (`hereFor`, named large in the sheet's top part): no Next line for it too. */
  hideNextOf?: number | null;
  selectedControlId: number | null;
  onSelectRow: (id: number) => void;
  onToggle: ((id: number, value: boolean) => void) | null;
  canToggle: boolean;
  hasCourse: boolean;
}) {
  const { t } = useTranslation("editor");
  const { setters: list, picked, rows: setterRows, codeOf } = setters;
  const segment = (active: boolean) => `min-h-9 px-2.5 text-xs cursor-pointer ${active ? "bg-purple-100 text-purple-700 font-medium" : "text-slate-600"}`;
  const taskPicker = onTask && (
    <div className="flex rounded-md border border-slate-200 overflow-hidden shrink-0" role="group" aria-label={t("fieldTask")} data-testid="editor-field-task" data-task={task}>
      {FIELD_TASKS.map((k) => (
        <button key={k} type="button" data-testid={`editor-field-task-${k}`} aria-pressed={task === k} className={segment(task === k)} onClick={() => onTask(k)}>
          {t(`fieldTask_${k}`)}
        </button>
      ))}
    </div>
  );
  const kpi = setterRows && picked?.setter ? (() => { const c = taskCount(setterRows, task); return t("fieldSetterKpi", { n: picked.setter.index, kpi: t(`fieldKpi_${task}`, c) }); })() : null;
  const picker = (
    <div className="px-2.5 py-1 flex items-center gap-2 flex-wrap">
      {taskPicker}
      {list.length > 0 && (
        <label className="flex items-center gap-1.5 text-slate-500 min-w-0">
          {t("fieldSetterPicker")}
          <select data-testid="editor-field-setter-picker" value={picked?.seq ?? ""}
            onChange={(e) => onPickSetter(e.target.value === "" ? null : Number(e.target.value))}
            className="min-w-0 max-w-[10rem] min-h-9 text-xs border border-slate-200 rounded-md px-1.5 bg-white">
            <option value="">{t("fieldSetterNone")}</option>
            {list.map((s) => <option key={s.seq} value={s.seq}>{s.name}</option>)}
          </select>
        </label>
      )}
      {picked?.setter && onSetterOnly && (
        <button type="button" data-testid="editor-field-setter-only" aria-pressed={setterOnly} title={t("fieldSetterOnlyTitle")}
          onClick={() => onSetterOnly(!setterOnly)}
          className={`min-h-9 px-2 rounded-md border text-xs cursor-pointer ${setterOnly ? "border-purple-300 bg-purple-100 text-purple-700" : "border-slate-200 text-slate-600"}`}>
          {t("fieldSetterOnly")}
        </button>
      )}
      {kpi && <span data-testid="editor-field-setter-kpi" data-task={task} className="ml-auto shrink-0 text-emerald-700">{kpi}</span>}
      {!kpi && hasCourse && rows.length > 0 && (
        <span data-testid="editor-field-list-kpi" data-task={task} className="ml-auto shrink-0 text-emerald-700">{t(`fieldKpi_${task}`, taskCount(rows, task))}</span>
      )}
    </div>
  );
  const missing = picked?.setter?.unassigned ?? [];
  const warning = missing.length > 0 && (
    <p className="px-2.5 py-1 text-amber-700" data-testid="editor-field-setter-unassigned" data-count={missing.length}>
      {t("layoutSetterUnassigned", { count: missing.length, codes: missing.map((id) => codeOf.get(id) ?? String(id)).join(", ") })}
    </p>
  );
  const nextLine = next && (
    next.row ? (
      <button type="button" data-testid="editor-field-next" data-control-id={next.row.id} data-distance-m={next.row.distanceM ?? ""}
        onClick={() => onSelectRow(next.row.id)} className="mx-2.5 my-1 min-h-10 px-2 rounded-md bg-purple-50 text-purple-800 text-left text-base font-medium tabular-nums cursor-pointer">
        {next.row.distanceM !== null ? t("fieldNext", { code: next.row.code, m: next.row.distanceM, deg: next.row.bearingDeg }) : t("fieldNextNoFix", { code: next.row.code })}
      </button>
    ) : (
      <p data-testid="editor-field-next" data-control-id="" className="px-2.5 py-1 text-emerald-700">{t(task === "out" ? "fieldAllDone_out" : "fieldAllDone_collected")}</p>
    )
  );
  if (!setterRows && !hasCourse) return <>{picker}{warning}<p className="px-2.5 py-2 text-slate-400" data-testid="editor-field-no-course">{t("fieldNoCourse")}</p></>;
  return (
    <>
    {picker}
    {warning}
    {!(hideNextOf !== null && next?.row?.id === hideNextOf) && nextLine}
    <FieldList rows={setterRows ?? rows} task={task} selectedControlId={selectedControlId} onSelectRow={onSelectRow} onToggle={onToggle} canToggle={canToggle} setter={picked?.seq ?? null} />
    </>
  );
}

/** The marks a row has besides the task's own (its toggle): small signs, the words in the title. */
function OtherMarks({ row, task }: { row: FieldRow; task: FieldTask }) {
  const { t } = useTranslation("editor");
  const signs = ([
    ["check", row.checked, "✓", t("fieldCheck"), "text-emerald-600"],
    ["out", row.out, "⚑", t("fieldMark_out"), "text-orange-600"],
    ["collected", row.collected, "⤓", t("fieldMark_collected"), "text-slate-500"],
  ] as const).filter(([k, on]) => on && k !== task);
  if (signs.length === 0) return null;
  return (
    <span className="flex gap-0.5 text-xs" data-testid="editor-field-row-marks">
      {signs.map(([k, , sign, label, cls]) => <span key={k} title={label} aria-label={label} className={cls}>{sign}</span>)}
    </span>
  );
}

function FieldList({ rows, task, selectedControlId, onSelectRow, onToggle, canToggle, setter }: {
  rows: FieldRow[];
  task: FieldTask;
  selectedControlId: number | null;
  onSelectRow: (id: number) => void;
  onToggle: ((id: number, value: boolean) => void) | null;
  canToggle: boolean;
  setter: number | null;
}) {
  const { t } = useTranslation("editor");
  return (
    <ul data-testid="editor-field-list" data-setter={setter ?? ""} data-task={task} className="divide-y divide-slate-100">
      {rows.map((r, i) => (
        <li key={`${r.id}-${i}`} data-testid="editor-field-row" data-control-id={r.id} data-kind={r.kind}
          data-distance-m={r.distanceM ?? ""} data-bearing-deg={r.bearingDeg ?? ""} data-checked={r.checked ? "true" : "false"}
          data-out={r.out ? "true" : "false"} data-collected={r.collected ? "true" : "false"}
          className={`flex items-center ${r.id === selectedControlId ? "bg-purple-50" : ""}`}>
          <button type="button" className={`${ROW} flex-1 min-w-0 cursor-pointer`} onClick={() => onSelectRow(r.id)}>
            <span className="w-10 font-medium text-slate-700 truncate">{r.kind === "control" ? r.code : t(r.kind === "start" ? "kindStart" : "kindFinish")}</span>
            <span className="flex-1 text-slate-600 tabular-nums">{r.distanceM !== null ? t("fieldDistance", { m: r.distanceM }) : "—"}</span>
            <OtherMarks row={r} task={task} />
            <span className="w-12 text-right text-slate-500 tabular-nums">{r.bearingDeg !== null ? `${r.bearingDeg}°` : ""}</span>
          </button>
          {r.kind === "control" && (
            <CheckToggle checked={markedFor(r, task)} disabled={!onToggle || !canToggle} onChange={(v) => onToggle?.(r.id, v)} testId="editor-field-check" task={task} />
          )}
        </li>
      ))}
    </ul>
  );
}

const TOGGLE_ON: Record<FieldTask, string> = {
  check: "bg-emerald-600 border-emerald-600 text-white",
  out: "bg-orange-500 border-orange-500 text-white",
  collected: "bg-slate-600 border-slate-600 text-white",
};

function CheckToggle({ checked, disabled, onChange, testId, label, task }: { checked: boolean; disabled: boolean; onChange: (v: boolean) => void; testId: string; label?: string; task: FieldTask }) {
  const { t } = useTranslation("editor");
  const title = task === "check" ? t("fieldCheck") : t(`fieldMark_${task}`);
  return (
    <button type="button" data-testid={testId} data-task={task} aria-pressed={checked} disabled={disabled} title={title}
      onClick={() => onChange(!checked)}
      className={`min-h-11 min-w-11 px-2 flex items-center justify-center gap-1.5 rounded-md cursor-pointer disabled:opacity-40 disabled:cursor-default ${checked ? "text-slate-800" : "text-slate-400"}`}>
      <span aria-hidden className={`w-5 h-5 rounded border flex items-center justify-center text-xs ${checked ? TOGGLE_ON[task] : "border-slate-300"}`}>{checked ? "✓" : ""}</span>
      {label && <span className="text-xs">{label}</span>}
    </button>
  );
}

/** The selected control in Field mode: distance / bearing from the fix, the task's toggle, the nudge pad (§9). */
export function FieldSelection({ row, pt, mapScale, onNudge, onToggle, canToggle, canMove, task = "check", onClose }: {
  row: FieldRow | null;
  pt: Pt | null;
  mapScale: number | null;
  onNudge: (pt: Pt) => void;
  onToggle: ((value: boolean) => void) | null;
  canToggle: boolean;
  canMove: boolean;
  task?: FieldTask;
  /** Clears the selection (✕; Escape and the app's Back do the same). */
  onClose?: () => void;
}) {
  const { t } = useTranslation("editor");
  const close = onClose && (
    <button type="button" data-testid="editor-field-selection-close" aria-label={t("fieldSelectionClose")} title={t("fieldSelectionClose")}
      onClick={onClose} className="min-h-9 min-w-9 rounded-md text-slate-500 hover:bg-slate-100 flex items-center justify-center cursor-pointer">✕</button>
  );
  return (
    <div data-testid="editor-field-selection" className="px-2.5 py-1.5 flex flex-col gap-1.5">
      {!row && close && <div className="flex justify-end">{close}</div>}
      {row && (
        <div className="flex items-center gap-2">
          <span data-testid="editor-field-selection-distance" data-distance-m={row.distanceM ?? ""} data-bearing-deg={row.bearingDeg ?? ""} className="flex-1 text-slate-600 tabular-nums">
            {row.distanceM !== null ? t("fieldDistanceBearing", { m: row.distanceM, deg: row.bearingDeg }) : t("fieldNoDistance")}
          </span>
          {row.kind === "control" && (
            <CheckToggle checked={markedFor(row, task)} disabled={!onToggle || !canToggle} onChange={(v) => onToggle?.(v)} testId="editor-field-selection-check"
              label={task === "check" ? t("fieldCheck") : t(`fieldMark_${task}`)} task={task} />
          )}
          {close}
        </div>
      )}
      {pt && <NudgePad pt={pt} mapScale={mapScale} onNudge={onNudge} disabled={!canMove} />}
    </div>
  );
}

const PAD = "min-h-11 min-w-11 rounded-md border border-slate-200 bg-white text-slate-700 flex items-center justify-center cursor-pointer disabled:opacity-40 disabled:cursor-default";
const ARROWS: Record<NudgeDir, string> = { up: "↑", down: "↓", left: "←", right: "→" };

/** ±0.1 mm and ±1 m steps and numeric fields (08 §5.5 "Precision"): each press or commit is one move. */
export function NudgePad({ pt, mapScale, onNudge, disabled }: { pt: Pt; mapScale: number | null; onNudge: (pt: Pt) => void; disabled: boolean }) {
  const { t } = useTranslation("editor");
  const [unit, setUnit] = useState<"mm" | "m">("mm");
  const step = unit === "m" && mapScale ? metreStepMm(mapScale) : NUDGE_FINE_MM;
  // Grid cells of the 3 × 3 pad: up, left, unit, right, down.
  const CELL: Record<NudgeDir, string> = { up: "col-start-2 row-start-1", left: "col-start-1 row-start-2", right: "col-start-3 row-start-2", down: "col-start-2 row-start-3" };
  const arrow = (dir: NudgeDir) => (
    <button type="button" data-testid={`editor-nudge-${dir}-${unit}`} aria-label={t(`nudge_${dir}`, { step: unit === "m" ? "1 m" : "0.1 mm" })}
      disabled={disabled} className={`${PAD} ${CELL[dir]}`} onClick={() => onNudge(nudge(pt, dir, step))}>
      {ARROWS[dir]}
    </button>
  );
  const field = (axis: "x" | "y") => (
    <label className="flex items-center gap-1 text-xs text-slate-500">
      {axis}
      <input data-testid={`editor-nudge-${axis}`} key={`${axis}:${pt[axis]}`} type="number" inputMode="decimal" step={0.1} defaultValue={pt[axis].toFixed(2)} disabled={disabled}
        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
        onBlur={(e) => {
          const v = parseFloat(e.target.value);
          if (Number.isFinite(v) && Math.abs(v - pt[axis]) > 1e-6) onNudge({ ...pt, [axis]: v });
        }}
        className="w-20 min-h-9 px-1.5 border border-slate-200 rounded bg-white text-sm tabular-nums" />
    </label>
  );
  return (
    <div data-testid="editor-nudge-pad" className="flex items-center gap-3">
      <div className="grid grid-cols-[repeat(3,2.75rem)] gap-1">
        {arrow("up")}
        {arrow("left")}
        <button type="button" data-testid="editor-nudge-unit" data-unit={unit} disabled={!mapScale} title={t("nudgeUnit")}
          className={`${PAD} col-start-2 row-start-2 text-xs`} onClick={() => setUnit((u) => (u === "mm" ? "m" : "mm"))}>
          {unit === "m" ? "1 m" : "0.1"}
        </button>
        {arrow("right")}
        {arrow("down")}
      </div>
      <div className="flex flex-col gap-1">{field("x")}{field("y")}</div>
    </div>
  );
}

/**
 * Offline, or with Field mode's writes waiting in the device's outbox (§9 "Offline", D9c): moves and check-offs
 * are kept and sent on reconnect; the count of those waiting, and the refused ones with Retry / Discard.
 */
export function FieldQueueNotice({ online, waiting, failed, reason, onRetry, onDiscard }: {
  online: boolean;
  /** Entries pending or in conflict. */
  waiting: number;
  failed: number;
  /** The first refused entry's reason (the server's message, or `CHANGED_ELSEWHERE`). */
  reason: string | null;
  onRetry: () => void;
  onDiscard: () => void;
}) {
  const { t } = useTranslation("editor");
  const line = !online
    ? waiting > 0 ? t("fieldQueueOffline", { count: waiting }) : t("fieldOffline")
    : waiting > 0 ? t("fieldQueueSending", { count: waiting }) : null;
  return (
    <div data-testid="editor-field-offline" data-online={String(online)} data-pending={waiting} data-failed={failed} role="status"
      className="pointer-events-auto rounded-md border border-amber-300 bg-amber-50 text-amber-900 text-xs px-2 py-1.5 flex flex-col gap-1">
      {line && <p>{line}</p>}
      {failed > 0 && (
        <>
          <p data-testid="editor-field-queue-failed">{t("fieldQueueFailed", { count: failed, reason: reason === CHANGED_ELSEWHERE ? t("fieldQueueChanged") : reason ?? "" })}</p>
          <div className="flex gap-1.5">
            <button type="button" data-testid="editor-field-queue-retry" onClick={onRetry} disabled={!online}
              className="min-h-8 px-2 rounded bg-amber-600 text-white cursor-pointer disabled:opacity-50">{t("fieldQueueRetry")}</button>
            <button type="button" data-testid="editor-field-queue-discard" onClick={onDiscard}
              className="min-h-8 px-2 rounded border border-amber-300 cursor-pointer">{t("fieldQueueDiscard")}</button>
          </div>
        </>
      )}
    </div>
  );
}

/** The phone's compact top bar (§10): back, course picker, mode switch, overflow. */
export function FieldTopBar({ backTo, courses, selectedCourseId, onSelectCourse, mode, onMode, overflow, presence }: {
  backTo: string;
  courses: { id: number; name: string }[];
  selectedCourseId: number | null;
  onSelectCourse: (id: number | null) => void;
  mode: EditorMode;
  onMode: (mode: EditorMode) => void;
  overflow: ReactNode;
  presence?: ReactNode;
}) {
  const { t } = useTranslation("editor");
  const segment = (active: boolean) => `min-h-9 px-2.5 text-xs cursor-pointer ${active ? "bg-purple-100 text-purple-700 font-medium" : "text-slate-600"}`;
  return (
    <div className="flex items-center gap-1.5 min-w-0" data-testid="editor-field-top-bar">
      <Link to={backTo} data-testid="editor-back" aria-label={t("back")} className="min-h-9 min-w-9 flex items-center justify-center rounded-md text-slate-600 hover:bg-slate-100">←</Link>
      <select data-testid="editor-course-picker" aria-label={t("course")} value={selectedCourseId ?? ""}
        onChange={(e) => onSelectCourse(e.target.value === "" ? null : Number(e.target.value))}
        className="min-w-0 max-w-[8rem] min-h-9 text-xs border border-slate-200 rounded-md px-1.5 bg-white">
        <option value="">{t("noCourse")}</option>
        {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
      <div className="flex rounded-md border border-slate-200 overflow-hidden shrink-0" role="group" aria-label={t("mode")}>
        {(["course", "field"] as const).map((m) => (
          <button key={m} type="button" data-testid={`editor-mode-${m}`} aria-pressed={mode === m} className={segment(mode === m)} onClick={() => onMode(m)}>
            {t(m === "course" ? "modeCourse" : "modeField")}
          </button>
        ))}
      </div>
      {presence}
      {overflow}
    </div>
  );
}

/** The overflow menu's body: what the desktop top bar holds beside the mode switch. */
export function OverflowMenu({ view, onView, canUndo, canRedo, onUndo, onRedo, hideOthers, canHideOthers, onToggleHideOthers, cutsEnabled, cutsBusy, onToggleCuts, placementLoupe, onTogglePlacementLoupe }: {
  view: EditorView; onView: (v: EditorView) => void;
  canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void;
  hideOthers: boolean; canHideOthers: boolean; onToggleHideOthers: () => void;
  cutsEnabled: boolean; cutsBusy: boolean; onToggleCuts: () => void;
  /** F27: the placement loupe toggle — the loupe above the pin-drop crosshair. */
  placementLoupe: boolean; onTogglePlacementLoupe: () => void;
}) {
  const { t } = useTranslation("editor");
  const { t: tc } = useTranslation("courses");
  const [open, setOpen] = useState(false);
  const item = (testId: string, label: string, onClick: () => void, opts: { disabled?: boolean; pressed?: boolean; keepOpen?: boolean } = {}) => (
    <button type="button" data-testid={testId} disabled={opts.disabled} aria-pressed={opts.pressed}
      onClick={() => { onClick(); if (!opts.keepOpen) setOpen(false); }}
      className="min-h-11 w-full px-3 text-left text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer flex items-center justify-between gap-3">
      <span>{label}</span>
      {opts.pressed !== undefined && <span className={opts.pressed ? "text-purple-700" : "text-slate-300"}>{opts.pressed ? "●" : "○"}</span>}
    </button>
  );
  return (
    <div className="relative ml-auto shrink-0">
      <button type="button" data-testid="editor-overflow" aria-expanded={open} aria-label={t("more")} onClick={() => setOpen((v) => !v)}
        className="min-h-9 min-w-9 rounded-md text-slate-600 hover:bg-slate-100 cursor-pointer text-lg leading-none">⋯</button>
      {open && (
        <div data-testid="editor-overflow-menu" className="absolute right-0 top-full mt-1 z-40 w-56 bg-white rounded-lg border border-slate-200 shadow-lg py-1">
          {item("editor-undo", tc("editor.undo"), onUndo, { disabled: !canUndo })}
          {item("editor-redo", tc("editor.redo"), onRedo, { disabled: !canRedo })}
          {item("editor-view-course", t("viewCourse"), () => onView("course"), { pressed: view === "course" })}
          {item("editor-view-all", t("viewAll"), () => onView("all"), { pressed: view === "all" })}
          {item("editor-hide-others", tc("editor.hideOtherControls"), onToggleHideOthers, { disabled: !canHideOthers, pressed: hideOthers })}
          {item("editor-toggle-cuts", tc("editor.toggleCuts"), onToggleCuts, { disabled: cutsBusy, pressed: cutsEnabled })}
          {item("editor-placement-loupe", tc("editor.placementLoupe"), onTogglePlacementLoupe, { pressed: placementLoupe })}
        </div>
      )}
    </div>
  );
}

export type AddChoice = { kind: "place"; tool: "start" | "control" | "finish" } | { kind: "area"; area: AreaChoice } | { kind: "text" };

/** The floating `+` (§10): the creation tools, armed in the pin-drop flow. */
export function AddMenu({ bottomPx, onPick, disabled, canTonerSaver }: { bottomPx: number; onPick: (c: AddChoice) => void; disabled: boolean; canTonerSaver: boolean }) {
  const { t } = useTranslation("editor");
  const [open, setOpen] = useState(false);
  const pick = (c: AddChoice) => { setOpen(false); onPick(c); };
  const item = (testId: string, label: string, c: AddChoice, off = false) => (
    <button key={testId} type="button" data-testid={testId} disabled={off} onClick={() => pick(c)}
      className="min-h-11 w-full px-3 text-left text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer">{label}</button>
  );
  return (
    // Left of the viewer's corner buttons (zoom, locate…), which stand above the sheet too.
    <div className="pointer-events-auto absolute right-14 z-30 flex flex-col items-end gap-2" style={{ bottom: bottomPx + 12 }}>
      {open && (
        <div data-testid="editor-add-menu" className="w-60 max-h-[50vh] overflow-y-auto bg-white rounded-lg border border-slate-200 shadow-lg py-1">
          {item("editor-add-K", t("toolControl"), { kind: "place", tool: "control" })}
          {item("editor-add-S", t("toolStart"), { kind: "place", tool: "start" })}
          {item("editor-add-M", t("toolFinish"), { kind: "place", tool: "finish" })}
          {item("editor-add-T", t("toolText"), { kind: "text" })}
          <div className="h-px bg-slate-100 my-1" />
          {AREA_CHOICES.map((a) => item(`editor-area-${a}`, t(`kind_${a}`), { kind: "area", area: a }, a === "toner_saver" && !canTonerSaver))}
        </div>
      )}
      <button type="button" data-testid="editor-field-add" aria-expanded={open} aria-label={t("add")} disabled={disabled} onClick={() => setOpen((v) => !v)}
        className="w-14 h-14 rounded-full bg-purple-600 text-white text-3xl leading-none shadow-lg flex items-center justify-center cursor-pointer disabled:opacity-40">+</button>
    </div>
  );
}
