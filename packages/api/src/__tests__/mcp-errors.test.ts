import { TRPCError } from "@trpc/server";
import { expect, it } from "vitest";
import { z } from "zod";
import { issuesOf, toToolError } from "../mcp/errors.js";
import { versionConflict } from "../version-conflict.js";

it("passes a refusal on", () => {
  expect(toToolError(new TRPCError({ code: "NOT_FOUND", message: "Course not found" }))).toEqual({
    code: "NOT_FOUND",
    message: "Course not found",
  });
});

it("names the parts of the input that do not fit", () => {
  const cause = z.object({ id: z.number(), at: z.object({ x: z.number() }) }).safeParse({ at: { x: "1" } }).error!;
  expect(toToolError(new TRPCError({ code: "BAD_REQUEST", message: cause.message, cause }))).toMatchObject({
    code: "BAD_REQUEST",
    message: expect.stringContaining("oxygen_describe"),
    issues: [{ path: "id" }, { path: "at.x" }],
  });
});

it("carries the server's row on a stale version", () => {
  const data = { kind: "course" as const, id: 1, version: "5", current: null, differing: null };
  expect(toToolError(versionConflict(data as never))).toMatchObject({ code: "CONFLICT", data: { version: "5" } });
});

it("asks for the event in the client's words", () => {
  const err = new TRPCError({ code: "BAD_REQUEST", message: "No event selected (missing or unresolved x-event-id header)" });
  expect(toToolError(err).message).toContain("nameId as `event`");
});

it("keeps the detail of an unexpected error", () => {
  for (const err of [
    new Error("connect postgres://user:secret@db"),
    new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "secret in SQL" }),
    "secret",
  ]) {
    expect(JSON.stringify(toToolError(err))).not.toContain("secret");
  }
});

it("stays short whatever was sent", () => {
  const strict = z.object({ id: z.number() }).strict();
  const keys = strict.safeParse({ id: 1, ...Object.fromEntries(Array.from({ length: 5_000 }, (_, i) => [`key${i}`, i])) }).error!;
  const items = z.array(z.number()).safeParse(Array.from({ length: 5_000 }, () => "x")).error!;
  expect(JSON.stringify(issuesOf(keys)).length).toBeLessThan(600);
  expect(issuesOf(items)).toHaveLength(21);
  expect(issuesOf(items).at(-1)).toEqual({ path: "", message: "4980 more" });
});
