/**
 * What the Maps page did for a sheet, now in Layout mode (docs/course-layout.md
 * §2 "Scope"; E-pages):
 *
 * - **Sheet scope** (`SheetActions`): rename the sheet (`courseMap.update`
 *   with the sheet's version token, one undo entry), add a second sheet of
 *   the course on the same template, delete the sheet; *Recalculate* an
 *   all-controls or setter sheet (`layout.recalculateSheet`, F10). Create,
 *   delete and recalculate are not undo entries (as the editor's course create).
 *   An old class row (K14, §6 "Old class rows") has one line saying what it
 *   is and *Delete* only: its name and layout are not changed.
 * - **Template scope** (`TemplateActions`): *New template* (paper,
 *   orientation, scale; it opens), *Delete this template* (its sheets keep
 *   their layout without a template). The template's name is part of the
 *   snapshot (one undo entry with the rest of the template).
 * - **No sheet** (`NoSheetActions`): for the shown Maps-list entry (K1) —
 *   *Create sheet* for a course's entry (`layout.autoSheets { courseId }`,
 *   which also gives a template-less sheet its template); on *All
 *   controls*, *Create the all-controls sheet* (`layout.autoSheets
 *   { allControls: true }`); with no entry, *No map selected*. An old
 *   class row whose template was deleted (K14) has nothing to show and no
 *   *Create sheet*: one line and *Delete this sheet*.
 *
 * Every write goes through the page's `run` (pending count, error line, the
 * refresh notice on a stale token).
 */

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { trpc } from "../../../lib/trpc";
import type { VersionBook } from "../../../lib/version-book";
import { EditorConflict, UndoSkipped, type EditorWrites } from "../../../lib/editor/write-client";
import type { EventClient } from "../../../lib/trpc";
import type { MapsEntry } from "../../../lib/editor/maps-list";
import type { LayoutTarget } from "./bindings";
import { nextSheetName, type EditorSheet } from "./model";
import { TextField } from "./fields";
import { NewTemplateForm } from "../../../components/NewTemplateForm";
import { useRefresh, type Record_, type Run } from "./refresh";

export type { Record_, Run };

const LINK = "text-[11px] text-purple-700 hover:underline cursor-pointer disabled:opacity-50";

export function SheetActions(p: {
  sheet: NonNullable<EditorSheet["sheet"]>;
  templateSeq: number;
  /** The course's own sheets (siblings of this one, itself included). */
  siblings: readonly { seq: number; name: string }[];
  courseName: string | null;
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
  const frozen = sheet.classSeq !== null;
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

  const add = async () => {
    if (sheet.courseSeq === null) return;
    const base = p.courseName ?? sheet.name;
    const created = await p.run(async () => {
      const row = await client.courseMap.create.mutate({
        kind: "course", courseId: sheet.courseSeq, templateId: p.templateSeq, overrides: {}, objects: [],
        name: nextSheetName(base, p.siblings.map((s) => s.name)),
      });
      await refresh();
      return row;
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
        <p data-testid="editor-layout-frozen" className="text-[11px] text-slate-600">{t("layoutFrozenClass")}</p>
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
          <button type="button" data-testid="editor-layout-add-sheet" onClick={() => void add()} className={LINK}>{t("layoutAddSheet")}</button>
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
  // An old class row with nothing to show (K14). Without a template `autoSheets` gives it none, so the only thing
  // left is to delete it; with one, its read failed, and it is still not a row to create a sheet for.
  if (p.entry.frozen && p.entry.sheet !== null) {
    const { sheet, label, noLayout } = p.entry;
    return (
      <div className="space-y-1" data-testid="editor-layout-sheet-actions">
        <p data-testid="editor-layout-frozen" className="text-[11px] text-slate-600">{t(noLayout ? "layoutFrozenClassNoLayout" : "layoutFrozenClass")}</p>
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

export function TemplateActions(p: {
  template: { seq: number; name: string };
  canEdit: boolean;
  run: Run;
  onOpen: (t: LayoutTarget | null) => void;
}) {
  const { t } = useTranslation("editor");
  const client = trpc.useUtils().client;
  const refresh = useRefresh();
  const [creating, setCreating] = useState(false);
  if (!p.canEdit) return null;

  const remove = async () => {
    if (!window.confirm(t("layoutDeleteTemplateConfirm", { name: p.template.name }))) return;
    await p.run(async () => {
      await client.mapTemplate.delete.mutate({ id: p.template.seq });
      p.onOpen(null);
      await refresh(true);
      return true;
    });
  };

  return (
    <div className="space-y-1" data-testid="editor-layout-template-actions">
      {creating ? (
        <NewTemplateForm
          onCancel={() => setCreating(false)}
          onSubmit={(payload) => void p.run(async () => {
            const row = await client.mapTemplate.create.mutate(payload);
            await refresh();
            setCreating(false);
            p.onOpen({ template: row.seq });
            return row;
          })}
        />
      ) : (
        <div className="flex items-center gap-3">
          <button type="button" data-testid="editor-layout-new-template" onClick={() => setCreating(true)} className={LINK}>{t("layoutNewTemplate")}</button>
          <button type="button" data-testid="editor-layout-delete-template" onClick={() => void remove()} className="text-[11px] text-red-600 hover:underline cursor-pointer">
            {t("layoutDeleteTemplate")}
          </button>
        </div>
      )}
    </div>
  );
}
