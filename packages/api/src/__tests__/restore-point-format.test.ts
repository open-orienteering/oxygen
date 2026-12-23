/** Restore points without a database (docs/system/restore-points.md §2, §3). */
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { diffOf } from "../restore-points/diff.js";
import { digestOf, pack, PARTS, pointRow, unpack, type Part, type PointContent, type PointRow } from "../restore-points/format.js";
import { expired, KEEP_DAYS, MAX_POINTS } from "../restore-points/retention.js";

const content = (parts: Partial<Record<Part, PointRow[]>> = {}): PointContent => ({
  parts: Object.fromEntries(PARTS.map((part) => [part, parts[part] ?? []])) as Record<Part, PointRow[]>,
  event: { printQuality: "high" },
  map: { documentHash: null },
});

describe("a stored point", () => {
  const row = pointRow({ id: 12n, eventId: 3n, version: 9n, updatedAt: new Date(), createdAt: new Date(0), layout: null, xpos: 0.1 + 0.2, props: { b: [1n, null], a: undefined } });

  it("keeps numbers, times and nulls, and leaves out what each write stamps", () => {
    expect(row).toEqual({ id: "12", createdAt: "1970-01-01T00:00:00.000Z", layout: null, xpos: 0.30000000000000004, props: { b: ["1", null] } });
    expect(unpack(pack(content({ graphics: [row] })))).toEqual(content({ graphics: [row] }));
  });

  it("has a digest of its content alone", () => {
    const [a, b] = [{ id: "a", x: 1, y: 2 }, { id: "b" }];
    expect(digestOf(content({ controls: [a, b] }))).toBe(digestOf(content({ controls: [b, { y: 2, x: 1, id: "a" }] })));
    expect(digestOf(content({ controls: [a, b] }))).not.toBe(digestOf(content({ controls: [a] })));
  });

  it("is refused when its format is unknown, and has the parts it lacks as empty", () => {
    expect(() => unpack(gzipSync('{"format":2,"content":{}}'))).toThrow(/format 2/);
    expect(unpack(gzipSync('{"format":1,"content":{"parts":{},"event":{},"map":{"documentHash":null}}}')).parts.routes).toEqual([]);
  });
});

describe("diffOf", () => {
  it("tells what was made, changed and deleted since", () => {
    const diff = diffOf(content({ courses: [{ id: "a", name: "Long" }, { id: "b", name: "Short" }, { id: "c", name: "Same" }] }), content({ courses: [{ id: "a", name: "Longer" }, { id: "c", name: "Same" }, { id: "d", name: "New" }] }));
    expect(diff.parts.courses).toEqual({ made: [{ id: "d", name: "New" }], changed: [{ id: "a", name: "Long" }], gone: [{ id: "b", name: "Short" }] });
    expect([diff.empty, diff.event]).toEqual([false, false]);
    expect(diffOf(content(), content()).empty).toBe(true);
    // A class made or deleted since is not the point's business; its course is.
    const classes = (...rows: PointRow[]) => content({ classes: rows });
    expect(diffOf(classes({ id: "a", courseId: "x" }), classes({ id: "b", courseId: "x" })).empty).toBe(true);
    expect(diffOf(classes({ id: "a", courseId: "x" }), classes({ id: "a", courseId: "y" })).empty).toBe(false);
    expect(diffOf(content(), { ...content(), event: { printQuality: "draft" } })).toMatchObject({ event: true, empty: false });
  });

  it("sees no change in a column that is newer than the point", () => {
    expect(diffOf(content({ maps: [{ id: "a", name: "A" }] }), content({ maps: [{ id: "a", added: 1, name: "A" }] })).empty).toBe(true);
    const course = (...courseControls: object[]) => content({ courses: [{ id: "a", courseControls }] });
    expect(diffOf(course({ id: "1", position: 0 }), course({ id: "1", position: 0, added: 1 })).empty).toBe(true);
    expect(diffOf(course({ id: "1", position: 0 }), course({ id: "1", position: 1 })).empty).toBe(false);
    expect(diffOf(course({ id: "1" }), course({ id: "1" }, { id: "2" })).empty).toBe(false);
  });
});

describe("expired", () => {
  const now = new Date("2026-12-23T12:00:00Z");
  const point = (id: string, kind: string, hoursAgo: number) => ({ id, kind, createdAt: new Date(now.getTime() - hoursAgo * 3_600_000) });

  it("drops what is older than thirty days, but never the newest", () => {
    const old = KEEP_DAYS * 24 + 1;
    expect(expired([point("a", "manual", old + 5), point("b", "auto", old), point("c", "manual", 1)], now)).toEqual(["a", "b"]);
    expect(expired([point("a", "manual", old)], now)).toEqual([]);
  });

  it("makes room by an automatic one, then by the oldest", () => {
    const manual = Array.from({ length: MAX_POINTS - 1 }, (_, i) => point(`m${i}`, "manual", 100 - i));
    expect(expired([...manual, point("auto", "auto", 5), point("new", "manual", 0)], now)).toEqual(["auto"]);
    expect(expired([...manual, point("m", "restore", 5), point("new", "auto", 0)], now)).toEqual(["m0"]);
    expect(expired([...manual, point("m", "restore", 5), point("new", "auto", 0)], now, ["m0"])).toEqual(["m1"]);
    expect(expired(manual, now)).toEqual([]);
  });

  it("keeps where each session began, however many points it made", () => {
    const yesterday = point("yesterday", "auto", 30);
    const start = point("start", "auto", 5);
    let kept = [yesterday, start];
    for (let i = 1; i <= 60; i++) {
      kept.push(point(`p${i}`, "auto", 5 - i / 60));
      const gone = expired(kept, now);
      kept = kept.filter(({ id }) => !gone.includes(id));
    }
    expect(kept).toHaveLength(MAX_POINTS);
    expect(kept.map(({ id }) => id)).toEqual(expect.arrayContaining(["yesterday", "start", "p60"]));
  });
});
