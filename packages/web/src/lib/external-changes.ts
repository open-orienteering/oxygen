/**
 * What an answer of `competition.counterState` says to read again (docs/course-layer.md §7 "Presence and live
 * refresh"): a table's counter or watermark that moved, and the tRPC routers or single queries that read the table.
 */

/** Counters are numbers, the course layer's watermarks opaque strings; only equality means anything. */
export type CounterState = Record<string, number | string>;

/** Per key of the answer: a router (`courseMap`) or one of its queries (`course.mapMetadata`). */
export const TARGETS: Record<string, readonly string[]> = {
  oRunner: ["runner", "lists", "competition"],
  oClass: ["class", "lists", "competition"],
  // A course's name, length and class load are printed on its maps, and its sheets are rows of its own.
  oCourse: ["course", "competition", "courseMap", "layout"],
  // A sheet without a stored centre follows its controls, and its issues count them.
  oControl: ["control", "course", "courseMap"],
  oClub: ["club", "competition"],
  oCard: ["cardReadout"],
  oPunch: ["cardReadout", "lists", "runner"],
  oTeam: ["competition"],
  // The event row holds the overprint's sizes and cuts; maps are drawn and measured with them.
  oEvent: ["competition", "course.getOverprint", "course.getOverprintCuts", "courseMap"],
  courseObjects: ["courseObject", "courseMap"],
  courseMaps: ["courseMap", "layout"],
  pageObjects: ["pageObject", "courseMap"],
  graphics: ["graphics"],
  // The metadata carries the correction's version, which is part of the map's own queries.
  mapPatch: ["course.mapMetadata"],
  restorePoints: ["restorePoint"],
  // Most of it moves a counter of its own; the routes somebody drew do not.
  restored: ["control", "course", "courseMap", "courseObject", "pageObject", "graphics", "layout", "class", "legRoute", "restorePoint"],
};

/** What to read again between two answers, each target once. The first answer is the baseline: nothing. */
export function targetsOf(prev: CounterState | null, next: CounterState): string[] {
  if (!prev) return [];
  const out = new Set<string>();
  for (const [key, value] of Object.entries(next)) {
    // A key the earlier answer lacks (a server updated meanwhile) is a baseline too.
    if (prev[key] === undefined || prev[key] === value) continue;
    for (const target of TARGETS[key] ?? []) out.add(target);
  }
  // A single query of a router that is read again whole needs no turn of its own.
  return [...out].filter((t) => !t.includes(".") || !out.has(t.split(".")[0]));
}

/**
 * One turn of the poll: reads again what moved and returns the new baseline. While an edit holds
 * (`external-hold.ts`) nothing is read and the baseline stays, so the turn after the release sees all of it, once.
 * A first answer is the baseline also then: what moves later in the hold is told from it.
 */
export function follow(prev: CounterState | null, next: CounterState, held: boolean, readAgain: (target: string) => void): CounterState | null {
  if (held && prev) return prev;
  for (const target of targetsOf(prev, next)) readAgain(target);
  return { ...next };
}
