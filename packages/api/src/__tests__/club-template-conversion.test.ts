/**
 * The conversion of the club's old templates (slice K, K16b; docs/course-layout.md §9 "The library";
 * docs/migrations/2026-layout-model.md): the plan, as a pure function. Which old rows become club templates,
 * under which name, and what happens to each image: a club graphic is kept, an event's graphic is copied into
 * the club's once (or stands for a club graphic with the same bytes), one that is gone is left out.
 */
import { describe, expect, it } from "vitest";
import { type CourseMapObject, pageTemplateOfLegacy } from "@oxygen/shared";
import { type ClubConversionInput, type ConversionGraphic, planClubConversion } from "../club-template-conversion.js";

const text = (id: string): CourseMapObject => ({ id, anchor: "page", kind: "text", x: 10, y: 10, text: id, fontSizeMm: 4, color: "#000000" }) as CourseMapObject;
const image = (id: string, graphicId: number): CourseMapObject => ({ id, anchor: "page", kind: "image", graphicId, x: 10, y: 20, width: 30, height: 10 }) as CourseMapObject;
const payload = (objects: CourseMapObject[] = [text("title")], over: Record<string, unknown> = {}) => ({
  paper: "A4",
  paperWidthMm: null,
  paperHeightMm: null,
  orientation: "portrait",
  printScale: 10000,
  settings: { printMarginMm: 3, mapFrame: { x: 8, y: 8, width: 194, height: 281 }, description: { visible: true, x: 150, y: 12, cellSizeMm: 6 }, appearance: { purple: "#ff00ff" } },
  objects,
  ...over,
});
let next = 0n;
const old = (name: string, objects?: CourseMapObject[], over: Record<string, unknown> = {}) => ({ id: ++next, name, payload: payload(objects, over) as unknown, uploadedBy: null as string | null });
const graphic = (id: number, eventId: bigint | null, hash: string, over: Partial<ConversionGraphic> = {}): ConversionGraphic => ({ id, eventId, mime: "image/png", sizeBytes: 100, hash, ...over });
const input = (over: Partial<ClubConversionInput>): ClubConversionInput => ({ old: [], converted: 0, clubNames: [], graphics: [], ...over });

describe("planClubConversion: which old templates become club templates, and their names (K16b)", () => {
  it("an old row becomes a club template with its name, the page it reads as today, and the user who saved it", () => {
    const row = { ...old("Klubbmall A4", [text("title"), text("scale")]), uploadedBy: "018f0000-0000-7000-8000-000000000001" };
    const plan = planClubConversion(input({ old: [row], converted: 2 }));
    expect(plan.converted).toBe(2);
    expect(plan.rows).toEqual([{ id: row.id, name: "Klubbmall A4", form: "convert", newName: "Klubbmall A4", uploadedBy: row.uploadedBy, template: pageTemplateOfLegacy(row.payload), images: [] }]);
    // What a page template does not keep is not kept: the scale, the sizes and the purple, whether the block is shown.
    expect(plan.rows[0]!.template).not.toHaveProperty("printScale");
    expect(plan.rows[0]!.template).not.toHaveProperty("appearance");
    expect(plan.copies).toEqual([]);
  });

  it("a name the library already has is taken: the converted row is \"<name> (old)\", then \"(old 2)\"; names given in this run count", () => {
    const rows = [old("Standard"), old("Standard (old)"), old("Fri")];
    const plan = planClubConversion(input({ old: rows, clubNames: ["Standard"] }));
    // The second old row had its own name until the first took it.
    expect(plan.rows.map((p) => p.newName)).toEqual(["Standard (old)", "Standard (old) (old)", "Fri"]);
    const again = planClubConversion(input({ old: [old("Standard")], clubNames: ["Standard", "Standard (old)", "Standard (old 2)"] }));
    expect(again.rows[0]!.newName).toBe("Standard (old 3)");
    // Names are compared as written, as the table's unique index does.
    expect(planClubConversion(input({ old: [old("standard")], clubNames: ["Standard"] })).rows[0]!.newName).toBe("standard");
  });

  it("a name longer than the library holds is cut to fit, the suffix included; spaces at the ends go", () => {
    const long = "x".repeat(200);
    const plan = planClubConversion(input({ old: [old(long), old(`  ${long}  `), old("  Rak  ")] }));
    expect(plan.rows[0]!.newName).toBe("x".repeat(120));
    // Cut to the same 120, which the first now has.
    expect(plan.rows[1]!.newName).toBe(`${"x".repeat(114)} (old)`);
    expect(plan.rows[1]!.newName).toHaveLength(120);
    expect(plan.rows[2]!.newName).toBe("Rak");
    // Never cut inside a character: the name ends before a character that does not fit whole.
    const emoji = planClubConversion(input({ old: [old(`${"y".repeat(119)}🗺️`)] })).rows[0]!.newName!;
    expect(emoji).toBe("y".repeat(119));
    // A blank name (no API wrote one) becomes one the library holds.
    expect(planClubConversion(input({ old: [old("   "), old("")], clubNames: ["Template"] })).rows.map((p) => [p.newName, p.nameTaken])).toEqual([["Template (old)", true], ["Template (old 2)", true]]);
  });

  it("a payload that does not read as a page template is left and named with what it fails on; every row the library lists is converted, a large one too", () => {
    const broken = { ...old("Trasig"), payload: { paper: "A9" } };
    // More objects than `create` takes from a caller: the library lists and loads this old template today.
    const many = old("Stor", Array.from({ length: 501 }, (_, i) => text(`t${i}`)));
    const plan = planClubConversion(input({ old: [broken, many, old("Hel")] }));
    expect(plan.rows.map((p) => [p.name, p.form])).toEqual([["Trasig", "unreadable"], ["Stor", "convert"], ["Hel", "convert"]]);
    expect(plan.rows[0]!.why).toMatch(/paper/);
    expect(plan.rows[1]!.template).toEqual(pageTemplateOfLegacy(many.payload));
    expect(plan.rows[1]!.template!.objects).toHaveLength(501);
    expect(plan.rows[0]).not.toHaveProperty("template");
    // An unreadable row takes no name.
    expect(planClubConversion(input({ old: [{ ...old("Hel"), payload: 3 }, old("Hel")] })).rows.map((p) => p.newName)).toEqual([undefined, "Hel"]);
  });

  it("nothing to convert: no rows, nothing copied", () => {
    expect(planClubConversion(input({ converted: 4, clubNames: ["A"] }))).toEqual({ rows: [], converted: 4, copies: [] });
  });
});

describe("planClubConversion: the images (K16b)", () => {
  const E1 = 11n;
  const E2 = 12n;

  it("a club graphic is kept; an event's graphic is copied into the club's; one that is gone is left out", () => {
    const row = old("Mall", [text("title"), image("club", 7), image("logo", 40), image("gone", 99), image("logo again", 40)]);
    const plan = planClubConversion(input({ old: [row], graphics: [graphic(7, null, "aa"), graphic(40, E1, "bb")] }));
    expect(plan.rows[0]!.images).toEqual([
      { graphicId: 7, objects: 1, to: "club", clubId: 7 },
      { graphicId: 40, objects: 2, to: "copy", of: 40 },
      { graphicId: 99, objects: 1, to: "leftOut" },
    ]);
    expect(plan.copies).toEqual([40]);
    // The template still names the graphics as the old row does: the run puts the copies' ids in.
    expect(plan.rows[0]!.template!.objects.map((o) => o.id)).toEqual(["title", "club", "logo", "gone", "logo again"]);
  });

  it("one copy per image: the same graphic in two templates, and two events' graphics with the same bytes", () => {
    const rows = [old("A", [image("a", 40)]), old("B", [image("b", 40), image("c", 41)]), old("C", [image("d", 50)])];
    // 40 and 41 are the same picture uploaded to two events; 50 is another picture of the same size.
    const plan = planClubConversion(input({ old: rows, graphics: [graphic(40, E1, "bb"), graphic(41, E2, "bb"), graphic(50, E2, "cc")] }));
    expect(plan.rows.map((p) => p.images)).toEqual([
      [{ graphicId: 40, objects: 1, to: "copy", of: 40 }],
      [{ graphicId: 40, objects: 1, to: "copy", of: 40 }, { graphicId: 41, objects: 1, to: "copy", of: 40 }],
      [{ graphicId: 50, objects: 1, to: "copy", of: 50 }],
    ]);
    expect(plan.copies).toEqual([40, 50]);
  });

  it("an event's graphic the club already has (the same bytes, type and size) stands for that club graphic, the oldest", () => {
    const row = old("Mall", [image("logo", 40), image("other", 41)]);
    const graphics = [graphic(9, null, "bb"), graphic(8, null, "bb"), graphic(3, null, "bb", { mime: "image/svg+xml" }), graphic(4, null, "bb", { sizeBytes: 101 }), graphic(40, E1, "bb"), graphic(41, E1, "dd")];
    const plan = planClubConversion(input({ old: [row], graphics }));
    expect(plan.rows[0]!.images).toEqual([
      { graphicId: 40, objects: 1, to: "twin", clubId: 8 },
      { graphicId: 41, objects: 1, to: "copy", of: 41 },
    ]);
    expect(plan.copies).toEqual([41]);
  });

  it("a graphic id no key can hold does not read: the row is left and named, like any payload the schema refuses", () => {
    const row = old("Mall", [image("big", 2 ** 60), image("ok", 7)]);
    const plan = planClubConversion(input({ old: [row, old("Hel", [image("ok", 7)])], graphics: [graphic(7, null, "aa")] }));
    expect(plan.rows.map((p) => p.form)).toEqual(["unreadable", "convert"]);
    expect(plan.rows[0]!.why).toMatch(/graphicId/);
    // The largest id a number holds exactly is a key the table could have: gone, so left out.
    const far = planClubConversion(input({ old: [old("Fjärran", [image("far", Number.MAX_SAFE_INTEGER), image("ok", 7)])], graphics: [graphic(7, null, "aa")] }));
    expect(far.rows[0]!.images).toEqual([
      { graphicId: Number.MAX_SAFE_INTEGER, objects: 1, to: "leftOut" },
      { graphicId: 7, objects: 1, to: "club", clubId: 7 },
    ]);
  });
});
