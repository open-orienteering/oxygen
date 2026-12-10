/**
 * The club's pictures outside an event (slice K, K10a; docs/course-layout.md §9 "The club's page"): the two
 * reads the Map templates page draws its cards with.
 *   - `clubTemplate.graphics`: `{ id, version }` of club graphics only, for any signed-in user, writing nothing
 *   - `GET /api/club/graphics/:id/thumb.png`: a club graphic at most 256 px for any signed-in user; never an
 *     event's graphic; 401 anonymous
 * The graphics table is shared with other test files, so every row here carries this run's suffix.
 */
import { randomBytes } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerCourseMapRoutes } from "../../course-maps/routes.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";
import { makeCaller } from "../helpers/caller.js";

const suffix = randomBytes(4).toString("hex");
const named = (name: string) => `${name} ${suffix}`;
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="40" height="20" fill="#c00"/></svg>');
const CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

let t: TestEventContext;
let member: { id: string; email: string; displayName: string; isAdmin: boolean; active: boolean };
/** A signed-in club member with no grant on any event. */
let caller: ReturnType<typeof makeCaller>;
let server: FastifyInstance;
let previousAuthMode: string | undefined;
let clubPng: bigint;
let clubSvg: bigint;
let clubUnsized: bigint;
let eventPng: bigint;

const png = (w: number, h: number) =>
  sharp({ create: { width: w, height: h, channels: 4, background: { r: 0, g: 160, b: 0, alpha: 0.5 } } }).png().toBuffer();
const get = (url: string, headers: Record<string, string> = {}) => server.inject({ method: "GET", url, headers });
const asMember = () => ({ "x-forwarded-email": member.email });
const thumb = (id: bigint | string) => `/api/club/graphics/${id}/thumb.png`;
/** An event's `graphics.list` sizes every club row it reads (also this file's own), so a test that needs an unsized row makes it one. */
const unsize = () => t.db.graphic.update({ where: { id: clubUnsized }, data: { widthPx: null, heightPx: null } });

beforeAll(async () => {
  t = await createTestEvent("club_graphics");
  member = await t.db.user.create({ data: { email: `member-${suffix}@club-graphics.example`, displayName: "Member", isAdmin: false, active: true } });
  caller = makeCaller(null, { authEnabled: true, authMode: "proxy", user: member, identityEmail: member.email });
  const big = await png(1024, 512);
  const row = (eventId: bigint | null, name: string, mime: string, data: Buffer, size: { widthPx: number; heightPx: number } | null) =>
    t.db.graphic.create({ data: { eventId, name: named(name), mime, data: Uint8Array.from(data), sizeBytes: data.length, ...(size ?? {}) } });
  clubPng = (await row(null, "club png", "image/png", big, { widthPx: 1024, heightPx: 512 })).id;
  clubSvg = (await row(null, "club svg", "image/svg+xml", SVG, { widthPx: 4096, heightPx: 2048 })).id;
  clubUnsized = (await row(null, "club unsized", "image/svg+xml", SVG, null)).id;
  eventPng = (await row(t.eventId, "event png", "image/png", big, { widthPx: 1024, heightPx: 512 })).id;
  server = Fastify({ logger: false });
  registerCourseMapRoutes(server);
  await server.ready();
  previousAuthMode = process.env.AUTH_MODE;
  process.env.AUTH_MODE = "proxy";
}, 60_000);

afterAll(async () => {
  if (previousAuthMode === undefined) delete process.env.AUTH_MODE;
  else process.env.AUTH_MODE = previousAuthMode;
  await server?.close();
  await t?.db.graphic.deleteMany({ where: { name: { endsWith: suffix } } });
  await t?.db.user.deleteMany({ where: { id: member?.id } });
  await t?.cleanup();
  await disconnect();
});

describe("clubTemplate.graphics (K10a)", () => {
  it("answers the id and the version of the club's graphics, by id, to a member with no grant on any event", async () => {
    const listed = await caller.clubTemplate.graphics();
    const ids = listed.map((g) => g.id);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    const mine = listed.filter((g) => [clubPng, clubSvg, clubUnsized, eventPng].includes(BigInt(g.id)));
    expect(mine.map((g) => g.id)).toEqual([Number(clubPng), Number(clubSvg), Number(clubUnsized)]);
    const held = await t.db.graphic.findUniqueOrThrow({ where: { id: clubPng }, select: { sizeBytes: true, updatedAt: true } });
    expect(mine[0]).toEqual({ id: Number(clubPng), version: `${held.sizeBytes}-${held.updatedAt.getTime()}` });
  });

  it("names no event's graphic", async () => {
    const eventRows = await t.db.graphic.findMany({ where: { eventId: { not: null } }, select: { id: true } });
    const listed = new Set((await caller.clubTemplate.graphics()).map((g) => g.id));
    expect(eventRows.filter((r) => listed.has(Number(r.id)))).toEqual([]);
  });

  it("answers the version an event's `graphics.list` answers for the same graphic", async () => {
    const fromEvent = (await makeCaller(t.event).graphics.list()).find((g) => g.id === Number(clubPng));
    const fromClub = (await caller.clubTemplate.graphics()).find((g) => g.id === Number(clubPng));
    expect(fromClub?.version).toBe(fromEvent?.version);
  });

  it("writes nothing: a graphic without a size stays without one and keeps its version", async () => {
    await unsize();
    const before = await t.db.graphic.findUniqueOrThrow({ where: { id: clubUnsized }, select: { widthPx: true, heightPx: true, updatedAt: true } });
    expect(before.widthPx).toBeNull();
    await caller.clubTemplate.graphics();
    const after = await t.db.graphic.findUniqueOrThrow({ where: { id: clubUnsized }, select: { widthPx: true, heightPx: true, updatedAt: true } });
    expect(after).toEqual(before);
  });

  it("answers a venue box's forwarded call, as the library's list does", async () => {
    const box = makeCaller(null, { user: null, identityEmail: null, authEnabled: true, authMode: "proxy", nodeForward: { nodeId: `box-${suffix}` } });
    expect((await box.clubTemplate.graphics()).some((g) => g.id === Number(clubPng))).toBe(true);
  });

  it("is refused without a signed-in user", async () => {
    const anonymous = makeCaller(null, { authEnabled: true, authMode: "proxy", user: null });
    await expect(anonymous.clubTemplate.graphics()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});

describe("GET /api/club/graphics/:id/thumb.png (K10a)", () => {
  it("answers a club PNG at most 256 px, aspect kept, with the event route's headers, to a member with no grant", async () => {
    const res = await get(thumb(clubPng), asMember());
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.headers["cache-control"]).toBe("private, max-age=31536000, immutable");
    expect(res.headers["content-security-policy"]).toBe(CSP);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    const meta = await sharp(res.rawPayload).metadata();
    expect([meta.width, meta.height, meta.hasAlpha]).toEqual([256, 128, true]);
  });

  it("answers the bytes the event's route answers for the same club graphic", async () => {
    const club = await get(`${thumb(clubPng)}?v=1`, asMember());
    process.env.AUTH_MODE = "off";
    try {
      const event = await get(`/api/maps/${t.nameId}/graphics/${clubPng}/thumb.png`);
      expect(event.statusCode).toBe(200);
      expect(club.rawPayload.equals(event.rawPayload)).toBe(true);
    } finally {
      process.env.AUTH_MODE = "proxy";
    }
  });

  it("rasterises a club SVG, also one whose size was never filled, and fills nothing", async () => {
    await unsize();
    for (const id of [clubSvg, clubUnsized]) {
      const res = await get(thumb(id), asMember());
      expect(res.statusCode, String(id)).toBe(200);
      const meta = await sharp(res.rawPayload).metadata();
      expect([meta.width, meta.height], String(id)).toEqual([256, 128]);
    }
    expect((await t.db.graphic.findUniqueOrThrow({ where: { id: clubUnsized } })).widthPx).toBeNull();
  }, 60_000);

  it("answers 404 for an event's graphic and for an id that names none, 400 for an id that is not a number", async () => {
    expect((await get(thumb(eventPng), asMember())).statusCode).toBe(404);
    expect((await get(thumb("999999999"), asMember())).statusCode).toBe(404);
    // Not decimal digits, not positive, or past what the database holds: refused before the database is asked.
    for (const bad of ["x", "0", "-1", "1.5", "1e3", "1e30", "0x10", "%2012", "99999999999999999999"]) expect((await get(thumb(bad), asMember())).statusCode, bad).toBe(400);
    // The event's three graphic routes read an id the same way.
    process.env.AUTH_MODE = "off";
    try {
      for (const bad of ["1e30", "0x10"]) for (const path of ["", "/print.png", "/thumb.png"]) expect((await get(`/api/maps/${t.nameId}/graphics/${bad}${path}`)).statusCode, `${bad}${path}`).toBe(400);
    } finally {
      process.env.AUTH_MODE = "proxy";
    }
  });

  it("answers 401 without a signed-in user, whatever the id, and does not read a kiosk key", async () => {
    expect((await get(thumb(clubPng))).statusCode).toBe(401);
    expect((await get(thumb(eventPng))).statusCode).toBe(401);
    expect((await get(thumb("x"))).statusCode).toBe(401);
    const KIOSK = `kiosk-club-graphics-${suffix}`;
    await t.db.event.update({ where: { id: t.eventId }, data: { kioskKey: KIOSK } });
    expect((await get(thumb(clubPng), { "x-kiosk-key": KIOSK })).statusCode).toBe(401);
    expect((await get(`${thumb(clubPng)}?k=${KIOSK}`)).statusCode).toBe(401);
  });

  it("answers everyone with sign-in off, as the club's other assets", async () => {
    process.env.AUTH_MODE = "off";
    try {
      expect((await get(thumb(clubPng))).statusCode).toBe(200);
      expect((await get(thumb(eventPng))).statusCode).toBe(404);
    } finally {
      process.env.AUTH_MODE = "proxy";
    }
  });
});
