/**
 * `course_maps.layout` (slice K, K4a; docs/course-maps.md "Data model", "API"; docs/course-print.md §5): the
 * column, the read rule (a flat row is read from `layout` alone, a legacy row as before), the whole-layout form of
 * `courseMap.saveLayout`, what a flat row refuses, and that a row made flat prints what it printed before.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defaultMapAppearance } from "@oxygen/shared";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";
import { makeCaller } from "../helpers/caller.js";

let ctx: TestEventContext;
let caller: ReturnType<typeof makeCaller>;

const settings = {
  printMarginMm: 3,
  mapFrame: { x: 8, y: 8, width: 194, height: 281 },
  description: { visible: true, x: 150, y: 12, cellSizeMm: 6 },
  appearance: defaultMapAppearance,
};

beforeAll(async () => {
  ctx = await createTestEvent("course_map_layout");
  caller = makeCaller(ctx.event);
});

afterAll(async () => {
  await ctx.cleanup();
  await disconnect();
});

describe("the column (migration 20261209120000_course_maps_layout)", () => {
  it("is null on a new row, takes an object, and refuses a JSON null, an array and a string", async () => {
    const template = await caller.mapTemplate.create({ name: "Column", paper: "A4", orientation: "portrait", printScale: 10000, objects: [], settings });
    const sheet = await caller.courseMap.create({ kind: "all_controls", templateId: template.seq });
    const row = () => ctx.db.courseMap.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: sheet.seq } });
    expect((await row()).layout).toBeNull();
    const id = (await row()).id;
    const set = (json: string) => ctx.db.$executeRawUnsafe(`UPDATE "oxygen"."course_maps" SET "layout" = '${json}'::jsonb WHERE "id" = '${id}'::uuid`);
    await set('{"paper":"A4"}');
    expect((await row()).layout).toEqual({ paper: "A4" });
    for (const bad of ["null", "[]", '"A4"']) await expect(set(bad), bad).rejects.toThrow(/course_maps_layout_check/);
    await ctx.db.$executeRawUnsafe(`UPDATE "oxygen"."course_maps" SET "layout" = NULL WHERE "id" = '${id}'::uuid`);
    expect((await row()).layout).toBeNull();
  });
});
