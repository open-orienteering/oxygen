/**
 * Venue printing (row G18; slice G answer 4; docs/course-print.md §8.7):
 * a box that checked an event out answers `maps.pdf`, `print-job`,
 * `print.png` and the description sheets from its copy, with the cloud's
 * exact bytes.
 *
 * The print routes read the Prisma singleton, so this one node plays both
 * roles: it prints as the cloud, exports the checkout snapshot through a
 * JSON round trip (as HTTP delivers it), loses its club graphic, imports
 * the snapshot as the box (the import replaces the event) and prints
 * again. The graphics' bytes come through the same fetch and checks as a
 * checkout's; the map blobs are held already, as on a box that checked the
 * event out before. The event has a patch (G14), which the box prints from
 * the snapshot's `maps.patch`.
 */

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defaultMapAppearance, storedLayoutOf } from "@oxygen/shared";
import type { PrintJob } from "@oxygen/shared/print";
import { registerCourseMapRoutes } from "../../course-maps/routes.js";
import { renderCoursePagesInWorker } from "../../course-maps/print-worker-host.js";
import { buildDescriptionsPdf, parseDescriptionsQuery, selectDescriptionBlocks } from "../../course-maps/descriptions-pdf.js";
import { applyEventMap } from "../../event-map.js";
import { clearEventDocumentCaches } from "../../map-store/event-document.js";
import { writeCourseObject } from "../../course-objects.js";
import { applyPatchChange } from "../../map-store/patches.js";
import { exportEventSnapshot, importEventSnapshot, type EventSnapshot } from "../../sync/lease.js";
import { fetchSnapshotBlobs } from "../../sync/snapshotMaps.js";
import { exportPeerBlobSlice, fetchSnapshotGraphics } from "../../sync/snapshotGraphics.js";
import { EXPORT_BLOB_MAX_BYTES } from "../../sync/snapshotMaps.js";
import { makeCaller } from "../helpers/caller.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";

const fixture = resolve(__dirname, "../../../../../e2e/test.ocd");
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><rect width="20" height="10" fill="#c00"/><circle cx="10" cy="5" r="3" fill="#fff"/></svg>');
const suffix = randomBytes(4).toString("hex");

let vec: TestEventContext;
let server: FastifyInstance;
let clubId: number;
/** A club graphic that only the all-controls sheet's own layout draws (K4b). */
let layoutClubId: number;
/** A club graphic that only a shared page object draws (K5b). */
let sharedClubId: number;
/** A shared page object's token past 2^53: rounded as a JSON number, exact in `versions`. */
const BIG_TOKEN = 2n ** 60n + 505n;

/** Everything the box prints, as the routes answer it. */
interface Prints {
  mapsPdf: Buffer;
  /** `maps.pdf?flatten=1` (M4): the box takes the query as the cloud does; no page of this fixture qualifies, so it is the unflagged file. */
  flatPdf: Buffer;
  job: PrintJob;
  /** `print.png` of every graphic in the job, by id. */
  pngs: Map<number, Buffer>;
  descriptionsPdf: Buffer;
}

async function printAll(nameId: string): Promise<Prints> {
  clearEventDocumentCaches();
  const get = (url: string) => server.inject({ method: "GET", url });
  const pdf = await get(`/api/maps/${nameId}/maps.pdf`);
  expect(pdf.statusCode).toBe(200);
  const flat = await get(`/api/maps/${nameId}/maps.pdf?flatten=1`);
  expect(flat.statusCode).toBe(200);
  const jobRes = await get(`/api/maps/${nameId}/print-job`);
  expect(jobRes.statusCode).toBe(200);
  const job = jobRes.json() as PrintJob;
  const pngs = new Map<number, Buffer>();
  for (const g of job.graphics) {
    const res = await get(`/api/maps/${nameId}/graphics/${g.id}/print.png${g.mime === "image/svg+xml" ? "?w=40&h=20" : ""}`);
    expect(res.statusCode).toBe(200);
    pngs.set(g.id, res.rawPayload);
  }
  // The route's own reads and writer, deterministic like maps.pdf above (the route takes no writer option).
  const db = vec.db;
  const event = await db.event.findUniqueOrThrow({ where: { nameId } });
  const request = parseDescriptionsQuery({});
  const blocks = await selectDescriptionBlocks(db, event, request);
  expect(blocks.length).toBeGreaterThan(0);
  const descriptions = await buildDescriptionsPdf({ blocks, request, mode: "cmyk", deterministic: true, info: { title: `${event.name} descriptions` } });
  return { mapsPdf: pdf.rawPayload, flatPdf: flat.rawPayload, job, pngs, descriptionsPdf: Buffer.from(descriptions.bytes) };
}

beforeAll(async () => {
  vec = await createTestEvent("venue_print");
  const bytes = Buffer.concat([readFileSync(fixture), Buffer.from(`venue-print-${suffix}`)]);
  const applied = await applyEventMap(vec.db, vec.eventId, "test.ocd", bytes);
  clearEventDocumentCaches();
  // The event's patch (G14) prints too; on the box it is the snapshot's `maps.patch`.
  await applyPatchChange(vec.db, vec.eventId, applied.documentHash!, { put: [{ op: "hide", sourceIndex: 3 }] });

  const db = vec.db;
  const PNG = await sharp({ create: { width: 4, height: 2, channels: 4, background: "#00a000" } }).png().toBuffer();
  const graphic = async (eventId: bigint | null, name: string, mime: string, data: Buffer) =>
    Number((await db.graphic.create({ data: { eventId, name, mime, data, sizeBytes: data.length } })).id);
  const pngId = await graphic(vec.eventId, "logo.png", "image/png", PNG);
  const svgId = await graphic(vec.eventId, "logo.svg", "image/svg+xml", SVG);
  clubId = await graphic(null, `club-${suffix}.png`, "image/png", PNG);
  const PNG2 = await sharp({ create: { width: 6, height: 3, channels: 4, background: "#0000a0" } }).png().toBuffer();
  layoutClubId = await graphic(null, `club-layout-${suffix}.png`, "image/png", PNG2);

  const mk = (codes: string, xpos: number, ypos: number, extra: Record<string, unknown> = {}) => db.control.create({ data: { eventId: vec.eventId, codes, xpos, ypos, ...extra } });
  const c31 = await mk("31", -80, 0, { description: { d: "2.004" } });
  const c32 = await mk("32", -60, 15, { description: { d: "1.010", s: "1,5" } });
  await mk("", -95, -10, { status: "start" });
  const template = await db.mapTemplate.create({
    data: {
      eventId: vec.eventId,
      name: "A4",
      printScale: 7500,
      settings: { printMarginMm: 3, mapFrame: { x: 8, y: 8, width: 194, height: 281 }, description: { visible: true, x: 150, y: 12, cellSizeMm: 6 }, appearance: defaultMapAppearance },
      objects: [
        { id: "title", anchor: "page", kind: "text", x: 12, y: 284, text: "{event} · {course}", fontSizeMm: 5, color: "#000000" },
        { id: "logo", anchor: "page", kind: "image", graphicId: pngId, x: 12, y: 260, width: 20, height: 10 },
        { id: "club", anchor: "page", kind: "image", graphicId: clubId, x: 70, y: 260, width: 8, height: 4 },
      ],
    },
  });
  const blue = await db.course.create({
    data: { eventId: vec.eventId, name: "Blå", lengthM: 2300, climbM: 45, courseControls: { create: [{ position: 1, controlId: c31.id }, { position: 2, controlId: c32.id }] } },
  });
  const blueMap = await db.courseMap.create({
    data: {
      eventId: vec.eventId,
      name: "Blå A4",
      kind: "course",
      courseId: blue.id,
      templateId: template.id,
      windowCenter: { x: -70, y: 5 },
      objects: [{ id: "frame", anchor: "page", kind: "rectangle", x: 40, y: 250, width: 30, height: 12, fillMode: "none" }],
    },
  });
  await db.courseMap.create({ data: { eventId: vec.eventId, name: "Alla", kind: "all_controls", templateId: template.id, windowCenter: { x: -70, y: 5 }, sortOrder: 1 } });
  await db.class.create({ data: { eventId: vec.eventId, name: "H21", courseId: blue.id, sheetTemplateId: template.id } });
  // The all-controls sheet as a flat row (K4a; nothing in the product writes one before K7): its resolved document
  // as its own layout, plus an image of a club graphic that no template, no `objects` and no course object draws.
  const alla = (await makeCaller(vec.event).courseMap.list()).find((m) => m.kind === "all_controls")!;
  const layout = storedLayoutOf(alla.resolved!.document);
  layout.objects = [...layout.objects, { id: "layout-club", anchor: "page", kind: "image", graphicId: layoutClubId, x: 90, y: 260, width: 12, height: 6 }];
  await db.courseMap.update({ where: { id: alla.id }, data: { layout: JSON.parse(JSON.stringify(layout)) } });
  // Shared page objects (K5b), drawn by the course's map and by the all-controls map: one moved out of the course
  // map by `share`, a text filled per map, and an image of a club graphic nothing else draws.
  const PNG3 = await sharp({ create: { width: 8, height: 4, channels: 4, background: "#a000a0" } }).png().toBuffer();
  sharedClubId = await graphic(null, `club-shared-${suffix}.png`, "image/png", PNG3);
  const caller = makeCaller(vec.event);
  const everywhere = { courses: "all" as const, allControls: true as const };
  await caller.pageObject.share({ map: blueMap.seq, objectId: "frame", scope: everywhere });
  await caller.pageObject.create({ map: blueMap.seq, object: { id: "shared-text", anchor: "page", kind: "text", x: 100, y: 284, text: "{course}", fontSizeMm: 4, color: "#000000" }, scope: everywhere });
  const image = await caller.pageObject.create({
    map: blueMap.seq,
    object: { id: "shared-club", anchor: "page", kind: "image", graphicId: sharedClubId, x: 110, y: 260, width: 16, height: 8 },
    scope: everywhere,
  });
  await db.pageObject.updateMany({ where: { eventId: vec.eventId, seq: image.id }, data: { version: BIG_TOKEN } });
  // An image course object drawing the event's SVG: its graphic travels too.
  await writeCourseObject(db, vec.eventId, {
    body: { kind: "image", geometry: [{ x: -90, y: -5 }, { x: -78, y: 1 }], props: { graphicId: svgId } },
    scope: { courses: [blue.id], classes: [] },
  });

  server = Fastify({ logger: false });
  registerCourseMapRoutes(server, { renderCoursePages: (o) => renderCoursePagesInWorker({ ...o, deterministic: true }) });
  await server.ready();
}, 120_000);

afterAll(async () => {
  await server?.close();
  await vec?.db.graphic.deleteMany({ where: { id: { in: [BigInt(clubId), BigInt(layoutClubId), BigInt(sharedClubId)] } } });
  await vec?.db.event.deleteMany({ where: { nameId: vec.nameId } });
  await disconnect();
});

describe("printing on a venue box from its checkout copy (course-print.md §8.7)", () => {
  it("answers maps.pdf, print-job, print.png and the description sheets with the cloud's exact bytes", async () => {
    // The event's own overprint sizes travel with the event row (K13, course-layout.md §10): the box prints them.
    await vec.db.event.update({ where: { id: vec.eventId }, data: { overprint: { circle: 1.2, number: 0.9 } } });
    const cloud = await printAll(vec.nameId);
    for (const sheet of cloud.job.sheets) expect(sheet.course.appearance).toMatchObject({ circle: 1.2, line: 1, number: 0.9 });
    expect(cloud.job.graphics.map((g) => g.id)).toContain(clubId);
    // The flat all-controls sheet's own image too (the read rule, course-print.md §5).
    expect(cloud.job.graphics.map((g) => g.id)).toContain(layoutClubId);
    // And the shared page object's (K5b), on both sheets below their own objects.
    expect(cloud.job.graphics.map((g) => g.id)).toContain(sharedClubId);
    expect(cloud.job.graphics).toHaveLength(5);
    for (const sheet of cloud.job.sheets) expect(sheet.objects.map((o) => o.id)).toEqual(expect.arrayContaining(["frame", "shared-text", "shared-club"]));
    const pageObjectsOf = async (eventId: bigint) =>
      (await vec.db.pageObject.findMany({ where: { eventId }, orderBy: { seq: "asc" } })).map(({ eventId: _eventId, ...row }) => row);
    const cloudPageObjects = await pageObjectsOf(vec.eventId);
    expect(cloudPageObjects).toHaveLength(3);
    const allaOf = (eventId: bigint) => vec.db.courseMap.findFirstOrThrow({ where: { eventId, kind: "all_controls" } });
    const cloudAlla = await allaOf(vec.eventId);
    expect(Object.keys(cloud.job.document.patch?.patch.ops ?? {})).toEqual(["hide:3"]);

    // The checkout: the snapshot as HTTP delivers it, the graphics' bytes from the cloud's rows.
    const snapshot = JSON.parse(JSON.stringify(await exportEventSnapshot(vec.db, vec.event))) as EventSnapshot;
    // A club graphic drawn only by a sheet's `layout.objects` travels (map-storage.md §7.2 "Graphics", K4b).
    expect(snapshot.graphics?.map((g) => g.club)).toEqual([false, false, true, true, true]);
    expect(snapshot.graphics?.map((g) => g.id)).toContain(String(layoutClubId));
    // The shared page objects travel verbatim, their tokens exactly beside them ("Layout rows", "Tokens"; K5b),
    // and so does the club graphic only one of them draws.
    expect(snapshot.tables.pageObject).toHaveLength(3);
    const big = cloudPageObjects.find((o) => o.version === BIG_TOKEN)!;
    expect(snapshot.versions?.pageObject?.[big.id]).toBe(BIG_TOKEN.toString());
    expect(snapshot.graphics?.map((g) => g.id)).toContain(String(sharedClubId));
    const cloudBytes = new Map(
      (await vec.db.graphic.findMany({ where: { id: { in: snapshot.graphics!.map((g) => BigInt(g.id)) } } })).map((g) => [g.id.toString(), Buffer.from(g.data)]),
    );
    // The box never held the club graphics.
    await vec.db.graphic.deleteMany({ where: { id: { in: [BigInt(clubId), BigInt(layoutClubId), BigInt(sharedClubId)] } } });
    const blobs = await fetchSnapshotBlobs(vec.db, snapshot.maps!, async () => {
      throw new Error("the box holds the map blobs already");
    });
    const graphicBlobs = await fetchSnapshotGraphics(vec.db, snapshot.graphics!, async (id, start, length) => {
      const b = cloudBytes.get(id)!;
      return { base64: b.subarray(start, start + length).toString("base64"), sizeBytes: b.length };
    });
    expect([...graphicBlobs.bytes.keys()].sort()).toEqual([...cloudBytes.keys()].sort());
    const box = await importEventSnapshot(vec.db, snapshot, blobs, graphicBlobs);
    expect(box.id).not.toBe(vec.eventId); // the box's own event row
    // The flat row arrives as it was; the legacy row's layout is SQL NULL, not a JSON null ("Layout rows").
    expect((await allaOf(box.id)).layout).toEqual(cloudAlla.layout);
    const nulls = await vec.db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM "oxygen"."course_maps" WHERE "event_id" = ${box.id} AND "kind" = 'course' AND "layout" IS NULL`;
    expect(Number(nulls[0].n)).toBe(1);
    // The box's shared page objects are the cloud's rows: ids, seqs, bodies, scopes, papers, times, exact tokens.
    expect(await pageObjectsOf(box.id)).toEqual(cloudPageObjects);
    expect((await makeCaller({ ...vec.event, id: box.id }).graphics.list()).map((g) => g.id)).toContain(sharedClubId);

    const venue = await printAll(vec.nameId);
    expect(venue.job).toEqual(cloud.job);
    expect([...venue.pngs.keys()]).toEqual([...cloud.pngs.keys()]);
    for (const [id, png] of cloud.pngs) expect(venue.pngs.get(id)!.equals(png)).toBe(true);
    expect(venue.mapsPdf.equals(cloud.mapsPdf)).toBe(true);
    expect(venue.flatPdf.equals(cloud.flatPdf)).toBe(true);
    expect(cloud.flatPdf.equals(cloud.mapsPdf)).toBe(true);
    expect(venue.descriptionsPdf.equals(cloud.descriptionsPdf)).toBe(true);
  }, 120_000);
});

describe("a graphic over 4 MiB travels in lease.exportBlob's slices (J2)", () => {
  it("fetches, verifies and imports it with its pixel size", async () => {
    // Noise does not compress: 1400 × 1000 RGBA is ≈ 5.3 MiB, two slices.
    const big = await sharp(randomBytes(1400 * 1000 * 4), { raw: { width: 1400, height: 1000, channels: 4 } }).png({ compressionLevel: 0 }).toBuffer();
    expect(big.byteLength).toBeGreaterThan(EXPORT_BLOB_MAX_BYTES);
    // The test above imported the event, so its row (and id) is the box's now.
    const row0 = await vec.db.event.findUniqueOrThrow({ where: { nameId: vec.nameId } });
    const event = { ...vec.event, id: row0.id };
    const id = (await vec.db.graphic.create({ data: { eventId: event.id, name: "big.png", mime: "image/png", data: big, sizeBytes: big.length } })).id;
    try {
      const snapshot = JSON.parse(JSON.stringify(await exportEventSnapshot(vec.db, event))) as EventSnapshot;
      const row = snapshot.graphics!.find((g) => g.id === id.toString())!;
      expect(row.sizeBytes).toBe(big.length);
      const slices: number[] = [];
      const graphicBlobs = await fetchSnapshotGraphics(vec.db, snapshot.graphics!, async (gid, start, length) => {
        if (gid === row.id) slices.push(length);
        // The exporter's own answer, as `lease.exportBlob` gives it.
        return exportPeerBlobSlice(vec.db, event.id, { table: "graphics", id: gid, start, length });
      });
      expect(slices.length).toBe(2);
      expect(Math.max(...slices)).toBeLessThanOrEqual(EXPORT_BLOB_MAX_BYTES);
      expect(graphicBlobs.bytes.get(row.id)!.equals(big)).toBe(true);

      const blobs = await fetchSnapshotBlobs(vec.db, snapshot.maps!, async () => {
        throw new Error("the box holds the map blobs already");
      });
      await importEventSnapshot(vec.db, snapshot, blobs, graphicBlobs);
      const held = await vec.db.graphic.findUniqueOrThrow({ where: { id }, select: { data: true, widthPx: true, heightPx: true } });
      expect(Buffer.from(held.data).equals(big)).toBe(true);
      expect([held.widthPx, held.heightPx]).toEqual([1400, 1000]);
    } finally {
      await vec.db.graphic.deleteMany({ where: { id } });
    }
  }, 120_000);
});
