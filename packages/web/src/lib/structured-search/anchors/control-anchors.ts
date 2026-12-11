import {
  ControlStatus,
  CONTROL_STATUS_OPTIONS,
  type ControlInfo,
  type RadioType,
} from "@oxygen/shared";
import type { AnchorDef, FilterNode, FilterOperator } from "../types";

const BATTERY_LOW = 2.5;
const BATTERY_WARN = 2.7;

function matchString(actual: string, op: FilterOperator, value: string): boolean {
  const lower = actual.toLowerCase();
  const lowerVal = value.toLowerCase();
  switch (op) {
    case "eq":
      return lower === lowerVal;
    case "contains":
      return lower.includes(lowerVal);
    case "wildcard": {
      const regex = new RegExp(
        "^" + lowerVal.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$",
        "i",
      );
      return regex.test(actual);
    }
    case "in":
      return value
        .split(",")
        .some((v) => lower === v.trim().toLowerCase());
    default:
      return lower.includes(lowerVal);
  }
}

function matchNumber(actual: number, op: FilterOperator, value: string): boolean {
  const num = parseFloat(value);
  if (isNaN(num)) return false;
  switch (op) {
    case "eq":
      return actual === num;
    case "gt":
      return actual > num;
    case "lt":
      return actual < num;
    case "gte":
      return actual >= num;
    case "lte":
      return actual <= num;
    default:
      return actual === num;
  }
}

function matchBool(actual: boolean, value: string): boolean {
  const v = value.toLowerCase();
  if (v === "yes" || v === "true" || v === "1" || v === "on") return actual;
  if (v === "no" || v === "false" || v === "0" || v === "off") return !actual;
  return false;
}

const STATUS_ALIASES: Record<string, number> = {
  ok: ControlStatus.OK,
  regular: ControlStatus.OK,
  bad: ControlStatus.Bad,
  multiple: ControlStatus.Multiple,
  start: ControlStatus.Start,
  finish: ControlStatus.Finish,
  check: ControlStatus.Check,
  clear: ControlStatus.Clear,
  notiming: ControlStatus.NoTiming,
  "no-timing": ControlStatus.NoTiming,
  optional: ControlStatus.Optional,
};

function matchStatus(actual: number, op: FilterOperator, value: string): boolean {
  const values = op === "in" ? value.split(",").map((v) => v.trim()) : [value];
  return values.some((raw) => {
    const v = raw.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(STATUS_ALIASES, v)) {
      return actual === STATUS_ALIASES[v];
    }
    const num = parseInt(v, 10);
    if (!isNaN(num)) return actual === num;
    return false;
  });
}

const RADIO_ALIASES: Record<string, RadioType> = {
  normal: "normal",
  none: "normal",
  internal: "internal_radio",
  internal_radio: "internal_radio",
  srr_internal: "internal_radio",
  public: "public_radio",
  public_radio: "public_radio",
  srr_public: "public_radio",
};

export type ControlAnchorData = {
  courses?: { id: number; name: string }[];
};

/** The parts of a `course.list` row the course filter reads. */
export interface CourseControlsRow {
  name: string;
  /** Semicolon-separated public control ids, in course order. */
  controls: string;
}

function parseCourseControls(controls: string): number[] {
  return controls
    .split(";")
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => Number.isFinite(n));
}

/**
 * The courses whose name matches a `course:` value. `eq` and `in` compare
 * whole names (case-insensitive); `contains` and `wildcard` work as on the
 * other string anchors.
 */
export function coursesMatchingName<C extends CourseControlsRow>(
  courses: ReadonlyArray<C>,
  op: FilterOperator,
  value: string,
): C[] {
  return courses.filter((c) => matchString(c.name, op, value));
}

/**
 * The one course a filter picks with `course:`: a single root `course`
 * atom, not negated and not inside an OR group, whose value names exactly
 * one course. Null for anything else (no course filter, two, a list that
 * names two courses, a negated one).
 */
export function focusedCourse<C extends CourseControlsRow>(
  roots: ReadonlyArray<FilterNode>,
  courses: ReadonlyArray<C>,
): C | null {
  const atoms = roots.filter((n) => n.kind !== "or" && n.anchor === "course");
  if (atoms.length !== 1) return null;
  const atom = atoms[0];
  if (atom.kind === "or" || atom.negated) return null;
  const matched = coursesMatchingName(courses, atom.operator, atom.value);
  return matched.length === 1 ? matched[0] : null;
}

/**
 * 1-based positions of each control on one course, counted from the first
 * control after the start. A control visited twice (a butterfly loop) has
 * two positions.
 */
export function courseControlPositions(controls: string): Map<number, number[]> {
  const byId = new Map<number, number[]>();
  parseCourseControls(controls).forEach((id, i) => {
    const list = byId.get(id);
    if (list) list.push(i + 1);
    else byId.set(id, [i + 1]);
  });
  return byId;
}

/**
 * Build the per-control ordinal sets used by the `ordinal:` filter from
 * `course.list` rows. A control at 0-based index `i` of a course with `L`
 * controls has ordinal `i + 1` counted from the start AND `-(L - i)`
 * counted from the end (Python-style: -1 = last control before finish).
 * Tokens in the course `controls` string are public control ids — the
 * same first-punch-code-or-seq space as `ControlInfo.id`.
 */
export function buildControlOrdinals(
  courses: ReadonlyArray<{ controls: string }>,
): Map<number, Set<number>> {
  const byId = new Map<number, Set<number>>();
  for (const course of courses) {
    const tokens = parseCourseControls(course.controls);
    for (let i = 0; i < tokens.length; i++) {
      let set = byId.get(tokens[i]);
      if (!set) {
        set = new Set<number>();
        byId.set(tokens[i], set);
      }
      set.add(i + 1);
      set.add(-(tokens.length - i));
    }
  }
  return byId;
}

/** A control's field state on the Controls page (§9 "Field tasks", slice L): placed in the forest, collected, or neither. */
export type ControlFieldState = "out" | "collected" | null;

/** The state the `placed:` filter and the column show: collected wins over placed (it was placed, then taken in). */
export function controlFieldState(m: { out: unknown; collected: unknown } | undefined): ControlFieldState {
  return m?.collected ? "collected" : m?.out ? "out" : null;
}

export function createControlAnchors(
  getLabel: (key: string) => string,
  ordinalsById?: ReadonlyMap<number, ReadonlySet<number>>,
  courses?: ReadonlyArray<CourseControlsRow>,
  /** The field marks by public id (`fieldMark.list`), for `placed:`. */
  fieldMarks?: ReadonlyMap<number, { out: unknown; collected: unknown }>,
): AnchorDef<ControlInfo>[] {
  // Control ids per course, built once per course list, for `course:`.
  const idsByCourse = new Map<CourseControlsRow, Set<number>>(
    (courses ?? []).map((c) => [c, new Set(parseCourseControls(c.controls))]),
  );
  return [
    {
      key: "code",
      label: getLabel("code"),
      type: "number",
      operators: ["eq", "in", "gt", "lt", "gte", "lte"],
      defaultOperator: "eq",
      color: "amber",
      match: (item, op, value) => {
        // Match against any of the punch codes, falling back to id
        if (op === "in") {
          return value
            .split(",")
            .some((v) => {
              const num = parseInt(v.trim(), 10);
              if (isNaN(num)) return false;
              return item.id === num
                || item.codes.split(";").map((c) => parseInt(c.trim(), 10)).includes(num);
            });
        }
        const num = parseFloat(value);
        if (isNaN(num)) return false;
        if (matchNumber(item.id, op, value)) return true;
        return item.codes
          .split(";")
          .map((c) => parseInt(c.trim(), 10))
          .filter((n) => !isNaN(n))
          .some((n) => matchNumber(n, op, value));
      },
    },
    {
      // Position within a course: ordinal:1 = first control after start,
      // ordinal:-1 = last before finish, ordinal:-2 = second-to-last.
      // Matches when ANY course has the control at that position.
      key: "ordinal",
      label: getLabel("ordinal"),
      type: "number",
      operators: ["eq", "in"],
      defaultOperator: "eq",
      color: "orange",
      match: (item, op, value) => {
        const ordinals = ordinalsById?.get(item.id);
        if (!ordinals || ordinals.size === 0) return false;
        const wanted = (op === "in" ? value.split(",") : [value]).map((v) =>
          parseInt(v.trim(), 10),
        );
        return wanted.some((n) => Number.isFinite(n) && ordinals.has(n));
      },
    },
    {
      // The controls on a course: course:Gul, course:"Vuxen lång",
      // course:Gul,Vuxen (on either), course:V* (wildcard). Matches no
      // control when no course has that name. Start and finish are not in
      // a course's `controls` string, so they are not matched. Courses not
      // loaded yet (undefined): the filter keeps every control rather than
      // flashing an empty list.
      key: "course",
      label: getLabel("course"),
      type: "string",
      operators: ["eq", "in", "wildcard"],
      defaultOperator: "eq",
      color: "purple",
      suggest: (query) => {
        const lower = query.toLowerCase();
        return (courses ?? [])
          .filter((c) => c.name.toLowerCase().includes(lower))
          .slice(0, 100)
          .map((c) => ({ key: c.name, label: c.name }));
      },
      match: (item, op, value) =>
        courses === undefined
          || coursesMatchingName(courses, op, value).some((c) =>
            idsByCourse.get(c)?.has(item.id),
          ),
    },
    {
      key: "name",
      label: getLabel("name"),
      type: "string",
      operators: ["contains", "wildcard"],
      defaultOperator: "contains",
      color: "slate",
      match: (item, op, value) => matchString(item.name, op, value),
    },
    {
      key: "status",
      label: getLabel("status"),
      type: "enum",
      operators: ["eq", "in"],
      defaultOperator: "eq",
      color: "green",
      suggest: () =>
        CONTROL_STATUS_OPTIONS.map((opt) => ({
          key: opt.label.toLowerCase().replace(/\s+/g, "-"),
          label: opt.label,
          description: opt.description,
        })),
      match: (item, op, value) => matchStatus(item.status, op, value),
    },
    {
      key: "radio",
      label: getLabel("radio"),
      type: "enum",
      operators: ["eq"],
      defaultOperator: "eq",
      color: "indigo",
      suggest: () => [
        { key: "normal", label: "Normal" },
        { key: "internal", label: "Internal Radio (SRR)" },
        { key: "public", label: "Public Radio (SRR)" },
      ],
      match: (item, _op, value) => {
        const target = RADIO_ALIASES[value.toLowerCase()];
        if (!target) return false;
        return (item.config?.radioType ?? "normal") === target;
      },
    },
    {
      key: "type",
      label: getLabel("type"),
      type: "string",
      operators: ["eq", "contains", "wildcard", "in"],
      defaultOperator: "contains",
      color: "violet",
      suggest: (query, data) => {
        const items = Array.isArray(data) ? (data as ControlInfo[]) : [];
        const uniqueNames = Array.from(
          new Set(
            items.flatMap((item) =>
              (item.units ?? [])
                .map((u) => u.modelName)
                .filter((n): n is string => !!n && n.trim().length > 0),
            ),
          ),
        )
          .sort((a, b) => a.localeCompare(b))
          .filter((name) => {
            if (!query.trim()) return true;
            return name.toLowerCase().includes(query.toLowerCase());
          })
          .slice(0, 25);

        const suggestions = uniqueNames.map((name) => ({ key: name, label: name }));
        // Keep "missing" discoverable for controls with no known unit type yet.
        if ("missing".includes(query.toLowerCase()) || !query.trim()) {
          suggestions.push({ key: "missing", label: "Missing type" });
        }
        return suggestions;
      },
      match: (item, op, value) => {
        const names = Array.from(
          new Set(
            (item.units ?? [])
              .map((u) => u.modelName)
              .filter((n): n is string => !!n && n.trim().length > 0),
          ),
        );

        // Useful special value: type:missing
        if (value.trim().toLowerCase() === "missing") return names.length === 0;

        // Match against each model name and also the joined summary string
        // used by the table ("BSF8 / BSF9").
        const summary = names.join(" / ");
        return names.some((n) => matchString(n, op, value)) || matchString(summary, op, value);
      },
    },
    {
      key: "runners",
      label: getLabel("runners"),
      type: "number",
      operators: ["eq", "gt", "lt", "gte", "lte"],
      defaultOperator: "gte",
      color: "cyan",
      match: (item, op, value) => matchNumber(item.runnerCount, op, value),
    },
    {
      key: "battery",
      label: getLabel("battery"),
      type: "enum",
      operators: ["eq"],
      defaultOperator: "eq",
      color: "rose",
      suggest: () => [
        { key: "low", label: "Low (< 2.5V)" },
        { key: "warn", label: "Warning (< 2.7V)" },
        { key: "ok", label: "OK (≥ 2.7V)" },
        { key: "missing", label: "Not measured" },
      ],
      match: (item, _op, value) => {
        const v = value.toLowerCase();
        const volts = item.config?.batteryVoltage;
        if (v === "missing") return volts == null || volts <= 0;
        if (volts == null || volts <= 0) return false;
        if (v === "low") return volts < BATTERY_LOW || !!item.config?.batteryLow;
        if (v === "warn") return volts >= BATTERY_LOW && volts < BATTERY_WARN;
        if (v === "ok") return volts >= BATTERY_WARN;
        return false;
      },
    },
    {
      key: "checked",
      label: getLabel("checked"),
      type: "enum",
      operators: ["eq"],
      defaultOperator: "eq",
      color: "emerald",
      suggest: () => [
        { key: "yes", label: "Yes" },
        { key: "no", label: "No" },
      ],
      match: (item, _op, value) => matchBool(!!item.config?.checkedAt, value),
    },
    {
      // Field marks (slice L): what is still in the forest after the race.
      key: "placed",
      label: getLabel("fieldState"),
      type: "enum",
      operators: ["eq"],
      defaultOperator: "eq",
      color: "orange",
      suggest: () => [
        { key: "yes", label: getLabel("fieldStateOut") },
        { key: "collected", label: getLabel("fieldStateCollected") },
        { key: "no", label: getLabel("fieldStateNone") },
      ],
      match: (item, _op, value) => {
        const state = controlFieldState(fieldMarks?.get(item.id));
        const v = value.toLowerCase();
        if (v === "collected") return state === "collected";
        if (v === "yes" || v === "out" || v === "true") return state === "out";
        if (v === "no" || v === "false" || v === "none") return state === null;
        return false;
      },
    },
  ];
}
