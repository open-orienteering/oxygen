/**
 * Setter maps in Layout mode's Maps list (docs/course-layout.md §8 "In the
 * Maps list"; research 08 §4.6 "Setter maps", 11-layout-model §2; F10, K11).
 * Setter maps are the event's only, so nothing here names a course and both
 * parts work whatever map is shown:
 *
 * - `SetterHeader`, under the *Setter maps* group's heading: a number of
 *   setters and *Generate* / *Regenerate* (`layout.setterMaps`; regenerating
 *   replaces the event's setter maps after a confirm) — not an undo entry,
 *   as a sheet's create / delete — and a warning when controls of the event
 *   are in no setter map (added after generation, CRS-002) with **Add to
 *   nearest setter map** (`layout.adoptToSetters`; not an undo entry
 *   either); and **Distribute controls** (K19b), which shows All controls
 *   with every control in its setter map's colour (`DistributeSection`);
 * - `SetterControls`, under the shown setter map's entry: its controls in
 *   code order behind one disclosure, each with **Move to next setter**
 *   (`layout.moveToSetter`, the next sheet in setter order, the last's next
 *   the first): one undo entry, undo moves it back; the windows stay until
 *   *Recalculate* (`SheetActions`).
 *
 * Until K11 these were a sixth section of the panel whose scope followed the
 * shown map. An old setter map of one course is none of the event's: it is
 * not counted, not replaced and offers no controls.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { displayCode } from "@oxygen/shared";
import { trpc } from "../../../lib/trpc";
import type { EditorWrites } from "../../../lib/editor/write-client";
import { nextSetterSheet, setterSheetsOf, type SetterSheetRow, type SetterTools } from "../../../lib/editor/setter-maps";
import type { LayoutTarget } from "./bindings";
import { useRefresh, type Record_, type Run } from "./refresh";

/**
 * A held Enter or Space presses a button once: its repeats would send the write again (Generate past its
 * question, a second Add). Other keys repeat as they do: a held Tab walks on.
 */
const once = (e: KeyboardEvent<HTMLButtonElement>) => { if (e.repeat && (e.key === "Enter" || e.key === " ")) e.preventDefault(); };

/**
 * The focus after a write took the pressed button off the page (*Move* with its control, *Add to nearest* with
 * its warning): the element of the returned ref gets it, once, in the commit that shows `changed` anew, and only
 * when the focus is nowhere (the button it was on is gone). A focus the user has moved meanwhile stays where
 * they put it. `arm()` before the write, `disarm()` when it failed.
 */
function useFocusAfter<T extends HTMLElement>(changed: unknown): [RefObject<T | null>, arm: () => void, disarm: () => void] {
  const to = useRef<T>(null);
  const armed = useRef(false);
  useEffect(() => {
    if (!armed.current) return;
    armed.current = false;
    const at = document.activeElement;
    if (at === null || at === document.body) to.current?.focus();
  }, [changed]);
  const arm = useCallback(() => { armed.current = true; }, []);
  const disarm = useCallback(() => { armed.current = false; }, []);
  return [to, arm, disarm];
}

const LINK = "text-[11px] text-purple-700 hover:underline cursor-pointer disabled:opacity-40 disabled:no-underline disabled:cursor-default";

/** A control's code by its public id (`control.list`), its id until the list has answered. */
function useCodeOf(): (id: number) => string {
  const controls = trpc.control.list.useQuery();
  return useMemo(() => {
    const m = new Map((controls.data ?? []).map((c) => [c.id, displayCode({ codes: c.codes, name: c.name, seq: c.id, kind: c.kind })]));
    return (id: number) => m.get(id) ?? String(id);
  }, [controls.data]);
}

export function SetterHeader(p: {
  /** What the group offers (`setterToolsOf`): the page draws the header only with tools to show. */
  tools: SetterTools;
  /** The template gallery is open, or a share holds the page: nothing is sent. */
  disabled: boolean;
  /** The editor's writes: the sheets these procedures answer are this client's own (D6, docs/course-editor.md §3). */
  writes: EditorWrites;
  run: Run;
  onOpen: (t: LayoutTarget | null) => void;
  /**
   * *Distribute controls* (K19b, §8 "Distributing controls"): whether the view is on, why it cannot be turned on
   * (no setter map yet, no All controls map), and the press, which shows All controls with the view on.
   */
  distribute?: { on: boolean; blocked: "noMaps" | "noAll" | null; onToggle: () => void };
}) {
  const { t } = useTranslation("editor");
  const client = trpc.useUtils().client;
  const refresh = useRefresh();
  const codeOf = useCodeOf();
  const { tools } = p;
  const d = tools.distribute ? p.distribute : undefined;
  const [groups, setGroups] = useState<number | null>(null);
  const count = groups ?? (tools.count || 2);

  const generate = async () => {
    if (tools.count > 0 && !window.confirm(t("layoutSetterRegenerateConfirm", { count: tools.count }))) return;
    await p.run(async () => {
      const r = await client.layout.setterMaps.mutate({ groups: count });
      await refresh(true);
      p.onOpen(r.sheets[0] ? { sheet: r.sheets[0].seq } : null);
      return r;
    });
  };

  const { unassigned } = tools;
  // The warning leaves with its button once the controls are added: Generate takes the focus.
  const [generateRef, armFocus, disarmFocus] = useFocusAfter<HTMLButtonElement>(unassigned.length);
  const adopt = async () => {
    armFocus();
    const done = await p.run(async () => {
      const r = await client.layout.adoptToSetters.mutate({});
      p.writes.adoptOwn("sheet", r.sheets);
      await refresh(true);
      return r;
    });
    if (done === undefined) disarmFocus();
  };

  return (
    <div className="px-2 pb-1 space-y-1" data-testid="editor-layout-setter-tools" data-count={tools.count}>
      {tools.generate && (
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1 text-[11px] text-slate-600">
            {t("layoutSetterGroups")}
            <input type="number" min={1} max={20} step={1} value={count} disabled={p.disabled} data-testid="editor-layout-setter-groups"
              onChange={(e) => { const v = Math.round(Number(e.target.value)); if (Number.isFinite(v)) setGroups(Math.max(1, Math.min(20, v))); }}
              className="w-11 px-1 py-0.5 border border-slate-200 rounded bg-white tabular-nums disabled:opacity-50" />
          </label>
          <button ref={generateRef} type="button" data-testid="editor-layout-setter-generate" disabled={p.disabled} onKeyDown={once} onClick={() => void generate()} className={LINK}>
            {tools.count > 0 ? t("layoutSetterRegenerate") : t("layoutSetterGenerate")}
          </button>
        </div>
      )}
      {d && (
        // Always in place for who may edit: disabled, with why as its title, until there is something to distribute.
        <button type="button" data-testid="editor-layout-setter-distribute" aria-pressed={d.on} disabled={p.disabled || (d.blocked !== null && !d.on)} onKeyDown={once} onClick={d.onToggle}
          title={d.blocked === "noMaps" ? t("layoutSetterDistributeNoMaps") : d.blocked === "noAll" ? t("layoutSetterDistributeNoAll") : t("layoutSetterDistributeTitle")}
          className={`block text-left text-[11px] cursor-pointer disabled:opacity-40 disabled:cursor-default ${d.on ? "px-1.5 py-0.5 -mx-1.5 rounded bg-purple-100 text-purple-800 font-medium" : "text-purple-700 hover:underline disabled:no-underline"}`}>
          {t("layoutSetterDistribute")}
        </button>
      )}
      {unassigned.length > 0 && (
        <div className="space-y-0.5" data-testid="editor-layout-setter-unassigned" data-count={unassigned.length}>
          <p className="text-[11px] text-amber-700">{t("layoutSetterUnassigned", { count: unassigned.length, codes: unassigned.map(codeOf).join(", ") })}</p>
          {tools.adopt && (
            <button type="button" data-testid="editor-layout-setter-adopt" disabled={p.disabled} onKeyDown={once} onClick={() => void adopt()} className={LINK}>
              {t("layoutSetterAdopt")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function SetterControls(p: {
  /** `courseMap.list`. */
  rows: readonly SetterSheetRow[];
  /** The shown setter map (its seq): one of the event's. */
  sheet: number;
  /** The disclosure: closed at first, the page keeps it open once opened. */
  open: boolean;
  onToggle: () => void;
  canEdit: boolean;
  disabled: boolean;
  writes: EditorWrites;
  run: Run;
  record: Record_;
}) {
  const { t } = useTranslation("editor");
  const client = trpc.useUtils().client;
  const refresh = useRefresh();
  const codeOf = useCodeOf();
  const sheets = useMemo(() => setterSheetsOf(p.rows), [p.rows]);
  const shown = sheets.find((r) => r.seq === p.sheet) ?? null;
  // A moved control leaves the list with its button: the disclosure takes the focus.
  const [toggleRef, armFocus, disarmFocus] = useFocusAfter<HTMLButtonElement>(shown?.setter?.controls);
  if (!shown?.setter) return null;
  const next = nextSetterSheet(sheets, shown.seq);
  const nextIndex = next?.setter?.index ?? null;

  const move = async (controlId: number) => {
    if (!next) return;
    const to = (sheet: number) => async () => {
      const r = await client.layout.moveToSetter.mutate({ controlId, sheet });
      p.writes.adoptOwn("sheet", r.sheets);
      await refresh();
      return true;
    };
    const redo = to(next.seq);
    armFocus();
    if ((await p.run(redo)) !== undefined) p.record(to(shown.seq), redo);
    else disarmFocus();
  };

  const listId = `editor-layout-setter-controls-${shown.seq}`;
  return (
    <div className="pl-5 pr-2 pb-1" data-testid="editor-layout-setter-controls" data-sheet={shown.seq} data-open={String(p.open)}>
      <button ref={toggleRef} type="button" data-testid="editor-layout-setter-controls-toggle" aria-expanded={p.open} aria-controls={p.open ? listId : undefined} onClick={p.onToggle}
        className="text-[11px] text-slate-500 hover:text-slate-700 cursor-pointer">
        {t("layoutSetterControls", { n: shown.setter.controls.length })}
      </button>
      {p.open && (
        <ul id={listId} className="pt-0.5 space-y-0.5">
          {shown.setter.controls.map((id) => (
            <li key={id} data-testid="editor-layout-setter-control" data-control-id={id} className="flex items-center gap-2 text-[11px]">
              <span className="w-9 shrink-0 font-medium text-slate-700 truncate">{codeOf(id)}</span>
              {p.canEdit && (
                <button type="button" data-testid="editor-layout-setter-move" disabled={p.disabled || nextIndex === null}
                  title={nextIndex === null ? undefined : t("layoutSetterMoveTitle", { code: codeOf(id), n: nextIndex })}
                  onKeyDown={once} onClick={() => void move(id)} className={`${LINK} whitespace-nowrap`}>
                  {t("layoutSetterMove")}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
