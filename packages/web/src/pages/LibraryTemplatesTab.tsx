import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { ClubTemplateItem, TemplateRef } from "@oxygen/shared";
import { trpc } from "../lib/trpc";
import { TemplateCard } from "../components/TemplateCard";
import {
  TEMPLATE_NAME_MAX,
  builtinNameKey,
  clubGraphicThumbUrl,
  copyNameOf,
  isNameTaken,
  libraryGroupsOf,
  libraryOffers,
  paperOfKey,
  refKey,
  sameRef,
  templateHolds,
} from "../lib/template-library";

/** The panel's name field while it is open: a rename of the picked row, or the name of a copy of the picked template. */
interface NameForm {
  kind: "rename" | "duplicate";
  name: string;
  /** The name the club refused as taken; typing takes the line away. */
  taken: string | null;
}

/** Where the keyboard goes after the next render: into the field as a form opens, back to its opener as it closes. */
type FocusTarget = "field" | "rename" | "duplicate";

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
 * No event and no map: making a template and changing what one holds are Layout mode's. Nothing opens over the
 * page: no dialog, the explanations behind one info button, Delete on a second click of the same button.
 */
export function LibraryTemplatesTab() {
  const { t, i18n } = useTranslation("library");
  const { t: te } = useTranslation("editor");
  const utils = trpc.useUtils();
  // The list answers every template whole and is the club's: read as the tab opens and when the window gets the
  // focus again, never restored from the persisted cache (`cache-scope.ts`).
  const list = trpc.clubTemplate.list.useQuery(undefined, { staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: "always" });
  const graphics = trpc.clubTemplate.graphics.useQuery(undefined, { staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: "always" });
  const update = trpc.clubTemplate.update.useMutation();
  const duplicate = trpc.clubTemplate.duplicate.useMutation();
  const remove = trpc.clubTemplate.remove.useMutation();
  /** A write and the read after it: the page is held until what it shows is what is stored. */
  const [working, setWorking] = useState(false);
  const busy = working || update.isPending || duplicate.isPending || remove.isPending;

  const [picked, setPicked] = useState<TemplateRef | null>(null);
  const [form, setForm] = useState<NameForm | null>(null);
  const [armed, setArmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Pictures the last copy left out, said at the copy until another card is picked. */
  const [skipped, setSkipped] = useState<{ ref: TemplateRef; count: number } | null>(null);
  const [infoOpen, setInfoOpen] = useState(false);

  const fieldRef = useRef<HTMLInputElement>(null);
  const renameRef = useRef<HTMLButtonElement>(null);
  const duplicateRef = useRef<HTMLButtonElement>(null);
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
    const el = target === "field" ? fieldRef.current : target === "rename" ? renameRef.current : duplicateRef.current;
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

  const openForm = (kind: NameForm["kind"]) => {
    if (!item) return;
    const name = kind === "rename" ? item.name : copyNameOf(nameOf(item), t("templateCopyWord"), (items ?? []).filter((i) => i.ref.source === "club").map((i) => i.name));
    setForm({ kind, name, taken: null });
    setArmed(false);
    setError(null);
    focusNext.current = "field";
  };
  const closeForm = (kind: NameForm["kind"]) => {
    setForm(null);
    focusNext.current = kind;
  };

  /** A write the server refused: a taken name at the field, a row that is gone said and the list read again, anything else in the server's words. */
  const refused = async (e: unknown, name: string) => {
    if (isNameTaken(e)) {
      setForm((f) => (f ? { ...f, taken: name } : f));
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
    if (!form || !item || busy) return;
    const name = form.name.trim();
    if (!name) return;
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

  return (
    <div data-testid="library-templates-tab" data-count={items?.length ?? ""} data-reading={list.isFetching || graphics.isFetching ? "true" : "false"}>
      <div className="mb-4 flex items-start gap-2">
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
          {!item || !offers || !holds ? (
            <p data-testid="library-template-panel-empty" className="text-sm text-slate-500">
              {t("templatePanelEmpty")}
            </p>
          ) : (
            <>
              <div className="flex max-h-80 items-center justify-center rounded bg-slate-100 p-2">
                <TemplateCard template={item.template} imageUrl={imageUrl} className="max-h-72 max-w-full shadow" />
              </div>
              {form ? (
                <form data-testid="library-template-form" data-kind={form.kind} className="mt-3" onSubmit={(e) => void submit(e)}>
                  <label className="block text-sm text-slate-600">
                    {t(form.kind === "rename" ? "templateName" : "templateCopyName")}
                    <input
                      ref={fieldRef}
                      data-testid="library-template-form-name"
                      value={form.name}
                      maxLength={TEMPLATE_NAME_MAX}
                      readOnly={busy}
                      aria-invalid={form.taken !== null}
                      aria-describedby={form.taken !== null ? "library-template-form-taken" : undefined}
                      onChange={(e) => setForm({ ...form, name: e.target.value, taken: null })}
                      onKeyDown={(e) => {
                        // A held Enter does not send (Space repeats as in any field).
                        if (e.repeat && e.key === "Enter") e.preventDefault();
                        // Not during a write: its answer (a taken name) needs the form to be said in.
                        if (e.key === "Escape" && !busy) closeForm(form.kind);
                      }}
                      className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-900"
                    />
                  </label>
                  {form.taken !== null && (
                    <p id="library-template-form-taken" data-testid="library-template-form-taken" role="alert" className="mt-1 text-sm text-red-600">
                      {t("templateNameTaken", { name: form.taken })}
                    </p>
                  )}
                  <div className="mt-2 flex gap-2">
                    <button type="submit" data-testid="library-template-form-submit" disabled={busy || !form.name.trim()} onKeyDown={oncePerPress} className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm text-white hover:bg-blue-700 cursor-pointer disabled:opacity-50">
                      {t(form.kind === "rename" ? "templateSave" : "templateMakeCopy")}
                    </button>
                    <button type="button" data-testid="library-template-form-cancel" disabled={busy} onClick={() => closeForm(form.kind)} onKeyDown={oncePerPress} className={actionClass}>
                      {t("templateCancel")}
                    </button>
                  </div>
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
              {!form && (
                <div className="mt-4 space-y-2">
                  <div className="flex flex-wrap gap-2">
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
