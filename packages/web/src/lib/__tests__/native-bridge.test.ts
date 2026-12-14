/**
 * The Oxygen app's bridge (docs/system/android-app.md; `lib/native-bridge.ts`): messages are JSON with the
 * protocol version; anything else is dropped.
 */
import { describe, expect, it } from "vitest";
import { NATIVE_PROTOCOL, channelOver, parseFromApp, type InjectedObject } from "../native-bridge";

const fix = { seq: 3, lat: 59.3, lng: 18.1, accuracy: 6, timestamp: 1_000, speed: 0.4 };

describe("parseFromApp", () => {
  it("reads a fix, a drain answer, an error and a state", () => {
    expect(parseFromApp(JSON.stringify({ v: NATIVE_PROTOCOL, type: "gps.fix", fix }))).toEqual({ type: "gps.fix", fix });
    expect(parseFromApp(JSON.stringify({ v: 1, type: "gps.fixes", after: 2, fixes: [fix, { bad: true }] }))).toEqual({ type: "gps.fixes", after: 2, fixes: [fix] });
    expect(parseFromApp(JSON.stringify({ v: 1, type: "gps.error", error: "denied" }))).toEqual({ type: "gps.error", error: "denied" });
    expect(parseFromApp(JSON.stringify({ v: 1, type: "gps.state", running: false }))).toEqual({ type: "gps.state", running: false });
  });
  it("a missing speed is null", () => {
    expect(parseFromApp({ v: 1, type: "gps.fix", fix: { ...fix, speed: undefined } })).toEqual({ type: "gps.fix", fix: { ...fix, speed: null } });
  });
  it("drops another version, bad JSON, unknown types and bad fixes", () => {
    expect(parseFromApp(JSON.stringify({ v: 2, type: "gps.fix", fix }))).toBeNull();
    expect(parseFromApp("{nope")).toBeNull();
    expect(parseFromApp(JSON.stringify({ v: 1, type: "gps.other" }))).toBeNull();
    expect(parseFromApp(JSON.stringify({ v: 1, type: "gps.fix", fix: { ...fix, lat: "x" } }))).toBeNull();
    expect(parseFromApp(JSON.stringify({ v: 1, type: "gps.error", error: "boom" }))).toBeNull();
  });
});

describe("parseFromApp: the app's marking (mark.state, app 0.2)", () => {
  const mark = { n: 4, opId: "0f6c3b0e-3d1a-4c2e-9a55-1a2b3c4d5e6f", event: "ev", controlId: 54, mark: "out", at: 1_797_166_800_000, fix: { lat: 59.3, lng: 18.1, accuracyM: 3.2, distanceM: 4 }, status: "pending", error: null };
  it("reads the state and its marks; a bad mark is dropped alone", () => {
    expect(parseFromApp({ v: 1, type: "mark.state", rev: 3, deciding: true, auth: "ok", marks: [mark, { ...mark, mark: "checked" }, { ...mark, n: "x" }] }))
      .toEqual({ type: "mark.state", rev: 3, deciding: true, auth: "ok", marks: [mark] });
  });
  it("an unknown auth is null; a mark without a usable fix keeps a null fix; a failed mark keeps its error", () => {
    const m = parseFromApp({ v: 1, type: "mark.state", rev: 1, deciding: false, auth: "later", marks: [{ ...mark, fix: { lat: 1 }, status: "failed", error: "FORBIDDEN" }] });
    expect(m).toEqual({ type: "mark.state", rev: 1, deciding: false, auth: null, marks: [{ ...mark, fix: null, status: "failed", error: "FORBIDDEN" }] });
  });
  it("drops a state without rev, deciding or marks", () => {
    expect(parseFromApp({ v: 1, type: "mark.state", deciding: true, marks: [] })).toBeNull();
    expect(parseFromApp({ v: 1, type: "mark.state", rev: 1, marks: [] })).toBeNull();
    expect(parseFromApp({ v: 1, type: "mark.state", rev: 1, deciding: true })).toBeNull();
  });
});

describe("channelOver", () => {
  it("posts JSON with the version and passes on parsed messages until unsubscribed", () => {
    const posted: string[] = [];
    let handler: ((e: { data: unknown }) => void) | null = null;
    const obj: InjectedObject = {
      postMessage: (d) => posted.push(d),
      addEventListener: (_t, f) => { handler = f; },
      removeEventListener: (_t, f) => { if (handler === f) handler = null; },
    };
    const ch = channelOver(obj);
    ch.post({ type: "gps.drain", after: 4 });
    expect(JSON.parse(posted[0])).toEqual({ v: 1, type: "gps.drain", after: 4 });
    const got: unknown[] = [];
    const off = ch.subscribe((m) => got.push(m));
    handler!({ data: JSON.stringify({ v: 1, type: "gps.fix", fix }) });
    handler!({ data: "junk" });
    expect(got).toEqual([{ type: "gps.fix", fix }]);
    off();
    expect(handler).toBeNull();
  });
});

describe("onAppBack / runAppBack (the app's Back asks the page first)", () => {
  it("the newest handler that uses the press stops it; none: false; unregistered handlers are gone", async () => {
    const { onAppBack, runAppBack } = await import("../native-bridge");
    const calls: string[] = [];
    const offA = onAppBack(() => { calls.push("a"); return true; });
    const offB = onAppBack(() => { calls.push("b"); return false; });
    expect(runAppBack()).toBe(true);
    expect(calls).toEqual(["b", "a"]);
    offA();
    calls.length = 0;
    expect(runAppBack()).toBe(false);
    expect(calls).toEqual(["b"]);
    offB();
    const offC = onAppBack(() => { throw new Error("broken"); });
    expect(runAppBack()).toBe(false);
    offC();
  });
});
