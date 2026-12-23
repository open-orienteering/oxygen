import { initTRPC, lazy } from "@trpc/server";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { OxygenMeta } from "../mcp/meta.js";
import { buildRegistry } from "../mcp/registry.js";
import { surfaceOf } from "../mcp/surface.js";

const t = initTRPC.meta<OxygenMeta>().create();
const p = t.procedure;
const read = (summary: string): OxygenMeta => ({ mcp: { summary, risk: "read" } });

describe("buildRegistry", () => {
  const event = t.router({
    list: p.meta(read("Lists the events you can open")).query(() => []),
    get: p
      .meta(read("Reads one event by its number"))
      .input(z.object({ id: z.number().describe("Number") }).optional())
      .query(() => null),
    key: p.meta({ mcp: { hidden: "Answers with a key." } }).query(() => "k"),
    old: p.query(() => null),
  });
  const registry = buildRegistry(t.router({ event, competition: event }));

  it("sorts the paths into described, hidden and undescribed", () => {
    expect([...registry.operations.keys()]).toEqual(["event.get", "event.list"]);
    expect([...registry.hidden]).toEqual([["event.key", "Answers with a key."]]);
    expect(registry.undescribed).toEqual(["event.old"]);
    expect(registry.problems).toEqual([]);
  });

  it("knows the alias and keeps it out", () => {
    expect(registry.aliases.get("competition.list")).toBe("event.list");
    expect(Object.keys(surfaceOf(registry).operations)).toEqual(["event.get", "event.key", "event.list"]);
  });

  it("keeps an optional root, which the JSON Schema loses", () => {
    expect(registry.operations.get("event.get")).toMatchObject({ area: "event", type: "query", inputOptional: true });
    expect(registry.operations.get("event.list")).toMatchObject({ input: null, inputHash: null, inputOptional: true });
  });

  const problemsOf = (procedures: Parameters<typeof t.router>[0]) => buildRegistry(t.router({ x: t.router(procedures) })).problems;

  it("reports what breaks the rule", () => {
    const field = z.object({ a: z.string().describe("A") });
    expect(problemsOf({ a: p.meta(read("Same summary in two places")).query(() => 1), b: p.meta(read("Same summary in two places")).query(() => 1) })).toEqual([
      "x.b: has the same summary as x.a",
    ]);
    expect(problemsOf({ a: p.meta(read("Two inputs chained together")).input(field).input(z.object({ b: z.string() })).query(() => 1) })).toEqual([
      "x.a: chains 2 inputs; give it one",
    ]);
    expect(problemsOf({ a: p.meta(read("A field without a description")).input(z.object({ b: z.string() })).query(() => 1) })).toEqual([
      "x.a: the field b has no .describe()",
    ]);
    expect(problemsOf({ a: p.meta(read("A part that takes anything")).input(z.object({ b: z.unknown().describe("B") })).query(() => 1) })).toEqual([
      "x.a: b takes anything; say why in looseInput",
    ]);
    expect(problemsOf({ a: p.meta({ mcp: { summary: "Typed all the way through", risk: "read", looseInput: "Why" } }).input(field).query(() => 1) })).toEqual([
      "x.a: looseInput is set but every part is typed",
    ]);
    expect(problemsOf({ a: p.meta({ mcp: { summary: "An example that is wrong", risk: "read", example: { a: 1 } } }).input(field).query(() => 1) })).toEqual([
      "x.a: the example does not parse",
    ]);
    expect(problemsOf({ a: p.meta(read("A date JSON cannot carry")).input(z.object({ d: z.date().describe("D") })).query(() => 1) })[0]).toMatch(
      /^x\.a: the input has no JSON Schema/,
    );
  });

  it("reports a preview that cannot show anything", () => {
    const id = z.object({ id: z.number().describe("Id") });
    const show = p.meta(read("Shows one of the things")).input(id).query(() => 1);
    const remove = (op: string, input: z.ZodType) =>
      p.meta({ mcp: { summary: "Removes one of the things", risk: "destructive", preview: { op } } }).input(input).mutation(() => 1);
    const edit = p.meta({ mcp: { summary: "Changes one of the things", risk: "write" } }).input(id).mutation(() => 1);
    expect(problemsOf({ show, remove: remove("x.show", id) })).toEqual([]);
    expect(problemsOf({ show, remove: remove("x.nope", id) })).toEqual(["x.remove: the preview x.nope is not a described read"]);
    expect(problemsOf({ edit, remove: remove("x.edit", id) })).toEqual(["x.remove: the preview x.edit is not a described read"]);
    expect(problemsOf({ show, remove: remove("x.show", z.object({ seq: z.number().describe("Seq") })) })).toEqual(["x.remove: the preview x.show needs id"]);
    // An admin's read shows what an admin operation changes, to nobody else; who may not see people is not left without a word.
    const admin = p.meta({ mcp: { summary: "Shows one of them to admins", risk: "admin" } }).input(id).query(() => 1);
    const people = p.meta({ mcp: { summary: "Shows one of the people", risk: "read", data: "personal" } }).input(id).query(() => 1);
    const byAdmin = p.meta({ mcp: { summary: "Removes one, for admins", risk: "admin", preview: { op: "x.admin" } } }).input(id).mutation(() => 1);
    expect(problemsOf({ admin, byAdmin })).toEqual([]);
    expect(problemsOf({ admin, remove: remove("x.admin", id) })).toEqual(["x.remove: the preview x.admin is not a described read"]);
    expect(problemsOf({ people, remove: remove("x.people", id) })).toEqual(["x.remove: the preview x.people is personal, so this is too"]);
    const bare = p.meta({ mcp: { summary: "Removes one of the things", risk: "destructive" } }).input(id).mutation(() => 1);
    expect(problemsOf({ bare })).toEqual(["x.bare: a destructive operation names the read that shows what it takes along (preview)"]);
  });

  it("reports a file that is not declared, and a declaration without its field", () => {
    const input = z.object({ dataBase64: z.string().describe("Data").optional(), maxContent: z.number().describe("Most").optional() });
    const files = { dataBase64: { takes: ["png"], as: "base64" } } as const;
    const op = (meta: object) => problemsOf({ a: p.meta({ mcp: { ...read("Takes a file of some kind").mcp!, ...meta } }).input(input).query(() => 1) });
    expect(op({ files })).toEqual([]);
    expect(op({})).toEqual(["x.a: dataBase64 holds a file; say in files what it takes"]);
    expect(op({ files: { ...files, maxContent: files.dataBase64 } })).toEqual(["x.a: files names maxContent, which is no string of the input"]);
  });

  it("reports an event field that is not a required string", () => {
    const op = (input: z.ZodType) => problemsOf({ a: p.meta({ mcp: { summary: "About an event it names", risk: "write", eventField: "nameId" } }).input(input).mutation(() => 1) });
    expect(op(z.object({ nameId: z.string().describe("Which") }))).toEqual([]);
    const wrong = ["x.a: eventField names nameId, which is no required string of the input"];
    expect(op(z.object({ nameId: z.string().describe("Which").optional() }))).toEqual(wrong);
    expect(op(z.object({ id: z.number().describe("Id") }))).toEqual(wrong);
    const query = p.meta({ mcp: { summary: "Reads an event it names", risk: "read", eventField: "nameId" } }).input(z.object({ nameId: z.string().describe("Which") })).query(() => 1);
    expect(problemsOf({ query })).toEqual(["x.query: eventField is for a mutation; a read is made in no event or in the call's"]);
  });

  it("takes a dry run for the preview, and reports one that is none", () => {
    const input = z.object({ dryRun: z.boolean().default(false).describe("Only say"), id: z.string().describe("Id").optional() });
    const op = (meta: object) => problemsOf({ a: p.meta({ mcp: { summary: "Sends all of it out there", risk: "destructive", dryRun: "dryRun", ...meta } }).input(input).mutation(() => 1) });
    expect(op({})).toEqual([]);
    expect(op({ dryRun: "id" })).toEqual(["x.a: dryRun names id, which is no boolean of the input"]);
    expect(op({ risk: "write" })).toEqual(["x.a: dryRun is for a mutation that is confirmed"]);
    expect(op({ preview: { op: "x.a" } })).toContain("x.a: a dry run is the preview; name no other");
  });

  it("reports what it cannot walk", () => {
    async function* ticks() {
      yield 1;
    }
    expect(problemsOf({ a: p.subscription(ticks) })).toEqual(["x.a: a subscription has no MCP form"]);
    expect(buildRegistry(t.router({ top: p.query(() => 1) })).problems).toEqual([
      "top: a procedure outside a router has no area",
    ]);
    const later = lazy(() => Promise.resolve(t.router({ a: p.query(() => 1) })));
    expect(buildRegistry(t.router({ later })).problems).toEqual(["later: a lazy router cannot be walked; import it"]);
  });

  it("reports an alias that has drifted from its router", () => {
    const other = t.router({ list: p.meta(read("Lists something else here")).query(() => []) });
    expect(buildRegistry(t.router({ event, competition: other })).problems).toEqual([
      "competition.list: is not the same procedure as event.list",
    ]);
  });
});
