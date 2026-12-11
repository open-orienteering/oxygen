import type { Page } from "@playwright/test";

/**
 * True when the persisted per-event query cache blob of `nameId`
 * (idb-keyval's default store, `packages/web/src/lib/offline/persister.ts`)
 * holds a successful query for `path` (e.g. "runner.list"). Poll this
 * instead of sleeping for the persister's throttle.
 */
export function blobHasQuery(page: Page, nameId: string, path: string): Promise<boolean> {
  return page.evaluate(
    async ({ nameId, path }) => {
      const db = await new Promise<IDBDatabase | null>((res) => {
        const r = indexedDB.open("keyval-store");
        r.onsuccess = () => res(r.result);
        r.onerror = () => res(null);
      });
      if (!db) return false;
      try {
        if (!db.objectStoreNames.contains("keyval")) return false;
        const store = db.transaction("keyval").objectStore("keyval");
        const keys = await new Promise<IDBValidKey[]>((res) => {
          const q = store.getAllKeys();
          q.onsuccess = () => res(q.result);
          q.onerror = () => res([]);
        });
        const key = keys.find((k) => String(k) === `oxygen-query-cache:${nameId}`);
        if (key === undefined) return false;
        const blob = await new Promise<unknown>((res) => {
          const q = db.transaction("keyval").objectStore("keyval").get(key);
          q.onsuccess = () => res(q.result);
          q.onerror = () => res(null);
        });
        const queries = (blob as { clientState?: { queries?: Array<{ queryKey: unknown[]; state: { status: string } }> } })
          ?.clientState?.queries ?? [];
        return queries.some(
          (q) => Array.isArray(q.queryKey[0]) && (q.queryKey[0] as string[]).join(".") === path && q.state.status === "success",
        );
      } finally {
        db.close();
      }
    },
    { nameId, path },
  );
}

/**
 * Make every persisted query-cache blob look `ageMs` old, as after a long
 * time away: on the next load the provider's `maxAge` (24 h) drops them,
 * and only what is kept elsewhere (the saved event list, the last
 * identity in localStorage) is left.
 */
export function agePersistedQueryCache(page: Page, ageMs: number): Promise<number> {
  return page.evaluate(async (ageMs) => {
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const r = indexedDB.open("keyval-store");
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    try {
      const store = db.transaction("keyval", "readwrite").objectStore("keyval");
      const keys = await new Promise<IDBValidKey[]>((res) => {
        const q = store.getAllKeys();
        q.onsuccess = () => res(q.result);
      });
      let aged = 0;
      for (const key of keys) {
        if (!String(key).startsWith("oxygen-query-cache:") || String(key).endsWith("last-owner")) continue;
        const blob = await new Promise<{ timestamp?: number } | undefined>((res) => {
          const q = store.get(key);
          q.onsuccess = () => res(q.result as { timestamp?: number } | undefined);
        });
        if (!blob || typeof blob.timestamp !== "number") continue;
        await new Promise<void>((res) => {
          const q = store.put({ ...blob, timestamp: Date.now() - ageMs }, key);
          q.onsuccess = () => res();
        });
        aged++;
      }
      return aged;
    } finally {
      db.close();
    }
  }, ageMs);
}

/**
 * Make the event's persisted blob look as a build from before `field` saved it
 * (`docs/bugfixes/saved-layout-answers-of-an-older-build.md`): the blob loses
 * the build it was stamped with, and every saved answer of `path` loses
 * `field`. Returns how many answers were rewritten.
 *
 * Call it from a page of the same origin that does NOT run the app (the
 * app's open tab writes its own cache back over the rewrite).
 */
export function savedByAnOlderBuild(page: Page, nameId: string, path: string, field: string): Promise<number> {
  return page.evaluate(
    async ({ nameId, path, field }) => {
      const db = await new Promise<IDBDatabase>((res, rej) => {
        const r = indexedDB.open("keyval-store");
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      try {
        const key = `oxygen-query-cache:${nameId}`;
        type Blob = { build?: string; clientState: { queries: Array<{ queryKey: unknown[]; state: { data?: unknown } }> } };
        const blob = await new Promise<Blob | undefined>((res) => {
          const q = db.transaction("keyval").objectStore("keyval").get(key);
          q.onsuccess = () => res(q.result as Blob | undefined);
          q.onerror = () => res(undefined);
        });
        if (!blob) return 0;
        let rewritten = 0;
        for (const q of blob.clientState.queries) {
          const data = q.state.data;
          if (!Array.isArray(q.queryKey[0]) || (q.queryKey[0] as string[]).join(".") !== path) continue;
          if (!data || typeof data !== "object" || !(field in data)) continue;
          delete (data as Record<string, unknown>)[field];
          rewritten++;
        }
        delete blob.build;
        await new Promise<void>((res, rej) => {
          const q = db.transaction("keyval", "readwrite").objectStore("keyval").put(blob, key);
          q.onsuccess = () => res();
          q.onerror = () => rej(q.error);
        });
        return rewritten;
      } finally {
        db.close();
      }
    },
    { nameId, path, field },
  );
}

/** The build the event's persisted blob is stamped with, and whether each saved answer of `path` has `field`. */
export function savedAnswers(page: Page, nameId: string, path: string, field: string): Promise<{ build: string | null; has: boolean[] }> {
  return page.evaluate(
    async ({ nameId, path, field }) => {
      const db = await new Promise<IDBDatabase>((res, rej) => {
        const r = indexedDB.open("keyval-store");
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      try {
        type Blob = { build?: string; clientState: { queries: Array<{ queryKey: unknown[]; state: { data?: unknown } }> } };
        const blob = await new Promise<Blob | undefined>((res) => {
          const q = db.transaction("keyval").objectStore("keyval").get(`oxygen-query-cache:${nameId}`);
          q.onsuccess = () => res(q.result as Blob | undefined);
          q.onerror = () => res(undefined);
        });
        const has = (blob?.clientState.queries ?? [])
          .filter((q) => Array.isArray(q.queryKey[0]) && (q.queryKey[0] as string[]).join(".") === path)
          .map((q) => !!q.state.data && typeof q.state.data === "object" && field in q.state.data);
        return { build: typeof blob?.build === "string" ? blob.build : null, has };
      } finally {
        db.close();
      }
    },
    { nameId, path, field },
  );
}
