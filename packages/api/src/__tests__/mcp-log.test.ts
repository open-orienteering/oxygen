/** What the call log keeps of an input (docs/system/mcp.md §7). */
import { expect, it } from "vitest";

process.env.DATABASE_URL = "postgresql://nobody:nobody@127.0.0.1:1/none";
const { digestOf, redactArgs } = await import("../mcp/log.js");

it("keeps an ordinary input as it is", () => {
  const args = { id: 3, name: "H21", controlIds: [31, 32], nested: { on: true, none: null } };
  expect(redactArgs(args)).toEqual(args);
  expect(redactArgs(undefined)).toBeUndefined();
});

it("replaces long texts and the content of files", () => {
  expect(redactArgs({ notes: "x".repeat(257), svgContent: "<svg/>", files: [{ dataBase64: "QUJD" }] })).toEqual({
    notes: "<257 chars>",
    svgContent: "<6 chars>",
    files: [{ dataBase64: "<4 chars>" }],
  });
});

it("keeps only the outline of an input that names people, and nothing of a credential", () => {
  expect(redactArgs({ name: "Anna Secret", cardNo: 8_001_234, tags: ["a"], club: { name: "OK Test" }, paid: null }, "personal")).toEqual({
    name: "<11 chars>",
    cardNo: "<number>",
    tags: "<1 items>",
    club: { name: "<7 chars>" },
    paid: null,
  });
  expect(redactArgs({ key: "abc" }, "secret")).toBeUndefined();
});

it("keeps only the outline of a large input", () => {
  expect(redactArgs({ points: Array.from({ length: 2_000 }, (_, i) => i) })).toEqual({ points: "<2000 items>" });
});

it("digests an input whatever the order of its keys", () => {
  expect(digestOf({ a: 1, b: { c: 2, d: 3 } })).toBe(digestOf({ b: { d: 3, c: 2 }, a: 1 }));
  expect(digestOf({ a: [1, 2] })).not.toBe(digestOf({ a: [2, 1] }));
});
