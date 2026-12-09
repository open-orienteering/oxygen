/**
 * *Drawn with*: the boxes that say where an object is drawn (docs/course-editor.md §7 for a course object,
 * docs/course-layout.md §3 "Drawn with" for a page object). One box for everything, and under it, when that is off,
 * a box per course and, in Course mode, per class. What a box means and writes is the caller's: this draws them.
 */
import type { ReactNode } from "react";

export interface ScopeEditorProps {
  /** The fieldset's test id; the boxes are `<testId>-all`, `<testId>-course-<id>` and `<testId>-class-<id>`. */
  testId: string;
  legend: string;
  allLabel: string;
  all: boolean;
  onAll: (on: boolean) => void;
  courses: readonly { id: number; name: string }[];
  pickedCourses: readonly number[];
  onCourse: (id: number) => void;
  /** Course mode: the classes, under their own heading. */
  classes?: readonly { id: number; name: string }[];
  classesLabel?: string;
  pickedClasses?: readonly number[];
  onClass?: (id: number) => void;
  /** A line under the lists (Course mode: the object is drawn nowhere). */
  note?: string | null;
  /** Boxes that cannot be changed now (Layout mode: the tick would leave the object on no map). */
  allDisabled?: boolean;
  courseDisabled?: (id: number) => boolean;
  /** The lists are not shown (Layout mode: an object of this map only). */
  hideLists?: boolean;
  /** Boxes above the first one and below the lists (Layout mode: *This map only*; *All controls*, *Setter maps*). */
  before?: ReactNode;
  after?: ReactNode;
  /** Everything disabled (a write of the scope is in flight). */
  disabled?: boolean;
}

export function ScopeEditor(p: ScopeEditorProps) {
  const classes = p.classes ?? [];
  return (
    <fieldset data-testid={p.testId} disabled={p.disabled} className="space-y-1">
      <legend className="text-[11px] text-slate-500">{p.legend}</legend>
      {p.before}
      {!p.hideLists && (
        <label className="flex items-center gap-1.5 text-slate-600">
          <input type="checkbox" data-testid={`${p.testId}-all`} checked={p.all} disabled={p.allDisabled} onChange={(e) => p.onAll(e.target.checked)} />
          {p.allLabel}
        </label>
      )}
      {!p.hideLists && !p.all && (
        <div className="max-h-32 overflow-y-auto border border-slate-100 rounded-md px-1.5 py-0.5">
          {p.courses.map((c) => (
            <label key={`c${c.id}`} className="flex items-center gap-1.5">
              <input type="checkbox" data-testid={`${p.testId}-course-${c.id}`} checked={p.pickedCourses.includes(c.id)} disabled={p.courseDisabled?.(c.id)}
                onChange={() => p.onCourse(c.id)} />
              {c.name}
            </label>
          ))}
          {classes.length > 0 && <div className="text-[10px] text-slate-400 mt-1">{p.classesLabel}</div>}
          {classes.map((c) => (
            <label key={`k${c.id}`} className="flex items-center gap-1.5">
              <input type="checkbox" data-testid={`${p.testId}-class-${c.id}`} checked={!!p.pickedClasses?.includes(c.id)} onChange={() => p.onClass?.(c.id)} />
              {c.name}
            </label>
          ))}
          {p.note && <p className="text-[10px] text-amber-700">{p.note}</p>}
        </div>
      )}
      {p.after}
    </fieldset>
  );
}
