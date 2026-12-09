/**
 * The Courses page's print overview cells (E-pages; docs/course-maps.md "Where
 * sheets and templates are managed"): per course its maps' layout as text
 * (paper, orientation and scale; a map's layout is its own and edited in
 * Layout mode, K7a) and its print status. Edit layout and the course's PDF
 * are the page's own buttons.
 *
 * Only a course's own sheets count (an old class row is left out,
 * docs/course-layout.md §6 "Old class rows").
 */

import { useTranslation } from "react-i18next";
import type { CourseSheetInfo } from "../hooks/useCourseMapsOverview";

/** The layouts of a course's maps: one line each (a course with a second layout has two). */
export function LayoutCell({ info, testId, none }: { info: CourseSheetInfo; testId: string; none: string }) {
  return (
    <span data-testid={testId} data-layouts={info.layouts.length} className="text-slate-600">
      {info.layouts.length === 0 ? <span className="text-slate-300">{none}</span> : info.layouts.map((l) => <span key={l} className="block">{l}</span>)}
    </span>
  );
}

export function PrintStatusPill({ info, testId }: { info: CourseSheetInfo; testId: string }) {
  const { t } = useTranslation("courses");
  const cls = info.printStatus === "ready"
    ? "bg-emerald-100 text-emerald-700"
    : info.printStatus === "issues" ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-500";
  const label = info.printStatus === "ready"
    ? t("valid")
    : info.printStatus === "issues" ? t("issuesCount", { count: info.issueCount }) : t("noMap");
  return (
    <span data-testid={testId} data-status={info.printStatus} className={`whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-medium ${cls}`}>
      {label}
    </span>
  );
}
