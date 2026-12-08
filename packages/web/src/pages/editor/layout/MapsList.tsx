/**
 * Layout mode's Maps list (docs/course-layout.md §2 "The Maps list"; K1): the
 * docked list of everything Layout can show — the courses with their other
 * sheets nested, *All controls*, the setter maps — and the only chooser of
 * what it shows. The model is `lib/editor/maps-list.ts`; this is its
 * `<nav>`: headed groups, nested lists, one button per entry, the shown one
 * `aria-current`. One entry is in the tab order (roving `tabindex`): the
 * arrow keys, Home and End move the focus, Enter / Space pick (the button's
 * own click), Tab leaves the list.
 */

import { useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { flatEntries, stepEntry, type MapsEntry, type MapsGroup } from "../../../lib/editor/maps-list";

/** The preference that shows the list (`localStorage`, JSON boolean, open by default; never in the URL). */
export const MAPS_LIST_KEY = "oxygen.editor.mapsList";

/** The list's DOM id (`aria-controls` of the top bar's Maps toggle). */
export const MAPS_LIST_ID = "editor-maps-list";

type T = ReturnType<typeof useTranslation<"editor">>["t"];

/** An entry's name, as the list and the top bar read it: the course's or the stored one; the list's own words for the event's maps. */
export function mapsEntryLabel(entry: MapsEntry, t: T): string {
  if (entry.label !== null) return entry.label;
  if (entry.kind === "setter" && entry.setterIndex !== null) return t("mapsSetter", { n: entry.setterIndex });
  return t("viewAll");
}

const STEP: Record<string, "up" | "down" | "home" | "end"> = { ArrowUp: "up", ArrowDown: "down", Home: "home", End: "end" };

export function MapsList(p: {
  groups: readonly MapsGroup[];
  /** The shown entry's key; null with nothing shown or while a template is open. */
  shownKey: string | null;
  onPick: (entry: MapsEntry) => void;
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
    const from = (e.target as HTMLElement).closest<HTMLElement>("[data-key]")?.dataset.key ?? tabKey;
    const next = stepEntry(p.groups, from, to);
    e.preventDefault();
    e.stopPropagation();
    if (next === null) return;
    setFocusKey(next);
    buttons.current.get(next)?.focus();
  };

  const entry = (e: MapsEntry, nested: boolean) => {
    const current = e.key === p.shownKey;
    const tag = e.sheet === null ? t("mapsNoMap") : e.noLayout ? t("mapsNoLayout") : null;
    return (
      <button
        type="button"
        ref={(el) => { if (el) buttons.current.set(e.key, el); else buttons.current.delete(e.key); }}
        data-testid="editor-maps-entry"
        data-key={e.key}
        data-kind={e.kind}
        data-sheet={e.sheet ?? ""}
        data-course={e.course ?? ""}
        aria-current={current ? "true" : undefined}
        tabIndex={e.key === tabKey ? 0 : -1}
        onFocus={() => setFocusKey(e.key)}
        onClick={() => p.onPick(e)}
        className={`w-full flex items-baseline gap-1.5 text-left rounded px-2 py-1 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-purple-400 ${nested ? "pl-5" : ""} ${current ? "bg-purple-100 text-purple-800 font-medium" : "text-slate-700 hover:bg-slate-50"}`}
      >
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
        {p.groups.map((g) => (
          <section key={g.id} data-testid={`editor-maps-group-${g.id}`} className="px-1 pb-1.5">
            <h3 id={`${MAPS_LIST_ID}-${g.id}`} className="px-2 pt-1.5 pb-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400">{t(`mapsGroup_${g.id}`)}</h3>
            <ul aria-labelledby={`${MAPS_LIST_ID}-${g.id}`}>
              {g.entries.map((e) => (
                <li key={e.key}>
                  {entry(e, false)}
                  {e.children.length > 0 && (
                    <ul>
                      {e.children.map((c) => <li key={c.key}>{entry(c, true)}</li>)}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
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
