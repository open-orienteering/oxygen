/**
 * The print options at the top of an export menu (slice M, row M5a;
 * docs/course-print.md §6.3, docs/course-layout.md §7): the event's print
 * quality (Draft / High / Original, `events.print_quality`, M2b) and the
 * surface's *Flatten transparency* tick (`flatten=1` on its `maps.pdf`
 * exports, M4). The quality is stored for the event, so every device and
 * the venue box print it; without `courses.edit` it shows read-only. The
 * tick lives in the page's state only and starts off (the user's answer
 * 2026-12-15, Q5: per export, off by default).
 */

import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { PrintQuality } from "@oxygen/shared/print";
import { trpc } from "../lib/trpc";
import { PRINT_QUALITIES } from "../lib/editor/export-menu";


const LABEL = { draft: "printQualityDraft", high: "printQualityHigh", original: "printQualityOriginal" } as const satisfies Record<PrintQuality, string>;

export function PrintExportSettings({ ns, testIdPrefix, canEdit, flatten, onFlattenChange, onError }: {
  /** The surface's namespace: both carry the same keys. */
  ns: "editor" | "courses";
  /** `editor-export` or `course-export`: the controls' test ids. */
  testIdPrefix: string;
  /** `courses.edit`: may change the event's quality. */
  canEdit: boolean;
  flatten: boolean;
  onFlattenChange: (flatten: boolean) => void;
  /** A failed save, on the surface's error line. */
  onError: (message: string) => void;
}) {
  const { t } = useTranslation(ns);
  const utils = trpc.useUtils();
  const quality = trpc.course.getPrintQuality.useQuery(undefined, { staleTime: 30_000 });
  /** The pick shown at once while it saves (a controlled radio otherwise snaps back until the answer). */
  const [picked, setPicked] = useState<PrintQuality | null>(null);
  const save = trpc.course.setPrintQuality.useMutation({
    // Offline the pick fails on the error line at once, never waits to be sent later (CompetitionShell's note).
    networkMode: "always",
    onSuccess: (_data, input) => utils.course.getPrintQuality.setData(undefined, { quality: input.quality }),
    onError: (err) => onError(err.message),
    onSettled: () => {
      setPicked(null);
      void utils.course.getPrintQuality.invalidate();
    },
  });
  const current = picked ?? quality.data?.quality;

  return (
    <div role="group" aria-label={t("printQuality")} className="border-b border-slate-100 px-3 py-2 text-xs text-slate-700" data-testid={`${testIdPrefix}-settings`}>
      <div role="radiogroup" aria-label={t("printQuality")} className="flex items-center gap-2" title={t("printQualityHint")}>
        <span className="text-slate-500">{t("printQuality")}</span>
        {PRINT_QUALITIES.map((q) => (
          <label key={q} className={`inline-flex items-center gap-1 ${canEdit ? "cursor-pointer" : "cursor-default opacity-70"}`}>
            <input
              type="radio"
              name={`${testIdPrefix}-quality`}
              data-testid={`${testIdPrefix}-quality-${q}`}
              checked={current === q}
              disabled={!canEdit || quality.isLoading || save.isPending}
              onChange={() => {
                setPicked(q);
                save.mutate({ quality: q });
              }}
            />
            {t(LABEL[q])}
          </label>
        ))}
      </div>
      <label className="mt-1.5 flex items-center gap-1.5 cursor-pointer" title={t("printFlattenHint")}>
        <input type="checkbox" data-testid={`${testIdPrefix}-flatten`} checked={flatten} onChange={(e) => onFlattenChange(e.target.checked)} />
        {t("printFlatten")}
      </label>
    </div>
  );
}
