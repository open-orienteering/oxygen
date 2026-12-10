import { get, set, del } from "idb-keyval";
import type { PersistedClient, Persister } from "@tanstack/react-query-persist-client";
import { activeEventNameId } from "../trpc";
import type { QueryClient } from "@tanstack/react-query";
import { ownerOfPersisted, persistSuspended, readableBy, stampedWith, switchCacheScope, type StoredClient } from "./cache-scope";

const LEGACY_KEY = "oxygen-query-cache";
const PREFIX = "oxygen-query-cache:";
const GLOBAL = "_global";

export const blobKey = (owner: string | null) => `${PREFIX}${owner ?? GLOBAL}`;

const LAST_KEY = `${PREFIX}last-owner`;

/** This build of the web app: the time the bundle was built (the dev server's start, a test run's start). */
export const WEB_BUILD: string = typeof __BUILD_VERSION__ === "string" ? __BUILD_VERSION__ : "unbuilt";

export interface KeyValueStore {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
}

const idbStore: KeyValueStore = {
  get: (k) => get(k),
  set: (k, v) => set(k, v),
  del: (k) => del(k),
};

/**
 * IndexedDB-backed persister for TanStack Query, one blob per event.
 *
 * A write goes under the owner recorded in the cache being written (not the
 * URL), so a write racing an event switch cannot put A's data under B. A
 * restore reads the blob of the event the URL names. The single-key cache of
 * earlier versions has no owner and is dropped; stations re-warm online once.
 *
 * Every blob is stored with the build that wrote it, and a restore under
 * another build leaves out the answers only their own build reads
 * (`stampedWith`, `readableBy`, cache-scope.ts).
 */
export function createIdbPersister(
  store: KeyValueStore = idbStore,
  currentEvent: () => string | null = activeEventNameId,
  build: string = WEB_BUILD,
): Persister {
  return {
    persistClient: async (client: PersistedClient) => {
      if (persistSuspended()) return;
      const owner = ownerOfPersisted(client);
      await store.set(blobKey(owner), stampedWith(client, build));
      // Pages outside an event (the selector) restore whatever was persisted last:
      // it carries the freshest shared queries (event list, session) and its own
      // owner marker, so an event page still switches away from it.
      if (owner) await store.set(LAST_KEY, owner);
    },
    restoreClient: async () => {
      void store.del(LEGACY_KEY).catch(() => {});
      const event = currentEvent() ?? ((await store.get(LAST_KEY)) as string | undefined) ?? null;
      return readableBy((await store.get(blobKey(event))) as StoredClient | undefined, build);
    },
    removeClient: async () => {
      await store.del(blobKey(currentEvent()));
    },
  };
}

export const queryCachePersister = createIdbPersister();

/** Reads one event's blob as this build may read it, for `switchCacheScope`. */
export function createBlobReader(store: KeyValueStore = idbStore, build: string = WEB_BUILD) {
  return async (nameId: string): Promise<PersistedClient | undefined> =>
    readableBy((await store.get(blobKey(nameId))) as StoredClient | undefined, build);
}

export const restoreBlobFor = createBlobReader();


/** Make the live cache belong to this event (flush the old one, load this one's). */
export function ensureEventCache(queryClient: QueryClient, nameId: string): Promise<void> {
  return switchCacheScope(queryClient, nameId, queryCachePersister, restoreBlobFor);
}
