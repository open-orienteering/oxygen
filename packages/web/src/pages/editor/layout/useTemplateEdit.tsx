/**
 * A club template's edit session in Layout mode, its state (docs/course-layout.md §9 "Editing a template on a
 * map"; slice K row K10b). The page opens with `editTemplate=<uuid>`; the gallery opens once with that template's
 * card picked (`useTemplateLoad`), and this hook holds the rest: which template it is, what the section offers
 * (`sessionStateOf`), and *Save back*.
 *
 * *Save back* reads the club's list again each time, then either says the template is gone, asks first
 * (`saveBackCheckOf`: stored elsewhere meanwhile, another paper, a map the template was not loaded onto) or sends
 * one `layout.saveAsTemplate { map, name, replace, own: true }` under the name just read, so a rename elsewhere is
 * kept. Templates carry no version token: the read and the write are not one step (Pending).
 */

import { useCallback, useRef, useState, type ReactNode } from "react";
import { trpc } from "../../../lib/trpc";
import type { TemplateSaved } from "../../../lib/editor/write-client";
import { TemplateEditSection, type SavedBack } from "./TemplateEditSection";
import { editedTemplateOf, saveBackCheckOf, sessionStateOf, type SaveBackReason } from "./template-edit";

export interface TemplateEditArgs {
  /** The session's template (its uuid, from the URL); null: no session, and nothing of it is rendered or read. */
  id: string | null;
  /** Layout mode is on. */
  enabled: boolean;
  canEdit: boolean;
  /** The shown map: its row, whether it is an old row no write changes, and its paper key (null without a layout). */
  map: { seq: number; name: string; frozen: boolean; hasLayout: boolean; paper: string | null } | null;
  /** The gallery is open or a write holds the page: nothing is sent meanwhile. */
  held: boolean;
  /** The shared objects the shown map draws, which a save back leaves out. */
  shared: number;
  /** The maps (seq) the template was loaded onto in this page load. */
  loadedOn: ReadonlySet<number>;
  /**
   * The save back itself (Layout mode's: behind the map's writes, holding the page). What was stored; `again`
   * when the server no longer had the template or the name was taken meanwhile (the list is read again and the
   * check starts over); undefined when it was refused otherwise (the page's error line says why) or not sent.
   */
  saveBack: (id: string, name: string) => Promise<{ saved: TemplateSaved } | { again: true } | undefined>;
  /** *Done*: the session ends; the map and its undo stack stay. */
  onDone: () => void;
}

export interface TemplateEdit {
  /** The session's section, first in the panel; null without a session. */
  section: ReactNode;
  /** A save back is being checked or sent: the page's other writes wait. */
  busy: boolean;
}

export function useTemplateEdit(a: TemplateEditArgs): TemplateEdit {
  const active = a.id !== null && a.enabled;
  // Read when the session starts and again by every save back: the library is the club's, and its page or another
  // browser may have stored the template meanwhile.
  const list = trpc.clubTemplate.list.useQuery(undefined, { enabled: active, staleTime: 0, refetchOnWindowFocus: false });
  const lease = trpc.lease.status.useQuery(undefined, { enabled: active, staleTime: 60_000, refetchOnWindowFocus: false });
  const item = a.id !== null ? editedTemplateOf(list.data, a.id) : null;
  /** The template's `updatedAt` as this session last read or stored it; `undefined` before the first read. */
  const [known, setKnown] = useState<string | null | undefined>(undefined);
  // The first read is the baseline (state adjusted while rendering).
  if (known === undefined && item) setKnown(item.updatedAt);
  // The name stays when the template goes: the section says which template is gone, and its lines do not move.
  const [lastName, setLastName] = useState<string | null>(null);
  if (item && item.name !== lastName) setLastName(item.name);
  const [armed, setArmed] = useState<{ map: number; reasons: SaveBackReason[] } | null>(null);
  const [saved, setSaved] = useState<(SavedBack & { map: number }) | null>(null);
  const [savedFrom, setSavedFrom] = useState<ReadonlySet<number>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const busyRef = useRef(false);

  const { map } = a;
  // Another map: the confirm starts over, and what the last save said was the other map's.
  if (armed && armed.map !== (map?.seq ?? null)) setArmed(null);
  if (saved && saved.map !== (map?.seq ?? null)) setSaved(null);

  const state = sessionStateOf({
    id: a.id ?? "",
    canEdit: a.canEdit,
    venue: lease.data === undefined ? undefined : lease.data.nodeRole === "venue",
    listed: list.data,
    map: map ? { frozen: map.frozen, hasLayout: map.hasLayout } : null,
  });

  const { id, held, loadedOn, saveBack } = a;
  const refetch = list.refetch;
  const onSave = useCallback(async (again: boolean) => {
    if (id === null || state !== "ready" || !map || map.paper === null || held || busyRef.current) return;
    // The second click of a double-click is not the confirm: it armed the button, the answer is a click of its own.
    if (again && armed) return;
    busyRef.current = true;
    setBusy(true);
    setFailed(false);
    setSaved(null);
    try {
      const fresh = await refetch();
      if (fresh.isError || !fresh.data) { setFailed(true); setArmed(null); return; }
      const listed = editedTemplateOf(fresh.data, id);
      const check = saveBackCheckOf({ known: known ?? null, listed, pagePaper: map.paper, loadedHere: loadedOn.has(map.seq) || savedFrom.has(map.seq) });
      // Gone: the list just read says so through the section's state.
      if (check === "gone" || !listed) { setArmed(null); return; }
      // Asked first, and again when the reasons are no longer the ones that were confirmed.
      const confirmed = armed !== null && armed.map === map.seq && armed.reasons.join() === check.confirm.join();
      if (check.confirm.length > 0 && !confirmed) { setArmed({ map: map.seq, reasons: check.confirm }); return; }
      const res = await saveBack(id, listed.name);
      setArmed(null);
      if (!res || "again" in res) return;
      setKnown(res.saved.template.updatedAt);
      setSavedFrom((s) => new Set(s).add(map.seq));
      setSaved({ map: map.seq, name: res.saved.template.name, promoted: res.saved.promoted, skippedImages: res.saved.skippedImages });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [id, state, map, held, armed, refetch, known, loadedOn, savedFrom, saveBack]);

  const section = a.id !== null && a.enabled ? (
    <TemplateEditSection
      state={state}
      name={item?.name ?? lastName}
      mapName={map?.name ?? null}
      held={held}
      busy={busy}
      armed={armed && armed.map === map?.seq ? armed.reasons : null}
      shared={a.shared}
      saved={saved && saved.map === map?.seq ? saved : null}
      failed={failed}
      onSave={(again) => void onSave(again)}
      onDone={a.onDone}
    />
  ) : null;
  return { section, busy };
}
