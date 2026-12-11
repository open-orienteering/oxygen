/**
 * Distributing controls between setter maps (docs/course-layout.md §8 "Distributing controls"; slice K, K19b,
 * K19c): the panel section of Layout mode's distribute view, before Paper while the view is on. One row per
 * setter map of the event (its colour on the map, its name, how many controls it holds) with **Move here**,
 * which sends the controls picked on the map to that map in one write (`layout.assignToSetters`, the page's
 * `onMove`) and one undo entry; and a line for the controls in no setter map. The button is always in place:
 * disabled, with the reason as its title, while nothing is picked or every picked control is in that map
 * already.
 *
 * K19c: the row's name is a button that emphasises that map's controls on the map (drawing only); a row whose
 * map has a control outside its frame says so and offers **Recalculate**, which asks by a second click (the
 * refit has no undo and the map is not the one on the screen); under the rows a line says what the last move
 * did. A reader sees the rows, the emphasis and the lines, without *Move here* and *Recalculate*.
 */

import { useEffect, useRef, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { InspectorSection } from "../Inspector";
import { UNASSIGNED_COLOUR, moveHereOf, recalculateClick, type SetterView } from "../../../lib/editor/setter-maps";

/** A held key does not press the button again (the setter tools' rule). */
const once = (e: KeyboardEvent<HTMLButtonElement>) => { if (e.repeat && (e.key === "Enter" || e.key === " ")) e.preventDefault(); };

export function DistributeSection(p: {
  view: SetterView;
  /** The controls picked on the map (public ids), in the order picked. */
  selected: readonly number[];
  canEdit: boolean;
  /** A write is in flight, the template gallery is open or a share holds the page: nothing is sent. */
  held: boolean;
  onMove: (sheet: number) => void;
  /** The setter map emphasised on the map (its seq), and a click on a row's name: that one, or none when it is the one. */
  emphasised: number | null;
  onEmphasise: (sheet: number) => void;
  /** The row whose *Recalculate* was clicked once; `again`: the click is the second of a double-click. */
  recalcArmed: number | null;
  onRecalculate: (sheet: number, again: boolean) => void;
  /** What the last *Move here* did, as the server answered it; null: no line. */
  result: { sheet: number; moved: number; skipped: number } | null;
}) {
  const { t } = useTranslation("editor");
  const { view, selected } = p;
  // After a *Recalculate* sent from a row, its line and button go: the focus the button held goes to the row's
  // name when it would otherwise be nowhere. Only for the click that sent, and only once the write is through.
  const names = useRef(new Map<number, HTMLButtonElement>());
  const sent = useRef<number | null>(null);
  useEffect(() => {
    const seq = sent.current;
    if (seq === null || p.held) return;
    sent.current = null;
    const row = view.sheets.find((s) => s.seq === seq);
    const active = document.activeElement;
    if (row && row.outside === 0 && (!active || active === document.body)) names.current.get(seq)?.focus();
  }, [view, p.held]);
  const resultSheet = p.result ? view.sheets.find((s) => s.seq === p.result!.sheet) ?? null : null;
  return (
    <InspectorSection title={t("layoutDistribute")} testId="editor-layout-distribute" aside={selected.length > 0 ? t("layoutDistributeSelected", { count: selected.length }) : undefined}
      info={<><p>{t("layoutDistributeInfo")}</p><p>{t("layoutDistributeInfoWindows")}</p></>}>
      <div className="px-2.5 pb-2 space-y-1" data-testid="editor-layout-distribute-rows" data-selected={selected.join(",")} data-count={selected.length}>
        <ul className="space-y-1">
          {view.sheets.map((s) => {
            const plan = moveHereOf(view, selected, s.seq);
            const blocked = "blocked" in plan ? plan.blocked : null;
            const title = blocked === "none" ? t("layoutDistributeMoveNone") : blocked === "allHere" ? t("layoutDistributeMoveAllHere") : t("layoutDistributeMoveTitle", { count: "controls" in plan ? plan.controls.length : 0, n: s.index });
            return (
              <li key={s.seq} data-testid="editor-layout-distribute-row" data-sheet={s.seq} data-setter={s.index} data-count={s.controls.length} data-outside={s.outside} className="text-[11px]">
                <div className="flex items-center gap-2">
                <svg aria-hidden="true" data-testid="editor-layout-distribute-swatch" data-colour={s.colour} viewBox="0 0 12 12" className="shrink-0 w-3 h-3"><circle cx="6" cy="6" r="5" fill={s.colour} /></svg>
                <button type="button" data-testid="editor-layout-distribute-name" aria-pressed={p.emphasised === s.seq} title={t("layoutDistributeNameTitle")}
                  ref={(el) => { if (el) names.current.set(s.seq, el); else names.current.delete(s.seq); }}
                  onClick={() => p.onEmphasise(s.seq)}
                  className={`min-w-0 flex-1 truncate text-left font-medium cursor-pointer rounded px-1 -mx-1 ${p.emphasised === s.seq ? "bg-slate-200 text-slate-900" : "text-slate-700 hover:bg-slate-50"}`}>
                  {s.name}
                </button>
                <span className="shrink-0 tabular-nums text-slate-500">{s.controls.length}</span>
                {p.canEdit && (
                  <button type="button" data-testid="editor-layout-distribute-assign" disabled={p.held || blocked !== null} title={title}
                    onKeyDown={once} onClick={() => p.onMove(s.seq)}
                    className="shrink-0 px-2 py-0.5 rounded border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-40 disabled:cursor-default">
                    {t("layoutDistributeMove")}
                  </button>
                )}
                </div>
                {s.outside > 0 && (
                  <div data-testid="editor-layout-distribute-outside" data-count={s.outside} className="mt-0.5 pl-5 flex items-center gap-2 text-amber-700">
                    <span className="min-w-0 flex-1">{t("layoutDistributeOutside", { count: s.outside })}</span>
                    {p.canEdit && (
                      // Armed, the button keeps its box: both texts are laid out in the same cell.
                      <button type="button" data-testid="editor-layout-distribute-recalculate" data-armed={p.recalcArmed === s.seq ? "true" : "false"} disabled={p.held}
                        title={t("layoutDistributeRecalculateTitle")}
                        onKeyDown={once} onClick={(e) => { if (recalculateClick(p.recalcArmed, s.seq, e.detail > 1) === "send") sent.current = s.seq; p.onRecalculate(s.seq, e.detail > 1); }}
                        className={`shrink-0 px-2 py-0.5 rounded border cursor-pointer disabled:opacity-40 disabled:cursor-default ${p.recalcArmed === s.seq ? "border-amber-500 bg-amber-50 text-amber-800" : "border-slate-300 text-slate-700 hover:bg-slate-50"}`}>
                        <span className="grid">
                          <span className={`col-start-1 row-start-1 ${p.recalcArmed === s.seq ? "invisible" : ""}`} aria-hidden={p.recalcArmed === s.seq}>{t("layoutRecalculate")}</span>
                          <span className={`col-start-1 row-start-1 ${p.recalcArmed === s.seq ? "" : "invisible"}`} aria-hidden={p.recalcArmed !== s.seq}>{t("layoutDistributeRecalculateConfirm")}</span>
                        </span>
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {view.unassigned.length > 0 && (
          <p data-testid="editor-layout-distribute-unassigned" data-count={view.unassigned.length} className="flex items-center gap-2 text-[11px] text-slate-600">
            <svg aria-hidden="true" viewBox="0 0 12 12" className="shrink-0 w-3 h-3"><circle cx="6" cy="6" r="5" fill="none" stroke={UNASSIGNED_COLOUR} strokeWidth="1.5" strokeDasharray="3 2" /></svg>
            <span className="min-w-0 flex-1">{t("layoutDistributeUnassigned")}</span>
            <span className="shrink-0 tabular-nums text-slate-500">{view.unassigned.length}</span>
          </p>
        )}
        {p.result && (
          <p role="status" data-testid="editor-layout-distribute-result" data-sheet={p.result.sheet} data-moved={p.result.moved} data-skipped={p.result.skipped} className="text-[11px] text-slate-500">
            {p.result.moved > 0 && t("layoutDistributeResult", { count: p.result.moved, name: resultSheet?.name ?? "" })}
            {p.result.moved > 0 && p.result.skipped > 0 && " "}
            {p.result.skipped > 0 && t("layoutDistributeResultSkipped", { count: p.result.skipped })}
          </p>
        )}
      </div>
    </InspectorSection>
  );
}
