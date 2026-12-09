/**
 * Making a map's row flat (slice K; docs/course-layout.md §6 "Carrying existing rows over", §9 "Loading a
 * template"; research 11-layout-model §5 "The flatten job"). A legacy `course_maps` row reads its layout through
 * its template, its overrides and its objects; a flat row has a layout of its own (`course_maps.layout`, K4a).
 * One way to turn the first into the second, used by a template load (K8b) and by the flatten of existing
 * events (K16a, `layout-flatten`).
 *
 * The legacy columns are never written: they are the anchor the previous image reads until the drop (11 §4).
 */
import {
  type CourseMapLayout,
  type PrintMapRow,
  courseMapLayoutSchema,
  courseMapOverridesSchema,
  isFlatRow,
  layoutSourceOfRow,
  ownLayoutOfRow,
  setterSheetPropsSchema,
} from "@oxygen/shared";
import type { Prisma } from "../generated/prisma/client.js";
import { nextObjectVersion } from "../course-objects.js";

/** What of a row its layout is read from (`ownLayoutOfRow`). */
export type RowLayoutSource = Pick<PrintMapRow, "name" | "kind" | "props" | "overrides" | "objects" | "layout" | "template">;

/** A row's layout as its own, and how many of its leading objects are its template's (0 on a flat row). */
export interface RowLayout {
  layout: CourseMapLayout;
  under: number;
}

/**
 * A row's layout as its own (`ownLayoutOfRow`), or why there is none to read: a legacy row without a template
 * (`noLayout`), or stored JSON that does not parse (`unreadable`; 11 §5 risk 1: such a row is reported, never
 * guessed at). On a legacy row the template's objects come first (`under` of them), then the row's own.
 */
export function readRowLayout(row: RowLayoutSource): RowLayout | "noLayout" | "unreadable" {
  if (!isFlatRow(row) && !row.template) return "noLayout";
  try {
    const layout = ownLayoutOfRow(row);
    return { layout, under: isFlatRow(row) ? 0 : layout.objects.length - layoutSourceOfRow(row).objects.length };
  } catch {
    return "unreadable";
  }
}

/** The layout without its template's objects: what a row stores when those are drawn as shared page objects (the lift). */
export function liftedLayout(read: RowLayout): CourseMapLayout {
  return { ...read.layout, objects: read.layout.objects.slice(read.under) };
}

/** Show names of a legacy setter map is in `overrides`; a flat row keeps it in `props` (K4a). */
export function carriesShowNames(row: Pick<PrintMapRow, "kind" | "props" | "overrides" | "layout">): boolean {
  if (isFlatRow(row) || row.kind !== "setter" || !setterSheetPropsSchema.safeParse(row.props).success) return false;
  return courseMapOverridesSchema.safeParse(row.overrides).data?.controlNames === true;
}

const json = (v: unknown) => v as Prisma.InputJsonValue;

/**
 * Stores a map's layout on the row, which makes a legacy row flat (K4a's read rule then reads nothing else of
 * it), with a new token. Show names of a legacy setter map moves from `overrides` to `props`. Nothing else of
 * the row is written.
 */
export async function writeFlatLayout(
  tx: Prisma.TransactionClient,
  row: { id: string } & Pick<PrintMapRow, "kind" | "props" | "overrides" | "layout">,
  layout: CourseMapLayout,
): Promise<bigint> {
  const version = nextObjectVersion();
  await tx.courseMap.update({
    where: { id: row.id },
    data: { layout: json(courseMapLayoutSchema.parse(layout)), ...(carriesShowNames(row) ? { props: json({ ...(row.props as object), controlNames: true }) } : {}), version },
  });
  return version;
}
