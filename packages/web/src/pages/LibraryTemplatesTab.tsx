import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { ClubTemplateItem, PaperOrientation, TemplateRef } from "@oxygen/shared";
import { trpc } from "../lib/trpc";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { templateEditHref } from "../lib/editor/layout-href";
import { TemplateCard } from "../components/TemplateCard";
import {
  NEW_TEMPLATE_PAPERS,
  TEMPLATE_NAME_MAX,
  blankTemplateOf,
  builtinNameKey,
  clubGraphicThumbUrl,
  copyNameOf,
  eventChoicesOf,
  isNameTaken,
  libraryGroupsOf,
  libraryOffers,
  paperOfKey,
  refKey,
  sameRef,
  templateHolds,
  type NewTemplatePaper,
} from "../lib/template-library";

/**
 * The panel's form while it is open. With a name field: a rename of the picked row, the name of a copy of the
 * picked template, or a new template (K10b: its paper too, and the event whose map it is filled on). Without:
 * *Edit on a map* (K10b), which only asks the event.
 */
type PanelForm =
  | {
      kind: "rename" | "duplicate";
      name: string;
      /** The name the club refused as taken; typing takes the line away. */
      taken: string | null;
    }
  | { kind: "new"; name: string; taken: string | null; paper: NewTemplatePaper; orientation: PaperOrientation; event: string | null }
  | { kind: "edit"; event: string | null };
type FormKind = PanelForm["kind"];

/** Where the keyboard goes after the next render: into the form's first field as it opens, back to its opener as it closes. */
type FocusTarget = "field" | "event" | FormKind;

/** Today as the events' dates are written, in the browser's own day. */
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const codeOf = (error: unknown): string | null => {
  const code = (error as { data?: { code?: unknown } | null } | null)?.data?.code;
  return typeof code === "string" ? code : null;
};
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
/**
 * A held key is one press: its repeats do nothing. Without this a held Enter on *Duplicate* opens the form, sends
 * it with the name nobody read, lands on the copy's button and starts over.
 */
const oncePerPress = (e: KeyboardEvent) => {
  if (e.repeat && (e.key === "Enter" || e.key === " ")) e.preventDefault();
};

/**
 * The club's Map templates page (docs/course-layout.md §9 "The club's page"; slice K row K10a): the library as
 * cards by paper, the picked one larger in a panel docked beside them, and Rename, Duplicate and Delete there.
 * Nothing opens over the page: no dialog, the explanations behind one info button, Delete on a second click of
 * the same button.
 *
 * The page has no map, so what a template holds is changed on a map of an event (K10b, "Editing a template on a
 * map"): *New* stores a blank template and *Edit on a map* writes nothing, and both open Layout mode on the
 * event picked in the panel with the template's edit session (`templateEditHref`). Not on a phone, where the
 * editor has no Layout mode.
 */
export function LibraryTemplatesTab() {
  const { t, i18n } = useTranslation("library");
  const { t: te } = useTranslation("editor");
  const utils = trpc.useUtils();
  const navigate = useNavigate();
  const phone = useMediaQuery("(max-width: 639px)");
  // The list answers every template whole and is the club's: read as the tab opens and when the window gets the
  // focus again, never restored from the persisted cache (`cache-scope.ts`).
  const list = trpc.clubTemplate.list.useQuery(undefined, { staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: "always" });
  const graphics = trpc.clubTemplate.graphics.useQuery(undefined, { staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: "always" });
  const update = trpc.clubTemplate.update.useMutation();
  const duplicate = trpc.clubTemplate.duplicate.useMutation();
  const remove = trpc.clubTemplate.remove.useMutation();
  const create = trpc.clubTemplate.create.useMutation();
  /** A write and the read after it: the page is held until what it shows is what is stored. */
  const [working, setWorking] = useState(false);
  const busy = working || update.isPending || duplicate.isPending || remove.isPending || create.isPending;

  const [picked, setPicked] = useState<TemplateRef | null>(null);
  const [form, setForm] = useState<PanelForm | null>(null);
  // The events a template can be edited on: read when a form that asks one opens.
  const asksEvent = form?.kind === "new" || form?.kind === "edit";
  const eventList = trpc.competition.list.useQuery(undefined, { enabled: asksEvent, staleTime: 60_000 });
  const events = useMemo(() => (eventList.data ? eventChoicesOf(eventList.data, today()) : null), [eventList.data]);
  // The form starts on the next event to come once the list is read (state adjusted while rendering); a pick stays.
  if (form && (form.kind === "new" || form.kind === "edit") && form.event === null && events?.initial) setForm({ ...form, event: events.initial });
  const [armed, setArmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Pictures the last copy left out, said at the copy until another card is picked. */
  const [skipped, setSkipped] = useState<{ ref: TemplateRef; count: number } | null>(null);
  const [infoOpen, setInfoOpen] = useState(false);

  const fieldRef = useRef<HTMLInputElement>(null);
  const renameRef = useRef<HTMLButtonElement>(null);
  const duplicateRef = useRef<HTMLButtonElement>(null);
  const newRef = useRef<HTMLButtonElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const eventRef = useRef<HTMLSelectElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const focusNext = useRef<FocusTarget | null>(null);
  /** A card was just picked: bring the panel into view where it is not (a phone, where it stands above the cards). */
  const showPanel = useRef(false);
  useEffect(() => {
    if (showPanel.current) {
      showPanel.current = false;
      // Only where the panel is not docked: beside the cards it sticks to the window and is in view already, and
      // a scroll there would move the cards under the pointer.
      const panel = panelRef.current;
      if (panel && getComputedStyle(panel).position !== "sticky") panel.scrollIntoView({ block: "nearest" });
    }
    const target = focusNext.current;
    if (!target) return;
    // Asked once: a target that is not on the page now (its row went with the read) is not focused later.
    focusNext.current = null;
    const el = { field: fieldRef, event: eventRef, rename: renameRef, duplicate: duplicateRef, new: newRef, edit: editRef }[target].current;
    if (!el) return;
    el.focus();
    if (target === "field") fieldRef.current?.select();
  });

  const items = list.data ?? null;
  const groups = useMemo(() => (items ? libraryGroupsOf(items) : null), [items]);
  const item = useMemo(() => items?.find((i) => sameRef(i.ref, picked)) ?? null, [items, picked]);
  const versions = useMemo(() => (graphics.data ? new Map(graphics.data.map((g) => [g.id, g.version])) : null), [graphics.data]);
  const imageUrl = useCallback(
    (graphicId: number) => {
      const version = versions?.get(graphicId);
      return version === undefined ? null : clubGraphicThumbUrl(graphicId, version);
    },
    [versions],
  );

  const nameOf = (i: Pick<ClubTemplateItem, "ref" | "name">) => (i.ref.source === "builtin" ? te(builtinNameKey(i.ref.id)) : i.name);
  const paperLabel = (key: string) => {
    const p = paperOfKey(key);
    return `${p.size} · ${te(p.orientation === "landscape" ? "layoutLandscape" : "layoutPortrait")}`;
  };
  const read = () => Promise.all([utils.clubTemplate.list.invalidate(), utils.clubTemplate.graphics.invalidate()]);

  const pick = (next: ClubTemplateItem) => {
    const drop = sameRef(picked, next.ref);
    setPicked(drop ? null : next.ref);
    showPanel.current = !drop;
    setForm(null);
    setArmed(false);
    setError(null);
    setSkipped(null);
  };

  const openForm = (kind: "rename" | "duplicate") => {
    if (!item) return;
    const name = kind === "rename" ? item.name : copyNameOf(nameOf(item), t("templateCopyWord"), (items ?? []).filter((i) => i.ref.source === "club").map((i) => i.name));
    setForm({ kind, name, taken: null });
    setArmed(false);
    setError(null);
    focusNext.current = "field";
  };
  /** *New*: the panel is the form's, so no card stays picked. */
  const openNew = () => {
    setPicked(null);
    setSkipped(null);
    setForm({ kind: "new", name: "", taken: null, paper: "A4", orientation: "portrait", event: events?.initial ?? null });
    setArmed(false);
    setError(null);
    focusNext.current = "field";
  };
  const openEdit = () => {
    if (!item || item.ref.source !== "club") return;
    setForm({ kind: "edit", event: events?.initial ?? null });
    setArmed(false);
    setError(null);
    focusNext.current = "event";
  };
  const closeForm = (kind: FormKind) => {
    setForm(null);
    focusNext.current = kind;
  };

  /** A write the server refused: a taken name at the field, a row that is gone said and the list read again, anything else in the server's words. */
  const refused = async (e: unknown, name: string) => {
    if (isNameTaken(e)) {
      setForm((f) => (f && f.kind !== "edit" ? { ...f, taken: name } : f));
      focusNext.current = "field";
      return;
    }
    if (codeOf(e) === "NOT_FOUND") {
      setError(t("templateGone"));
      setForm(null);
      await read();
      return;
    }
    setError(messageOf(e));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!form || busy) return;
    if (form.kind === "edit") {
      // Nothing is written: the editor opens on the event with the template's edit session.
      if (item?.ref.source === "club" && form.event) void navigate(templateEditHref(form.event, item.ref.id));
      return;
    }
    const name = form.name.trim();
    if (!name) return;
    if (form.kind === "new") {
      if (!form.event) return;
      setError(null);
      setWorking(true);
      try {
        // One write, a blank template; it is filled on a map of the event, where the editor opens now.
        const made = await create.mutateAsync({ name, template: blankTemplateOf(form.paper, form.orientation) });
        if (made.template.ref.source === "club") void navigate(templateEditHref(form.event, made.template.ref.id));
      } catch (e) {
        await refused(e, name);
      } finally {
        setWorking(false);
      }
      return;
    }
    if (!item) return;
    setError(null);
    setWorking(true);
    try {
      if (form.kind === "rename") {
        if (item.ref.source !== "club") return;
        // The name only, never the template: a rename cannot store over what another browser changed in it.
        if (name !== item.name) await update.mutateAsync({ id: item.ref.id, name });
        await read();
        closeForm("rename");
      } else {
        const made = await duplicate.mutateAsync({ from: item.ref, name });
        await read();
        setPicked(made.template.ref);
        setSkipped(made.skippedImages > 0 ? { ref: made.template.ref, count: made.skippedImages } : null);
        closeForm("duplicate");
      }
    } catch (e) {
      await refused(e, name);
    } finally {
      setWorking(false);
    }
  };

  /** Delete: the first click arms, a second separate click sends. `again`: a later click of a multi-click, which never confirms. */
  const onDelete = async (again: boolean) => {
    if (!item || item.ref.source === "builtin" || busy) return;
    if (!armed) {
      if (again) return;
      setArmed(true);
      setForm(null);
      setError(null);
      return;
    }
    if (again) return;
    setArmed(false);
    setWorking(true);
    try {
      try {
        await remove.mutateAsync({ ref: item.ref });
      } catch (e) {
        // Already gone is what was asked for.
        if (codeOf(e) !== "NOT_FOUND") {
          setError(messageOf(e));
          return;
        }
      }
      setPicked(null);
      setSkipped(null);
      await read();
    } finally {
      setWorking(false);
    }
  };

  const card = (i: ClubTemplateItem) => {
    const on = sameRef(picked, i.ref);
    const name = nameOf(i);
    return (
      <li key={refKey(i.ref)}>
        <button
          type="button"
          data-testid="library-template-card"
          data-ref={refKey(i.ref)}
          data-source={i.ref.source}
          aria-pressed={on}
          disabled={busy}
          onClick={() => pick(i)}
          className={`w-full rounded-lg border bg-white p-2 text-left cursor-pointer disabled:opacity-50 ${on ? "border-blue-500 ring-2 ring-blue-200" : "border-slate-200 hover:border-slate-300"}`}
        >
          <span className="flex h-32 items-center justify-center rounded bg-slate-100 p-1">
            <TemplateCard template={i.template} imageUrl={imageUrl} className="max-h-full max-w-full shadow-sm" />
          </span>
          <span className="mt-2 flex items-baseline gap-2">
            <span className="min-w-0 truncate text-sm text-slate-800">{name}</span>
            {i.ref.source === "legacy" && (
              <span data-testid="library-template-old" className="flex-none rounded bg-slate-100 px-1.5 text-[11px] text-slate-500">
                {t("templateOld")}
              </span>
            )}
          </span>
        </button>
      </li>
    );
  };
  const cards = (of: readonly ClubTemplateItem[], testId: string): ReactNode =>
    of.length > 0 && (
      <ul data-testid={testId} className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {of.map(card)}
      </ul>
    );

  const offers = item ? libraryOffers(item.ref) : null;
  const holds = item ? templateHolds(item.template, versions) : null;
  const places = holds
    ? [holds.block ? t("templatePlacesBlock") : null, holds.frame ? t("templatePlacesFrame") : null, holds.marginMm !== null ? t("templatePlacesMargin", { mm: holds.marginMm }) : null].filter((p): p is string => p !== null)
    : [];
  const actionClass = "rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50";
  const row = (label: string, value: ReactNode, testId: string) => (
    <div className="flex gap-2">
      <dt className="w-28 flex-none text-slate-500">{label}</dt>
      <dd data-testid={testId} className="min-w-0 text-slate-800">
        {value}
      </dd>
    </div>
  );

  /** A form's name field, with the line for a name the club already has. */
  const nameField = (f: Extract<PanelForm, { name: string }>, label: string) => (
    <>
      <label className="block text-sm text-slate-600">
        {label}
        <input
          ref={fieldRef}
          data-testid="library-template-form-name"
          value={f.name}
          maxLength={TEMPLATE_NAME_MAX}
          readOnly={busy}
          aria-invalid={f.taken !== null}
          aria-describedby={f.taken !== null ? "library-template-form-taken" : undefined}
          onChange={(e) => setForm({ ...f, name: e.target.value, taken: null })}
          onKeyDown={(e) => {
            // A held Enter does not send (Space repeats as in any field).
            if (e.repeat && e.key === "Enter") e.preventDefault();
          }}
          className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-900"
        />
      </label>
      {f.taken !== null && (
        <p id="library-template-form-taken" data-testid="library-template-form-taken" role="alert" className="mt-1 text-sm text-red-600">
          {t("templateNameTaken", { name: f.taken })}
        </p>
      )}
    </>
  );
  const selectClass = "mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 disabled:opacity-50";
  /** The event whose map the template is edited on (K10b): every event of the list, the next to come first picked. */
  const eventField = (f: Extract<PanelForm, { event: string | null }>) => (
    <label className="mt-2 block text-sm text-slate-600">
      {t("templateEvent")}
      <select
        ref={eventRef}
        data-testid="library-template-form-event"
        data-count={events?.events.length ?? ""}
        value={f.event ?? ""}
        aria-disabled={busy}
        onChange={(e) => {
          if (!busy && e.target.value) setForm({ ...f, event: e.target.value });
        }}
        className={selectClass}
      >
        {!events && <option value="">{t(eventList.isError ? "templateEventsFailed" : "templateEventsLoading")}</option>}
        {events?.events.length === 0 && <option value="">{t("templateEventsNone")}</option>}
        {events?.events.map((e) => (
          <option key={e.nameId} value={e.nameId}>
            {e.name} · {e.date.slice(0, 10)}
          </option>
        ))}
      </select>
    </label>
  );
  const formButtons = (kind: FormKind, label: string, ready: boolean) => (
    <div className="mt-2 flex gap-2">
      <button type="submit" data-testid="library-template-form-submit" disabled={busy || !ready} onKeyDown={oncePerPress} className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm text-white hover:bg-blue-700 cursor-pointer disabled:opacity-50">
        {label}
      </button>
      <button type="button" data-testid="library-template-form-cancel" disabled={busy} onClick={() => closeForm(kind)} onKeyDown={oncePerPress} className={actionClass}>
        {t("templateCancel")}
      </button>
    </div>
  );
  /** Escape closes a form; not during a write, whose answer (a taken name) needs the form to be said in. */
  const escapeCloses = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !busy && form) closeForm(form.kind);
  };

  return (
    <div data-testid="library-templates-tab" data-count={items?.length ?? ""} data-reading={list.isFetching || graphics.isFetching ? "true" : "false"}>
      <div className="mb-4 flex items-start gap-2">
        {!phone && (
          <button ref={newRef} type="button" data-testid="library-template-new" disabled={busy || form?.kind === "new"} onClick={openNew} onKeyDown={oncePerPress} className={`flex-none ${actionClass}`}>
            {t("templateNew")}
          </button>
        )}
        <button
          type="button"
          data-testid="library-templates-info"
          aria-expanded={infoOpen}
          aria-label={t("templatesInfo")}
          title={t("templatesInfo")}
          onClick={() => setInfoOpen((open) => !open)}
          className="flex h-6 w-6 flex-none items-center justify-center rounded-full border border-slate-300 bg-white text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
        >
          i
        </button>
        {infoOpen && (
          <div data-testid="library-templates-info-text" className="space-y-2 text-sm text-slate-600">
            <p>{t("templatesInfoText")}</p>
            <p>{t("templatesInfoEdit")}</p>
            <p>{t("templatesInfoWrites")}</p>
          </div>
        )}
      </div>

      {error && (
        <p data-testid="library-templates-error" role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}
      {!items && !list.isError && <p className="text-sm text-slate-500">{t("templatesLoading")}</p>}
      {list.isError && !items && (
        <p data-testid="library-templates-failed" className="text-sm text-red-600">
          {t("templatesFailed")}
        </p>
      )}
      {graphics.isError && !graphics.data && (
        <p data-testid="library-templates-pictures-failed" className="mb-4 text-sm text-amber-700">
          {t("templatesPicturesFailed")}
        </p>
      )}

      <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
        <aside
          ref={panelRef}
          data-testid="library-template-panel"
          aria-label={t("templatePanel")}
          data-ref={item ? refKey(item.ref) : ""}
          data-missing={holds?.missing ?? ""}
          className="order-first rounded-xl border border-slate-200 bg-white p-4 lg:sticky lg:top-4 lg:order-last lg:w-80 lg:flex-none"
        >
          {form?.kind === "new" ? (
            <form data-testid="library-template-form" data-kind="new" onSubmit={(e) => void submit(e)} onKeyDown={escapeCloses}>
              <div className="flex max-h-80 items-center justify-center rounded bg-slate-100 p-2">
                <TemplateCard template={blankTemplateOf(form.paper, form.orientation)} imageUrl={imageUrl} className="max-h-72 max-w-full shadow" />
              </div>
              <h3 className="mb-2 mt-3 text-base font-semibold text-slate-900">{t("templateNew")}</h3>
              {nameField(form, t("templateName"))}
              <div className="mt-2 flex gap-2">
                <label className="block min-w-0 flex-1 text-sm text-slate-600">
                  {t("templatePaper")}
                  <select
                    data-testid="library-template-form-paper"
                    value={form.paper}
                    aria-disabled={busy}
                    onChange={(e) => {
                      const paper = NEW_TEMPLATE_PAPERS.find((p) => p === e.target.value);
                      if (!busy && paper) setForm({ ...form, paper });
                    }}
                    className={selectClass}
                  >
                    {NEW_TEMPLATE_PAPERS.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block min-w-0 flex-1 text-sm text-slate-600">
                  {t("templateOrientation")}
                  <select
                    data-testid="library-template-form-orientation"
                    value={form.orientation}
                    aria-disabled={busy}
                    onChange={(e) => {
                      if (!busy) setForm({ ...form, orientation: e.target.value === "landscape" ? "landscape" : "portrait" });
                    }}
                    className={selectClass}
                  >
                    <option value="portrait">{te("layoutPortrait")}</option>
                    <option value="landscape">{te("layoutLandscape")}</option>
                  </select>
                </label>
              </div>
              {eventField(form)}
              {formButtons("new", t("templateNewSubmit"), form.name.trim() !== "" && form.event !== null)}
            </form>
          ) : !item || !offers || !holds ? (
            <p data-testid="library-template-panel-empty" className="text-sm text-slate-500">
              {t("templatePanelEmpty")}
            </p>
          ) : (
            <>
              <div className="flex max-h-80 items-center justify-center rounded bg-slate-100 p-2">
                <TemplateCard template={item.template} imageUrl={imageUrl} className="max-h-72 max-w-full shadow" />
              </div>
              {form && form.kind !== "edit" ? (
                <form data-testid="library-template-form" data-kind={form.kind} className="mt-3" onSubmit={(e) => void submit(e)} onKeyDown={escapeCloses}>
                  {nameField(form, t(form.kind === "rename" ? "templateName" : "templateCopyName"))}
                  {formButtons(form.kind, t(form.kind === "rename" ? "templateSave" : "templateMakeCopy"), form.name.trim() !== "")}
                </form>
              ) : (
                <h3 data-testid="library-template-panel-name" className="mt-3 break-words text-base font-semibold text-slate-900">
                  {nameOf(item)}
                </h3>
              )}
              <dl className="mt-3 space-y-1 text-sm">
                {row(t("templatePaper"), paperLabel(item.paper), "library-template-panel-paper")}
                {row(
                  t("templateChanged"),
                  item.updatedAt ? new Date(item.updatedAt).toLocaleDateString(i18n.language, { dateStyle: "medium" }) : t("templateBuiltin"),
                  "library-template-panel-changed",
                )}
                {row(t("templateObjects"), holds.objects, "library-template-panel-objects")}
                {holds.pictures > 0 && row(t("templatePictures"), holds.pictures, "library-template-panel-pictures")}
                {row(t("templatePlaces"), places.length > 0 ? places.join(", ") : t("templatePlacesNothing"), "library-template-panel-places")}
              </dl>
              {holds.missing !== null && holds.missing > 0 && (
                <p data-testid="library-template-panel-missing" className="mt-2 text-sm text-amber-700">
                  {t("templateMissing", { count: holds.missing })}
                </p>
              )}
              {skipped && sameRef(skipped.ref, item.ref) && (
                <p data-testid="library-template-copy-skipped" data-count={skipped.count} className="mt-2 text-sm text-amber-700">
                  {t("templateCopySkipped", { count: skipped.count })}
                </p>
              )}
              {form?.kind === "edit" && (
                <form data-testid="library-template-form" data-kind="edit" className="mt-3" onSubmit={(e) => void submit(e)} onKeyDown={escapeCloses}>
                  {eventField(form)}
                  {formButtons("edit", t("templateEditSubmit"), form.event !== null)}
                </form>
              )}
              {!form && (
                <div className="mt-4 space-y-2">
                  <div className="flex flex-wrap gap-2">
                    {offers.edit && !phone && (
                      <button ref={editRef} type="button" data-testid="library-template-edit" disabled={busy} onClick={openEdit} onKeyDown={oncePerPress} className={actionClass}>
                        {t("templateEdit")}
                      </button>
                    )}
                    {offers.rename && (
                      <button ref={renameRef} type="button" data-testid="library-template-rename" disabled={busy} onClick={() => openForm("rename")} onKeyDown={oncePerPress} className={actionClass}>
                        {t("templateRename")}
                      </button>
                    )}
                    <button ref={duplicateRef} type="button" data-testid="library-template-duplicate" disabled={busy} onClick={() => openForm("duplicate")} onKeyDown={oncePerPress} className={actionClass}>
                      {t("templateDuplicate")}
                    </button>
                  </div>
                  {offers.remove && (
                    // On a line of its own at the panel's width: the button stays under the pointer as its words change, so
                    // the confirm is a click on the same spot and a double-click's second click lands on it (and is not one).
                    <button
                      type="button"
                      data-testid="library-template-delete"
                      data-armed={armed ? "true" : "false"}
                      disabled={busy}
                      onClick={(e) => void onDelete(e.detail > 1)}
                      onKeyDown={(e) => {
                        // A held key's repeats never confirm.
                        oncePerPress(e);
                        if (e.key === "Escape") setArmed(false);
                      }}
                      onBlur={() => setArmed(false)}
                      className={`block w-full rounded-lg border px-3 py-1.5 text-left text-sm cursor-pointer disabled:opacity-50 ${armed ? "border-red-500 bg-red-600 text-white hover:bg-red-700" : "border-red-200 bg-white text-red-700 hover:bg-red-50"}`}
                    >
                      {armed ? t("templateDeleteConfirm") : t("templateDelete")}
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </aside>

        <div className="min-w-0 flex-1 space-y-6">
          {(groups ?? []).map((g) => (
            <section key={g.paper} data-testid="library-templates-group" data-paper={g.paper}>
              <h2 className="mb-2 text-sm font-semibold text-slate-700">{paperLabel(g.paper)}</h2>
              {cards(g.club, "library-templates-club")}
              {g.builtin.length > 0 && (
                <>
                  <h3 className={`mb-2 text-xs uppercase tracking-wide text-slate-400 ${g.club.length > 0 ? "mt-3" : ""}`}>{te("layoutTemplatesOxygen")}</h3>
                  {cards(g.builtin, "library-templates-builtin")}
                </>
              )}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
