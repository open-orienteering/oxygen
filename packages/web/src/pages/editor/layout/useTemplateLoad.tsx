/**
 * Layout mode's template gallery, its state (docs/course-layout.md §9 "In Layout mode"; slice K row K9a): whether
 * the gallery is open, which card is picked, the page that template would leave (the preview: nothing is written),
 * what using it will write, and the question and the confirm in front of the load.
 *
 * - The club's list (`clubTemplate.list`) is read while the gallery is open and then only: it answers every
 *   template whole, and is kept out of the persisted cache (`cache-scope.ts`).
 * - The gallery belongs to the map it was opened on: another map, another mode or a map that may not be edited
 *   closes it and drops the preview.
 * - The load itself is Layout mode's (`load`): it holds the page, sends the write and records the undo entry.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { paperKeyOf, type ClubTemplateItem, type SharedPageObject, type TemplateRef } from "@oxygen/shared";
import { trpc } from "../../../lib/trpc";
import { graphicThumbUrl } from "../../../lib/graphics-picker";
import type { TemplateLoaded, TemplateSaved } from "../../../lib/editor/write-client";
import type { LayoutSnapshot } from "./model";
import { galleryGroupsOf, loadSummaryOf, previewOf, refKey, sameRef, type LoadMapRow } from "./templates";
import { TemplateGallery, TemplateSection, type ArmedButton, type LoadResult, type SaveForm, type SavedResult } from "./TemplateSection";
import { templateName } from "./template-names";

export interface TemplateLoadArgs {
  /** Layout mode shows a map with a layout that the user may edit and that is not an old class row. */
  enabled: boolean;
  nameId: string;
  /** The shown map's key: the gallery and the result line are that map's. */
  pageKey: string;
  sheetSeq: number | null;
  /** The page as stored (with this client's own writes ahead of the read): what a load is previewed on. */
  stored: LayoutSnapshot | null;
  /** `courseMap.list`: the shown map's name, and its course's other parts. */
  maps: readonly (LoadMapRow & { name: string })[] | undefined;
  /** The event's shared page objects as this client last wrote them; null until read. */
  shared: readonly SharedPageObject[] | null;
  /** `graphics.list`: the pictures the event may draw; undefined until read. */
  graphics: readonly { id: number; version: string }[] | undefined;
  /**
   * The load: `parts` are the maps the summary says are written beside the shown one, `applied` the page the load
   * leaves (fresh object ids). The reply, or undefined when it was refused (the page's error line or notice says why).
   */
  load: (item: ClubTemplateItem, mode: "add" | "replace", parts: readonly number[], changePaper: boolean, applied: LayoutSnapshot) => Promise<TemplateLoaded | undefined>;
  /**
   * *Save as template* (K9b): the shown map saved under `name`. What was stored; `taken` when the club has a
   * template of that name (said at the field); undefined when it was refused otherwise (the page's error line says why).
   */
  save: (name: string) => Promise<{ saved: TemplateSaved } | { taken: true } | undefined>;
}

export interface TemplateLoad {
  /** The page a picked template would leave, drawn in place of the stored one; null with none picked. */
  preview: LayoutSnapshot | null;
  /** The previewed template: its key and its name (the page's paper line names it). */
  previewed: { ref: string; name: string } | null;
  /** The gallery is open on the shown map. */
  open: boolean;
  /** The Template section (the gallery closed), or null where there is none. */
  section: ReactNode;
  /** The gallery, which takes the panel's sections' place; null while closed. */
  gallery: ReactNode;
  /** Escape: the save form; else the confirm, then the question, then the preview, then the gallery. True when it took the key. */
  escape: () => boolean;
  /** The gallery or the save form is open: Tab is the panel's (their buttons and cards), not the page's objects'. */
  takesTab: boolean;
  /** Drops the result line when it tells of this load (its reply), which was undone. */
  forget: (of: TemplateLoaded) => void;
}

interface Gallery {
  key: string;
  picked: TemplateRef | null;
  other: boolean;
  asking: boolean;
  armed: ArmedButton | null;
  /** The pointer or the focus is on *Replace*. */
  replace: boolean;
}

export function useTemplateLoad(a: TemplateLoadArgs): TemplateLoad {
  const { t } = useTranslation("editor");
  const [gallery, setGallery] = useState<Gallery | null>(null);
  const [result, setResult] = useState<(LoadResult & { key: string; of: TemplateLoaded }) | null>(null);
  /** A load on its way: the page it leaves, shown until the load has answered and the page has read again. */
  const [sending, setSending] = useState<{ key: string; snap: LayoutSnapshot } | null>(null);
  /** *Save as template*'s form, and what the last save stored; both the shown map's. */
  const [saveForm, setSaveForm] = useState<(SaveForm & { key: string }) | null>(null);
  const [savedLine, setSavedLine] = useState<(Omit<SavedResult, "venue"> & { key: string }) | null>(null);
  const g = a.enabled && gallery && gallery.key === a.pageKey ? gallery : null;
  const open = g !== null;
  const busy = sending !== null;
  const form = a.enabled && saveForm && saveForm.key === a.pageKey ? saveForm : null;
  // Another map, or no map to load onto: the gallery and what the last load said go (state adjusted while rendering,
  // so coming back to the map does not find the gallery open again).
  if (gallery && (!a.enabled || gallery.key !== a.pageKey)) setGallery(null);
  if (result && result.key !== a.pageKey) setResult(null);
  if (saveForm && (!a.enabled || saveForm.key !== a.pageKey)) setSaveForm(null);
  if (savedLine && savedLine.key !== a.pageKey) setSavedLine(null);

  // Read when the gallery opens, each time: the library is the club's, and another event may have changed it.
  const list = trpc.clubTemplate.list.useQuery(undefined, { enabled: open, staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: false });
  const lease = trpc.lease.status.useQuery(undefined, { enabled: open || form !== null || savedLine !== null, staleTime: 60_000, refetchOnWindowFocus: false });
  const items = open ? list.data : undefined;
  const storedPaper = a.stored ? paperKeyOf(a.stored.layout) : null;
  const groups = useMemo(() => (items && storedPaper ? galleryGroupsOf(items, storedPaper) : null), [items, storedPaper]);
  const picked = g?.picked ?? null;
  const pickedItem = useMemo(() => (picked && items ? items.find((i) => sameRef(i.ref, picked)) ?? null : null), [picked, items]);
  const graphicIds = useMemo(() => (a.graphics ? new Set(a.graphics.map((x) => x.id)) : null), [a.graphics]);
  const { stored, sheetSeq, maps, shared } = a;
  const summary = useMemo(() => {
    if (!pickedItem || !stored || sheetSeq === null) return null;
    return loadSummaryOf({ item: pickedItem, named: { seq: sheetSeq, paper: paperKeyOf(stored.layout), objects: stored.layout.objects.length }, maps: maps ?? [], shared: shared ?? [], graphics: graphicIds });
  }, [pickedItem, stored, sheetSeq, maps, shared, graphicIds]);
  // While Add or Replace is asked the page shows Add, and Replace while the pointer or the focus is on that button.
  const mode: "add" | "replace" = g && g.asking && (g.replace || g.armed === "replace") ? "replace" : "add";
  const previewNow = useMemo(() => (open && pickedItem && stored ? previewOf(stored, pickedItem, mode, graphicIds) : null), [open, pickedItem, stored, mode, graphicIds]);
  const preview = sending && sending.key === a.pageKey ? sending.snap : previewNow;

  // The keyboard's place (the gallery takes the panel, so its opener is unmounted): the gallery's close button as
  // it opens, the opener again when the gallery is closed by hand or by a load; not when the map changes under it.
  // Once per opening and per closing by hand or by a load (a count, so a later remount of the panel takes nothing).
  // The save form the same way: its name field as it opens (and after a taken name), its opener as it closes.
  type FocusTo = "close" | "opener" | "name" | "saver";
  const openerRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const saverRef = useRef<HTMLButtonElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const [focus, setFocus] = useState<{ n: number; to: FocusTo }>({ n: 0, to: "opener" });
  useEffect(() => {
    if (focus.n === 0) return;
    ({ close: closeRef, opener: openerRef, name: nameRef, saver: saverRef })[focus.to].current?.focus();
  }, [focus]);
  const focusOn = useCallback((to: FocusTo) => setFocus((f) => ({ n: f.n + 1, to })), []);

  const patch = useCallback((next: Partial<Gallery>) => setGallery((was) => (was ? { ...was, ...next } : was)), []);
  const { pageKey, load } = a;
  const send = useCallback(async (item: ClubTemplateItem, how: "add" | "replace", parts: readonly number[], changePaper: boolean) => {
    if (!stored) return;
    // The page the load leaves, with ids of its own: shown until the page has read the stored one.
    const applied = previewOf(stored, item, how, graphicIds, () => crypto.randomUUID());
    setSending({ key: pageKey, snap: applied });
    let res: TemplateLoaded | undefined;
    try {
      res = await load(item, how, parts, changePaper, applied);
    } finally {
      setSending(null);
    }
    // Not loaded as far as this page knows: the card stays picked and the confirm starts over.
    if (!res) { patch({ armed: null }); return; }
    setResult({ key: pageKey, of: res, name: templateName(item, t), maps: res.maps.length, skipped: res.skipped.map((s) => ({ id: s.id, name: s.name, reason: s.reason })), skippedImages: res.skippedImages, sharedKept: res.sharedKept });
    focusOn("opener");
    setGallery(null);
  }, [stored, graphicIds, pageKey, load, patch, t, focusOn]);

  const onUse = useCallback((button: ArmedButton, again: boolean) => {
    if (!g || !pickedItem || !summary || busy) return;
    // The second click of a double-click is not the confirm: it armed the button, the answer is a click of its own.
    if (again && summary.changesPaper && g.armed === button) return;
    // Q5: asked only when a map to be written holds objects of its own.
    if (button === "use" && summary.replaces) { patch({ asking: true, armed: null }); return; }
    // Q2: a load that changes a map's paper goes on the second click of the same button.
    if (summary.changesPaper && g.armed !== button) { patch({ armed: button }); return; }
    void send(pickedItem, button === "replace" ? "replace" : "add", summary.writes.slice(1).map((w) => w.seq), summary.changesPaper);
  }, [g, pickedItem, summary, busy, patch, send]);

  /** The result line dropped when it tells of this load, which was undone. */
  const forget = useCallback((of: TemplateLoaded) => setResult((r) => (r && r.of === of ? null : r)), []);

  // ─── Save as template (K9b) ───
  const { save } = a;
  const closeForm = useCallback(() => { setSaveForm(null); focusOn("saver"); }, [focusOn]);
  const submit = useCallback(async () => {
    if (!form || form.busy) return;
    const name = form.name.trim();
    if (name === "") return;
    const mine = (s: typeof saveForm) => (s && s.key === form.key ? s : null);
    setSaveForm((s) => (mine(s) ? { ...s!, busy: true, taken: null } : s));
    let res: Awaited<ReturnType<typeof save>>;
    try {
      res = await save(name);
    } finally {
      setSaveForm((s) => (mine(s) ? { ...s!, busy: false } : s));
    }
    // Refused for another reason: the page's error line says why, and the form keeps the name.
    if (!res) return;
    if ("taken" in res) {
      setSaveForm((s) => (mine(s) ? { ...s!, taken: name } : s));
      focusOn("name");
      return;
    }
    setSavedLine({ key: form.key, name: res.saved.template.name, promoted: res.saved.promoted, skippedImages: res.saved.skippedImages });
    closeForm();
  }, [form, save, focusOn, closeForm]);

  const escape = useCallback((): boolean => {
    if (form) {
      if (!form.busy) closeForm();
      return true;
    }
    if (!g) return false;
    if (busy) return true;
    if (g.armed) patch({ armed: null });
    else if (g.asking) patch({ asking: false, replace: false });
    else if (g.picked) patch({ picked: null });
    else { focusOn("opener"); setGallery(null); }
    return true;
  }, [form, closeForm, g, busy, patch, focusOn]);

  const { nameId, graphics } = a;
  const imageUrl = useCallback((id: number) => {
    const found = graphics?.find((x) => x.id === id);
    return found && nameId ? graphicThumbUrl(nameId, id, found.version) : null;
  }, [graphics, nameId]);

  const mapName = sheetSeq === null ? "" : maps?.find((m) => m.seq === sheetSeq)?.name ?? "";
  const section = a.enabled && !open
    ? <TemplateSection openerRef={openerRef} saverRef={saverRef} nameRef={nameRef}
        save={{
          form,
          saved: savedLine && savedLine.key === pageKey ? { ...savedLine, venue: lease.data?.nodeRole === "venue" } : null,
          onOpen: () => { setSavedLine(null); setSaveForm({ key: pageKey, name: "", taken: null, busy: false }); focusOn("name"); },
          // Typing takes a refused name's line away: it told of the name as it was.
          onName: (name) => setSaveForm((s) => (s ? { ...s, name, taken: null } : s)),
          onSave: () => void submit(),
          onCancel: closeForm,
        }}
        onOpen={() => { focusOn("close"); setSaveForm(null); setSavedLine(null); setResult(null); setGallery({ key: pageKey, picked: null, other: false, asking: false, armed: null, replace: false }); }} result={result && result.key === pageKey ? result : null} />
    : null;
  const galleryNode = g && storedPaper ? (
    <TemplateGallery
      groups={groups}
      failed={list.isError && !items}
      pagePaper={storedPaper}
      venue={lease.data?.nodeRole === "venue"}
      otherOpen={g.other}
      onOther={() => patch({ other: !g.other })}
      picked={pickedItem ? picked : null}
      // A second click on the picked card lets go of it; another card starts over (no question, no confirm carried along).
      onPick={(item) => patch({ picked: sameRef(picked, item.ref) ? null : item.ref, asking: false, armed: null, replace: false })}
      pickedItem={pickedItem}
      summary={summary}
      mapName={mapName}
      asking={g.asking}
      armed={g.armed}
      busy={busy}
      onUse={onUse}
      onReplaceHover={(on) => patch({ replace: on })}
      closeRef={closeRef}
      onClose={() => { focusOn("opener"); setGallery(null); }}
      imageUrl={imageUrl}
    />
  ) : null;

  return {
    preview,
    previewed: preview && pickedItem ? { ref: refKey(pickedItem.ref), name: templateName(pickedItem, t) } : null,
    open,
    section,
    gallery: galleryNode,
    escape,
    takesTab: open || form !== null,
    forget,
  };
}
