import { editorSearchFor } from "./url";

/** The editor's Layout mode on a map (docs/course-layout.md §4), in the editor's own URL form (F31). */
export function layoutEditorHref(nameId: string, target: { sheet: number }, courseSeq?: number | null): string {
  const q = editorSearchFor({ course: courseSeq ?? null, mode: "layout", view: "course", variantKey: null, layout: target });
  return `/${encodeURIComponent(nameId)}/course-editor?${q}`;
}

/**
 * Where the retired Maps and Map templates pages send an old link (E-pages;
 * docs/course-maps.md "Where sheets and templates are managed"): `/maps` →
 * the Courses page (its `?course=` is the Courses page's too), `/map-templates`
 * → Layout mode (a `?template=` is dropped: a template is no longer opened
 * there, K7a).
 */
export function retiredPageHref(nameId: string, page: "maps" | "map-templates", search: string): string {
  if (page === "maps") return `/${encodeURIComponent(nameId)}/courses${search}`;
  return `/${encodeURIComponent(nameId)}/course-editor?mode=layout`;
}
