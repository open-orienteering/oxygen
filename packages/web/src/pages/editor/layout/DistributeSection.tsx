/**
 * Distributing controls between setter maps (docs/course-layout.md §8 "Distributing controls"; slice K, K19b):
 * the panel section of Layout mode's distribute view, first in the panel while the view is on. One row per
 * setter map of the event (its colour on the map, its setter number, how many controls it holds) with **Move
 * here**, which sends the controls picked on the map to that map in one write (`layout.assignToSetters`, the
 * page's `onMove`) and one undo entry; and a line for the controls in no setter map. The button is always in
 * place: disabled, with the reason as its title, while nothing is picked or every picked control is in that
 * map already. A reader sees the rows without buttons.
 */

import type { KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { InspectorSection } from "../Inspector";
import { UNASSIGNED_COLOUR, moveHereOf, type SetterView } from "../../../lib/editor/setter-maps";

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
}) {
  const { t } = useTranslation("editor");
  const { view, selected } = p;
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
              <li key={s.seq} data-testid="editor-layout-distribute-row" data-sheet={s.seq} data-setter={s.index} data-count={s.controls.length} className="flex items-center gap-2 text-[11px]">
                <svg aria-hidden="true" data-testid="editor-layout-distribute-swatch" data-colour={s.colour} viewBox="0 0 12 12" className="shrink-0 w-3 h-3"><circle cx="6" cy="6" r="5" fill={s.colour} /></svg>
                <span className="min-w-0 flex-1 truncate font-medium text-slate-700">{s.name}</span>
                <span className="shrink-0 tabular-nums text-slate-500">{s.controls.length}</span>
                {p.canEdit && (
                  <button type="button" data-testid="editor-layout-distribute-assign" disabled={p.held || blocked !== null} title={title}
                    onKeyDown={once} onClick={() => p.onMove(s.seq)}
                    className="shrink-0 px-2 py-0.5 rounded border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-40 disabled:cursor-default">
                    {t("layoutDistributeMove")}
                  </button>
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
      </div>
    </InspectorSection>
  );
}
