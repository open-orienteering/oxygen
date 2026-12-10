/**
 * A club template's edit session in Layout mode, its rules (docs/course-layout.md §9 "Editing a template on a
 * map"; slice K row K10b). A template has no editor of its own: it is edited on a map of a chosen event. The
 * club's page opens Layout mode with `editTemplate=<uuid>`; the template is loaded onto a map through the
 * gallery, changed there as any map's page, and *Save back* stores the map's own objects over the template
 * (`layout.saveAsTemplate { replace, own: true }`).
 *
 * Pure: what the session's section says and whether a save back goes out, asks first, or cannot.
 */

import type { ClubTemplateItem } from "@oxygen/shared";

/** The session's template in the club's list (`clubTemplate.list`): a club row only, never a built-in or an old row. */
export function editedTemplateOf(listed: readonly ClubTemplateItem[] | undefined, id: string): ClubTemplateItem | null {
  return listed?.find((i) => i.ref.source === "club" && i.ref.id === id) ?? null;
}

/**
 * What the session's section offers:
 * - `reader`: the user may not edit courses, so neither load nor save;
 * - `reading`: the lease or the club's list has not answered (nothing is offered meanwhile);
 * - `unread`: one of the two could not be read, and there is nothing older to go by;
 * - `venue`: on a venue box the library is the cloud's to change (and the box's list holds built-ins only, so
 *   this is read before `gone`);
 * - `gone`: the template is not in the club's library (deleted, or the link names none);
 * - `pick`: no map is shown: one is picked in the Maps list;
 * - `frozen`: an old class row or an old setter map of one course, which no write changes;
 * - `noLayout`: a map without a layout has no page to store;
 * - `ready`: *Save back* is offered.
 */
export type SessionState = "reader" | "reading" | "unread" | "venue" | "gone" | "pick" | "frozen" | "noLayout" | "ready";

export function sessionStateOf(a: {
  id: string;
  canEdit: boolean;
  /** `lease.status`'s `nodeRole === "venue"`; undefined until read. */
  venue: boolean | undefined;
  /** `clubTemplate.list`, as read since the session's section was mounted; undefined until then. */
  listed: readonly ClubTemplateItem[] | undefined;
  /** A read that is still missing has failed. */
  failed?: boolean;
  /** The shown map; null with none. */
  map: { frozen: boolean; hasLayout: boolean } | null;
}): SessionState {
  if (!a.canEdit) return "reader";
  const missing: SessionState = a.failed ? "unread" : "reading";
  if (a.venue === undefined) return missing;
  if (a.venue) return "venue";
  if (a.listed === undefined) return missing;
  if (!editedTemplateOf(a.listed, a.id)) return "gone";
  if (!a.map) return "pick";
  if (a.map.frozen) return "frozen";
  if (!a.map.hasLayout) return "noLayout";
  return "ready";
}

/**
 * Why a save back asks first (a second click of its own): the overwrite has no undo and takes whichever map is
 * shown.
 * - `changed`: the template was stored again since this session last read or stored it (another browser, the
 *   club's page): its `updatedAt` differs. A rename counts.
 * - `paper`: the shown map is on another paper than the template, so the save changes the template's paper.
 * - `otherMap`: the shown map does not hold the template: since the page was opened no load of it wrote the map
 *   and no save back stored it, or that load was undone.
 */
export type SaveBackReason = "changed" | "paper" | "otherMap";

/**
 * A save back, checked against the club's list as just read: `gone` when the template is no longer there, else
 * the reasons to ask first (none: it is sent).
 */
export function saveBackCheckOf(a: {
  /** The template's `updatedAt` as the session last read or stored it; null before any read. */
  known: string | null;
  /** The template in the list just read; null when it is not there. */
  listed: ClubTemplateItem | null;
  /** The shown map's paper key. */
  pagePaper: string;
  /** The shown map holds the template: loaded onto it or saved back from it in this page load, the load not undone. */
  loadedHere: boolean;
}): "gone" | { confirm: SaveBackReason[] } {
  if (!a.listed) return "gone";
  const confirm: SaveBackReason[] = [];
  if (a.known !== null && a.listed.updatedAt !== a.known) confirm.push("changed");
  if (a.listed.paper !== a.pagePaper) confirm.push("paper");
  if (!a.loadedHere) confirm.push("otherMap");
  return { confirm };
}

/**
 * Whether a click on *Save back* counts. The later clicks of a multi-click (`again`) never answer the confirm
 * that the first of them armed: the answer is a click of its own.
 */
export function saveBackClickCounts(a: { again: boolean; armed: boolean }): boolean {
  return !(a.again && a.armed);
}

/**
 * What a counted click does once the club's list has been read again: says the template is gone, arms the button
 * with the reasons to ask first, or sends. It sends when there is nothing to ask, or when the button was armed on
 * this map with exactly the reasons just found; reasons that changed meanwhile arm it anew, with the new ones.
 */
export function saveBackStepOf(a: {
  check: "gone" | { confirm: SaveBackReason[] };
  /** What the button is armed with, and on which map (seq); null when it is not. */
  armed: { map: number; reasons: readonly SaveBackReason[] } | null;
  /** The shown map (seq). */
  map: number;
}): "gone" | "send" | { arm: SaveBackReason[] } {
  if (a.check === "gone") return "gone";
  const confirmed = a.armed !== null && a.armed.map === a.map && a.armed.reasons.join() === a.check.confirm.join();
  return a.check.confirm.length > 0 && !confirmed ? { arm: a.check.confirm } : "send";
}
