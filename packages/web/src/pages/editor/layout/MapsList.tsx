/**
 * Layout mode's Maps list (docs/course-layout.md §2 "The Maps list"; K1): the
 * docked list of everything Layout can show — the courses with their other
 * sheets nested, *All controls*, the setter maps — and the only chooser of
 * what it shows. The model is `lib/editor/maps-list.ts`; this is its
 * `<nav>`: headed groups, nested lists, one button per entry, the shown one
 * `aria-current`. One entry is in the tab order (roving `tabindex`): the
 * arrow keys, Home and End move the focus, Enter / Space pick (the button's
 * own click), Tab leaves the list.
 *
 * The *Setter maps* group also holds what makes and sorts setter maps (K11,
 * §8 "In the Maps list"): two slots the page fills, one under the group's
 * heading and one under the shown entry. The list stays presentational: it
 * shows the group when it has entries or tools (`setterGroupListed`), and its arrow keys
 * act on an entry only, so a field in a slot keeps its own.
 */

import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { setterGroupListed, type SetterTools } from "../../../lib/editor/setter-maps";
import { MAPS_LIST_ID, flatEntries, mapsEntryLabel, mapsEntryTag, stepEntry, type MapsEntry, type MapsGroup } from "../../../lib/editor/maps-list";

const STEP: Record<string, "up" | "down" | "home" | "end"> = { ArrowUp: "up", ArrowDown: "down", Home: "home", End: "end" };

export function MapsList(p: {
  groups: readonly MapsGroup[];
  /** The shown entry's key; null with nothing shown or while a template is open. */
  shownKey: string | null;
  onPick: (entry: MapsEntry) => void;
  /**
   * The Setter maps group's parts (K11): `tools` (`setterToolsOf`; null: none, and the group is left out while it
   * has no entry) drawn by `header` under the group's heading, `controls` under the shown entry when that is one
   * of the group's (null: none).
   */
  setter?: { tools: SetterTools | null; header: ReactNode; controls: ReactNode; /** The setter maps' colours by sheet while the distribute view is on (K19b), else null. */ swatches?: ReadonlyMap<number, string> | null };
}) {
  const { t } = useTranslation("editor");
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const all = flatEntries(p.groups);
  // The one entry in the tab order: where the arrow keys last were, else the shown one, else the first.
  const tabKey = (focusKey !== null && all.some((e) => e.key === focusKey) ? focusKey : null) ?? p.shownKey ?? all[0]?.key ?? null;

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const to = STEP[e.key];
    if (!to || e.ctrlKey || e.metaKey || e.altKey) return;
    // An entry's keys only: a field or a button of the Setter maps group keeps its own arrows, Home and End.
    const on = (e.target as HTMLElement).closest<HTMLElement>("[data-key]");
    if (!on) return;
    const from = on.dataset.key ?? tabKey;
    const next = stepEntry(p.groups, from, to);
    e.preventDefault();
    e.stopPropagation();
    if (next === null) return;
    setFocusKey(next);
    buttons.current.get(next)?.focus();
  };

  const entry = (e: MapsEntry, nested: boolean) => {
    const current = e.key === p.shownKey;
    // The distribute view (K19b): a setter map's entry carries the colour its controls have on the map.
    const swatch = e.sheet !== null ? p.setter?.swatches?.get(e.sheet) ?? null : null;
    // An old class row (K14) and an old setter map of one course (K11) are named as such: they print and can be deleted, not changed.
    const kind = mapsEntryTag(e);
    const tag = kind === "noMap" ? t("mapsNoMap") : kind === "oldClass" ? t("mapsOldClass") : kind === "oldSetter" ? t("mapsOldSetter") : kind === "noLayout" ? t("mapsNoLayout") : null;
    return (
      <button
        type="button"
        ref={(el) => { if (el) buttons.current.set(e.key, el); else buttons.current.delete(e.key); }}
        data-testid="editor-maps-entry"
        data-key={e.key}
        data-kind={e.kind}
        data-sheet={e.sheet ?? ""}
        data-course={e.course ?? ""}
        data-frozen={e.frozen ? "true" : undefined}
        aria-current={current ? "true" : undefined}
        tabIndex={e.key === tabKey ? 0 : -1}
        onFocus={() => setFocusKey(e.key)}
        onClick={() => p.onPick(e)}
        className={`w-full flex items-baseline gap-1.5 text-left rounded px-2 py-1 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-purple-400 ${nested ? "pl-5" : ""} ${current ? "bg-purple-100 text-purple-800 font-medium" : "text-slate-700 hover:bg-slate-50"}`}
      >
        {swatch && <svg aria-hidden="true" data-testid="editor-maps-entry-swatch" data-colour={swatch} viewBox="0 0 10 10" className="shrink-0 self-center w-2.5 h-2.5"><circle cx="5" cy="5" r="5" fill={swatch} /></svg>}
        <span className="truncate min-w-0">{mapsEntryLabel(e, t)}</span>
        {tag && <span data-testid="editor-maps-entry-tag" className="shrink-0 text-[10px] font-normal text-slate-400">{tag}</span>}
      </button>
    );
  };

  return (
    <nav
      id={MAPS_LIST_ID}
      data-testid="editor-maps-list"
      data-maps-list=""
      aria-label={t("maps")}
      onKeyDown={onKeyDown}
      className="w-56 shrink-0 min-h-0 flex flex-col border-r border-slate-200 bg-white text-xs"
    >
      <div className="flex-1 min-h-0 overflow-y-auto py-1">
        {p.groups.filter((g) => g.id !== "setter" || setterGroupListed(g.entries.length, p.setter?.tools ?? null)).map((g) => (
          <section key={g.id} data-testid={`editor-maps-group-${g.id}`} className="px-1 pb-1.5">
            <h3 id={`${MAPS_LIST_ID}-${g.id}`} className="px-2 pt-1.5 pb-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400">{t(`mapsGroup_${g.id}`)}</h3>
            {g.id === "setter" && p.setter?.tools && p.setter.header}
            {/* No list without an entry (the Setter maps group before the first Generate): an empty one is announced as a list of nothing. */}
            {g.entries.length > 0 && <ul aria-labelledby={`${MAPS_LIST_ID}-${g.id}`}>
              {g.entries.map((e) => (
                <li key={e.key}>
                  {entry(e, false)}
                  {g.id === "setter" && e.key === p.shownKey && p.setter?.controls}
                  {e.children.length > 0 && (
                    <ul>
                      {e.children.map((c) => <li key={c.key}>{entry(c, true)}</li>)}
                    </ul>
                  )}
                </li>
              ))}
            </ul>}
          </section>
        ))}
      </div>
      <details data-testid="editor-maps-info" className="shrink-0 border-t border-slate-100 px-3 py-1.5 text-[11px] text-slate-500">
        <summary className="cursor-pointer select-none">{t("mapsInfo")}</summary>
        <p className="pt-1">{t("mapsInfoText")}</p>
      </details>
    </nav>
  );
}
