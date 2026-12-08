/**
 * The new editor's view state (docs/course-editor.md §3, §6): the legacy
 * selection model (`courseEditorReducer`: selected course, selected
 * control, phantom, the Escape cascade) plus what the shell adds — the
 * mode, the view (Course · All controls · Class), "hide other controls", the
 * active tool, a multi-selection of controls, a selected course object and
 * the snapping toggle. Server data stays in the React Query cache.
 */

import { courseEditorReducer, initialCourseEditorState, type CourseEditorAction, type CourseEditorState } from "../course-editor";
import type { PlacementState } from "../../pages/editor/tools/placement";
import type { AreaKind, PolygonState } from "../../pages/editor/tools/polygon";

/** `map`: Map mode (docs/course-editor.md §13, G6) — the event's map corrections, course edits locked; desktop only. */
export type EditorMode = "course" | "layout" | "field" | "map";
/**
 * `class`: Class view (docs/course-layout.md §6; 08 §5.4) — the course as `classSeq` prints it.
 * `variant`: one variant of a course with variations, `variantKey` (docs/course-editor.md §12; 08 §5.4).
 * `all-variations`: every alternative at once in screen-only tints (§12; 08 §5.3), read-only.
 */
export type EditorView = "course" | "all" | "class" | "variant" | "all-variations";

/** The tool rail's tools (08 §5.2): `V`, the armed `S` / `K` / `M`, `A` areas, `T` text, `I` image, `G` gaps. */
export type EditorTool =
  | { kind: "select" }
  | { kind: "place"; chain: PlacementState }
  | { kind: "area"; poly: PolygonState }
  | { kind: "text" }
  /** `I` (J7): places an `image` course object of graphic `graphicId`; null until one is picked in the picker. */
  | { kind: "image"; graphicId: number | null }
  /** Gaps on the selected circle, or on the leg into control-sequence position `legInsertAt` (the clicked leg). */
  | { kind: "gap"; legInsertAt: number | null }
  /** The filter region's eyedropper (§6.4): a click adds the symbol under it to the selected region. */
  | { kind: "pick-symbol" };

export interface EditorState extends CourseEditorState {
  mode: EditorMode;
  view: EditorView;
  /** Class view's class (its seq); null in the other views. */
  classSeq: number | null;
  /** Variant view's key (`AC`); null in the other views. */
  variantKey: string | null;
  /** Course view's displayed alternative per group id (§12; default the first). */
  activeAlternatives: Record<string, string>;
  /** The group whose alternative was activated last (tab or `1–9`): an armed `K` with nothing selected inserts into it. */
  focusGroupId: string | null;
  hideOthers: boolean;
  tool: EditorTool;
  /** Controls selected together (Shift-click, lasso), in selection order; empty or ≥ 2. */
  multi: number[];
  /** The selected course object (public id), exclusive with a selected control. */
  selectedObjectId: number | null;
  /** Course objects selected together (J16: Shift/Ctrl-click), in selection order; empty or ≥ 2; exclusive with the other selections. */
  objectMulti: number[];
  snapping: boolean;
  /** Image size edits keep the box's ratio (J7: the inspector's lock, a corner drag); on by default. */
  aspectLock: boolean;
}

export type EditorAction =
  | CourseEditorAction
  | { type: "mode"; mode: EditorMode }
  | { type: "view"; view: EditorView }
  /** Class view of a class of the selected course; null leaves it for Course view. */
  | { type: "class"; seq: number | null }
  /** Variant view of a key of the selected course; null leaves it for Course view. */
  | { type: "variant"; key: string | null }
  /** Show (and activate) an alternative of a group in Course view (§12: a tab, `1–9`). */
  | { type: "alternative"; groupId: string; label: string }
  | { type: "toggle-hide-others" }
  | { type: "tool"; tool: EditorTool }
  | { type: "chain"; chain: PlacementState }
  | { type: "polygon"; poly: PolygonState }
  | { type: "toggle-multi"; id: number }
  | { type: "set-multi"; ids: number[] }
  | { type: "select-object"; id: number | null }
  /** J16: Shift/Ctrl-click of an object adds it to (or takes it out of) the object multi-selection. */
  | { type: "toggle-object"; id: number }
  | { type: "set-object-multi"; ids: number[] }
  | { type: "toggle-snapping" }
  | { type: "toggle-aspect-lock" };

const SELECT: EditorTool = { kind: "select" };

export const initialEditorState: EditorState = {
  ...initialCourseEditorState, mode: "course", view: "course", classSeq: null, variantKey: null, activeAlternatives: {}, focusGroupId: null, hideOthers: false, tool: SELECT, multi: [], selectedObjectId: null, objectMulti: [], snapping: false, aspectLock: true,
};

/** A new area tool of `kind`. */
export const areaTool = (kind: AreaKind): EditorTool => ({ kind: "area", poly: { kind, vertices: [] } });

export function editorReducer(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case "mode":
      // Course and Field (§9) keep the selection. Layout mode locks course edits (08 §5.4): the course stays
      // selected, a tool, a phantom and the selections of Course mode are dropped. Map mode (§13) locks them the same way.
      // The eyedropper is Course mode's (a filter region is edited there): any mode change drops it.
      if (action.mode === state.mode) return state;
      return action.mode === "layout" || action.mode === "map"
        ? {
          ...state, mode: action.mode, tool: SELECT, phantom: null, selectedControlId: null, multi: [], selectedObjectId: null, objectMulti: [],
          // Layout has no view (K1, course-layout.md §2): its Maps list chooses the map. The variant a root is drawn as stays (F8).
          ...(action.mode === "layout" ? { view: "course" as const, classSeq: null } : {}),
        }
        : { ...state, mode: action.mode, ...(state.tool.kind === "pick-symbol" ? { tool: SELECT } : {}) };
    case "view":
      if (state.mode === "layout") return state;
      // Class view needs a class (the "class" action), Variant view a key (the "variant" action); the other views drop them.
      if (action.view === "class") return state.classSeq === null ? state : { ...state, view: "class", phantom: null };
      if (action.view === "variant") return state.variantKey === null ? state : { ...state, view: "variant", phantom: null };
      return state.view === action.view ? state : { ...state, view: action.view, classSeq: null, variantKey: null, phantom: null };
    case "class":
      if (state.mode === "layout") return state;
      if (action.seq === null) return state.view === "class" ? { ...state, view: "course", classSeq: null } : state;
      return state.view === "class" && state.classSeq === action.seq ? state : { ...state, view: "class", classSeq: action.seq, variantKey: null, phantom: null };
    case "variant":
      // F8: Class view and Layout mode draw a root as one variant prints; the key picks it (null = the first), nothing else changes.
      if ((state.view === "class" || state.mode === "layout") && state.view !== "variant") {
        return state.variantKey === action.key ? state : { ...state, variantKey: action.key };
      }
      if (action.key === null) return state.view === "variant" ? { ...state, view: "course", variantKey: null } : state;
      return state.view === "variant" && state.variantKey === action.key ? state : { ...state, view: "variant", variantKey: action.key, classSeq: null, phantom: null };
    case "alternative": {
      // §12: the alternative is shown in Course view (a variant or the overlay gives way to it) and is where `K` goes.
      const same = state.activeAlternatives[action.groupId] === action.label && state.focusGroupId === action.groupId && state.view === "course";
      if (same) return state;
      const toCourse = state.view === "variant" || state.view === "all-variations";
      return {
        ...state,
        activeAlternatives: { ...state.activeAlternatives, [action.groupId]: action.label },
        focusGroupId: action.groupId,
        phantom: null,
        ...(toCourse ? { view: "course" as const, variantKey: null } : {}),
      };
    }
    case "toggle-hide-others":
      // Hiding needs a selected course to mean anything (as `H` in the legacy editor).
      return state.selectedCourseId === null ? state : { ...state, hideOthers: !state.hideOthers };
    case "tool":
      // Any tool drops the phantom (its action bar would compete with the tool).
      return { ...state, tool: action.tool, phantom: null };
    case "chain":
      return state.tool.kind === "place" ? { ...state, tool: { kind: "place", chain: action.chain } } : state;
    case "polygon":
      return state.tool.kind === "area" ? { ...state, tool: { kind: "area", poly: action.poly } } : state;
    case "toggle-multi": {
      const base = state.multi.length > 0 ? state.multi : state.selectedControlId !== null ? [state.selectedControlId] : [];
      const multi = base.includes(action.id) ? base.filter((id) => id !== action.id) : [...base, action.id];
      return withMulti(state, multi);
    }
    case "set-multi":
      return withMulti(state, action.ids);
    case "select-object":
      return { ...state, selectedObjectId: action.id, selectedControlId: action.id === null ? state.selectedControlId : null, multi: [], objectMulti: [], phantom: null };
    case "toggle-object": {
      const base = state.objectMulti.length > 0 ? state.objectMulti : state.selectedObjectId !== null ? [state.selectedObjectId] : [];
      const ids = base.includes(action.id) ? base.filter((id) => id !== action.id) : [...base, action.id];
      return withObjectMulti(state, ids);
    }
    case "set-object-multi":
      return withObjectMulti(state, action.ids);
    case "toggle-snapping":
      return { ...state, snapping: !state.snapping };
    case "toggle-aspect-lock":
      return { ...state, aspectLock: !state.aspectLock };
    case "escape":
      // An active tool is dropped first (back to V), then a multi-selection, then an object; then the legacy cascade.
      if (state.tool.kind !== "select") return { ...state, tool: SELECT };
      if (state.multi.length > 0) return { ...state, multi: [] };
      if (state.objectMulti.length > 0) return { ...state, objectMulti: [] };
      if (state.selectedObjectId !== null) return { ...state, selectedObjectId: null };
      // Before the course is dropped: the activated alternative's claim on `K` (§12); the alternative stays displayed.
      if (state.focusGroupId !== null && state.phantom === null && state.selectedControlId === null) return { ...state, focusGroupId: null };
      return legacy(state, action);
    default:
      return legacy(state, action);
  }
}

/** One control selected → the plain selection; several → `multi` (the primary selection off). */
function withMulti(state: EditorState, ids: number[]): EditorState {
  if (ids.length <= 1) return { ...state, multi: [], selectedControlId: ids[0] ?? null, selectedObjectId: null, objectMulti: [], phantom: null };
  return { ...state, multi: ids, selectedControlId: null, selectedObjectId: null, objectMulti: [], phantom: null };
}

/** J16: one object → the plain object selection; several → `objectMulti` (no single object, no control). */
function withObjectMulti(state: EditorState, ids: number[]): EditorState {
  const none = { multi: [], selectedControlId: null, phantom: null };
  if (ids.length <= 1) return { ...state, ...none, objectMulti: [], selectedObjectId: ids[0] ?? null };
  return { ...state, ...none, objectMulti: ids, selectedObjectId: null };
}

function legacy(state: EditorState, action: CourseEditorAction): EditorState {
  const next = courseEditorReducer(state, action);
  if (next === state) return state;
  // A control selection, a phantom or a course change ends a multi-selection and an object selection.
  const clears = action.type === "select" || action.type === "map-click" || action.type === "leg-click" || action.type === "placed" || action.type === "select-course";
  return {
    ...state,
    ...next,
    // Hiding belongs to the course it was switched on for: a course change switches it off.
    hideOthers: next.selectedCourseId !== state.selectedCourseId ? false : state.hideOthers,
    // A class runs one course: another course ends Class view; its variants and alternatives are its own (§12).
    ...(next.selectedCourseId !== state.selectedCourseId && state.view === "class" ? { view: "course" as const, classSeq: null } : {}),
    ...(next.selectedCourseId !== state.selectedCourseId
      ? { variantKey: null, activeAlternatives: {}, focusGroupId: null, ...(state.view === "variant" || state.view === "all-variations" ? { view: "course" as const } : {}) }
      : {}),
    ...(clears ? { multi: [], selectedObjectId: null, objectMulti: [] } : {}),
  };
}

/** Whether Escape has anything left to dismiss (else it leaves fullscreen). */
export function escapeHasWork(s: EditorState): boolean {
  return s.tool.kind !== "select" || s.multi.length > 0 || s.objectMulti.length > 0 || s.selectedObjectId !== null
    || s.phantom !== null || s.selectedControlId !== null || s.selectedCourseId !== null || s.focusGroupId !== null;
}

/**
 * Whether the viewer draws the selected control's ring (`editor-selection-ring`,
 * §6.1): not while an exclusive tool (`K`, `S`, `M`, `A`, `T`, `G`) is armed — the
 * control just placed stays selected (chain anchor, inspector, `Ctrl+Z`) but its
 * purple circle is the mark; the ring is `V`'s. `I` is exclusive too. Typed on the viewer's prop, which
 * never sees `EditorState`.
 */
export function showSelectionRing(editor: { tool?: { exclusive?: boolean } | null } | null | undefined): boolean {
  return !editor?.tool?.exclusive;
}
