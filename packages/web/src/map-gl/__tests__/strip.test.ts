import { describe, it, expect } from "vitest";
import { render } from "@oxygen/shared";
import { extrudePolyline, extrudeStrip, JOIN_SHARE_TOLERANCE, pointInRing, StripGeometry, strokeGeometry, strokeStrip, triangulateEvenOdd } from "../prepare";

const { makePath, PassStreamBuilder } = render;

/** Triangles of the S1 triangle list (x, y, ox, oy per vertex) scaled by a half width. */
function listTriangles(verts: number[], hw: number): number[] {
  const t: number[] = [];
  for (let i = 0; i < verts.length; i += 4) t.push(verts[i] + verts[i + 2] * hw, verts[i + 1] + verts[i + 3] * hw);
  return t;
}

/** Triangles of an indexed strip scaled by a half width. */
function stripTriangles(g: StripGeometry, hw: number): number[] {
  const t: number[] = [];
  for (const i of g.indices) t.push(g.verts[4 * i] + g.verts[4 * i + 2] * hw, g.verts[4 * i + 1] + g.verts[4 * i + 3] * hw);
  return t;
}

function covered(tri: number[], x: number, y: number): boolean {
  for (let i = 0; i < tri.length; i += 6) {
    const [ax, ay, bx, by, cx, cy] = [tri[i], tri[i + 1], tri[i + 2], tri[i + 3], tri[i + 4], tri[i + 5]];
    const d1 = (x - bx) * (ay - by) - (ax - bx) * (y - by);
    const d2 = (x - cx) * (by - cy) - (bx - cx) * (y - cy);
    const d3 = (x - ax) * (cy - ay) - (cx - ax) * (y - ay);
    const neg = d1 < 0 || d2 < 0 || d3 < 0;
    const pos = d1 > 0 || d2 > 0 || d3 > 0;
    if (!(neg && pos)) return true;
  }
  return false;
}

/**
 * Coverage of the strip equals coverage of the S1 triangle list at every
 * sample whose neighbourhood (± δ) is uniformly in or out of the S1 shape:
 * the two may only differ within δ of an edge.
 */
function expectSameCoverage(a: number[], b: number[], hw: number, delta: number): void {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < a.length; i += 2) {
    minX = Math.min(minX, a[i]); maxX = Math.max(maxX, a[i]);
    minY = Math.min(minY, a[i + 1]); maxY = Math.max(maxY, a[i + 1]);
  }
  minX -= hw; minY -= hw; maxX += hw; maxY += hw;
  const N = 70;
  let checked = 0;
  for (let iy = 0; iy <= N; iy++) {
    for (let ix = 0; ix <= N; ix++) {
      const x = minX + ((maxX - minX) * (ix + 0.37)) / N;
      const y = minY + ((maxY - minY) * (iy + 0.61)) / N;
      const ca = covered(a, x, y);
      let uniform = true;
      for (const [dx, dy] of [[delta, 0], [-delta, 0], [0, delta], [0, -delta], [delta, delta], [-delta, -delta], [delta, -delta], [-delta, delta]]) {
        if (covered(a, x + dx, y + dy) !== ca) { uniform = false; break; }
      }
      if (!uniform) continue;
      checked++;
      if (covered(b, x, y) !== ca) throw new Error(`coverage differs at (${x.toFixed(1)}, ${y.toFixed(1)}): S1 ${ca}`);
    }
  }
  expect(checked).toBeGreaterThan(N * N * 0.5);
}

/** A zigzag with shallow (flattened-curve-like) bends and one sharp corner. */
const zigzag = [0, 0, 400, 0, 800, 30, 1200, 90, 1400, 700, 1500, 0, 2400, 0];
const caps: render.StrokeCap[] = ["butt", "round", "square"];
const joins: render.StrokeJoin[] = ["miter", "round", "bevel"];

describe("extrudeStrip (indexed strokes, S1 §4.1)", () => {
  for (const cap of caps) {
    for (const join of joins) {
      for (const closed of [false, true]) {
        it(`covers what the S1 triangle list covers: cap ${cap}, join ${join}, ${closed ? "closed" : "open"}`, () => {
          const hw = 60;
          const old: number[] = [];
          extrudePolyline(zigzag, closed, cap, join, old);
          const strip = new StripGeometry();
          extrudeStrip(zigzag, closed, cap, join, hw, strip);
          for (const i of strip.indices) expect(i).toBeLessThan(strip.verts.length / 4);
          expect(strip.indices.length % 3).toBe(0);
          expectSameCoverage(listTriangles(old, hw), stripTriangles(strip, hw), hw, hw * (JOIN_SHARE_TOLERANCE + 0.02));
        });
      }
    }
  }

  it("a straight polyline is two vertices per point and two triangles per segment", () => {
    const pts = [0, 0, 100, 0, 200, 0, 300, 0, 400, 0];
    const g = new StripGeometry();
    extrudeStrip(pts, false, "butt", "round", 50, g);
    expect(g.verts.length / 4).toBe(2 * 5);
    expect(g.indices.length).toBe(6 * 4);
    // The S1 list needs six vertices per segment.
    const old: number[] = [];
    extrudePolyline(pts, false, "butt", "round", old);
    expect(old.length / 4).toBe(6 * 4);
  });

  it("shares the pair on a flattened arc but not at a real corner", () => {
    // 32-gon arc: 5.6° turns → round join within 1 % of the half width.
    const arc: number[] = [];
    for (let k = 0; k <= 16; k++) arc.push(10_000 * Math.cos((k * Math.PI) / 32), 10_000 * Math.sin((k * Math.PI) / 32));
    const g = new StripGeometry();
    extrudeStrip(arc, false, "butt", "round", 70, g);
    expect(g.verts.length / 4).toBe(2 * 17);
    const corner = new StripGeometry();
    extrudeStrip([0, 0, 1000, 0, 1000, 1000], false, "butt", "round", 70, corner);
    expect(corner.verts.length / 4).toBeGreaterThan(2 * 3);
  });

  it("keeps mitre offsets inside the 4× limit and falls back to a bevel past it", () => {
    const sharp = [0, 0, 1000, 0, 0, 50]; // ~177° turn
    const g = new StripGeometry();
    extrudeStrip(sharp, false, "butt", "miter", 30, g);
    for (let i = 0; i < g.verts.length; i += 4) expect(Math.hypot(g.verts[i + 2], g.verts[i + 3])).toBeLessThanOrEqual(4 + 1e-9);
    const right = new StripGeometry();
    extrudeStrip([0, 0, 1000, 0, 1000, 1000], false, "butt", "miter", 30, right);
    let maxOff = 0;
    for (let i = 0; i < right.verts.length; i += 4) maxOff = Math.max(maxOff, Math.hypot(right.verts[i + 2], right.verts[i + 3]));
    expect(maxOff).toBeCloseTo(Math.SQRT2, 9);
  });

  it("does not share a pair when the inner mitre would run past a short segment", () => {
    // A 90° mitre at a 10 µm segment with a 100 µm half width.
    const g = new StripGeometry();
    const pts = [0, 0, 1000, 0, 1000, 10, 2000, 10];
    extrudeStrip(pts, false, "butt", "miter", 100, g);
    expect(g.verts.length / 4).toBeGreaterThan(8);
    const old: number[] = [];
    extrudePolyline(pts, false, "butt", "miter", old);
    expectSameCoverage(listTriangles(old, 100), stripTriangles(g, 100), 100, 2);
  });

  it("a single point with a round cap is a dot; without one it is nothing", () => {
    const dot = new StripGeometry();
    extrudeStrip([5, 5], false, "round", "round", 10, dot);
    expect(dot.indices.length).toBeGreaterThan(0);
    const none = new StripGeometry();
    extrudeStrip([5, 5, 5, 5], false, "butt", "round", 10, none);
    expect(none.indices.length).toBe(0);
  });

  it("strokes each dash slice as its own strip with the pass's cap", () => {
    const b = new PassStreamBuilder();
    b.push({
      kind: "stroke", colour: 0, path: makePath([0, 0, 10_000, 0]), widthUm: 200, cap: "round", join: "round",
      slices: [{ seg0: 0, t0: 0, seg1: 0, t1: 0.3 }, { seg0: 0, t0: 0.5, seg1: 0, t1: 0.8 }],
    }, 0, 0);
    const pass = b.build().passes[0];
    if (pass.kind !== "stroke") throw new Error("expected stroke");
    const strip = strokeStrip(pass, 10) as StripGeometry;
    const old = strokeGeometry(pass, 10);
    expectSameCoverage(listTriangles(Array.from(old.verts), 100), stripTriangles(strip, 100), 100, 3);
    // Two dashes: two ribbons with two round caps each, nothing between them.
    expect(covered(stripTriangles(strip, 100), 4000, 0)).toBe(false);
    expect(covered(stripTriangles(strip, 100), 1500, 0)).toBe(true);
    expect(covered(stripTriangles(strip, 100), 6500, 0)).toBe(true);
  });

  it("stores ~3× fewer bytes than the S1 triangle list on a contour-like line", () => {
    const line: number[] = [];
    for (let k = 0; k < 200; k++) line.push(k * 100, Math.round(400 * Math.sin(k / 15)));
    const strip = new StripGeometry();
    extrudeStrip(line, false, "round", "round", 70, strip);
    const old: number[] = [];
    extrudePolyline(line, false, "round", "round", old);
    // GPU bytes: strip vertices 16 B each (indices live in the visible-set buffer); S1 20 B per list vertex.
    const ratio = (old.length / 4) * 20 / ((strip.verts.length / 4) * 16);
    expect(ratio).toBeGreaterThan(3);
  });
});

describe("triangulateEvenOdd", () => {
  const sq = (x: number, y: number, s: number) => [x, y, x + s, y, x + s, y + s, x, y + s];
  const area = (t: { positions: number[]; indices: number[] }) => {
    let s = 0;
    const p = t.positions;
    for (let i = 0; i < t.indices.length; i += 3) {
      const [a, b, c] = [2 * t.indices[i], 2 * t.indices[i + 1], 2 * t.indices[i + 2]];
      s += Math.abs((p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[c] - p[a]) * (p[b + 1] - p[a + 1])) / 2;
    }
    return s;
  };

  it("cuts holes regardless of ring order or winding", () => {
    const outer = sq(0, 0, 1000);
    const hole = sq(250, 250, 500).reverse();
    expect(area(triangulateEvenOdd([outer, hole]))).toBeCloseTo(750_000, 3);
    expect(area(triangulateEvenOdd([hole, outer]))).toBeCloseTo(750_000, 3);
  });

  it("fills a ring flagged as a hole that lies outside the outer ring (even-odd)", () => {
    expect(area(triangulateEvenOdd([sq(0, 0, 100), sq(500, 500, 100)]))).toBeCloseTo(20_000, 3);
  });

  it("handles nested islands: outer, hole, island in the hole", () => {
    expect(area(triangulateEvenOdd([sq(0, 0, 1000), sq(100, 100, 800), sq(300, 300, 400)]))).toBeCloseTo(1_000_000 - 640_000 + 160_000, 3);
  });

  it("returns nothing for degenerate rings", () => {
    expect(triangulateEvenOdd([[0, 0, 1, 1]]).indices.length).toBe(0);
  });

  // Issue #376: each ring holds the other's first point; the walk to a container went round for ever.
  it("ends on two non-convex rings that cross and on a ring given twice", () => {
    const a = [900, 500, 1000, 1000, 0, 1000, 200, 500, 0, 0, 1000, 0];
    const b = [800, 500, 700, 200, 1500, 200, 1300, 500, 1500, 800, 700, 800];
    for (const rings of [[a, b], [b, a]]) {
      const t = triangulateEvenOdd(rings);
      // The part of `a` left of `b` is drawn; the crossing itself is best effort.
      expect(area(t)).toBeGreaterThan(500_000);
      expect(Math.max(...t.indices)).toBeLessThan(t.positions.length / 2);
    }
    expect(() => triangulateEvenOdd([a, [...a]])).not.toThrow();
    // A third ring whose container walk passes the crossing pair.
    expect(() => triangulateEvenOdd([a, b, [820, 480, 880, 480, 850, 490, 880, 520, 820, 520]])).not.toThrow();
  });

  // P7: a white-out outside is [window ring, shape]; the shape crosses the window whenever it reaches the frame.
  describe("rings that cross a convex ring (P7)", () => {
    const covers = (t: { positions: number[]; indices: number[] }, x: number, y: number) => {
      const p = t.positions;
      const side = (ax: number, ay: number, bx: number, by: number) => (bx - ax) * (y - ay) - (by - ay) * (x - ax);
      for (let i = 0; i < t.indices.length; i += 3) {
        const [a, b, c] = [2 * t.indices[i], 2 * t.indices[i + 1], 2 * t.indices[i + 2]];
        const d1 = side(p[a], p[a + 1], p[b], p[b + 1]), d2 = side(p[b], p[b + 1], p[c], p[c + 1]), d3 = side(p[c], p[c + 1], p[a], p[a + 1]);
        if ((d1 > 0 && d2 > 0 && d3 > 0) || (d1 < 0 && d2 < 0 && d3 < 0)) return true;
      }
      return false;
    };
    const win = sq(0, 0, 100);

    it("cuts a shape whose first vertex lies outside, to the left (the whole frame went white)", () => {
      for (const rings of [[win, [-20, 20, 60, 20, 60, 60, -20, 60]], [[-20, 20, 60, 20, 60, 60, -20, 60], win]]) {
        const t = triangulateEvenOdd(rings);
        expect(area(t)).toBeCloseTo(10_000 - 2_400 + 800, 3);
        expect(covers(t, 40, 40)).toBe(false);
        expect(covers(t, 93, 81)).toBe(true);
        expect(covers(t, -9, 37)).toBe(true);
      }
    });

    it("cuts a shape crossing the bottom edge with its first vertex inside (the white slash)", () => {
      const t = triangulateEvenOdd([win, [20, 20, 60, 20, 60, -30, 20, -30]]);
      expect(area(t)).toBeCloseTo(10_000 - 800 + 1_200, 3);
      expect(covers(t, 40, 10)).toBe(false);
      expect(covers(t, 43, 57)).toBe(true);
      expect(covers(t, 43, -11)).toBe(true);
    });

    it("cuts a band beyond both sides whose every vertex lies outside", () => {
      const t = triangulateEvenOdd([win, [-20, 40, 120, 40, 120, 60, -20, 60]]);
      expect(area(t)).toBeCloseTo(10_000 - 2_000 + 800, 3);
      expect(covers(t, 50, 50)).toBe(false);
      expect(covers(t, -9, 47)).toBe(true);
      expect(covers(t, 47, 83)).toBe(true);
    });

    it("cuts a non-convex shape crossing a rotated window from a corner", () => {
      const r = 0.3, c = Math.cos(r), s = Math.sin(r);
      const rot = (q: number[]) => q.map((v, i) => (i % 2 ? q[i - 1] * s + v * c : v * c - q[i + 1] * s));
      const L = [-30, -30, 50, -30, 50, 10, 10, 10, 10, 50, -30, 50]; // an L over the corner (0, 0)
      const t = triangulateEvenOdd([rot(win), rot(L)]);
      // inside: the L ∩ square = [0,50]×[0,10] ∪ [0,10]×[10,50] = 500 + 400; the L's area 80² − 40² = 4 800.
      expect(area(t)).toBeCloseTo(10_000 - 900 + (4_800 - 900), 2);
      const at = (x: number, y: number): [number, number] => [x * c - y * s, x * s + y * c];
      expect(covers(t, ...at(30, 5))).toBe(false);
      expect(covers(t, ...at(5, 30))).toBe(false);
      expect(covers(t, ...at(31, 27))).toBe(true);
      expect(covers(t, ...at(-11, -7))).toBe(true);
    });

    it("keeps a hole that touches the outer's edge", () => {
      const t = triangulateEvenOdd([win, [0, 20, 60, 20, 60, 60, 0, 60]]);
      expect(area(t)).toBeCloseTo(7_600, 3);
      expect(covers(t, 30, 40)).toBe(false);
    });

    it("cancels the window when the shape covers it whole", () => {
      const t = triangulateEvenOdd([win, sq(-10, -10, 120)]);
      expect(area(t)).toBeCloseTo(120 * 120 - 10_000, 3);
      expect(covers(t, 47, 53)).toBe(false);
      expect(covers(t, -5, 53)).toBe(true);
    });

    /** Grid samples away from every ring edge where the triangles disagree with the rings' even-odd parity. */
    const parityMismatches = (rings: number[][], t: { positions: number[]; indices: number[] }) => {
      const p = t.positions;
      const tri = (x: number, y: number) => {
        const side = (ax: number, ay: number, bx: number, by: number) => (bx - ax) * (y - ay) - (by - ay) * (x - ax);
        for (let i = 0; i < t.indices.length; i += 3) {
          const [a, b, c] = [2 * t.indices[i], 2 * t.indices[i + 1], 2 * t.indices[i + 2]];
          const d1 = side(p[a], p[a + 1], p[b], p[b + 1]), d2 = side(p[b], p[b + 1], p[c], p[c + 1]), d3 = side(p[c], p[c + 1], p[a], p[a + 1]);
          if ((d1 >= -1e-6 && d2 >= -1e-6 && d3 >= -1e-6) || (d1 <= 1e-6 && d2 <= 1e-6 && d3 <= 1e-6)) return true;
        }
        return false;
      };
      const nearEdge = (x: number, y: number) => rings.some((r) => {
        const n = r.length / 2;
        for (let k = 0, l = n - 1; k < n; l = k++) {
          const ax = r[2 * l], ay = r[2 * l + 1], ex = r[2 * k] - ax, ey = r[2 * k + 1] - ay;
          const u = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1)));
          if (Math.hypot(ax + u * ex - x, ay + u * ey - y) < 0.7) return true;
        }
        return false;
      });
      let bad = 0;
      for (let x = -65; x <= 165; x += 1.37) for (let y = -65; y <= 165; y += 1.31) {
        if (nearEdge(x, y)) continue;
        let par = false;
        for (const r of rings) if (pointInRing(r, x, y)) par = !par;
        if (tri(x, y) !== par) bad++;
      }
      return bad;
    };
    const shift = (q: number[], dx: number, dy: number) => q.map((v, i) => (i % 2 ? v + dy : v + dx));
    const turn = (q: number[], r: number) => q.map((v, i) => (i % 2 ? q[i - 1] * Math.sin(r) + v * Math.cos(r) : v * Math.cos(r) - q[i + 1] * Math.sin(r)));
    // A U whose two arms reach into the window across its left edge, the base outside: two pieces inside.
    const U = [-20, 20, 60, 20, 60, 30, -10, 30, -10, 50, 60, 50, 60, 60, -20, 60];
    const E = [-20, 10, 60, 10, 60, 20, -10, 20, -10, 40, 60, 40, 60, 50, -10, 50, -10, 70, 60, 70, 60, 80, -20, 80];

    it("cuts a shape whose part inside is disconnected, at any offset and turn (parity oracle)", () => {
      for (const shape of [U, E]) {
        for (const [dx, dy, r] of [[0, 0, 0], [0.123, 0.457, 0], [0.71, 0.29, 0], [0, 0, 0.3], [0.123, 0.457, 0.3], [0, 0, 0.01], [0, 0, 1.2]]) {
          const rings = [turn(shift(win, dx, dy), r), turn(shift(shape, dx, dy), r)];
          expect(parityMismatches(rings, triangulateEvenOdd(rings)), `${shape === U ? "U" : "E"} ${dx},${dy},${r}`).toBe(0);
          expect(parityMismatches([rings[1], rings[0]], triangulateEvenOdd([rings[1], rings[0]]))).toBe(0);
        }
      }
    });

    it("keeps parity when two nested rings each cover the window and touch it", () => {
      const a1 = [0, 0, 120, -10, 130, 120, 60, 105, -10, 110], a2 = [0, 0, 150, -30, 160, 150, 70, 130, -30, 140]; // non-convex: the window clips both
      const rings = [win, a1, a2];
      const t = triangulateEvenOdd(rings);
      expect(parityMismatches(rings, t)).toBe(0);
      expect(covers(t, 47, 53)).toBe(true);
    });

    it("fills a shape wholly outside the window", () => {
      expect(area(triangulateEvenOdd([win, sq(200, 200, 50)]))).toBeCloseTo(12_500, 3);
    });
  });
});
