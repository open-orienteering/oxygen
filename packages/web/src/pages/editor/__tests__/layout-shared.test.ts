import { describe, expect, it } from "vitest";
import type { CourseMapObject, SharedPageObject } from "@oxygen/shared";
import { NO_OVERLAY, drawnOn, sharedShown, withAdded, withPending, withRemoved, withReply, withoutPending, type DrawnOnRow } from "../layout/shared";

const rect = (id: string, x = 10): CourseMapObject => ({ id, anchor: "page", kind: "rectangle", x, y: 20, width: 30, height: 10, fillMode: "none" }) as CourseMapObject;
const row = (id: number, version: string, over: Partial<SharedPageObject> = {}): SharedPageObject => ({ id, object: rect(`o${id}`), scope: { courses: "all" }, paper: "A4-portrait", z: 0, version, ...over });
const xs = (rows: SharedPageObject[]) => rows.map((r) => [r.id, (r.object as { x: number }).x]);

describe("Layout mode's shared page objects: what the page shows (docs/course-layout.md §3 \"In Layout mode\", K6a)", () => {
  it("is the read's rows, in the read's order, without an overlay", () => {
    const read = [row(1, "10"), row(2, "11")];
    expect(sharedShown(read, NO_OVERLAY, "k")).toEqual(read);
  });

  it("a reply of this client wins over an older read, and loses to a newer one", () => {
    const mine = row(1, "20", { object: rect("o1", 77) });
    const overlay = withReply(NO_OVERLAY, mine);
    // A cached read of another map from before the write does not bring the old body back.
    expect(xs(sharedShown([row(1, "10")], overlay, "other"))).toEqual([[1, 77]]);
    expect(xs(sharedShown([row(1, "20", { object: rect("o1", 77) })], overlay, "k"))).toEqual([[1, 77]]);
    // Someone else wrote since: the read is the truth.
    expect(xs(sharedShown([row(1, "30", { object: rect("o1", 5) })], overlay, "k"))).toEqual([[1, 5]]);
  });

  it("a gesture's body shows until its reply; a refused one falls back; a reply never replaces a newer gesture's body", () => {
    const read = [row(1, "10")];
    let overlay = withPending(NO_OVERLAY, 1, rect("o1", 40), 1);
    // The row keeps the token the body was built on (the write's `since`).
    expect(sharedShown(read, overlay, "k")).toEqual([row(1, "10", { object: rect("o1", 40) })]);
    expect(xs(sharedShown(read, withoutPending(overlay, 1, 1), "k"))).toEqual([[1, 10]]);
    // A second gesture while the first is in flight: the first's reply (or refusal) leaves the second's body.
    overlay = withPending(overlay, 1, rect("o1", 50), 2);
    expect(xs(sharedShown(read, withoutPending(overlay, 1, 1), "k"))).toEqual([[1, 50]]);
    overlay = withReply(overlay, row(1, "11", { object: rect("o1", 40) }), 1);
    expect(sharedShown(read, overlay, "k")).toEqual([row(1, "11", { object: rect("o1", 50) })]);
    overlay = withReply(overlay, row(1, "12", { object: rect("o1", 50) }), 2);
    expect(sharedShown(read, overlay, "k")).toEqual([row(1, "12", { object: rect("o1", 50) })]);
  });

  it("a removed row is gone on every page, whatever a cached read holds", () => {
    const overlay = withRemoved(withReply(NO_OVERLAY, row(1, "20")), 1);
    expect(sharedShown([row(1, "10"), row(2, "11")], overlay, "other").map((r) => r.id)).toEqual([2]);
  });

  it("a row made on this page shows on it, by z, until the read has it; never on another page", () => {
    const made = row(9, "30", { z: 0 });
    const overlay = withAdded(NO_OVERLAY, made, "k", 1000);
    const read = [row(1, "10", { z: 0 }), row(2, "11", { z: 5 })];
    expect(sharedShown(read, overlay, "k").map((r) => r.id)).toEqual([1, 9, 2]);
    expect(sharedShown(read, overlay, "other").map((r) => r.id)).toEqual([1, 2]);
    // The read has it now, in the server's order.
    expect(sharedShown([made, ...read], overlay, "k").map((r) => r.id)).toEqual([9, 1, 2]);
    // A read from before the row was made does not have it yet; one taken after is believed: somebody deleted it.
    expect(sharedShown(read, overlay, "k", 1000).map((r) => r.id)).toEqual([1, 9, 2]);
    expect(sharedShown(read, overlay, "k", 1001).map((r) => r.id)).toEqual([1, 2]);
  });
});

describe("\"Drawn on n of m maps\" (docs/course-layout.md §3, research 11 §2 item 7)", () => {
  const paper = (p: string, orientation = "portrait") => ({ document: { paper: p, orientation, paperWidthMm: null, paperHeightMm: null } });
  const map = (seq: number, name: string, over: Partial<DrawnOnRow> = {}): DrawnOnRow => ({ seq, name, kind: "course", courseId: seq, class: null, resolved: paper("A4"), ...over });
  const rows: DrawnOnRow[] = [
    map(1, "Blå"),
    map(2, "Röd"),
    map(3, "Gul", { resolved: paper("A3") }),
    map(4, "Blå 2", { courseId: 1, resolved: paper("A4", "landscape") }),
    map(5, "Blå H21", { courseId: 1, class: { seq: 7 } }),
    map(6, "Alla", { kind: "all_controls", courseId: null }),
    map(7, "Utsättare 1", { kind: "setter", courseId: null }),
    map(8, "Blå utsättare", { kind: "setter", courseId: 1 }),
    map(9, "Grön", { resolved: null }),
  ];
  const names = (r: ReturnType<typeof drawnOn>) => r.skipped.map((s) => s.name);

  it("all courses: every course map counts, a class's map and a course's setter map never; another paper is skipped by name", () => {
    const r = drawnOn({ courses: "all" }, "A4-portrait", rows);
    expect([r.drawn, r.total]).toEqual([2, 5]);
    expect(r.skipped).toEqual([
      { seq: 3, name: "Gul", paper: { paper: "A3", orientation: "portrait", paperWidthMm: null, paperHeightMm: null } },
      { seq: 4, name: "Blå 2", paper: { paper: "A4", orientation: "landscape", paperWidthMm: null, paperHeightMm: null } },
      // A map with nothing to print on yet.
      { seq: 9, name: "Grön", paper: null },
    ]);
  });

  it("chosen courses, and the two flags", () => {
    expect(drawnOn({ courses: [1] }, "A4-portrait", rows)).toMatchObject({ drawn: 1, total: 2 });
    expect(names(drawnOn({ courses: [1] }, "A4-portrait", rows))).toEqual(["Blå 2"]);
    expect(drawnOn({ courses: [], allControls: true, setter: true }, "A4-portrait", rows)).toMatchObject({ drawn: 2, total: 2, skipped: [] });
    expect(drawnOn({ courses: [2], allControls: true }, "A3-portrait", rows)).toMatchObject({ drawn: 0, total: 2 });
    expect(drawnOn({ courses: [] }, "A4-portrait", rows)).toEqual({ drawn: 0, total: 0, skipped: [] });
  });
});
