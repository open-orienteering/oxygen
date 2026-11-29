/**
 * The event list, saved apart from the per-event query cache
 * (docs/system/offline-architecture.md "The saved event list").
 *
 * The persisted query cache is dropped after 24 h and belongs to one event
 * at a time, so a device opened after weeks away had no list to show and
 * waited on the server (or on an expired sign-in). This keeps the last
 * answer of `competition.list` in localStorage with no age limit, tagged
 * with the identity that fetched it: the selector shows it at once and
 * refreshes in the background. It is saved only once the server has
 * confirmed the identity, and not offered to another confirmed account.
 */

const KEY = "oxygen.eventList";

type KV = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): KV | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export interface SavedEventList<T> {
  data: T;
  savedAt: number;
}

interface Stored {
  identityEmail: string | null;
  savedAt: number;
  data: unknown;
}

export function saveEventList<T>(
  data: T,
  identityEmail: string | null,
  storage: KV | null = defaultStorage(),
  now = Date.now(),
): void {
  try {
    storage?.setItem(KEY, JSON.stringify({ identityEmail, savedAt: now, data } satisfies Stored));
  } catch {
    // Private mode, quota: the list is then only in the query cache.
  }
}

/** The saved list, if it was saved for this identity. */
export function loadEventList<T>(
  identityEmail: string | null,
  storage: KV | null = defaultStorage(),
): SavedEventList<T> | undefined {
  try {
    const raw = storage?.getItem(KEY);
    if (!raw) return undefined;
    const v = JSON.parse(raw) as Partial<Stored>;
    if (!Array.isArray(v.data) || typeof v.savedAt !== "number") return undefined;
    if ((v.identityEmail ?? null) !== identityEmail) return undefined;
    return { data: v.data as T, savedAt: v.savedAt };
  } catch {
    return undefined;
  }
}
