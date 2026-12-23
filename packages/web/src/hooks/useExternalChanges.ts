import { useEffect, useRef } from "react";
import { trpc } from "../lib/trpc";
import { usePageVisible } from "./usePageVisible";
import { usePerformanceSensitive } from "../lib/performance-mode";
import { useExternalHeld } from "../lib/external-hold";
import { follow, type CounterState } from "../lib/external-changes";

const POLL_INTERVAL_MS = 5_000;

/**
 * Poll the per-event counter to detect external writes (another tab, another
 * person, Claude, other Oxygen nodes) and invalidate the corresponding TanStack
 * Query caches (`lib/external-changes.ts`) so the UI stays fresh without manual
 * refresh. While an edit is under way (`lib/external-hold.ts`) nothing is
 * invalidated; what moved meanwhile is applied once when it ends.
 *
 * @param enabled - Only poll when a competition is selected (default: true)
 */
export function useExternalChanges(enabled = true) {
  const utils = trpc.useUtils();
  const prevCounters = useRef<CounterState | null>(null);
  const visible = usePageVisible();
  const performanceSensitive = usePerformanceSensitive();
  const held = useExternalHeld();
  const active = enabled && visible && !performanceSensitive;

  const { data, refetch } = trpc.competition.counterState.useQuery(undefined, {
    enabled,
    refetchInterval: active ? POLL_INTERVAL_MS : false,
    refetchIntervalInBackground: false,
    staleTime: 0,
  });

  // Catch up immediately whenever polling resumes (tab becomes visible
  // again, performance-sensitive page unmounts, ...) so we don't wait up
  // to POLL_INTERVAL_MS to detect anything that changed while paused.
  useEffect(() => {
    if (active) {
      refetch();
    }
  }, [active, refetch]);

  useEffect(() => {
    if (!data) return;
    prevCounters.current = follow(prevCounters.current, data, held, (target) => {
      const [router, procedure] = target.split(".");
      const reads = (utils as unknown as Record<string, Record<string, unknown> | undefined>)[router];
      const node = (procedure === undefined ? reads : reads?.[procedure]) as { invalidate?: () => unknown } | undefined;
      void node?.invalidate?.();
    });
  }, [data, held, utils]);
}
