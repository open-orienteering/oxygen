/** An edit over MCP names the version it was made from (docs/system/mcp.md §6.2). */
import { expect, it } from "vitest";
import { missingVersions } from "../mcp/base-version.js";

process.env.DATABASE_URL = "postgresql://nobody:nobody@127.0.0.1:1/none";

it("asks for a version wherever there is something it belongs to", () => {
  expect(missingVersions(["baseVersion"], { id: 1 })).toEqual(["baseVersion"]);
  expect(missingVersions(["baseVersion"], undefined)).toEqual(["baseVersion"]);
  expect(missingVersions(["baseVersion"], { id: 1, baseVersion: null })).toEqual(["baseVersion"]);
  expect(missingVersions(["baseVersion"], { id: 1, baseVersion: "116" })).toEqual([]);
  expect(missingVersions(["baseVersion"], { id: 1, baseVersion: { $ref: "a.version" } })).toEqual([]);
});

it("looks inside lists and optional parts", () => {
  const fields = ["mapBaseVersion", "objects.[].baseVersion", "sheet.baseVersion"];
  expect(missingVersions(fields, { mapBaseVersion: "1" })).toEqual([]);
  expect(missingVersions(fields, { mapBaseVersion: "1", objects: [{ baseVersion: "2" }, { id: 4 }], sheet: {} })).toEqual([
    "objects[1].baseVersion",
    "sheet.baseVersion",
  ]);
});

it("finds the version fields of the operations", async () => {
  const { appRegistry } = await import("../mcp/app.js");
  const withVersions = [...appRegistry().operations.values()].filter((op) => op.versionFields.length > 0);
  expect(Object.fromEntries(withVersions.map((op) => [op.path, op.versionFields]))).toEqual({
    "control.update": ["baseVersion"],
    "course.setStructure": ["baseVersion"],
    "course.update": ["baseVersion"],
  });
}, 30_000);
