/** `render.png` and `oxygen_render`: one picture, two ways to ask (docs/course-print.md §8.8, docs/system/mcp.md §4.6). */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { course } from "@oxygen/shared";
import Fastify, { type FastifyInstance } from "fastify";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { inPictureQueue, MAX_WAITING } from "../../course-maps/render-picture.js";
import { registerRenderRoute } from "../../course-maps/render-route.js";
import { registerCourseMapRoutes } from "../../course-maps/routes.js";
import { applyEventMap } from "../../event-map.js";
import { registerMcp } from "../../mcp/http.js";
import { hasTool } from "../../render/pdf-golden.js";
import { makeCaller } from "../helpers/caller.js";
import { connectMcp } from "../helpers/mcp-client.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";

const tool = await hasTool("pdftocairo");
const suffix = randomBytes(4).toString("hex");

let ctx: TestEventContext;
let server: FastifyInstance;
let sheet: number;
let forkedSheet: number;
const url = (query: string) => `/api/maps/${ctx.event.nameId}/render.png?${query}`;

/** What the tool answers: the picture, and the JSON beside it. */
async function ask(args: Record<string, unknown>, env: Record<string, string> = {}, headers: Record<string, string> = {}) {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const mcp = Fastify();
  registerMcp(mcp);
  try {
    const client = await connectMcp(mcp, "2026-07-28", headers);
    const result = await client.callTool({ name: "oxygen_render", arguments: { event: ctx.event.nameId, ...args } });
    const content = result.content as { type: string; text?: string; data?: string; mimeType?: string }[];
    return {
      types: content.map((part) => part.mimeType ?? part.type),
      png: content[0].data ? Buffer.from(content[0].data, "base64") : null,
      value: JSON.parse(content.at(-1)!.text!),
      isError: result.isError === true,
    };
  } finally {
    await mcp.close();
  }
}

beforeAll(async () => {
  ctx = await createTestEvent("render_picture");
  const api = makeCaller(ctx.event);
  const map = Buffer.concat([readFileSync(resolve(__dirname, "../../../../../e2e/test.ocd")), Buffer.from(`render-${suffix}`)]);
  await applyEventMap(ctx.db, ctx.eventId, "test.ocd", map);
  for (const [code, x] of [[31, -20], [32, 20], [33, 40]]) await api.control.create({ codes: String(code), name: "", xpos: x, ypos: 0 });
  const { id: courseId } = await api.course.create({ name: "Blue", length: 1000, controlIds: [31, 32] });
  sheet = (await api.courseMap.create({ name: "Blue A4", kind: "course", courseId })).seq;

  const root = await ctx.db.course.create({ data: { eventId: ctx.eventId, name: "Forked", lengthM: 1000 } });
  for (const variantKey of ["A", "B"]) {
    await ctx.db.course.create({ data: { eventId: ctx.eventId, name: `Forked ${variantKey}`, lengthM: 1000, parentCourseId: root.id, variantKey } });
  }
  forkedSheet = (await api.courseMap.create({ name: "Forked A4", kind: "course", courseId: root.seq })).seq;

  server = Fastify({ logger: false });
  registerCourseMapRoutes(server);
  registerRenderRoute(server);
  await server.ready();
}, 60_000);

afterEach(() => vi.unstubAllEnvs());

afterAll(async () => {
  await server.close();
  await ctx.db.user.deleteMany({ where: { email: { endsWith: `${suffix}@render.example` } } });
  await ctx.cleanup();
  await disconnect();
});

describe.skipIf(!tool && !process.env.CI)("a picture of a printed map", () => {
  it("is the sheet at 150 dpi, with the map and the course on it, the same from the route and the tool", async () => {
    const res = await server.inject(url(`sheet=${sheet}`));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers).toMatchObject({ "content-type": "image/png", "cache-control": "no-store", "x-render-dpi": "150" });
    const { data, info } = await sharp(res.rawPayload).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([1240, 1754]);
    let purple = 0;
    for (let i = 0; i < data.length; i += 3) if (data[i] > 120 && data[i + 1] < 90 && data[i + 2] > 180) purple++;
    expect(purple).toBeGreaterThan(500);

    const answer = await ask({ sheet });
    expect(answer).toMatchObject({
      isError: false,
      types: ["image/png", "text"],
      value: { sheet: { seq: sheet, name: "Blue A4", paperMm: { width: 210, height: 297 } }, dpi: 150, widthPx: 1240, heightPx: 1754, notes: [] },
    });
    expect(answer.png!.equals(res.rawPayload)).toBe(true);
    expect(answer.value.bytes).toBe(res.rawPayload.byteLength);
  }, 60_000);

  it("shows a region larger, and lowers a dpi over the limit with a note", async () => {
    const region = await server.inject(url(`sheet=${sheet}&region=50,100,50.8,25.4&dpi=300`));
    expect(region.headers["x-render-dpi"]).toBe("300");
    expect(await sharp(region.rawPayload).metadata()).toMatchObject({ width: 600, height: 300 });
    const { value } = await ask({ sheet, dpi: 300 });
    expect(value).toMatchObject({ dpi: 150, notes: [expect.stringContaining("whole sheet")] });
  }, 60_000);

  it("draws the variant asked for", async () => {
    const [a, b, again] = await Promise.all(["A", "B", "B"].map((key) => server.inject(url(`sheet=${forkedSheet}&variant=${key}`))));
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    // The variant stands in the description block's title, so A and B differ and B is B.
    expect(b.rawPayload.equals(a.rawPayload)).toBe(false);
    expect(b.rawPayload.equals(again.rawPayload)).toBe(true);
  }, 60_000);
});

describe("what is refused", () => {
  it("says why, in the route's words and the tool's", async () => {
    for (const [query, message] of [
      ["sheet=9999", "no printed map 9999"],
      [`sheet=${forkedSheet}`, "Give variant: A, B"],
      [`sheet=${forkedSheet}&variant=C`, "no variant C"],
      [`sheet=${sheet}&variant=A`, "no variations"],
      [`sheet=${sheet}&region=500,0,10,10`, "outside the paper"],
      ["dpi=100", "sheet"],
    ]) {
      const res = await server.inject(url(query));
      expect([res.statusCode, res.json().error], query).toEqual([400, expect.stringContaining(message)]);
    }
    expect(await ask({ sheet: 9999 })).toMatchObject({ isError: true, types: ["text"], value: { error: { code: "BAD_REQUEST" } } });
    expect(await ask({ sheet, event: "no-such-event" })).toMatchObject({ isError: true, value: { error: { code: "UNKNOWN_EVENT" } } });
  });

  it("an event without a map", async () => {
    const bare = await createTestEvent("render_bare");
    try {
      const api = makeCaller(bare.event);
      const { id: courseId } = await api.course.create({ name: "Bare", length: 1000, controlIds: [] });
      const { seq } = await api.courseMap.create({ name: "Bare", kind: "course", courseId });
      const res = await server.inject(`/api/maps/${bare.event.nameId}/render.png?sheet=${seq}`);
      expect([res.statusCode, res.json()]).toEqual([400, { error: "No base map uploaded" }]);
    } finally {
      await bare.cleanup();
    }
  });

  it("a map that cannot be printed says why; a fault says nothing but that", async () => {
    const answer = async (fails: Error) => {
      const broken = Fastify({ logger: false });
      registerRenderRoute(broken, { renderCoursePages: () => Promise.reject(fails) });
      const res = await broken.inject(url(`sheet=${sheet}`));
      await broken.close();
      return [res.statusCode, res.json()];
    };
    expect(await answer(new course.CourseStackError("The colours are not aligned"))).toEqual([400, { error: "The colours are not aligned" }]);
    expect(await answer(new Error("worker at /srv/secret"))).toEqual([500, { error: "Could not draw the map" }]);
  });

  it("pictures turned off", async () => {
    vi.stubEnv("MCP_RENDER_MAX_DPI", "0");
    expect((await server.inject(url(`sheet=${sheet}`))).statusCode).toBe(404);
    expect((await ask({ sheet })).value).toMatchObject({ error: { code: "NOT_OFFERED" } });
  });

  it("a full queue: come back later", async () => {
    let release!: () => void;
    const until = new Promise<void>((resolve) => (release = resolve));
    const waiting = Array.from({ length: MAX_WAITING + 1 }, () => inPictureQueue({ prepare: () => until, compose: async () => null, raster: async () => null }));
    const res = await server.inject(url(`sheet=${sheet}`));
    expect([res.statusCode, res.headers["retry-after"]]).toEqual([429, "10"]);
    expect((await ask({ sheet })).value).toMatchObject({ error: { code: "BUSY" } });
    release();
    await Promise.all(waiting);
  });

  it("the courses of an event before their release, whatever the headers say, before anything is drawn", async () => {
    await ctx.db.event.update({ where: { id: ctx.eventId }, data: { date: new Date("2099-06-15"), kioskKey: `kiosk-${suffix}` } });
    const env = { AUTH_MODE: "dev", AUTH_DEV_EMAIL: `dev-${suffix}@render.example` };
    const headers = { "x-kiosk-key": `kiosk-${suffix}`, "x-forwarded-email": "someone@render.example" };
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    expect((await server.inject({ url: url(`sheet=${sheet}`), headers })).statusCode).toBe(403);
    expect(await ask({ sheet }, env, headers)).toMatchObject({ isError: true, types: ["text"], value: { error: { code: "FORBIDDEN" } } });
    vi.stubEnv("AUTH_MODE", "proxy");
    expect((await server.inject({ url: url(`sheet=${sheet}`) })).statusCode).toBe(401);
  });
});
