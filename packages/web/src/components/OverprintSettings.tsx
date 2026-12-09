/**
 * The event's overprint sizes (slice K, K13; docs/course-layout.md §10 "Where it is set"): one setting for every
 * map of the event, in the event's settings (Q19), closed until opened. Three values in per cent of the IOF
 * size for the map's scale (100 = IOF): the circle (start, control and finish), the line width, the number.
 * Shown with `courses.view`, changed with `courses.edit` (`course.setOverprint`, cloud-owned: on a venue box
 * without its cloud the save is refused and nothing changes). A map that keeps sizes of its own (an older
 * template's) is not changed by it; Layout mode says so on that map.
 */
import { useEffect, useId, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { EventOverprint } from "@oxygen/shared";
import { trpc } from "../lib/trpc";
import { MAP_PRINT_ANCHOR, OVERPRINT_KEYS as KEYS, OVERPRINT_MAX_PCT, OVERPRINT_MIN_PCT, overprintOfFields, overprintPct, type OverprintKey as Key } from "../lib/overprint-settings";
import { useCapabilities } from "../context/CapabilitiesContext";

const fieldsOf = (o: EventOverprint): Record<Key, string> => ({ circle: String(overprintPct(o.circle)), line: String(overprintPct(o.line)), number: String(overprintPct(o.number)) });

export function OverprintSettings() {
  const { t } = useTranslation("event");
  const { has, loaded } = useCapabilities();
  const canView = loaded && (has("courses.view") || has("courses.edit"));
  const canEdit = loaded && has("courses.edit");
  const utils = trpc.useUtils();
  const query = trpc.course.getOverprint.useQuery(undefined, { enabled: canView });
  const stored = query.data?.overprint;
  const { hash } = useLocation();
  const linked = hash === `#${MAP_PRINT_ANCHOR}`;
  const [open, setOpen] = useState(linked);
  const [told, setTold] = useState(false);
  const [fields, setFields] = useState<Record<Key, string> | null>(null);
  const bodyId = useId();
  const infoId = useId();
  // A link from Layout mode opens the section and brings it into view, once it is there.
  const scrolled = useRef(false);
  const ready = query.data !== undefined;
  useEffect(() => {
    if (!linked || !ready || scrolled.current) return;
    scrolled.current = true;
    setOpen(true);
    document.getElementById(MAP_PRINT_ANCHOR)?.scrollIntoView({ block: "start" });
  }, [linked, ready]);
  const save = trpc.course.setOverprint.useMutation({
    onSuccess: async (r) => {
      utils.course.getOverprint.setData(undefined, { overprint: r.overprint });
      setFields(null);
      // Every reader of the sizes: the map canvases, Layout mode's pages and its Maps list.
      await Promise.all([utils.course.getOverprint.invalidate(), utils.courseMap.resolveSheet.invalidate(), utils.courseMap.list.invalidate()]);
    },
  });
  if (!canView || !stored) return null;

  const shown = fields ?? fieldsOf(stored);
  const value = overprintOfFields(shown);
  const dirty = fields !== null && JSON.stringify(value) !== JSON.stringify(stored);
  const atIof = Object.keys(stored).length === 0;
  const summary = atIof ? t("overprintIof") : KEYS.filter((k) => stored[k] !== undefined).map((k) => `${t(`overprint_${k}`)} ${overprintPct(stored[k])} %`).join(" · ");
  const label: Record<Key, string> = { circle: t("overprint_circle"), line: t("overprint_line"), number: t("overprint_number") };

  return (
    <div id={MAP_PRINT_ANCHOR} data-testid="event-map-print">
      <h2 className="text-sm font-semibold text-slate-500 uppercase tracking-wider mb-3">{t("mapPrint")}</h2>
      <div className="bg-white rounded-xl border border-slate-200 p-5">
        <div className="flex items-center gap-2">
          <button type="button" data-testid="event-overprint-toggle" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((v) => !v)}
            className="flex-1 min-w-0 flex items-baseline gap-3 text-left cursor-pointer">
            <span className="text-sm font-medium text-slate-700">{t("overprintSizes")}</span>
            <span data-testid="event-overprint-summary" className="text-sm text-slate-500 truncate">{summary}</span>
          </button>
          <button type="button" data-testid="event-overprint-info" aria-expanded={told} aria-controls={infoId} aria-label={t("overprintInfoLabel")} title={t("overprintInfoLabel")}
            onClick={() => setTold((v) => !v)} className="shrink-0 w-6 h-6 rounded-full text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer flex items-center justify-center">
            <svg viewBox="0 0 16 16" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
              <circle cx="8" cy="8" r="6.5" /><path d="M8 7.2v4" strokeLinecap="round" /><circle cx="8" cy="4.9" r="0.5" fill="currentColor" stroke="none" />
            </svg>
          </button>
        </div>
        {told && <p id={infoId} data-testid="event-overprint-info-text" className="mt-2 text-sm text-slate-500 max-w-prose">{t("overprintInfo")}</p>}
        {open && (
          <div id={bodyId} data-testid="event-overprint" className="mt-4 max-w-md space-y-3">
            <div className="grid grid-cols-3 gap-3">
              {KEYS.map((key) => (
                <label key={key} className="block text-sm text-slate-700">
                  <span className="block mb-1">{label[key]}</span>
                  <span className="flex items-center gap-1">
                    <input type="number" inputMode="decimal" data-testid={`event-overprint-${key}`} min={OVERPRINT_MIN_PCT} max={OVERPRINT_MAX_PCT} step={5}
                      value={shown[key]} disabled={!canEdit || save.isPending}
                      onChange={(e) => setFields({ ...shown, [key]: e.target.value })}
                      className="w-full px-2 py-1.5 border border-slate-300 rounded-lg text-sm disabled:bg-slate-50 disabled:text-slate-500" />
                    <span className="text-slate-500">%</span>
                  </span>
                </label>
              ))}
            </div>
            {canEdit && (
              <div className="flex items-center gap-3">
                <button type="button" data-testid="event-overprint-save" disabled={!dirty || value === null || save.isPending}
                  onClick={() => { if (value) save.mutate({ overprint: value }); }}
                  className="px-3 py-1.5 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 disabled:opacity-50 cursor-pointer disabled:cursor-default">
                  {t("overprintSave")}
                </button>
                <button type="button" data-testid="event-overprint-reset" disabled={(atIof && !dirty) || save.isPending}
                  onClick={() => { if (atIof) setFields(null); else save.mutate({ overprint: {} }); }}
                  className="text-sm text-blue-700 hover:underline disabled:opacity-50 cursor-pointer disabled:cursor-default">
                  {t("overprintReset")}
                </button>
              </div>
            )}
            {fields !== null && value === null && (
              <p data-testid="event-overprint-invalid" className="text-xs text-red-600">{t("overprintInvalid", { min: OVERPRINT_MIN_PCT, max: OVERPRINT_MAX_PCT })}</p>
            )}
            {save.error && <p role="alert" data-testid="event-overprint-error" className="text-xs text-red-600">{save.error.message}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
