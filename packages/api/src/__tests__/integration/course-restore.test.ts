/** `course.restore`: a deleted course comes back (docs/course-layer.md §12.5). */
import type { WireCourseStructure } from "@oxygen/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeCaller } from "../helpers/caller.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";

let ctx: TestEventContext;
let api: ReturnType<typeof makeCaller>;
let start: number;
let finish: number;

beforeAll(async () => {
  ctx = await createTestEvent("course_restore");
  api = makeCaller(ctx.event);
  start = (await api.control.create({ kind: "start", xpos: 0, ypos: 0 })).id;
  finish = (await api.control.create({ kind: "finish", xpos: 100, ypos: 0 })).id;
  for (const code of [31, 32, 33, 34]) await api.control.create({ codes: String(code), xpos: code, ypos: code });
});

afterAll(async () => {
  await ctx.cleanup();
  await disconnect();
});

const isLive = async (id: number) => (await api.course.list()).some((c) => c.id === id);
const structureOf = async (id: number) => (await api.course.detail({ id })).structure.items;

const fork = { kind: "variation" as const, id: "v1", alternatives: [{ label: "A", items: [{ siteId: 32 }] }, { label: "B", items: [{ siteId: 33 }] }] };
const forked = (from: number): WireCourseStructure => ({
  version: 1,
  id: "x",
  orderMode: "ordered",
  items: [{ siteId: from }, { siteId: 31 }, fork, { siteId: 34 }, { siteId: finish }],
});

describe("course.restore", () => {
  it("brings back the course as it was, with its class and a newer version", async () => {
    const cls = await api.class.create({ name: "H21" });
    const { id } = await api.course.create({ name: "Long", controlIds: [31, 32, 33], linkClassId: cls.id });
    const before = await api.course.detail({ id });
    await api.course.delete({ id });
    expect(await isLive(id)).toBe(false);

    const { version } = await api.course.restore({ id });
    const after = await api.course.detail({ id });
    expect(after).toEqual({ ...before, version });
    expect(after.classes).toMatchObject([{ classId: cls.id }]);
    expect(BigInt(version)).toBeGreaterThan(BigInt(before.version));
    const entry = await ctx.db.journalEntry.findFirstOrThrow({ where: { eventId: ctx.eventId, type: "course.upserted" }, orderBy: { ingestSeq: "desc" } });
    expect(entry.payload).toMatchObject({ fields: { removed: false, name: "Long" } });
  });

  it("marks its printed maps in the list while it is deleted", async () => {
    const { id } = await api.course.create({ name: "Mapped", controlIds: [31, 32] });
    const { seq } = await api.courseMap.create({ courseId: id });
    const marked = async () => (await api.courseMap.list()).find((map) => map.seq === seq)!.course!.removed;
    expect(await marked()).toBeUndefined();
    await api.course.delete({ id });
    expect(await marked()).toBe(true);
    await api.course.restore({ id });
    expect(await marked()).toBeUndefined();
  });

  it("leaves out the controls deleted since, in every alternative and at the ends", async () => {
    const lastStart = (await api.control.create({ kind: "start", name: "Far start", xpos: 5, ypos: 5 })).id;
    const { id } = await api.course.create({ name: "Pruned" });
    await api.course.setStructure({ courseId: id, structure: forked(lastStart) });
    await api.course.delete({ id });
    await api.control.delete({ id: 33 });
    await api.control.delete({ id: lastStart });
    await api.course.restore({ id });

    expect(await structureOf(id)).toEqual([{ siteId: 31 }, { ...fork, alternatives: [fork.alternatives[0], { label: "B", items: [] }] }, { siteId: 34 }, { siteId: finish }]);
    const b = (await api.course.variantList({ courseId: id })).find((v) => v.variantKey === "B")!;
    const sites = (await structureOf(b.courseId)).map((item) => ("siteId" in item ? item.siteId : null));
    expect(sites).toEqual([31, 34, finish]);
    await api.control.restore({ id: 33 });
  });

  it("does not get back a control that was deleted and brought back meanwhile", async () => {
    const { id } = await api.course.create({ name: "Gap", controlIds: [31, 32, 33] });
    await api.course.delete({ id });
    await api.control.delete({ id: 32 });
    await api.control.restore({ id: 32 });
    await api.course.restore({ id });
    expect((await structureOf(id)).filter((item) => "siteId" in item && item.siteId !== start && item.siteId !== finish)).toEqual([{ siteId: 31 }, { siteId: 33 }]);
  });

  it("brings the variants of a course with variations back, and gives their runners new ones", async () => {
    const { id } = await api.course.create({ name: "Forked" });
    await api.course.setStructure({ courseId: id, structure: forked(start) });
    const cls = await api.class.create({ name: "Relay", courseId: id });
    const runner = await api.runner.create({ name: "Test Runner", classId: cls.id });
    // 33 is on variant B alone, so only its row holds the offset.
    await api.course.setControlLabelOffset({ id, controlId: 33, offset: { dx: 2, dy: -2 } });
    const variants = await api.course.variantList({ courseId: id });
    expect(variants.map((v) => v.variantKey)).toEqual(["A", "B"]);
    await api.course.delete({ id });

    await expect(api.course.restore({ id: variants[0].courseId })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await api.course.restore({ id });
    expect((await api.course.variantList({ courseId: id })).map((v) => [v.variantKey, v.courseId])).toEqual(variants.map((v) => [v.variantKey, v.courseId]));
    expect((await api.course.detail({ id })).structure.labelOffsets).toEqual({ 33: { dx: 2, dy: -2 } });
    const pool = await ctx.db.classCoursePool.count({ where: { class: { eventId: ctx.eventId, seq: cls.id } } });
    expect(pool).toBe(2);
    const dealt = await ctx.db.runner.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: runner.id }, include: { course: true } });
    expect(["A", "B"]).toContain(dealt.course?.variantKey);
  });

  it("refuses a course that is not deleted, and one whose name is taken", async () => {
    const { id } = await api.course.create({ name: "Twin" });
    await expect(api.course.restore({ id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await api.course.delete({ id });
    await api.course.create({ name: "Twin" });
    await expect(api.course.restore({ id })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await isLive(id)).toBe(false);
  });
});
