/** Status values matching MeOS RunnerStatus */
export const RunnerStatus = {
  Unknown: 0,
  OK: 1,
  NoTiming: 2,
  MissingPunch: 3,
  DNF: 4,
  DQ: 5,
  OverMaxTime: 6,
  OutOfCompetition: 15,
  DNS: 20,
  Cancel: 21,
  NotCompeting: 99,
} as const;

/** TransferFlags bitfield values matching MeOS oRunner.TransferFlags */
export const TransferFlags = {
  FlagAutoDNS: 64,
  FlagAddedViaAPI: 128,
  FlagOutsideCompetition: 256,
  FlagNoTiming: 512,
  FlagPayBeforeResult: 2048,
} as const;

/** Check if a specific TransferFlags bit is set */
export function hasTransferFlag(flags: number, flag: number): boolean {
  return (flags & flag) !== 0;
}

/** Payment mode values matching MeOS oRunner.PayMode */
export const PAY_MODE = { none: 0, billed: 1, onSite: 2, card: 3, swish: 4, cash: 5 } as const;
export type PayMode = (typeof PAY_MODE)[keyof typeof PAY_MODE];

export type RunnerStatusValue =
  (typeof RunnerStatus)[keyof typeof RunnerStatus];

/**
 * Statuses that represent a real race result, i.e. something we report
 * onward (Eventor, LiveResults, result list). DNS and NotCompeting are
 * included because the entry is real and the organizer may need to
 * report it; only Cancel (withdrawn entry) is excluded.
 */
export const RACE_RESULT_STATUSES: readonly RunnerStatusValue[] = [
  RunnerStatus.OK,
  RunnerStatus.NoTiming,
  RunnerStatus.MissingPunch,
  RunnerStatus.DNF,
  RunnerStatus.DQ,
  RunnerStatus.OverMaxTime,
  RunnerStatus.OutOfCompetition,
  RunnerStatus.DNS,
  RunnerStatus.NotCompeting,
];

/**
 * Statuses that represent a withdrawn entry — the runner is not
 * participating, didn't pay, and must not be counted toward
 * totalRunners or any per-class / per-club / status bucket.
 */
export const WITHDRAWN_STATUSES: readonly RunnerStatusValue[] = [
  RunnerStatus.Cancel,
];

/**
 * Statuses that exclude a runner from "in the forest" / control
 * completion calculations. These are runners who definitively did not
 * pass through the controls — either by withdrawal, no-show, or by
 * design (NoTiming class, NotCompeting exhibition, OutOfCompetition).
 */
export const IN_FOREST_EXCLUDED_STATUSES: readonly RunnerStatusValue[] = [
  RunnerStatus.NoTiming,
  RunnerStatus.DNS,
  RunnerStatus.Cancel,
  RunnerStatus.NotCompeting,
  RunnerStatus.OutOfCompetition,
];

/** True for `Cancel` — a withdrawn entry (Återbud). */
export function isWithdrawn(status: RunnerStatusValue): boolean {
  return status === RunnerStatus.Cancel;
}

/**
 * True for any non-withdrawn status. Use this when deciding whether a
 * runner counts toward `totalRunners` / per-class / per-club totals.
 */
export function isParticipant(status: RunnerStatusValue): boolean {
  return !isWithdrawn(status);
}

/**
 * True if the runner has a final outcome — a non-zero race-result
 * status (OK / MP / DNF / DQ / OverMaxTime / OutOfCompetition / DNS /
 * NoTiming / NotCompeting), or `Unknown` with a finish time recorded.
 *
 * Cancel returns false: a withdrawn entry never gets a result.
 */
export function isFinished(
  status: RunnerStatusValue,
  finishTime: number,
): boolean {
  if (RACE_RESULT_STATUSES.includes(status)) return true;
  // `!== 0`, not `> 0`: callers pass stored relative times too, which are
  // negative for a finish before ZeroTime (RES-05).
  return status === RunnerStatus.Unknown && finishTime !== 0;
}

/** i18n translation keys produced by {@link runnerStatusKey} */
export type RunnerStatusKey =
  | "ok"
  | "dns"
  | "dnf"
  | "missingPunch"
  | "dq"
  | "overMaxTime"
  | "cancelled"
  | "noTiming"
  | "outOfCompetition"
  | "notCompeting"
  | "unknown";

/** Map a runner status to its i18n translation key (for use with status namespace) */
export function runnerStatusKey(status: RunnerStatusValue): RunnerStatusKey {
  switch (status) {
    case RunnerStatus.OK: return "ok";
    case RunnerStatus.DNS: return "dns";
    case RunnerStatus.DNF: return "dnf";
    case RunnerStatus.MissingPunch: return "missingPunch";
    case RunnerStatus.DQ: return "dq";
    case RunnerStatus.OverMaxTime: return "overMaxTime";
    case RunnerStatus.Cancel: return "cancelled";
    case RunnerStatus.NoTiming: return "noTiming";
    case RunnerStatus.OutOfCompetition: return "outOfCompetition";
    case RunnerStatus.NotCompeting: return "notCompeting";
    case RunnerStatus.Unknown:
    default: return "unknown";
  }
}

export function runnerStatusLabel(status: RunnerStatusValue): string {
  switch (status) {
    case RunnerStatus.OK:
      return "OK";
    case RunnerStatus.DNS:
      return "Did Not Start";
    case RunnerStatus.DNF:
      return "Did Not Finish";
    case RunnerStatus.MissingPunch:
      return "Missing Punch";
    case RunnerStatus.DQ:
      return "Disqualified";
    case RunnerStatus.OverMaxTime:
      return "Over max time";
    case RunnerStatus.Cancel:
      return "Cancelled";
    case RunnerStatus.NoTiming:
      return "No timing";
    case RunnerStatus.OutOfCompetition:
      return "Out of competition";
    case RunnerStatus.NotCompeting:
      return "Not competing";
    case RunnerStatus.Unknown:
    default:
      return "Unknown";
  }
}

/** Descriptive explanation for each status (used in filter selects) */
export function runnerStatusDescription(status: RunnerStatusValue): string {
  switch (status) {
    case RunnerStatus.OK:
      return "Finished with all controls punched";
    case RunnerStatus.DNS:
      return "Did not start";
    case RunnerStatus.DNF:
      return "Did not finish -- retired during race";
    case RunnerStatus.MissingPunch:
      return "Finished but missing one or more controls";
    case RunnerStatus.DQ:
      return "Disqualified";
    case RunnerStatus.OverMaxTime:
      return "Exceeded maximum allowed time";
    case RunnerStatus.Cancel:
      return "Entry cancelled";
    case RunnerStatus.NoTiming:
      return "Finished without timing data";
    case RunnerStatus.OutOfCompetition:
      return "Running outside of competition";
    case RunnerStatus.NotCompeting:
      return "Not competing (exhibition entry)";
    case RunnerStatus.Unknown:
    default:
      return "No result registered yet";
  }
}

/**
 * Logical status groups for filtering and dashboard.
 * These combine MeOS statuses into orienteering-meaningful categories.
 */
export type LogicalStatus =
  | "not-started"   // Unknown status, no result, no punches, and time < start
  | "in-forest"     // Unknown status, no result, but (punches exists or time >= start)
  | "finished"      // Has a result (Status > 0) or has finish time
  | number;         // Specific MeOS status value

/** All status filter options for select dropdowns */
export const STATUS_FILTER_OPTIONS: {
  value: string;
  label: string;
  description: string;
}[] = [
    { value: "", label: "All statuses", description: "Show all runners" },
    { value: "not-started", label: "Not yet started", description: "Waiting to start" },
    { value: "in-forest", label: "In the forest", description: "Started but no result yet" },
    { value: "finished", label: "Finished", description: "Has a result (any)" },
    { value: String(RunnerStatus.OK), label: "OK", description: "Finished with all controls punched" },
    { value: String(RunnerStatus.MissingPunch), label: "MP -- Missing Punch", description: "Missing one or more controls" },
    { value: String(RunnerStatus.DNF), label: "DNF -- Did Not Finish", description: "Retired during race" },
    { value: String(RunnerStatus.DNS), label: "DNS -- Did Not Start", description: "Did not start" },
    { value: String(RunnerStatus.DQ), label: "DQ -- Disqualified", description: "Disqualified" },
    { value: String(RunnerStatus.OverMaxTime), label: "Over Max Time", description: "Exceeded maximum allowed time" },
    { value: String(RunnerStatus.Cancel), label: "Cancelled", description: "Entry cancelled" },
    { value: String(RunnerStatus.NotCompeting), label: "Not Competing", description: "Exhibition entry" },
  ];

/** Status summary counts for the dashboard */
export interface StatusCounts {
  notStarted: number;
  inForest: number;
  finished: number;
  /** Withdrawn entries (Status = Cancel). Not counted in totalRunners. */
  cancelled: number;
  /** Runners waiting to start (Unknown status, no start time — excludes DNS/Cancel) */
  startListCount: number;
  /** Runners with a result booked (Status !== 0) */
  resultCount: number;
}

/**
 * MeOS stores all times in DECISECONDS (tenths of a second).
 * ZeroTime 288000 = 28800.0 seconds = 08:00:00
 * StartTime 456600 = 45660.0 seconds = 12:41:00
 */

/** Convert MeOS deciseconds to seconds */
export function meosToSeconds(deciseconds: number): number {
  return Math.floor(deciseconds / 10);
}

/** Convert seconds to MeOS deciseconds */
export function secondsToMeos(seconds: number): number {
  return seconds * 10;
}

/** Format a MeOS time (deciseconds since midnight) to HH:MM:SS */
export function formatMeosTime(deciseconds: number): string {
  if (deciseconds <= 0) return "-";
  const totalSec = Math.floor(deciseconds / 10);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${h.toString().padStart(2, "0")}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
}

/** Format a MeOS running time (deciseconds) to M:SS or H:MM:SS */
export function formatRunningTime(deciseconds: number): string {
  if (deciseconds <= 0) return "-";
  const totalSec = Math.floor(deciseconds / 10);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  }
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/** Parse a HH:MM:SS time string to MeOS deciseconds */
export function parseMeosTime(time: string): number {
  const parts = time.split(":").map(Number);
  let seconds = 0;
  if (parts.length === 3) {
    seconds = parts[0] * 3600 + parts[1] * 60 + parts[2];
  } else if (parts.length === 2) {
    seconds = parts[0] * 60 + parts[1];
  }
  return seconds * 10; // Convert to deciseconds for MeOS storage
}

export type EventorEnvironment = "prod" | "test";

/** Editable Oxygen event kinds. Eventor classifications map to a subset. */
export const EVENT_KINDS = [
  "competition",
  "championship",
  "international",
  "national",
  "district",
  "local",
  "club",
  "club_training",
  "weekly_course",
  "training",
  "other",
] as const;

export type EventKind = (typeof EVENT_KINDS)[number];

export function isEventKind(value: string): value is EventKind {
  return (EVENT_KINDS as readonly string[]).includes(value);
}

export const EVENTOR_CLASSIFICATION_KINDS: Readonly<Record<number, EventKind>> = {
  1: "championship",
  2: "national",
  3: "district",
  4: "local",
  5: "club",
  6: "international",
};

export function eventKindFromClassification(classificationId: number): EventKind {
  return EVENTOR_CLASSIFICATION_KINDS[classificationId] ?? "competition";
}

/** Event summary as returned by the registry. */
export interface EventInfo {
  id: number;
  name: string;
  annotation: string;
  date: string;
  nameId: string;
  /** Editable Oxygen event kind. */
  kind: EventKind;
  /** User-defined label when `kind === "other"`. */
  kindCustom: string;
  /** A throwaway event the Test Lab may fill with synthetic data. */
  isTestEvent: boolean;
  /** The Eventor environment this event is linked to, if any */
  eventorEnv?: EventorEnvironment;
  /** Eventor event ID. Used to build QR links on receipts. */
  eventorEventId?: number;
  /**
   * Eventor classification when `eventor_event_meta` is cached for this event.
   * 1 Championship, 2 National, 3 District, 4 Local, 5 Club, 6 International.
   */
  classificationId?: number;
  /** True when the current user has `event.manage` on this event. */
  canManage?: boolean;
  /** Display name of the user who created the event, when known. */
  owner?: string;
  /**
   * True when the current user holds a direct Event admin grant on this
   * event — the creator or a co-admin. Drives the selector's "My events"
   * filter. Always false when auth is off (there is no "me").
   */
  ownedByMe?: boolean;
}

/** @deprecated alias for {@link EventInfo} kept during the post-MeOS rename window. */
export type CompetitionInfo = EventInfo;

/** Class summary */
export interface ClassInfo {
  id: number;
  name: string;
  courseId: number;
  sortIndex: number;
  runnerCount?: number;
  /** Normal entry fee in whole currency units (e.g. 110 = 110 SEK) */
  classFee?: number;
  /** Whether on-site registration is allowed for this class (MeOS: AllowQuickEntry) */
  allowQuickEntry?: boolean;
  /** "M" / "F" (or "W") restricts the class; empty string means open */
  sex: string;
  /** Minimum age (0 = no lower bound) */
  lowAge: number;
  /** Maximum age (0 = no upper bound) */
  highAge: number;
  /** Eventor / MeOS class type label (e.g. "Öppna klasser"). May be empty. */
  classType?: string;
  /** Free-start class (no assigned start times). */
  freeStart?: boolean;
  /** Class runs without timing. */
  noTiming?: boolean;
  /** Maximum running time in deciseconds; absent = no limit. */
  maxTime?: number;
  /**
   * The class's stage-0 variant pool: its variant child courses' seqs in
   * key order, `[]` for a plain class (docs/course-controls-and-matching.md
   * "Forked courses and variants"). The offline readout matches a
   * mispunched run against these (`findMatchingVariants`).
   */
  coursePoolIds?: number[];
}

/** Club summary */
export interface ClubInfo {
  id: number;
  name: string;
  eventorId?: number;
}

/** Club summary for management page */
export interface ClubSummary {
  id: number;
  name: string;
  shortName: string;
  runnerCount: number;
  extId: number;
}

/** Club detail for expanded view */
export interface ClubDetail {
  id: number;
  name: string;
  shortName: string;
  district: number;
  nationality: string;
  country: string;
  careOf: string;
  street: string;
  city: string;
  zip: string;
  email: string;
  phone: string;
  extId: number;
  runners: { id: number; name: string; className: string; cardNo: number }[];
}

/** Course summary */
// Re-export the matcher's per-position descriptor so callers can
// import it from "@oxygen/shared" alongside CourseInfo without
// reaching into the readout submodule directly.
import type { ExpectedPosition } from "./readout.js";
import type { WireCourseStructure } from "./course/structure.js";
import type { CourseLegProps } from "./course/types.js";
export type { ExpectedPosition } from "./readout.js";

/** How a course's controls must be visited. */
export type CourseOrderMode = "ordered" | "free_order";

export const COURSE_ORDER_MODES = ["ordered", "free_order"] as const;

export interface CourseInfo {
  id: number;
  name: string;
  length: number;
  /** Raw oCourse.Controls column: semicolon-separated oControl.Id list. */
  controls: string;
  controlCount: number;
  numberOfMaps?: number;
  /**
   * Visit-order mode. Offline matching uses this so a free-order course
   * evaluates identically on the client and the server.
   */
  orderMode: CourseOrderMode;
  /**
   * Status-aware per-position descriptors for the course, resolved from
   * each referenced oControl's Numbers + Status. Used for offline punch
   * matching so the client gets identical evaluation to the server
   * (skipped positions, NoTiming/BadNoTiming leg deductions, multi-code
   * and Multiple-expanded positions all baked in by the server).
   */
  expectedPositions: ExpectedPosition[];
  /** A variant child course's key (`AC`), null for a root or a plain course. */
  variantKey?: string | null;
}

/** Runner summary (list view) */
export interface RunnerInfo {
  id: number;
  name: string;
  cardNo: number;
  clubId: number;
  clubName?: string;
  classId: number;
  className?: string;
  /**
   * The runner's own course seq — her variant in a class on a root with
   * variations (docs/course-controls-and-matching.md "Forked courses and
   * variants"); 0 = the class's course.
   */
  courseId?: number;
  startNo: number;
  startTime: number;
  finishTime: number;
  status: RunnerStatusValue;
  fee?: number;
  paid?: number;
  payMode?: number;
  cardFee?: number;
  cardReturned?: boolean;
  birthYear?: number;
  sex?: string;
  bib?: string;
  nationality?: string;
  punchControlCodes?: number[];
  courseControlCodes?: number[];
  rank?: number;
  cardStartTime?: number;
  transferFlags?: number;
  /**
   * Deciseconds to subtract from `finishTime - startTime` to get the
   * canonical running time. Non-zero only when the runner's course
   * contains NoTiming or BadNoTiming positions.
   */
  runningTimeAdjustment?: number;
  /**
   * The runner's current value differs from what Eventor last said
   * (docs/system/eventor-sync.md); the row badge and the `eventor` filter.
   */
  differsFromEventor?: boolean;
  /** The last Eventor sync saw the runner missing from Eventor. */
  goneFromEventor?: boolean;
}

/** One field where a runner differs from Eventor's last value. */
export interface RunnerEventorDiff {
  field: "name" | "cardNo" | "classId" | "club" | "birthYear" | "sex" | "nationality";
  /** Shown values (a class by name, a club by name). */
  local: string | number | null;
  eventor: string | number | null;
}

/** Runner detail (for editing) */
export interface RunnerDetail {
  id: number;
  name: string;
  cardNo: number;
  clubId: number;
  clubName?: string;
  classId: number;
  className?: string;
  startNo: number;
  startTime: number;
  finishTime: number;
  status: RunnerStatusValue;
  birthYear: number;
  sex: string;
  nationality: string;
  phone: string;
  fee: number;
  paid: number;
  payMode: number;
  cardFee: number;
  cardReturned: boolean;
  bib: string;
  entryDate: number; // YYYYMMDD as int
  transferFlags: number;
  /** The runner's own course seq (her variant); 0 = the class's course. */
  courseId: number;
  /** The variant's key when `courseId` is a materialised variant, else null. */
  variantKey: string | null;
  /** Where the runner differs from Eventor's last value (empty without a sync snapshot). */
  eventorDiff?: RunnerEventorDiff[];
  /** The last Eventor sync saw the runner missing from Eventor. */
  goneFromEventor?: boolean;
}

/** Input for creating/updating a runner */
export interface RunnerInput {
  name: string;
  cardNo?: number;
  clubId?: number;
  classId: number;
  startNo?: number;
  startTime?: number;
  birthYear?: number;
  sex?: string;
  nationality?: string;
  phone?: string;
}

/** Dashboard overview for the active event. */
export interface EventDashboard {
  event: EventInfo;
  /**
   * @deprecated alias for `event` kept for the transition window —
   * the API always populates it (with the same value as `event`), so
   * existing UI code referencing `d.competition.*` keeps compiling
   * without optional chaining noise.
   */
  competition: EventInfo;
  classes: ClassInfo[];
  courses: CourseInfo[];
  totalRunners: number;
  totalClubs: number;
  totalCourses: number;
  totalControls: number;
  statusCounts: StatusCounts;
  organizer?: {
    name: string;
    eventorId: number;
  };
  /** Cheap content flags used by the admin shell to decide which tabs sit in the bar vs More. */
  contentSignals: ContentSignals;
}

/** Presence flags for progressive shell menus. */
export interface ContentSignals {
  hasMap: boolean;
  hasClasses: boolean;
  hasCourses: boolean;
  hasRunners: boolean;
  hasResults: boolean;
}

/** @deprecated alias for {@link EventDashboard}. */
export type CompetitionDashboard = EventDashboard;

/** Start list entry */
export interface StartListEntry {
  id: number;
  startNo: number;
  name: string;
  clubId: number;
  clubName: string;
  className: string;
  classId: number;
  startTime: number;
  cardNo: number;
  bib: string;
  /** The runner's variant key (`AC`) when she runs a variant of a forked course. */
  variantKey?: string;
  hasPunches?: boolean;
  hasStarted?: boolean;
}

/** Result list entry */
export interface ResultEntry {
  id: number;
  place: number;
  name: string;
  clubId: number;
  clubName: string;
  className: string;
  classId: number;
  startTime: number;
  finishTime: number;
  runningTime: number;
  timeBehind: number;
  status: RunnerStatusValue;
  startNo: number;
  hasPunches?: boolean;
  hasStarted?: boolean;
  noTiming?: boolean;
}

// --------------- Control types ---------------

/** MeOS Control status values */
export const ControlStatus = {
  OK: 0,
  Bad: 1,
  Multiple: 2,
  Start: 4,
  Finish: 5,
  Rogaining: 6,
  NoTiming: 7,
  Optional: 8,
  BadNoTiming: 9,
  RogainingRequired: 10,
  Check: 11,
  Clear: 12,
  /**
   * SI readout station (operating mode M_READOUT = 0x05). Not a logical
   * course role like the rest — it's a physical station type. Lives in
   * the same enum until the larger status / operating-mode separation
   * lands; see docs/system/registration-and-readout.md § 11.
   */
  Readout: 13,
} as const;

export type ControlStatusValue =
  (typeof ControlStatus)[keyof typeof ControlStatus];

/** i18n translation keys produced by {@link controlStatusKey} */
export type ControlStatusKey =
  | "ok"
  | "bad"
  | "multiple"
  | "start"
  | "finish"
  | "rogaining"
  | "noTiming"
  | "optional"
  | "badNoTiming"
  | "rogainingRequired"
  | "check"
  | "clear"
  | "readout"
  | "unknown";

/** Map a control status to its i18n translation key (for use with status namespace) */
export function controlStatusKey(status: ControlStatusValue): ControlStatusKey {
  switch (status) {
    case ControlStatus.OK: return "ok";
    case ControlStatus.Bad: return "bad";
    case ControlStatus.Multiple: return "multiple";
    case ControlStatus.Start: return "start";
    case ControlStatus.Finish: return "finish";
    case ControlStatus.Rogaining: return "rogaining";
    case ControlStatus.NoTiming: return "noTiming";
    case ControlStatus.Optional: return "optional";
    case ControlStatus.BadNoTiming: return "badNoTiming";
    case ControlStatus.RogainingRequired: return "rogainingRequired";
    case ControlStatus.Check: return "check";
    case ControlStatus.Clear: return "clear";
    case ControlStatus.Readout: return "readout";
    default: return "unknown";
  }
}

export function controlStatusLabel(status: ControlStatusValue): string {
  switch (status) {
    case ControlStatus.OK:
      return "OK";
    case ControlStatus.Bad:
      return "Bad";
    case ControlStatus.Multiple:
      return "Multiple";
    case ControlStatus.Start:
      return "Start";
    case ControlStatus.Finish:
      return "Finish";
    case ControlStatus.Rogaining:
      return "Rogaining";
    case ControlStatus.NoTiming:
      return "No Timing";
    case ControlStatus.Optional:
      return "Optional";
    case ControlStatus.BadNoTiming:
      return "Bad (No Timing)";
    case ControlStatus.RogainingRequired:
      return "Rogaining Required";
    case ControlStatus.Check:
      return "Check";
    case ControlStatus.Clear:
      return "Clear";
    case ControlStatus.Readout:
      return "Readout";
    default:
      return "Unknown";
  }
}

export function controlStatusDescription(status: ControlStatusValue): string {
  switch (status) {
    case ControlStatus.OK:
      return "Normal control";
    case ControlStatus.Bad:
      return "Control is ignored (malfunctioning)";
    case ControlStatus.Multiple:
      return "All specified codes must be visited (any order)";
    case ControlStatus.Start:
      return "Start control";
    case ControlStatus.Finish:
      return "Finish control";
    case ControlStatus.Rogaining:
      return "Rogaining (score) control";
    case ControlStatus.NoTiming:
      return "No timing at this control";
    case ControlStatus.Optional:
      return "Optional control";
    case ControlStatus.BadNoTiming:
      return "Bad, no timing impact";
    case ControlStatus.RogainingRequired:
      return "Required rogaining control";
    case ControlStatus.Check:
      return "Check control (pre-start)";
    case ControlStatus.Clear:
      return "Clear station (erases SI cards)";
    case ControlStatus.Readout:
      return "Readout station (reads SI cards at the finish)";
    default:
      return "";
  }
}

/** Options for control status select dropdowns */
export const CONTROL_STATUS_OPTIONS: {
  value: number;
  label: string;
  description: string;
}[] = [
    { value: ControlStatus.OK, label: "OK", description: "Normal control" },
    { value: ControlStatus.Bad, label: "Bad", description: "Ignored (malfunctioning)" },
    { value: ControlStatus.Multiple, label: "Multiple", description: "All codes must be visited" },
    { value: ControlStatus.NoTiming, label: "No Timing", description: "No timing at this control" },
    { value: ControlStatus.Optional, label: "Optional", description: "Optional control" },
    { value: ControlStatus.Start, label: "Start", description: "Start control" },
    { value: ControlStatus.Finish, label: "Finish", description: "Finish control" },
    { value: ControlStatus.Check, label: "Check", description: "Check control (pre-start)" },
    { value: ControlStatus.Clear, label: "Clear", description: "Clear station (erases SI cards)" },
    { value: ControlStatus.Readout, label: "Readout", description: "Readout station (reads SI cards)" },
  ];

/** Radio type for control configuration */
export type RadioType = "normal" | "internal_radio" | "public_radio";

/** AIR+ override for a control */
export type AirPlusOverride = "default" | "on" | "off";

/**
 * Autosend variant for radio-enabled (BC) controls. Selects which records
 * the station transmits over the SRR radio:
 *  - "last":   only the most recent record (Config+ default, recommended)
 *  - "unsent": all records the station hasn't yet confirmed transmission of
 *  - "all":    every record on every event
 *
 * Only applied when `radioType !== "normal"`. For controls with no radio
 * the stored value is ignored at programming time.
 */
export type AutosendMode = "last" | "unsent" | "all";

/** Control configuration from oxygen_control_config.
 *  Battery / checked / memory-cleared fields are aggregates across all
 *  physical units fulfilling this logical control — see `units` below for
 *  per-unit detail. */
export interface ControlConfig {
  radioType: RadioType;
  airPlus: AirPlusOverride;
  autosendMode: AutosendMode;
  batteryVoltage: number | null;
  batteryLow: boolean | null;
  checkedAt: string | null; // ISO timestamp
  memoryClearedAt: string | null; // ISO timestamp
}

/** A physical SI station unit fulfilling a logical control. */
export interface ControlUnit {
  stationSerial: number;
  lastProgrammedCode: number | null;
  batteryVoltage: number | null;
  batteryLow: boolean;
  checkedAt: string | null; // ISO timestamp
  memoryClearedAt: string | null; // ISO timestamp
  firmwareVersion: string | null;
  /** Raw 16-bit hardware MODEL_ID (e.g. 0x8198 for BSF8). */
  modelId: number | null;
  /** Product name (e.g. "BSF8", "BS11-BL"). Persisted at programming time. */
  modelName: string | null;
  /** SRR_CFG bit observed at programming time. True = short-range
   *  radio enabled on this unit (drives the "SRR+" badge on the
   *  Controls page). */
  srrCfg: boolean;
  lastSeenAt: string | null; // ISO timestamp
}

/**
 * IOF control description, stored per control (JSONB `controls.description`).
 *
 * Values use the OCAD course-setting text encoding (e.g. "2.001" =
 * Terrace in column D) — the same format the OCD importer has always
 * parsed from 702000 objects. The web `iof-symbols.ts` module maps these
 * codes to IOF symbol SVGs per column.
 */
export interface ControlDescription {
  /** Column C: which of similar features (e.g. "0.201" = Northern). */
  c?: string;
  /** Column D: control feature (e.g. "2.004" = Boulder). */
  d?: string;
  /**
   * Column E: appearance (8.x, e.g. "8.001" = Low) **or** the second
   * feature of a crossing/junction (a column-D code like "5.001").
   */
  e?: string;
  /**
   * Free-text dimensions (e.g. "1,5" or "2x3"). Drawn in column F when
   * no combination symbol (`f`) is set — IOF puts size in F, appearance
   * in E.
   */
  s?: string;
  /** Column F: combination — crossing / junction / bend (e.g. "10.001"). */
  f?: string;
  /** Column G: location of the flag (e.g. "11.101" = N side). */
  g?: string;
  /** Column H: other information (12.x, e.g. "12.001" = First aid). */
  h?: string;
}

/**
 * Course-level description-sheet instructions that sit between / around
 * control rows (taped routes, map exchange, finish variants). Anchored
 * to public control ids so they drop out when a control leaves the
 * sequence.
 */
export interface CourseDescriptionInstructions {
  specials?: Array<{
    /** Public control id after which the row appears; null = after start. */
    afterControlId: number | null;
    /** IOF special-instruction key, e.g. "13.1". */
    kind: string;
    /** Optional length shown in the centre of the symbol, metres. */
    lengthM?: number;
  }>;
  finish?: {
    /** IOF finish variant, e.g. "14.1" / "14.2" / "14.3". */
    kind: string;
    lengthM?: number;
  };
}

/** Control summary (list view) */
export interface ControlInfo {
  id: number;
  name: string;
  codes: string; // semicolon-separated punch codes (the Numbers field)
  status: ControlStatusValue;
  timeAdjust: number;
  minTime: number;
  runnerCount: number; // total runners on courses that include this control
  config: ControlConfig | null; // null if no oxygen_control_config row
  units: ControlUnit[]; // physical units currently mapped to this control
  /** IOF control description symbols, or null when not set. */
  description: ControlDescription | null;
  /** Site kind; `start` / `finish` mirror `status` (docs/course-layer.md §6). */
  kind: ControlKind;
  /** Manual circle gaps, compass degrees. */
  circleGaps: { start: number; end: number }[];
  notes: string;
  /** ISO timestamp of the field check-off, null when unchecked. */
  checkedAt: string | null;
  /** Concurrency token (decimal HLC), sent back as `baseVersion` (docs/course-layer.md §7). */
  version: string;
}

/** What a control site is (08 §4.2). The last three are typed for slice F. */
export type ControlKind = "control" | "start" | "finish" | "map_exchange" | "crossing_point" | "map_issue";

/**
 * `data` of the tRPC `CONFLICT` a stale `baseVersion` gets from
 * `course.setStructure` / `course.update` / `control.update` /
 * `courseObject.update` / `courseObject.delete` (docs/course-layer.md §7,
 * §8.4). `version` and `current` are the server's row now; `differing` the
 * structure item ids (course) or field names (control) that differ between
 * the client's base and that row — always null for a course object (not
 * journaled, so the base is never on the node).
 */
export interface VersionConflictData {
  /** `sheet` / `template`: a `course_maps` / `map_templates` row (docs/course-layout.md §2); `pageObject`: a `page_objects` row (§3, K5a). */
  kind: "course" | "control" | "object" | "sheet" | "template" | "pageObject";
  /** Public id (course seq / control id / course object seq / sheet seq / template seq / page object seq). */
  id: number;
  version: string;
  current: unknown;
  /** Null when the base row is not on this node (token 0, or its journal entry pruned). */
  differing: string[] | null;
}

/** Narrow a tRPC error's `data` to a version conflict (the duplicate-code `CONFLICT` has no `kind`). */
export function versionConflictOf(data: unknown): VersionConflictData | null {
  if (typeof data !== "object" || data === null) return null;
  const d = data as Partial<VersionConflictData>;
  return (d.kind === "course" || d.kind === "control" || d.kind === "object" || d.kind === "sheet" || d.kind === "template" || d.kind === "pageObject") &&
    typeof d.version === "string" &&
    (d.differing === null || Array.isArray(d.differing))
    ? (d as VersionConflictData)
    : null;
}

/** Control detail with course usage */
export interface ControlDetail extends ControlInfo {
  courses: {
    courseId: number;
    courseName: string;
    occurrences: number; // how many times it appears in the course
    runnerCount: number; // runners in classes using this course
  }[];
}

// --------------- Course management types ---------------

/** Course summary for list view */
export interface CourseSummary {
  id: number;
  name: string;
  controls: string; // semicolon-separated control codes
  controlCount: number;
  length: number; // in meters
  climb: number;
  /** Who stated the climb (docs/course-elevation.md §6): typed, from an imported file, computed from the map's heights; null without a climb. */
  climbSource?: "manual" | "file" | "computed" | null;
  /** The expected winner pace, seconds per km (docs/course-elevation.md §7.8); null: none typed. */
  winnerPaceSPerKm?: number | null;
  numberOfMaps: number;
  /** Visit-order mode: sequential vs any-order (no legs / sequence numbers). */
  orderMode: CourseOrderMode;
  firstAsStart: boolean;
  lastAsFinish: boolean;
  /**
   * Public control id of the explicitly assigned start/finish control,
   * or null when the course uses the lowest-seq default (or the
   * first/last-control flags above).
   */
  startControlId: number | null;
  finishControlId: number | null;
  /**
   * Course-level description-sheet instructions. `afterControlId` uses
   * the public control id (punch code / seq); null = after start.
   */
  descriptionInstructions: CourseDescriptionInstructions | null;
  /**
   * Per-control manual number offsets keyed by the same token as
   * `controls` (punch code, or seq when the control has no code).
   * Absent keys are auto-placed.
   */
  labelOffsets: Record<string, { dx: number; dy: number }>;
  /**
   * The stored structure's legs whole — `style`, `bends`, `gaps`,
   * `corridor` — keyed `"<fromId>><toId>"` (public control ids); the
   * layer's leg input (docs/course-layer.md §5, §10). Absent keys are
   * plain 705 legs cut automatically.
   */
  legs?: Record<string, CourseLegProps>;
  /** Public ids of the controls whose number every visit hides (`numberHidden`). */
  hiddenNumbers?: number[];
  /** Concurrency token (decimal HLC), sent back as `baseVersion` (docs/course-layer.md §7). */
  version: string;
  /**
   * The root course (seq) this course is a materialised variant of, else
   * null (docs/course-layer.md §12). A variant is an ordinary course for
   * every reader and read-only for every writer.
   */
  parentCourseId: number | null;
  /** The variant's key (`"AC"`, `"BA"`) when `parentCourseId` is set, else null. */
  variantKey: string | null;
}

/** One materialised variant of a root course (`course.variantList`, docs/course-layer.md §12). */
export interface CourseVariantSummary {
  variantKey: string;
  /** The variant's course seq. */
  courseId: number;
  lengthM: number;
  /** Non-removed runners whose course is this variant (every class on the root). */
  runnerCount: number;
}

/** Course detail with class usage */
export interface CourseDetail extends CourseSummary {
  /**
   * The course structure: as stored, or — while `courses.structure` is NULL —
   * the linear one its sequence describes (docs/course-layer.md §6). Wire
   * form: site ids are public control ids, `labelOffsets` from
   * `course_controls`.
   */
  structure: WireCourseStructure;
  /** Whether `structure` is stored (false: derived from `course_controls`). */
  structureStored: boolean;
  classes: {
    classId: number;
    className: string;
    runnerCount: number;
  }[];
  /**
   * Display-friendly control sequence: each entry pairs the stable
   * oControl.Id (used internally and stored in oCourse.Controls) with the
   * live punch code from oControl.Numbers (the first code, for multi-code
   * controls). Use `id` when sending updates back to the server, `code`
   * for any user-facing rendering.
   */
  controlCodes: { id: number; code: string }[];
}

/** Class with its course details (used in lists endpoint) */
export interface ClassDetail {
  id: number;
  name: string;
  courseId: number;
  courseName: string;
  courseLength: number;
  controlCount: number;
  runnerCount: number;
  firstStart: number;
  startInterval: number;
  sortIndex: number;
}

// --------------- Class management types ---------------

/** Class summary for list view */
export interface ClassSummary {
  id: number;
  name: string;
  courseId: number;
  courseName: string;
  courseIds: number[]; // all courses (forked or single)
  courseNames: string[];
  runnerCount: number;
  sortIndex: number;
  sex: string;
  lowAge: number;
  highAge: number;
  freeStart: boolean;
  noTiming: boolean;
  allowQuickEntry: boolean;
  classType: string;
  /** Entry fee in whole currency units (e.g. 110 = 110 SEK) */
  classFee: number;
  /** Maximum allowed running time in deciseconds (0 = no limit) */
  maxTime: number;
}

/** Full class detail for editing */
export interface ClassManageDetail extends ClassSummary {
  longName: string;
  firstStart: number;
  startInterval: number;
  courseLength: number;
  controlCount: number;
  runners: { id: number; name: string; status: number }[];
  /**
   * The class's variant pool (stage 0) with this class's runners per
   * variant, key order; empty when the class's course has no variations.
   */
  variants: { variantKey: string; courseId: number; runnerCount: number }[];
}

// --------------- Start draw types ---------------

export type DrawMethod = "random" | "clubSeparation" | "seeded" | "simultaneous";

export interface ClassDrawConfig {
  classId: number;
  method: DrawMethod;
  interval: number; // deciseconds between starts (default 1200 = 2 min)
  firstStart?: number; // override; if omitted, optimizer calculates it
  corridorHint?: number; // pin to a specific corridor (from previous preview)
  orderHint?: number; // stacking order within corridor (lower = earlier)
  startOffset?: number; // manual shift of this class's block (deciseconds)
}

export interface DrawSettings {
  firstStart: number; // global first start (deciseconds, default ZeroTime)
  baseInterval: number; // minimum gap between any two starts (default 600 = 1 min)
  maxParallelStarts: number; // max corridors (default 10)
  detectCourseOverlap: boolean; // enforce first-control spacing (default true)
  staggerOffset?: number; // phase shift between adjacent corridors (deciseconds)
  minFirstControlGap?: number; // min gap between starts sharing a first control (default 600 = 1 min)
}

export interface DrawPreviewEntry {
  runnerId: number;
  name: string;
  clubName: string;
  startTime: number;
  startNo: number;
}

/**
 * Which runners a draw touches (review RES-03).
 * - `all`: every runner in the selected classes, except those who have
 *   started (finish time, a status, a read card or a punch) unless `force`.
 * - `onlyMissing`: only runners without a start time (late entries); they
 *   are appended after the class's last kept start, and the class's first
 *   start and interval are left as they are.
 */
export type DrawMode = "all" | "onlyMissing";

export interface DrawOptions {
  mode: DrawMode;
  /** Also redraw runners who have started or finished. */
  force: boolean;
}

export interface DrawPreviewClass {
  classId: number;
  className: string;
  courseName: string;
  corridor: number;
  computedFirstStart: number;
  /** Interval used for this class — the width of each runner's start slot. */
  interval: number;
  entries: DrawPreviewEntry[];
  /** Runners who have started or finished and keep their start time. */
  skippedStarted: number;
  /** Drawn runners who already had a start time that the draw replaces. */
  replaced: number;
}

export interface DrawPreviewResult {
  classes: DrawPreviewClass[];
  warnings: string[];
  /**
   * Problems that make Apply impossible (a start exactly at ZeroTime, starts
   * past 24:00). `execute` refuses while any is present.
   */
  blockers: string[];
  /**
   * The seed the draw was made with. `execute` takes it back so the applied
   * draw is exactly the previewed one (RES-15).
   */
  seed: number;
  /**
   * Fingerprint of the previewed result. `execute` recomputes the draw and
   * refuses with "preview is stale" if anything changed in between.
   */
  previewToken: string;
  /** Totals over all classes. */
  skippedStarted: number;
  replaced: number;
}

/**
 * Parse MeOS MultiCourse string into array of course-ID arrays (per stage).
 * Format: "courseId1 courseId2; courseId3 courseId4;"
 * For simple forking (single stage), returns one inner array.
 */
export function parseMultiCourse(mc: string | null | undefined): number[][] {
  if (!mc || mc === "@") return [];
  return mc
    .split(";")
    .map((stage) =>
      stage
        .trim()
        .split(/\s+/)
        .map((s) => parseInt(s, 10))
        .filter((n) => !isNaN(n) && n > 0),
    )
    .filter((stage) => stage.length > 0);
}

/**
 * Encode an array of course IDs into MeOS MultiCourse format.
 * For simple forking, wraps all IDs in a single stage.
 */
export function encodeMultiCourse(courseIds: number[]): string {
  if (courseIds.length === 0) return "";
  if (courseIds.length === 1) return "";
  return courseIds.join(" ") + ";";
}
