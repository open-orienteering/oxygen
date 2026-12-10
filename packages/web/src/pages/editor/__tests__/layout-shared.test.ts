import { describe, expect, it } from "vitest";
import type { CourseMapObject, SharedPageObject } from "@oxygen/shared";
import { NO_OVERLAY, canShare, drawnOn, firstShareScope, leavesNoMap, movableToPaper, sharedListed, sharedShown, withAllCourses, withCourse, withMapKind, withAdded, withOffCourses, withPending, withRemoved, withReply, withoutPending, type DrawnOnRow } from "../layout/shared";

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

describe("a scope change of this client's own takes the row off the page at once (K6b)", () => {
  const row = (id: number, version: string, courses: "all" | number[]) => ({ id, version, z: 0, paper: "A4-portrait", scope: { courses }, object: { id: `o${id}`, anchor: "page", kind: "rectangle", x: 0, y: 0, width: 1, height: 1, fillMode: "none" } }) as never;
  it("the reply names another course only: not shown on this map, still shown on that one", () => {
    const read = [row(1, "10", "all")];
    const overlay = withReply(NO_OVERLAY, row(1, "11", [2]));
    expect(sharedShown(read, overlay, "k", 0, { kind: "course", courseId: 1 })).toEqual([]);
    expect(sharedShown(read, overlay, "k", 0, { kind: "course", courseId: 2 })).toHaveLength(1);
    expect(sharedShown(read, overlay, "k", 0)).toHaveLength(1);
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

describe("Drawn with: a page object's scope from the panel's boxes (docs/course-layout.md §3, Q6)", () => {
  const paper = (p: string) => ({ document: { paper: p, orientation: "portrait", paperWidthMm: null, paperHeightMm: null } });
  const course = { kind: "course", courseId: 1 };
  const allControls = { kind: "all_controls", courseId: null };
  const setter = { kind: "setter", courseId: null };

  it("a class's map and a setter map of one course share nothing; the others can", () => {
    expect([course, allControls, setter].map(canShare)).toEqual([true, true, true]);
    expect(canShare({ kind: "course", courseId: 1, classId: 7 })).toBe(false);
    expect(canShare({ kind: "setter", courseId: 1 })).toBe(false);
  });

  it("the first share is every course, and the map's own kind when it is not a course's", () => {
    expect(firstShareScope(course)).toEqual({ courses: "all" });
    expect(firstShareScope(allControls)).toEqual({ courses: "all", allControls: true });
    expect(firstShareScope(setter)).toEqual({ courses: "all", setter: true });
  });

  it("All courses off starts the list from the map's own course; a course box toggles; the two map kinds are flags of their own", () => {
    expect(withAllCourses({ courses: "all", setter: true }, false, course)).toEqual({ courses: [1], setter: true });
    expect(withAllCourses({ courses: "all", allControls: true }, false, allControls)).toEqual({ courses: [], allControls: true });
    expect(withAllCourses({ courses: [1, 2] }, true, course)).toEqual({ courses: "all" });
    expect(withCourse({ courses: [1] }, 2)).toEqual({ courses: [1, 2] });
    expect(withCourse({ courses: [1, 2], allControls: true }, 1)).toEqual({ courses: [2], allControls: true });
    expect(withCourse({ courses: "all" }, 1)).toEqual({ courses: "all" });
    expect(withMapKind({ courses: [1] }, "allControls", true)).toEqual({ courses: [1], allControls: true });
    expect(withMapKind({ courses: [1], allControls: true, setter: true }, "allControls", false)).toEqual({ courses: [1], setter: true });
    expect(withMapKind({ courses: "all" }, "setter", true)).toEqual({ courses: "all", setter: true });
  });

  it("a scope that no map on the object's paper is in leaves it on no map", () => {
    const rows: DrawnOnRow[] = [
      { seq: 1, name: "Blå", kind: "course", courseId: 1, class: null, resolved: paper("A4") },
      { seq: 2, name: "Gul", kind: "course", courseId: 2, class: null, resolved: paper("A3") },
      { seq: 3, name: "Alla", kind: "all_controls", courseId: null, class: null, resolved: paper("A4") },
    ];
    expect(leavesNoMap({ courses: [1] }, "A4-portrait", rows)).toBe(false);
    expect(leavesNoMap({ courses: [] }, "A4-portrait", rows)).toBe(true);
    // Named, but on another paper: drawn nowhere.
    expect(leavesNoMap({ courses: [2] }, "A4-portrait", rows)).toBe(true);
    expect(leavesNoMap({ courses: [], allControls: true }, "A4-portrait", rows)).toBe(false);
    expect(leavesNoMap({ courses: [], setter: true }, "A4-portrait", rows)).toBe(true);
  });
});


describe("shared objects and the page's paper (docs/course-layout.md §3 \"Left on another paper\", K7c)", () => {
  const land = "A4-landscape";

  it("the page shows only the rows on its paper: after a paper change the old paper's rows leave at once", () => {
    const read = [row(1, "10"), row(2, "11", { paper: land })];
    expect(sharedShown(read, NO_OVERLAY, "k", 0, undefined, "A4-portrait").map((r) => r.id)).toEqual([1]);
    expect(sharedShown(read, NO_OVERLAY, "k", 0, undefined, land).map((r) => r.id)).toEqual([2]);
    // Without a paper (no snapshot yet) the read is shown as it is.
    expect(sharedShown(read, NO_OVERLAY, "k").map((r) => r.id)).toEqual([1, 2]);
  });

  it("a moved row shows on the page it was moved to until the read has it, and leaves at once when the move is undone", () => {
    const moved = row(5, "30", { paper: land, z: 2 });
    let overlay = withAdded(NO_OVERLAY, moved, "k", 1000);
    const read = [row(1, "10", { paper: land, z: 1 }), row(2, "11", { paper: land, z: 3 })];
    expect(sharedShown(read, overlay, "k", 500, undefined, land).map((r) => r.id)).toEqual([1, 5, 2]);
    // Undone: the reply has it on the old paper again, whether the read still has the moved row or not.
    overlay = withReply(overlay, row(5, "31", { z: 2 }));
    expect(sharedShown(read, overlay, "k", 500, undefined, land).map((r) => r.id)).toEqual([1, 2]);
    expect(sharedShown([...read, moved], overlay, "k", 1500, undefined, land).map((r) => r.id)).toEqual([1, 2]);
    // Moved again (the redo).
    overlay = withAdded(overlay, row(5, "32", { paper: land, z: 2 }), "k", 2000);
    expect(sharedShown(read, overlay, "k", 1500, undefined, land).map((r) => r.id)).toEqual([1, 5, 2]);
  });

  it("the event's rows as this client last wrote them: a newer reply replaces the list's row, a removed one is gone", () => {
    const list = [row(1, "10"), row(2, "11"), row(3, "12")];
    const overlay = withRemoved(withReply(withReply(NO_OVERLAY, row(1, "20", { paper: land })), row(2, "5", { paper: land })), 3);
    expect(sharedListed(list, overlay).map((r) => [r.id, r.paper])).toEqual([[1, land], [2, "A4-portrait"]]);
  });

  describe("which objects Move to this paper offers", () => {
    const paper = (p: string, orientation = "portrait") => ({ document: { paper: p, orientation, paperWidthMm: null, paperHeightMm: null } });
    const map = (seq: number, over: Partial<DrawnOnRow> = {}): DrawnOnRow => ({ seq, name: `m${seq}`, kind: "course", courseId: seq, class: null, resolved: paper("A4"), ...over });
    const shown = { seq: 1, map: { kind: "course", courseId: 1, classId: null }, paper: land };
    const ids = (rows: SharedPageObject[]) => rows.map((r) => r.id);

    it("an object the shown map's scope names, on a paper where no map draws it; the shown map counts at the page's paper, not the list's", () => {
      const objects = [
        row(1, "10", { scope: { courses: [1] } }),
        row(2, "11", { scope: { courses: [2] } }),
        row(3, "12", { scope: { courses: [1] }, paper: land }),
      ];
      // The list still has the shown map on the old paper (its paper change is not read back yet).
      const rows = [map(1), map(2, { resolved: paper("A3") })];
      expect(ids(movableToPaper(objects, shown, rows))).toEqual([1]);
    });

    it("not while another map in its scope is still on the old paper; a class's map, a course's setter map and a map without a layout never hold it", () => {
      const all = [row(1, "10"), row(2, "11", { scope: { courses: [1] } })];
      expect(ids(movableToPaper(all, shown, [map(1), map(2)]))).toEqual([2]);
      expect(ids(movableToPaper(all, shown, [map(1), map(2, { resolved: paper("A4", "landscape") })]))).toEqual([1, 2]);
      const never = [map(1), map(5, { courseId: 1, class: { seq: 7 } }), map(8, { kind: "setter", courseId: 1 }), map(9, { resolved: null })];
      expect(ids(movableToPaper(all, shown, never))).toEqual([1, 2]);
      // A second layout of the same course on the old paper still draws it.
      expect(ids(movableToPaper(all, shown, [map(1), map(4, { courseId: 1 })]))).toEqual([]);
    });

    it("a map that never draws shared objects is offered nothing", () => {
      expect(movableToPaper([row(1, "10")], { seq: 8, map: { kind: "setter", courseId: 1, classId: null }, paper: land }, [map(8, { kind: "setter", courseId: 1 })])).toEqual([]);
    });
  });
});

describe("rows a load onto all courses took off the courses (docs/course-layout.md §3 \"In Layout mode\", K9b)", () => {
  const course = { kind: "course", courseId: 1 };
  const allControls = { kind: "all_controls", courseId: null };
  const kept = (version: string, courses: "all" | number[] = "all") => row(1, version, { scope: { courses, allControls: true } });

  it("leaves a course's map at once and stays on All controls, whatever a read from before the load holds", () => {
    const overlay = withOffCourses(NO_OVERLAY, [{ id: 1, version: "10" }]);
    const read = [kept("10"), row(2, "11")];
    expect(sharedShown(read, overlay, "k", 0, course).map((r) => r.id)).toEqual([2]);
    expect(sharedShown(read, overlay, "k", 0, allControls).map((r) => r.id)).toEqual([1]);
    // The list reads it the same way: the row names no course any more.
    expect(sharedListed(read, overlay).find((r) => r.id === 1)!.scope).toEqual({ courses: [], allControls: true });
    expect(sharedListed(read, overlay).find((r) => r.id === 2)!.scope).toEqual({ courses: "all" });
  });

  it("a row only the courses drew is on no page (the server deleted it; the read will say so)", () => {
    const overlay = withOffCourses(NO_OVERLAY, [{ id: 1, version: "10" }]);
    const read = [row(1, "10")];
    expect(sharedShown(read, overlay, "k", 0, course)).toEqual([]);
    expect(sharedShown(read, overlay, "k", 0, allControls)).toEqual([]);
  });

  it("a newer read is believed: the row as the server left it, or somebody's change since", () => {
    const overlay = withOffCourses(NO_OVERLAY, [{ id: 1, version: "10" }]);
    expect(sharedShown([kept("12", [])], overlay, "k", 0, course)).toEqual([]);
    expect(sharedShown([kept("13", "all")], overlay, "k", 0, course).map((r) => r.id)).toEqual([1]);
  });

  it("this client's own later write of the row wins", () => {
    const overlay = withReply(withOffCourses(NO_OVERLAY, [{ id: 1, version: "10" }]), kept("14", [1]));
    expect(sharedShown([kept("10")], overlay, "k", 0, course).map((r) => r.id)).toEqual([1]);
  });

  it("an older reply of this client is read off the courses too", () => {
    const overlay = withOffCourses(withReply(NO_OVERLAY, kept("10")), [{ id: 1, version: "10" }]);
    expect(sharedShown([kept("9")], overlay, "k", 0, course)).toEqual([]);
    expect(sharedShown([kept("9")], overlay, "k", 0, allControls).map((r) => r.id)).toEqual([1]);
  });

  it("a row this client made on the page and no read has yet leaves the course's map too", () => {
    const made = withAdded(NO_OVERLAY, row(5, "20"), "k", 100);
    expect(sharedShown([], made, "k", 50, course).map((r) => r.id)).toEqual([5]);
    expect(sharedShown([], withOffCourses(made, [{ id: 5, version: "20" }]), "k", 50, course)).toEqual([]);
  });

  it("the later load's token stands for a row named twice", () => {
    const overlay = withOffCourses(withOffCourses(NO_OVERLAY, [{ id: 1, version: "10" }]), [{ id: 1, version: "15" }]);
    expect(sharedShown([kept("13", "all")], overlay, "k", 0, course)).toEqual([]);
  });
});
