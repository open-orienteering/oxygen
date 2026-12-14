/**
 * Field mode's writes through the device's outbox (row D9c; docs/course-editor.md §9 "Offline";
 * `lib/offline/control-outbox.ts`). `write` sends a move or a check-off at once when the device is online
 * and nothing waits; offline, with entries waiting (order is kept), or when the request gets no answer, it
 * queues the write — with the control's token as it is now — and the queued position or check shows at
 * once: the hook patches `course.controlCoordinates`, `control.list` and `fieldMark.list` in the query cache (the canvas reads
 * the cache itself) after every refetch, while the entry waits.
 *
 * The drain runs on mount, when the device comes back online, when the tab is shown again, and every
 * `RETRY_MS` while entries are pending; each settled write reloads the rows (`onSettled`).
 */

import { useCallback, useEffect, useMemo, useRef } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { activeEventNameId, trpc } from "../../lib/trpc";
import { offlineDb } from "../../lib/offline/db";
import {
  dexieControlWriteStore,
  discard as discardEntry,
  drain,
  enqueue,
  isNetworkFailure,
  worthRetrying,
  knownEntry,
  newOpId,
  outboxCounts,
  overlayChecks,
  overlayCoordinates,
  overlayMarks,
  resolveConflict,
  retry as retryEntry,
  type ControlWrite,
  type FieldWrite,
  type OutboxCounts,
} from "../../lib/offline/control-outbox";
import type { EditorWrites } from "../../lib/editor/write-client";

/** How often a pending queue is retried while the browser says it is online. */
export const RETRY_MS = 10_000;
/** How often it is tried anyway while the browser says it is offline (the flag can lag in the app with the screen off). */
export const OFFLINE_RETRY_MS = 60_000;
/** How often the field marks are fetched again (another setter's marks). */
export const MARKS_POLL_MS = 10_000;

const store = dexieControlWriteStore();
const NONE: ControlWrite[] = [];

export interface FieldOutbox {
  entries: ControlWrite[];
  counts: OutboxCounts;
  /** Sends or queues one write; a conflict on a direct send throws as `EditorWrites` does. */
  write(w: FieldWrite): Promise<"sent" | "queued">;
  resolve(seq: number, keep: "mine" | "theirs"): Promise<void>;
  retryFailed(): Promise<void>;
  discardFailed(): Promise<void>;
}

/**
 * A cached query's server rows (`base`) and their answer time. The hook writes the overlaid rows under the
 * base's time, so a newer `dataUpdatedAt` is a refetch: the server's rows, the new base.
 */
interface Overlaid<T> {
  base: T | undefined;
  baseAt: number;
}

/** Puts `overlay(base)` in the cache, under the base's time, when it differs from what is there. */
function applyOverlay<T>(o: Overlaid<T>, data: T | undefined, dataAt: number, overlay: (rows: T) => T, same: (a: T, b: T) => boolean, set: (next: T, at: number) => void): void {
  if (data === undefined) return;
  if (o.base === undefined || dataAt !== o.baseAt) { o.base = data; o.baseAt = dataAt; }
  const next = overlay(o.base);
  if (!same(next, data)) set(next, o.baseAt);
}

const samePositions = (a: { mapX: number; mapY: number }[], b: { mapX: number; mapY: number }[]) =>
  a.length === b.length && a.every((r, i) => r.mapX === b[i].mapX && r.mapY === b[i].mapY);
const sameChecks = (a: { checkedAt: string | null }[], b: { checkedAt: string | null }[]) =>
  a.length === b.length && a.every((r, i) => r.checkedAt === b[i].checkedAt);
type MarkRow = { controlId: number; out: unknown; collected: unknown };
const sameMarks = (a: { controls: MarkRow[] }, b: { controls: MarkRow[] }) =>
  a.controls.length === b.controls.length && a.controls.every((r, i) => r.controlId === b.controls[i].controlId && !!r.out === !!b.controls[i].out && !!r.collected === !!b.controls[i].collected);
const overlayMarkList = <T extends { controls: MarkRow[] }>(d: T, entries: readonly ControlWrite[]): T => {
  const controls = overlayMarks(d.controls, entries, (controlId) => ({ controlId, out: null, collected: null }) as T["controls"][number]);
  return controls === d.controls ? d : { ...d, controls };
};

/** The list with one control's row put back as it was (`row` null: the control had no mark). */
const withRow = <T extends { controls: MarkRow[] }>(d: T, controlId: number, row: T["controls"][number] | null): T => {
  const controls = d.controls.filter((c) => c.controlId !== controlId);
  if (row) controls.push(row);
  controls.sort((a, b) => a.controlId - b.controlId);
  return { ...d, controls };
};

export function useFieldOutbox({ competitionId, writes, online, onSettled, marksOn, fieldMode, appMarks = NONE }: {
  competitionId: string;
  writes: EditorWrites;
  online: boolean;
  /** Field marks are read here (not on a venue box, whose table is empty: slice L). */
  marksOn: boolean;
  /** The marks are polled only in Field mode. */
  fieldMode: boolean;
  /** Reload the rows (the page's cache invalidation). */
  onSettled: () => void;
  /**
   * The Oxygen app's own GPS marks (`useNativeMarks`, `appMarkEntries`): shown as the page's queued marks are, under
   * them, never sent from here. One older than the page's own latest write of that control's mark (an undo by hand)
   * is left out, so the undo holds once its entry is gone.
   */
  appMarks?: readonly ControlWrite[];
}): FieldOutbox {
  const utils = trpc.useUtils();
  const entries = useLiveQuery(
    async () => (await offlineDb.controlWrites.where("competitionId").equals(competitionId).toArray()).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0)),
    [competitionId],
  ) ?? NONE;
  const counts = useMemo(() => outboxCounts(entries), [entries]);
  const settledRef = useRef(onSettled);
  useEffect(() => { settledRef.current = onSettled; }, [onSettled]);

  const coords = trpc.course.controlCoordinates.useQuery(undefined, { staleTime: Number.POSITIVE_INFINITY });
  const list = trpc.control.list.useQuery();
  // Field marks (slice L): other setters' marks show within the poll.
  const marks = trpc.fieldMark.list.useQuery(undefined, { enabled: marksOn, refetchInterval: fieldMode ? MARKS_POLL_MS : false });
  const marksOverlay = useRef<Overlaid<NonNullable<typeof marks.data>>>({ base: undefined, baseAt: 0 });
  const coordsOverlay = useRef<Overlaid<NonNullable<typeof coords.data>>>({ base: undefined, baseAt: 0 });
  const listOverlay = useRef<Overlaid<NonNullable<typeof list.data>>>({ base: undefined, baseAt: 0 });
  // The page's own latest mark write per `control:mark` (its `at`): an older app mark is not shown over it.
  const ownMarkAt = useRef(new Map<string, number>());

  // Set when the editor closes: a drain in flight stops before its next entry (MC-17).
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => { gone.current = true; };
  }, []);

  // Waits for `navigator.onLine`, except the slow retry (`force`): in the Oxygen app with the screen off the flag may
  // not catch up when the signal comes back, and a try without a network fails fast (the review of 2026-12-13).
  const drainNow = useCallback(async (force = false) => {
    if (!force && typeof navigator !== "undefined" && !navigator.onLine) return;
    // A sent write is the server's now: into the base, so the shown value holds until the refetch answers.
    const onSent = (e: ControlWrite) => {
      const c = coordsOverlay.current, l = listOverlay.current, m = marksOverlay.current;
      if (c.base) c.base = overlayCoordinates(c.base, [e]);
      if (l.base) l.base = overlayChecks(l.base, [e]);
      if (m.base) m.base = overlayMarkList(m.base, [e]);
    };
    // Only while this editor is open on the entries' event (MC-17): `writes` is pinned to it, and a drain stops
    // once the page has moved to another event or closed, leaving the rest for that event's next drain.
    const active = () => !gone.current && activeEventNameId() === competitionId;
    const r = await drain(store, writes, competitionId, { onSent, active });
    if (r && (r.sent || r.conflicts || r.failed)) settledRef.current();
  }, [writes, competitionId]);

  const write = useCallback(async (w: FieldWrite): Promise<"sent" | "queued"> => {
    if (w.kind === "mark") {
      const k = `${w.controlId}:${w.mark}`;
      ownMarkAt.current.set(k, Math.max(ownMarkAt.current.get(k) ?? 0, Date.parse(w.at)));
    }
    const queue = async (sentId?: string) => {
      const baseVersion = w.kind === "move" ? w.baseVersion ?? writes.versions.get("control", w.input.id) : undefined;
      await enqueue(store, competitionId, w.kind === "move" ? { ...w, baseVersion } : w.kind === "mark" && sentId ? { ...w, opId: sentId } : w);
      void drainNow();
      return "queued" as const;
    };
    const waiting = (await store.atomic((tx) => tx.list(competitionId))).some(knownEntry);
    if (!navigator.onLine || waiting) return queue();
    // A mark's id is minted here: when the answer is lost the entry is queued under the same id (a replay inserts nothing).
    const opId = w.kind === "mark" ? newOpId() : undefined;
    try {
      if (w.kind === "move") await writes.updateControl(w.input, w.from, w.baseVersion ? { baseVersion: w.baseVersion } : undefined);
      else if (w.kind === "check") await writes.checkControl(w.controlId, w.checked);
      else {
        // Shown at once: the cache gets the mark before the answer, and keeps it (the refetch carries it).
        const m = marksOverlay.current;
        const entry = { kind: "mark" as const, controlId: w.controlId, mark: w.mark, on: w.on, at: w.at, via: w.via, fix: w.fix ?? null } as ControlWrite;
        const cached = utils.fieldMark.list.getData();
        const prevRow = cached?.controls.find((c) => c.controlId === w.controlId) ?? null;
        utils.fieldMark.list.setData(undefined, (cur) => (cur ? overlayMarkList(cur, [entry]) : cur));
        try {
          await writes.setFieldMark({ id: opId!, controlId: w.controlId, mark: w.mark, on: w.on, at: w.at, via: w.via, fix: w.fix ?? null });
        } catch (e) {
          // Refused: only this control goes back, over whatever the cache holds now (a later mark, a poll's answer).
          // A GPS mark that may get through later is queued instead (below) and stays shown.
          const kept = isNetworkFailure(e) || (w.via === "gps" && worthRetrying(e));
          if (cached && !kept) utils.fieldMark.list.setData(undefined, (cur) => (cur ? withRow(cur, w.controlId, prevRow) : cur));
          throw e;
        }
        if (m.base) m.base = overlayMarkList(m.base, [entry]);
        void utils.fieldMark.list.invalidate();
      }
      return "sent";
    } catch (e) {
      if (isNetworkFailure(e) || (w.kind === "mark" && w.via === "gps" && worthRetrying(e))) return queue(opId);
      throw e;
    }
  }, [writes, competitionId, drainNow, utils]);

  // Drain on mount, on reconnect, while pending (every RETRY_MS; every OFFLINE_RETRY_MS while the browser says it is
  // offline, in case it is wrong), and when the tab is shown again.
  const hasPending = counts.pending > 0;
  useEffect(() => {
    if (!hasPending) return;
    if (!online) {
      const slow = setInterval(() => { void drainNow(true); }, OFFLINE_RETRY_MS);
      return () => clearInterval(slow);
    }
    void drainNow();
    const timer = setInterval(() => { void drainNow(); }, RETRY_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void drainNow(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [online, hasPending, drainNow]);

  // The own-writes overlay: the queued positions and check-offs over whatever the server last answered. The
  // server's rows are kept (`base`): an entry that drops out offline (an undo) shows the server's value again
  // without a refetch.
  useEffect(() => {
    applyOverlay(coordsOverlay.current, coords.data, coords.dataUpdatedAt, (rows) => overlayCoordinates(rows, entries), samePositions,
      (next, at) => utils.course.controlCoordinates.setData(undefined, next, { updatedAt: at }));
    applyOverlay(listOverlay.current, list.data, list.dataUpdatedAt, (rows) => overlayChecks(rows, entries), sameChecks,
      (next, at) => utils.control.list.setData(undefined, next, { updatedAt: at }));
    for (const e of entries) {
      if (e.kind !== "mark") continue;
      const k = `${e.controlId}:${e.mark}`;
      ownMarkAt.current.set(k, Math.max(ownMarkAt.current.get(k) ?? 0, Date.parse(e.at)));
    }
    const app = appMarks.filter((e) => e.kind !== "mark" || Date.parse(e.at) > (ownMarkAt.current.get(`${e.controlId}:${e.mark}`) ?? 0));
    applyOverlay(marksOverlay.current, marks.data, marks.dataUpdatedAt, (d) => overlayMarkList(overlayMarkList(d, app), entries), sameMarks,
      (next, at) => utils.fieldMark.list.setData(undefined, next, { updatedAt: at }));
  }, [entries, appMarks, coords.data, coords.dataUpdatedAt, list.data, list.dataUpdatedAt, marks.data, marks.dataUpdatedAt, utils]);

  const after = useCallback(async (op: Promise<void>) => {
    await op;
    settledRef.current();
    void drainNow();
  }, [drainNow]);

  const resolve = useCallback((seq: number, keep: "mine" | "theirs") => after(resolveConflict(store, seq, keep)), [after]);
  const retryFailed = useCallback(
    () => after(Promise.all(entries.filter((e) => e.status === "failed").map((e) => retryEntry(store, e.seq!))).then(() => undefined)),
    [after, entries],
  );
  const discardFailed = useCallback(
    () => after(Promise.all(entries.filter((e) => e.status === "failed").map((e) => discardEntry(store, e.seq!))).then(() => undefined)),
    [after, entries],
  );

  return useMemo(() => ({ entries, counts, write, resolve, retryFailed, discardFailed }), [entries, counts, write, resolve, retryFailed, discardFailed]);
}
