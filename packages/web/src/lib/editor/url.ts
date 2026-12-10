/**
 * The course editor's URL (docs/course-editor.md §1 "URL"; F31,
 * feedback-2026-11-11-merge.md item 4 and answers 1–2).
 *
 * The query string follows the editor's key modes and is written with
 * history `replace`, never `push`, so Back leaves the editor in one step and
 * a reload or a shared link restores the state:
 *
 * - `course=<seq>` — the selected course;
 * - `mode=layout|field|map` — absent is Course (a phone with no `mode` opens Field,
 *   so a phone in Course mode writes `mode=course`; Layout and Map are not phone modes);
 * - `view=all|variant|all-variations` — absent is Course view, with
 *   `variant=<key>` (Variant view; also the variant Layout draws, F8);
 *   Layout has no view (K1), so no `view` is written with `mode=layout`.
 *   `view=class&class=<seq>` was Class view (gone with K14): an old link
 *   opens Course view of its course and both params are dropped;
 * - `sheet=<seq>` — Layout mode's shown map (the sheet of its Maps-list
 *   entry). `template=<seq>` opened a template in Layout mode (gone with
 *   K7a: a map owns its layout): an old link opens Layout mode's default
 *   and the param is dropped;
 * - `editTemplate=<uuid>` — the club template a Layout session edits on
 *   a map (K10b, docs/course-layout.md §9 "Editing a template on a
 *   map"): written with `mode=layout` only, never on a phone.
 *
 * `control=<id>` is an inbound link only (the Controls page): it is read
 * once and dropped from the next write. The tool, the selection and the
 * preferences are never written. Defaults are omitted.
 *
 * `parseEditorUrl` checks the syntax: a value that cannot be one of these is
 * dropped and named in `invalid`. Whether a course, variant or sheet
 * exists is the editor's to check once its data has loaded; what it
 * does not take is simply absent from the state `editorSearchFor` writes.
 */

import type { EditorMode, EditorView } from "./state";

/** The URL's part of the editor state. */
export interface EditorUrlState {
  course: number | null;
  /** null: no `mode` in the URL (the device's initial mode). */
  mode: EditorMode | null;
  view: EditorView;
  variantKey: string | null;
  /** Layout mode's sheet; null outside Layout or when Layout shows its default. */
  layout: { sheet: number } | null;
  /** The club template (its uuid) a Layout session edits on a map (K10b); absent or null: none. */
  editTemplate?: string | null;
}

export interface ParsedEditorUrl extends EditorUrlState {
  editTemplate: string | null;
  /** The inbound control link (`control=<id>`), never written back. */
  control: number | null;
  /** The params whose value was dropped (their names). */
  invalid: string[];
  /**
   * An old Layout link to the all-controls sheet (`mode=layout&view=all`, no sheet): Layout opens its
   * Maps list's *All controls* (K1); the `view` is not written back.
   */
  layoutAllControls: boolean;
}

/**
 * Every query param the editor owns; others are left as they are. `class` was Class view's (gone with K14) and
 * `template` Layout mode's template (gone with K7a): still owned, so an old link's is dropped.
 */
export const EDITOR_URL_PARAMS = ["course", "mode", "view", "class", "variant", "sheet", "template", "editTemplate", "control"] as const;

/** A club template's id (`club_page_templates.id`), lower case as the server writes it. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const MODES: readonly EditorMode[] = ["course", "layout", "field", "map"];
const VIEWS: readonly EditorView[] = ["course", "all", "variant", "all-variations"];
/** A variant key (`AC`, `ABA`): its groups' labels; the course's variant list decides whether it is one. */
const VARIANT_KEY = /^\S{1,64}$/;

function positiveInt(raw: string | null): number | null | undefined {
  if (raw === null) return undefined;
  if (!/^[1-9][0-9]{0,8}$/.test(raw)) return null;
  return Number(raw);
}

/** The editor's state as the URL gives it, its invalid params dropped. */
export function parseEditorUrl(search: URLSearchParams | string): ParsedEditorUrl {
  const q = typeof search === "string" ? new URLSearchParams(search) : search;
  const invalid: string[] = [];
  const int = (name: string): number | null => {
    const v = positiveInt(q.get(name));
    if (v === null) invalid.push(name);
    return v ?? null;
  };

  const course = int("course");
  const control = int("control");

  const rawMode = q.get("mode");
  let mode: EditorMode | null = null;
  if (rawMode !== null) {
    if ((MODES as readonly string[]).includes(rawMode)) mode = rawMode as EditorMode;
    else invalid.push("mode");
  }

  const rawView = q.get("view");
  let view: EditorView = "course";
  if (rawView !== null) {
    if ((VIEWS as readonly string[]).includes(rawView)) view = rawView as EditorView;
    else invalid.push("view");
  }

  // An old Class view link (`view=class&class=<seq>`, K14): Course view of its course, both params dropped.
  if (q.get("class") !== null) invalid.push("class");

  // Variant view needs its key; Layout may carry one (F8); elsewhere it is not one.
  const rawVariant = q.get("variant");
  let variantKey: string | null = null;
  if (rawVariant !== null) {
    if (VARIANT_KEY.test(rawVariant)) variantKey = rawVariant;
    else invalid.push("variant");
  }
  if (view === "variant" && variantKey === null) {
    view = "course";
    if (!invalid.includes("view")) invalid.push("view");
  } else if (variantKey !== null && view !== "variant" && mode !== "layout") {
    variantKey = null;
    invalid.push("variant");
  }

  // Layout's sheet: only in Layout mode.
  const sheet = int("sheet");
  let layout: EditorUrlState["layout"] = null;
  if (mode === "layout") {
    if (sheet !== null) layout = { sheet };
  } else if (sheet !== null) invalid.push("sheet");
  // An old template link (`mode=layout&template=<seq>`, K7a): Layout mode's default, the param dropped.
  if (q.get("template") !== null) invalid.push("template");
  // A template's edit session (K10b): a uuid, in Layout mode only.
  const rawEdit = q.get("editTemplate")?.toLowerCase() ?? null;
  const editTemplate = rawEdit !== null && mode === "layout" && UUID.test(rawEdit) ? rawEdit : null;
  if (rawEdit !== null && editTemplate === null) invalid.push("editTemplate");

  return { course, mode, view, variantKey, layout, editTemplate, control, invalid, layoutAllControls: mode === "layout" && view === "all" && layout === null };
}

/** How the page writes: on a phone Course mode is not the default; a variant key that is the first is (F8). */
export interface EditorSearchOptions {
  phone?: boolean;
  /** The selected course's first variant key: Layout's default, omitted. */
  firstVariant?: string | null;
}

/**
 * The query string for a state (without `?`, empty for the defaults), in a
 * fixed order. `keep` carries params the editor does not own through
 * unchanged; every editor param not in the state is dropped, `control` always.
 */
export function editorSearchFor(s: EditorUrlState, keep?: URLSearchParams | string, opts: EditorSearchOptions = {}): string {
  const q = new URLSearchParams();
  if (s.course !== null) q.set("course", String(s.course));
  if (s.mode === "layout" || s.mode === "field" || s.mode === "map" || (s.mode === "course" && opts.phone)) q.set("mode", s.mode);
  // Layout has no view (K1): its Maps list chooses the map, which is `sheet=`.
  const view = s.mode === "layout" ? "course" : s.view;
  if (view !== "course") q.set("view", view);
  if (s.variantKey !== null && (view === "variant" || (s.mode === "layout" && s.variantKey !== opts.firstVariant))) {
    q.set("variant", s.variantKey);
  }
  if (s.mode === "layout" && s.layout) q.set("sheet", String(s.layout.sheet));
  if (s.mode === "layout" && s.editTemplate && !opts.phone) q.set("editTemplate", s.editTemplate);
  if (keep !== undefined) {
    const other = typeof keep === "string" ? new URLSearchParams(keep) : keep;
    for (const [k, v] of other) if (!(EDITOR_URL_PARAMS as readonly string[]).includes(k)) q.append(k, v);
  }
  return q.toString();
}

/** What `checkInbound` needs of a query (React Query's result). */
export interface InboundQuery {
  isFetchedAfterMount: boolean;
  isError: boolean;
  isFetching: boolean;
  refetch: () => unknown;
}

/**
 * Whether an inbound param names something in a query's data: `true` when
 * `found` (the cache may answer), `false` only once the query has fetched
 * since the page mounted or failed, `null` while that is pending. The cache
 * is persisted (offline-first) and fresh for a few seconds, so a link to
 * something created since the last answer — a new sheet, a new course — may
 * not be in it: the caller fetches (`fetchIfIdle`) and asks again. A miss
 * while a fetch is in flight is pending too.
 */
export function checkInbound(found: boolean, q: InboundQuery): boolean | null {
  if (found) return true;
  // A fetch in flight may bring it (a map just created and opened, its list invalidated).
  if (q.isFetching) return null;
  if (q.isFetchedAfterMount || q.isError) return false;
  return null;
}

/** Fetch a query `checkInbound` is waiting on, unless it is already fetching. Call it from an effect. */
export function fetchIfIdle(q: InboundQuery): void {
  if (!q.isFetching) void q.refetch();
}
