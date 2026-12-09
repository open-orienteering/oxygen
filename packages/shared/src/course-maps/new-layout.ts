/**
 * The layout a new map gets (slice K, K7b; docs/course-layout.md §6 "A new map's layout"; research
 * 11-layout-model §7 Q8, Q6): a map made by the server has its own layout from its first row, so its page is
 * chosen here and not by a template. Pure: the caller reads the event's maps and the map's scale.
 *
 * - A course's first map and the All controls map: the event's most common course layout (its paper,
 *   orientation, scale, margin, frame and description block), turned when the controls only fit the other way.
 *   Without any course map: A4 portrait at the map's scale, the frame inside a 3 mm margin, the block top right.
 * - A setter map: A4, at the largest standard scale that holds its group, on the most common layout's margin.
 *
 * Never from the most common layout: its objects (page furniture is shared page objects or a loaded template,
 * Q6) and its own overprint sizes (the event's, K13).
 */
import { defaultTemplateSettings, fitOrientation, fitScale } from "./auto-template.js";
import { getPaperDimensions } from "./geometry.js";
import { SETTER_DESCRIPTION_CELL_MM, paperKeyOf, type CourseMapLayout } from "./schema.js";
import { layoutOnPaper } from "./template.js";

/** One of the event's course maps as the vote counts it: its seq (ties go to the lowest) and the layout it is read as. */
export interface CountedLayout {
  seq: number;
  layout: CourseMapLayout;
}

/** A new map's layout: a page, no objects, no sizes of its own. */
export type NewMapLayout = Omit<CourseMapLayout, "appearance">;

const pageOf = ({ appearance: _sizes, objects: _objects, ...page }: CourseMapLayout): NewMapLayout => ({ ...page, objects: [] });
const customOf = (l: Pick<CourseMapLayout, "paper" | "paperWidthMm" | "paperHeightMm">) =>
  l.paper === "custom" ? { width: l.paperWidthMm ?? 0, height: l.paperHeightMm ?? 0 } : undefined;

/** The largest group; among equals the one that holds the lowest seq. */
function busiest(maps: readonly CountedLayout[], key: (l: CourseMapLayout) => string): CountedLayout[] {
  const groups = new Map<string, CountedLayout[]>();
  for (const m of maps) {
    const k = key(m.layout);
    const g = groups.get(k);
    if (g) g.push(m);
    else groups.set(k, [m]);
  }
  const first = (g: CountedLayout[]) => Math.min(...g.map((m) => m.seq));
  return [...groups.values()].sort((a, b) => b.length - a.length || first(a) - first(b))[0] ?? [];
}

/**
 * The event's most common course layout (Q8), or null without a course map. Two votes: first the page and the
 * scale (paper, orientation, print scale); among the maps of that page, the margin, frame and description block
 * most of them have, so a block dragged aside on one course does not split the first vote. Ties go to the map
 * with the lowest seq. The caller counts each own map of a live root course once (parts and second layouts
 * included), whichever form its row has.
 */
export function mostCommonLayout(maps: readonly CountedLayout[]): NewMapLayout | null {
  const page = busiest(maps, (l) => `${paperKeyOf(l)}-${l.printScale}`);
  const placed = busiest(page, (l) => JSON.stringify([l.printMarginMm, l.mapFrame, l.description]));
  const winner = [...placed].sort((a, b) => a.seq - b.seq)[0];
  return winner ? pageOf(winner.layout) : null;
}

/** What is known of the map when a layout is chosen: its scale (null without a map) and what the page must hold, in map mm. */
export interface NewLayoutFit {
  mapScale: number | null;
  extentMm: { width: number; height: number };
}

/** Without any course map in the event: A4 portrait at the map's scale (1:10 000 without a map). */
function firstLayout(mapScale: number | null): NewMapLayout {
  const { appearance: _sizes, ...settings } = defaultTemplateSettings(getPaperDimensions("A4", "portrait"), 3);
  return { paper: "A4", orientation: "portrait", printScale: mapScale ?? 10000, ...settings, objects: [] };
}

/**
 * A course's first map, or the All controls map: `common` (or the first layout of an event), on its paper and
 * at its scale, turned when what it must hold only fits the other way (`fitOrientation`). A turned page puts
 * the frame and the block on their standard spots, as a paper change in Layout mode does (`layoutOnPaper`).
 */
export function newMapLayout(common: NewMapLayout | null, fit: NewLayoutFit): NewMapLayout {
  const base = common ?? firstLayout(fit.mapScale);
  const orientation = fitOrientation(fit.extentMm, (fit.mapScale ?? base.printScale) / base.printScale, base.paper, base.orientation, base.printMarginMm, customOf(base));
  return layoutOnPaper(base, { paper: base.paper, orientation, paperWidthMm: base.paperWidthMm, paperHeightMm: base.paperHeightMm });
}

/**
 * A setter map (docs/course-layout.md §8): A4 at the largest standard scale that holds the group (`fitScale`),
 * the most common layout's orientation tried first and its margin kept; its frame and block spot too when that
 * layout is the same page, else the standard ones; 5 mm description cells. The block is shown on a new setter map: it is
 * the list of the setter's controls, and a description hidden on the courses' maps (printed loose, say) says
 * nothing about a setter's. A block the common layout hides has no spot worth keeping, so it goes on the
 * page's standard spot.
 */
export function newSetterLayout(common: NewMapLayout | null, fit: NewLayoutFit): NewMapLayout {
  const base = common ?? firstLayout(fit.mapScale);
  const fitted = fitScale(fit.extentMm, fit.mapScale ?? 10000, "A4", base.orientation, base.printMarginMm);
  const { paperWidthMm: _w, paperHeightMm: _h, ...page } = layoutOnPaper(base, { paper: "A4", orientation: fitted.orientation });
  const spot = page.description.visible ? page.description : defaultTemplateSettings(getPaperDimensions("A4", fitted.orientation), page.printMarginMm).description;
  return { ...page, printScale: fitted.printScale, description: { visible: true, x: spot.x, y: spot.y, cellSizeMm: SETTER_DESCRIPTION_CELL_MM } };
}
