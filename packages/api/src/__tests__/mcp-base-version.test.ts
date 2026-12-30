/** An edit over MCP names the version it was made from (docs/system/mcp.md §6.2). */
import { expect, it } from "vitest";
import { missingVersions } from "../mcp/base-version.js";

process.env.DATABASE_URL = "postgresql://nobody:nobody@127.0.0.1:1/none";

const at = (...paths: string[]) => paths.map((path) => ({ path }));

it("asks for a version wherever there is something it belongs to", () => {
  expect(missingVersions(at("baseVersion"), { id: 1 })).toEqual(["baseVersion"]);
  expect(missingVersions(at("baseVersion"), undefined)).toEqual(["baseVersion"]);
  expect(missingVersions(at("baseVersion"), { id: 1, baseVersion: null })).toEqual(["baseVersion"]);
  expect(missingVersions(at("baseVersion"), { id: 1, baseVersion: "116" })).toEqual([]);
  expect(missingVersions(at("baseVersion"), { id: 1, baseVersion: { $ref: "a.version" } })).toEqual([]);
});

it("looks inside lists and optional parts", () => {
  const fields = at("mapBaseVersion", "objects.[].baseVersion", "sheet.baseVersion");
  expect(missingVersions(fields, { mapBaseVersion: "1" })).toEqual([]);
  expect(missingVersions(fields, { mapBaseVersion: "1", objects: [{ baseVersion: "2" }, { id: 4 }], sheet: {} })).toEqual([
    "objects[1].baseVersion",
    "sheet.baseVersion",
  ]);
});

it("looks inside records and fixed places in a list", () => {
  expect(missingVersions(at("byId.*.baseVersion"), { byId: { a: { baseVersion: "1" }, b: {} } })).toEqual(["byId.b.baseVersion"]);
  expect(missingVersions(at("pair.[1].baseVersion"), { pair: [{}, {}] })).toEqual(["pair[1].baseVersion"]);
  expect(missingVersions(at("pair.[1].baseVersion"), { pair: [{}] })).toEqual([]);
});

it("leaves what a reference stands for until it is known", () => {
  const ref = { $ref: "a.b" };
  expect(missingVersions(at("baseVersion"), ref)).toEqual([]);
  expect(missingVersions(at("objects.[].baseVersion"), { objects: ref })).toEqual([]);
  expect(missingVersions(at("objects.[].baseVersion"), { objects: [ref, {}] })).toEqual(["objects[1].baseVersion"]);
});

it("asks only for the form of the input that has it", () => {
  const fields = [{ path: "target.mapBaseVersion", beside: ["map"] }];
  expect(missingVersions(fields, { target: { courses: "all" } })).toEqual([]);
  expect(missingVersions(fields, { target: { map: 3 } })).toEqual(["target.mapBaseVersion"]);
});

it("finds the version fields of the operations", async () => {
  const { appRegistry } = await import("../mcp/app.js");
  const withVersions = [...appRegistry().operations.values()].filter((op) => op.versionFields.length > 0);
  expect(Object.fromEntries(withVersions.map((op) => [op.path, op.versionFields.map(({ path, beside }) => (beside ? `${path} beside ${beside.join()}` : path))]))).toEqual({
    "control.check": ["baseVersion"],
    "control.update": ["baseVersion"],
    "course.setControlLabelOffset": ["baseVersion"],
    "course.setStructure": ["baseVersion"],
    "course.update": ["baseVersion"],
    "courseMap.addLayout": ["baseVersion"],
    "courseMap.saveLayout": ["baseVersion"],
    "courseMap.update": ["baseVersion"],
    "courseMap.useEventSizes": ["baseVersion"],
    "courseObject.delete": ["baseVersion"],
    "courseObject.fitToFrame": ["baseVersion"],
    "courseObject.update": ["baseVersion"],
    "layout.recalculateSheet": ["baseVersion"],
    "layout.loadTemplate": ["target.mapBaseVersion beside map"],
    "mapTrack.split": ["baseVersion"],
    "mapTrack.update": ["baseVersion"],
    "pageObject.moveBack": ["objects.[].baseVersion"],
    "pageObject.moveToPaper": ["objects.[].baseVersion"],
    "pageObject.remove": ["baseVersion"],
    "pageObject.share": ["mapBaseVersion"],
    "pageObject.unshare": ["baseVersion", "mapBaseVersion"],
    "pageObject.update": ["baseVersion"],
  });
}, 30_000);
