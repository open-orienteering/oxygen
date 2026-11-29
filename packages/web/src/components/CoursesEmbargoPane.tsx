import { useTranslation } from "react-i18next";
import { trpc } from "../lib/trpc";

/**
 * Shown in place of a course page when the user has no `courses.view`:
 * before the course release (the day after the race, docs/system/
 * authentication.md "Course release") only an explicit grant opens the
 * courses — instance admins included. Lists what is not secret (course
 * names, lengths, control counts) and, for an event manager, offers the
 * explicit grant: Course setter for themselves.
 */
export function CoursesEmbargoPane() {
  const { t } = useTranslation("event");
  const utils = trpc.useUtils();
  const release = trpc.permission.courseRelease.useQuery();
  const summaries = trpc.course.summaries.useQuery();
  const grant = trpc.permission.grantSelfCourseSetter.useMutation({
    onSuccess: () => {
      // Capabilities changed: every gated query may answer now.
      void utils.invalidate();
    },
  });
  const { i18n } = useTranslation();
  const iso = release.data?.releaseDate;
  // YYYY-MM-DD, a calendar day: format it at UTC so no zone shifts it.
  const date = iso
    ? new Date(`${iso}T00:00:00Z`).toLocaleDateString(i18n.language, { timeZone: "UTC", weekday: "long", year: "numeric", month: "long", day: "numeric" })
    : "";
  const embargoed = release.data?.released === false;
  return (
    <div
      data-testid="courses-embargo-pane"
      className="max-w-2xl mx-auto mt-12 p-8 bg-white rounded-2xl border border-slate-200"
    >
      <h2 className="text-lg font-semibold text-slate-900 mb-2 text-center">
        {embargoed ? t("coursesHiddenTitle") : t("forbiddenTitle")}
      </h2>
      <p className="text-sm text-slate-600 text-center" data-testid="courses-embargo-date">
        {embargoed ? t("coursesHiddenBody", { date }) : release.data ? t("forbiddenBody") : null}
      </p>
      {release.data?.canSelfGrant && (
        <div className="mt-4 text-center">
          <button
            type="button"
            data-testid="courses-self-grant"
            disabled={grant.isPending}
            onClick={() => grant.mutate()}
            className="px-3 py-1.5 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
          >
            {t("coursesGrantMyself")}
          </button>
          <p className="mt-2 text-xs text-slate-500">{t("coursesGrantMyselfHint")}</p>
          {grant.error && <p className="mt-2 text-xs text-red-600">{grant.error.message}</p>}
        </div>
      )}
      {summaries.data && summaries.data.length > 0 && (
        <table className="mt-6 w-full text-sm" data-testid="courses-embargo-list">
          <thead>
            <tr className="text-left text-slate-500 border-b border-slate-200">
              <th className="py-1.5 font-medium">{t("coursesHiddenName")}</th>
              <th className="py-1.5 font-medium text-right">{t("coursesHiddenLength")}</th>
              <th className="py-1.5 font-medium text-right">{t("coursesHiddenControls")}</th>
            </tr>
          </thead>
          <tbody>
            {summaries.data.map((c) => (
              <tr key={c.id} className="border-b border-slate-100">
                <td className="py-1.5 text-slate-900">{c.name}</td>
                <td className="py-1.5 text-right text-slate-600">{c.length > 0 ? `${(c.length / 1000).toFixed(1)} km` : "–"}</td>
                <td className="py-1.5 text-right text-slate-600">{c.controlCount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** A small stand-in for a map panel while the courses are hidden from this user. */
export function CoursesHiddenNotice({ className = "", style }: { className?: string; style?: React.CSSProperties }) {
  const { t } = useTranslation("event");
  return (
    <div
      data-testid="map-panel-courses-hidden"
      className={`flex items-center justify-center bg-slate-50 rounded-lg border border-slate-200 p-6 ${className}`}
      style={style}
    >
      <p className="text-sm text-slate-500 text-center">{t("coursesHiddenMap")}</p>
    </div>
  );
}
