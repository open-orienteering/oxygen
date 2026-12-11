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
import { pageObjectInScope, paperKeyOf, type ClubTemplateItem, type SharedPageObject, type TemplateRef } from "@oxygen/shared";
import { trpc } from "../../../lib/trpc";
import { graphicThumbUrl } from "../../../lib/graphics-picker";
import type { TemplateLoaded, TemplateSaved } from "../../../lib/editor/write-client";
import type { LayoutSnapshot } from "./model";
import { coursesSummaryOf, galleryGroupsOf, loadSummaryOf, previewOf, previewOnCoursesOf, refKey, sameRef, type LoadMapRow } from "./templates";
import { TemplateGallery, TemplateSection, type ArmedButton, type LoadResult, type SaveForm, type SavedResult } from "./TemplateSection";
import { templateName } from "../../../lib/template-names";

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
  /** `course.list`: the ids of the event's courses (it has no removed one); null until read. */
  courses: ReadonlySet<number> | null;
  /**
   * The load: `parts` are the maps the summary says are written beside the shown one, `applied` the page the load
   * leaves (fresh object ids). The reply, or undefined when it was refused (the page's error line or notice says why).
   */
  load: (item: ClubTemplateItem, mode: "add" | "replace", parts: readonly number[], changePaper: boolean, applied: LayoutSnapshot) => Promise<TemplateLoaded | undefined>;
  /**
   * *Use on all courses* (K9b): `maps` are the course maps the summary says are written, `applied` the page the load
   * leaves on the shown one. `landed` is called when the load has answered and the page holds the rows it made:
   * the placeholders of the preview give way to them. The reply, or undefined when it was refused.
   */
  loadAll: (item: ClubTemplateItem, mode: "add" | "replace", maps: readonly number[], applied: LayoutSnapshot, landed: () => void) => Promise<TemplateLoaded | undefined>;
  /**
   * *Save as template* (K9b): the shown map saved under `name`. What was stored; `taken` when the club has a
   * template of that name (said at the field); undefined when it was refused otherwise (the page's error line says
   * why) or not sent because the page is held by a share or a load in flight (the form keeps the name).
   */
  save: (name: string) => Promise<{ saved: TemplateSaved } | { taken: true } | undefined>;
  /**
   * A club template's edit session (K10b, §9 "Editing a template on a map"): the gallery opens by itself once per
   * page load, on the first map that takes a template, with that template's card picked (nothing is written);
   * its card does not offer *Use on all courses* (the map would be left without objects of its own, and a save
   * back would then empty the template); `onLoaded` hears the maps a load of it wrote.
   */
  edit?: { id: string; onLoaded: (maps: readonly number[]) => void } | null;
}

export interface TemplateLoad {
  /** The page a picked template would leave, drawn in place of the stored one; null with none picked. */
  preview: LayoutSnapshot | null;
  /**
   * The shared rows the page draws under a preview onto all courses (K9b): the ones it would keep and the template's
   * as placeholders. Null otherwise: the page draws the rows it has.
   */
  previewShared: readonly SharedPageObject[] | null;
  /** The previewed template: its key, its name (the page's paper line names it) and where it would go. */
  previewed: { ref: string; name: string; target: "map" | "all" } | null;
  /** The gallery is open on the shown map. */
  open: boolean;
  /** The Template section (the gallery closed), or null where there is none. */
  section: ReactNode;
  /** The gallery, which takes the panel's sections' place; null while closed. */
  gallery: ReactNode;
  /** Escape: the save form; else the confirm, then the all-courses block, then the question, then the preview, then the gallery. True when it took the key. */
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
  /** Where the picked template would go: the shown map (and its course's parts), or every course's map (K9b). */
  target: "map" | "all";
  /** The all-courses block lists the maps it writes by name. */
  names: boolean;
}

const CLOSED = { picked: null, other: false, asking: false, armed: null, replace: false, target: "map", names: false } as const;

/** A load's reply as the section's line says it. */
const resultOf = (res: TemplateLoaded, target: "map" | "all", name: string): LoadResult => ({
  target,
  name,
  maps: res.maps.length,
  skipped: res.skipped.map((s) => ({ id: s.id, name: s.name, reason: s.reason, paper: s.paper })),
  skippedImages: res.skippedImages,
  sharedKept: res.sharedKept,
  sharedMade: res.shared.length,
  sharedRemoved: res.removedShared.length,
});

export function useTemplateLoad(a: TemplateLoadArgs): TemplateLoad {
  const { t } = useTranslation("editor");
  const [gallery, setGallery] = useState<Gallery | null>(null);
  const [result, setResult] = useState<(LoadResult & { key: string; of: TemplateLoaded }) | null>(null);
  /** A load on its way: the page it leaves, shown until the load has answered and the page has read again. */
  const [sending, setSending] = useState<{ key: string; snap: LayoutSnapshot; shared: readonly SharedPageObject[] | null } | null>(null);
  /** The lists a load onto all courses is summed up from are being read again (the block was just entered). */
  const [reading, setReading] = useState(0);
  const utils = trpc.useUtils();
  /** *Save as template*'s form, and what the last save stored; both the shown map's. */
  const [saveForm, setSaveForm] = useState<(SaveForm & { key: string }) | null>(null);
  const [savedLine, setSavedLine] = useState<(Omit<SavedResult, "venue"> & { key: string }) | null>(null);
  // The session's one opening of the gallery (K10b): once the first map that takes a template has its page.
  // Kept with the map it was made on and the gallery as it was opened, to know that opening while it is untouched.
  const [editOpened, setEditOpened] = useState<{ seq: number | null; gallery: Gallery } | null>(null);
  const editId = a.edit?.id ?? null;
  if (editId !== null && !editOpened && a.enabled && a.stored && !gallery) {
    const opened: Gallery = { key: a.pageKey, ...CLOSED, picked: { source: "club", id: editId }, other: true };
    setEditOpened({ seq: a.sheetSeq, gallery: opened });
    setGallery(opened);
  }
  const g = a.enabled && gallery && gallery.key === a.pageKey ? gallery : null;
  const open = g !== null;
  const busy = sending !== null;
  const form = a.enabled && saveForm && saveForm.key === a.pageKey ? saveForm : null;
  // Another map, or no map to load onto: the gallery and what the last load said go (state adjusted while rendering,
  // so coming back to the map does not find the gallery open again).
  if (gallery && (!a.enabled || gallery.key !== a.pageKey)) {
    // The session's own opening, not yet touched, on the same map under a key that changed (a course with
    // variations names its variant once the course is read): it is that map's still, and the one opening is not spent.
    if (a.enabled && editOpened && gallery === editOpened.gallery && a.sheetSeq === editOpened.seq) {
      const moved: Gallery = { ...gallery, key: a.pageKey };
      setEditOpened({ seq: editOpened.seq, gallery: moved });
      setGallery(moved);
    } else setGallery(null);
  }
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
  // ─── Onto all courses (K9b) ───
  const shownRow = useMemo(() => (sheetSeq === null ? null : maps?.find((m) => m.seq === sheetSeq) ?? null), [maps, sheetSeq]);
  /** Offered on a course's own map, for a template of the page's paper (another paper's would leave this very map out). */
  const isEdited = (ref: TemplateRef) => editId !== null && ref.source === "club" && ref.id === editId;
  const offersAll = !!pickedItem && !!shownRow && shownRow.kind === "course" && !shownRow.class && shownRow.courseId !== null && pickedItem.paper === storedPaper
    // Not for the template a session edits (K10b): its objects would become shared rows, which a save back leaves out.
    && !isEdited(pickedItem.ref);
  const target: "map" | "all" = g && g.target === "all" && offersAll ? "all" : "map";
  const { courses } = a;
  const all = useMemo(() => {
    if (target !== "all" || !pickedItem || !stored || sheetSeq === null) return null;
    return coursesSummaryOf({ item: pickedItem, shown: { seq: sheetSeq, paper: paperKeyOf(stored.layout), objects: stored.layout.objects.length }, maps: maps ?? [], courses, shared: shared ?? [], graphics: graphicIds });
  }, [target, pickedItem, stored, sheetSeq, maps, courses, shared, graphicIds]);
  /** The shared rows the shown map draws now on the template's paper, in draw order: Add keeps them under the template's. */
  const drawn = useMemo(() => {
    if (target !== "all" || !pickedItem || !shownRow || !shared) return [];
    const scope = { kind: shownRow.kind, courseId: shownRow.courseId, classId: shownRow.class?.seq ?? null };
    return shared.filter((o) => o.paper === pickedItem.paper && pageObjectInScope(o.scope, scope)).sort((x, y) => x.z - y.z || x.id - y.id);
  }, [target, pickedItem, shownRow, shared]);

  // While Add or Replace is asked the page shows Add, and Replace while the pointer or the focus is on that button.
  const mode: "add" | "replace" = g && (target === "all" ? all?.replaces === true : g.asking) && (g.replace || g.armed === "replace") ? "replace" : "add";
  const previewNow = useMemo(() => {
    if (!open || !pickedItem || !stored) return null;
    if (target === "all") return previewOnCoursesOf(stored, pickedItem, mode, graphicIds, drawn);
    return { snap: previewOf(stored, pickedItem, mode, graphicIds), shared: null };
  }, [open, pickedItem, stored, target, mode, graphicIds, drawn]);
  const mine = sending && sending.key === a.pageKey ? sending : null;
  const preview = mine ? mine.snap : previewNow?.snap ?? null;
  const previewShared = mine ? mine.shared : previewNow?.shared ?? null;

  // The keyboard's place (the gallery takes the panel, so its opener is unmounted): the gallery's close button as
  // it opens, the opener again when the gallery is closed by hand or by a load; not when the map changes under it.
  // Once per opening and per closing by hand or by a load (a count, so a later remount of the panel takes nothing).
  // The save form the same way: its name field as it opens (and after a taken name), its opener as it closes.
  // The all-courses block the same way: its first control as it opens, *Use on all courses…* again as it is left.
  type FocusTo = "close" | "opener" | "name" | "saver" | "all" | "useAll";
  const openerRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const saverRef = useRef<HTMLButtonElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const allRef = useRef<HTMLButtonElement>(null);
  const useAllRef = useRef<HTMLButtonElement>(null);
  const [focus, setFocus] = useState<{ n: number; to: FocusTo }>({ n: 0, to: "opener" });
  useEffect(() => {
    if (focus.n === 0) return;
    ({ close: closeRef, opener: openerRef, name: nameRef, saver: saverRef, all: allRef, useAll: useAllRef })[focus.to].current?.focus();
  }, [focus]);
  const focusOn = useCallback((to: FocusTo) => setFocus((f) => ({ n: f.n + 1, to })), []);

  const patch = useCallback((next: Partial<Gallery>) => setGallery((was) => (was ? { ...was, ...next } : was)), []);
  const { pageKey, load } = a;
  const onEditLoaded = a.edit?.onLoaded;
  const send = useCallback(async (item: ClubTemplateItem, how: "add" | "replace", parts: readonly number[], changePaper: boolean) => {
    if (!stored) return;
    // The page the load leaves, with ids of its own: shown until the page has read the stored one.
    const applied = previewOf(stored, item, how, graphicIds, () => crypto.randomUUID());
    setSending({ key: pageKey, snap: applied, shared: null });
    let res: TemplateLoaded | undefined;
    try {
      res = await load(item, how, parts, changePaper, applied);
    } finally {
      setSending(null);
    }
    // Not loaded as far as this page knows: the card stays picked and the confirm starts over.
    if (!res) { patch({ armed: null }); return; }
    setResult({ key: pageKey, of: res, ...resultOf(res, "map", templateName(item, t)) });
    if (editId !== null && item.ref.source === "club" && item.ref.id === editId) onEditLoaded?.(res.maps.map((m) => m.id));
    focusOn("opener");
    setGallery(null);
  }, [stored, graphicIds, pageKey, load, patch, t, focusOn, editId, onEditLoaded]);

  /** The lists a load onto all courses is summed up from, read again: what it will write is said from what is stored now. */
  const readLists = useCallback(() => {
    setReading((n) => n + 1);
    void Promise.all([utils.courseMap.list.invalidate(), utils.pageObject.list.invalidate(), utils.course.list.invalidate()])
      .catch(() => undefined)
      .finally(() => setReading((n) => n - 1));
  }, [utils]);
  const { loadAll } = a;
  const sendAll = useCallback(async (item: ClubTemplateItem, how: "add" | "replace", written: readonly number[]) => {
    if (!stored) return;
    // The page the load leaves: the map's own objects (none under Replace), and the template's as shared rows,
    // placeholders until the load has answered with the stored ones.
    const applied = previewOnCoursesOf(stored, item, how, graphicIds, drawn);
    setSending({ key: pageKey, snap: applied.snap, shared: applied.shared });
    let res: TemplateLoaded | undefined;
    try {
      res = await loadAll(item, how, written, applied.snap, () => setSending((s) => (s ? { ...s, shared: null } : s)));
    } finally {
      setSending(null);
    }
    // Not loaded as far as this page knows: the card stays picked, the confirm starts over, and what it would write is read again.
    if (!res) { patch({ armed: null }); readLists(); return; }
    setResult({ key: pageKey, of: res, ...resultOf(res, "all", templateName(item, t)) });
    focusOn("opener");
    setGallery(null);
  }, [stored, graphicIds, drawn, pageKey, loadAll, patch, readLists, t, focusOn]);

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

  /**
   * A button of the all-courses block. The load cannot be undone, so it always goes on a second click of the same
   * button, one of its own: the first arms it, and the second click of a double-click is not the confirm.
   */
  const onUseAll = useCallback((button: ArmedButton, again: boolean) => {
    if (!g || target !== "all" || !pickedItem || !all || busy || reading > 0 || all.writes.length === 0) return;
    // Add or Replace only where there is something to replace; a plain *Use* only where there is not.
    if ((button === "use") === all.replaces) return;
    if (g.armed !== button) { patch({ armed: button }); return; }
    if (again) return;
    void sendAll(pickedItem, button === "replace" ? "replace" : "add", all.writes.map((w) => w.seq));
  }, [g, target, pickedItem, all, busy, reading, patch, sendAll]);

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
    else if (g.target === "all") { patch({ target: "map", replace: false, names: false }); focusOn("useAll"); }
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
        onOpen={() => { focusOn("close"); setSaveForm(null); setSavedLine(null); setResult(null); setGallery({ key: pageKey, ...CLOSED }); }} result={result && result.key === pageKey ? result : null} />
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
      onPick={(item) => patch({ ...CLOSED, other: g.other, picked: sameRef(picked, item.ref) ? null : item.ref })}
      pickedItem={pickedItem}
      summary={summary}
      mapName={mapName}
      asking={g.asking}
      armed={g.armed}
      busy={busy}
      onUse={onUse}
      onReplaceHover={(on) => patch({ replace: on })}
      all={{
        offered: offersAll,
        summary: target === "all" ? all : null,
        reading: reading > 0,
        namesOpen: g.names,
        onNames: () => patch({ names: !g.names }),
        onEnter: () => { patch({ target: "all", asking: false, armed: null, replace: false, names: false }); readLists(); focusOn("all"); },
        onLeave: () => { patch({ target: "map", armed: null, replace: false, names: false }); focusOn("useAll"); },
        onUse: onUseAll,
      }}
      closeRef={closeRef}
      allRef={allRef}
      useAllRef={useAllRef}
      onClose={() => { focusOn("opener"); setGallery(null); }}
      imageUrl={imageUrl}
    />
  ) : null;

  return {
    preview,
    previewShared: preview ? previewShared : null,
    previewed: preview && pickedItem ? { ref: refKey(pickedItem.ref), name: templateName(pickedItem, t), target } : null,
    open,
    section,
    gallery: galleryNode,
    escape,
    takesTab: open || form !== null,
    forget,
  };
}
