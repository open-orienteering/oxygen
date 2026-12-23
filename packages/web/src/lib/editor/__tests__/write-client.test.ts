import { describe, it, expect, vi } from "vitest";
import { EditorConflict, EditorWrites, UndoSkipped, type EditorClient } from "../write-client";

function conflictError(data: object) {
  return Object.assign(new Error("CONFLICT"), { data: { code: "CONFLICT", ...data } });
}

function fakeClient() {
  const calls: { proc: string; input: Record<string, unknown> }[] = [];
  const queue: Array<() => unknown> = [];
  const respond = (proc: string) => async (input: Record<string, unknown>) => {
    calls.push({ proc, input });
    const next = queue.shift();
    return next ? next() : { version: "100" };
  };
  const client = {
    course: {
      setStructure: { mutate: vi.fn(respond("setStructure")) },
      setControlLabelOffset: { mutate: vi.fn(respond("setLabelOffset")) },
      update: { mutate: vi.fn(respond("courseUpdate")) },
    },
    control: { update: { mutate: vi.fn(respond("update")) }, delete: { mutate: vi.fn(respond("delete")) }, check: { mutate: vi.fn(respond("check")) } },
    courseObject: {
      create: { mutate: vi.fn(respond("objCreate")) },
      update: { mutate: vi.fn(respond("objUpdate")) },
      delete: { mutate: vi.fn(respond("objDelete")) },
    },
    pageObject: {
      create: { mutate: vi.fn(respond("pageCreate")) },
      update: { mutate: vi.fn(respond("pageUpdate")) },
      remove: { mutate: vi.fn(respond("pageRemove")) },
      share: { mutate: vi.fn(respond("pageShare")) },
      unshare: { mutate: vi.fn(respond("pageUnshare")) },
      moveToPaper: { mutate: vi.fn(respond("pageMove")) },
      moveBack: { mutate: vi.fn(respond("pageMoveBack")) },
    },
    layout: { loadTemplate: { mutate: vi.fn(respond("loadTemplate")) }, saveAsTemplate: { mutate: vi.fn(respond("saveAsTemplate")) } },
    mapPatch: {
      applyChange: { mutate: vi.fn(respond("patchApply")) },
      setEnabled: { mutate: vi.fn(respond("patchEnabled")) },
      attachUnresolved: { mutate: vi.fn(respond("patchAttach")) },
    },
    mapTrack: {
      import: { mutate: vi.fn(respond("trackImport")) },
      update: { mutate: vi.fn(respond("trackUpdate")) },
      split: { mutate: vi.fn(respond("trackSplit")) },
      remove: { mutate: vi.fn(respond("trackRemove")) },
      markConverted: { mutate: vi.fn(respond("trackConverted")) },
    },
  } as unknown as EditorClient;
  return { client, calls, fail: (e: unknown) => queue.push(() => { throw e; }), ok: (v: unknown) => queue.push(() => v) };
}

const S = { version: 1 as const, id: "c", orderMode: "ordered" as const, items: [{ siteId: 31 }] };

describe("EditorWrites (docs/course-editor.md §3)", () => {
  it("sends the newest token and advances it from the result", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("course", 1, "5");
    f.ok({ version: "6" });
    await w.setStructure(1, S);
    expect(f.calls[0].input.baseVersion).toBe("5");
    await w.setStructure(1, S);
    expect(f.calls[1].input.baseVersion).toBe("6");
  });

  it("remembers the course tokens its own writes returned (D11: anything else moved elsewhere)", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    f.ok({ version: "6" });
    await w.setStructure(1, S);
    f.ok({ version: "7" });
    await w.setLabelOffset(1, 31, null);
    f.ok({ courses: [{ id: 2, version: "8" }] });
    await w.deleteControl(31);
    expect([...w.ownCourseVersions].sort()).toEqual(["6", "7", "8"]);
  });

  it("a move against a description change elsewhere is re-sent once with the server's token", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("control", 31, "5");
    f.fail(conflictError({ kind: "control", id: 31, version: "9", current: { xpos: 10, ypos: 20 }, differing: ["description"] }));
    f.ok({ version: "10" });
    await w.updateControl({ id: 31, xpos: 15, ypos: 25, autoDescribe: true }, { x: 10, y: 20 });
    expect(f.calls.map((c) => c.input.baseVersion)).toEqual(["5", "9"]);
    expect(w.versions.get("control", 31)).toBe("10");
  });

  it("a move against another move throws `moved` with their position", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    f.fail(conflictError({ kind: "control", id: 31, version: "9", current: { xpos: 12, ypos: 20 }, differing: ["xpos"] }));
    const err = await w.updateControl({ id: 31, xpos: 15, ypos: 25 }, { x: 10, y: 20 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EditorConflict);
    expect((err as EditorConflict).decision).toEqual({ kind: "moved", version: "9", theirs: { x: 12, y: 20 } });
    expect(f.calls).toHaveLength(1);
    // The book took the server's token: "keep mine" re-sends from it.
    expect(w.versions.get("control", 31)).toBe("9");
  });

  it("a queued move sends the token it was queued with, not the book's newer one (D9c, §9 \"Offline\")", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("control", 31, "12");
    f.fail(conflictError({ kind: "control", id: 31, version: "12", current: { xpos: 10, ypos: 20 }, differing: ["checkedAt", "checkedBy"] }));
    f.ok({ version: "13" });
    await w.updateControl({ id: 31, xpos: 15, ypos: 25, autoDescribe: true }, { x: 10, y: 20 }, { baseVersion: "5" });
    // The stale base answers CONFLICT; only a check changed there, so it rebases once on the server's token.
    expect(f.calls.map((c) => c.input.baseVersion)).toEqual(["5", "12"]);
    expect(w.versions.get("control", 31)).toBe("13");
    // Moved there too: `moved`, as without the override.
    w.versions.seed("control", 31, "20");
    f.fail(conflictError({ kind: "control", id: 31, version: "20", current: { xpos: 11, ypos: 20 }, differing: ["xpos"] }));
    const err = await w.updateControl({ id: 31, xpos: 16, ypos: 25 }, { x: 15, y: 25 }, { baseVersion: "13" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EditorConflict);
    expect(f.calls[2].input.baseVersion).toBe("13");
  });

  it("a stale structure throws `refresh` with the differing items, never re-sent", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    f.fail(conflictError({ kind: "course", id: 1, version: "9", current: {}, differing: ["32"] }));
    const err = await w.setStructure(1, S).catch((e: unknown) => e);
    expect((err as EditorConflict).decision).toEqual({ kind: "refresh", differing: ["32"] });
    expect(f.calls).toHaveLength(1);
  });

  it("description instructions: course.update with the course's token, the result seeds it and counts as own (E3b)", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("course", 1, "5");
    f.ok({ ok: true, version: "6" });
    await w.setInstructions(1, { finish: { kind: "14.1" } });
    expect(f.calls[0]).toEqual({ proc: "courseUpdate", input: { id: 1, descriptionInstructions: { finish: { kind: "14.1" } }, baseVersion: "5" } });
    expect(w.versions.get("course", 1)).toBe("6");
    expect(w.ownCourseVersions.has("6")).toBe(true);
    // Undo clears the column: null is sent as null, on the token the first write returned.
    f.ok({ ok: true, version: "7" });
    await w.setInstructions(1, null);
    expect(f.calls[1].input).toEqual({ id: 1, descriptionInstructions: null, baseVersion: "6" });
  });

  it("description instructions on a stale token: `refresh`, never re-sent, the server's token kept (E3b)", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("course", 1, "5");
    f.fail(conflictError({ kind: "course", id: 1, version: "9", current: {}, differing: [] }));
    const err = await w.setInstructions(1, { finish: { kind: "14.2" } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EditorConflict);
    expect((err as EditorConflict).decision.kind).toBe("refresh");
    expect(f.calls).toHaveLength(1);
    expect(w.versions.get("course", 1)).toBe("9");
  });

  /** A client whose `setStructure` answers only when the test resolves it, so two writes can overlap. */
  function heldClient() {
    const sent: { baseVersion: unknown; answer: (v: unknown) => void; refuse: (e: unknown) => void }[] = [];
    const mutate = vi.fn((input: Record<string, unknown>) => new Promise((answer, refuse) => sent.push({ baseVersion: input.baseVersion, answer, refuse })));
    const client = {
      course: { setStructure: { mutate }, setControlLabelOffset: { mutate }, update: { mutate } },
      control: { update: { mutate } },
    } as unknown as EditorClient;
    return { client, sent };
  }
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it("a write made while one of the same course is in flight waits for it and sends its token (Ctrl+Z twice, bugfix-editor-overlapping-course-writes)", async () => {
    const h = heldClient();
    const w = new EditorWrites(h.client);
    w.versions.seed("course", 1, "5");
    const first = w.setStructure(1, S);
    const second = w.setStructure(1, S);
    const label = w.setLabelOffset(1, 31, null);
    await settle();
    // One in flight: the second is not sent before the first's reply has seeded its token.
    expect(h.sent.map((s) => s.baseVersion)).toEqual(["5"]);
    h.sent[0].answer({ version: "6" });
    await first;
    await settle();
    expect(h.sent.map((s) => s.baseVersion)).toEqual(["5", "6"]);
    h.sent[1].answer({ version: "7" });
    await second;
    await settle();
    // The label offset takes no token but advances the course's: it queues as a course write.
    expect(h.sent).toHaveLength(3);
    h.sent[2].answer({ version: "8" });
    await label;
    expect(w.versions.get("course", 1)).toBe("8");
  });

  it("a refused write does not stop the queue: the next sends the token the refusal seeded", async () => {
    const h = heldClient();
    const w = new EditorWrites(h.client);
    w.versions.seed("course", 1, "5");
    const first = w.setStructure(1, S).catch((e: unknown) => e);
    const second = w.setStructure(1, S);
    await settle();
    h.sent[0].refuse(conflictError({ kind: "course", id: 1, version: "9", current: {}, differing: ["32"] }));
    expect(await first).toBeInstanceOf(EditorConflict);
    await settle();
    expect(h.sent.map((s) => s.baseVersion)).toEqual(["5", "9"]);
    h.sent[1].answer({ version: "10" });
    await expect(second).resolves.toEqual({ version: "10" });
  });

  it("writes of different rows do not wait for each other", async () => {
    const h = heldClient();
    const w = new EditorWrites(h.client);
    void w.setStructure(1, S);
    void w.setStructure(2, S);
    void w.updateControl({ id: 31, xpos: 1, ypos: 2 });
    await settle();
    expect(h.sent).toHaveLength(3);
  });

  it("other errors pass through", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    f.fail(new Error("boom"));
    await expect(w.setStructure(1, S)).rejects.toThrow("boom");
  });

  it("a code change re-keys the control's token; delete seeds the courses it advanced", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    f.ok({ version: "7" });
    await w.updateControl({ id: 31, codes: "45" });
    expect(w.versions.get("control", 45)).toBe("7");
    f.ok({ courses: [{ id: 1, version: "8" }] });
    await w.deleteControl(45);
    expect(w.versions.get("course", 1)).toBe("8");
  });

  it("course objects: create seeds the token, update sends it, a stale one is a refresh (§7)", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    f.ok({ id: 9, version: "40" });
    await w.createObject({ kind: "whiteout", geometry: [], props: {}, scope: { all: true } });
    f.ok({ id: 9, version: "41" });
    await w.updateObject({ id: 9, props: {} });
    expect(f.calls[1]).toMatchObject({ proc: "objUpdate", input: { id: 9, baseVersion: "40" } });
    expect(w.versions.get("object", 9)).toBe("41");
    f.fail(conflictError({ kind: "object", id: 9, version: "50", current: {}, differing: null }));
    await expect(w.deleteObject(9)).rejects.toBeInstanceOf(EditorConflict);
    expect(f.calls[2]).toMatchObject({ proc: "objDelete", input: { id: 9, baseVersion: "41" } });
    expect(w.versions.get("object", 9)).toBe("50");
  });

  it("createObjects creates in order; a failure deletes the ones made and rethrows (J12)", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    const body = { kind: "whiteout" as const, geometry: [], props: {}, scope: { all: true as const } };
    f.ok({ id: 1, version: "1" });
    f.ok({ id: 2, version: "2" });
    expect((await w.createObjects([body, body])).map((o) => o.id)).toEqual([1, 2]);
    f.ok({ id: 3, version: "3" });
    f.fail(new Error("boom"));
    f.ok({});
    await expect(w.createObjects([body, body])).rejects.toThrow("boom");
    expect(f.calls.at(-1)).toMatchObject({ proc: "objDelete", input: { id: 3, baseVersion: "3" } });
  });

  it("updateObjects and deleteObjects run in order; a failure puts the done ones back and rethrows (J16)", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("object", 1, "1");
    w.versions.seed("object", 2, "2");
    const g = (x: number) => [{ x, y: 0 }];
    f.ok({ id: 1, version: "3" });
    f.fail(new Error("boom"));
    f.ok({ id: 1, version: "4" });
    await expect(w.updateObjects([
      { input: { id: 1, geometry: g(5) }, undo: { id: 1, geometry: g(0) } },
      { input: { id: 2, geometry: g(5) }, undo: { id: 2, geometry: g(0) } },
    ])).rejects.toThrow("boom");
    expect(f.calls.at(-1)).toMatchObject({ proc: "objUpdate", input: { id: 1, geometry: g(0), baseVersion: "3" } });
    const body = { kind: "whiteout" as const, geometry: [], props: {}, scope: { all: true as const } };
    f.ok({});
    f.fail(new Error("gone"));
    f.ok({ id: 9, version: "1" });
    await expect(w.deleteObjects([{ id: 1, body }, { id: 2, body }])).rejects.toThrow("gone");
    expect(f.calls.at(-1)).toMatchObject({ proc: "objCreate", input: body });
  });

  it("an object edit goes on the token it was made on, through this client's own writes only (§3 Tokens)", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    const g = (x: number) => [{ x, y: 0 }];
    w.versions.seed("object", 1, "10");
    f.ok({ id: 1, version: "11" });
    await w.updateObject({ id: 1, geometry: g(1) }, "10");
    // Made while the list still showed 10: on this client's own 11.
    f.ok({ id: 1, version: "12" });
    await w.updateObject({ id: 1, geometry: g(2) }, "10");
    expect(f.calls.at(-1)).toMatchObject({ proc: "objUpdate", input: { baseVersion: "11" } });
    // Somebody else's 20 is in the list, the edit was made on 12: sent on 12, for the server to refuse.
    w.versions.seed("object", 1, "20");
    f.ok({ id: 1, version: "21" });
    await w.updateObject({ id: 1, geometry: g(3) }, "12");
    expect(f.calls.at(-1)).toMatchObject({ input: { baseVersion: "12" } });
    // In an undo the entry's own token counts, not the edit's.
    f.ok({ id: 1, version: "22" });
    await w.guarded([{ kind: "object", id: 1, version: "21" }], () => w.updateObject({ id: 1, geometry: g(0) }, "10"));
    expect(f.calls.at(-1)).toMatchObject({ input: { baseVersion: "21" } });
    // Several at once: each on its own.
    w.versions.seed("object", 2, "50");
    f.ok({ id: 2, version: "51" });
    await w.updateObjects([{ input: { id: 2, geometry: g(1) }, undo: { id: 2, geometry: g(0) }, since: "40" }]);
    expect(f.calls.at(-1)).toMatchObject({ input: { id: 2, baseVersion: "40" } });
  });

  it("check-off sends no token and seeds the control's from the result (§9)", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("control", 31, "5");
    f.ok({ version: "9" });
    await w.checkControl(31, true);
    expect(f.calls[0]).toEqual({ proc: "check", input: { controlId: 31, checked: true } });
    await w.updateControl({ id: 31, xpos: 1, ypos: 2 });
    expect(f.calls[1].input.baseVersion).toBe("9");
  });

  it("map patch writes carry the document hash and no token; the reply is returned, a refusal propagates (§13)", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    f.ok({ version: "7", patch: null });
    const res = await w.applyPatchChange("ab".repeat(32), { put: [{ op: "hide", sourceIndex: 4 }] });
    expect(res).toEqual({ version: "7", patch: null });
    expect(f.calls[0]).toEqual({ proc: "patchApply", input: { documentHash: "ab".repeat(32), put: [{ op: "hide", sourceIndex: 4 }] } });
    f.ok({ version: "8", patch: null });
    await w.setPatchEnabled(false);
    expect(f.calls[1]).toEqual({ proc: "patchEnabled", input: { enabled: false } });
    f.fail(new Error("PATCH_STALE: the patch is keyed to another document"));
    await expect(w.applyPatchChange("ab".repeat(32), { remove: ["hide:4"] })).rejects.toThrow(/PATCH_STALE/);
    expect(f.calls).toHaveLength(3);
    // G12b: *Attach* with an object, or with a picked symbol and no object.
    f.ok({ version: "9", patch: null });
    await w.attachUnresolvedPatch("ab".repeat(32), "k1", { sourceIndex: 5 });
    expect(f.calls[3]).toEqual({ proc: "patchAttach", input: { documentHash: "ab".repeat(32), key: "k1", sourceIndex: 5 } });
    f.ok({ version: "10", patch: null });
    await w.attachUnresolvedPatch("ab".repeat(32), "k2", { symbol: { patch: "ISOM2017-2:204" } });
    expect(f.calls[4]).toEqual({ proc: "patchAttach", input: { documentHash: "ab".repeat(32), key: "k2", symbol: { patch: "ISOM2017-2:204" } } });
  });

  it("GPS track writes pass their input through and return the reply; a refusal propagates (docs/map-gps-tracks.md §5.1)", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    const points = { lat: [1, 2], lng: [3, 4], time: null, ele: null };
    f.ok({ tracks: [{ id: "t1" }] });
    expect(await w.importTracks([{ name: "A", sourceName: "a.gpx", points }])).toEqual({ tracks: [{ id: "t1" }] });
    expect(f.calls[0]).toEqual({ proc: "trackImport", input: { tracks: [{ name: "A", sourceName: "a.gpx", points }] } });
    f.ok({ id: "t1", name: "B" });
    await w.updateTrack({ id: "t1", name: "B" });
    expect(f.calls[1]).toEqual({ proc: "trackUpdate", input: { id: "t1", name: "B" } });
    f.ok({ removed: 1 });
    expect(await w.removeTracks(["t1"])).toEqual({ removed: 1 });
    expect(f.calls[2]).toEqual({ proc: "trackRemove", input: { ids: ["t1"] } });
    f.ok({ tracks: [] });
    await w.markTracksConverted([{ id: "t1", opId: null }]);
    expect(f.calls[3]).toEqual({ proc: "trackConverted", input: { marks: [{ id: "t1", opId: null }] } });
    f.fail(new Error("TRACK_LIMIT: the event would hold more than 200 tracks"));
    await expect(w.importTracks([{ name: null, sourceName: "b.gpx", points }])).rejects.toThrow(/TRACK_LIMIT/);
    // G27: split with the client's part ids.
    f.ok({ tracks: [{ id: "l" }, { id: "r" }] });
    expect(await w.splitTrack({ id: "t1", index: 3, ids: ["l", "r"] })).toEqual({ tracks: [{ id: "l" }, { id: "r" }] });
    expect(f.calls.at(-1)).toEqual({ proc: "trackSplit", input: { id: "t1", index: 3, ids: ["l", "r"] } });
    f.fail(new Error("TRACK_SPLIT_INVALID: index 1 leaves fewer than two points"));
    await expect(w.splitTrack({ id: "t1", index: 1, ids: ["l", "r"] })).rejects.toThrow(/TRACK_SPLIT_INVALID/);
  });

  it("without a mapTrack client the track writes refuse", async () => {
    const f = fakeClient();
    const w = new EditorWrites({ ...f.client, mapTrack: undefined });
    expect(() => w.removeTracks(["t1"])).toThrow(/not available/);
    expect(() => w.splitTrack({ id: "t1", index: 3, ids: ["l", "r"] })).toThrow(/not available/);
  });

  it("without a mapPatch client the patch writes refuse", async () => {
    const f = fakeClient();
    const w = new EditorWrites({ ...f.client, mapPatch: undefined });
    expect(() => w.setPatchEnabled(true)).toThrow(/not available/);
  });
});

describe("EditorWrites: own chain and the D6 undo guard (docs/course-editor.md §3)", () => {
  const courseConflict = (version: string) => conflictError({ kind: "course", id: 1, version, differing: ["31"] });

  it("the chain links each own result to the token it was sent on; stillMine follows it, a foreign token breaks it", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("course", 1, "5");
    f.ok({ version: "6" });
    f.ok({ version: "7" });
    await w.setStructure(1, S);
    await w.setLabelOffset(1, 31, { dx: 1, dy: 0 });
    expect(w.chainEnd("course", 1, "5")).toBe("7");
    expect(w.stillMine("course", 1, "6")).toBe(true);
    w.versions.seed("course", 1, "8"); // someone else's write, seen by the poll
    expect(w.stillMine("course", 1, "6")).toBe(false);
  });

  it("own → foreign → own does not count as mine: the own write after the foreign one links from the foreign token", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("course", 1, "5");
    f.ok({ version: "6" });
    await w.setStructure(1, S);
    w.versions.seed("course", 1, "7");
    f.ok({ version: "8" });
    await w.setStructure(1, S);
    expect(w.versions.get("course", 1)).toBe("8");
    expect(w.stillMine("course", 1, "6")).toBe(false);
    expect(w.stillMine("course", 1, "7")).toBe(true);
  });

  it("a structure built on an older token is sent on it, not on the newer one course.list seeded (CRS-049)", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("course", 1, "5");
    w.versions.seed("course", 1, "6"); // B's write, from the list refetch; the detail still says 5
    f.fail(courseConflict("6"));
    await expect(w.setStructure(1, S, { since: "5" })).rejects.toBeInstanceOf(EditorConflict);
    expect(f.calls[0].input.baseVersion).toBe("5");
  });

  it("collect returns the rows the call's own writes produced, the last token per row", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    f.ok({ version: "6" });
    f.ok({ version: "7" });
    f.ok({ version: "40" });
    const { rows } = await w.collect(async () => {
      await w.setStructure(1, S);
      await w.setStructure(1, S);
      await w.updateControl({ id: 31, description: null });
    });
    expect(rows).toEqual([{ kind: "course", id: 1, version: "7" }, { kind: "control", id: 31, version: "40" }]);
  });

  it("guarded: an undo of a course changed elsewhere since is skipped before anything is written", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("course", 1, "6");
    w.versions.seed("course", 1, "7"); // B reordered
    await expect(w.guarded([{ kind: "course", id: 1, version: "6" }], () => w.setStructure(1, S))).rejects.toBeInstanceOf(UndoSkipped);
    expect(f.calls).toEqual([]);
  });

  it("guarded: sent on the entry's own chain, a refusal is UndoSkipped (never a rebase), the rows renewed on success", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("course", 1, "6");
    f.ok({ version: "9" });
    expect(await w.guarded([{ kind: "course", id: 1, version: "6" }], () => w.setStructure(1, S))).toEqual([{ kind: "course", id: 1, version: "9" }]);
    expect(f.calls[0].input.baseVersion).toBe("6");
    // A change the poll has not seen yet: the server refuses the token.
    f.fail(courseConflict("12"));
    await expect(w.guarded([{ kind: "course", id: 1, version: "9" }], () => w.setStructure(1, S))).rejects.toBeInstanceOf(UndoSkipped);
    expect(f.calls).toHaveLength(2);
  });

  it("guarded: edit A, edit B, undo B, undo A all go through on the own chain (a label-offset write between them too)", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("course", 1, "5");
    f.ok({ version: "6" });
    const a = await w.collect(() => w.setStructure(1, S));
    f.ok({ version: "7" });
    await w.setLabelOffset(1, 31, null);
    f.ok({ version: "8" });
    const b = await w.collect(() => w.setStructure(1, S));
    f.ok({ version: "9" });
    await w.guarded(b.rows, () => w.setStructure(1, S));
    f.ok({ version: "10" });
    await w.guarded(a.rows, () => w.setStructure(1, S));
    // The label offset sends no token (it links from the book's 6).
    expect(f.calls.map((c) => c.input.baseVersion)).toEqual(["5", undefined, "7", "8", "9"]);
  });

  it("guarded: a control whose description only was changed elsewhere still has its move undone, keeping their description", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("control", 31, "20");
    f.fail(conflictError({ kind: "control", id: 31, version: "21", differing: ["description"] }));
    f.ok({ version: "22" });
    await w.guarded([{ kind: "control", id: 31, version: "20" }], () => w.updateControl({ id: 31, xpos: 1, ypos: 2, description: null }));
    expect(f.calls[1].input).toEqual({ id: 31, xpos: 1, ypos: 2, baseVersion: "21" });
  });

  it("guarded: two move undos across a description change elsewhere both go through; a description undo across it is skipped", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    // Two own moves: 10 → 11 → 12. Then Anna edits the description: 13.
    w.versions.seed("control", 31, "10");
    f.ok({ version: "11" });
    await w.updateControl({ id: 31, xpos: 5, ypos: 5 }, { x: 0, y: 0 });
    f.ok({ version: "12" });
    await w.updateControl({ id: 31, xpos: 9, ypos: 9 }, { x: 5, y: 5 });
    w.versions.seed("control", 31, "13");
    // Undo 1 (entry token 12): refused on 12, the field rule passes on 13 → 14.
    f.fail(conflictError({ kind: "control", id: 31, version: "13", differing: ["description"] }));
    f.ok({ version: "14" });
    await w.guarded([{ kind: "control", id: 31, version: "12" }], () => w.updateControl({ id: 31, xpos: 5, ypos: 5 }, { x: 9, y: 9 }));
    // Undo 2 (entry token 11): its own chain crosses the pass, so it goes out on 14 and is accepted.
    f.ok({ version: "15" });
    await w.guarded([{ kind: "control", id: 31, version: "11" }], () => w.updateControl({ id: 31, xpos: 0, ypos: 0, description: null }, { x: 5, y: 5 }));
    const last = f.calls[f.calls.length - 1].input;
    expect(last).toEqual({ id: 31, xpos: 0, ypos: 0, baseVersion: "14" });
    // An undo about the description that crosses the same pass is skipped without a write.
    const before = f.calls.length;
    await expect(w.guarded([{ kind: "control", id: 31, version: "11" }], () => w.updateControl({ id: 31, description: "old" }))).rejects.toBeInstanceOf(UndoSkipped);
    expect(f.calls.length).toBe(before);
  });

  it("guarded: undo, redo, undo of a move across a description change elsewhere never writes the description", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("control", 31, "1");
    f.ok({ version: "2" });
    await w.updateControl({ id: 31, xpos: 5, ypos: 5 }, { x: 0, y: 0 });
    w.versions.seed("control", 31, "3"); // Anna's description
    f.fail(conflictError({ kind: "control", id: 31, version: "3", differing: ["description"] }));
    f.ok({ version: "4" });
    let rows = await w.guarded([{ kind: "control", id: 31, version: "2" }], () => w.updateControl({ id: 31, xpos: 0, ypos: 0, description: "orig" }, { x: 5, y: 5 }));
    f.ok({ version: "5" });
    rows = await w.guarded(rows, () => w.updateControl({ id: 31, xpos: 5, ypos: 5 }, { x: 0, y: 0 }));
    f.ok({ version: "6" });
    await w.guarded(rows, () => w.updateControl({ id: 31, xpos: 0, ypos: 0, description: "orig" }, { x: 5, y: 5 }));
    expect(f.calls[f.calls.length - 1].input).toEqual({ id: 31, xpos: 0, ypos: 0, baseVersion: "5" });
  });

  it("guarded: a description left out takes autoDescribe with it", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("control", 31, "20");
    f.fail(conflictError({ kind: "control", id: 31, version: "21", differing: ["description"] }));
    f.ok({ version: "22" });
    await w.guarded([{ kind: "control", id: 31, version: "20" }], () => w.updateControl({ id: 31, xpos: 1, ypos: 2, autoDescribe: true }, { x: 0, y: 0 }));
    expect(f.calls[1].input).toEqual({ id: 31, xpos: 1, ypos: 2, baseVersion: "21" });
  });

  it("guarded: a second conflict on the field-rule re-send is UndoSkipped, not a raw error", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("control", 31, "20");
    f.fail(conflictError({ kind: "control", id: 31, version: "21", differing: ["description"] }));
    f.fail(conflictError({ kind: "control", id: 31, version: "22", differing: ["description"] }));
    await expect(w.guarded([{ kind: "control", id: 31, version: "20" }], () => w.updateControl({ id: 31, xpos: 1, ypos: 2 }, { x: 0, y: 0 }))).rejects.toBeInstanceOf(UndoSkipped);
    expect(w.versions.get("control", 31)).toBe("22");
  });

  it("guarded: a control moved elsewhere, or changed in an unknown way, skips the move undo", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("control", 31, "20");
    f.fail(conflictError({ kind: "control", id: 31, version: "21", differing: ["xpos", "ypos"] }));
    await expect(w.guarded([{ kind: "control", id: 31, version: "20" }], () => w.updateControl({ id: 31, xpos: 1, ypos: 2 }))).rejects.toBeInstanceOf(UndoSkipped);
    f.fail(conflictError({ kind: "control", id: 31, version: "22", differing: null }));
    await expect(w.guarded([{ kind: "control", id: 31, version: "20" }], () => w.updateControl({ id: 31, xpos: 1, ypos: 2 }))).rejects.toBeInstanceOf(UndoSkipped);
  });

  it("guarded: an own radio toggle (or any field the undo does not write) between an edit and its undo does not block it", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("control", 31, "20");
    f.fail(conflictError({ kind: "control", id: 31, version: "21", differing: ["radioType"] }));
    f.ok({ version: "22" });
    await w.guarded([{ kind: "control", id: 31, version: "20" }], () => w.updateControl({ id: 31, description: null }));
    expect(f.calls[1].input).toEqual({ id: 31, description: null, baseVersion: "21" });
  });

  it("guarded: a description undo is skipped when the other side changed the description", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("control", 31, "20");
    f.fail(conflictError({ kind: "control", id: 31, version: "21", differing: ["description"] }));
    await expect(w.guarded([{ kind: "control", id: 31, version: "20" }], () => w.updateControl({ id: 31, description: null }))).rejects.toBeInstanceOf(UndoSkipped);
  });

  it("a kind change's re-mirrored courses are own tokens: a structure undo after it still goes through", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("course", 1, "5");
    f.ok({ version: "6" });
    const edit = await w.collect(() => w.setStructure(1, S));
    f.ok({ version: "40", courses: [{ id: 1, version: "7" }] });
    await w.updateControl({ id: 31, kind: "start" } as never);
    expect(w.stillMine("course", 1, edit.rows[0]!.version)).toBe(true);
  });

  it("adoptOwn links answered sheet tokens from the book's", () => {
    const w = new EditorWrites(fakeClient().client);
    w.versions.seed("sheet", 3, "10");
    w.adoptOwn("sheet", [{ seq: 3, version: "11" }]);
    expect(w.stillMine("sheet", 3, "10")).toBe(true);
  });

  it("guarded: a course object's undo is never rebased (D6 per object)", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("object", 5, "30");
    f.fail(conflictError({ kind: "object", id: 5, version: "31", differing: ["props"] }));
    await expect(w.guarded([{ kind: "object", id: 5, version: "30" }], () => w.updateObject({ id: 5, geometry: { type: "Point", coordinates: [0, 0] } as never }))).rejects.toBeInstanceOf(UndoSkipped);
    expect(f.calls).toHaveLength(1);
  });

  it("writes outside an undo still rebase as before", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("control", 31, "20");
    f.fail(conflictError({ kind: "control", id: 31, version: "21", differing: ["description"] }));
    f.ok({ version: "22" });
    await w.updateControl({ id: 31, xpos: 1, ypos: 2 }, { x: 0, y: 0 });
    expect(f.calls[1].input.baseVersion).toBe("21");
  });
});

describe("EditorWrites: Layout rows and map patches one at a time (CRS-053, MAP-8)", () => {
  const deferred = <T,>() => { let resolve!: (v: T) => void; const p = new Promise<T>((r) => { resolve = r; }); return { p, resolve }; };

  it("a second sheet write waits for the first and is sent on its token", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 3, "10");
    const first = deferred<{ version: string }>();
    const sent: (string | undefined)[] = [];
    const one = w.writeRow("sheet", 3, (base) => { sent.push(base); return first.p; });
    const two = w.writeRow("sheet", 3, async (base) => { sent.push(base); return { version: "12" }; });
    await Promise.resolve();
    expect(sent).toEqual(["10"]);
    first.resolve({ version: "11" });
    await one;
    await two;
    expect(sent).toEqual(["10", "11"]);
    expect(w.stillMine("sheet", 3, "10")).toBe(true);
  });

  it("a stale sheet token is a refresh; inside an undo, UndoSkipped", async () => {
    const w = new EditorWrites(fakeClient().client);
    w.versions.seed("sheet", 3, "10");
    const stale = () => Promise.reject(conflictError({ kind: "sheet", id: 3, version: "13", differing: null }));
    await expect(w.writeRow("sheet", 3, stale)).rejects.toBeInstanceOf(EditorConflict);
    w.versions.seed("sheet", 3, "13");
    await expect(w.guarded([{ kind: "sheet", id: 3, version: "10" }], () => w.writeRow("sheet", 3, async () => ({ version: "14" })))).rejects.toBeInstanceOf(UndoSkipped);
  });

  it("a gesture built on a refused gesture is refused too (since), one built on an own write goes on its result", async () => {
    const w = new EditorWrites(fakeClient().client);
    w.versions.seed("sheet", 3, "10");
    const sent: (string | undefined)[] = [];
    // Gesture 1 is refused: another setter wrote 13. Gesture 2 was built on gesture 1's snapshot, i.e. on 10.
    const one = w.writeRow("sheet", 3, (base) => { sent.push(base); return Promise.reject(conflictError({ kind: "sheet", id: 3, version: "13", differing: null })); }, "10");
    const two = w.writeRow("sheet", 3, (base) => {
      sent.push(base);
      return base === "13" ? Promise.resolve({ version: "14" }) : Promise.reject(conflictError({ kind: "sheet", id: 3, version: "13", differing: null }));
    }, "10");
    await expect(one).rejects.toBeInstanceOf(EditorConflict);
    await expect(two).rejects.toBeInstanceOf(EditorConflict);
    expect(sent).toEqual(["10", "10"]);
    // Built on 13 and an own write from there: the next one follows the own chain.
    await w.writeRow("sheet", 3, async () => ({ version: "14" }), "13");
    const after: (string | undefined)[] = [];
    await w.writeRow("sheet", 3, async (base) => { after.push(base); return { version: "15" }; }, "13");
    expect(after).toEqual(["14"]);
  });

  it("patch writes go one at a time, in order", async () => {
    const f = fakeClient();
    const order: string[] = [];
    const first = deferred<{ version: string; patch: null }>();
    (f.client.mapPatch!.applyChange.mutate as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => { order.push("a:start"); const r = await first.p; order.push("a:end"); return r; });
    (f.client.mapPatch!.setEnabled.mutate as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => { order.push("b"); return { version: "8", patch: null }; });
    const w = new EditorWrites(f.client);
    const a = w.applyPatchChange("h", { ops: {} } as never);
    const b = w.setPatchEnabled(false);
    await Promise.resolve();
    expect(order).toEqual(["a:start"]);
    first.resolve({ version: "7", patch: null });
    await a;
    await b;
    expect(order).toEqual(["a:start", "a:end", "b"]);
  });
});

describe("EditorWrites: shared page objects (docs/course-layout.md §2 \"Version tokens\", K6a)", () => {
  const deferred = <T,>() => { let resolve!: (v: T) => void; const p = new Promise<T>((r) => { resolve = r; }); return { p, resolve }; };
  const rect = { id: "a", anchor: "page", kind: "rectangle", x: 1, y: 2, width: 3, height: 4 } as never;
  const stale = (version: string) => conflictError({ kind: "pageObject", id: 7, version, current: null, differing: null });

  it("create seeds the token; two updates go one at a time, the second on the first reply's token", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    f.ok({ id: 7, version: "40" });
    expect(await w.createPageObject({ map: 3, object: rect, scope: { courses: "all" } })).toMatchObject({ id: 7 });
    expect(f.calls[0]).toMatchObject({ proc: "pageCreate", input: { map: 3 } });
    expect(w.versions.get("pageObject", 7)).toBe("40");
    const first = deferred<{ id: number; version: string }>();
    f.ok(first.p);
    f.ok({ id: 7, version: "42" });
    const one = w.updatePageObject({ id: 7, object: rect });
    const two = w.updatePageObject({ id: 7, z: 3 });
    await Promise.resolve();
    await Promise.resolve();
    expect(f.calls.slice(1).map((c) => c.input.baseVersion)).toEqual(["40"]);
    first.resolve({ id: 7, version: "41" });
    await one;
    await two;
    expect(f.calls.slice(1).map((c) => [c.proc, c.input.baseVersion])).toEqual([["pageUpdate", "40"], ["pageUpdate", "41"]]);
    expect(w.stillMine("pageObject", 7, "40")).toBe(true);
  });

  it("a row made again by an undone delete: writes of the old id go to the new row, on this client's own chain (D6)", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("pageObject", 5, "10");
    f.ok({ id: 5, version: "11" });
    const { rows: edit } = await w.collect(() => w.updatePageObject({ id: 5, object: rect }));
    expect(edit).toEqual([{ kind: "pageObject", id: 5, version: "11" }]);
    f.ok({ id: 5 });
    await w.removePageObject(5);
    f.ok({ id: 9, version: "20" });
    expect(await w.remakePageObject(5, { map: 3, object: rect, scope: { courses: "all" } })).toMatchObject({ id: 9 });
    expect(w.rowNow("pageObject", 5)).toBe(9);
    expect(w.rowNow("pageObject", 9)).toBe(9);
    expect(w.rowNow("object", 5)).toBe(5);

    // The earlier edit's undo goes to row 9 on the token it was made with, and the entry names row 9 from then on.
    f.ok({ id: 9, version: "21" });
    const after = await w.guarded(edit, () => w.updatePageObject({ id: 5, object: rect }));
    expect(f.calls.at(-1)).toMatchObject({ proc: "pageUpdate", input: { id: 9, baseVersion: "20" } });
    expect(after).toContainEqual({ kind: "pageObject", id: 9, version: "21" });

    // Changed by another setter since (a read seeded their token): skipped, nothing sent.
    w.versions.seed("pageObject", 9, "150");
    const sent = f.calls.length;
    const skipped = await w.guarded(edit, () => w.updatePageObject({ id: 5, object: rect })).catch((e: unknown) => e);
    expect(skipped).toBeInstanceOf(UndoSkipped);
    expect(skipped).toMatchObject({ kind: "pageObject", id: 9 });
    expect(f.calls).toHaveLength(sent);
  });

  it("a remade row changed elsewhere that no read has shown yet: the server's refusal is a skipped undo", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("pageObject", 5, "11");
    f.ok({ id: 9, version: "20" });
    await w.remakePageObject(5, { map: 3, object: rect, scope: { courses: "all" } });
    f.fail(conflictError({ kind: "pageObject", id: 9, version: "150", current: null, differing: null }));
    const skipped = await w.guarded([{ kind: "pageObject", id: 5, version: "11" }], () => w.updatePageObject({ id: 5, object: rect })).catch((e: unknown) => e);
    expect(skipped).toBeInstanceOf(UndoSkipped);
    expect(f.calls.at(-1)).toMatchObject({ proc: "pageUpdate", input: { id: 9, baseVersion: "20" } });

  });

  it("a second delete and undo extend the chain: steps of either earlier row go to the newest", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("pageObject", 5, "11");
    f.ok({ id: 9, version: "20" });
    await w.remakePageObject(5, { map: 3, object: rect, scope: { courses: "all" } });
    f.ok({ id: 9 });
    await w.removePageObject(5);
    expect(f.calls.at(-1)).toMatchObject({ proc: "pageRemove", input: { id: 9, baseVersion: "20" } });
    f.ok({ id: 12, version: "30" });
    await w.remakePageObject(5, { map: 3, object: rect, scope: { courses: "all" } });
    expect(w.rowNow("pageObject", 5)).toBe(12);
    expect(w.rowNow("pageObject", 9)).toBe(12);
    f.ok({ id: 12, version: "31" });
    await w.guarded([{ kind: "pageObject", id: 5, version: "11" }, { kind: "pageObject", id: 9, version: "20" }], () => w.updatePageObject({ id: 9, object: rect }));
    expect(f.calls.at(-1)).toMatchObject({ proc: "pageUpdate", input: { id: 12, baseVersion: "30" } });
  });

  it("a row changed elsewhere before this client deleted it: an earlier step is skipped after the remake too (D6)", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("pageObject", 5, "10");
    f.ok({ id: 5, version: "11" });
    const { rows: edit } = await w.collect(() => w.updatePageObject({ id: 5, object: rect }));
    // Another setter's edit, shown by a read; then this client's delete (sent on their token) and its undo.
    w.versions.seed("pageObject", 5, "100");
    expect(w.stillMine("pageObject", 5, "11")).toBe(false);
    f.ok({ id: 5 });
    await w.removePageObject(5);
    expect(f.calls.at(-1)).toMatchObject({ proc: "pageRemove", input: { id: 5, baseVersion: "100" } });
    f.ok({ id: 9, version: "20" });
    await w.remakePageObject(5, { map: 3, object: rect, scope: { courses: "all" } });
    const sent = f.calls.length;
    const skipped = await w.guarded(edit, () => w.updatePageObject({ id: 5, object: rect })).catch((e: unknown) => e);
    expect(skipped).toBeInstanceOf(UndoSkipped);
    // Named as the row it is now, so the entries of both rows go.
    expect(skipped).toMatchObject({ kind: "pageObject", id: 9 });
    expect(f.calls).toHaveLength(sent);

    // The same one hop on: an entry of row 9, changed elsewhere, deleted and made again as 12.
    f.ok({ id: 9, version: "21" });
    const { rows: second } = await w.collect(() => w.updatePageObject({ id: 9, object: rect }));
    w.versions.seed("pageObject", 9, "200");
    f.ok({ id: 9 });
    await w.removePageObject(9);
    f.ok({ id: 12, version: "30" });
    await w.remakePageObject(9, { map: 3, object: rect, scope: { courses: "all" } });
    const again = await w.guarded(second, () => w.updatePageObject({ id: 9, object: rect })).catch((e: unknown) => e);
    expect(again).toBeInstanceOf(UndoSkipped);
    expect(again).toMatchObject({ kind: "pageObject", id: 12 });
  });

  it("a stale token is a refresh of kind pageObject, never re-sent; remove sends the token too", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("pageObject", 7, "40");
    f.fail(stale("50"));
    const refused = await w.updatePageObject({ id: 7, object: rect }).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(EditorConflict);
    expect(refused).toMatchObject({ kind: "pageObject", id: 7, decision: { kind: "refresh" } });
    expect(f.calls).toHaveLength(1);
    expect(w.versions.get("pageObject", 7)).toBe("50");
    f.ok({ id: 7 });
    await w.removePageObject(7);
    expect(f.calls[1]).toMatchObject({ proc: "pageRemove", input: { id: 7, baseVersion: "50" } });
  });

  it("an edit built on a refused edit is refused too (since)", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("pageObject", 7, "40");
    f.fail(stale("50"));
    f.fail(stale("50"));
    const one = w.updatePageObject({ id: 7, object: rect }, "40");
    const two = w.updatePageObject({ id: 7, object: rect }, "40");
    await expect(one).rejects.toBeInstanceOf(EditorConflict);
    await expect(two).rejects.toBeInstanceOf(EditorConflict);
    // The second went on the token its body was built on, not on the one the refusal brought.
    expect(f.calls.map((c) => c.input.baseVersion)).toEqual(["40", "40"]);
  });

  it("inside an undo a stale token is UndoSkipped, and an object changed elsewhere is not written at all (D6)", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("pageObject", 7, "40");
    f.fail(stale("41"));
    await expect(w.guarded([{ kind: "pageObject", id: 7, version: "40" }], () => w.updatePageObject({ id: 7, object: rect }))).rejects.toBeInstanceOf(UndoSkipped);
    expect(f.calls).toHaveLength(1);
    await expect(w.guarded([{ kind: "pageObject", id: 7, version: "40" }], () => w.updatePageObject({ id: 7, object: rect }))).rejects.toBeInstanceOf(UndoSkipped);
    expect(f.calls).toHaveLength(1);
  });
});

describe("EditorWrites: share and unshare (docs/course-layout.md §3 \"Drawn with\", K6b)", () => {
  const deferred = <T,>() => { let resolve!: (v: T) => void; const p = new Promise<T>((r) => { resolve = r; }); return { p, resolve }; };
  const scope = { courses: "all" as const };
  const shared = (id: number, version: string) => ({ id, version, z: 1, paper: "A4-portrait", scope, object: { id: "o" } });

  it("a share goes on the sheet's token and gives both rows a token of this client's; a sheet write behind it waits and goes on the share's", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 3, "10");
    const held = deferred<unknown>();
    f.ok(held.p);
    f.ok({ version: "12" });
    const share = w.collect(() => w.sharePageObject({ map: 3, objectId: "o", scope }, { since: "10" }));
    const saves: (string | undefined)[] = [];
    const save = w.writeRow("sheet", 3, async (baseVersion) => { saves.push(baseVersion); return (await (f.client as never as { course: { update: { mutate(i: unknown): Promise<{ version: string }> } } }).course.update.mutate({})); }, "10");
    await Promise.resolve();
    await Promise.resolve();
    expect(f.calls.map((c) => c.proc)).toEqual(["pageShare"]);
    expect(f.calls[0].input).toEqual({ map: 3, objectId: "o", scope, mapBaseVersion: "10" });
    held.resolve({ object: shared(7, "40"), map: { id: 3, version: "11" } });
    const { value, rows } = await share;
    expect(value.object.id).toBe(7);
    await save;
    // Built on token 10, sent on the end of this client's own chain from it: the share's token.
    expect(saves).toEqual(["11"]);
    expect(rows).toEqual(expect.arrayContaining([{ kind: "sheet", id: 3, version: "11" }, { kind: "pageObject", id: 7, version: "40" }]));
    expect(w.stillMine("sheet", 3, "10")).toBe(true);
    expect(w.versions.get("pageObject", 7)).toBe("40");
  });

  it("an unshare sends both tokens, one write per row in flight; the sheet's new token is this client's", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 3, "10");
    w.versions.seed("pageObject", 7, "40");
    f.ok({ id: 7, objectId: "o", map: { id: 3, version: "11" } });
    expect(await w.unsharePageObject({ id: 7, map: 3 })).toMatchObject({ objectId: "o" });
    expect(f.calls[0]).toEqual({ proc: "pageUnshare", input: { id: 7, baseVersion: "40", map: 3, mapBaseVersion: "10" } });
    expect(w.stillMine("sheet", 3, "10")).toBe(true);
  });

  it("a stale sheet or object token is a refresh of that row, never re-sent; inside an undo it is skipped", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 3, "10");
    f.fail(conflictError({ kind: "sheet", id: 3, version: "50", current: null, differing: null }));
    const refused = await w.sharePageObject({ map: 3, objectId: "o", scope }).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(EditorConflict);
    expect(refused).toMatchObject({ kind: "sheet", id: 3, decision: { kind: "refresh" } });
    expect(w.versions.get("sheet", 3)).toBe("50");
    expect(f.calls).toHaveLength(1);

    w.versions.seed("pageObject", 7, "40");
    f.fail(conflictError({ kind: "pageObject", id: 7, version: "60", current: null, differing: null }));
    const skipped = await w.guarded([{ kind: "sheet", id: 3, version: "50" }, { kind: "pageObject", id: 7, version: "40" }], () => w.unsharePageObject({ id: 7, map: 3 })).catch((e: unknown) => e);
    expect(skipped).toBeInstanceOf(UndoSkipped);
    expect(skipped).toMatchObject({ kind: "pageObject", id: 7 });
    expect(w.versions.get("pageObject", 7)).toBe("60");
  });

  it("a share that undoes an unshare: the old row's steps go to the new row; the rows of a share or an unshare are tied to their sheet", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 3, "10");
    w.versions.seed("pageObject", 7, "40");
    f.ok({ id: 7, objectId: "o", map: { id: 3, version: "11" } });
    await w.unsharePageObject({ id: 7, map: 3 });
    f.ok({ object: shared(9, "60"), map: { id: 3, version: "12" } });
    await w.sharePageObject({ map: 3, objectId: "o", scope }, { was: 7 });
    expect(w.rowNow("pageObject", 7)).toBe(9);
    f.ok({ id: 9, version: "61" });
    await w.updatePageObject({ id: 7, z: 4 });
    expect(f.calls.at(-1)).toMatchObject({ proc: "pageUpdate", input: { id: 9, baseVersion: "60" } });
    // A skipped undo of either takes the other's entries with it (an older layout step would bring the object back as the map's own).
    expect(w.tiedRows("pageObject", 9)).toEqual([{ kind: "sheet", id: 3 }]);
    expect(w.tiedRows("pageObject", 7)).toEqual([{ kind: "sheet", id: 3 }]);
    expect(w.tiedRows("sheet", 3)).toEqual([{ kind: "pageObject", id: 9 }]);
    expect(w.tiedRows("sheet", 4)).toEqual([]);
  });

  it("ties reach through the object: shared from one map and taken back onto another, each map's steps go with the other's", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 3, "10");
    w.versions.seed("sheet", 4, "20");
    f.ok({ object: shared(7, "40"), map: { id: 3, version: "11" } });
    await w.sharePageObject({ map: 3, objectId: "o", scope });
    f.ok({ id: 7, objectId: "o", map: { id: 4, version: "21" } });
    await w.unsharePageObject({ id: 7, map: 4 });
    // The unshare undone: a new row, shared from map 4.
    f.ok({ object: shared(9, "60"), map: { id: 4, version: "22" } });
    await w.sharePageObject({ map: 4, objectId: "o", scope }, { was: 7 });
    const rows = (l: { kind: string; id: number }[]) => l.map((r) => `${r.kind}:${r.id}`).sort();
    // An older layout step of map 3 holds the object as its own: it goes when a step of map 4 or of the row is skipped.
    expect(rows(w.tiedRows("sheet", 4))).toEqual(["pageObject:9", "sheet:3"]);
    expect(rows(w.tiedRows("sheet", 3))).toEqual(["pageObject:9", "sheet:4"]);
    expect(rows(w.tiedRows("pageObject", 7))).toEqual(["sheet:3", "sheet:4"]);
    expect(w.tiedRows("sheet", 5)).toEqual([]);
  });
});


describe("EditorWrites: shared page objects moved to a map's paper (docs/course-layout.md §3 \"Left on another paper\", K7c)", () => {
  const deferred = <T,>() => { let resolve!: (v: T) => void; const p = new Promise<T>((r) => { resolve = r; }); return { p, resolve }; };
  const scope = { courses: "all" as const };
  const row = (id: number, version: string, paper = "A4-landscape") => ({ id, version, z: id, paper, scope, object: { id: `o${id}` } });
  const moved = (...rows: [number, string][]) => ({ moved: rows.map(([id, version]) => ({ object: row(id, version), from: "A4-portrait" })) });

  it("one write names every row with its token, in ascending order, behind the sheet's writes; each reply token is this client's own", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 3, "10");
    w.versions.seed("pageObject", 9, "90");
    w.versions.seed("pageObject", 7, "70");
    const held = deferred<{ version: string }>();
    const save = w.writeRow("sheet", 3, () => held.p);
    const move = w.collect(() => w.movePageObjects(3, [9, 7, 9]));
    await Promise.resolve();
    await Promise.resolve();
    // The paper change is still in flight: the server reads the map's paper, so the move waits for it.
    expect(f.calls).toEqual([]);
    held.resolve({ version: "11" });
    await save;
    f.ok(moved([7, "71"], [9, "91"]));
    const { value, rows } = await move;
    expect(f.calls).toEqual([{ proc: "pageMove", input: { map: 3, objects: [{ id: 7, baseVersion: "70" }, { id: 9, baseVersion: "90" }] } }]);
    expect(value.moved.map((m) => [m.object.id, m.from])).toEqual([[7, "A4-portrait"], [9, "A4-portrait"]]);
    expect(rows.filter((r) => r.kind === "pageObject")).toEqual([{ kind: "pageObject", id: 7, version: "71" }, { kind: "pageObject", id: 9, version: "91" }]);
    // The map's row is not written: its token is the paper change's.
    expect(w.versions.get("sheet", 3)).toBe("11");
    expect(w.stillMine("pageObject", 7, "70")).toBe(true);
    expect(w.versions.get("pageObject", 9)).toBe("91");
  });

  it("an edit of a row asked for while the move is in flight waits for it and goes on the move's token", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("pageObject", 7, "70");
    w.versions.seed("pageObject", 9, "90");
    const held = deferred<unknown>();
    f.ok(held.p);
    f.ok({ id: 9, version: "92" });
    const move = w.movePageObjects(3, [7, 9]);
    for (let i = 0; i < 10 && f.calls.length === 0; i++) await Promise.resolve();
    expect(f.calls.map((c) => c.proc)).toEqual(["pageMove"]);
    const edit = w.updatePageObject({ id: 9, z: 4 });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(f.calls.map((c) => c.proc)).toEqual(["pageMove"]);
    held.resolve(moved([7, "71"], [9, "91"]));
    await move;
    await edit;
    expect(f.calls[1]).toMatchObject({ proc: "pageUpdate", input: { id: 9, baseVersion: "91" } });
  });

  it("the way back sends each row's paper and token and does not wait for the sheet", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("pageObject", 7, "71");
    w.versions.seed("pageObject", 9, "91");
    const held = deferred<{ version: string }>();
    const save = w.writeRow("sheet", 3, () => held.p);
    f.ok({ moved: [{ object: row(7, "72", "A4-portrait"), from: "A4-landscape" }, { object: row(9, "92", "A3-portrait"), from: "A4-landscape" }] });
    const back = await w.movePageObjectsBack([{ id: 9, paper: "A3-portrait" }, { id: 7, paper: "A4-portrait" }]);
    expect(f.calls).toEqual([{ proc: "pageMoveBack", input: { objects: [{ id: 7, baseVersion: "71", paper: "A4-portrait" }, { id: 9, baseVersion: "91", paper: "A3-portrait" }] } }]);
    expect(back.moved).toHaveLength(2);
    expect(w.stillMine("pageObject", 9, "91")).toBe(true);
    held.resolve({ version: "11" });
    await save;
  });

  it("a stale token of one row is a refresh of that row, never re-sent, and no token is noted", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("pageObject", 7, "70");
    w.versions.seed("pageObject", 9, "90");
    f.fail(conflictError({ kind: "pageObject", id: 9, version: "95", current: null, differing: null }));
    const refused = await w.movePageObjects(3, [7, 9]).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(EditorConflict);
    expect(refused).toMatchObject({ kind: "pageObject", id: 9, decision: { kind: "refresh" } });
    expect(f.calls).toHaveLength(1);
    expect(w.versions.get("pageObject", 9)).toBe("95");
    expect(w.versions.get("pageObject", 7)).toBe("70");
  });

  it("the undo goes on this client's own chain; a row changed elsewhere since skips it before or at the write (D6)", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("pageObject", 7, "70");
    w.versions.seed("pageObject", 9, "90");
    f.ok(moved([7, "71"], [9, "91"]));
    const { rows } = await w.collect(() => w.movePageObjects(3, [7, 9]));
    const from = [{ id: 7, paper: "A4-portrait" }, { id: 9, paper: "A4-portrait" }];

    // Undo, then redo: both on the own chain, the entry's rows renewed each time.
    f.ok({ moved: [{ object: row(7, "72", "A4-portrait"), from: "A4-landscape" }, { object: row(9, "92", "A4-portrait"), from: "A4-landscape" }] });
    const undone = await w.guarded(rows, () => w.movePageObjectsBack(from));
    expect(f.calls[1]).toMatchObject({ proc: "pageMoveBack", input: { objects: [{ id: 7, baseVersion: "71" }, { id: 9, baseVersion: "91" }] } });
    expect(undone).toEqual([{ kind: "pageObject", id: 7, version: "72" }, { kind: "pageObject", id: 9, version: "92" }]);
    f.ok(moved([7, "73"], [9, "93"]));
    const redone = await w.guarded(undone, () => w.movePageObjects(3, [7, 9]));
    expect(f.calls[2]).toMatchObject({ proc: "pageMove", input: { objects: [{ id: 7, baseVersion: "72" }, { id: 9, baseVersion: "92" }] } });

    // Somebody else's change no read has shown yet: the server refuses, the undo is skipped.
    f.fail(conflictError({ kind: "pageObject", id: 9, version: "150", current: null, differing: null }));
    const atWrite = await w.guarded(redone, () => w.movePageObjectsBack(from)).catch((e: unknown) => e);
    expect(atWrite).toBeInstanceOf(UndoSkipped);
    expect(atWrite).toMatchObject({ kind: "pageObject", id: 9 });
    // Known from a read: nothing is sent.
    const before = await w.guarded(redone, () => w.movePageObjectsBack(from)).catch((e: unknown) => e);
    expect(before).toBeInstanceOf(UndoSkipped);
    expect(f.calls).toHaveLength(4);
  });

  it("a row an undone delete made again is moved as the row it is now", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("pageObject", 5, "10");
    f.ok({ id: 5 });
    await w.removePageObject(5);
    f.ok({ id: 9, version: "20" });
    await w.remakePageObject(5, { map: 3, object: { id: "a" } as never, scope });
    f.ok(moved([9, "21"]));
    await w.movePageObjects(3, [5]);
    expect(f.calls.at(-1)).toEqual({ proc: "pageMove", input: { map: 3, objects: [{ id: 9, baseVersion: "20" }] } });
  });
});

describe("EditorWrites: a template loaded onto a map (docs/course-layout.md §9 \"In Layout mode\", K9a)", () => {
  const deferred = <T,>() => {
    let resolve!: (v: T) => void;
    const p = new Promise<T>((r) => { resolve = r; });
    return { p, resolve };
  };
  const T = { source: "builtin" as const, id: "a4-portrait" as const };
  const loaded = (...maps: [number, string][]) => ({ maps: maps.map(([id, version]) => ({ id, version })), shared: [], removedShared: [], sharedKept: 0, skipped: [], skippedImages: 0 });

  it("one write on the named map's token, behind that map's writes; the reply's tokens are this client's own, the parts' too", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 3, "10");
    w.versions.seed("sheet", 5, "50");
    const held = deferred<{ version: string }>();
    const save = w.writeRow("sheet", 3, () => held.p);
    const load = w.collect(() => w.loadTemplateOnMap({ template: T, map: 3, mode: "add" }, [5]));
    for (let i = 0; i < 10; i++) await Promise.resolve();
    // A gesture's save is still in flight: the load is built on what it stores, so it waits and goes on its token.
    expect(f.calls).toEqual([]);
    held.resolve({ version: "11" });
    await save;
    f.ok(loaded([3, "12"], [5, "51"]));
    const { value, rows } = await load;
    expect(f.calls).toEqual([{ proc: "loadTemplate", input: { template: T, target: { map: 3, mapBaseVersion: "11" }, mode: "add" } }]);
    expect(value.maps).toHaveLength(2);
    expect(rows).toEqual([{ kind: "sheet", id: 3, version: "12" }, { kind: "sheet", id: 5, version: "51" }]);
    expect(w.stillMine("sheet", 3, "10")).toBe(true);
    expect(w.stillMine("sheet", 5, "50")).toBe(true);
    expect(w.versions.get("sheet", 5)).toBe("51");
  });

  it("changePaper is sent only when asked for", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 3, "10");
    f.ok(loaded([3, "11"]));
    await w.loadTemplateOnMap({ template: T, map: 3, mode: "replace", changePaper: true }, []);
    expect(f.calls[0].input).toEqual({ template: T, target: { map: 3, mapBaseVersion: "10" }, mode: "replace", changePaper: true });
  });

  it("a save of a part asked for while the load is in flight waits for it and goes on the load's token", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 3, "10");
    w.versions.seed("sheet", 5, "50");
    const held = deferred<unknown>();
    f.ok(held.p);
    const load = w.loadTemplateOnMap({ template: T, map: 5, mode: "add" }, [3]);
    for (let i = 0; i < 10 && f.calls.length === 0; i++) await Promise.resolve();
    expect(f.calls.map((c) => c.proc)).toEqual(["loadTemplate"]);
    let sentOn: string | undefined;
    const save = w.writeRow("sheet", 3, async (baseVersion) => { sentOn = baseVersion; return { version: "12" }; });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(sentOn).toBeUndefined();
    held.resolve(loaded([5, "51"], [3, "11"]));
    await load;
    await save;
    expect(sentOn).toBe("11");
  });

  it("a stale token of the named map is a refresh of it: never re-sent, nothing noted", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 3, "10");
    w.versions.seed("sheet", 5, "50");
    f.fail(conflictError({ kind: "sheet", id: 3, version: "19", current: null, differing: null }));
    const refused = await w.loadTemplateOnMap({ template: T, map: 3, mode: "add" }, [5]).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(EditorConflict);
    expect(refused).toMatchObject({ kind: "sheet", id: 3, decision: { kind: "refresh" } });
    expect(f.calls).toHaveLength(1);
    expect(w.versions.get("sheet", 3)).toBe("19");
    expect(w.versions.get("sheet", 5)).toBe("50");
  });

  it("a load built on a refused gesture is refused too (since), one built on an own write goes on its result", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 3, "10");
    await w.writeRow("sheet", 3, async () => ({ version: "11" }));
    f.ok(loaded([3, "12"]));
    await w.loadTemplateOnMap({ template: T, map: 3, mode: "add" }, [], "10");
    expect(f.calls[0].input).toMatchObject({ target: { map: 3, mapBaseVersion: "11" } });
    // Somebody else wrote the map and a read seeded that token: the page was built on 12, so the load goes on 12 and the server refuses it.
    w.versions.seed("sheet", 3, "20");
    f.ok(loaded([3, "21"]));
    await w.loadTemplateOnMap({ template: T, map: 3, mode: "add" }, [], "12");
    expect(f.calls[1].input).toMatchObject({ target: { map: 3, mapBaseVersion: "12" } });
  });

  it("the maps a load wrote together are tied: a dropped undo step of one takes the others' with it; a map loaded alone is tied to nothing", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    f.ok(loaded([3, "11"], [5, "51"]));
    await w.loadTemplateOnMap({ template: T, map: 3, mode: "add" }, [5]);
    f.ok(loaded([8, "81"]));
    await w.loadTemplateOnMap({ template: T, map: 8, mode: "add" }, []);
    expect(w.tiedRows("sheet", 5)).toEqual([{ kind: "sheet", id: 3 }]);
    expect(w.tiedRows("sheet", 3)).toEqual([{ kind: "sheet", id: 5 }]);
    expect(w.tiedRows("sheet", 8)).toEqual([]);
  });

  it("a load's tie and a share's tie join: a row shared on one map of a load is tied to the load's other map", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    const scope = { courses: "all" as const };
    w.versions.seed("sheet", 3, "10");
    f.ok({ object: { id: 7, version: "40", z: 1, paper: "A4-portrait", scope, object: { id: "o" } }, map: { id: 3, version: "11" } });
    await w.sharePageObject({ map: 3, objectId: "o", scope });
    f.ok(loaded([3, "12"], [5, "51"]));
    await w.loadTemplateOnMap({ template: T, map: 3, mode: "add" }, [5]);
    const rows = (l: { kind: string; id: number }[]) => l.map((r) => `${r.kind}:${r.id}`).sort();
    expect(rows(w.tiedRows("sheet", 5))).toEqual(["pageObject:7", "sheet:3"]);
    expect(rows(w.tiedRows("pageObject", 7))).toEqual(["sheet:3", "sheet:5"]);
  });

  it("a part's token read just before the send is the one the reply is linked from: what another setter wrote to the part before it is not this client's own (D6)", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 3, "10");
    w.versions.seed("sheet", 5, "50");
    f.ok(loaded([3, "11"], [5, "53"], [9, "91"]));
    // The list read in `before` answers a newer token of the part (somebody else's write) and a part the summary did not name.
    await w.loadTemplateOnMap({ template: T, map: 3, mode: "add" }, [5], undefined, async () => {
      w.versions.seed("sheet", 5, "52");
      w.versions.seed("sheet", 9, "90");
    });
    expect(w.stillMine("sheet", 5, "52")).toBe(true);
    // An older undo step of the part, taken on 50: the part was changed elsewhere since, so the step is skipped.
    expect(w.stillMine("sheet", 5, "50")).toBe(false);
    expect(w.stillMine("sheet", 9, "90")).toBe(true);
    expect(w.versions.get("sheet", 9)).toBe("91");
  });

  it("sent again inside a redo: on the token this client's undo left on the map; a map changed elsewhere since skips the step", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 3, "10");
    f.ok(loaded([3, "11"]));
    const first = await w.collect(() => w.loadTemplateOnMap({ template: T, map: 3, mode: "add" }, []));
    const undone = await w.guarded(first.rows, () => w.writeRow("sheet", 3, async () => ({ version: "12" })));
    f.ok(loaded([3, "13"]));
    const redone = await w.guarded(undone, () => w.loadTemplateOnMap({ template: T, map: 3, mode: "add" }, []));
    expect(f.calls[1].input).toMatchObject({ target: { map: 3, mapBaseVersion: "12" } });
    expect(redone).toEqual([{ kind: "sheet", id: 3, version: "13" }]);
    // The server refuses the next one as stale (a write the client has not read yet): inside a step that is a skip, not a refresh.
    f.fail(conflictError({ kind: "sheet", id: 3, version: "20", current: null, differing: null }));
    await expect(w.guarded(redone, () => w.loadTemplateOnMap({ template: T, map: 3, mode: "add" }, []))).rejects.toBeInstanceOf(UndoSkipped);
  });

  it("what runs before the send runs inside the maps' queues, after the writes ahead of it", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 3, "10");
    const order: string[] = [];
    const held = deferred<{ version: string }>();
    const save = w.writeRow("sheet", 3, async () => { order.push("save"); return held.p; });
    f.ok(loaded([3, "12"]));
    const load = w.loadTemplateOnMap({ template: T, map: 3, mode: "add" }, [], undefined, async () => { order.push("before"); });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(order).toEqual(["save"]);
    held.resolve({ version: "11" });
    await save;
    await load;
    expect(order).toEqual(["save", "before"]);
    expect(f.calls[0].input).toMatchObject({ target: { map: 3, mapBaseVersion: "11" } });
  });

  it("any other refusal is the caller's to show, and no token moves", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 3, "10");
    f.fail(new Error("The template is for A4-landscape"));
    await expect(w.loadTemplateOnMap({ template: T, map: 3, mode: "add" }, [])).rejects.toThrow("A4-landscape");
    expect(w.versions.get("sheet", 3)).toBe("10");
  });
});

describe("EditorWrites: a template loaded onto all courses (docs/course-layout.md §9 \"In Layout mode\", K9b)", () => {
  const deferred = <T,>() => {
    let resolve!: (v: T) => void;
    const p = new Promise<T>((r) => { resolve = r; });
    return { p, resolve };
  };
  const T = { source: "builtin" as const, id: "a4-portrait" as const };
  const scope = { courses: "all" as const };
  const made = (id: number, version: string) => ({ id, version, z: 9, paper: "A4-portrait", scope, object: { id: `o${id}` } });
  const loaded = (maps: [number, string][], shared: ReturnType<typeof made>[] = [], removedShared: number[] = []) =>
    ({ maps: maps.map(([id, version]) => ({ id, version })), shared, removedShared, sharedKept: 0, skipped: [], skippedImages: 0 });

  it("one write that names no map and no token, and never a change of paper", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 3, "10");
    f.ok(loaded([[3, "11"], [5, "51"]]));
    const res = await w.loadTemplateOnCourses({ template: T, mode: "replace" }, { sheets: [3, 5], objects: [] });
    expect(f.calls).toEqual([{ proc: "loadTemplate", input: { template: T, target: { courses: "all" }, mode: "replace" } }]);
    expect(res.maps).toHaveLength(2);
  });

  it("waits behind this client's writes of the course maps and of the shared rows it may remove", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 5, "50");
    w.versions.seed("pageObject", 7, "40");
    const sheet = deferred<{ version: string }>();
    const row = deferred<{ id: number; version: string }>();
    const save = w.writeRow("sheet", 5, () => sheet.p);
    f.ok(row.p);
    const update = w.updatePageObject({ id: 7, z: 4 });
    f.ok(loaded([[3, "11"], [5, "52"]]));
    const load = w.loadTemplateOnCourses({ template: T, mode: "replace" }, { sheets: [3, 5], objects: [7] });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(f.calls.map((c) => c.proc)).toEqual(["pageUpdate"]);
    sheet.resolve({ version: "51" });
    await save;
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(f.calls.map((c) => c.proc)).toEqual(["pageUpdate"]);
    row.resolve({ id: 7, version: "41" });
    await update;
    await load;
    expect(f.calls.map((c) => c.proc)).toEqual(["pageUpdate", "loadTemplate"]);
  });

  it("the reply's tokens are heard, not linked: a save after the load goes on the load's token, and no older step of a written map is this client's own any more", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 3, "10");
    const older = await w.collect(() => w.writeRow("sheet", 3, async () => ({ version: "11" })));
    expect(w.stillMine("sheet", 3, "10")).toBe(true);
    f.ok(loaded([[3, "20"]]));
    await w.loadTemplateOnCourses({ template: T, mode: "add" }, { sheets: [3], objects: [] });
    // The load sent no token, so what the map held when the server wrote it is not known to be this client's.
    expect(w.stillMine("sheet", 3, "10")).toBe(false);
    expect(w.stillMine("sheet", 3, "11")).toBe(false);
    let sentOn: string | undefined;
    await w.writeRow("sheet", 3, async (baseVersion) => { sentOn = baseVersion; return { version: "21" }; }, "20");
    expect(sentOn).toBe("20");
    // An undo step from before the load is skipped, with nothing sent.
    let ran = false;
    await expect(w.guarded(older.rows, async () => { ran = true; })).rejects.toBeInstanceOf(UndoSkipped);
    expect(ran).toBe(false);
  });

  it("a token another setter left in the book is not bridged into this client's chain", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 5, "50");
    await w.writeRow("sheet", 5, async () => ({ version: "51" }));
    // A read heard somebody else's write of the map.
    w.versions.seed("sheet", 5, "60");
    f.ok(loaded([[5, "61"]]));
    await w.loadTemplateOnCourses({ template: T, mode: "add" }, { sheets: [5], objects: [] });
    expect(w.stillMine("sheet", 5, "60")).toBe(false);
    expect(w.stillMine("sheet", 5, "51")).toBe(false);
    expect(w.versions.get("sheet", 5)).toBe("61");
  });

  it("the shown map changed elsewhere since its page was read: a refresh, and nothing is sent", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 3, "10");
    // The read inside the queue hears somebody else's write of the shown map.
    const before = async () => { w.versions.seed("sheet", 3, "12"); };
    const sent = w.loadTemplateOnCourses({ template: T, mode: "replace" }, { sheets: [3, 5], objects: [] }, { id: 3, since: "10" }, before);
    await expect(sent).rejects.toBeInstanceOf(EditorConflict);
    await expect(sent).rejects.toMatchObject({ kind: "sheet", id: 3, decision: { kind: "refresh" } });
    expect(f.calls).toEqual([]);
  });

  it("the shown map at the end of this client's own chain is sent, after what runs before the send", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 3, "10");
    await w.writeRow("sheet", 3, async () => ({ version: "11" }));
    f.ok(loaded([[3, "12"]]));
    let sentAtBefore = -1;
    await w.loadTemplateOnCourses({ template: T, mode: "add" }, { sheets: [], objects: [] }, { id: 3, since: "10" }, async () => { sentAtBefore = f.calls.length; w.versions.seed("sheet", 3, "11"); });
    expect(sentAtBefore).toBe(0);
    expect(f.calls).toHaveLength(1);
    expect(w.versions.get("sheet", 3)).toBe("12");
  });

  it("waits behind this client's write of the shown map, also when the summary did not name it, and is then sent on its own chain", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 3, "10");
    const sheet = deferred<{ version: string }>();
    const save = w.writeRow("sheet", 3, () => sheet.p);
    f.ok(loaded([[3, "12"]]));
    let ranBefore = false;
    const load = w.loadTemplateOnCourses({ template: T, mode: "add" }, { sheets: [], objects: [] }, { id: 3, since: "10" }, async () => { ranBefore = true; });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    // Neither the read before the send nor the send: the save of the shown map has not answered.
    expect(ranBefore).toBe(false);
    expect(f.calls).toEqual([]);
    sheet.resolve({ version: "11" });
    await save;
    await load;
    // The save's reply is on this client's chain from the token the page was built on: the load goes.
    expect(f.calls.map((c) => c.proc)).toEqual(["loadTemplate"]);
  });

  it("the shared rows the load made are this client's own from the start; the written maps are not tied (there is no undo entry to lose)", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    f.ok(loaded([[3, "11"], [5, "51"]], [made(30, "70"), made(31, "71")], [7]));
    const { rows } = await w.collect(() => w.loadTemplateOnCourses({ template: T, mode: "replace" }, { sheets: [3, 5], objects: [7] }));
    expect(w.versions.get("pageObject", 30)).toBe("70");
    expect(w.stillMine("pageObject", 30, "70")).toBe(true);
    f.ok({ id: 30, version: "72" });
    await w.updatePageObject({ id: 30, z: 4 });
    expect(f.calls.at(-1)).toMatchObject({ proc: "pageUpdate", input: { id: 30, baseVersion: "70" } });
    expect(w.tiedRows("sheet", 3)).toEqual([]);
    expect(w.tiedRows("sheet", 5)).toEqual([]);
    // Every row the reply names a token of was collected; a removed row has none.
    expect(rows.map((r) => `${r.kind}:${r.id}`).sort()).toEqual(["pageObject:30", "pageObject:31", "sheet:3", "sheet:5"]);
  });

  it("a refusal is the caller's to show, and no token moves", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 3, "10");
    f.fail(new Error("Timed out"));
    await expect(w.loadTemplateOnCourses({ template: T, mode: "add" }, { sheets: [3], objects: [] })).rejects.toThrow("Timed out");
    expect(w.versions.get("sheet", 3)).toBe("10");
    expect(w.stillMine("sheet", 3, "10")).toBe(true);
  });
});

describe("EditorWrites: a map saved as a template (docs/course-layout.md §9 \"In Layout mode\", K9b)", () => {
  const deferred = <T,>() => {
    let resolve!: (v: T) => void;
    const p = new Promise<T>((r) => { resolve = r; });
    return { p, resolve };
  };
  const saved = { template: { ref: { source: "club" as const, id: "t" }, name: "Night", paper: "A4-portrait" }, promoted: 1, skippedImages: 0 };

  it("one write that names the map and the name, never a template to replace; no token is sent or noted", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 3, "10");
    f.ok(saved);
    const { value, rows } = await w.collect(() => w.saveAsTemplate({ map: 3, name: "Night" }, []));
    expect(f.calls).toEqual([{ proc: "saveAsTemplate", input: { map: 3, name: "Night" } }]);
    expect(value.promoted).toBe(1);
    // The map is read, not written: its token stands and an undo entry has nothing of the save.
    expect(rows).toEqual([]);
    expect(w.versions.get("sheet", 3)).toBe("10");
  });

  it("a save back (K10b): the template to store over and `own` go out as given, with no token noted; an ordinary save names neither", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 3, "10");
    f.ok(saved);
    const { rows } = await w.collect(() => w.saveAsTemplate({ map: 3, name: "Night", replace: "018f0000-0000-7000-8000-000000000001", own: true }, []));
    expect(f.calls).toEqual([{ proc: "saveAsTemplate", input: { map: 3, name: "Night", replace: "018f0000-0000-7000-8000-000000000001", own: true } }]);
    expect(rows).toEqual([]);
    expect(w.versions.get("sheet", 3)).toBe("10");
  });

  it("waits behind a save of the map and a write of a shared row it draws: the template holds what they stored", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    w.versions.seed("sheet", 3, "10");
    w.versions.seed("pageObject", 7, "40");
    const sheet = deferred<{ version: string }>();
    const row = deferred<{ id: number; version: string }>();
    const first = w.writeRow("sheet", 3, () => sheet.p);
    f.ok(row.p);
    const second = w.updatePageObject({ id: 7, z: 4 });
    f.ok(saved);
    const save = w.saveAsTemplate({ map: 3, name: "Night" }, [7]);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(f.calls.map((c) => c.proc)).toEqual(["pageUpdate"]);
    sheet.resolve({ version: "11" });
    await first;
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(f.calls.map((c) => c.proc)).toEqual(["pageUpdate"]);
    row.resolve({ id: 7, version: "41" });
    await second;
    await save;
    expect(f.calls.map((c) => c.proc)).toEqual(["pageUpdate", "saveAsTemplate"]);
  });

  it("a refusal is the caller's: a taken name is not a version conflict", async () => {
    const f = fakeClient();
    const w = new EditorWrites(f.client);
    f.fail(new Error("A template named Night exists"));
    await expect(w.saveAsTemplate({ map: 3, name: "Night" }, [])).rejects.toThrow("named Night");
  });
});
