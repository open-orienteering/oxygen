/**
 * The course editor's "Show names" toggle (docs/course-editor.md §2,
 * course-layer.md §3.5): a per-device view preference, kept in
 * localStorage like the profile panel's, never written to the event.
 */

export const SHOW_NAMES_PREF_KEY = "oxygen.editor.showNames";

export function readShowNames(storage: Pick<Storage, "getItem"> | null): boolean {
  try {
    return storage?.getItem(SHOW_NAMES_PREF_KEY) === "on";
  } catch {
    return false;
  }
}

export function writeShowNames(storage: Pick<Storage, "setItem"> | null, on: boolean): void {
  try {
    storage?.setItem(SHOW_NAMES_PREF_KEY, on ? "on" : "off");
  } catch {
    // Private mode: the toggle still holds for this visit.
  }
}
