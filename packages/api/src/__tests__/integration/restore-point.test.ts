/** Restore points against a database (docs/system/restore-points.md). */
import { createHash, randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { unpack } from "../../restore-points/format.js";
import { MAX_POINTS } from "../../restore-points/retention.js";
import { acquireLease, releaseLease } from "../../sync/lease.js";
import { makeCaller } from "../helpers/caller.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";

const failure = vi.hoisted(() => ({ journal: false }));
vi.mock("../../journalEmit.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../journalEmit.js")>();
  return {
    ...actual,
    appendJournal: (async (...args: Parameters<typeof actual.appendJournal>) => {
      if (failure.journal && (args[1] as { type?: string }).type === "reference.imported") throw new Error("injected journal failure");
      return actual.appendJournal(...args);
    }) as typeof actual.appendJournal,
  };
});

const svg = (fill: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="40" height="20" fill="${fill}"/></svg>`).toString("base64");

let ctx: TestEventContext;
let api: ReturnType<typeof makeCaller>;
let ids: { course: number; class: number; map: number; image: number; object: number };

const point = async (label?: string) => (await api.restorePoint.create({ label })).id;
/** Every table a point is about, and those it must leave alone, as they are now. */
const layoutState = async () => {
  const where = { eventId: ctx.eventId };
  const orderBy = { seq: "asc" } as const;
  const drop = <T extends object>(rows: T[]) => rows.map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => !["updatedAt", "version", "outline"].includes(key))));
  return {
    controls: drop(await ctx.db.control.findMany({ where: { ...where, removed: false }, orderBy })),
    courses: drop(await ctx.db.course.findMany({ where: { ...where, removed: false }, orderBy, include: { courseControls: { orderBy: { position: "asc" } } } })),
    maps: drop(await ctx.db.courseMap.findMany({ where, orderBy })),
    mapObjects: drop(await ctx.db.courseObject.findMany({ where, orderBy })),
    pageObjects: drop(await ctx.db.pageObject.findMany({ where, orderBy })),
    graphics: drop(await ctx.db.graphic.findMany({ where, orderBy: { id: "asc" } })),
    links: (await ctx.db.class.findMany({ where, orderBy })).map(({ id, courseId, printScale }) => ({ id, courseId, printScale })),
    event: await ctx.db.event.findUniqueOrThrow({ where: { id: ctx.eventId }, select: { overprint: true, printQuality: true, autoOverprintCuts: true } }),
  };
};
const raceState = async () => {
  const where = { eventId: ctx.eventId };
  return { runners: await ctx.db.runner.findMany({ where, orderBy: { seq: "asc" } }), cards: await ctx.db.card.findMany({ where }), readouts: await ctx.db.cardReadout.count({ where }) };
};
const codeOf = async (promise: Promise<unknown>) => promise.then(() => null, (err: { code?: string }) => err.code);
const versionOf = async (seq: number) => (await ctx.db.control.findFirstOrThrow({ where: { eventId: ctx.eventId, codes: String(seq) } })).version;

beforeEach(async () => {
  ctx = await createTestEvent("restore_point");
  api = makeCaller(ctx.event);
  failure.journal = false;
  for (const [i, code] of [31, 32, 33, 34].entries()) await api.control.create({ codes: String(code), xpos: 40 * i, ypos: 10 * i });
  const course = (await api.course.create({ name: "Long", controlIds: [31, 32, 33] })).id;
  const cls = (await api.class.create({ name: "H21", courseId: course })).id;
  await api.runner.create({ name: "Anna A", classId: cls, cardNo: 12345 });
  const map = (await api.courseMap.create({ kind: "course", courseId: course })).seq;
  const image = (await api.graphics.upload({ name: "logo", fileDataBase64: svg("#c00") })).id;
  const object = (await api.courseObject.create({ kind: "image", geometry: [{ x: 5, y: 5 }, { x: 10, y: 7.5 }], props: { graphicId: image }, scope: { all: true } })).id;
  ids = { course, class: cls, map, image, object };
});

afterEach(() => ctx.cleanup());
afterAll(disconnect);

describe("a restore point", () => {
  it("holds the course setting and layout, and nobody's name", async () => {
    const id = await point("Before the weekend");
    const [listed] = await api.restorePoint.list();
    expect(listed).toMatchObject({ id, kind: "manual", label: "Before the weekend", counts: { controls: 4, courses: 1, maps: 1, objects: 1, images: 1 } });
    const row = await ctx.db.restorePoint.findUniqueOrThrow({ where: { id } });
    const text = JSON.stringify(unpack(row.data));
    expect(text).toContain("Long");
    for (const secret of ["Anna", "12345", "H21"]) expect(text).not.toContain(secret);
    expect(text).not.toContain("<svg");
  });

  it("is not made twice of the same state, and keeps an image's bytes once", async () => {
    const id = await point();
    expect(await api.restorePoint.create({ label: "Named after all" })).toMatchObject({ id, existing: true });
    expect((await api.restorePoint.list())[0].label).toBe("Named after all");
    await api.control.update({ id: 31, baseVersion: String(await versionOf(31)), name: "Moved" });
    expect(await point()).not.toBe(id);
    expect(await ctx.db.restorePointBlob.count({ where: { eventId: ctx.eventId } })).toBe(1);
  });

  it("gives way to newer ones, with the images only it held", async () => {
    const first = await point();
    await api.graphics.delete({ id: ids.image });
    for (let i = 0; i < MAX_POINTS; i++) {
      await api.control.update({ id: 31, name: `Name ${i}`, baseVersion: String(await versionOf(31)) });
      await point();
    }
    const listed = await api.restorePoint.list();
    expect(listed).toHaveLength(MAX_POINTS);
    expect(listed.map(({ id }) => id)).not.toContain(first);
    expect(await ctx.db.restorePointBlob.count({ where: { eventId: ctx.eventId } })).toBe(0);
  });

  it("is made once by two who ask at the same time", async () => {
    const together = async () => new Set((await Promise.all([1, 2, 3].map(() => api.restorePoint.create()))).map(({ id }) => id)).size;
    expect(await together()).toBe(1);
    // And when the images are stored already, so that nothing but the points themselves is in the way.
    await api.control.update({ id: 31, baseVersion: String(await versionOf(31)), name: "x" });
    expect(await together()).toBe(1);
    expect(await api.restorePoint.list()).toHaveLength(2);
  });
});

describe("going back", () => {
  /** Something of every kind made, changed and deleted. */
  async function change() {
    const list = await api.courseMap.list();
    await api.courseMap.update({ id: ids.map, name: "Renamed", baseVersion: list[0].version });
    await api.courseMap.create({ kind: "all_controls" });
    await api.courseObject.delete({ id: ids.object });
    await api.graphics.delete({ id: ids.image });
    await api.graphics.upload({ name: "new", fileDataBase64: svg("#00c") });
    await api.pageObject.create({ map: ids.map, object: { id: "p1", kind: "text", anchor: "page", x: 1, y: 2, text: "New", fontSizeMm: 4, color: "#000000" }, scope: { courses: "all" } });
    await api.control.update({ id: 32, xpos: 99, ypos: 10, baseVersion: String(await versionOf(32)) });
    await api.control.delete({ id: 34 });
    await api.control.create({ codes: "35", xpos: 1, ypos: 1 });
    const { id: other } = await api.course.create({ name: "New", controlIds: [31, 35] });
    await api.class.update({ id: ids.class, courseId: other });
    await api.course.delete({ id: ids.course });
    await api.course.setOverprint({ overprint: { circle: 1.3 } });
    return other;
  }

  it("puts everything back with its ids, and leaves entries alone", async () => {
    const [before, race] = [await layoutState(), await raceState()];
    const id = await point();
    await change();
    const preview = await api.restorePoint.preview({ id });
    expect(preview).toMatchObject({
      same: false,
      settings: true,
      blocked: [],
      parts: {
        controls: { back: 1, changed: 1, away: 1, names: { back: ["34"], changed: ["32"], away: ["35"] } },
        courses: { names: { back: ["Long"], away: ["New"] } },
        classes: { changed: 1, names: { changed: ["H21"] } },
        objects: { back: 1, away: 1, names: { back: ["image"], away: ["New"] } },
        images: { names: { back: ["logo"], away: ["new"] } },
      },
    });
    const polled = await api.event.counterState();
    const { savedAs, changed } = await api.restorePoint.restore({ id, expect: preview.state });
    expect(changed).toBe(true);
    // What open tabs watch.
    const told = await api.event.counterState();
    expect(polled.restored).toBe(0);
    expect(Math.abs(Number(told.restored) - Date.now())).toBeLessThan(60_000);
    expect(told.restorePoints).not.toBe(polled.restorePoints);
    expect(await layoutState()).toEqual(before);
    expect(await raceState()).toEqual(race);
    expect((await api.restorePoint.preview({ id })).same).toBe(true);
    expect((await api.restorePoint.list())[0]).toMatchObject({ id: savedAs.id, kind: "restore" });
  });

  it("can be undone the same way", async () => {
    const id = await point();
    await change();
    const changed = await layoutState();
    const { savedAs } = await api.restorePoint.restore({ id });
    await api.restorePoint.restore({ id: savedAs.id });
    expect(await layoutState()).toEqual(changed);
  });

  it("changes nothing when nothing differs", async () => {
    const id = await point();
    const entries = await ctx.db.journalEntry.count({ where: { eventId: ctx.eventId } });
    expect(await api.restorePoint.restore({ id })).toMatchObject({ changed: false, savedAs: { id } });
    expect((await api.event.counterState()).restored).toBe(0);
    expect(await ctx.db.journalEntry.count({ where: { eventId: ctx.eventId } })).toBe(entries);
  });

  it("gives what it writes a new version, which an old editor is refused by, and leaves the rest", async () => {
    const [untouched, moved] = [await versionOf(31), await versionOf(32)];
    const id = await point();
    const { version } = await api.control.update({ id: 32, xpos: 99, ypos: 10, baseVersion: String(moved) });
    await api.restorePoint.restore({ id });
    expect(await versionOf(31)).toBe(untouched);
    for (const baseVersion of [String(moved), String(version)]) expect(await codeOf(api.control.update({ id: 32, xpos: 1, ypos: 1, baseVersion }))).toBe("CONFLICT");
    await api.control.update({ id: 31, xpos: 1, ypos: 1, baseVersion: String(untouched) });
  });

  it("is one journal entry with the version of its rows, for a venue box", async () => {
    const id = await point();
    await change();
    const head = (await ctx.db.journalEntry.aggregate({ where: { eventId: ctx.eventId }, _max: { ingestSeq: true } }))._max.ingestSeq!;
    await api.restorePoint.restore({ id });
    const entries = await ctx.db.journalEntry.findMany({ where: { eventId: ctx.eventId, ingestSeq: { gt: head } } });
    expect(entries.map(({ type }) => type)).toEqual(["reference.imported"]);
    const payload = entries[0].payload as { replaceAll: boolean } & Record<"controls" | "courses" | "classes", { seq: number; fields: Record<string, unknown> }[]>;
    expect(payload.replaceAll).toBe(false);
    expect(payload.controls.map(({ fields }) => [fields.codes, fields.removed]).sort()).toEqual([["32", false], ["34", false], ["35", true]]);
    expect(payload.courses.map(({ fields }) => [fields.name, fields.removed]).sort()).toEqual([["Long", false], ["New", true]]);
    expect(payload.classes).toHaveLength(1);
    for (const { fields } of [...payload.controls, ...payload.courses]) expect(fields.version).toBe(String(entries[0].hlc));
  });

  it("leaves the controllers' marks and notes", async () => {
    const id = await point();
    await api.control.check({ controlId: 31, checked: true });
    await ctx.db.control.updateMany({ where: { eventId: ctx.eventId, codes: "31" }, data: { notes: "Wet" } });
    expect((await api.restorePoint.preview({ id })).same).toBe(true);
    await api.control.update({ id: 31, xpos: 50, ypos: 50, baseVersion: String(await versionOf(31)) });
    await api.restorePoint.restore({ id });
    expect(await ctx.db.control.findFirstOrThrow({ where: { eventId: ctx.eventId, codes: "31" } })).toMatchObject({ xpos: 0, notes: "Wet" });
  });

  it("keeps a class on a course that was deleted before the point, so that the course can still come back with it", async () => {
    await api.course.delete({ id: ids.course });
    const id = await point();
    const { id: other } = await api.course.create({ name: "Other", controlIds: [31] });
    await api.class.update({ id: ids.class, courseId: other });
    await api.restorePoint.restore({ id });
    expect((await api.restorePoint.preview({ id })).same).toBe(true);
    await api.course.restore({ id: ids.course });
    expect((await ctx.db.class.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: ids.class }, include: { course: true } })).course).toMatchObject({ name: "Long", removed: false });
  });

  it("puts templates back that changed names", async () => {
    const template = (name: string) => ctx.db.mapTemplate.create({ data: { eventId: ctx.eventId, name, printScale: 10000 } });
    const [a, b] = [await template("A"), await template("B")];
    const id = await point();
    const rename = (row: { id: string }, name: string) => ctx.db.mapTemplate.update({ where: { id: row.id }, data: { name } });
    await rename(a, "x");
    await rename(b, "A");
    await rename(a, "B");
    await api.restorePoint.restore({ id });
    expect((await ctx.db.mapTemplate.findMany({ where: { id: { in: [a.id, b.id] } }, orderBy: { name: "asc" } })).map((t) => t.id)).toEqual([a.id, b.id]);
  });

  it("puts a leg's routes back, with one chosen", async () => {
    const [from, to] = [31, 32];
    await api.legRoute.save({ fromControlId: from, toControlId: to, points: [{ x: 10, y: 9 }] });
    const id = await point();
    await api.legRoute.save({ fromControlId: from, toControlId: to, points: [{ x: 20, y: 1 }] });
    await api.restorePoint.restore({ id });
    const rows = await ctx.db.legRoute.findMany({ where: { eventId: ctx.eventId, autoBasis: null } });
    expect(rows.map((row) => [row.points, row.chosen])).toEqual([[[{ x: 10, y: 9 }], true]]);
  });

  it("takes a class made since off a course that goes, and deals the variants of a forked course again", async () => {
    const structure = (alternatives: number[][]) => ({
      version: 1 as const,
      id: "x",
      orderMode: "ordered" as const,
      items: [{ siteId: 31 }, { kind: "variation" as const, id: "g", alternatives: alternatives.map((list, i) => ({ label: "AB"[i], items: list.map((siteId) => ({ siteId })) })) }, { siteId: 34 }],
    });
    await api.course.setStructure({ courseId: ids.course, structure: structure([[32], [33]]) });
    const variantOf = async () => (await ctx.db.runner.findFirstOrThrow({ where: { eventId: ctx.eventId }, include: { course: true } })).course?.name;
    expect(await variantOf()).toMatch(/^Long [AB]$/);
    const id = await point();
    await api.course.setStructure({ courseId: ids.course, structure: { version: 1, id: "x", orderMode: "ordered", items: [{ siteId: 31 }] } });
    expect(await variantOf()).toBeUndefined();
    const { id: other } = await api.course.create({ name: "Other", controlIds: [31] });
    const { id: late } = await api.class.create({ name: "D21", courseId: other });

    await api.restorePoint.restore({ id });
    expect(await variantOf()).toMatch(/^Long [AB]$/);
    expect(await ctx.db.classCoursePool.count({ where: { class: { eventId: ctx.eventId, seq: ids.class } } })).toBe(2);
    expect(await ctx.db.class.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: late } })).toMatchObject({ name: "D21", removed: false, courseId: null });
  });
});

describe("a restore is refused", () => {
  const blockedBy = async (id: string, reason: string) => {
    expect((await api.restorePoint.preview({ id })).blocked).toMatchObject([{ reason }]);
    const before = await layoutState();
    expect(await codeOf(api.restorePoint.restore({ id }))).toBe("PRECONDITION_FAILED");
    expect(await layoutState()).toEqual(before);
  };

  it("once the race has facts newer than the point", async () => {
    const id = await point();
    await api.control.update({ id: 31, name: "x", baseVersion: String(await versionOf(31)) });
    await api.runner.create({ name: "Bo B", classId: ids.class });
    expect((await api.restorePoint.preview({ id })).blocked).toEqual([]);
    await ctx.db.journalEntry.create({ data: { eventId: ctx.eventId, type: "card.read", stationId: "test", clientTimestamp: new Date(), payload: {} } });
    await blockedBy(id, "race");
  });

  it("but not to a point asked for again after them, though nothing had changed", async () => {
    const id = await point();
    const [{ createdAt }] = await api.restorePoint.list();
    // The stations are tested the day before.
    await ctx.db.journalEntry.create({ data: { eventId: ctx.eventId, type: "card.read", stationId: "test", clientTimestamp: new Date(), payload: {} } });
    const again = await api.restorePoint.create({ label: "Before Sunday" });
    expect(again).toMatchObject({ id, existing: true });
    expect(again.createdAt > createdAt).toBe(true);
    await api.control.update({ id: 31, name: "x", baseVersion: String(await versionOf(31)) });
    expect(await api.restorePoint.restore({ id })).toMatchObject({ changed: true });
  });

  it("while the event is checked out", async () => {
    const id = await point();
    await acquireLease(ctx.db, ctx.eventId, "venue-99");
    await blockedBy(id, "checkedOut");
    await releaseLease(ctx.db, ctx.eventId, "venue-99");
  });

  it("on another map than the point's", async () => {
    const id = await point();
    const bytes = new Uint8Array(randomBytes(16));
    const hash = createHash("sha256").update(bytes).digest("hex");
    await ctx.db.mapSource.create({ data: { fileHash: hash, kind: "ocd", bytes, sizeBytes: 16, fileName: "x.ocd" } });
    await ctx.db.mapDocument.create({ data: { hash, bytes, sizeBytes: 16, formatVersion: 1, importerVersion: "test", libraryVersion: "none", sourceHash: hash, header: {}, report: {} } });
    await ctx.db.mapFile.create({ data: { eventId: ctx.eventId, fileName: "x.ocd", sourceHash: hash, documentHash: hash } });
    try {
      await blockedBy(id, "map");
    } finally {
      await ctx.db.mapFile.deleteMany({ where: { eventId: ctx.eventId } });
      await ctx.db.mapDocument.delete({ where: { hash } });
      await ctx.db.mapSource.delete({ where: { fileHash: hash } });
    }
  });

  it("when something changed since the preview, or the point is another event's", async () => {
    const id = await point();
    const { state } = await api.restorePoint.preview({ id });
    await api.control.update({ id: 31, name: "x", baseVersion: String(await versionOf(31)) });
    expect(await codeOf(api.restorePoint.restore({ id, expect: state }))).toBe("CONFLICT");
    const other = await createTestEvent("restore_other");
    expect(await codeOf(makeCaller(other.event).restorePoint.restore({ id }))).toBe("NOT_FOUND");
    expect(await codeOf(makeCaller(other.event).restorePoint.preview({ id }))).toBe("NOT_FOUND");
    await other.cleanup();
  });

  it("whole when it fails half way: nothing is changed, and no point is left behind", async () => {
    const id = await point();
    await api.control.update({ id: 31, name: "x", baseVersion: String(await versionOf(31)) });
    const before = await layoutState();
    failure.journal = true;
    expect(await codeOf(api.restorePoint.restore({ id }))).toBe("INTERNAL_SERVER_ERROR");
    failure.journal = false;
    expect(await layoutState()).toEqual(before);
    expect(await api.restorePoint.list()).toHaveLength(1);
  });
});
