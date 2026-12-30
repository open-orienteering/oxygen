/** The tools without a database: what they refuse, and that an answer stays short (docs/system/mcp.md §4). */
import { beforeAll, describe, expect, it } from "vitest";
import type { Operation, Registry } from "../mcp/registry.js";
import type { ToolContext } from "../mcp/tools.js";
import { MAX_RESULT_CHARS } from "../mcp/trim.js";

process.env.DATABASE_URL = "postgresql://nobody:nobody@127.0.0.1:1/none";

let ctx: ToolContext;
let call: (name: string, args: unknown) => Promise<{ text: string; value: any; isError: boolean }>;

const sheets = () => [...ctx.registry.operations.keys()].filter((op) => op.startsWith("courseMap.")).sort();

beforeAll(async () => {
  const { appRegistry } = await import("../mcp/app.js");
  const { callTool } = await import("../mcp/tools.js");
  ctx = { registry: appRegistry(), principal: { kind: "local", scopes: new Set(["read", "render", "write", "danger"]) }, version: "test", client: { name: "test", version: "0" }, origin: "http://localhost" };
  call = async (name, args) => {
    const tells = name === "oxygen_write" || name === "oxygen_danger";
    const result = await callTool(name, tells ? { what: "Tries this operation", ...(args as object) } : args, ctx);
    const [{ text }] = result!.content as { text: string }[];
    return { text, value: JSON.parse(text), isError: result!.isError ?? false };
  };
}, 30_000);

describe("oxygen_read", () => {
  /** The real registry with one operation declared differently. */
  const withOperation = (path: string, change: Partial<Operation>, risk: Operation["meta"]["risk"]): Registry => {
    const list = ctx.registry.operations.get("course.list")!;
    const operations = new Map(ctx.registry.operations);
    operations.set(path, { ...list, path, ...change, meta: { ...list.meta, risk } });
    return { ...ctx.registry, operations };
  };

  it.each([
    ["course.create", { type: "mutation" }, "write"],
    ["eventor.events", { type: "query" }, "external"],
    ["users.list", { type: "query" }, "admin"],
  ] as const)("does not run %s, which is no read", async (path, change, risk) => {
    const before = ctx;
    ctx = { ...ctx, registry: withOperation(path, change, risk) };
    try {
      expect((await call("oxygen_read", { calls: [{ op: path }] })).value.results).toMatchObject([{ error: { code: "NOT_A_READ" } }]);
    } finally {
      ctx = before;
    }
  });

  it("takes at most 20 calls", async () => {
    const calls = Array.from({ length: 21 }, () => ({ op: "course.list" }));
    expect((await call("oxygen_read", { calls })).value.error).toMatchObject({ code: "BAD_REQUEST", issues: [{ path: "calls" }] });
  });

  it("answers a flood of wrong input within the limit", async () => {
    const flood = Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => [`key${i}`, i]));
    expect((await call("oxygen_read", flood)).text.length).toBeLessThan(2_000);
    const calls = Array.from({ length: 20 }, (_, i) => ({ op: "nope.nope", input: i, fields: [""] }));
    expect((await call("oxygen_read", { calls })).text.length).toBeLessThan(MAX_RESULT_CHARS);
  });
});

describe("scopes", () => {
  it.each([
    ["oxygen_read", { calls: [{ op: "course.list" }] }, "read", "SCOPE"],
    ["oxygen_write", { calls: [{ op: "course.create", input: { name: "x" } }] }, "write", "SCOPE"],
    ["oxygen_render", { event: "x", sheet: 1 }, "render", "SCOPE"],
    ["oxygen_file", { event: "x", upload: { purpose: "graphic", names: ["a"] } }, "write", "SCOPE"],
    ["oxygen_file", { event: "x", link: { file: "maps.pdf" } }, "read", "SCOPE"],
    ["oxygen_file", { event: "x", link: { file: "render.png", sheet: 1 } }, "read", "SCOPE"],
    ["oxygen_file", { event: "x", link: { file: "render.png", sheet: 1 } }, "render", "SCOPE"],
    ["oxygen_write", { calls: [{ op: "course.downloadMap" }] }, "none", "NOT_OFFERED"],
    ["oxygen_danger", { calls: [{ op: "course.delete", input: { id: 1 } }] }, "danger", "SCOPE"],
  ])("%s with %j needs the scope %s", async (tool, input, scope, code) => {
    const before = ctx;
    ctx = { ...ctx, principal: { kind: "local", scopes: new Set([...ctx.principal.scopes].filter((s) => s !== scope)) } };
    try {
      const { value, isError } = await call(tool, input);
      expect(isError).toBe(true);
      expect((value.error ?? value.results[0].error).code).toBe(code);
    } finally {
      ctx = before;
    }
  });

  it("oxygen_write runs no operation of another risk, and none about people unless allowed", async () => {
    const before = ctx;
    const create = ctx.registry.operations.get("course.create")!;
    const as = (path: string, meta: Partial<Operation["meta"]>) => [path, { ...create, path, meta: { ...create.meta, ...meta } }] as const;
    const operations = new Map([...ctx.registry.operations, as("a.destroys", { risk: "destructive" }), as("a.sends", { risk: "external" }), as("a.person", { data: "personal" })]);
    ctx = { ...ctx, registry: { ...ctx.registry, operations } };
    try {
      const calls = ["a.destroys", "a.sends", "a.person"].map((op) => ({ op, input: { name: "x" } }));
      const { value } = await call("oxygen_write", { calls });
      expect(value.results.map((r: { error: { code: string } }) => r.error.code)).toEqual(["NOT_A_WRITE", "NOT_A_WRITE", "PERSONAL_DATA"]);
    } finally {
      ctx = before;
    }
  });
});

describe("oxygen_find", () => {
  it("names the areas when nothing was asked or nothing matches", async () => {
    expect((await call("oxygen_find", {})).value).toEqual({ areas: expect.objectContaining({ courseMap: sheets().length }) });
    expect((await call("oxygen_find", { query: "xyzzy" })).value).toMatchObject({ total: 0, areas: { courseMap: sheets().length } });
  });
});

describe("oxygen_describe", () => {
  it("describes a whole area, and says so when there is none", async () => {
    const { value } = await call("oxygen_describe", { area: "courseMap" });
    expect(value.operations.map((o: { op: string }) => o.op)).toEqual(sheets());
    expect(await call("oxygen_describe", { area: "nope" })).toMatchObject({ isError: true, value: { areas: { courseMap: sheets().length } } });
  });

  it("gives the reason for a hidden operation beside the others", async () => {
    const { value, isError } = await call("oxygen_describe", { ops: ["course.downloadMap", "course.list"] });
    expect(isError).toBe(false);
    expect(value.operations).toMatchObject([
      { error: { code: "NOT_OFFERED", message: expect.stringContaining("vector map data") } },
      { op: "course.list", risk: "read", input: "none" },
    ]);
  });

  it("everything at once stays within the limit", async () => {
    for (const area of new Set([...ctx.registry.operations.values()].map((op) => op.area))) {
      expect((await call("oxygen_describe", { area })).text.length, area).toBeLessThan(MAX_RESULT_CHARS);
    }
  });
});
