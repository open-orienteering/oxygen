/**
 * The club's page template library (slice K, K8a; docs/course-layout.md §9; research 11-layout-model §4): the
 * `club_page_templates` table and the `clubTemplate` router. The table is the club's, not an event's, and the
 * test database is shared, so every row here carries this run's suffix in its name and is removed at the end.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ALL_CAPABILITIES, BUILTIN_PAGE_TEMPLATES, defaultTemplateSettings, type ClubTemplateItem, type PageTemplate } from "@oxygen/shared";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";
import { makeCaller } from "../helpers/caller.js";

const suffix = randomBytes(4).toString("hex");
const named = (name: string) => `${name} ${suffix}`;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

let t: TestEventContext;
let member: { id: string; email: string; displayName: string; isAdmin: boolean; active: boolean };
/** A signed-in club member with no grant on any event. */
let caller: ReturnType<typeof makeCaller>;
let clubGraphic: number;
let eventGraphic: number;

const text = (id: string, value = "{event}") => ({ id, kind: "text" as const, anchor: "page" as const, x: 10, y: 10, text: value, fontSizeMm: 4, color: "#000000" });
const image = (id: string, graphicId: number) => ({ id, kind: "image" as const, anchor: "page" as const, graphicId, x: 10, y: 20, width: 30, height: 10 });
const frame = { x: 5, y: 20, width: 200, height: 272 };
const plain = (objects: PageTemplate["objects"] = [text("a")]): PageTemplate => ({ paper: "A4", orientation: "portrait", objects });
const whole = (): PageTemplate => ({ ...plain(), description: { x: 150, y: 22, cellSizeMm: 6 }, mapFrame: frame, printMarginMm: 5 });

/** An old club template, as `mapTemplate.saveToClub` wrote it. */
const oldPayload = (objects: unknown[] = [text("old")]) => ({
  paper: "A4", paperWidthMm: null, paperHeightMm: null, orientation: "landscape", printScale: 7500,
  settings: {
    printMarginMm: 4, mapFrame: { x: 4, y: 4, width: 289, height: 202 },
    description: { visible: false, x: 200, y: 10, cellSizeMm: 7 },
    appearance: { purple: "#a626ff", circleRadiusMm: 3, lineWidthMm: 0.35, numberHeightMm: 4 },
  },
  objects,
});
const oldRow = (name: string, payload: unknown = oldPayload()) => t.db.clubMapTemplate.create({ data: { name: named(name), payload: payload as object } });

const mine = (items: ClubTemplateItem[]) => items.filter((i) => i.name.endsWith(suffix));
const code = (e: unknown) => (e as { code?: string }).code;

beforeAll(async () => {
  t = await createTestEvent("club_templates");
  member = await t.db.user.create({ data: { email: `member-${suffix}@club-templates.example`, displayName: "Member", isAdmin: false, active: true } });
  caller = makeCaller(null, { authEnabled: true, authMode: "proxy", user: member, identityEmail: member.email });
  const graphic = (eventId: bigint | null, name: string) =>
    t.db.graphic.create({ data: { eventId, name: named(name), mime: "image/png", data: PNG, sizeBytes: PNG.length, widthPx: 1, heightPx: 1 } });
  clubGraphic = Number((await graphic(null, "club logo")).id);
  eventGraphic = Number((await graphic(t.eventId, "event logo")).id);
});

afterAll(async () => {
  await t.db.clubPageTemplate.deleteMany({ where: { name: { endsWith: suffix } } });
  await t.db.clubMapTemplate.deleteMany({ where: { name: { endsWith: suffix } } });
  await t.db.graphic.deleteMany({ where: { name: { endsWith: suffix } } });
  await t.db.user.deleteMany({ where: { id: member.id } });
  await t.cleanup();
  await disconnect();
});

describe("the table `club_page_templates` (K8a)", () => {
  it("gives a row a uuid and its times, and keeps who made it until that user is deleted", async () => {
    const maker = await t.db.user.create({ data: { email: `maker-${suffix}@club-templates.example`, displayName: "Maker", isAdmin: false, active: true } });
    const row = await t.db.clubPageTemplate.create({ data: { name: named("table"), payload: plain(), createdBy: maker.id } });
    expect(row.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(row.legacyId).toBeNull();
    expect(row.createdAt).toBeInstanceOf(Date);
    await t.db.user.delete({ where: { id: maker.id } });
    expect((await t.db.clubPageTemplate.findUniqueOrThrow({ where: { id: row.id } })).createdBy).toBeNull();
  });

  it("moves `updated_at` on a write (the trigger, also for a write that does not name it)", async () => {
    const row = await t.db.clubPageTemplate.create({ data: { name: named("trigger"), payload: plain() } });
    await t.db.$executeRaw`UPDATE club_page_templates SET updated_at = now() - interval '1 hour' WHERE id = ${row.id}::uuid`;
    const before = (await t.db.clubPageTemplate.findUniqueOrThrow({ where: { id: row.id } })).updatedAt;
    await t.db.$executeRaw`UPDATE club_page_templates SET name = ${named("trigger 2")} WHERE id = ${row.id}::uuid`;
    const after = (await t.db.clubPageTemplate.findUniqueOrThrow({ where: { id: row.id } })).updatedAt;
    expect(after.getTime()).toBeGreaterThan(before.getTime());
  });

  it("refuses a payload that is not an object, an empty name, a second row of a name and a second row of an old id", async () => {
    const raw = (name: string, payload: string, legacy: number | null = null) =>
      t.db.$executeRaw`INSERT INTO club_page_templates (name, payload, legacy_id) VALUES (${name}, ${payload}::jsonb, ${legacy})`;
    await expect(raw(named("bad null"), "null")).rejects.toThrow(/club_page_templates_payload_check/);
    await expect(raw(named("bad array"), "[]")).rejects.toThrow(/club_page_templates_payload_check/);
    await expect(raw("   ", "{}")).rejects.toThrow(/club_page_templates_name_check/);
    await raw(named("once"), "{}", 2_000_000_000 + Number.parseInt(suffix.slice(0, 6), 16));
    await expect(raw(named("once"), "{}")).rejects.toThrow(/club_page_templates_name_key/);
    await expect(raw(named("twice"), "{}", 2_000_000_000 + Number.parseInt(suffix.slice(0, 6), 16))).rejects.toThrow(/club_page_templates_legacy_id_key/);
    await t.db.clubPageTemplate.deleteMany({ where: { name: { in: [named("once"), named("table"), named("trigger 2")] } } });
  });
});

describe("`clubTemplate`: the library (K8a)", () => {
  it("needs a signed-in user and no event: a member without any grant reaches every procedure, an anonymous caller none", async () => {
    const anonymous = makeCaller(null, { authEnabled: true, authMode: "proxy", user: null });
    await expect(anonymous.clubTemplate.list()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(anonymous.clubTemplate.create({ name: named("anon"), template: plain() })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(anonymous.clubTemplate.update({ id: "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b", name: "x" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(anonymous.clubTemplate.duplicate({ from: { source: "builtin", id: "a4-portrait" }, name: named("anon") })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(anonymous.clubTemplate.remove({ ref: { source: "club", id: "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b" } })).rejects.toMatchObject({ code: "UNAUTHORIZED" });

    const { template: made } = await caller.clubTemplate.create({ name: `  ${named("member")}  `, template: whole() });
    expect(made).toMatchObject({ name: named("member"), paper: "A4-portrait", template: whole() });
    expect(made.ref.source).toBe("club");
    expect(typeof made.updatedAt).toBe("string");
    const row = await t.db.clubPageTemplate.findUniqueOrThrow({ where: { id: made.ref.id } });
    expect(row.createdBy).toBe(member.id);
    expect(row.payload).toEqual(whole());
    await caller.clubTemplate.remove({ ref: made.ref as { source: "club"; id: string } });
    expect(await t.db.clubPageTemplate.findUnique({ where: { id: made.ref.id } })).toBeNull();
  });

  it("lists the club's rows by name, then the old rows that read as a template, then the built-ins; whole payloads", async () => {
    const b = (await caller.clubTemplate.create({ name: named("list B"), template: whole() })).template;
    const a = (await caller.clubTemplate.create({ name: named("list A"), template: plain([text("a"), image("logo", clubGraphic)]) })).template;
    const old = await oldRow("list old");
    const broken = await oldRow("list broken", { paper: "A4", orientation: "portrait" });
    // An old row with a converted twin (`legacy_id`) is shown once, as the twin.
    const twinOf = await oldRow("list converted");
    const twin = await t.db.clubPageTemplate.create({ data: { name: named("list twin"), payload: plain(), legacyId: twinOf.id } });
    // A row of the new table whose payload does not parse is not listed either.
    await t.db.clubPageTemplate.create({ data: { name: named("list unreadable"), payload: { paper: "B4" } } });

    const all = await caller.clubTemplate.list();
    const got = mine(all);
    expect(got.map((i) => [i.ref.source, i.name])).toEqual([
      ["club", named("list A")], ["club", named("list B")], ["club", named("list twin")], ["legacy", named("list old")],
    ]);
    expect(got[0].template.objects).toHaveLength(2);
    expect(got[1]).toEqual(b);
    expect(got[0]).toEqual(a);
    expect(got[2].ref).toEqual({ source: "club", id: twin.id });
    // The old row as a page template: landscape A4, the block's spot and cell size, the frame, the margin; no scale, no sizes.
    expect(got[3]).toMatchObject({
      ref: { source: "legacy", id: String(old.id) }, paper: "A4-landscape",
      template: { paper: "A4", orientation: "landscape", description: { x: 200, y: 10, cellSizeMm: 7 }, mapFrame: { x: 4, y: 4, width: 289, height: 202 }, printMarginMm: 4 },
    });
    expect(JSON.stringify(got[3].template)).not.toMatch(/printScale|appearance|visible/);
    expect(all.some((i) => i.ref.source === "legacy" && i.ref.id === String(broken.id))).toBe(false);

    // The built-ins close the list, in their order, never from the table.
    const builtins = all.slice(-BUILTIN_PAGE_TEMPLATES.length);
    expect(builtins.map((i) => i.ref)).toEqual(BUILTIN_PAGE_TEMPLATES.map((x) => ({ source: "builtin", id: x.id })));
    expect(builtins.every((i) => i.updatedAt === null)).toBe(true);
    expect(builtins[0].template).toEqual(BUILTIN_PAGE_TEMPLATES[0].template);
    // Club rows come before old rows, old rows before built-ins.
    const order = all.map((i) => i.ref.source);
    expect(order.lastIndexOf("club")).toBeLessThan(order.indexOf("legacy"));
    expect(order.lastIndexOf("legacy")).toBeLessThan(order.indexOf("builtin"));
  });

  it("create: a name already taken is a conflict; a bad name or template is refused; an image must name a club graphic", async () => {
    await caller.clubTemplate.create({ name: named("taken"), template: plain() });
    await expect(caller.clubTemplate.create({ name: named("taken"), template: plain() })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(caller.clubTemplate.create({ name: "   ", template: plain() })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.clubTemplate.create({ name: "x".repeat(121), template: plain() })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.clubTemplate.create({ name: named("custom"), template: { paper: "custom", orientation: "portrait", objects: [] } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // An event's graphic, or one that does not exist: refused, nothing written.
    for (const id of [eventGraphic, 2_000_000_000]) {
      const err = await caller.clubTemplate.create({ name: named("event image"), template: plain([image("i", id)]) }).catch((e) => e);
      expect(code(err), String(id)).toBe("BAD_REQUEST");
      expect(String(err.message)).toContain(String(id));
    }
    expect(await t.db.clubPageTemplate.count({ where: { name: named("event image") } })).toBe(0);
    const ok = await caller.clubTemplate.create({ name: named("club image"), template: plain([image("i", clubGraphic)]) });
    expect(ok.template.template.objects[0]).toMatchObject({ kind: "image", graphicId: clubGraphic });
  });

  it("update: the name, the template or both; unknown is not found, a taken name a conflict, an event's graphic refused", async () => {
    const { template: made } = await caller.clubTemplate.create({ name: named("upd"), template: plain() });
    const id = made.ref.id;
    const renamed = (await caller.clubTemplate.update({ id, name: named("upd 2") })).template;
    expect(renamed).toMatchObject({ ref: made.ref, name: named("upd 2"), template: plain() });
    const changed = (await caller.clubTemplate.update({ id, template: { ...whole(), paper: "A3" } })).template;
    expect(changed).toMatchObject({ name: named("upd 2"), paper: "A3-portrait", template: { ...whole(), paper: "A3" } });
    expect(Date.parse(changed.updatedAt!)).toBeGreaterThanOrEqual(Date.parse(made.updatedAt!));
    await expect(caller.clubTemplate.update({ id, name: named("taken") })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(caller.clubTemplate.update({ id, template: plain([image("i", eventGraphic)]) })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.clubTemplate.update({ id })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.clubTemplate.update({ id: "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b", name: named("nobody") })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // Nothing of the refused writes is stored.
    expect((await t.db.clubPageTemplate.findUniqueOrThrow({ where: { id } })).payload).toEqual({ ...whole(), paper: "A3" });
  });

  it("duplicate: a club row, a built-in and an old row each become a new club row; an old row's image that is not a club graphic is left out and counted", async () => {
    const { template: source } = await caller.clubTemplate.create({ name: named("dup source"), template: whole() });
    const copy = await caller.clubTemplate.duplicate({ from: source.ref, name: named("dup copy") });
    expect(copy.skippedImages).toBe(0);
    expect(copy.template).toMatchObject({ name: named("dup copy"), template: whole() });
    expect(copy.template.ref.id).not.toBe(source.ref.id);

    const fromBuiltin = await caller.clubTemplate.duplicate({ from: { source: "builtin", id: "a3-landscape" }, name: named("dup builtin") });
    expect(fromBuiltin.template.ref.source).toBe("club");
    expect(fromBuiltin.template.template).toEqual(BUILTIN_PAGE_TEMPLATES[3].template);

    const old = await oldRow("dup old", oldPayload([text("t"), image("club", clubGraphic), image("event", eventGraphic), image("gone", 2_000_000_001)]));
    const fromOld = await caller.clubTemplate.duplicate({ from: { source: "legacy", id: String(old.id) }, name: named("dup from old") });
    expect(fromOld.skippedImages).toBe(2);
    expect(fromOld.template.template.objects.map((o) => o.id)).toEqual(["t", "club"]);
    expect(fromOld.template.paper).toBe("A4-landscape");
    // The copy is a row of its own: not the old row's converted twin, and the old row stays as it was.
    expect((await t.db.clubPageTemplate.findUniqueOrThrow({ where: { id: fromOld.template.ref.id } })).legacyId).toBeNull();
    expect((await t.db.clubMapTemplate.findUniqueOrThrow({ where: { id: old.id } })).payload).toEqual(oldPayload([text("t"), image("club", clubGraphic), image("event", eventGraphic), image("gone", 2_000_000_001)]));

    await expect(caller.clubTemplate.duplicate({ from: source.ref, name: named("dup copy") })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(caller.clubTemplate.duplicate({ from: { source: "club", id: "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b" }, name: named("dup none") })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller.clubTemplate.duplicate({ from: { source: "legacy", id: "2000000002" }, name: named("dup none") })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const unreadable = await oldRow("dup unreadable", { paper: "A4" });
    await expect(caller.clubTemplate.duplicate({ from: { source: "legacy", id: String(unreadable.id) }, name: named("dup none") })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("remove: a club row, an old row; a converted row takes its old row with it; a built-in cannot be named; unknown is not found", async () => {
    const { template: made } = await caller.clubTemplate.create({ name: named("rm"), template: plain() });
    expect(await caller.clubTemplate.remove({ ref: made.ref as { source: "club"; id: string } })).toEqual({ ok: true });
    await expect(caller.clubTemplate.remove({ ref: made.ref as { source: "club"; id: string } })).rejects.toMatchObject({ code: "NOT_FOUND" });

    const old = await oldRow("rm old");
    expect(await caller.clubTemplate.remove({ ref: { source: "legacy", id: String(old.id) } })).toEqual({ ok: true });
    expect(await t.db.clubMapTemplate.findUnique({ where: { id: old.id } })).toBeNull();
    await expect(caller.clubTemplate.remove({ ref: { source: "legacy", id: String(old.id) } })).rejects.toMatchObject({ code: "NOT_FOUND" });

    const twinOf = await oldRow("rm converted");
    const twin = await t.db.clubPageTemplate.create({ data: { name: named("rm twin"), payload: plain(), legacyId: twinOf.id } });
    await caller.clubTemplate.remove({ ref: { source: "club", id: twin.id } });
    expect(await t.db.clubPageTemplate.findUnique({ where: { id: twin.id } })).toBeNull();
    expect(await t.db.clubMapTemplate.findUnique({ where: { id: twinOf.id } })).toBeNull();
    // An old row that has a converted twin is not removed by its own number: the twin is the template now.
    const kept = await oldRow("rm kept");
    await t.db.clubPageTemplate.create({ data: { name: named("rm kept twin"), payload: plain(), legacyId: kept.id } });
    await expect(caller.clubTemplate.remove({ ref: { source: "legacy", id: String(kept.id) } })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await t.db.clubMapTemplate.findUnique({ where: { id: kept.id } })).not.toBeNull();

    await expect(caller.clubTemplate.remove({ ref: { source: "builtin", id: "a4-portrait" } as never })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("the old club library's own procedures still read and write `club_map_templates` only", async () => {
    const event = makeCaller(t.event);
    const old = await oldRow("old api");
    expect((await event.mapTemplate.listClub()).some((r) => r.id === old.id)).toBe(true);
    const { template: made } = await caller.clubTemplate.create({ name: named("new api"), template: plain() });
    expect((await event.mapTemplate.listClub()).some((r) => r.name === made.name)).toBe(false);

    // A write of the old library makes an old row and no new one.
    const before = await t.db.clubPageTemplate.count();
    const template = await event.mapTemplate.create({ name: named("event template"), paper: "A4", orientation: "portrait", printScale: 10000, settings: defaultTemplateSettings({ width: 210, height: 297 }), objects: [] });
    const saved = await event.mapTemplate.saveToClub({ templateId: template.seq, name: named("saved the old way") });
    expect(await t.db.clubMapTemplate.count({ where: { name: named("saved the old way") } })).toBe(1);
    expect(await t.db.clubPageTemplate.count()).toBe(before);
    // It is listed by the new library through the reading rule, and deleted by the old procedure.
    expect(mine(await caller.clubTemplate.list()).some((i) => i.ref.source === "legacy" && i.name === named("saved the old way"))).toBe(true);
    await event.mapTemplate.deleteClub({ id: saved.id });
    expect(mine(await caller.clubTemplate.list()).some((i) => i.name === named("saved the old way"))).toBe(false);
  });

  it("bounds: 500 objects, a million characters, no NUL; a name is unique exactly as written", async () => {
    const many = (n: number) => plain(Array.from({ length: n }, (_, i) => text(`o${i}`)));
    await expect(caller.clubTemplate.create({ name: named("full"), template: many(500) })).resolves.toBeTruthy();
    await expect(caller.clubTemplate.create({ name: named("over"), template: many(501) })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.clubTemplate.create({ name: named("long"), template: plain([text("a", "x".repeat(1_000_000))]) })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.clubTemplate.create({ name: named("nul"), template: plain([text("a", "a\u0000b")]) })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.clubTemplate.create({ name: named("nul\u0000name"), template: plain() })).rejects.toMatchObject({ code: "BAD_REQUEST" });

    await caller.clubTemplate.create({ name: named("Sprint"), template: plain() });
    await expect(caller.clubTemplate.create({ name: `sprint ${suffix}`, template: plain() })).resolves.toBeTruthy();
    await expect(caller.clubTemplate.create({ name: `  ${named("Sprint")}  `, template: plain() })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("a club row whose stored payload does not parse is not listed and not renamed; it can be removed", async () => {
    const bad = await t.db.clubPageTemplate.create({ data: { name: named("unreadable"), payload: { paper: "A9" } } });
    expect(mine(await caller.clubTemplate.list()).some((i) => i.name === bad.name)).toBe(false);
    await expect(caller.clubTemplate.update({ id: bad.id, name: named("renamed unreadable") })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect((await t.db.clubPageTemplate.findUniqueOrThrow({ where: { id: bad.id } })).name).toBe(bad.name);
    // It still holds its name, and a new payload makes it a template again.
    await expect(caller.clubTemplate.create({ name: bad.name, template: plain() })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(caller.clubTemplate.update({ id: bad.id, template: plain() })).resolves.toBeTruthy();
    const again = await t.db.clubPageTemplate.create({ data: { name: named("unreadable 2"), payload: { paper: "A9" } } });
    await expect(caller.clubTemplate.remove({ ref: { source: "club", id: again.id } })).resolves.toEqual({ ok: true });
  });

  it("removes of one row at once: one succeeds, the others find nothing (never a server error)", async () => {
    for (const converted of [false, true]) {
      const old = converted ? await oldRow(`raced old ${converted}`) : null;
      const row = await t.db.clubPageTemplate.create({ data: { name: named(`raced ${converted}`), payload: plain(), legacyId: old?.id ?? null } });
      const results = await Promise.allSettled(Array.from({ length: 8 }, () => caller.clubTemplate.remove({ ref: { source: "club", id: row.id } })));
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((r) => r.status === "rejected").map((r) => code((r as PromiseRejectedResult).reason))).toEqual(Array(7).fill("NOT_FOUND"));
      if (old) expect(await t.db.clubMapTemplate.count({ where: { id: old.id } })).toBe(0);
    }
  });

  it("a venue box's forwarded call (the box, no person) reads the list and changes nothing, with or without a lease", async () => {
    const { template: kept } = await caller.clubTemplate.create({ name: named("not the box's"), template: plain() });
    const box = makeCaller(null, { user: null, identityEmail: null, authEnabled: true, authMode: "proxy", nodeForward: { nodeId: `box-${suffix}` }, forwardedCaps: new Set(ALL_CAPABILITIES) });
    expect(mine(await box.clubTemplate.list()).some((i) => i.name === kept.name)).toBe(true);
    const refused = { code: "FORBIDDEN", message: expect.stringContaining("on the cloud") };
    await expect(box.clubTemplate.create({ name: named("from a box"), template: plain() })).rejects.toMatchObject(refused);
    await expect(box.clubTemplate.update({ id: kept.ref.id, name: named("renamed by a box") })).rejects.toMatchObject(refused);
    await expect(box.clubTemplate.duplicate({ from: kept.ref, name: named("copied by a box") })).rejects.toMatchObject(refused);
    await expect(box.clubTemplate.remove({ ref: { source: "club", id: kept.ref.id } })).rejects.toMatchObject(refused);
    expect(mine(await caller.clubTemplate.list()).filter((i) => i.name.includes("box")).map((i) => i.name)).toEqual([kept.name]);
  });
});
