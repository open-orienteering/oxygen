/**
 * How the template gallery names a paper and a template (docs/course-layout.md §9 "In Layout mode"; K9a), for the
 * section, the gallery, the page's paper line and the Courses page's *Load template…* (K15a) alike.
 */

import type { useTranslation } from "react-i18next";
import type { ClubTemplateItem } from "@oxygen/shared";
import { builtinNameKey, paperOfKey } from "./template-library";

type T = ReturnType<typeof useTranslation<"editor">>["t"];

/** A paper key as the panel names a paper: `A3 · Landscape`. */
export function paperLabel(key: string, t: T): string {
  const p = paperOfKey(key);
  return `${p.size} · ${t(p.orientation === "landscape" ? "layoutLandscape" : "layoutPortrait")}`;
}

/** A template's name as shown: a built-in's by its id, in the user's language (Q7); any other as stored. */
export function templateName(item: Pick<ClubTemplateItem, "ref" | "name">, t: T): string {
  return item.ref.source === "builtin" ? t(builtinNameKey(item.ref.id)) : item.name;
}
