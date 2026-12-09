/**
 * The graphics part of the venue checkout snapshot (docs/map-storage.md
 * §7.2): which graphic ids the layout rows reference, and the venue-side
 * slice assembly with its size and hash checks.
 */

import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
// snapshotMaps first, as the server loads them: source-routes' import graph
// reaches the lease router, which imports both.
import { EXPORT_BLOB_MAX_BYTES } from "../sync/snapshotMaps.js";
import {
  fetchGraphic,
  graphicClashError,
  referencedGraphicIds,
  selectGraphicClashes,
  verifyGraphic,
  type GraphicSliceFetcher,
} from "../sync/snapshotGraphics.js";

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

describe("referencedGraphicIds", () => {
  it("collects image objects of templates and sheets and course objects' props.graphicId, sorted and distinct", () => {
    expect(
      referencedGraphicIds({
        templateObjects: [
          [
            { kind: "image", graphicId: 12 },
            { kind: "text", graphicId: 99 },
          ],
          [{ kind: "image", graphicId: 3 }],
        ],
        sheetObjects: [[{ kind: "image", graphicId: 12 }]],
        sheetLayouts: [],
        courseObjectProps: [{ graphicId: 7 }, { border: "solid" }],
        pageObjects: [],
      }),
    ).toEqual(["3", "7", "12"]);
  });

  it("collects the images of a sheet's own layout (`course_maps.layout.objects`, K4b), once when both forms draw one", () => {
    expect(
      referencedGraphicIds({
        templateObjects: [[{ kind: "image", graphicId: 3 }]],
        // A flat row's frozen `objects` still count (an older image prints them).
        sheetObjects: [[{ kind: "image", graphicId: 12 }]],
        sheetLayouts: [
          null,
          { paper: "A4", objects: [{ kind: "image", graphicId: 12 }, { kind: "image", graphicId: 40 }, { kind: "text", text: "graphicId", graphicId: 99 }] },
          { paper: "A4", objects: [{ kind: "image", graphicId: 5 }] },
        ],
        courseObjectProps: [],
        pageObjects: [],
      }),
    ).toEqual(["3", "5", "12", "40"]);
  });

  it("a layout that is not an object, or whose objects are not an array, contributes nothing", () => {
    expect(
      referencedGraphicIds({
        templateObjects: [],
        sheetObjects: [],
        sheetLayouts: [null, undefined, "A4", 7, [{ kind: "image", graphicId: 1 }], { paper: "A4" }, { objects: { kind: "image", graphicId: 2 } }, { objects: "x" }, { kind: "image", graphicId: 3 }],
        courseObjectProps: [],
        pageObjects: [],
      }),
    ).toEqual([]);
  });

  it("ignores malformed JSON: non-arrays, non-objects, non-positive or non-integer ids", () => {
    expect(
      referencedGraphicIds({
        templateObjects: [null, { kind: "image", graphicId: 1 }, [null, "x", { kind: "image", graphicId: 0 }, { kind: "image", graphicId: 1.5 }, { kind: "image", graphicId: "4" }]],
        sheetObjects: [undefined],
        sheetLayouts: [],
        courseObjectProps: [null, 5, { graphicId: -1 }],
        pageObjects: [],
      }),
    ).toEqual([]);
  });
});

describe("referencedGraphicIds: shared page objects (`page_objects.object`, K5b)", () => {
  const none = { templateObjects: [], sheetObjects: [], sheetLayouts: [], courseObjectProps: [] };

  it("counts a shared image's graphic, once when a sheet names the same one", () => {
    expect(
      referencedGraphicIds({
        ...none,
        sheetObjects: [[{ kind: "image", graphicId: 12 }]],
        pageObjects: [
          { id: "a", kind: "image", graphicId: 12 },
          { id: "b", kind: "image", graphicId: 31 },
        ],
      }),
    ).toEqual(["12", "31"]);
  });

  it("a row that is not an image, not an object, or names no usable id contributes nothing", () => {
    expect(
      referencedGraphicIds({
        ...none,
        pageObjects: [{ kind: "text", text: "graphicId", graphicId: 9 }, null, "x", 4, [{ kind: "image", graphicId: 5 }], { kind: "image", graphicId: 0 }, { kind: "image", graphicId: 2.5 }, { kind: "image", graphicId: "6" }, { kind: "image" }],
      }),
    ).toEqual([]);
  });
});

describe("verifyGraphic / fetchGraphic", () => {
  const bytes = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251));
  const g = { id: "42", sizeBytes: bytes.length, sha256: sha(bytes) };
  const serving =
    (b: Buffer, seen: Array<[string, number, number]>): GraphicSliceFetcher =>
    async (id, start, length) => {
      seen.push([id, start, length]);
      return { base64: b.subarray(start, start + length).toString("base64"), sizeBytes: b.length };
    };

  it("assembles the bytes in one slice under 4 MiB and verifies them", async () => {
    const seen: Array<[string, number, number]> = [];
    expect((await fetchGraphic(g, serving(bytes, seen))).equals(bytes)).toBe(true);
    expect(seen).toEqual([["42", 0, bytes.length]]);
    expect(bytes.length).toBeLessThan(EXPORT_BLOB_MAX_BYTES);
  });

  it("fails on a wrong size or hash", () => {
    expect(() => verifyGraphic(g, bytes.subarray(1))).toThrow(/expected size/);
    const tampered = Buffer.from(bytes);
    tampered[0] ^= 0xff;
    expect(() => verifyGraphic(g, tampered)).toThrow(/arrived with hash/);
  });

  it("fails when the peer reports another size or a slice comes back short", async () => {
    await expect(fetchGraphic(g, serving(bytes.subarray(0, 999), []))).rejects.toThrow(/reports size/);
    const short: GraphicSliceFetcher = async (_id, start, length) => ({
      base64: bytes.subarray(start, start + length - 1).toString("base64"),
      sizeBytes: bytes.length,
    });
    await expect(fetchGraphic(g, short)).rejects.toThrow(/slice/);
  });
});

describe("selectGraphicClashes / graphicClashError (decision D10)", () => {
  const rows = [
    { id: 5n, eventId: 11n, eventName: "Other Event" },
    { id: 6n, eventId: 22n, eventName: "The Copy" },
    { id: 7n, eventId: null, eventName: "" },
  ];

  it("a row owned by another event clashes; the local copy of this event and a club row do not", () => {
    expect(selectGraphicClashes(rows, 22n)).toEqual([{ id: "5", eventId: 11n, eventName: "Other Event" }]);
  });

  it("with no local copy every event-owned row clashes, a club row still does not", () => {
    expect(selectGraphicClashes(rows, null).map((c) => c.id)).toEqual(["5", "6"]);
  });

  it("the refusal is a CONFLICT whose message starts with the code and names the ids and events", () => {
    const err = graphicClashError(selectGraphicClashes(rows, null));
    expect(err.code).toBe("CONFLICT");
    expect(err.message).toMatch(/^GRAPHIC_ID_CLASH: graphic 5, 6 on this box belongs to "Other Event", "The Copy"; checking out would replace it$/);
  });
});
