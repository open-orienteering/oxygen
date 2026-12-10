/**
 * The persisted query cache belongs to one event (MC-04 / WEB-01 / SYNC-19):
 * event-scoped tRPC keys carry no event, so without scoping event B showed
 * event A's runners.
 */
import { describe, it, expect } from "vitest";
import { QueryClient, dehydrate, hydrate } from "@tanstack/react-query";
import type { PersistedClient } from "@tanstack/react-query-persist-client";
import {
  cacheOwner, switchCacheScope, CACHE_OWNER_KEY, isPersistableQuery,
  buildOfPersisted, isSameBuildOnly, readableBy, stampedWith, type StoredClient,
} from "../offline/cache-scope";
import { createIdbPersister, createBlobReader, blobKey, type KeyValueStore } from "../offline/persister";

const RUNNERS = [["runner", "list"], { type: "query" }];

function memoryStore() {
  const m = new Map<string, PersistedClient>();
  const store: KeyValueStore = {
    get: async (k) => m.get(k),
    set: async (k, v) => void m.set(k, v as PersistedClient),
    del: async (k) => void m.delete(k),
  };
  return { m, store };
}

function setup() {
  const { m, store } = memoryStore();
  const persister = createIdbPersister(store, () => null);
  const qc = new QueryClient();
  const switchTo = (nameId: string) =>
    switchCacheScope(qc, nameId, persister, async (n) => (await store.get(blobKey(n))) as PersistedClient | undefined);
  return { m, store, persister, qc, switchTo };
}

describe("switchCacheScope", () => {
  it("removes the previous event's queries when the event changes", async () => {
    const { qc, switchTo } = setup();
    await switchTo("a");
    qc.setQueryData(RUNNERS, [{ id: 1, name: "A runner" }]);
    await switchTo("b");
    expect(cacheOwner(qc)).toBe("b");
    expect(qc.getQueryData(RUNNERS)).toBeUndefined();
  });

  it("keeps paused mutations: they are not part of the query cache", async () => {
    const { qc, switchTo } = setup();
    await switchTo("a");
    const mutation = qc.getMutationCache().build(qc, { mutationFn: async () => 1 });
    await switchTo("b");
    expect(qc.getMutationCache().getAll()).toContain(mutation);
  });

  it("restores the blob stored for the event being entered", async () => {
    const { qc, switchTo } = setup();
    await switchTo("a");
    qc.setQueryData(RUNNERS, [{ id: 1 }]);
    await switchTo("b");
    qc.setQueryData(RUNNERS, [{ id: 2 }]);
    await switchTo("a");
    expect(qc.getQueryData(RUNNERS)).toEqual([{ id: 1 }]);
    await switchTo("b");
    expect(qc.getQueryData(RUNNERS)).toEqual([{ id: 2 }]);
  });

  it("is idempotent for the same event", async () => {
    const { qc, switchTo } = setup();
    await switchTo("a");
    qc.setQueryData(RUNNERS, [{ id: 1 }]);
    await switchTo("a");
    expect(qc.getQueryData(RUNNERS)).toEqual([{ id: 1 }]);
  });
});

describe("switchCacheScope: races and global queries", () => {
  it("the owner marker is never garbage-collected", async () => {
    const { qc, switchTo } = setup();
    await switchTo("a");
    const marker = qc.getQueryCache().find({ queryKey: [...CACHE_OWNER_KEY] });
    expect(marker?.gcTime).toBe(Infinity);
  });

  it("the last caller wins: A to B to A leaves A in place", async () => {
    const { qc, switchTo } = setup();
    await switchTo("a");
    qc.setQueryData(RUNNERS, [{ id: 1 }]);
    const toB = switchTo("b"); // still flushing when the user goes back
    const toA = switchTo("a");
    await Promise.all([toB, toA]);
    expect(cacheOwner(qc)).toBe("a");
    expect(qc.getQueryData(RUNNERS)).toEqual([{ id: 1 }]);
  });

  it("A to B to C ends on C even if B's blob read finishes last", async () => {
    const { qc, switchTo } = setup();
    await switchTo("a");
    await Promise.all([switchTo("b"), switchTo("c")]);
    expect(cacheOwner(qc)).toBe("c");
  });

  it("keeps user queries across a switch and leaves them out of event blobs", async () => {
    const { qc, store, switchTo } = setup();
    await switchTo("a");
    qc.setQueryData([["users", "me"], { type: "query" }], { user: { id: "u" } });
    await switchTo("b");
    expect(qc.getQueryData([["users", "me"], { type: "query" }])).toEqual({ user: { id: "u" } });
    const blob = await store.get(blobKey("a"));
    expect(JSON.stringify(blob)).not.toContain("users");
  });

  it("does not write a persisted snapshot while the cache is being swapped", async () => {
    const { m, qc, switchTo } = setup();
    await switchTo("a");
    qc.setQueryData(RUNNERS, [{ id: 1 }]);
    const before = m.get(blobKey("a"));
    await switchTo("b");
    const after = m.get(blobKey("a"));
    // The flush wrote A's full data; nothing afterwards truncated it.
    expect(JSON.stringify(after)).toContain('"id":1');
    expect(before === undefined || JSON.stringify(after).length > 50).toBe(true);
  });
});

describe("per-event persister", () => {
  it("two events never share a persisted key", async () => {
    const { m, persister, qc, switchTo } = setup();
    await switchTo("a");
    qc.setQueryData(RUNNERS, [{ id: 1 }]);
    await switchTo("b");
    await persister.persistClient({
      timestamp: 1,
      buster: "",
      clientState: { mutations: [], queries: [
        { queryKey: [...CACHE_OWNER_KEY], dehydratedAt: 0, queryHash: JSON.stringify(CACHE_OWNER_KEY), state: { data: "b" } as never },
      ] },
    });
    expect([...m.keys()].filter((k) => !k.endsWith("last-owner")).sort()).toEqual([blobKey("a"), blobKey("b")]);
  });

  it("a write is filed under the owner recorded in the cache, not the URL", async () => {
    const { m, store } = memoryStore();
    const persister = createIdbPersister(store, () => "b"); // the URL already says b
    await persister.persistClient({
      timestamp: 1,
      buster: "",
      clientState: { mutations: [], queries: [
        { queryKey: [...CACHE_OWNER_KEY], dehydratedAt: 0, queryHash: "x", state: { data: "a" } as never },
      ] },
    });
    expect([...m.keys()].filter((k) => !k.endsWith("last-owner"))).toEqual([blobKey("a")]);
  });
});

describe("isPersistableQuery (WEB-02)", () => {
  const q = (path: string[], status = "success") => ({ queryKey: [path, { input: { cardNo: 8001234 }, type: "query" }], state: { status } });
  it("keeps the per-card lookups out of the persisted blob", () => {
    expect(isPersistableQuery(q(["runner", "findByCard"]))).toBe(false);
    expect(isPersistableQuery(q(["cardReadout", "readout"]))).toBe(false);
    expect(isPersistableQuery(q(["race", "finishReceipt"]))).toBe(false);
    // The club's template library is no event's data (K9a): read when a gallery opens, never restored.
    expect(isPersistableQuery(q(["clubTemplate", "list"]))).toBe(false);
    expect(isPersistableQuery(q(["clubTemplate", "graphics"]))).toBe(false);
  });
  it("persists the station data and the owner marker, successful ones only", () => {
    expect(isPersistableQuery(q(["runner", "list"]))).toBe(true);
    expect(isPersistableQuery({ queryKey: [...CACHE_OWNER_KEY], state: { status: "success" } })).toBe(true);
    expect(isPersistableQuery(q(["runner", "list"], "error"))).toBe(false);
  });
});

/**
 * A saved answer of an older build (docs/bugfixes/saved-layout-answers-of-an-older-build.md): `courseMap.resolveSheet`
 * gained `sharedObjects` in slice K, Layout mode threw on the answer a build before it had saved, and so never fetched
 * the fresh one.
 */
describe("answers only their own build reads", () => {
  const SHEET = [["courseMap", "resolveSheet"], { input: { seq: 1 }, type: "query" }];
  const OBJECTS = [["pageObject", "list"], { type: "query" }];
  const COURSES = [["course", "list"], { type: "query" }];
  const OLD_SHEET = { sheet: { seq: 1 } }; // no `sharedObjects`: the older shape
  const NEW_SHEET = { sheet: { seq: 1 }, sharedObjects: [] };

  /** What the provider dehydrates from a cache: an owner, three answers, a paused write. */
  function dehydrated(sheet: unknown = OLD_SHEET): PersistedClient {
    const qc = new QueryClient();
    qc.setQueryData([...CACHE_OWNER_KEY], "a");
    qc.setQueryData(SHEET, sheet);
    qc.setQueryData(OBJECTS, []);
    qc.setQueryData(COURSES, [{ id: 1 }]);
    qc.getMutationCache().build(qc, { mutationKey: ["queued"], mutationFn: async () => 1 });
    return {
      timestamp: Date.now(),
      buster: "",
      clientState: dehydrate(qc, { shouldDehydrateMutation: () => true, shouldDehydrateQuery: isPersistableQuery }),
    };
  }
  /** The blob in the store: a build with the fix stamps it, a build from before it stores it bare. */
  const blobOf = (build: string | null, sheet?: unknown): StoredClient =>
    build ? stampedWith(dehydrated(sheet), build) : dehydrated(sheet);
  const keysOf = (c: PersistedClient | undefined) => (c?.clientState.queries ?? []).map((q) => JSON.stringify(q.queryKey));

  it("names the editor's maps, layouts and page objects, and nothing a station reads", () => {
    for (const path of [["courseMap", "resolveSheet"], ["courseMap", "list"], ["pageObject", "list"], ["layout", "classOverrides"], ["mapTemplate", "list"]]) {
      expect(isSameBuildOnly([path, { type: "query" }]), path.join(".")).toBe(true);
    }
    for (const path of [["runner", "list"], ["course", "list"], ["class", "list"], ["control", "list"], ["competition", "dashboard"], ["users", "me"]]) {
      expect(isSameBuildOnly([path, { type: "query" }]), path.join(".")).toBe(false);
    }
    expect(isSameBuildOnly([...CACHE_OWNER_KEY])).toBe(false);
  });

  it("the build is a field of the stored blob, not a query in it", () => {
    const blob = blobOf("build-2");
    expect(buildOfPersisted(blob)).toBe("build-2");
    expect(JSON.stringify(blob.clientState)).not.toContain("build-2");
    expect(buildOfPersisted(blobOf(null))).toBeNull();
    expect(buildOfPersisted(undefined)).toBeNull();
  });

  it("a blob of the same build is handed over whole", () => {
    const blob = blobOf("build-2");
    expect(readableBy(blob, "build-2")).toBe(blob);
    expect(readableBy(undefined, "build-2")).toBeUndefined();
  });

  it("a blob of another build, or of a build from before the field, loses those answers and keeps the rest", () => {
    for (const from of ["build-1", null]) {
      const blob = blobOf(from);
      const read = readableBy(blob, "build-2");
      const keys = keysOf(read);
      expect(keys).not.toContain(JSON.stringify(SHEET));
      expect(keys).not.toContain(JSON.stringify(OBJECTS));
      expect(keys).toContain(JSON.stringify(COURSES));
      expect(keys).toContain(JSON.stringify(CACHE_OWNER_KEY));
      // Paused offline writes are never dropped, and the blob's age is as it was.
      expect(read?.clientState.mutations).toHaveLength(1);
      expect(read?.timestamp).toBe(blob.timestamp);
      // The stored blob itself is not changed by a read.
      expect(keysOf(blob)).toContain(JSON.stringify(SHEET));
    }
  });

  it("the persister stamps what it writes and filters what it restores, for the event in the URL", async () => {
    const { store } = memoryStore();
    await createIdbPersister(store, () => "a", "build-1").persistClient(dehydrated());
    expect(buildOfPersisted((await store.get(blobKey("a"))) as StoredClient)).toBe("build-1");
    const restored = await createIdbPersister(store, () => "a", "build-2").restoreClient();
    expect(keysOf(restored)).not.toContain(JSON.stringify(SHEET));
    expect(keysOf(restored)).toContain(JSON.stringify(COURSES));
    const same = await createIdbPersister(store, () => "a", "build-1").restoreClient();
    expect(keysOf(same)).toContain(JSON.stringify(SHEET));
  });

  it("a build from before the field cannot carry this build's name into a blob it writes", async () => {
    // This build writes; the older build restores it whole, fetches its own older-shaped sheet and saves as
    // TanStack does (a new blob object from its cache, put in the store as it is); this build comes back.
    const { store } = memoryStore();
    await createIdbPersister(store, () => "a", "build-2").persistClient(dehydrated(NEW_SHEET));
    const older = new QueryClient();
    const whole = (await store.get(blobKey("a"))) as PersistedClient;
    hydrate(older, whole.clientState);
    older.setQueryData(SHEET, OLD_SHEET);
    await store.set(blobKey("a"), {
      timestamp: Date.now(),
      buster: "",
      clientState: dehydrate(older, { shouldDehydrateMutation: () => true, shouldDehydrateQuery: () => true }),
    });
    const back = await createIdbPersister(store, () => "a", "build-2").restoreClient();
    expect(keysOf(back)).not.toContain(JSON.stringify(SHEET));
    expect(keysOf(back)).toContain(JSON.stringify(COURSES));
  });

  it("an event switch reads through the same filter and writes this build's name", async () => {
    const { store } = memoryStore();
    await store.set(blobKey("a"), blobOf("build-1"));
    const qc = new QueryClient();
    const persister = createIdbPersister(store, () => null, "build-2");
    const switchTo = (nameId: string) => switchCacheScope(qc, nameId, persister, createBlobReader(store, "build-2"));
    await switchTo("a");
    expect(qc.getQueryData(COURSES)).toEqual([{ id: 1 }]);
    expect(qc.getQueryData(SHEET)).toBeUndefined();
    expect(qc.getQueryData(OBJECTS)).toBeUndefined();
    // The fresh answer this build fetches is its own: it is saved with its name and read back.
    qc.setQueryData(SHEET, NEW_SHEET);
    await switchTo("b");
    expect(buildOfPersisted((await store.get(blobKey("a"))) as StoredClient)).toBe("build-2");
    await switchTo("a");
    expect(qc.getQueryData(SHEET)).toEqual(NEW_SHEET);
    // Read by the reader of another build, the same blob gives no sheet.
    expect(keysOf(await createBlobReader(store, "build-3")("a"))).not.toContain(JSON.stringify(SHEET));
  });
});
