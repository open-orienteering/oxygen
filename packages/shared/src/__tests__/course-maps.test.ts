import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  courseMapLayoutInputSchema,
  courseMapLayoutSchema,
  courseMapSchema,
  pageObjectScopeSchemaOf,
  paperKeyOf,
  paperKeySchema,
  setterSheetPropsSchema,
  templateAutoKey,
  courseMapObjectPageBounds,
  courseMapObjectSchema,
  clipLine,
  defaultMapAppearance,
  defaultMapFrame,
  eventOverprintOf,
  eventOverprintSchema,
  legacySizesOf,
  normaliseEventOverprint,
  expandMapText,
  getPaperDimensions,
  isWhiteoutObject,
  mapToPage,
  mapWindowForFrame,
  pageToMap,
  pointInWindow,
  validateCourseMap,
  subtractLegGaps,
  windowBoundingBox,
  windowRotationDeg,
  type CourseMapDocument,
  type CourseMapObject,
  type MapWindow,
} from "../course-maps/index.js";

const document: CourseMapDocument = {
  paper: "A4",
  orientation: "portrait",
  printScale: 7500,
  printMarginMm: 3,
  mapFrame: { x: 8, y: 8, width: 194, height: 281 },
  description: { visible: true, x: 150, y: 12, cellSizeMm: 6 },
  appearance: {
    purple: "#c026d3",
    circleRadiusMm: 2.5,
    lineWidthMm: 0.35,
    numberHeightMm: 3.5,
  },
  objects: [],
};

describe("course map schemas and geometry", () => {
  it("validates a complete document and rejects invalid dimensions", () => {
    expect(courseMapSchema.parse(document)).toEqual(document);
    expect(() =>
      courseMapSchema.parse({
        ...document,
        printScale: 0,
      }),
    ).toThrow();
  });

  it("parses whiteoutInverted and treats it as a white-out", () => {
    const inverted = courseMapObjectSchema.parse({
      id: "inv",
      kind: "path",
      anchor: "page",
      points: [
        { x: 10, y: 10 },
        { x: 50, y: 10 },
        { x: 30, y: 40 },
      ],
      fillMode: "whiteoutInverted",
      closed: true,
    });
    expect(inverted).toMatchObject({
      kind: "path",
      fillMode: "whiteoutInverted",
    });
    expect(isWhiteoutObject(inverted as CourseMapObject)).toBe(true);
  });

  it("normalizes legacy whiteout kinds into fillMode whiteout", () => {
    expect(
      courseMapObjectSchema.parse({
        id: "w",
        kind: "whiteoutRect",
        anchor: "page",
        x: 1,
        y: 2,
        width: 10,
        height: 5,
      }),
    ).toMatchObject({
      kind: "rectangle",
      fillMode: "whiteout",
      x: 1,
      y: 2,
      width: 10,
      height: 5,
    });
    expect(
      courseMapObjectSchema.parse({
        id: "p",
        kind: "whiteoutPolygon",
        anchor: "page",
        points: [
          { x: 0, y: 0 },
          { x: 1, y: 0 },
          { x: 0, y: 1 },
        ],
      }),
    ).toMatchObject({
      kind: "path",
      fillMode: "whiteout",
      closed: true,
    });
  });

  it("parses paths with relative handles and defaults old payloads to open", () => {
    const parsed = courseMapObjectSchema.parse({
      id: "curve",
      kind: "path",
      anchor: "page",
      points: [
        { x: 1, y: 2, hOut: { x: 3, y: 4 } },
        { x: 10, y: 12, hIn: { x: -2, y: 1 } },
      ],
      stroke: "#123456",
      strokeWidthMm: 0.5,
    });
    expect(parsed).toMatchObject({ kind: "path", closed: false, fillMode: "none" });
    if (parsed.kind !== "path") throw new Error("Expected a path");
    expect(parsed.points[0]).toEqual({
      x: 1,
      y: 2,
      hOut: { x: 3, y: 4 },
    });
  });

  it("resolves paper dimensions and default margins", () => {
    expect(getPaperDimensions("A4", "portrait")).toEqual({
      width: 210,
      height: 297,
    });
    expect(getPaperDimensions("A3", "landscape")).toEqual({
      width: 420,
      height: 297,
    });
    expect(defaultMapFrame({ width: 210, height: 297 }, 8)).toEqual({
      x: 8,
      y: 8,
      width: 194,
      height: 281,
    });
  });

  it("keeps print scale separate from editor zoom", () => {
    const window = mapWindowForFrame(
      document.mapFrame,
      { x: 50, y: 40 },
      15_000,
      7_500,
    );
    expect(window).toEqual({
      minX: 1.5,
      minY: -30.25,
      width: 97,
      height: 140.5,
    });
    expect(mapToPage({ x: 50, y: 40 }, document.mapFrame, window)).toEqual({
      x: 105,
      y: 148.5,
    });
  });

  it("clips legs around controls and subtracts fractional gaps", () => {
    expect(
      clipLine(
        { x: 0, y: 0 },
        { x: 20, y: 0 },
        [{ x: 10, y: 0 }],
        2,
      ),
    ).toEqual([
      { x1: 0, y1: 0, x2: 8, y2: 0 },
      { x1: 12, y1: 0, x2: 20, y2: 0 },
    ]);
    expect(
      subtractLegGaps(
        [
          { x: 0, y: 0 },
          { x: 20, y: 0 },
        ],
        [{ from: 0.25, to: 0.75 }],
      ),
    ).toEqual([
      [
        { x: 0, y: 0 },
        { x: 5, y: 0 },
      ],
      [
        { x: 15, y: 0 },
        { x: 20, y: 0 },
      ],
    ]);
  });

  it("parses the optional dash style and rejects unknown values", () => {
    const line = {
      id: "l",
      kind: "line",
      anchor: "page",
      x1: 0,
      y1: 0,
      x2: 1,
      y2: 1,
      stroke: "#000000",
      strokeWidthMm: 0.35,
    };
    expect(courseMapObjectSchema.parse({ ...line, dash: "dashed" })).toMatchObject({
      dash: "dashed",
    });
    expect(courseMapObjectSchema.parse(line)).not.toHaveProperty("dash");
    expect(() =>
      courseMapObjectSchema.parse({ ...line, dash: "wavy" }),
    ).toThrow();
  });

  it("parses image objects through the schema", () => {
    const parsed = courseMapObjectSchema.parse({
      id: "img",
      kind: "image",
      anchor: "page",
      graphicId: 3,
      x: 12,
      y: 34,
      width: 20,
      height: 10,
    });
    expect(parsed).toMatchObject({ kind: "image", graphicId: 3 });
  });
});

describe("course map validation and placeholders", () => {
  it("expands known placeholders and preserves unknown ones", () => {
    expect(
      expandMapText("{event} / {course} {variant} {unknown}", {
        event: "Night",
        course: "Long",
        variant: "AC",
      }),
    ).toBe("Night / Long AC {unknown}");
  });

  it("reports controls and layout objects outside printable bounds", () => {
    const result = validateCourseMap({
      document: {
        ...document,
        description: { ...document.description, x: 200 },
        objects: [
          {
            id: "bad",
            kind: "rectangle",
            anchor: "page",
            x: 205,
            y: 10,
            width: 20,
            height: 10,
            stroke: "#000000",
            strokeWidthMm: 0.3,
            fillMode: "none",
          },
        ],
      },
      mapScale: 7500,
      window: { minX: 0, minY: 0, width: 100, height: 100 },
      variants: [
        {
          key: "",
          controls: [
            { id: "31", code: "31", x: 50, y: 50 },
            { id: "32", code: "32", x: 150, y: 50 },
          ],
        },
      ],
    });
    expect(result.valid).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining([
        "control_outside_frame",
        "description_outside_page",
        "object_outside_page",
      ]),
    );
  });

  it("rejects objects inside the paper edge but outside the print margin", () => {
    const result = validateCourseMap({
      document: {
        ...document,
        objects: [
          {
            id: "margin",
            kind: "rectangle",
            anchor: "page",
            x: 1,
            y: 20,
            width: 20,
            height: 10,
            stroke: "#000000",
            strokeWidthMm: 0.3,
            fillMode: "none",
          },
        ],
      },
      mapScale: 7500,
      window: { minX: 0, minY: 0, width: 100, height: 100 },
      variants: [],
    });
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        code: "object_outside_page",
        objectId: "margin",
      }),
    );
  });

  it("refuses a map-anchored object: F12 moved them into course objects (course-layer.md §3.6)", () => {
    const whiteout = { id: "terrain-whiteout", kind: "rectangle", x: -500, y: -500, width: 20, height: 10, fillMode: "whiteout" };
    expect(courseMapObjectSchema.safeParse({ ...whiteout, anchor: "map" }).success).toBe(false);
    expect(courseMapObjectSchema.safeParse({ ...whiteout, anchor: "page" }).success).toBe(true);
    // A legacy kind still normalises onto the page anchor.
    expect(courseMapObjectSchema.parse({ id: "w", anchor: "page", kind: "whiteoutRect", x: 0, y: 0, width: 1, height: 1 })).toMatchObject({ kind: "rectangle", fillMode: "whiteout" });
  });

  it("includes path vertices and handle control points in page bounds", () => {
    expect(
      courseMapObjectPageBounds(
        {
          id: "bounded",
          kind: "path",
          anchor: "page",
          points: [
            { x: 10, y: 10, hOut: { x: -5, y: 20 } },
            { x: 30, y: 20, hIn: { x: 15, y: -5 } },
          ],
          stroke: "#000000",
          strokeWidthMm: 0.3,
          fillMode: "none",
          closed: false,
        },
      ),
    ).toEqual({ x: 5, y: 10, width: 40, height: 20 });
  });

  it("accepts controls covered across several maps of a fork family", () => {
    const result = validateCourseMap({
      document,
      mapScale: 7500,
      windows: [
        { minX: 0, minY: 0, width: 100, height: 100 },
        { minX: 100, minY: 0, width: 100, height: 100 },
      ],
      variants: [
        {
          key: "A",
          controls: [
            { id: "31", code: "31", x: 50, y: 50 },
            { id: "32", code: "32", x: 150, y: 50 },
          ],
        },
      ],
    });
    expect(result).toEqual({ valid: true, issues: [] });
  });

  it("reports image objects outside the printable margin", () => {
    const result = validateCourseMap({
      document: {
        ...document,
        objects: [
          {
            id: "logo",
            kind: "image",
            anchor: "page",
            graphicId: 7,
            x: 195,
            y: 280,
            width: 30,
            height: 30,
          },
        ],
      },
      mapScale: 7500,
      variants: [],
    });
    expect(result.valid).toBe(false);
    expect(result.issues).toEqual([
      expect.objectContaining({ code: "object_outside_page", objectId: "logo" }),
    ]);
  });
});

describe("layout objects: opacity, blend, rotation, flip (J4)", () => {
  const text = { id: "t", anchor: "page", kind: "text", x: 100, y: 292, text: "Hello", fontSizeMm: 3, color: "#000000" } as const;
  const rect = { id: "r", anchor: "page", kind: "rectangle", x: 100, y: 280, width: 40, height: 10, fillMode: "solid", fill: "#ffffff" } as const;
  const image = { id: "i", anchor: "page", kind: "image", graphicId: 7, x: 100, y: 280, width: 40, height: 10 } as const;
  const line = { id: "l", anchor: "page", kind: "line", x1: 10, y1: 10, x2: 20, y2: 20, stroke: "#000000", strokeWidthMm: 0.3 } as const;
  const path = { id: "p", anchor: "page", kind: "path", points: [{ x: 10, y: 10 }, { x: 20, y: 20 }], closed: false, fillMode: "none" } as const;
  const ok = (o: unknown) => courseMapObjectSchema.safeParse(o).success;

  it("takes opacity and blend on every kind, rotation on text, rectangle and image, flips on image", () => {
    for (const o of [text, rect, image, line, path]) {
      expect(ok({ ...o, opacity: 0.5, blend: "multiply" }), o.kind).toBe(true);
      expect(ok({ ...o, opacity: 0 }), o.kind).toBe(true);
      expect(ok({ ...o, opacity: 1.01 }), o.kind).toBe(false);
      expect(ok({ ...o, opacity: -0.01 }), o.kind).toBe(false);
      expect(ok({ ...o, blend: "screen" }), o.kind).toBe(false);
    }
    for (const o of [text, rect, image]) {
      expect(ok({ ...o, rotationDeg: -360 }), o.kind).toBe(true);
      expect(ok({ ...o, rotationDeg: 361 }), o.kind).toBe(false);
    }
    expect(courseMapObjectSchema.parse({ ...image, flipH: true, flipV: false })).toMatchObject({ flipH: true, flipV: false });
    // Lines and paths store no angle: an unknown key is stripped, as before.
    expect(courseMapObjectSchema.parse({ ...line, rotationDeg: 30 })).not.toHaveProperty("rotationDeg");
  });

  it("objects without the fields parse to the same value as before", () => {
    for (const o of [text, rect, image, line, path]) {
      const parsed = courseMapObjectSchema.parse(o);
      for (const k of ["opacity", "blend", "rotationDeg", "flipH", "flipV"]) expect(parsed, `${o.kind} ${k}`).not.toHaveProperty(k);
    }
  });

  it("validation reads the rotated extent: a box that fits unrotated and leaves the margin turned 90° is reported", () => {
    const check = (objects: CourseMapObject[]) => validateCourseMap({ document: { ...document, objects }, mapScale: 7500, variants: [] }).issues.map((i) => i.objectId);
    expect(check([rect, image, text])).toEqual([]);
    // About the box centre (120, 285): 115..125 × 265..305, past the 294 mm margin.
    expect(check([{ ...rect, rotationDeg: 90 }])).toEqual(["r"]);
    expect(check([{ ...image, rotationDeg: 90 }])).toEqual(["i"]);
    // A text about its anchor (100, 292): the box swings down past the margin.
    expect(check([{ ...text, rotationDeg: 90 }])).toEqual(["t"]);
    // The stored box the editor hit-tests stays the unrotated one.
    expect(courseMapObjectPageBounds({ ...rect, rotationDeg: 90 })).toEqual({ x: 100, y: 280, width: 40, height: 10 });
  });
});

describe("rotated map windows", () => {
  const frame = document.mapFrame;

  it("stores rotation only when meaningful and keeps the centre fixed", () => {
    const flat = mapWindowForFrame(frame, { x: 50, y: 40 }, 15_000, 7_500);
    expect(flat.rotationDeg).toBeUndefined();
    expect(windowRotationDeg({ ...flat, rotationDeg: 0.01 })).toBe(0);

    const rotated = mapWindowForFrame(frame, { x: 50, y: 40 }, 15_000, 7_500, -12);
    expect(windowRotationDeg(rotated)).toBe(-12);
    expect(mapToPage({ x: 50, y: 40 }, frame, rotated)).toEqual({
      x: 105,
      y: 148.5,
    });
  });

  it("round-trips page and map coordinates through a rotated window", () => {
    const window = mapWindowForFrame(frame, { x: 50, y: 40 }, 15_000, 7_500, -30);
    const page = mapToPage({ x: 63, y: 51 }, frame, window);
    const back = pageToMap(page, frame, window);
    expect(back.x).toBeCloseTo(63, 8);
    expect(back.y).toBeCloseTo(51, 8);
  });

  it("computes the axis-aligned bounding box of a rotated window", () => {
    const window: MapWindow = {
      minX: 0,
      minY: 0,
      width: 100,
      height: 40,
      rotationDeg: 90,
    };
    const bbox = windowBoundingBox(window);
    expect(bbox.width).toBeCloseTo(40, 6);
    expect(bbox.height).toBeCloseTo(100, 6);
    expect(bbox.minX).toBeCloseTo(30, 6);
    expect(bbox.minY).toBeCloseTo(-30, 6);
  });

  it("tests window containment in rotated space", () => {
    const window: MapWindow = {
      minX: 0,
      minY: 0,
      width: 100,
      height: 100,
      rotationDeg: 45,
    };
    // The rotated square still contains its centre…
    expect(pointInWindow({ x: 50, y: 50 }, window)).toBe(true);
    // …but no longer contains the unrotated corner.
    expect(pointInWindow({ x: 1, y: 1 }, window)).toBe(false);
  });
});

describe("a map's own layout: `course_maps.layout` (K4a, docs/course-maps.md \"Data model\")", () => {
  const { appearance, ...own } = document;

  it("is a resolved document whose appearance is optional", () => {
    expect(courseMapLayoutSchema.parse(document)).toEqual(document);
    expect(courseMapLayoutSchema.parse(own)).toEqual(own);
    expect(courseMapLayoutSchema.parse(own)).not.toHaveProperty("appearance");
    // Every other field is required: a layout is whole, nothing is inherited.
    for (const key of ["paper", "orientation", "printScale", "mapFrame", "description", "objects"] as const) {
      const { [key]: _gone, ...rest } = own;
      expect(courseMapLayoutSchema.safeParse(rest).success, key).toBe(false);
    }
    expect(courseMapLayoutSchema.safeParse({ ...own, description: { visible: true, x: 1, y: 2 } }).success).toBe(false);
  });

  it("needs both sizes of a custom paper, as a document does", () => {
    expect(courseMapLayoutSchema.safeParse({ ...own, paper: "custom" }).success).toBe(false);
    expect(courseMapLayoutSchema.safeParse({ ...own, paper: "custom", paperWidthMm: 300 }).success).toBe(false);
    expect(courseMapLayoutSchema.parse({ ...own, paper: "custom", paperWidthMm: 300, paperHeightMm: 500 })).toMatchObject({ paperWidthMm: 300, paperHeightMm: 500 });
    expect(courseMapLayoutInputSchema.safeParse({ ...own, paper: "custom" }).success).toBe(false);
  });

  it("strips what is not the layout's (the window centre, the name, the setter group) and normalises a legacy white-out", () => {
    const parsed = courseMapLayoutSchema.parse({
      ...own, windowCenter: { x: 1, y: 2 }, name: "A", controlNames: true,
      objects: [{ id: "w", anchor: "page", kind: "whiteoutRect", x: 10, y: 10, width: 20, height: 10 }],
    });
    expect(Object.keys(parsed).sort()).toEqual(Object.keys(own).sort());
    expect(parsed.objects[0]).toMatchObject({ kind: "rectangle", fillMode: "whiteout" });
    expect(isWhiteoutObject(parsed.objects[0])).toBe(true);
  });

  it("the input form is the layout without appearance: sent sizes are dropped, the server carries them", () => {
    expect(courseMapLayoutInputSchema.parse(document)).toEqual(own);
    expect(courseMapLayoutInputSchema.parse(own)).toEqual(own);
  });

  it("a setter map's props may carry Show names (a flat row has no overrides to keep it in)", () => {
    expect(setterSheetPropsSchema.parse({ setter: 1, controlIds: ["a"], controlNames: true })).toEqual({ setter: 1, controlIds: ["a"], controlNames: true });
    expect(setterSheetPropsSchema.parse({ setter: 1, controlIds: ["a"] })).toEqual({ setter: 1, controlIds: ["a"] });
  });
});

describe("shared page objects: scope and paper key (K5a, docs/course-maps.md \"Shared page objects\")", () => {
  const uuid = "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
  const stored = pageObjectScopeSchemaOf(z.string().uuid());

  it("a scope names every course or a list of them, and All controls and the setter maps each by a flag", () => {
    expect(stored.parse({ courses: "all" })).toEqual({ courses: "all" });
    expect(stored.parse({ courses: [uuid], allControls: true, setter: true })).toEqual({ courses: [uuid], allControls: true, setter: true });
    // An object on no map at all is a scope too (parked, as a course object's empty scope).
    expect(stored.parse({ courses: [] })).toEqual({ courses: [] });
    // On the wire the courses are seqs.
    expect(pageObjectScopeSchemaOf(z.number().int().positive()).parse({ courses: [3, 4], setter: true })).toEqual({ courses: [3, 4], setter: true });
  });

  it("refuses classes, a false flag, a missing course list, another word than all, and unknown keys", () => {
    for (const bad of [
      { courses: [uuid], classes: [] },
      { courses: "all", allControls: false },
      { courses: "all", setter: false },
      { allControls: true },
      { courses: "every" },
      { courses: ["not-a-uuid"] },
      { courses: "all", all: true },
      { all: true },
    ]) {
      expect(stored.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("the paper key is the template key without its scale, a custom size in whole millimetres", () => {
    expect(paperKeyOf({ paper: "A4", orientation: "portrait" })).toBe("A4-portrait");
    expect(paperKeyOf({ paper: "A3", orientation: "landscape", paperWidthMm: null, paperHeightMm: null })).toBe("A3-landscape");
    expect(paperKeyOf({ paper: "custom", orientation: "portrait", paperWidthMm: 210.4, paperHeightMm: 296.6 })).toBe("custom210x297-portrait");
    for (const t of [
      { paper: "A4", orientation: "portrait", printScale: 10000 },
      { paper: "A5", orientation: "landscape", printScale: 7500 },
      { paper: "custom", orientation: "landscape", printScale: 4000, paperWidthMm: 300, paperHeightMm: 420 },
    ]) {
      expect(templateAutoKey(t)).toBe(`${paperKeyOf(t)}-${t.printScale}`);
      expect(paperKeySchema.safeParse(paperKeyOf(t)).success).toBe(true);
    }
    for (const bad of ["", "A4", "A4-portrait-10000", "A6-portrait", "custom-portrait", "custom210x297", "A4-sideways"]) {
      expect(paperKeySchema.safeParse(bad).success, bad).toBe(false);
    }
  });
});

describe("the event's overprint sizes: `events.overprint` (K13, docs/course-layout.md §10)", () => {
  it("multipliers of the IOF sizes: each optional, finite, above 0 and at most 30; no other key", () => {
    expect(eventOverprintSchema.parse({})).toEqual({});
    expect(eventOverprintSchema.parse({ circle: 1.2, line: 0.5, number: 30 })).toEqual({ circle: 1.2, line: 0.5, number: 30 });
    for (const bad of [{ circle: 0 }, { line: -1 }, { number: 30.01 }, { circle: Number.POSITIVE_INFINITY }, { circle: "1" }, { purple: "#000000" }, { circle: 1, extra: 1 }, null, [], 1]) {
      expect(eventOverprintSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("stored without the keys that say nothing: 1 is the default and is dropped", () => {
    expect(normaliseEventOverprint({ circle: 1, line: 1.1, number: 1 })).toEqual({ line: 1.1 });
    expect(normaliseEventOverprint({ circle: 1, line: 1, number: 1 })).toEqual({});
    expect(Object.keys(normaliseEventOverprint({ number: 2, circle: 1.5 }))).toEqual(["circle", "number"]);
  });

  it("read from the column: what parses, an empty object for a missing value, null for one that does not parse", () => {
    expect(eventOverprintOf({ circle: 1.2 })).toEqual({ circle: 1.2 });
    expect(eventOverprintOf(undefined)).toEqual({});
    expect(eventOverprintOf(null)).toEqual({});
    expect(eventOverprintOf({ circle: -1 })).toBeNull();
    expect(eventOverprintOf("x")).toBeNull();
  });

  it("a map's own sizes (`legacySizesOf`): the three sizes as multipliers when one differs from the default, the purple not counted", () => {
    expect(legacySizesOf(defaultMapAppearance)).toBeUndefined();
    expect(legacySizesOf({ ...defaultMapAppearance, purple: "#000000" })).toBeUndefined();
    expect(legacySizesOf({ ...defaultMapAppearance, lineWidthMm: 0.7 })).toEqual({ circle: 1, line: 2, number: 1 });
  });
});
