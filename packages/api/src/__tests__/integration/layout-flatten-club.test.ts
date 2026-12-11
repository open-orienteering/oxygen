/**
 * The conversion of the club's old templates (slice K, K16b; docs/course-layout.md §9 "The library";
 * docs/migrations/2026-layout-model.md "The club's old templates"; research 11-layout-model §4, §5):
 * `convertLegacyClubTemplates`, and `layout-flatten --club`. The library is the club's and the test database is
 * shared, so every row here carries this run's suffix, the conversion is given this file's own old rows
 * (`ids`), and the command is only ever run dry.
 *
 * The pictures are random bytes: no other row of the database can be the same picture by accident.
 */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type ClubTemplateItem, type CourseMapObject, type PageTemplate, courseMapLayoutSchema, defaultMapAppearance } from "@oxygen/shared";
import { applyClubConversion, convertLegacyClubTemplates, planClubConversion, readClubConversion } from "../../club-template-conversion.js";
import { PrismaClient } from "../../generated/prisma/client.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";
import { makeCaller } from "../helpers/caller.js";

const suffix = randomBytes(4).toString("hex");
const named = (name: string) => `${name} ${suffix}`;
const api = resolve(__dirname, "../../..");

let e1: TestEventContext;
let e2: TestEventContext;
let member: { id: string; email: string; displayName: string; isAdmin: boolean; active: boolean };
/** A signed-in club member with no grant on any event: the library's caller. */
let library: ReturnType<typeof makeCaller>;
let inE1: ReturnType<typeof makeCaller>;
let inE2: ReturnType<typeof makeCaller>;

const A = randomBytes(48);
const B = randomBytes(48);
const C = randomBytes(64);
const D = randomBytes(40);
const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const gone = 2_000_000_000 + Number.parseInt(suffix.slice(0, 6), 16);
let g: { club: number; e1SameAsClub: number; e1Logo: number; e2Logo: number; e2Other: number; e2Late: number };
let old: Record<"plain" | "taken" | "dup" | "images" | "again" | "broken", { id: bigint; name: string }>;
let ids: bigint[];
let handDuplicate: { id: string; updatedAt: Date };

const text = (id: string, value = "{event}"): CourseMapObject => ({ id, kind: "text", anchor: "page", x: 10, y: 10, text: value, fontSizeMm: 4, color: "#000000" }) as CourseMapObject;
const image = (id: string, graphicId: number): CourseMapObject => ({ id, kind: "image", anchor: "page", graphicId, x: 10, y: 20, width: 30, height: 10 }) as CourseMapObject;
/** An old club template, as the old library's save wrote it (the procedure went with K17a). */
const oldPayload = (objects: unknown[] = [text("old")]) => ({
  paper: "A4", paperWidthMm: null, paperHeightMm: null, orientation: "portrait", printScale: 7500,
  settings: {
    printMarginMm: 4, mapFrame: { x: 6, y: 6, width: 198, height: 285 },
    description: { visible: false, x: 140, y: 10, cellSizeMm: 7 },
    appearance: { purple: "#a626ff", circleRadiusMm: 3, lineWidthMm: 0.35, numberHeightMm: 4 },
  },
  objects,
});
const oldRow = (name: string, payload: unknown = oldPayload(), uploadedBy: string | null = null) =>
  e1.db.clubMapTemplate.create({ data: { name: named(name), payload: payload as object, uploadedBy }, select: { id: true, name: true } });

/** The old table's rows of this file exactly as stored: the conversion never writes it. */
const oldTable = () =>
  e1.db.$queryRaw<unknown[]>`SELECT id::text, name, payload::text, uploaded_by::text, created_at::text, updated_at::text FROM club_map_templates WHERE name LIKE ${`%${suffix}`} ORDER BY id`;
const clubRows = () => e1.db.clubPageTemplate.findMany({ where: { name: { contains: suffix } }, orderBy: { name: "asc" } });
const graphics = () => e1.db.graphic.findMany({ where: { name: { endsWith: suffix } }, orderBy: { id: "asc" } });
const twinOf = (id: bigint) => e1.db.clubPageTemplate.findUnique({ where: { legacyId: id } });
const mine = (items: ClubTemplateItem[]) => items.filter((i) => i.name.includes(suffix));
const plain = (value: unknown) => JSON.parse(JSON.stringify(value, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v))) as unknown;

/**
 * A template as someone looking at the page sees it: each image by its picture's bytes in place of the graphic's
 * id, an image whose graphic is gone not there. Read from the table, not from the conversion's plan.
 */
async function seen(template: PageTemplate) {
  const rows = await e1.db.graphic.findMany({ where: { id: { in: template.objects.flatMap((o) => (o.kind === "image" ? [BigInt(o.graphicId)] : [])) } }, select: { id: true, data: true, mime: true } });
  const picture = new Map(rows.map((r) => [Number(r.id), `${r.mime} ${sha(r.data)}`]));
  const objects = template.objects.flatMap((o) => (o.kind !== "image" ? [o] : picture.has(o.graphicId) ? [{ ...o, graphicId: picture.get(o.graphicId)! }] : []));
  return { ...template, objects };
}

// ── A map to load a template into: what a setter gets from the template, before and after ───────────────────
let courseId: string;
async function freshMap(ctx: TestEventContext): Promise<number> {
  await ctx.db.courseMap.deleteMany({ where: { eventId: ctx.eventId } });
  const template = await ctx.db.mapTemplate.findFirstOrThrow({ where: { eventId: ctx.eventId } });
  const course = await ctx.db.course.findFirstOrThrow({ where: { eventId: ctx.eventId } });
  return (await ctx.db.courseMap.create({ data: { eventId: ctx.eventId, templateId: template.id, name: "Blå", kind: "course", courseId: course.id } })).seq;
}
/** The map's page after the template replaced what it had: its layout with each image as its picture, object ids aside (a load gives new ones). */
async function loaded(ctx: TestEventContext, caller: ReturnType<typeof makeCaller>, template: ClubTemplateItem["ref"]) {
  const seq = await freshMap(ctx);
  const res = await caller.layout.loadTemplate({ template, target: { map: seq }, mode: "replace" });
  const layout = courseMapLayoutSchema.parse((await ctx.db.courseMap.findFirstOrThrow({ where: { eventId: ctx.eventId, seq } })).layout);
  const page = await seen({ ...layout, objects: layout.objects } as unknown as PageTemplate);
  return { skippedImages: res.skippedImages, page: { ...page, objects: page.objects.map((o) => ({ ...o, id: "" })) } };
}
const pictures = (page: { objects: { kind: string; graphicId?: unknown }[] }) => page.objects.flatMap((o) => (o.kind === "image" ? [o.graphicId] : []));
const png = (bytes: Uint8Array) => `image/png ${sha(bytes)}`;

beforeAll(async () => {
  e1 = await createTestEvent("flatten_club");
  e2 = await createTestEvent("flatten_club_b");
  const db = e1.db;
  member = await db.user.create({ data: { email: `member-${suffix}@flatten-club.example`, displayName: "Member", isAdmin: false, active: true } });
  library = makeCaller(null, { authEnabled: true, authMode: "proxy", user: member, identityEmail: member.email });
  inE1 = makeCaller(e1.event);
  inE2 = makeCaller(e2.event);
  for (const ctx of [e1, e2]) {
    const control = await db.control.create({ data: { eventId: ctx.eventId, codes: "31", xpos: -80, ypos: 0 } });
    const course = await db.course.create({ data: { eventId: ctx.eventId, name: "Blå", lengthM: 2300, climbM: 45, courseControls: { create: [{ position: 1, controlId: control.id }] } } });
    if (ctx === e1) courseId = course.id;
    const settings = { printMarginMm: 3, mapFrame: { x: 8, y: 8, width: 194, height: 281 }, description: { visible: true, x: 150, y: 12, cellSizeMm: 5 }, appearance: defaultMapAppearance };
    await db.mapTemplate.create({ data: { eventId: ctx.eventId, name: "A4", printScale: 10000, settings, objects: [] } });
  }
  const graphic = async (eventId: bigint | null, name: string, data: Buffer) =>
    Number((await db.graphic.create({ data: { eventId, name: named(name), mime: "image/png", data, sizeBytes: data.length, widthPx: 4, heightPx: 2 } })).id);
  g = {
    club: await graphic(null, "club logo", A),
    e1SameAsClub: await graphic(e1.eventId, "the club logo, uploaded to an event", A),
    e1Logo: await graphic(e1.eventId, "sponsor", B),
    e2Logo: await graphic(e2.eventId, "sponsor again", B),
    e2Other: await graphic(e2.eventId, "arena", C),
    e2Late: await graphic(e2.eventId, "late", D),
  };

  await db.clubPageTemplate.create({ data: { name: named("Taken"), payload: { paper: "A3", orientation: "landscape", objects: [] } } });
  old = {
    plain: await oldRow("Plain", oldPayload([text("a"), text("b", "{scale}")]), member.id),
    taken: await oldRow("Taken"),
    dup: await oldRow("Dup"),
    images: await oldRow("Images", oldPayload([text("title"), image("i1", g.club), image("i2", g.e1SameAsClub), image("i3", g.e1Logo), image("i4", g.e2Logo), image("i5", g.e2Other), image("i6", gone), image("i7", g.e1Logo)])),
    again: await oldRow("Again", oldPayload([image("j1", g.e2Logo)])),
    broken: await oldRow("Broken", { ...oldPayload(), paper: "A9" }),
  };
  ids = Object.values(old).map((r) => r.id);
  // A copy someone made by hand in the new library, under the old row's own name: the two tables' names are apart.
  const made = await library.clubTemplate.duplicate({ from: { source: "legacy", id: String(old.dup.id) }, name: old.dup.name });
  handDuplicate = await db.clubPageTemplate.findUniqueOrThrow({ where: { id: made.template.ref.id }, select: { id: true, updatedAt: true } });
});

afterAll(async () => {
  await e1.db.clubPageTemplate.deleteMany({ where: { name: { contains: suffix } } });
  await e1.db.clubMapTemplate.deleteMany({ where: { name: { contains: suffix } } });
  await e1.db.graphic.deleteMany({ where: { name: { endsWith: suffix } } });
  await e1.db.user.deleteMany({ where: { id: member.id } });
  await e1.cleanup();
  await e2.cleanup();
  await disconnect();
});

describe("convertLegacyClubTemplates (K16b)", () => {
  let before: { table: unknown[]; listed: Map<string, ClubTemplateItem>; loadedE1: Awaited<ReturnType<typeof loaded>>; loadedE2: Awaited<ReturnType<typeof loaded>> };
  let dry: Awaited<ReturnType<typeof convertLegacyClubTemplates>>;

  it("before: the library lists each readable old row as an old template; loaded into a map, an event draws the club's pictures and its own", async () => {
    const listed = new Map(mine(await library.clubTemplate.list()).filter((i) => i.ref.source === "legacy").map((i) => [i.ref.id, i]));
    expect([...listed.keys()].sort()).toEqual([old.plain, old.taken, old.dup, old.images, old.again].map((r) => String(r.id)).sort());
    const ref = { source: "legacy" as const, id: String(old.images.id) };
    before = { table: await oldTable(), listed, loadedE1: await loaded(e1, inE1, ref), loadedE2: await loaded(e2, inE2, ref) };
    // i4 and i5 are another event's, i6 is gone.
    expect(before.loadedE1.skippedImages).toBe(3);
    expect(pictures(before.loadedE1.page)).toEqual([png(A), png(A), png(B), png(B)]);
    expect(pictures(before.loadedE2.page)).toEqual([png(A), png(B), png(C)]);
  });

  it("the dry run writes nothing and plans every row: a name, each image, the row that cannot be read", async () => {
    const [rows, pics] = [await clubRows(), await graphics()];
    dry = await convertLegacyClubTemplates(e1.db, { dryRun: true, ids });
    expect(dry).toMatchObject({ dryRun: true, failed: [], unreadable: 1, written: { templates: 0, graphics: 0 } });
    expect(await clubRows()).toEqual(rows);
    expect((await graphics()).map((r) => r.id)).toEqual(pics.map((r) => r.id));
    expect(await oldTable()).toEqual(before.table);

    expect(dry.plan.converted).toBe(0);
    expect(dry.plan.rows.map((p) => [p.id, p.form, p.newName])).toEqual([
      [old.plain.id, "convert", old.plain.name],
      [old.taken.id, "convert", `${old.taken.name} (old)`],
      [old.dup.id, "convert", `${old.dup.name} (old)`],
      [old.images.id, "convert", old.images.name],
      [old.again.id, "convert", old.again.name],
      [old.broken.id, "unreadable", undefined],
    ]);
    expect(dry.plan.rows[5]!.why).toMatch(/paper/);
    expect(dry.plan.rows[3]!.images).toEqual([
      { graphicId: g.club, objects: 1, to: "club", clubId: g.club },
      { graphicId: g.e1SameAsClub, objects: 1, to: "twin", clubId: g.club },
      { graphicId: g.e1Logo, objects: 2, to: "copy", of: g.e1Logo },
      // The same picture, uploaded to another event: one copy.
      { graphicId: g.e2Logo, objects: 1, to: "copy", of: g.e1Logo },
      { graphicId: g.e2Other, objects: 1, to: "copy", of: g.e2Other },
      { graphicId: gone, objects: 1, to: "leftOut" },
    ]);
    expect(dry.plan.rows[4]!.images).toEqual([{ graphicId: g.e2Logo, objects: 1, to: "copy", of: g.e1Logo }]);
    expect(dry.plan.copies).toEqual([g.e1Logo, g.e2Other]);
  });

  it("the run does what the dry run said: a club template per old row with `legacy_id` and who saved it; the old table is as it was", async () => {
    const run = await convertLegacyClubTemplates(e1.db, { dryRun: false, ids });
    expect(plain(run.plan)).toEqual(plain(dry.plan));
    expect(run).toMatchObject({ dryRun: false, failed: [], unreadable: 1, written: { templates: 5, graphics: 2 } });
    expect(await oldTable()).toEqual(before.table);

    const twins = await Promise.all([old.plain, old.taken, old.dup, old.images, old.again].map((r) => twinOf(r.id)));
    expect(twins.map((t) => t?.name)).toEqual([old.plain.name, `${old.taken.name} (old)`, `${old.dup.name} (old)`, old.images.name, old.again.name]);
    expect(twins.map((t) => t?.createdBy)).toEqual([member.id, null, null, null, null]);
    expect(await twinOf(old.broken.id)).toBeNull();
    // The rows the library had are not touched or adopted: the one of the taken name, and the copy made by hand.
    expect(await e1.db.clubPageTemplate.findUniqueOrThrow({ where: { name: named("Taken") } })).toMatchObject({ legacyId: null, payload: { paper: "A3", orientation: "landscape", objects: [] } });
    expect(await e1.db.clubPageTemplate.findUniqueOrThrow({ where: { id: handDuplicate.id } })).toMatchObject({ legacyId: null, name: old.dup.name, updatedAt: handDuplicate.updatedAt });
  });

  it("the images: one club copy per picture with the source's bytes; the club's own graphic stands for its picture; a graphic that is gone is left out", async () => {
    const all = await graphics();
    const club = all.filter((r) => r.eventId === null);
    expect(club.map((r) => sha(r.data)).sort()).toEqual([sha(A), sha(B), sha(C)].sort());
    const copyOf = (bytes: Buffer) => club.find((r) => sha(r.data) === sha(bytes))!;
    expect(copyOf(B)).toMatchObject({ name: named("sponsor"), mime: "image/png", sizeBytes: B.length, widthPx: 4, heightPx: 2 });
    expect(copyOf(C)).toMatchObject({ name: named("arena"), sizeBytes: C.length });
    expect(Number(copyOf(A).id)).toBe(g.club);
    // The events keep their graphics.
    expect(all.filter((r) => r.eventId !== null).map((r) => Number(r.id))).toEqual([g.e1SameAsClub, g.e1Logo, g.e2Logo, g.e2Other, g.e2Late]);

    const b = Number(copyOf(B).id);
    const c = Number(copyOf(C).id);
    const images = (await twinOf(old.images.id))!.payload as unknown as PageTemplate;
    expect(images.objects.map((o) => [o.id, o.kind === "image" ? o.graphicId : null])).toEqual([["title", null], ["i1", g.club], ["i2", g.club], ["i3", b], ["i4", b], ["i5", c], ["i7", b]]);
    expect(((await twinOf(old.again.id))!.payload as unknown as PageTemplate).objects).toEqual([image("j1", b)]);
  });

  it("after: the library shows each template once, with the page it showed before; an image an event could not draw is drawn now", async () => {
    const listed = mine(await library.clubTemplate.list());
    expect(listed.filter((i) => i.ref.source === "legacy")).toEqual([]);
    for (const [id, was] of before.listed) {
      const twin = (await twinOf(BigInt(id)))!;
      const now = listed.filter((i) => i.ref.source === "club" && i.ref.id === twin.id);
      expect(now).toHaveLength(1);
      expect(now[0]!.paper).toBe(was.paper);
      // The same page, picture for picture; only a graphic that is gone drew nothing before either.
      expect(await seen(now[0]!.template)).toEqual(await seen(was.template));
    }
    // The hand duplicate and the row of the taken name are still there, once each.
    expect(listed.filter((i) => i.name === old.dup.name || i.name === named("Taken"))).toHaveLength(2);

    const twin = (await twinOf(old.images.id))!;
    const ref = { source: "club" as const, id: twin.id };
    const [nowE1, nowE2] = [await loaded(e1, inE1, ref), await loaded(e2, inE2, ref)];
    expect(nowE1.skippedImages).toBe(0);
    expect(pictures(nowE1.page)).toEqual([png(A), png(A), png(B), png(B), png(C), png(B)]);
    expect(nowE2.page).toEqual(nowE1.page);
    // But for the images of the other event's graphics, the map is what the old template gave it.
    const without = (page: typeof nowE1.page, drop: number[]) => ({ ...page, objects: page.objects.filter((_o, at) => !drop.includes(at)) });
    expect(without(nowE1.page, [4, 5])).toEqual(before.loadedE1.page);
    expect(without(nowE2.page, [1, 3, 6])).toEqual(before.loadedE2.page);
    // The old reference names nothing any more: the converted row is the template.
    await expect(inE1.layout.loadTemplate({ template: { source: "legacy", id: String(old.images.id) }, target: { map: await freshMap(e1) }, mode: "add" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("a second run converts nothing twice", async () => {
    const [rows, pics] = [await clubRows(), await graphics()];
    const again = await convertLegacyClubTemplates(e1.db, { dryRun: false, ids });
    expect(again.plan).toMatchObject({ converted: 5, copies: [] });
    expect(again.plan.rows.map((p) => [p.id, p.form])).toEqual([[old.broken.id, "unreadable"]]);
    expect(again).toMatchObject({ failed: [], unreadable: 1, written: { templates: 0, graphics: 0 } });
    expect(await clubRows()).toEqual(rows);
    expect((await graphics()).map((r) => r.id)).toEqual(pics.map((r) => r.id));
    expect(await oldTable()).toEqual(before.table);
  });

  it("a converted row is still in the old table; removing the converted template takes its old row", async () => {
    // Every old row, the one that cannot be read too: a conversion deletes none (the old library's own list went with K17a).
    expect((await e1.db.clubMapTemplate.findMany({ where: { id: { in: ids } } })).map((r) => r.id).sort()).toEqual([...ids].sort());
    const twin = (await twinOf(old.again.id))!;
    expect(await library.clubTemplate.remove({ ref: { source: "club", id: twin.id } })).toEqual({ ok: true });
    expect(await e1.db.clubMapTemplate.findUnique({ where: { id: old.again.id } })).toBeNull();
    expect(mine(await library.clubTemplate.list()).some((i) => i.name === old.again.name)).toBe(false);
    // Its picture's club copy stays: club graphics are deleted where they are listed.
    expect((await graphics()).filter((r) => r.eventId === null)).toHaveLength(3);
  });

  it("a row that fails is left alone and the run goes on; the next row makes the copy it needs, and the next run converts the row", async () => {
    const a = await oldRow("Stale A", oldPayload([image("s1", g.e2Late)]));
    const b = await oldRow("Stale B", oldPayload([image("s2", g.e2Late)]));
    const c = await oldRow("Stale C");
    const d = await oldRow("Stale D");
    const own = [a.id, b.id, c.id, d.id];
    const plan = planClubConversion(await readClubConversion(e1.db, own));
    expect(plan.rows.map((p) => p.newName)).toEqual([a.name, b.name, c.name, d.name]);
    expect(plan.copies).toEqual([g.e2Late]);
    // Since the plan: the first row's name is taken, the third row is removed, the fourth converted by another run.
    await e1.db.clubPageTemplate.create({ data: { name: a.name, payload: { paper: "A4", orientation: "portrait", objects: [] } } });
    await e1.db.clubMapTemplate.delete({ where: { id: c.id } });
    await e1.db.clubPageTemplate.create({ data: { name: named("Stale D by another run"), payload: { paper: "A4", orientation: "portrait", objects: [] }, legacyId: d.id } });

    const out = await applyClubConversion(e1.db, plan);
    expect(out.written).toEqual({ templates: 1, graphics: 1 });
    expect(out.failed).toEqual([
      { id: a.id, name: a.name, error: `the name "${a.name}" was taken since the run began` },
      { id: c.id, name: c.name, error: "the old template was removed since the run began" },
      { id: d.id, name: d.name, error: "the old template was converted since the run began" },
    ]);
    expect(await twinOf(a.id)).toBeNull();
    const copies = (await graphics()).filter((r) => r.eventId === null && sha(r.data) === sha(D));
    expect(copies).toHaveLength(1);
    expect(((await twinOf(b.id))!.payload as unknown as PageTemplate).objects).toEqual([image("s2", Number(copies[0]!.id))]);

    // The next run reads afresh: the row gets "(old)", and the club has its picture now.
    const next = await convertLegacyClubTemplates(e1.db, { dryRun: false, ids: own });
    expect(next).toMatchObject({ failed: [], unreadable: 0, written: { templates: 1, graphics: 0 } });
    expect(next.plan.rows.map((p) => [p.id, p.newName, p.images])).toEqual([[a.id, `${a.name} (old)`, [{ graphicId: g.e2Late, objects: 1, to: "twin", clubId: Number(copies[0]!.id) }]]]);
    expect((await graphics()).filter((r) => r.eventId === null && sha(r.data) === sha(D))).toHaveLength(1);
  });

  it("a graphic deleted after the plan fails its row and nothing else", async () => {
    const late = Number((await e1.db.graphic.create({ data: { eventId: e2.eventId, name: named("deleted"), mime: "image/png", data: randomBytes(33), sizeBytes: 33, widthPx: 1, heightPx: 1 } })).id);
    const a = await oldRow("Late A", oldPayload([image("l1", late)]));
    const b = await oldRow("Late B");
    const plan = planClubConversion(await readClubConversion(e1.db, [a.id, b.id]));
    await e1.db.graphic.delete({ where: { id: BigInt(late) } });
    const out = await applyClubConversion(e1.db, plan);
    expect(out).toEqual({ written: { templates: 1, graphics: 0 }, failed: [{ id: a.id, name: a.name, error: `graphic ${late} was deleted since the run began` }] });
    expect(await twinOf(a.id)).toBeNull();
    expect(await twinOf(b.id)).not.toBeNull();
    // The next run converts it without the image.
    const next = await convertLegacyClubTemplates(e1.db, { dryRun: false, ids: [a.id] });
    expect(next.written).toEqual({ templates: 1, graphics: 0 });
    expect(((await twinOf(a.id))!.payload as unknown as PageTemplate).objects).toEqual([]);
  });
  it("a copy made for a row that then fails is rolled back with it: no picture is left in the club's graphics for nothing", async () => {
    const [first, second] = [randomBytes(21), randomBytes(22)];
    const mk = async (name: string, data: Buffer) => Number((await e1.db.graphic.create({ data: { eventId: e2.eventId, name: named(name), mime: "image/png", data, sizeBytes: data.length, widthPx: 1, heightPx: 1 } })).id);
    const [g1, g2] = [await mk("first", first), await mk("second", second)];
    const a = await oldRow("Two A", oldPayload([image("t1", g1), image("t2", g2)]));
    const b = await oldRow("Two B", oldPayload([image("t3", g1)]));
    const plan = planClubConversion(await readClubConversion(e1.db, [a.id, b.id]));
    expect(plan.copies).toEqual([g1, g2]);
    // The first row copies the first picture, then finds the second gone.
    await e1.db.graphic.delete({ where: { id: BigInt(g2) } });
    const out = await applyClubConversion(e1.db, plan);
    expect(out).toEqual({ written: { templates: 1, graphics: 1 }, failed: [{ id: a.id, name: a.name, error: `graphic ${g2} was deleted since the run began` }] });
    const copies = (await graphics()).filter((r) => r.eventId === null && sha(r.data) === sha(first));
    expect(copies).toHaveLength(1);
    // The one copy is the second row's own: the first row's went with its transaction.
    expect(((await twinOf(b.id))!.payload as unknown as PageTemplate).objects).toEqual([image("t3", Number(copies[0]!.id))]);
  });

  it("a club graphic the plan counted on, deleted since, fails the row: no template is stored that names a graphic that is gone while the event still has the picture", async () => {
    const bytes = randomBytes(27);
    const mk = async (eventId: bigint | null, name: string) => Number((await e1.db.graphic.create({ data: { eventId, name: named(name), mime: "image/png", data: bytes, sizeBytes: bytes.length, widthPx: 1, heightPx: 1 } })).id);
    const [club, own] = [await mk(null, "club twin"), await mk(e1.eventId, "its picture")];
    const a = await oldRow("Twin gone", oldPayload([image("w1", own)]));
    const plan = planClubConversion(await readClubConversion(e1.db, [a.id]));
    expect(plan.rows[0]!.images).toEqual([{ graphicId: own, objects: 1, to: "twin", clubId: club }]);
    await e1.db.graphic.delete({ where: { id: BigInt(club) } });
    expect(await applyClubConversion(e1.db, plan)).toEqual({ written: { templates: 0, graphics: 0 }, failed: [{ id: a.id, name: a.name, error: `club graphic ${club} was deleted since the run began` }] });
    expect(await twinOf(a.id)).toBeNull();
    // The next run copies the event's picture.
    const next = await convertLegacyClubTemplates(e1.db, { dryRun: false, ids: [a.id] });
    expect(next.written).toEqual({ templates: 1, graphics: 1 });
  });

  it("the old row is held while it is converted: a removal under way is waited for, and the row then fails as removed", async () => {
    const a = await oldRow("Held");
    const plan = planClubConversion(await readClubConversion(e1.db, [a.id]));
    let started!: () => void;
    let release!: () => void;
    const begun = new Promise<void>((r) => (started = r));
    const gate = new Promise<void>((r) => (release = r));
    const removing = e1.db.$transaction(async (tx) => {
      await tx.clubMapTemplate.delete({ where: { id: a.id } });
      started();
      await gate;
    }, { timeout: 20_000 });
    await begun;
    let settled = false;
    const applying = applyClubConversion(e1.db, plan).then((out) => {
      settled = true;
      return out;
    });
    await new Promise((r) => setTimeout(r, 500));
    // Without the lock the row would still be seen (the removal is not committed) and a twin made of a row that is then gone.
    expect(settled).toBe(false);
    release();
    await removing;
    expect(await applying).toEqual({ written: { templates: 0, graphics: 0 }, failed: [{ id: a.id, name: a.name, error: "the old template was removed since the run began" }] });
    expect(await twinOf(a.id)).toBeNull();
  });

  it("two runs at once convert no row twice; the one that loses a row names it in a line", async () => {
    const bytes = randomBytes(29);
    const pic = Number((await e1.db.graphic.create({ data: { eventId: e2.eventId, name: named("raced"), mime: "image/png", data: bytes, sizeBytes: bytes.length, widthPx: 1, heightPx: 1 } })).id);
    const rows = [];
    for (let i = 0; i < 6; i++) rows.push(await oldRow(`Raced ${i}`, oldPayload([image("r", pic)])));
    const own = rows.map((r) => r.id);
    const runs = await Promise.all([convertLegacyClubTemplates(e1.db, { dryRun: false, ids: own }), convertLegacyClubTemplates(e1.db, { dryRun: false, ids: own })]);
    expect(runs[0].written.templates + runs[1].written.templates).toBe(6);
    expect(await e1.db.clubPageTemplate.count({ where: { legacyId: { in: own } } })).toBe(6);
    const failed = runs.flatMap((r) => r.failed);
    expect(failed.length).toBe(runs[0].plan.rows.length + runs[1].plan.rows.length - 6);
    for (const f of failed) {
      expect(f.error).not.toContain("\n");
      expect(f.error).toMatch(/since the run began|at the same time/);
    }
    // Every converted template names a club graphic that holds the picture (each run may have made its own copy).
    const club = (await graphics()).filter((r) => r.eventId === null && sha(r.data) === sha(bytes)).map((r) => Number(r.id));
    expect(club.length).toBeGreaterThanOrEqual(1);
    expect(club.length).toBe(runs[0].written.graphics + runs[1].written.graphics);
    for (const id of own) expect(club).toContain((((await twinOf(id))!.payload as unknown as PageTemplate).objects[0] as { graphicId: number }).graphicId);
  });

  it("a template larger than a caller may send is converted: the library listed and loaded it before, and does after; it is copied whole, and only replaced by a smaller one", async () => {
    const a = await oldRow("Large", oldPayload(Array.from({ length: 501 }, (_, i) => text(`t${i}`, `${i}`))));
    const was = mine(await library.clubTemplate.list()).find((i) => i.ref.source === "legacy" && i.ref.id === String(a.id))!;
    expect(was.template.objects).toHaveLength(501);
    expect((await loaded(e1, inE1, was.ref)).page.objects).toHaveLength(501);
    const run = await convertLegacyClubTemplates(e1.db, { dryRun: false, ids: [a.id] });
    expect(run).toMatchObject({ failed: [], unreadable: 0, written: { templates: 1, graphics: 0 } });
    const now = mine(await library.clubTemplate.list()).filter((i) => i.name === a.name);
    expect(now.map((i) => i.ref.source)).toEqual(["club"]);
    expect(now[0]!.template).toEqual(was.template);
    const page = await loaded(e1, inE1, now[0]!.ref);
    expect(page.page.objects).toHaveLength(501);
    // The bounds are for what a caller sends: its own page sent back is refused, a rename and a copy are not.
    const id = now[0]!.ref.id;
    await expect(library.clubTemplate.update({ id, template: now[0]!.template })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("at most 500 objects") });
    expect((await library.clubTemplate.update({ id, name: named("Large renamed") })).template.template.objects).toHaveLength(501);
    const copy = await library.clubTemplate.duplicate({ from: { source: "club", id }, name: named("Large copy") });
    expect(copy.template.template.objects).toHaveLength(501);
    expect(copy.skippedImages).toBe(0);
  });

  it("a twin or the name committed while a row's transaction runs fails the row in one line", async () => {
    const page = { paper: "A4", orientation: "portrait", objects: [] };
    const line = "the old template was converted, or its name taken, at the same time";
    /** Carries the row's plan out while another transaction holds `insert` uncommitted: the row's own checks do not see it, the unique index waits for it. */
    const during = async (row: { id: bigint; name: string }, insert: { name: string; legacyId?: bigint }) => {
      const plan = planClubConversion(await readClubConversion(e1.db, [row.id]));
      let started!: () => void;
      let release!: () => void;
      const begun = new Promise<void>((r) => (started = r));
      const gate = new Promise<void>((r) => (release = r));
      const other = e1.db.$transaction(async (tx) => {
        await tx.clubPageTemplate.create({ data: { payload: page, ...insert } });
        started();
        await gate;
      }, { timeout: 20_000 });
      await begun;
      const applying = applyClubConversion(e1.db, plan);
      await new Promise((r) => setTimeout(r, 500));
      release();
      await other;
      return applying;
    };
    const a = await oldRow("Same moment A");
    expect(await during(a, { name: named("Same moment A, by another"), legacyId: a.id })).toEqual({ written: { templates: 0, graphics: 0 }, failed: [{ id: a.id, name: a.name, error: line }] });
    const b = await oldRow("Same moment B");
    expect(await during(b, { name: b.name })).toEqual({ written: { templates: 0, graphics: 0 }, failed: [{ id: b.id, name: b.name, error: line }] });
    // The next run gives the second its "(old)" name; the first has its twin.
    const next = await convertLegacyClubTemplates(e1.db, { dryRun: false, ids: [a.id, b.id] });
    expect(next.plan.rows.map((p) => p.newName)).toEqual([`${b.name} (old)`]);
    expect(next.written.templates).toBe(1);
  });

  it("the run names its tables with their schema: a connection whose search path does not hold it converts as well", async () => {
    const url = new URL(process.env.DATABASE_URL!);
    url.searchParams.set("options", "-c search_path=public");
    const elsewhere = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString(), max: 2 }) });
    try {
      expect(await elsewhere.$queryRaw<{ search_path: string }[]>`SHOW search_path`).toEqual([{ search_path: "public" }]);
      const a = await oldRow("Elsewhere");
      const run = await convertLegacyClubTemplates(elsewhere, { dryRun: false, ids: [a.id] });
      expect(run).toMatchObject({ failed: [], written: { templates: 1, graphics: 0 } });
      expect((await twinOf(a.id))?.name).toBe(a.name);
    } finally {
      await elsewhere.$disconnect();
    }
  });
});

describe("`layout-flatten --club` and the preflight's club lines (K16b)", () => {
  const spawn = (command: string, args: string[], role = "") => {
    const run = spawnSync(command, args, { cwd: api, env: { ...process.env, NODE_ROLE: role }, encoding: "utf8" });
    return { status: run.status, lines: `${run.stdout}`.split("\n").filter(Boolean), stderr: run.stderr };
  };
  const cli = (...args: string[]) => spawn("npx", ["tsx", "src/cli/layout-flatten.ts", ...args]);

  it("the dry run prints the club's old templates and writes nothing; it exits 1 while a row cannot be read", async () => {
    const fresh = await oldRow("Cli", oldPayload([image("c1", g.e2Other), image("c2", gone)]));
    const [rows, pics, table] = [await clubRows(), await graphics(), await oldTable()];
    const run = cli("--club", "--dry-run");
    expect(run.status).toBe(1);
    expect(run.lines.some((l) => l.startsWith("event "))).toBe(false);
    expect(run.lines).toContain("club templates (dry run)");
    expect(run.lines.filter((l) => l.includes(old.broken.name))).toEqual([expect.stringMatching(new RegExp(`^  left as it is: old template ${old.broken.id} "${old.broken.name}" cannot be read \\(paper: .+\\)$`))]);
    const copy = (await graphics()).find((r) => r.eventId === null && sha(r.data) === sha(C))!;
    expect(run.lines).toContain(`  images of "${fresh.name}": graphic ${g.e2Other} is an event's and the club has the same picture (graphic ${copy.id}), which is used; graphic ${gone} is missing, 1 image left out`);
    expect(run.lines.at(-1)).toMatch(/^layout-flatten club templates dry run: \d+ to convert, nothing written, 0 failed, \d+ old templates? unreadable$/);
    expect(await clubRows()).toEqual(rows);
    expect((await graphics()).map((r) => r.id)).toEqual(pics.map((r) => r.id));
    expect(await oldTable()).toEqual(table);
  }, 60_000);

  it("without a flag the dry run is the events and then the club's old templates, each with its summary line; with --event the club is not run", () => {
    const run = cli("--dry-run");
    // This file's row that cannot be read is still there.
    expect(run.status).toBe(1);
    const at = (start: string) => run.lines.findIndex((l) => l.startsWith(start));
    expect(at(`event ${e1.nameId} `)).toBeGreaterThanOrEqual(0);
    expect(at("layout-flatten dry run: ")).toBeGreaterThan(at(`event ${e1.nameId} `));
    expect(at("club templates (dry run)")).toBe(at("layout-flatten dry run: ") + 1);
    expect(run.lines.at(-1)).toMatch(/^layout-flatten club templates dry run: /);
    const one = cli("--event", e1.nameId, "--dry-run");
    expect(one.lines.some((l) => l.startsWith("club templates"))).toBe(false);
    expect(one.lines.at(-1)).toMatch(/^layout-flatten dry run: 1 event, /);
  }, 180_000);

  it("refuses --club with --event, and a venue box", () => {
    const both = cli("--club", "--event", e1.nameId, "--dry-run");
    expect(both.status).toBe(2);
    expect(both.stderr).toContain("--club and --event are two runs");
    const box = spawn("npx", ["tsx", "src/cli/layout-flatten.ts", "--club", "--dry-run"], "venue");
    expect(box.status).toBe(2);
  }, 60_000);

  it("the preflight counts the old templates, names a taken name and a payload of the wrong type, and counts the images by where their graphic lives", async () => {
    await oldRow("Typed", [1, 2]);
    const long = await oldRow("x".repeat(130));
    // Two pictures of one size, in two events, each drawn twice: two graphics to copy, and their sizes added.
    const mk = async (ctx: TestEventContext, name: string) => Number((await e1.db.graphic.create({ data: { eventId: ctx.eventId, name: named(name), mime: "image/png", data: randomBytes(7919), sizeBytes: 7919, widthPx: 1, heightPx: 1 } })).id);
    const [p1, p2] = [await mk(e1, "same size 1"), await mk(e2, "same size 2")];
    await oldRow("Sized", oldPayload([image("z1", p1), image("z2", p2), image("z3", p1), image("z4", p2)]));
    const numberOf = async (sql: string) => Number((await e1.db.$queryRawUnsafe<{ n: bigint }[]>(sql))[0]!.n);
    // What the run would copy, counted another way: the event graphics the unconverted old templates' images name.
    const toCopy = `SELECT DISTINCT g.id, g.size_bytes FROM oxygen.graphics g WHERE g.event_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM oxygen.club_map_templates t, jsonb_array_elements(CASE WHEN jsonb_typeof(t.payload->'objects') = 'array' THEN t.payload->'objects' ELSE '[]'::jsonb END) o
        WHERE o->>'kind' = 'image' AND o->>'graphicId' = g.id::text AND NOT EXISTS (SELECT 1 FROM oxygen.club_page_templates p WHERE p.legacy_id = t.id))`;
    const expected = { graphics: await numberOf(`SELECT count(*) AS n FROM (${toCopy}) d`), bytes: await numberOf(`SELECT coalesce(sum(size_bytes), 0) AS n FROM (${toCopy}) d`) };
    expect(expected.graphics).toBeGreaterThanOrEqual(2);
    await e1.db.clubPageTemplate.create({ data: { name: named("Named twice"), payload: { paper: "A4", orientation: "portrait", objects: [] } } });
    const twice = await oldRow("Named twice");
    const run = spawn("node", [resolve(api, "../../scripts/gcp/jobs/layout-flatten-preflight.js")]);
    expect(run.status).toBe(0);
    expect(run.lines.filter((l) => / ERR /.test(l))).toEqual([]);
    const rowsOf = <T>(label: string) => JSON.parse(run.lines.find((l) => l.startsWith(`${label} `))!.slice(label.length + 1)) as T[];
    const [count] = rowsOf<{ old_templates: number; converted: number; to_convert: number }>("club_old_templates");
    expect(count!.old_templates).toBe(count!.converted + count!.to_convert);
    expect(count!.converted).toBeGreaterThanOrEqual(4);
    expect(count!.to_convert).toBeGreaterThanOrEqual(3);
    expect(rowsOf<{ id: string; name: string }>("club_name_taken").filter((r) => r.name.includes(suffix))).toEqual([{ id: String(twice.id), name: twice.name }]);
    expect(rowsOf<{ name: string; payload: string }>("club_payload_types").filter((r) => r.name.includes(suffix))).toEqual([expect.objectContaining({ name: named("Typed"), payload: "array" })]);
    expect(rowsOf<{ id: string; length: number }>("club_long_names")).toContainEqual({ id: String(long.id), length: long.name.length });
    const [images] = rowsOf<{ the_clubs: number; an_events: number; event_graphics: number; event_graphic_bytes_at_most: string; missing: number }>("club_images");
    // The row "Cli" above: an event's graphic and a missing one. "Sized": four images of two graphics.
    expect(images!.an_events).toBeGreaterThanOrEqual(5);
    expect(images!.missing).toBeGreaterThanOrEqual(1);
    expect(images!.event_graphics).toBe(expected.graphics);
    expect(Number(images!.event_graphic_bytes_at_most)).toBe(expected.bytes);
    expect(expected.bytes).toBeGreaterThanOrEqual(2 * 7919);
  }, 60_000);
});
