/** Moved numbers between the wire and the row (K12; docs/course-layout.md §8 "Moved numbers"). */
import { describe, expect, it } from "vitest";
import { labelOffsetsToStored, labelOffsetsToWire } from "../course-maps/label-offsets.js";

const controls = [
  { id: "u-start", seq: 4, codes: "" },
  { id: "u-31", seq: 1, codes: "31" },
  { id: "u-32", seq: 2, codes: "32;132" },
  // A control without a code whose seq is another's code: the public id 31 names the control with the code.
  { id: "u-clash", seq: 31, codes: "" },
];
const a = { dx: -4, dy: 2.5 };
const b = { dx: 0, dy: -6 };

describe("labelOffsetsToStored", () => {
  it("names each control by its public id: the first code, or the seq of a control without one", () => {
    expect(labelOffsetsToStored({ "31": a, "32": b, "4": a }, controls)).toEqual({ "u-31": a, "u-32": b, "u-start": a });
  });

  it("leaves out a key that names no control, and answers undefined when nothing is left", () => {
    expect(labelOffsetsToStored({ "31": a, "999": b, "132": b, "u-31": b }, controls)).toEqual({ "u-31": a });
    expect(labelOffsetsToStored({ "999": b }, controls)).toBeUndefined();
    expect(labelOffsetsToStored({}, controls)).toBeUndefined();
  });
});

describe("labelOffsetsToWire", () => {
  it("answers every stored entry of a control that is still there, and nothing of one that is gone", () => {
    expect(labelOffsetsToWire({ "u-32": b, "u-start": a, "u-gone": a }, controls)).toEqual({ "32": b, "4": a });
    expect(labelOffsetsToWire({}, controls)).toEqual({});
  });

  it("a shared public id names the control whose code it is, whatever the seqs; two without a code cannot clash", () => {
    const early = [{ id: "u-bare", seq: 7, codes: "" }, { id: "u-7", seq: 90, codes: "7" }];
    expect(labelOffsetsToStored({ "7": a }, early)).toEqual({ "u-7": a });
    expect(labelOffsetsToWire({ "u-7": a, "u-bare": b }, early)).toEqual({ "7": a });
  });

  it("what it answers, stored again, is the same record; a shared public id names one control both ways", () => {
    const stored = { "u-31": a, "u-32": b };
    expect(labelOffsetsToStored(labelOffsetsToWire(stored, controls), controls)).toEqual(stored);
    // The clashing control's own entry cannot be named: it is not answered, and a save of the answer drops it.
    expect(labelOffsetsToWire({ "u-clash": b }, controls)).toEqual({});
    expect(labelOffsetsToWire({ "u-31": a, "u-clash": b }, controls)).toEqual({ "31": a });
  });
});
