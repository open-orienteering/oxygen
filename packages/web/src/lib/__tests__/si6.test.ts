import { afterEach, describe, expect, it, vi } from "vitest";
import { parseSI6CardData, si6ReadPlan } from "../si-protocol";
import { isPunchDataFresh } from "../../context/DeviceManager";
import { si6Blocks } from "./fixtures/si6-card";

const T = (h: number, m: number, s: number) => h * 3600 + m * 60 + s;
const punches = (n: number) =>
  Array.from({ length: n }, (_, k) => ({ code: 31 + (k % 200), time: T(11, 0, 0) + k * 10 }));

describe("si6ReadPlan", () => {
  it.each([
    [0, [0]],
    [1, [0, 6]],
    [32, [0, 6]],
    [33, [0, 6, 7]],
    [64, [0, 6, 7]],
    [65, [0, 6, 7, 2]],
    [96, [0, 6, 7, 2]],
    [97, [0, 6, 7, 2, 3]],
    [192, [0, 6, 7, 2, 3, 4, 5]],
    [250, [0, 6, 7, 2, 3, 4, 5]],
  ])("%i punches are in blocks %j", (n, plan) => {
    expect(si6ReadPlan(n)).toEqual(plan);
  });
});

describe("parseSI6CardData", () => {
  it.each([0, 1, 32, 33, 64, 65, 192])("reads %i punches in order", (n) => {
    const all = si6Blocks({ cardNumber: 501438, punches: punches(n) });
    // Only the planned blocks are needed.
    const read = new Map(si6ReadPlan(n).map((b) => [b, all.get(b)!]));
    const card = parseSI6CardData(read)!;
    expect(card).toMatchObject({ cardNumber: 501438, cardType: "SI6", punchCount: n });
    expect(card.punches).toEqual(punches(n).map((p) => ({ controlCode: p.code, time: p.time })));
    expect(card.warnings).toBeUndefined();
  });

  it("reads check, start, finish, weekday and times after noon without a guess", () => {
    const card = parseSI6CardData(
      si6Blocks({
        cardNumber: 501438,
        punches: [{ code: 31, time: T(12, 5, 0) }],
        clear: T(11, 54, 30),
        check: T(11, 55, 0),
        start: T(12, 0, 0),
        finish: T(18, 30, 15),
        weekday: 6,
      }),
    )!;
    expect(card).toMatchObject({
      clearTime: T(11, 54, 30),
      checkTime: T(11, 55, 0),
      startTime: T(12, 0, 0),
      finishTime: T(18, 30, 15),
      checkDayOfWeek: 6,
      finishDayOfWeek: 6,
      punches: [{ controlCode: 31, time: T(12, 5, 0) }],
    });
  });

  it("keeps the fraction of the start and finish second apart", () => {
    const blocks = si6Blocks({ cardNumber: 501438, punches: [], start: T(10, 0, 0), finish: T(11, 0, 0) });
    const b0 = blocks.get(0)!;
    b0.set([b0[20] | 0x80, 0x9c], 20);
    b0.set([b0[24] | 0x80, 0xe4], 24);
    expect(parseSI6CardData(blocks)).toMatchObject({
      startTime: T(10, 0, 0),
      startSubSecond: 0xe4,
      finishTime: T(11, 0, 0),
      finishSubSecond: 0x9c,
    });
  });

  it("missing header records are null", () => {
    const card = parseSI6CardData(si6Blocks({ cardNumber: 501438, punches: [] }))!;
    expect(card).toMatchObject({
      clearTime: null,
      checkTime: null,
      startTime: null,
      finishTime: null,
      finishDayOfWeek: null,
      punches: [],
    });
  });

  it("a blank slot counts, and a record after the pointer is not read", () => {
    const [a, b, stale] = punches(3);
    const card = parseSI6CardData(si6Blocks({ cardNumber: 501438, punches: [a, null, b, stale], pointer: 3 }))!;
    expect(card.punches.map((p) => p.controlCode)).toEqual([a.code, b.code]);
  });

  it.each([
    [{ reserve: 9 }, 2, "reserve-pointer"],
    [{ pointer: 0xee }, 0, "pointer-erased"],
    [{ pointer: 0xff }, 0, "pointer-erased"],
    [{ pointer: 200 }, 192, "pointer-out-of-range"],
  ])("odd pointers %j", (odd, count, warning) => {
    const card = parseSI6CardData(si6Blocks({ cardNumber: 501438, punches: punches(2), ...odd }))!;
    expect(card.punchCount).toBe(count);
    expect(card.punches).toHaveLength(Math.min(count, 2));
    expect(card.warnings).toEqual([warning]);
  });

  it("is null without block 0, without a number or with a punch block missing", () => {
    const blocks = si6Blocks({ cardNumber: 501438, punches: punches(33) });
    expect(parseSI6CardData(new Map())).toBeNull();
    expect(parseSI6CardData(new Map([[0, blocks.get(0)!], [6, blocks.get(6)!]]))).toBeNull();
    expect(parseSI6CardData(si6Blocks({ cardNumber: 0, punches: [] }))).toBeNull();
  });

  describe("weekday", () => {
    afterEach(() => vi.useRealTimers());
    it("an SI6 from another day is not fresh", () => {
      vi.useFakeTimers({ now: new Date(2026, 11, 23, 12, 0, 0) }); // a Wednesday
      const card = (weekday: number) =>
        parseSI6CardData(si6Blocks({ cardNumber: 501438, punches: punches(1), finish: T(11, 30, 0), weekday }))!;
      expect(isPunchDataFresh(card(3))).toBe(true);
      expect(isPunchDataFresh(card(6))).toBe(false);
    });
  });
});
