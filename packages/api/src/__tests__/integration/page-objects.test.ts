/**
 * Shared page objects (`page_objects`, slice K row K5a; docs/course-maps.md "Shared page objects";
 * docs/course-print.md §5; docs/course-layout.md §3): the table.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";

let ctx: TestEventContext;
let other: TestEventContext;

beforeAll(async () => {
  ctx = await createTestEvent("page_objects");
  other = await createTestEvent("page_objects_b");
}, 60_000);

afterAll(async () => {
  await ctx.cleanup();
  await other.cleanup();
  await disconnect();
});

const text = { id: "title", anchor: "page", kind: "text", x: 12, y: 284, text: "{course}", fontSizeMm: 5, color: "#000000" };

describe("the table (migration 20261209130000_page_objects)", () => {
  const insert = (eventId: bigint, object: string, scope: string, paper: string) =>
    ctx.db.$queryRawUnsafe<{ id: string; seq: number; z: number; version: bigint; created_at: Date; updated_at: Date }[]>(
      `INSERT INTO "oxygen"."page_objects" ("event_id", "object", "scope", "paper") VALUES ($1, $2::jsonb, $3::jsonb, $4) RETURNING "id"::text AS id, "seq", "z", "version", "created_at", "updated_at"`,
      eventId, object, scope, paper,
    );

  it("numbers its rows per event, with a uuid, z 0 and token 0 by default", async () => {
    const [a] = await insert(ctx.eventId, JSON.stringify(text), '{"courses":"all"}', "A4-portrait");
    const [b] = await insert(ctx.eventId, JSON.stringify(text), '{"courses":[]}', "A3-landscape");
    const [c] = await insert(other.eventId, JSON.stringify(text), '{"courses":"all"}', "A4-portrait");
    expect([a.seq, b.seq, c.seq]).toEqual([1, 2, 1]);
    expect(a.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(a.id).not.toBe(b.id);
    expect({ z: a.z, version: a.version }).toEqual({ z: 0, version: 0n });
    // Prisma reads the row as the model says.
    const row = await ctx.db.pageObject.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: 1 } });
    expect(row).toMatchObject({ id: a.id, object: text, scope: { courses: "all" }, paper: "A4-portrait", z: 0, version: 0n });
  });

  it("refuses an object or a scope that is not a JSON object, and an empty paper", async () => {
    const ok = JSON.stringify(text);
    for (const bad of ["null", "[]", '"x"']) {
      await expect(insert(ctx.eventId, bad, '{"courses":"all"}', "A4-portrait"), `object ${bad}`).rejects.toThrow(/page_objects_object_check/);
      await expect(insert(ctx.eventId, ok, bad, "A4-portrait"), `scope ${bad}`).rejects.toThrow(/page_objects_scope_check/);
    }
    await expect(insert(ctx.eventId, ok, '{"courses":"all"}', "")).rejects.toThrow(/page_objects_paper_check/);
  });

  it("keeps (event, seq) unique, moves updated_at on a write, and goes with its event", async () => {
    await expect(
      ctx.db.$executeRawUnsafe(`UPDATE "oxygen"."page_objects" SET "seq" = 1 WHERE "event_id" = $1 AND "seq" = 2`, ctx.eventId),
    ).rejects.toThrow(/page_objects_event_id_seq_key/);
    const was = await ctx.db.pageObject.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: 1 } });
    await ctx.db.$executeRawUnsafe(`UPDATE "oxygen"."page_objects" SET "z" = 3 WHERE "id" = $1::uuid`, was.id);
    const now = await ctx.db.pageObject.findFirstOrThrow({ where: { id: was.id } });
    expect(now.z).toBe(3);
    expect(now.updatedAt.getTime()).toBeGreaterThanOrEqual(was.updatedAt.getTime());
    expect(await other.db.pageObject.count({ where: { eventId: other.eventId } })).toBe(1);
    await other.db.event.delete({ where: { id: other.eventId } });
    expect(await ctx.db.pageObject.count({ where: { eventId: other.eventId } })).toBe(0);
  });
});
