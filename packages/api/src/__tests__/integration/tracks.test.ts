/** Runners' GPS routes (`tracks.*`). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeCaller } from "../helpers/caller.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";

let ctx: TestEventContext;
let other: TestEventContext;

const route = (of: TestEventContext) =>
  of.db.route.create({ data: { eventId: of.eventId, waypoints: [{ lat: 59.6, lng: 18, t: 0 }] } });

beforeAll(async () => {
  ctx = await createTestEvent("tracks");
  other = await createTestEvent("tracks_other");
});

afterAll(async () => {
  await ctx.cleanup();
  await other.cleanup();
  await disconnect();
});

describe("tracks.deleteRoute", () => {
  it("deletes a route of its own event and of no other", async () => {
    const caller = makeCaller(ctx.event);
    const [mine, theirs] = [await route(ctx), await route(other)];
    await expect(caller.tracks.deleteRoute({ routeId: Number(theirs.id) })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await ctx.db.route.count({ where: { id: theirs.id } })).toBe(1);

    await caller.tracks.deleteRoute({ routeId: Number(mine.id) });
    expect(await caller.tracks.listRoutes()).toEqual([]);
    await expect(caller.tracks.deleteRoute({ routeId: Number(mine.id) })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
