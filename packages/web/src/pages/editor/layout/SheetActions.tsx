/**
 * A map's own actions in Layout mode's Paper section (docs/course-layout.md §2 "Inspector", §6):
 *
 * - **A map** (`SheetActions`): rename it (`courseMap.update` with the sheet's version token, one undo entry),
 *   *Add a second layout* of a course's map (`courseMap.addLayout`, K7a: a copy of this map's layout for the
 *   same course and part; it opens), delete the map; *Recalculate* an all-controls or setter map
 *   (`layout.recalculateSheet`, F10). Create, delete and recalculate are not undo entries (as the editor's
 *   course create). An old class row (K14, §6 "Old class rows") has one line saying what it is and *Delete*
 *   only: its name and layout are not changed.
 * - **No map** (`NoSheetActions`): for the shown Maps-list entry (K1): *Create sheet* for a course's entry
 *   (`layout.autoSheets { courseId }`, which also gives a template-less sheet its template); on *All
 *   controls*, *Create the all-controls sheet* (`layout.autoSheets { allControls: true }`); with no entry,
 *   *No map selected*. An old class row whose template was deleted (K14) has nothing to show and no *Create
 *   sheet*: one line and *Delete this sheet*.
 *
 * - **Own sizes** (`UseEventSizes`, K7c, §10 "Which sizes a map draws"): beside the line that says a map keeps
 *   overprint sizes of its own, the button that drops them (`courseMap.useEventSizes`). It asks first and is
 *   not an undo entry: nothing writes a map's own sizes back.
 *
 * Every write goes through the page's `run` (pending count, error line, the refresh notice on a stale token).
 */

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { frozenKindOf } from "@oxygen/shared";
import { trpc } from "../../../lib/trpc";
import type { VersionBook } from "../../../lib/version-book";
import { EditorConflict, UndoSkipped, type EditorWrites } from "../../../lib/editor/write-client";
import type { EventClient } from "../../../lib/trpc";
import type { MapsEntry } from "../../../lib/editor/maps-list";
import type { LayoutTarget } from "./bindings";
import type { EditorSheet } from "./model";
import { TextField } from "./fields";
import { useRefresh, type Record_, type Run } from "./refresh";

export type { Record_, Run };

const LINK = "text-[11px] text-purple-700 hover:underline cursor-pointer disabled:opacity-50";

export function SheetActions(p: {
  sheet: NonNullable<EditorSheet["sheet"]>;
  canEdit: boolean;
  versions: VersionBook;
  /** The editor's writes and its client pinned to the editor's event (CRS-053, D6, MC-17). */
  writes: EditorWrites;
  client: EventClient;
  run: Run;
  record: Record_;
  onOpen: (t: LayoutTarget | null) => void;
}) {
  const { t } = useTranslation("editor");
  const refresh = useRefresh();
  const utils = trpc.useUtils();
  const { sheet, writes, client } = p;
  // An old class row (K14) or an old setter map of one course (K11): one line and Delete.
  const frozenKind = frozenKindOf({ kind: sheet.kind, courseId: sheet.courseSeq, classId: sheet.classSeq });
  const frozen = frozenKind !== null;
  if (!p.canEdit && !frozen) return null;

  const rename = async (name: string) => {
    const id = sheet.seq, prev = sheet.name;
    // One sheet write in flight (CRS-053), on its token; a stale one is a refresh (an undo's, skipped under D6).
    const write = (n: string) => async () => {
      try {
        await writes.writeRow("sheet", id, (baseVersion) => client.courseMap.update.mutate({ id, name: n, baseVersion }));
      } catch (e) {
        if (e instanceof EditorConflict || e instanceof UndoSkipped) void refresh();
        throw e;
      }
      await refresh();
      return true;
    };
    const redo = write(name);
    if ((await p.run(redo)) !== undefined) p.record(write(prev), redo);
  };

  // K7a (§6 "A second layout of a course"): a copy of this map's layout for the same course and part. On the
  // sheet's token, queued with its writes: an older map is stored as its own layout by the same call, and the
  // token that answers is this client's own. The server names it after the map's own course ("<course> 2").
  const addLayout = async () => {
    if (sheet.courseSeq === null) return;
    const id = sheet.seq;
    const created = await p.run(async () => {
      try {
        const made = await writes.writeRow("sheet", id, async (baseVersion) => {
          const r = await client.courseMap.addLayout.mutate({ id, baseVersion });
          return { ...r, version: r.source.version };
        });
        await refresh();
        return made;
      } catch (e) {
        if (e instanceof EditorConflict) void refresh();
        throw e;
      }
    });
    if (created) p.onOpen({ sheet: created.seq });
  };

  // F10 (§6, §8): an all-controls or setter sheet refitted on the server — not an undo entry, as create / delete.
  const recalculate = async () => {
    await p.run(async () => {
      const r = await writes.writeRowUnversioned("sheet", sheet.seq, () => client.layout.recalculateSheet.mutate({ sheet: sheet.seq }));
      await refresh();
      return r;
    });
  };

  const remove = async () => {
    if (!window.confirm(t("layoutDeleteSheetConfirm", { name: sheet.name }))) return;
    await p.run(async () => {
      await client.courseMap.delete.mutate({ id: sheet.seq });
      // Out of the Maps list at once, so the rule falls back to the course's entry without waiting for the refetch (K1).
      utils.courseMap.list.setData(undefined, (rows) => rows?.filter((r) => r.seq !== sheet.seq));
      p.onOpen(null);
      await refresh(true);
      return true;
    });
  };

  if (frozen) {
    return (
      <div className="space-y-1" data-testid="editor-layout-sheet-actions">
        <p data-testid="editor-layout-frozen" className="text-[11px] text-slate-600">{t(frozenKind === "setter" ? "layoutFrozenSetter" : "layoutFrozenClass")}</p>
        {p.canEdit && (
          <button type="button" data-testid="editor-layout-delete-sheet" onClick={() => void remove()} className="text-[11px] text-red-600 hover:underline cursor-pointer">
            {t("layoutDeleteSheet")}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-1" data-testid="editor-layout-sheet-actions">
      <TextField label={t("layoutSheetName")} value={sheet.name} testId="editor-layout-sheet-name"
        onCommit={(v) => { const name = v.trim(); if (name && name !== sheet.name) void rename(name); }} />
      <div className="flex items-center gap-3">
        {sheet.kind === "course" && (
          <button type="button" data-testid="editor-layout-add-layout" onClick={() => void addLayout()} className={LINK}>{t("layoutAddLayout")}</button>
        )}
        {(sheet.kind === "all_controls" || sheet.kind === "setter") && (
          <button type="button" data-testid="editor-layout-recalculate" title={t("layoutRecalculateHint")} onClick={() => void recalculate()} className={LINK}>
            {t("layoutRecalculate")}
          </button>
        )}
        <button type="button" data-testid="editor-layout-delete-sheet" onClick={() => void remove()} className="text-[11px] text-red-600 hover:underline cursor-pointer">
          {t("layoutDeleteSheet")}
        </button>
      </div>
    </div>
  );
}

/**
 * *Use the event's sizes* (K7c): one `courseMap.useEventSizes` on the sheet's token, queued with the sheet's
 * writes (an older map is stored as its own layout by the call, and the token that answers is this client's
 * own, so the map's earlier undo steps still go through). The read is fetched again: the own-sizes line goes
 * and the page draws the event's sizes.
 */
export function UseEventSizes(p: { sheet: NonNullable<EditorSheet["sheet"]>; writes: EditorWrites; client: EventClient; run: Run }) {
  const { t } = useTranslation("editor");
  const refresh = useRefresh();
  const { sheet, writes, client } = p;
  // Disabled while the write is on its way: a second click would be refused (the map has no sizes of its own then).
  const [busy, setBusy] = useState(false);
  const drop = async () => {
    if (busy || !window.confirm(t("layoutUseEventSizesConfirm", { name: sheet.name }))) return;
    setBusy(true);
    try {
      await p.run(async () => {
        try {
          await writes.writeRow("sheet", sheet.seq, (baseVersion) => client.courseMap.useEventSizes.mutate({ id: sheet.seq, baseVersion }));
        } catch (e) {
          if (e instanceof EditorConflict) void refresh();
          throw e;
        }
        await refresh();
        return true;
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" data-testid="editor-layout-use-event-sizes" disabled={busy} onClick={() => void drop()} className={LINK}>
      {t("layoutUseEventSizes")}
    </button>
  );
}

export function NoSheetActions(p: {
  /** The shown Maps-list entry (it has no sheet, or one without a template); null with nothing shown. */
  entry: MapsEntry | null;
  canEdit: boolean;
  run: Run;
  onOpen: (t: LayoutTarget | null) => void;
}) {
  const { t } = useTranslation("editor");
  const utils = trpc.useUtils();
  const client = utils.client;
  const refresh = useRefresh();
  if (!p.entry) {
    return (
      <div className="space-y-1" data-testid="editor-layout-no-map">
        <p className="text-[11px] font-medium text-slate-600">{t("mapsNone")}</p>
        <p className="text-[11px] text-slate-500">{t("mapsPick")}</p>
      </div>
    );
  }
  if (p.entry.kind === "all-controls") {
    return (
      <div className="space-y-1">
        <p data-testid="editor-layout-no-all-controls" className="text-[11px] text-slate-500">{t("layoutNoAllControls")}</p>
        {p.canEdit && (
          <button type="button" data-testid="editor-layout-create-all-controls" className={LINK}
            onClick={() => void p.run(async () => {
              const r = await client.layout.autoSheets.mutate({ allControls: true });
              await refresh();
              if (r.allControlsSheet !== null) p.onOpen({ sheet: r.allControlsSheet });
              return r;
            })}>
            {t("layoutCreateAllControls")}
          </button>
        )}
      </div>
    );
  }
  // An old class row (K14) or an old setter map of one course (K11) with nothing to show. Without a template
  // nothing gives it one, so the only thing left is to delete it; with one, its read failed, and it is still not a
  // row to create a sheet for.
  if (p.entry.frozen && p.entry.sheet !== null) {
    const { sheet, label, noLayout, oldSetter } = p.entry;
    const line = oldSetter ? (noLayout ? "layoutFrozenSetterNoLayout" : "layoutFrozenSetter") : noLayout ? "layoutFrozenClassNoLayout" : "layoutFrozenClass";
    return (
      <div className="space-y-1" data-testid="editor-layout-sheet-actions">
        <p data-testid="editor-layout-frozen" className="text-[11px] text-slate-600">{t(line)}</p>
        {p.canEdit && (
          <button type="button" data-testid="editor-layout-delete-sheet" className="text-[11px] text-red-600 hover:underline cursor-pointer"
            onClick={() => {
              if (!window.confirm(t("layoutDeleteSheetConfirm", { name: label }))) return;
              void p.run(async () => {
                await client.courseMap.delete.mutate({ id: sheet });
                utils.courseMap.list.setData(undefined, (rows) => rows?.filter((r) => r.seq !== sheet));
                p.onOpen(null);
                await refresh(true);
                return true;
              });
            }}>
            {t("layoutDeleteSheet")}
          </button>
        )}
      </div>
    );
  }
  // A row nothing else claims (Other maps) without a template: nothing here can give it one.
  if (p.entry.course === null) return <p data-testid="editor-layout-no-layout" className="text-[11px] text-slate-500">{t("layoutNoLayout")}</p>;
  const courseId = p.entry.course;
  return (
    <div className="space-y-1">
      <p className="text-[11px] text-slate-500">{p.entry.sheet === null ? t("layoutNoSheet") : t("layoutNoLayout")}</p>
      {p.canEdit && (
        <button type="button" data-testid="editor-layout-create-sheet" className={LINK}
          onClick={() => void p.run(async () => {
            const r = await client.layout.autoSheets.mutate({ courseId });
            await refresh();
            p.onOpen(null);
            return r;
          })}>
          {t("layoutCreateSheet")}
        </button>
      )}
    </div>
  );
}
