/**
 * The inspector (docs/course-editor.md §2; 08 §5.2): collapsible sections
 * — the mode's own (Course mode: course and sequence, selection), the club
 * inventory and the Checks (§8). It floats in `MapPanel`'s
 * in-map strip so it stays visible in fullscreen; in Layout mode it is
 * docked in the panel at the canvas's right (K3).
 */

import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { buildInventoryView } from "../../lib/course-editor";
import type { EditorCheck } from "../../lib/editor/checks";

/**
 * `info` (K3, docs/course-layout.md §2 "The rail and the panel"): the section's explanation, behind a button of its
 * own beside the title, closed until asked for and not remembered. The button opens a collapsed section with it.
 * `whole` (K10b): a short section that is never squeezed by a long one under it (the edit session above the gallery):
 * it keeps its height and the others share what is left.
 */
export function InspectorSection({ title, testId, defaultOpen = true, children, aside, info, whole = false }: {
  title: string; testId: string; defaultOpen?: boolean; children: ReactNode; aside?: ReactNode; info?: ReactNode; whole?: boolean;
}) {
  const { t } = useTranslation("editor");
  const [open, setOpen] = useState(defaultOpen);
  const [about, setAbout] = useState(false);
  const infoId = useId();
  const told = open && about;
  return (
    <section data-testid={testId} data-open={open ? "true" : "false"} className={`border-b border-slate-100 last:border-b-0 flex flex-col ${whole ? "shrink-0" : "min-h-0"}`}>
      <div className="shrink-0 flex items-stretch">
        <button type="button" onClick={() => setOpen((v) => !v)} data-testid={`${testId}-toggle`}
          className="min-w-0 flex-1 flex items-center gap-2 px-2.5 py-1.5 text-left text-slate-600 hover:bg-slate-50 cursor-pointer">
          <span className="text-slate-400">{open ? "▾" : "▸"}</span>
          <span className="font-medium">{title}</span>
          {aside && <span className="ml-auto truncate max-w-[8rem] text-slate-400">{aside}</span>}
        </button>
        {info && (
          <button type="button" data-testid={`${testId}-info`} aria-expanded={told} aria-controls={infoId}
            aria-label={t("layoutSectionInfo", { section: title })} title={t("layoutSectionInfo", { section: title })}
            onClick={() => { if (told) setAbout(false); else { setAbout(true); setOpen(true); } }}
            className={`shrink-0 px-2 flex items-center cursor-pointer hover:bg-slate-50 ${told ? "text-purple-700" : "text-slate-400 hover:text-slate-600"}`}>
            <svg viewBox="0 0 16 16" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
              <circle cx="8" cy="8" r="6.3" />
              <path d="M8 7.2v4" strokeLinecap="round" />
              <circle cx="8" cy="4.9" r="0.5" fill="currentColor" />
            </svg>
          </button>
        )}
      </div>
      {/* A squeezed section scrolls its own content: overflow left visible painted it under the next
          section's header and swallowed clicks there (F28, `docs/course-editor.md` §2). */}
      {open && (
        <div className="min-h-0 flex flex-col overflow-y-auto">
          {told && <div id={infoId} data-testid={`${testId}-info-text`} className="px-2.5 pb-1.5 space-y-1 text-[11px] text-slate-500">{info}</div>}
          {children}
        </div>
      )}
    </section>
  );
}

/**
 * `docked` (Layout mode, docs/course-layout.md §2, K3): the inspector is the body of a panel docked beside the
 * canvas — no card of its own, it fills the panel and scrolls there. Otherwise it floats in the in-map strip.
 */
export function Inspector({ children, docked = false }: { children: ReactNode; docked?: boolean }) {
  return (
    <div data-testid="editor-inspector" data-docked={docked ? "true" : undefined}
      className={docked
        ? "text-xs w-full min-h-0 flex-1 flex flex-col overflow-y-auto"
        : "pointer-events-auto bg-white/95 backdrop-blur-sm border border-slate-200 rounded-lg shadow-sm text-xs w-64 min-h-0 max-h-full flex flex-col overflow-y-auto"}>
      {children}
    </div>
  );
}

type Inventory = ReturnType<typeof buildInventoryView>;

export function InventorySection({ inventory, activeSeriesId, onSeries }: {
  inventory: Inventory; activeSeriesId: string | null; onSeries: (id: string | null) => void;
}) {
  const { t } = useTranslation("courses");
  if (inventory.length === 0) return null;
  const active = inventory.find((s) => s.seriesId === activeSeriesId);
  return (
    <InspectorSection title={t("editor.inventory")} testId="editor-inventory-panel" defaultOpen={false} aside={active?.seriesName ?? t("editor.allocAuto")}>
      <div className="max-h-56 overflow-y-auto px-2.5 pb-2 space-y-2">
        <label className="block text-[11px] text-slate-500">
          {t("editor.allocFrom")}
          <select data-testid="editor-alloc-series" value={activeSeriesId ?? ""} onChange={(e) => onSeries(e.target.value || null)}
            className="mt-0.5 w-full px-1.5 py-1 border border-slate-200 rounded-md bg-white text-xs">
            <option value="">{t("editor.allocAuto")}</option>
            {inventory.map((s) => <option key={s.seriesId} value={s.seriesId}>{s.seriesName}</option>)}
          </select>
        </label>
        {inventory.map((series) => {
          const free = series.codes.filter((c) => !c.used).length;
          return (
            <div key={series.seriesId} className={series.seriesId === activeSeriesId ? "rounded-md bg-purple-50/70 -mx-1 px-1 py-0.5" : undefined}>
              <div className="flex items-center gap-1 text-[11px] text-slate-600">
                <span className="font-medium truncate">{series.seriesName}</span>
                {series.borrowed && <span className="rounded bg-amber-100 text-amber-800 px-1">{t("editor.borrowed")}</span>}
                <span className="ml-auto text-slate-400">{t("editor.inventoryFree", { free, total: series.codes.length })}</span>
              </div>
              <div className="flex flex-wrap gap-1 mt-1">
                {series.codes.map((code) => (
                  <span key={`${series.seriesId}-${code.code}`} data-testid={`editor-inventory-code-${code.code}`} data-used={code.used ? "true" : "false"}
                    className={`inline-flex items-center gap-0.5 rounded px-1 py-0.5 border ${code.used ? "bg-slate-200 border-slate-200 text-slate-500 line-through" : "bg-white border-slate-300 text-slate-700"}`}>
                    {code.code}
                    {code.type === "srr" && <span className="text-[8px] font-semibold text-amber-700">{t("editor.srrBadge")}</span>}
                  </span>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </InspectorSection>
  );
}

/**
 * The advisory checks (docs/course-editor.md §8): one row per finding; a
 * click locates it (selects its first site, centres the view). Collapsed
 * by default, like the inventory: open, it would squeeze the selection
 * section; the count stands beside the title.
 */
export function ChecksSection({ checks, onLocate }: { checks: readonly EditorCheck[]; onLocate: (c: EditorCheck) => void }) {
  const { t } = useTranslation("editor");
  const some = checks.length > 0;
  return (
    <InspectorSection title={t("checks")} testId="editor-checks" defaultOpen={false}
      aside={some ? <span data-testid="editor-checks-count" className="text-amber-700 font-medium">{checks.length}</span> : undefined}>
      {some ? (
        <ul className="max-h-56 overflow-y-auto px-1.5 pb-1.5">
          {checks.map((c, i) => (
            <li key={`${c.code}-${c.siteIds.join("-")}-${c.leg?.index ?? ""}-${i}`}>
              <button type="button" data-testid="editor-check-row" data-code={c.code} data-sites={c.siteIds.join(",")} onClick={() => onLocate(c)}
                className="w-full flex items-start gap-1.5 text-left px-1 py-1 rounded hover:bg-amber-50 cursor-pointer text-slate-700">
                <span className="text-amber-600 shrink-0">⚠</span>
                <span>{t(`check_${c.code}`, (c.params ?? {}) as Record<string, string | number>)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p data-testid="editor-checks-none" className="px-2.5 pb-2 text-slate-400">{t("checksNone")}</p>
      )}
    </InspectorSection>
  );
}
