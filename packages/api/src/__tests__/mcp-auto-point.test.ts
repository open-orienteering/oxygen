import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { appRouter } from "../routers/index.js";
import { HELD_AREAS, pointDue, type EditSession } from "../mcp/auto-point.js";

const now = new Date("2026-12-23T12:00:00Z");
const minutesAgo = (n: number) => new Date(now.getTime() - n * 60_000);
const edits = (n: number, risk: "write" | "destructive" = "write") =>
  Array.from({ length: n }, () => ({ path: "control.update", meta: { summary: "", risk } })) as EditSession["operations"];

describe("a restore point is due", () => {
  it.each([
    ["before the first edit", edits(1), null, null, true],
    ["not before the next, small ones", edits(5), minutesAgo(14), minutesAgo(40), false],
    ["when the connection has been quiet", edits(1), minutesAgo(15), minutesAgo(2), true],
    ["before many at once", edits(6), minutesAgo(1), minutesAgo(15), true],
    ["not before many right after another point", edits(50), minutesAgo(1), minutesAgo(14), false],
    ["before anything destructive", edits(1, "destructive"), minutesAgo(1), minutesAgo(1), true],
    ["never for what a point does not hold", [], null, null, false],
  ])("%s", (_when, operations, lastEditAt, newestPointAt, due) => {
    expect(pointDue({ operations, lastEditAt, newestPointAt }, now)).toBe(due);
  });
});

/** Routers that write what a point holds and get no point of their own. */
const OTHERS: Record<string, string> = {
  draw: "sets start intervals and times of classes, not which course they run",
  event: "moves the first starts of classes when the zero time changes",
  eventor: "makes and updates classes from Eventor, and the length of a course it published",
  events: "applies another node's journal, hidden from MCP",
  restorePoint: "saves the state before a restore itself",
  testLab: "fills a test event, hidden from MCP",
};

it("every router that writes controls, courses, maps or their objects gets one, or is listed with why not", () => {
  const WRITE = /\.(?:control|course|courseControl|courseMap|mapTemplate|pageObject|courseObject|graphic|legRoute|class)\.(?:create|update|upsert|delete)/;
  const dir = new URL("../routers/", import.meta.url);
  const areas = readdirSync(dir)
    .filter((file) => file.endsWith(".ts") && WRITE.test(readFileSync(new URL(file, dir), "utf8")))
    // classRouter.ts is `class`, and layoutTemplates.ts a part of `layout`.
    .map((file) => file.replace(/(Router|Templates)?\.ts$/, ""));
  expect(areas).toEqual(expect.arrayContaining(["control", "course", "layout"]));
  expect(areas.filter((area) => !HELD_AREAS.has(area) && !(area in OTHERS))).toEqual([]);
  const known = Object.keys(appRouter._def.record);
  for (const area of [...HELD_AREAS, ...Object.keys(OTHERS)]) expect(known).toContain(area);
});
