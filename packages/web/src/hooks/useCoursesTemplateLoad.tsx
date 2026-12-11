/**
 * The Courses page's *Load template…* (docs/course-layout.md §9 "On the Courses page"; slice K rows K15a, K15b): a
 * club template onto the maps of all courses, or of the courses ticked in the table, from a block in the page. It
 * sends `layout.loadTemplate` with `courses: "all"` (the write Layout mode's *Use on all courses* sends) or with
 * the ticked courses' ids, straight to the server: this page has no writes of its own to queue behind and builds
 * nothing on a map.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import type { ClubTemplateItem } from "@oxygen/shared";
import { trpc } from "../lib/trpc";
import { graphicThumbUrl } from "../lib/graphics-picker";
import { refKey } from "../lib/template-library";
import { templateName } from "../lib/template-names";
import { CLOSED_LOAD, coursePapersOf, coursesSummaryOf, loadGroupsOf, loadStepOf, summaryKey, type LoadEvent, type LoadStep } from "../lib/template-load";
import { CoursesTemplateLoad, CoursesTemplateResult, type CoursesLoadResult } from "../components/CoursesTemplateLoad";

export function useCoursesTemplateLoad(a: {
  nameId: string;
  canEdit: boolean;
  /** The page's error line (`course-maps-error`): a refusal in the server's words, null to clear it. */
  onError: (message: string | null) => void;
  /** The courses ticked in the table: public ids of live root courses, those a search hides included. */
  ticked: readonly number[];
  /** A load onto the ticked courses went through: the page takes the ticks off, as after a bulk change. */
  onTickedLoaded: () => void;
}): { opener: ReactNode; block: ReactNode; result: ReactNode } {
  const { t } = useTranslation("courses");
  const te = useTranslation("editor").t;
  const utils = trpc.useUtils();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<LoadStep>(CLOSED_LOAD);
  const [otherOpen, setOtherOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(0);
  const [result, setResult] = useState<CoursesLoadResult | null>(null);
  /** What a load is sent onto. Chosen in the block; it never changes by itself, not even when the last tick is taken off. */
  const [target, setTarget] = useState<"all" | "ticked">("all");
  // The ticked courses changed while a button was armed on them: the confirm is taken back at once (the words it
  // was for are no longer on the page). State adjusted while rendering, as React's docs describe it for a changed prop.
  const tickedKey = a.ticked.join(",");
  const [seenTicked, setSeenTicked] = useState(tickedKey);
  if (seenTicked !== tickedKey) {
    setSeenTicked(tickedKey);
    if (target === "ticked" && step.armed !== null) setStep(loadStepOf(step, { kind: "target" }).step);
  }
  const openerRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  /** Where the keyboard goes once the next render has the element: the block's close button, or the opener. */
  const focusTo = useRef<"close" | "opener" | null>(null);
  useEffect(() => {
    const to = focusTo.current;
    if (to === null) return;
    focusTo.current = null;
    (to === "close" ? closeRef : openerRef).current?.focus();
  }, [open]);

  const maps = trpc.courseMap.list.useQuery();
  const courses = trpc.course.list.useQuery();
  const shared = trpc.pageObject.list.useQuery(undefined, { enabled: open });
  const graphics = trpc.graphics.list.useQuery(undefined, { enabled: open });
  // Read when the block opens, each time: the library is the club's, and another event may have changed it.
  const list = trpc.clubTemplate.list.useQuery(undefined, { enabled: open, staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: false });
  const lease = trpc.lease.status.useQuery(undefined, { enabled: open, staleTime: 60_000, refetchOnWindowFocus: false });

  const courseIds = useMemo(() => (courses.data ? new Set(courses.data.map((c) => c.id)) : null), [courses.data]);
  // The live root courses in seq order: what a ticked course is named from, and what an all-courses object is narrowed to.
  const roots = useMemo(() => (courses.data ?? []).filter((c) => c.parentCourseId === null).map((c) => ({ id: c.id, name: c.name })).sort((x, y) => x.id - y.id), [courses.data]);
  const onto = useMemo<"all" | readonly number[]>(() => (target === "all" ? "all" : tickedKey === "" ? [] : tickedKey.split(",").map(Number)), [target, tickedKey]);
  const papers = useMemo(() => coursePapersOf(maps.data ?? [], courseIds), [maps.data, courseIds]);
  const items = open ? list.data : undefined;
  const groups = useMemo(() => (items ? loadGroupsOf(items, papers) : null), [items, papers]);
  const pickedItem = useMemo(() => (step.picked && items ? items.find((i) => refKey(i.ref) === step.picked) ?? null : null), [step.picked, items]);
  const graphicIds = useMemo(() => (graphics.data ? new Set(graphics.data.map((g) => g.id)) : null), [graphics.data]);
  const summary = useMemo(
    () => (pickedItem ? coursesSummaryOf({ item: pickedItem, shown: null, maps: maps.data ?? [], courses: courseIds, shared: shared.data ?? [], graphics: graphicIds, target: onto, roots }) : null),
    [pickedItem, maps.data, courseIds, shared.data, graphicIds, onto, roots],
  );

  /** A map opened next in Layout mode is read anew, never shown as it was before the load (the call K9b's load makes). */
  const dropSheetReads = useCallback(() => {
    queryClient.removeQueries({ queryKey: getQueryKey(trpc.courseMap.resolveSheet), type: "inactive" });
  }, [queryClient]);

  /** The lists the summary is made from, read again: what a load will write is said from what is stored now. */
  const readLists = useCallback(() => {
    setReading((n) => n + 1);
    void Promise.all([utils.courseMap.list.invalidate(), utils.pageObject.list.invalidate(), utils.course.list.invalidate()])
      .catch(() => undefined)
      .finally(() => setReading((n) => n - 1));
  }, [utils]);

  const close = useCallback(() => { setOpen(false); setStep(CLOSED_LOAD); setOtherOpen(false); focusTo.current = "opener"; }, []);

  const send = useCallback(async (item: ClubTemplateItem, mode: "add" | "replace", courses: "all" | number[]) => {
    setBusy(true);
    a.onError(null);
    try {
      const res = await utils.client.layout.loadTemplate.mutate({ template: item.ref, target: { courses }, mode });
      dropSheetReads();
      await Promise.all([utils.courseMap.list.invalidate(), utils.pageObject.list.invalidate()]).catch(() => undefined);
      setResult({
        name: templateName(item, te),
        maps: res.maps.length,
        skipped: res.skipped.map((s) => ({ id: s.id, name: s.name, reason: s.reason, paper: s.paper })),
        skippedImages: res.skippedImages,
        sharedKept: res.sharedKept,
        sharedMade: res.shared.length,
        sharedRemoved: res.removedShared.length,
        target: courses === "all" ? "all" : "ticked",
        sharedNarrowed: res.narrowedShared.length,
      });
      if (courses !== "all") a.onTickedLoaded();
      close();
    } catch (cause) {
      // Refused: the server's words, the card stays, the confirm starts over and everything is read again. A
      // timeout or a lost reply can stand for a load that went through, so the cached pages go here too.
      dropSheetReads();
      a.onError(cause instanceof Error ? cause.message : t("loadTemplateFailed"));
      setStep((s) => loadStepOf(s, { kind: "again" }).step);
      readLists();
      void list.refetch();
    } finally {
      setBusy(false);
    }
  }, [a, utils, dropSheetReads, t, te, close, readLists, list]);

  const act = useCallback((e: LoadEvent) => {
    if (busy) return;
    const next = loadStepOf(step, e);
    setStep(next.step);
    if (e.kind === "pick" && next.step.picked !== null) readLists();
    if (next.close) close();
    // The load is the one the summary was made for: its target is the summary's, never read anew at the click.
    if (next.send && pickedItem && summary && summary.writes.length > 0 && reading === 0) void send(pickedItem, next.send, summary.target);
  }, [busy, step, close, pickedItem, summary, reading, send, readLists]);

  /** The switch: the confirm is taken back, the card stays, and what the load will do is said anew. */
  const changeTarget = useCallback((to: "all" | "ticked") => {
    if (busy) return;
    setTarget(to);
    setStep((s) => loadStepOf(s, { kind: "target" }).step);
  }, [busy]);

  const hasCourses = (courses.data?.length ?? 0) > 0;
  const hasLayout = papers.size > 0;
  const why = !a.canEdit ? t("loadTemplateNoRight") : !hasLayout ? t("loadTemplateNoMap") : undefined;
  const opener = hasCourses ? (
    <button type="button" ref={openerRef} data-testid="courses-load-template" aria-expanded={open} disabled={!a.canEdit || !hasLayout} title={why}
      onClick={() => { if (busy) return; if (open) { close(); return; } setResult(null); setTarget(a.ticked.length > 0 ? "ticked" : "all"); setOpen(true); focusTo.current = "close"; }}
      className="px-4 py-2 border border-slate-200 text-slate-700 text-sm font-medium rounded-lg hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-default">
      {t("loadTemplate")}
    </button>
  ) : null;

  const imageUrl = useCallback((id: number) => {
    const found = graphics.data?.find((g) => g.id === id);
    return found && a.nameId ? graphicThumbUrl(a.nameId, id, found.version) : null;
  }, [graphics.data, a.nameId]);

  const block = open ? (
    <CoursesTemplateLoad groups={groups} failed={list.isError} venue={lease.data?.nodeRole === "venue"} target={target} tickedCount={a.ticked.length} onTarget={changeTarget} picked={step.picked} pickedItem={pickedItem} summary={summary}
      reading={reading > 0 || maps.isFetching || shared.isLoading} busy={busy} armed={step.armed} namesOpen={step.names} otherOpen={otherOpen} closeRef={closeRef} imageUrl={imageUrl}
      onPick={(item) => act({ kind: "pick", ref: refKey(item.ref) })} onUse={(button, again) => act({ kind: "use", button, again, says: summaryKey(summary) })}
      onNames={() => act({ kind: "names" })} onOther={() => setOtherOpen((v) => !v)} onEscape={() => act({ kind: "escape" })} onClose={() => { if (!busy) close(); }} />
  ) : null;

  return { opener, block, result: result && !open ? <CoursesTemplateResult result={result} onDismiss={() => setResult(null)} /> : null };
}
