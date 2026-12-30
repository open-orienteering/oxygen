import { describe, expect, it } from "vitest";
import { metaProblems, type McpDescribed } from "../mcp/meta.js";

const good: McpDescribed = { summary: "Lists the courses of an event", risk: "read" };

describe("metaProblems", () => {
  it("accepts a described query and a hidden procedure with a reason", () => {
    expect(metaProblems("course.list", "query", good)).toEqual([]);
    expect(metaProblems("lease.acquire", "mutation", { hidden: "Node-to-node call, for peers only." })).toEqual([]);
  });

  it("wants a summary of 20 to 160 characters that does not repeat the path", () => {
    expect(metaProblems("a.b", "query", { ...good, summary: "Courses" })).toHaveLength(1);
    expect(metaProblems("a.b", "query", { ...good, summary: "x".repeat(161) })).toHaveLength(1);
    expect(metaProblems("course.list", "query", { ...good, summary: "Runs course.list for the event" })).toEqual([
      "course.list: the summary repeats the path",
    ]);
  });

  it("lets a mutation pass as a read only with the reason, and never a query as a write", () => {
    expect(metaProblems("a.b", "mutation", good)).toEqual(['a.b: a mutation of risk "read" says in readsOnly why it is one']);
    const readsOnly = "Its input is too long for an address.";
    expect(metaProblems("a.b", "mutation", { ...good, readsOnly })).toEqual([]);
    for (const [type, risk] of [["mutation", "write"], ["query", "read"]] as const) {
      expect(metaProblems("a.b", type, { ...good, risk, readsOnly })).toEqual(['a.b: readsOnly is for a mutation of risk "read"']);
    }
    for (const risk of ["write", "destructive"] as const) {
      expect(metaProblems("a.b", "query", { ...good, risk })).toEqual([`a.b: a query is never risk "${risk}"`]);
    }
    for (const risk of ["external", "admin"] as const) expect(metaProblems("a.b", "query", { ...good, risk })).toEqual([]);
  });

  it("wants the hidden reason as a sentence", () => {
    for (const hidden of ["", "internal", "Not for clients", "Peer only."]) {
      expect(metaProblems("a.b", "query", { hidden }), hidden).toHaveLength(1);
    }
  });
});
