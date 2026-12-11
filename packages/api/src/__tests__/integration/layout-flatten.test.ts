/**
 * The flatten of existing events (slice K, K16a; docs/course-layout.md §6 "Carrying existing rows over";
 * research 11-layout-model §5 "The flatten job", "What proves identical print"): `runLayoutFlatten` on events
 * with every legacy shape. The print job of every map is the same before and after; the legacy columns, the
 * templates and the classes are not written; a second run changes nothing; a dry run writes nothing; an event
 * that fails is rolled back alone.
 *
 * The run is given this file's own events: the test database is the whole suite's, and a run over every live
 * event would rewrite what other files left behind. Which events a run without `--event` takes is tested as
 * a read (`flattenTargets`).
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CourseMapObject, courseMapLayoutSchema, defaultMapAppearance, ownLayoutOfRow } from "@oxygen/shared";
import { flattenTargets, runLayoutFlatten } from "../../course-maps/flatten-run.js";
import { buildPrintJob } from "../../course-maps/routes.js";
import { applyEventMap } from "../../event-map.js";
import { Prisma } from "../../generated/prisma/client.js";
import { clearEventDocumentCaches } from "../../map-store/event-document.js";
import { makeCaller } from "../helpers/caller.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";

const suffix = randomBytes(4).toString("hex");
const settings = { printMarginMm: 3, mapFrame: { x: 8, y: 8, width: 194, height: 281 }, description: { visible: true, x: 150, y: 12, cellSizeMm: 5 }, appearance: defaultMapAppearance };
const big = { ...defaultMapAppearance, circleRadiusMm: 3, numberHeightMm: 6 };
const text = (id: string, value = id): CourseMapObject => ({ id, anchor: "page", kind: "text", x: 12, y: 284, text: value, fontSizeMm: 5, color: "#000000" }) as CourseMapObject;
const rect = (id: string): CourseMapObject => ({ id, anchor: "page", kind: "rectangle", x: 30, y: 200, width: 40, height: 20, fillMode: "none" }) as CourseMapObject;
const image = (id: string, graphicId: number): CourseMapObject => ({ id, anchor: "page", kind: "image", graphicId, x: 10, y: 20, width: 30, height: 10 }) as CourseMapObject;
const texts = (objects: CourseMapObject[]) => objects.map((o) => (o.kind === "text" ? o.text : o.id));

const events: TestEventContext[] = [];
const ocd = readFileSync(resolve(__dirname, "../../../../../e2e/test.ocd"));

/** An event with a map, four controls and the named courses. */
async function fixture(label: string, courses: string[]) {
  const ctx = await createTestEvent(`flatten_${label}`);
  events.push(ctx);
  const db = ctx.db;
  await applyEventMap(db, ctx.eventId, "test.ocd", Buffer.concat([ocd, Buffer.from(`flatten-${label}-${suffix}`)]));
  clearEventDocumentCaches();
  const mk = (codes: string, xpos: number, ypos: number, extra: Record<string, unknown> = {}) => db.control.create({ data: { eventId: ctx.eventId, codes, xpos, ypos, ...extra } });
  const c31 = await mk("31", -80, 0);
  const c32 = await mk("32", -60, 15);
  await mk("", -95, -10, { status: "start" });
  await mk("", -55, 30, { status: "finish" });
  const made = new Map<string, { id: string; seq: number }>();
  for (const name of courses) {
    made.set(name, await db.course.create({ data: { eventId: ctx.eventId, name, lengthM: 2300, climbM: 45, courseControls: { create: [{ position: 1, controlId: c31.id }, { position: 2, controlId: c32.id }] } } }));
  }
  const template = (name: string, objects: CourseMapObject[], over: Record<string, unknown> = {}) =>
    db.mapTemplate.create({ data: { eventId: ctx.eventId, name, printScale: 10000, settings, objects: objects as never, ...over } as never });
  const map = (name: string, templateId: string | null, data: Record<string, unknown> = {}) => db.courseMap.create({ data: { eventId: ctx.eventId, name, templateId, ...data } as never });
  return { ctx, db, course: (name: string) => made.get(name)!, template, map, group: { setter: 1, controlIds: [c31.id, c32.id] } };
}

/** Every sheet of the print job, by map seq, as JSON: what `maps.pdf` and the browser's print compose. */
async function sheets(ctx: TestEventContext, seqs: number[]) {
  const event = await ctx.db.event.findUniqueOrThrow({ where: { id: ctx.eventId } });
  const out = new Map<number, string>();
  for (const seq of seqs) {
    const { job } = await buildPrintJob(ctx.db, event, { maps: String(seq) }, { graphicBytes: false });
    out.set(seq, JSON.stringify(job.sheets));
  }
  return out;
}
const drawn = (sheet: string) => texts((JSON.parse(sheet) as { objects: CourseMapObject[] }[])[0]!.objects);

/** Everything the run must leave alone, and everything it may write, as it is stored. */
async function stored(ctx: TestEventContext) {
  const db = ctx.db;
  const maps = await db.courseMap.findMany({ where: { eventId: ctx.eventId }, orderBy: { seq: "asc" } });
  return {
    anchors: maps.map(({ layout: _l, props: _p, version: _v, updatedAt: _u, ...rest }) => rest),
    written: maps.map(({ seq, layout, props, version }) => ({ seq, layout, props, version })),
    templates: await db.mapTemplate.findMany({ where: { eventId: ctx.eventId }, orderBy: { seq: "asc" } }),
    classes: await db.class.findMany({ where: { eventId: ctx.eventId }, orderBy: { seq: "asc" } }),
    pageObjects: await db.pageObject.findMany({ where: { eventId: ctx.eventId }, orderBy: [{ z: "asc" }, { id: "asc" }] }),
    overprint: (await db.event.findUniqueOrThrow({ where: { id: ctx.eventId }, select: { overprint: true } })).overprint,
  };
}

// The command and the preflight job, run as processes.
const api = resolve(__dirname, "../../..");
const spawn = (command: string, args: string[], role = "") => {
  const run = spawnSync(command, args, { cwd: api, env: { ...process.env, NODE_ROLE: role }, encoding: "utf8" });
  return { status: run.status, lines: `${run.stdout}`.split("\n").filter(Boolean), stderr: run.stderr };
};
const cli = (...args: string[]) => spawn("npx", ["tsx", "src/cli/layout-flatten.ts", ...args]);
/** The preflight's lines as label → rows, the rows of this event only where a row names an event. */
const preflight = (nameId: string) => {
  const run = spawn("node", [resolve(api, "../../scripts/gcp/jobs/layout-flatten-preflight.js")]);
  expect(run.status).toBe(0);
  expect(run.lines.filter((l) => / ERR /.test(l))).toEqual([]);
  const out: Record<string, Record<string, unknown>[]> = {};
  for (const line of run.lines) {
    const at = line.indexOf(" ");
    if (line.startsWith("──") || at < 0) continue;
    const rows = JSON.parse(line.slice(at + 1)) as Record<string, unknown>[];
    out[line.slice(0, at)] = rows.filter((r) => r.name_id === undefined || r.name_id === nameId);
  }
  return out;
};


afterAll(async () => {
  for (const ctx of events) await ctx.cleanup();
  await events[0]?.db.graphic.deleteMany({ where: { name: { endsWith: suffix } } });
  await disconnect();
});

describe("layout-flatten on an event with every legacy shape (K16a)", () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  let seq: Record<string, number>;
  let before: Map<number, string>;
  let was: Awaited<ReturnType<typeof stored>>;
  let printable: number[];
  let run: Awaited<ReturnType<typeof runLayoutFlatten>>;
  let dry: Awaited<ReturnType<typeof runLayoutFlatten>>;
  let afterDry: Awaited<ReturnType<typeof stored>>;
  let d21 = 0;
  let d21Before: string[] = [];
  /** What the class's sheet draws, printed through `?classes=`. */
  const classSheet = async (classSeq: number) => {
    const event = await f.db.event.findUniqueOrThrow({ where: { id: f.ctx.eventId } });
    return drawn(JSON.stringify((await buildPrintJob(f.db, event, { classes: String(classSeq) }, { graphicBytes: false })).job.sheets));
  };

  beforeAll(async () => {
    f = await fixture("shapes", ["Blå", "Röd", "Grön", "Gul"]);
    const { db, ctx } = f;
    const png = await sharp({ create: { width: 4, height: 2, channels: 4, background: `#${suffix.slice(0, 6)}` } }).png().toBuffer();
    const graphic = (eventId: bigint | null, name: string) => db.graphic.create({ data: { eventId, name: `${name} ${suffix}`, mime: "image/png", data: png, sizeBytes: png.length, widthPx: 4, heightPx: 2 } });
    const logo = Number((await graphic(ctx.eventId, "logo")).id);
    const clubLogo = Number((await graphic(null, "club logo")).id);
    const main = await f.template("Main", [text("title", "{event}"), image("logo", logo), image("club", clubLogo)]);
    const other = await f.template("Other A4", [text("other", "other furniture")]);
    const a3 = await f.template("A3", [text("a3", "on A3")], { paper: "A3", orientation: "landscape", settings: { ...settings, mapFrame: { x: 8, y: 8, width: 404, height: 281 } } });
    const custom = await f.template("Custom", [text("c", "custom paper")], { paper: "custom", paperWidthMm: 250, paperHeightMm: 300, settings: { ...settings, mapFrame: { x: 8, y: 8, width: 234, height: 284 } } });
    const setters = await f.template("Setters", [text("s", "setter title")], { settings: { ...settings, appearance: big } });
    const plain = await f.template("No objects", []);
    await f.template("Unused", [text("u", "nobody uses this")]);
    const h21 = await db.class.create({ data: { eventId: ctx.eventId, name: "H21", courseId: f.course("Blå").id } });
    d21 = (await db.class.create({ data: { eventId: ctx.eventId, name: "D21", courseId: f.course("Röd").id, printScale: 4000, sheetTemplateId: a3.id } })).seq;
    await db.class.create({ data: { eventId: ctx.eventId, name: "H16", courseId: f.course("Blå").id, printScale: 5000 } });
    const rows: Record<string, { seq: number }> = {
      blue: await f.map("Blå", main.id, { courseId: f.course("Blå").id, objects: [rect("own")], overrides: { printScale: 7500, description: { x: 100, y: 40 } } }),
      bluePart: await f.map("Blå del 2", main.id, { courseId: f.course("Blå").id, sectionIndex: 1 }),
      blueA3: await f.map("Blå A3", a3.id, { courseId: f.course("Blå").id, sortOrder: 3 }),
      red: await f.map("Röd", main.id, { courseId: f.course("Röd").id, windowCenter: { x: -70, y: 5 } }),
      green: await f.map("Grön", other.id, { courseId: f.course("Grön").id, objects: [rect("green own")] }),
      yellow: await f.map("Gul", plain.id, { courseId: f.course("Gul").id, objects: [rect("yellow own")] }),
      yellowCustom: await f.map("Gul special", custom.id, { courseId: f.course("Gul").id, sortOrder: 3 }),
      all: await f.map("Alla", main.id, { kind: "all_controls" }),
      setter1: await f.map("Utsättare 1", setters.id, { kind: "setter", props: f.group, overrides: { controlNames: true } }),
      setter2: await f.map("Utsättare 2", setters.id, { kind: "setter", props: { ...f.group, setter: 2 } }),
      setterOfCourse: await f.map("Blå · Utsättare", main.id, { kind: "setter", courseId: f.course("Blå").id, props: f.group }),
      classOwn: await f.map("Blå H21", main.id, { courseId: f.course("Blå").id, classId: h21.id }),
      bare: await f.map("Utan mall", null, { courseId: f.course("Röd").id, sortOrder: 5, objects: [rect("stranded")] }),
      empty: await f.map("Tom", null, { courseId: f.course("Röd").id, sortOrder: 6 }),
      broken: await f.map("Trasig", main.id, { courseId: f.course("Grön").id, sortOrder: 7, overrides: { printScale: "big" } }),
    };
    seq = Object.fromEntries(Object.entries(rows).map(([k, r]) => [k, r.seq]));
    // Shared through K6 before the flatten: one on every course, one on Grön alone, one for All controls.
    const share = (object: CourseMapObject, scope: unknown, z: number) => db.pageObject.create({ data: { eventId: ctx.eventId, object: object as never, scope: scope as never, paper: "A4-portrait", z } });
    await share(text("k6", "shared before"), { courses: "all" }, 3);
    await share(text("k6all", "on all controls"), { courses: [], allControls: true }, -1);
    printable = Object.entries(seq).filter(([k]) => !["bare", "empty", "broken"].includes(k)).map(([, s]) => s);
    before = await sheets(ctx, printable);
    was = await stored(ctx);
    d21Before = await classSheet(d21);
    dry = await runLayoutFlatten(db, { eventIds: [ctx.eventId], dryRun: true });
    afterDry = await stored(ctx);
    run = await runLayoutFlatten(db, { eventIds: [ctx.eventId], dryRun: false });
  }, 180_000);

  it("a dry run writes nothing and says what the run then does", () => {
    expect(afterDry).toEqual(was);
    expect(dry.events[0]!.written).toEqual({ maps: 0, pageObjects: 0, overprint: false });
    expect(dry.events[0]!.plan).toEqual(run.events[0]!.plan);
    expect({ ...dry.events[0]!, dryRun: false, written: run.events[0]!.written }).toEqual(run.events[0]);
  });

  it("the plan: what is lifted, what is copied and why", () => {
    const plan = run.events[0]!.plan!;
    const of = (key: string) => plan.rows.find((p) => p.seq === seq[key])!;
    // Main's furniture is on Blå (two parts), Röd and All controls. Grön has a map on it too, which does not parse, so the set lists its courses.
    expect(plan.shared.map((s) => [s.paper, s.scope, s.rows, s.objects.map((o) => o.z)])).toEqual([
      ["A4-portrait", { courses: [f.course("Blå").id, f.course("Röd").id], allControls: true }, [seq.blue, seq.bluePart, seq.red, seq.all], [-4, -3, -2]],
      ["A4-portrait", { courses: [], setter: true }, [seq.setter1, seq.setter2], [-2]],
    ]);
    expect(Object.fromEntries(Object.keys(seq).map((k) => [k, [of(k).form, of(k).set ?? of(k).copy ?? null]]))).toEqual({
      blue: ["flatten", 0], bluePart: ["flatten", 0], red: ["flatten", 0], all: ["flatten", 0],
      // Grön's other map does not parse and is on the same paper: Grön's furniture is not shared towards it.
      blueA3: ["flatten", "single"], green: ["flatten", "unreadableMap"], yellow: ["flatten", null], yellowCustom: ["flatten", "single"],
      setter1: ["flatten", 1], setter2: ["flatten", 1], setterOfCourse: ["flatten", "setterOfCourse"], classOwn: ["flatten", "class"],
      bare: ["noTemplate", null], empty: ["noTemplate", null], broken: ["unreadable", null],
    });
    expect(of("bare").holdsData).toBe(true);
    expect(of("empty").holdsData).toBeUndefined();
    expect(of("setter1").showNames).toBe(true);
    // Grön was copied and draws an object shared before the run: the one case where the order changes.
    expect(of("green").reordered).toBe(1);
    expect(plan.rows.filter((p) => p.reordered).map((p) => p.seq)).toEqual([seq.green]);
  });

  it("every map prints the sheet it printed (the print job is equal), but for the one whose copies moved above a shared object", async () => {
    const after = await sheets(f.ctx, printable);
    for (const s of printable) if (s !== seq.green) expect(after.get(s), `map ${s}`).toBe(before.get(s));
    expect(drawn(before.get(seq.green)!)).toEqual(["other furniture", "shared before", "green own"]);
    expect(drawn(after.get(seq.green)!)).toEqual(["shared before", "other furniture", "green own"]);
    // What the lifted maps draw: the furniture under what was shared before, then their own.
    expect(drawn(after.get(seq.blue)!)).toEqual(["{event}", "logo", "club", "shared before", "own"]);
    expect(drawn(after.get(seq.all)!)).toEqual(["{event}", "logo", "club", "on all controls"]);
    expect(drawn(after.get(seq.classOwn)!)).toEqual(["{event}", "logo", "club"]);
    expect(drawn(after.get(seq.setterOfCourse)!)).toEqual(["{event}", "logo", "club"]);
  });

  it("the legacy columns, the templates and the classes are as they were; only layouts, tokens, Show names and shared objects are written", async () => {
    const now = await stored(f.ctx);
    expect(now.anchors).toEqual(was.anchors);
    expect(now.templates).toEqual(was.templates);
    expect(now.classes).toEqual(was.classes);
    expect(now.overprint).toEqual({});
    const flat = new Set(run.events[0]!.plan!.rows.filter((p) => p.form === "flatten").map((p) => p.seq));
    for (const row of now.written) {
      const old = was.written.find((r) => r.seq === row.seq)!;
      if (!flat.has(row.seq)) expect(row, `map ${row.seq}`).toEqual(old);
      else {
        expect(row.layout, `map ${row.seq}`).not.toBeNull();
        expect(row.version).not.toBe(old.version);
        expect(row.props).toEqual(row.seq === seq.setter1 ? { ...(old.props as object), controlNames: true } : old.props);
      }
    }
    // The setter maps keep the sizes their template had: the event's maps differ, so nothing moves to the event.
    expect(run.events[0]!.plan!.overprint).toEqual({ outcome: "mixed", set: null });
    expect(courseMapLayoutSchema.parse(now.written.find((r) => r.seq === seq.setter2)!.layout).appearance).toEqual(big);
    expect(courseMapLayoutSchema.parse(now.written.find((r) => r.seq === seq.blue)!.layout).appearance).toBeUndefined();
    expect(run.events[0]!.written).toEqual({ maps: 12, pageObjects: 4, overprint: false });
    // The shared objects made before the run are untouched.
    for (const o of was.pageObjects) expect(now.pageObjects.find((p) => p.id === o.id)).toEqual(o);
    expect(now.pageObjects).toHaveLength(was.pageObjects.length + 4);
  });

  it("the report: the classes whose override stops applying, where the images' graphics live, unused templates, what the guard would refuse", () => {
    const report = run.events[0]!;
    // D21 runs Röd, whose map is made flat; H16 runs Blå likewise. H21 has no override.
    expect(report.classOverrides).toEqual([{ name: "D21", printScale: 4000, ownTemplate: true }, { name: "H16", printScale: 5000, ownTemplate: false }]);
    expect(report.images.map((i) => [i.home, i.objects])).toEqual([["event", 3], ["club", 3]]);
    expect(report.unusedTemplates).toEqual([{ name: "Unused", objects: 1 }]);
    expect(report.blocked).toEqual({ maps: [seq.bare, seq.broken], classOverrides: 2, classMaps: 1 });
    expect(report.error).toBeUndefined();
  });

  it("a class with a stored override and no map of its own prints its course's map after the run (the one print that changes, and the report names it)", async () => {
    // Before: the class's own template (A3) took the place of the course's. After: Röd's map as it is.
    expect(d21Before).toEqual(["on A3"]);
    expect(await classSheet(d21)).toEqual(["{event}", "logo", "club", "shared before"]);
  });

  it("a second run changes nothing: no token moves, no shared object is made", async () => {
    const first = await stored(f.ctx);
    const again = await runLayoutFlatten(f.db, { eventIds: [f.ctx.eventId], dryRun: false });
    expect(again.events[0]!.written).toEqual({ maps: 0, pageObjects: 0, overprint: false });
    expect(again.events[0]!.plan!.shared).toEqual([]);
    expect(again.events[0]!.plan!.rows.filter((p) => p.form === "flatten")).toEqual([]);
    expect(await stored(f.ctx)).toEqual(first);
    expect(again.unreadable).toBe(1);
  });
});

describe("layout-flatten: the plain case, sizes, and which events a run takes (K16a)", () => {
  it("the production-like event: one template, sizes of its own on every map; they become the event's and a course added after draws the furniture once", async () => {
    const f = await fixture("plain", ["Blå", "Röd"]);
    const { db, ctx } = f;
    const main = await f.template("Main", [text("title", "{event}"), text("scale", "{scale}")], { settings: { ...settings, appearance: { ...big, purple: "#ff00ff" } } });
    const blue = await f.map("Blå", main.id, { courseId: f.course("Blå").id, overrides: { printScale: 4000, description: { visible: false } } });
    const red = await f.map("Röd", main.id, { courseId: f.course("Röd").id });
    const all = await f.map("Alla", main.id, { kind: "all_controls", overrides: { printScale: 5000 } });
    const seqs = [blue.seq, red.seq, all.seq];
    const before = await sheets(ctx, seqs);
    const run = await runLayoutFlatten(db, { eventIds: [ctx.eventId], dryRun: false });
    expect(run).toMatchObject({ failed: 0, unreadable: 0 });
    const plan = run.events[0]!.plan!;
    expect(plan.shared.map((s) => s.scope)).toEqual([{ courses: "all", allControls: true }]);
    expect(plan.overprint).toEqual({ outcome: "moved", set: { circle: 1.2, number: 1.5 } });
    expect(plan.rows.map((p) => p.purpleDropped)).toEqual([true, true, true]);
    expect((await db.event.findUniqueOrThrow({ where: { id: ctx.eventId } })).overprint).toEqual({ circle: 1.2, number: 1.5 });
    expect(run.events[0]!.written).toEqual({ maps: 3, pageObjects: 2, overprint: true });
    const after = await sheets(ctx, seqs);
    for (const s of seqs) expect(after.get(s), `map ${s}`).toBe(before.get(s));
    for (const row of await db.courseMap.findMany({ where: { eventId: ctx.eventId } })) expect(courseMapLayoutSchema.parse(row.layout)).not.toHaveProperty("appearance");

    // A course made after the run gets its map from the product's own creator (`layout.autoSheets`, K7b): the
    // event's most common layout, so the same paper, and the lifted furniture drawn once.
    const c31 = await db.control.findFirstOrThrow({ where: { eventId: ctx.eventId, codes: "31" } });
    const green = await db.course.create({ data: { eventId: ctx.eventId, name: "Grön", lengthM: 1000, climbM: 10, courseControls: { create: [{ position: 1, controlId: c31.id }] } } });
    const made = await makeCaller(ctx.event).layout.autoSheets({ courseId: green.seq });
    expect(made.createdSheets).toHaveLength(1);
    const added = await db.courseMap.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: made.createdSheets[0] } });
    expect(added).toMatchObject({ overrides: {}, objects: [] });
    expect(courseMapLayoutSchema.parse(added.layout).objects).toEqual([]);
    expect(drawn((await sheets(ctx, [added.seq])).get(added.seq)!)).toEqual(["{event}", "{scale}"]);
    // And the run has nothing more to do, the new row included.
    expect((await runLayoutFlatten(db, { eventIds: [ctx.eventId], dryRun: false })).events[0]!.written).toEqual({ maps: 0, pageObjects: 0, overprint: false });
  }, 120_000);

  it("the copy shapes print as before: a course on two templates of one paper, setter maps that differ, a map with its own layout on the paper, a removed course's map", async () => {
    const f = await fixture("copies", ["Blå", "Röd", "Grön", "Gul", "Struken"]);
    const { db, ctx } = f;
    const main = await f.template("Main", [text("title", "main furniture"), rect("main box")]);
    const other = await f.template("Other", [text("other", "other furniture")]);
    const rows = {
      blue: await f.map("Blå", main.id, { courseId: f.course("Blå").id, objects: [rect("blue own")] }),
      blue2: await f.map("Blå 2", other.id, { courseId: f.course("Blå").id, sortOrder: 3 }),
      red: await f.map("Röd", main.id, { courseId: f.course("Röd").id, overrides: { printScale: 7500 } }),
      green: await f.map("Grön", main.id, { courseId: f.course("Grön").id, objects: [rect("green own")] }),
      yellow: await f.map("Gul", main.id, { courseId: f.course("Gul").id }),
      struck: await f.map("Struken", main.id, { courseId: f.course("Struken").id }),
      all: await f.map("Alla", main.id, { kind: "all_controls" }),
      setter1: await f.map("Utsättare 1", main.id, { kind: "setter", props: f.group }),
      setter2: await f.map("Utsättare 2", other.id, { kind: "setter", props: { ...f.group, setter: 2 } }),
    };
    // Röd has a second map that has its own layout already, on the same paper (as a map made after K7 has).
    const redRow = await db.courseMap.findUniqueOrThrow({ where: { id: rows.red.id }, include: { template: true } });
    const redFlat = await f.map("Röd 2", null, { courseId: f.course("Röd").id, sortOrder: 3, layout: { ...ownLayoutOfRow(redRow), objects: [rect("flat own")] } });
    await db.course.update({ where: { id: f.course("Struken").id }, data: { removed: true } });
    // Shared before the run, on Grön alone: the furniture goes under it.
    await db.pageObject.create({ data: { eventId: ctx.eventId, object: text("k6", "shared before") as never, scope: { courses: [f.course("Grön").id] }, paper: "A4-portrait", z: 0 } });
    const seq = Object.fromEntries(Object.entries({ ...rows, redFlat }).map(([k, r]) => [k, r.seq]));
    // The removed course's map is printed by number like any map.
    const printable = Object.values(seq);
    const before = await sheets(ctx, printable);
    const run = await runLayoutFlatten(db, { eventIds: [ctx.eventId], dryRun: false });
    expect(run).toMatchObject({ failed: 0, unreadable: 0 });
    const plan = run.events[0]!.plan!;
    const of = (key: string) => plan.rows.find((p) => p.seq === seq[key])!;
    // Main's furniture is shared by the courses that have no other map on the paper, and All controls.
    expect(plan.shared.map((s) => [s.scope, s.rows, s.objects.map((o) => o.z)])).toEqual([[{ courses: [f.course("Grön").id, f.course("Gul").id], allControls: true }, [seq.green, seq.yellow, seq.all], [-2, -1]]]);
    expect(Object.fromEntries(Object.keys(seq).map((k) => [k, [of(k).form, of(k).set ?? of(k).copy ?? null]]))).toEqual({
      blue: ["flatten", "otherTemplate"], blue2: ["flatten", "otherTemplate"],
      red: ["flatten", "flatMap"], redFlat: ["flat", null],
      green: ["flatten", 0], yellow: ["flatten", 0], all: ["flatten", 0],
      struck: ["flatten", "courseNotNamed"],
      setter1: ["flatten", "setterMapsDiffer"], setter2: ["flatten", "setterMapsDiffer"],
    });
    expect(plan.rows.filter((p) => p.reordered)).toEqual([]);
    const after = await sheets(ctx, printable);
    for (const n of printable) expect(after.get(n), `map ${n}`).toBe(before.get(n));
    expect(drawn(after.get(seq.blue)!)).toEqual(["main furniture", "main box", "blue own"]);
    expect(drawn(after.get(seq.blue2)!)).toEqual(["other furniture"]);
    expect(drawn(after.get(seq.redFlat)!)).toEqual(["flat own"]);
    expect(drawn(after.get(seq.green)!)).toEqual(["main furniture", "main box", "shared before", "green own"]);
    expect(drawn(after.get(seq.setter2)!)).toEqual(["other furniture"]);
    expect(drawn(after.get(seq.struck)!)).toEqual(["main furniture", "main box"]);
    // The map that had its own layout is as it was stored.
    expect((await db.courseMap.findUniqueOrThrow({ where: { id: redFlat.id } })).version).toBe(redFlat.version);
  }, 180_000);

  it("an event with sizes of its own and objects shared before: the furniture goes on every course under them, the maps keep their sizes, the event's are left alone", async () => {
    const f = await fixture("sized", ["Blå", "Röd"]);
    const { db, ctx } = f;
    const main = await f.template("Main", [text("title", "main furniture"), rect("main box")], { settings: { ...settings, appearance: big } });
    const blue = await f.map("Blå", main.id, { courseId: f.course("Blå").id, objects: [rect("blue own")] });
    const red = await f.map("Röd", main.id, { courseId: f.course("Röd").id });
    const all = await f.map("Alla", main.id, { kind: "all_controls" });
    const share = (object: CourseMapObject, scope: unknown, z: number) => db.pageObject.create({ data: { eventId: ctx.eventId, object: object as never, scope: scope as never, paper: "A4-portrait", z } });
    await share(text("under", "shared low"), { courses: "all" }, -3);
    await share(text("over", "shared on Blå"), { courses: [f.course("Blå").id] }, 2);
    await db.event.update({ where: { id: ctx.eventId }, data: { overprint: { circle: 2 } } });
    const seqs = [blue.seq, red.seq, all.seq];
    const before = await sheets(ctx, seqs);
    const run = await runLayoutFlatten(db, { eventIds: [ctx.eventId], dryRun: false });
    const plan = run.events[0]!.plan!;
    expect(plan.shared.map((s) => [s.scope, s.objects.map((o) => o.z)])).toEqual([[{ courses: "all", allControls: true }, [-5, -4]]]);
    expect(plan.overprint).toEqual({ outcome: "eventHasSizes", set: null });
    expect(run.events[0]!.written).toEqual({ maps: 3, pageObjects: 2, overprint: false });
    const after = await sheets(ctx, seqs);
    for (const n of seqs) expect(after.get(n), `map ${n}`).toBe(before.get(n));
    expect(drawn(after.get(blue.seq)!)).toEqual(["main furniture", "main box", "shared low", "shared on Blå", "blue own"]);
    expect(drawn(after.get(all.seq)!)).toEqual(["main furniture", "main box"]);
    expect((await db.event.findUniqueOrThrow({ where: { id: ctx.eventId } })).overprint).toEqual({ circle: 2 });
    for (const row of await db.courseMap.findMany({ where: { eventId: ctx.eventId } })) expect(courseMapLayoutSchema.parse(row.layout).appearance).toEqual(big);
  }, 120_000);

  it("a template whose scale no map may store: the dry run and the run both leave its maps and name them; nothing fails", async () => {
    const f = await fixture("unwritable", ["Blå", "Röd"]);
    const { db, ctx } = f;
    const far = await f.template("Far", [text("title")], { printScale: 150_000 });
    const main = await f.template("Main", [text("title")]);
    const blue = await f.map("Blå", far.id, { courseId: f.course("Blå").id });
    await f.map("Röd", main.id, { courseId: f.course("Röd").id });
    // It prints today.
    expect(JSON.parse((await sheets(ctx, [blue.seq])).get(blue.seq)!)).toHaveLength(1);
    const dry = await runLayoutFlatten(db, { eventIds: [ctx.eventId], dryRun: true });
    const run = await runLayoutFlatten(db, { eventIds: [ctx.eventId], dryRun: false });
    for (const r of [dry, run]) {
      expect(r).toMatchObject({ failed: 0, unreadable: 1 });
      expect(r.events[0]!.plan!.rows.map((p) => [p.name, p.form])).toEqual([["Blå", "unreadable"], ["Röd", "flatten"]]);
      expect(r.events[0]!.plan!.rows[0]!.why).toMatch(/^printScale: /);
    }
    expect(dry.events[0]!.plan).toEqual(run.events[0]!.plan);
    expect(run.events[0]!.written).toEqual({ maps: 1, pageObjects: 0, overprint: false });
    expect((await db.courseMap.findUniqueOrThrow({ where: { id: blue.id } })).layout).toBeNull();
    // The preflight lists the template, so the operator sees it before the dry run does.
    expect(preflight(ctx.event.nameId).template_columns).toEqual([{ name_id: ctx.event.nameId, name: "Far", print_scale: 150_000, paper: "A4", paper_width_mm: null, paper_height_mm: null }]);
  }, 120_000);

  it("a map the run leaves prints as before: the others' sizes are not made the event's while it would follow them", async () => {
    const f = await fixture("left_sizes", ["Blå", "Röd"]);
    const { db, ctx } = f;
    const sized = await f.template("Sized", [text("title")], { settings: { ...settings, appearance: big } });
    const far = await f.template("Far", [text("far")], { printScale: 150_000 });
    const blue = await f.map("Blå", sized.id, { courseId: f.course("Blå").id });
    const red = await f.map("Röd", far.id, { courseId: f.course("Röd").id });
    const before = await sheets(ctx, [blue.seq, red.seq]);
    const run = await runLayoutFlatten(db, { eventIds: [ctx.eventId], dryRun: false });
    expect(run.events[0]!.plan!.rows.map((p) => p.form)).toEqual(["flatten", "unreadable"]);
    expect(run.events[0]!.plan!.overprint).toEqual({ outcome: "leftMap", set: null });
    expect((await db.event.findUniqueOrThrow({ where: { id: ctx.eventId } })).overprint).toEqual({});
    const after = await sheets(ctx, [blue.seq, red.seq]);
    expect(after.get(blue.seq)).toBe(before.get(blue.seq));
    expect(after.get(red.seq)).toBe(before.get(red.seq));
  }, 120_000);

  it("a class with a stored scale prints a map that is unreadable for its scale alone: its sizes count, and the class's print is the same after", async () => {
    const f = await fixture("class_scale", ["Blå", "Röd"]);
    const { db, ctx } = f;
    const sized = await f.template("Sized", [text("title")], { settings: { ...settings, appearance: big } });
    const plain = await f.template("Plain", [text("plain")]);
    const blue = await f.map("Blå", sized.id, { courseId: f.course("Blå").id });
    // Röd's map does not read for its own scale; H21 runs Röd with a scale of its own and prints it at that.
    const red = await f.map("Röd", plain.id, { courseId: f.course("Röd").id, overrides: { printScale: "big" } });
    const h21 = await db.class.create({ data: { eventId: ctx.eventId, name: "H21", courseId: f.course("Röd").id, printScale: 5000 } });
    const classJob = async () => {
      const event = await db.event.findUniqueOrThrow({ where: { id: ctx.eventId } });
      return JSON.stringify((await buildPrintJob(db, event, { classes: String(h21.seq) }, { graphicBytes: false })).job.sheets);
    };
    const before = { blue: (await sheets(ctx, [blue.seq])).get(blue.seq), h21: await classJob() };
    expect(drawn(before.h21)).toEqual(["plain"]);
    const run = await runLayoutFlatten(db, { eventIds: [ctx.eventId], dryRun: false });
    const plan = run.events[0]!.plan!;
    expect(plan.rows.map((p) => [p.seq, p.form])).toEqual([[blue.seq, "flatten"], [red.seq, "unreadable"]]);
    // Blå's sizes are the only converted map's, but Röd's map prints for H21 at the default: nothing is moved.
    expect(plan.overprint).toEqual({ outcome: "leftMap", set: null });
    expect((await db.event.findUniqueOrThrow({ where: { id: ctx.eventId } })).overprint).toEqual({});
    expect(await classJob()).toBe(before.h21);
    expect((await sheets(ctx, [blue.seq])).get(blue.seq)).toBe(before.blue);
    // Without the class nothing prints Röd's map, and the value moves (a second event, the same maps).
    const g = await fixture("class_scale_none", ["Blå", "Röd"]);
    const gSized = await g.template("Sized", [text("title")], { settings: { ...settings, appearance: big } });
    const gPlain = await g.template("Plain", [text("plain")]);
    await g.map("Blå", gSized.id, { courseId: g.course("Blå").id });
    await g.map("Röd", gPlain.id, { courseId: g.course("Röd").id, overrides: { printScale: "big" } });
    expect((await runLayoutFlatten(g.db, { eventIds: [g.ctx.eventId], dryRun: false })).events[0]!.plan!.overprint.outcome).toBe("moved");
  }, 180_000);

  it("classes with a stored template: a left map they print keeps its page (no set names its course there), and the report names a class by the print's rule", async () => {
    const f = await fixture("class_prints", ["Blå", "Röd", "Gul"]);
    const { db, ctx } = f;
    const main = await f.template("Main", [text("title", "main furniture")]);
    const own = await f.template("Class", [text("k", "class furniture")]);
    // On A3, so that it is the class's template (A4) that puts Röd's unreadable map on Main's paper.
    const far = await f.template("Far", [text("far", "far furniture")], { printScale: 150_000, paper: "A3", orientation: "landscape", settings: { ...settings, mapFrame: { x: 8, y: 8, width: 404, height: 281 } } });
    const blue = await f.map("Blå", main.id, { courseId: f.course("Blå").id });
    await f.map("Blå utan mall", null, { courseId: f.course("Blå").id, sortOrder: 3 });
    const red = await f.map("Röd", main.id, { courseId: f.course("Röd").id });
    await f.map("Röd trasig", far.id, { courseId: f.course("Röd").id, sortOrder: 3 });
    const yellow = await f.map("Gul", main.id, { courseId: f.course("Gul").id });
    const cls = (name: string, course: string, data: Record<string, unknown>) => db.class.create({ data: { eventId: ctx.eventId, name, courseId: f.course(course).id, ...data } });
    // H21 runs Blå and D21 runs Röd, each with a stored template of its own on A4: they print their course's left map through it.
    const h21 = await cls("H21", "Blå", { sheetTemplateId: own.id });
    const d21 = await cls("D21", "Röd", { sheetTemplateId: own.id });
    // H16 runs Gul with a stored scale and has an old row, but for Blå: the print does not use it. D16 runs Gul and has an old row for Gul that cannot print.
    const h16 = await cls("H16", "Gul", { printScale: 5000 });
    const d16 = await cls("D16", "Gul", { printScale: 4000 });
    await f.map("Blå H16", main.id, { courseId: f.course("Blå").id, classId: h16.id });
    await f.map("Gul D16", null, { courseId: f.course("Gul").id, classId: d16.id });
    // D10 runs Gul with a stored scale and an old row of its own for Gul that prints: its override is not what the flatten ends.
    const d10 = await cls("D10", "Gul", { printScale: 3000 });
    await f.map("Gul D10", main.id, { courseId: f.course("Gul").id, classId: d10.id });
    /** Every sheet a class prints, as what each draws. */
    const classSheets = async (classSeq: number) => {
      const event = await db.event.findUniqueOrThrow({ where: { id: ctx.eventId } });
      const { job } = await buildPrintJob(db, event, { classes: String(classSeq) }, { graphicBytes: false });
      return (job.sheets as { objects: CourseMapObject[] }[]).map((s) => texts(s.objects));
    };
    const before = { h21: await classSheets(h21.seq), d21: await classSheets(d21.seq) };
    // Through the class's template both of the course's maps print, the left one too.
    expect(before.h21).toEqual([["class furniture"], ["class furniture"]]);
    expect(before.d21).toEqual([["class furniture"], ["class furniture"]]);
    const pre = preflight(ctx.event.nameId);
    expect(pre.class_overrides_without_map!.map((c) => c.class)).toEqual(["D16", "D21", "H16", "H21"]);

    const run = await runLayoutFlatten(db, { eventIds: [ctx.eventId], dryRun: false });
    const plan = run.events[0]!.plan!;
    const of = (name: string) => plan.rows.find((p) => p.name === name)!;
    // Main's furniture would be on every course; Blå and Röd each have a left map a class prints on A4, so only Gul's is left, alone.
    expect(plan.shared).toEqual([]);
    expect(["Blå", "Blå utan mall", "Röd", "Röd trasig", "Gul"].map((n) => [of(n).form, of(n).copy ?? null])).toEqual([
      ["flatten", "noTemplateMap"], ["noTemplate", null], ["flatten", "unreadableMap"], ["unreadable", null], ["flatten", "single"],
    ]);
    // The left maps print for their classes what they printed; the converted map prints as the course's (the override stops applying, as reported).
    expect((await classSheets(h21.seq))[1]).toEqual(before.h21[1]);
    expect((await classSheets(d21.seq))[1]).toEqual(before.d21[1]);
    expect((await classSheets(h21.seq))[0]).toEqual(["main furniture"]);
    expect(run.events[0]!.classOverrides.map((c) => c.name)).toEqual(["H21", "D21", "H16", "D16"]);
    expect([blue.seq, red.seq, yellow.seq].every((n) => plan.rows.find((p) => p.seq === n)!.form === "flatten")).toBe(true);
  }, 180_000);

  it("the event's sizes are read under a lock: a change of them that is being saved is waited for, and kept", async () => {
    const f = await fixture("sizes_lock", ["Blå", "Röd"]);
    const { db, ctx } = f;
    const sized = await f.template("Sized", [text("title")], { settings: { ...settings, appearance: big } });
    await f.map("Blå", sized.id, { courseId: f.course("Blå").id });
    await f.map("Röd", sized.id, { courseId: f.course("Röd").id });
    // Someone sets the event's sizes; the transaction is open while the flatten starts.
    let saved!: () => void;
    const holding = new Promise<void>((done) => (saved = done));
    let commit!: () => void;
    const gate = new Promise<void>((go) => (commit = go));
    const other = db.$transaction(
      async (tx) => {
        await tx.event.update({ where: { id: ctx.eventId }, data: { overprint: { circle: 2 } } });
        saved();
        await gate;
      },
      { timeout: 30_000 },
    );
    await holding;
    const flatten = runLayoutFlatten(db, { eventIds: [ctx.eventId], dryRun: false });
    const first = await Promise.race([flatten.then(() => "done"), new Promise((r) => setTimeout(() => r("waiting"), 1500))]);
    expect(first).toBe("waiting");
    commit();
    await other;
    const run = await flatten;
    // It planned with the value that was saved: the event has sizes, so nothing is moved over them.
    expect(run.events[0]!.plan!.overprint).toEqual({ outcome: "eventHasSizes", set: null });
    expect((await db.event.findUniqueOrThrow({ where: { id: ctx.eventId } })).overprint).toEqual({ circle: 2 });
  }, 120_000);

  it("an event that fails is rolled back whole and the run goes on with the next", async () => {
    const bad = await fixture("fails", ["Blå", "Röd"]);
    const good = await fixture("after_fail", ["Blå"]);
    for (const f of [bad, good]) {
      const main = await f.template("Main", [text("title")]);
      await f.map("Blå", main.id, { courseId: f.course("Blå").id });
      if (f === bad) await f.map(`Refused ${suffix}`, main.id, { courseId: f.course("Röd").id });
    }
    const was = await stored(bad.ctx);
    const db = bad.db;
    await db.$executeRawUnsafe(`CREATE FUNCTION "oxygen"."flatten_test_fail_${suffix}"() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'flatten test: refused'; END $$ LANGUAGE plpgsql`);
    await db.$executeRawUnsafe(`CREATE TRIGGER "flatten_test_fail_${suffix}" BEFORE UPDATE ON "oxygen"."course_maps" FOR EACH ROW WHEN (NEW."name" = 'Refused ${suffix}') EXECUTE FUNCTION "oxygen"."flatten_test_fail_${suffix}"()`);
    try {
      const seen: string[] = [];
      const run = await runLayoutFlatten(db, { eventIds: [bad.ctx.eventId, good.ctx.eventId], dryRun: false, onEvent: (r) => seen.push(r.event.nameId) });
      expect(run.failed).toBe(1);
      expect(run.events.map((e) => [e.event.nameId, e.error === undefined, e.written.maps])).toEqual([[bad.ctx.event.nameId, false, 0], [good.ctx.event.nameId, true, 1]]);
      expect(run.events[0]!.error).toContain("flatten test: refused");
      expect(seen).toEqual([bad.ctx.event.nameId, good.ctx.event.nameId]);
      // The first map of the failed event was written before the second was refused; nothing of it is kept.
      expect(await stored(bad.ctx)).toEqual(was);
      expect((await stored(good.ctx)).written[0]!.layout).not.toBeNull();
    } finally {
      await db.$executeRawUnsafe(`DROP TRIGGER "flatten_test_fail_${suffix}" ON "oxygen"."course_maps"`);
      await db.$executeRawUnsafe(`DROP FUNCTION "oxygen"."flatten_test_fail_${suffix}"()`);
    }
  }, 120_000);

  it("a run without an event takes the live events that have maps; a removed event only when it is named", async () => {
    const live = await fixture("live", ["Blå"]);
    const removed = await fixture("removed", ["Blå"]);
    const mapless = await fixture("mapless", ["Blå"]);
    for (const f of [live, removed]) {
      const main = await f.template("Main", [text("title")]);
      await f.map("Blå", main.id, { courseId: f.course("Blå").id });
    }
    await removed.db.event.update({ where: { id: removed.ctx.eventId }, data: { removed: true } });
    const ids = (await flattenTargets(live.db, null)).map((e) => e.id);
    expect(ids).toContain(live.ctx.eventId);
    expect(ids).not.toContain(removed.ctx.eventId);
    expect(ids).not.toContain(mapless.ctx.eventId);
    expect([...ids].sort((a, b) => (a < b ? -1 : 1))).toEqual(ids);
    expect((await flattenTargets(live.db, [removed.ctx.eventId])).map((e) => [e.id, e.removed])).toEqual([[removed.ctx.eventId, true]]);
    // Named, it is flattened like any event: a one-course event's furniture is on every course.
    const run = await runLayoutFlatten(live.db, { eventIds: [removed.ctx.eventId], dryRun: false });
    expect(run.events[0]!.plan!.shared.map((s) => s.scope)).toEqual([{ courses: "all" }]);
    expect(run.events[0]!.event.removed).toBe(true);
    const row = await removed.db.courseMap.findFirstOrThrow({ where: { eventId: removed.ctx.eventId }, include: { template: true } });
    expect(ownLayoutOfRow(row).objects).toEqual([]);
  }, 120_000);
});

describe("layout-flatten as it is run: the CLI and the preflight job (K16a)", () => {
  it("the preflight before and after, a dry run, the run, and a run with nothing left", async () => {
    const f = await fixture("cli", ["Blå", "Röd"]);
    const { db, ctx } = f;
    const nameId = ctx.event.nameId;
    const main = await f.template("Main", [text("title", "{event}"), image("gone", 2_000_000_000)], { settings: { ...settings, appearance: big } });
    const other = await f.template("Other", [text("other")], { settings: { ...settings, appearance: big } });
    const h21 = await db.class.create({ data: { eventId: ctx.eventId, name: "H21", courseId: f.course("Blå").id } });
    await db.class.create({ data: { eventId: ctx.eventId, name: "D21", courseId: f.course("Röd").id, printScale: 4000 } });
    await f.map("Blå", main.id, { courseId: f.course("Blå").id });
    await f.map("Blå 2", other.id, { courseId: f.course("Blå").id, sortOrder: 3 });
    await f.map("Röd", main.id, { courseId: f.course("Röd").id });
    await f.map("Blå H21", main.id, { courseId: f.course("Blå").id, classId: h21.id });
    await f.map("Blå · Utsättare", main.id, { kind: "setter", courseId: f.course("Blå").id, props: f.group });
    const broken = await f.map("Trasig", main.id, { courseId: f.course("Röd").id, sortOrder: 4, objects: {} });
    await db.pageObject.create({ data: { eventId: ctx.eventId, object: text("k6") as never, scope: { courses: "all" }, paper: "A4-portrait", z: 2 } });
    await db.eventLease.create({ data: { eventId: ctx.eventId, holderNodeId: `box-${suffix}` } });

    const pre = preflight(nameId);
    expect(pre.k_migrations!.map((m) => m.applied)).toEqual([true, true, true, true]);
    expect(pre.unfinished_migrations).toEqual([]);
    expect(pre.maps_by_form).toEqual([{ name_id: nameId, flat: 0, legacy: 6, without_template: 0 }]);
    expect(pre.map_json_types).toEqual([{ name_id: nameId, seq: broken.seq, name: "Trasig", overrides: "object", objects: "object" }]);
    expect(pre.template_columns).toEqual([]);
    expect(pre.class_maps).toEqual([{ name_id: nameId, maps: 1 }]);
    expect(pre.setter_maps_of_one_course).toEqual([{ name_id: nameId, maps: 1 }]);
    expect(pre.class_overrides_without_map).toEqual([{ name_id: nameId, class: "D21", print_scale: 4000, own_template: false }]);
    expect(pre.sizes_by_event).toMatchObject([{ name_id: nameId, distinct_sizes: 1 }]);
    expect(pre.page_objects).toEqual([{ name_id: nameId, paper: "A4-portrait", objects: 1, min_z: 2 }]);
    expect(pre.same_paper_templates).toMatchObject([{ name_id: nameId, map: "Blå", paper: "A4-portrait", templates: 2, distinct_object_lists: 2 }]);
    expect(pre.images).toEqual([{ name_id: nameId, the_events: 0, the_clubs: 0, another_events: 0, missing: 1 }]);
    expect(pre.active_leases).toMatchObject([{ name_id: nameId, holder_node_id: `box-${suffix}` }]);
    expect(pre.blocked_for_k18_maps).toEqual([{ name_id: nameId, legacy_maps: 6, class_maps: 1 }]);
    expect(pre.blocked_for_k18_class_overrides).toEqual([{ name_id: nameId, classes: 1 }]);

    const dry = cli("--event", nameId, "--dry-run");
    // An unreadable map: the exit code says so, also for a dry run.
    expect(dry.status).toBe(1);
    expect(dry.lines[0]).toBe(`event ${nameId} "${(await db.event.findUniqueOrThrow({ where: { id: ctx.eventId } })).name}" (dry run)`);
    expect(dry.lines).toContain("  maps: 5 to convert, 1 unreadable");
    expect(dry.lines).toContain("  images: 0 graphics drawn (0 the event's, 0 the club's); graphic 2000000000 is missing and draws nothing");
    expect(dry.lines.at(-1)).toBe("layout-flatten dry run: 1 event, nothing written, 0 failed, 1 map unreadable");
    expect((await db.courseMap.findMany({ where: { eventId: ctx.eventId, NOT: { layout: { equals: Prisma.DbNull } } } })).length).toBe(0);

    const run = cli(`--event=${nameId}`);
    expect(run.status).toBe(1);
    // The run says what the dry run said. Blå has a second map on the same paper and Röd one that cannot be read,
    // so the furniture is copied; every readable map had the same sizes, which become the event's.
    expect(run.lines.slice(1, -2)).toEqual(dry.lines.slice(1, -2));
    expect(dry.lines.at(-2)).toBe("  would write: 5 maps, 0 shared objects, the event's overprint sizes");
    expect(run.lines.at(-2)).toBe("  written: 5 maps, 0 shared objects, the event's overprint sizes");
    expect(run.lines.at(-1)).toBe("layout-flatten done: 1 event, 5 maps converted, 0 shared objects made, 1 event given overprint sizes, 0 failed, 1 map unreadable");

    const post = preflight(nameId);
    expect(post.maps_by_form).toEqual([{ name_id: nameId, flat: 5, legacy: 1, without_template: 0 }]);
    expect(post.events_with_overprint).toEqual([{ name_id: nameId, overprint: { circle: 1.2, number: 1.5 } }]);
    // The unreadable map is what still reads its template's sizes.
    expect(post.sizes_by_event).toMatchObject([{ name_id: nameId, distinct_sizes: 1 }]);
    expect(post.blocked_for_k18_maps).toEqual([{ name_id: nameId, legacy_maps: 1, class_maps: 1 }]);

    // Repaired, the last map is converted by the next run, which then exits clean; its furniture is copied.
    await db.courseMap.update({ where: { id: broken.id }, data: { objects: [] } });
    const again = cli("--event", nameId);
    expect(again.status).toBe(0);
    expect(again.lines).toContain("  maps: 1 to convert, 5 with a layout of its own already");
    expect(cli("--event", nameId).lines.slice(-2)).toEqual(["  nothing to do", "layout-flatten done: 1 event, 0 maps converted, 0 shared objects made, 0 events given overprint sizes, 0 failed, 0 maps unreadable"]);
    const last = preflight(nameId);
    expect(last.maps_by_form).toEqual([{ name_id: nameId, flat: 6, legacy: 0, without_template: 0 }]);
    // The class's map and the class's override are still there: the flatten decides neither.
    expect(last.blocked_for_k18_maps).toEqual([{ name_id: nameId, legacy_maps: 0, class_maps: 1 }]);
    expect(last.blocked_for_k18_class_overrides).toEqual([{ name_id: nameId, classes: 1 }]);
  }, 240_000);

  it("refuses and writes nothing: on a venue box, an event that is not there, an argument it does not know (exit 2)", async () => {
    const f = await fixture("refused", ["Blå"]);
    const main = await f.template("Main", [text("title")]);
    await f.map("Blå", main.id, { courseId: f.course("Blå").id });
    const nameId = f.ctx.event.nameId;
    const venue = spawn("npx", ["tsx", "src/cli/layout-flatten.ts", "--event", nameId], "venue");
    expect(venue.status).toBe(2);
    expect(venue.stderr).toContain("venue");
    const unknown = cli("--event", `no-such-event-${suffix}`);
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain(`no-such-event-${suffix}`);
    expect(cli("--event", nameId, "--write").status).toBe(2);
    expect(cli("--event", nameId, "--event", nameId).status).toBe(2);
    expect((await f.db.courseMap.findFirstOrThrow({ where: { eventId: f.ctx.eventId } })).layout).toBeNull();
  }, 120_000);

  it("the run job passes the CLI's arguments and is a dry run unless told to write", () => {
    const job = readFileSync(resolve(api, "../../scripts/gcp/jobs/layout-flatten.js"), "utf8");
    expect(job).toContain('if (process.env.LAYOUT_FLATTEN_WRITE !== "yes") args.push("--dry-run");');
    expect(job).toContain('"dist/cli/layout-flatten.js"');
  });
});
