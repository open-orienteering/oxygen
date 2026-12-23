import { useState } from "react";
import { useTranslation } from "react-i18next";
import { trpc } from "../lib/trpc";

/**
 * Says in every open tab that the event has gone back to a restore point
 * (docs/system/restore-points.md §6), since what was on the page is replaced.
 * It reads what `useExternalChanges` polls. Keyed by event.
 */
export function RestoredBanner() {
  const { t } = useTranslation("event");
  const { data, isFetchedAfterMount } = trpc.competition.counterState.useQuery(undefined, { enabled: false });
  // An answer kept from an earlier visit is no baseline: what happened since then was never on this page.
  const restored = data === undefined || !isFetchedAfterMount ? null : Number(data.restored) || 0;
  const [seen, setSeen] = useState<number | null>(null);
  if (seen === null && restored !== null) setSeen(restored);
  if (seen === null || restored === null || restored <= seen) return null;

  return (
    <div role="status" data-testid="restored-banner" className="flex items-center justify-center gap-3 border-b border-blue-200 bg-blue-50 px-4 py-2 text-sm text-blue-900">
      {t("restoredBanner")}
      <button type="button" onClick={() => setSeen(restored)} className="rounded border border-blue-300 px-2 py-0.5 text-xs hover:bg-blue-100 cursor-pointer">
        {t("restoredBannerClose")}
      </button>
    </div>
  );
}
