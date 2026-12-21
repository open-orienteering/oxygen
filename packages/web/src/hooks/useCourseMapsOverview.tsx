/**
 * The Courses page's print overview (E-pages; docs/course-maps.md "Where
 * sheets and templates are managed"): per course its own maps' layout
 * (paper, orientation, scale: read-only text since K7a, a map's layout is
 * edited in Layout mode), print status and first sheet; the map exports,
 * each ensuring its sheets first under `courses.edit`, with `flatten=1` while
 * the page's *Flatten transparency* is ticked (M5a). The cells are in
 * `components/CourseMapsOverview.tsx`.
 */

import { useCallback, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { trpc } from "../lib/trpc";
import { downloadMapsPdf } from "../lib/download-api";
import { ensureSheetsBestEffort } from "../lib/trpc-links";
import type { CoursePrintStatus } from "../lib/structured-search/anchors/course-anchors";
import { formatStoredAt, isOfflinePrepareError, offlinePrintErrorCode, useOfflinePrintProgress, useStoreMapsOffline } from "./useOfflineMaps";

/** An `OfflinePrintError`'s message (G17, course-print.md §8.6 "Offline"). */
const OFFLINE_ERROR = { notStored: "exportNotStored", tooLarge: "exportTooLarge", unsupported: "exportOfflineUnsupported", failed: "exportOfflineFailed", needsServer: "exportFlattenNeedsServer" } as const;

export interface CourseSheetInfo {
  /** The course's first own sheet with a layout to read (Edit layout). */
  sheetSeq: number | null;
  /** The layouts of the course's own maps as text (`layoutLabel`), each once, in the maps' order. */
  layouts: string[];
  printStatus: CoursePrintStatus;
  issueCount: number;
}

const NO_SHEETS: CourseSheetInfo = { sheetSeq: null, layouts: [], printStatus: "noMap", issueCount: 0 };

/** A map's layout as the Courses page names it: `A4 · Portrait · 1:10000` (a custom paper by its sizes in mm). */
export function layoutLabel(
  l: { paper: string; orientation: string; paperWidthMm?: number | null; paperHeightMm?: number | null; printScale: number },
  orientation: (o: "portrait" | "landscape") => string,
): string {
  const paper = l.paper === "custom" ? `${Math.round(l.paperWidthMm ?? 0)}×${Math.round(l.paperHeightMm ?? 0)} mm` : l.paper;
  return `${paper} · ${orientation(l.orientation === "landscape" ? "landscape" : "portrait")} · 1:${l.printScale}`;
}

/** `?…` with `flatten=1` (M5a): the other parameters stay as they are. */
function withFlatten(query: string): string {
  const q = new URLSearchParams(query.startsWith("?") ? query.slice(1) : query);
  q.set("flatten", "1");
  return `?${q}`;
}

export function useCourseMapsOverview(nameId: string, canEdit: boolean) {
  const { t, i18n } = useTranslation("courses");
  const utils = trpc.useUtils();
  /** What the last export or store said beyond its file (G17). */
  const [notice, setNotice] = useState<{ text: string; storedAt?: string } | null>(null);
  const storeMapsOffline = useStoreMapsOffline(nameId, canEdit);
  const offlineProgress = useOfflinePrintProgress(nameId);
  /** This page started the store step (its progress shows on the export button; the silent run's does not). */
  const [storing, setStoring] = useState(false);
  const maps = trpc.courseMap.list.useQuery();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** *Flatten transparency* (M5a; course-print.md §6.3): this page's choice for every map export it starts, off until ticked. */
  const [flatten, setFlatten] = useState(false);

  const byCourse = useMemo(() => {
    const out = new Map<number, CourseSheetInfo>();
    const own = (maps.data ?? [])
      .filter((m) => m.kind === "course" && m.class === null && m.courseId !== null)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.seq - b.seq);
    const grouped = new Map<number, typeof own>();
    for (const m of own) {
      const list = grouped.get(m.courseId!);
      if (list) list.push(m);
      else grouped.set(m.courseId!, [m]);
    }
    for (const [courseId, sheets] of grouped) {
      // Layout's own default (`defaultSheetFor`, the Maps list): a map that still has its template. One whose
      // template was deleted cannot be saved (the anchor rule), whether it stores its layout or not.
      const first = sheets.find((s) => s.templateId !== null);
      const issueCount = sheets.reduce((n, s) => n + s.validation.issues.length, 0);
      const orientation = (o: "portrait" | "landscape") => t(o === "landscape" ? "landscape" : "portrait");
      out.set(courseId, {
        sheetSeq: first?.seq ?? null,
        layouts: [...new Set(sheets.flatMap((s) => (s.resolved ? [layoutLabel(s.resolved.document, orientation)] : [])))],
        printStatus: sheets.some((s) => !s.validation.valid) ? "issues" : "ready",
        issueCount,
      });
    }
    return out;
  }, [maps.data, t]);
  /** Every layout a course of the event has, each once (the search's suggestions). */
  const layouts = useMemo(() => [...new Set([...byCourse.values()].flatMap((i) => i.layouts))].sort(), [byCourse]);

  const info = useCallback((courseId: number): CourseSheetInfo => byCourse.get(courseId) ?? NO_SHEETS, [byCourse]);

  const refresh = () => utils.courseMap.list.invalidate();

  const guarded = async <T,>(op: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      return await op();
    } catch (cause) {
      const code = offlinePrintErrorCode(cause);
      setError(code ? t(OFFLINE_ERROR[code]) : isOfflinePrepareError(cause) ? t("exportOfflineStoreFailed") : cause instanceof Error ? cause.message : t("downloadFailed"));
      return undefined;
    } finally {
      setBusy(false);
    }
  };

  // maps.pdf, composed on the device when it can, else by the server (course-print.md §8.6).
  // Offline from the job stored on the device (G17): the notice says when it was stored.
  const download = async (query: string) => {
    const out = await downloadMapsPdf(nameId, flatten ? withFlatten(query) : query);
    if (out.storedAt) setNotice({ text: t("exportPrintedStored", { time: formatStoredAt(out.storedAt, i18n.language) }), storedAt: out.storedAt });
  };

  /**
   * With courses.edit, the sheets are ensured before a download
   * (docs/course-layout.md §6, §7); skipped on an offline venue box, which
   * prints its copy's sheets (row G18).
   */
  const ensureThenDownload = (ensure: { courseId?: number; allControls?: boolean }, query: string) =>
    guarded(async () => {
      if (canEdit && (await ensureSheetsBestEffort(() => utils.client.layout.autoSheets.mutate(ensure)))) await refresh();
      await download(query);
    });

  /** One course's maps; a course without a sheet gets one first, with a layout of its own (K7b: the event's most common page). */
  const exportCourse = (courseId: number) => ensureThenDownload({ courseId }, `?courses=${courseId}`);
  /** One variant of a root, on the root's sheets (F8; course-print.md §4.6): the root's sheets are ensured first. */
  const exportVariant = (rootId: number, key: string) =>
    ensureThenDownload({ courseId: rootId }, `?${new URLSearchParams({ variants: `${rootId}:${key}` })}`);
  /** A root's all-variations page for officials (F8; answer 4). */
  const exportAllVariations = (rootId: number) => ensureThenDownload({ courseId: rootId }, `?allVariations=${rootId}`);
  const exportAll = () => ensureThenDownload({}, "");
  const exportAllControls = () => ensureThenDownload({ allControls: true }, "?allControls=1");
  /** *Make maps available offline* (G17, course-print.md §8.6 "Offline"): every map export of the event on this device. */
  const storeOffline = () =>
    guarded(async () => {
      setStoring(true);
      const r = await storeMapsOffline().finally(() => setStoring(false));
      if (r.status === "unsupported") throw new Error(t("exportOfflineUnsupported"));
      if (r.status === "offline") throw new Error(t("exportOfflineNotOnline"));
      if (r.status === "partial") throw new Error(t("exportOfflinePartial"));
      if (r.manifest) setNotice({ text: t("exportOfflineStored", { count: r.manifest.queries.length, time: formatStoredAt(r.manifest.storedAt, i18n.language) }) });
      await refresh();
    });

  const messages: ReactNode = (
    <>
      {error && (
        <div role="alert" data-testid="course-maps-error" className="mb-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span className="flex-1">{error}</span>
          <button type="button" onClick={() => setError(null)} className="cursor-pointer text-red-400 hover:text-red-600">{t("dismiss")}</button>
        </div>
      )}
      {notice && !error && (
        <div role="status" data-testid="course-maps-notice" data-stored-at={notice.storedAt ?? ""} className="mb-4 flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          <span className="flex-1">{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="cursor-pointer text-emerald-500 hover:text-emerald-700">{t("dismiss")}</button>
        </div>
      )}
    </>
  );

  return {
    info,
    layouts,
    busy,
    exportCourse,
    exportVariant,
    exportAllVariations,
    exportAll,
    exportAllControls,
    storeOffline,
    /** *Flatten transparency* on the page's map exports (M5a) and its setter. */
    flatten,
    setFlatten,
    /** The explicit action's progress (null when no run). */
    offlineProgress: storing ? offlineProgress : null,
    messages,
    /** Another action of the page says a refusal on the same error line (`course-maps-error`; K15a's *Load template…*); null clears it. */
    fail: setError,
  };
}
