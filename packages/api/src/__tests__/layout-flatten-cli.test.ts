/**
 * `layout-flatten`'s arguments and what it prints (slice K, K16a; docs/migrations/2026-layout-model.md "Reading
 * the dry run"): the pure half of the CLI.
 */
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { FlattenEventReport, FlattenRun } from "../course-maps/flatten-run.js";
import type { ClubConversionRun } from "../club-template-conversion.js";
import { flattenExitCode, formatClubConversion, formatClubSummary, formatFlattenEvent, formatFlattenSummary, parseFlattenArgs } from "../cli/layout-flatten-args.js";

const report = (over: Partial<FlattenEventReport> = {}): FlattenEventReport => ({
  event: { nameId: "vinterserien", name: "Vinterserien", removed: false },
  dryRun: true,
  courseNames: { c1: "Blå", c2: "Röd" },
  plan: {
    rows: [
      { id: "m1", seq: 1, name: "Blå", kind: "course", form: "flatten", templateObjects: 2, set: 0 },
      { id: "m2", seq: 2, name: "Röd", kind: "course", form: "flatten", templateObjects: 2, set: 0 },
      { id: "m3", seq: 3, name: "Röd A3", kind: "course", form: "flatten", templateObjects: 1, copy: "single", reordered: 2, purpleDropped: true, ownSizes: true },
      { id: "m4", seq: 4, name: "Alla", kind: "all_controls", form: "flat" },
      { id: "m5", seq: 5, name: "Utan mall", kind: "course", form: "noTemplate", holdsData: true },
      { id: "m6", seq: 6, name: "Trasig", kind: "course", form: "unreadable", why: "printScale: Too big: expected number to be <=100000" },
      { id: "m7", seq: 7, name: "Utsättare 1", kind: "setter", form: "flatten", templateObjects: 0, showNames: true },
    ],
    shared: [{ paper: "A4-portrait", scope: { courses: ["c1", "c2"], allControls: true }, objects: [{ object: {} as never, z: -2 }, { object: {} as never, z: -1 }], rows: [1, 2] }],
    overprint: { outcome: "mixed", set: null },
  },
  classOverrides: [{ name: "D21", printScale: 4000, ownTemplate: true }, { name: "H16", printScale: null, ownTemplate: true }],
  images: [{ graphicId: 12, home: "event", objects: 3 }, { graphicId: 40, home: "otherEvent", objects: 1 }, { graphicId: 41, home: "missing", objects: 1 }, { graphicId: 7, home: "club", objects: 2 }],
  unusedTemplates: [{ name: "Gammal", objects: 3 }],
  blocked: { maps: [5, 6], classOverrides: 2, classMaps: 0 },
  written: { maps: 0, pageObjects: 0, overprint: false },
  ...over,
});

describe("layout-flatten arguments", () => {
  it("reads --dry-run and --event, in either form", () => {
    expect(parseFlattenArgs([])).toEqual({ ok: true, value: { event: null, club: false, dryRun: false } });
    expect(parseFlattenArgs(["--dry-run", "--event", "vinterserien"])).toEqual({ ok: true, value: { event: "vinterserien", club: false, dryRun: true } });
    expect(parseFlattenArgs(["--event=vinterserien"])).toEqual({ ok: true, value: { event: "vinterserien", club: false, dryRun: false } });
  });

  it("reads --club (K16b): the club's old templates only; with --event it is refused, the two are separate runs", () => {
    expect(parseFlattenArgs(["--club"])).toEqual({ ok: true, value: { event: null, club: true, dryRun: false } });
    expect(parseFlattenArgs(["--dry-run", "--club"])).toEqual({ ok: true, value: { event: null, club: true, dryRun: true } });
    expect(parseFlattenArgs(["--club", "--event", "a"])).toEqual({ ok: false, error: "--club and --event are two runs: give one of them" });
    expect(parseFlattenArgs(["--event=a", "--club"])).toEqual({ ok: false, error: "--club and --event are two runs: give one of them" });
    // A flag takes no value: nothing is read as a dry run that was not asked as one, or the other way round.
    expect(parseFlattenArgs(["--club=yes"])).toEqual({ ok: false, error: "unknown argument: --club=yes" });
    expect(parseFlattenArgs(["--dry-run=no"])).toEqual({ ok: false, error: "unknown argument: --dry-run=no" });
  });

  it("refuses what it does not know and an --event without a name", () => {
    expect(parseFlattenArgs(["--event"])).toEqual({ ok: false, error: "--event needs an event nameId" });
    expect(parseFlattenArgs(["--force"])).toEqual({ ok: false, error: "unknown argument: --force" });
    expect(parseFlattenArgs(["vinterserien"])).toEqual({ ok: false, error: "unknown argument: vinterserien" });
    // A second event would be dropped silently; the run is for one event or for all.
    expect(parseFlattenArgs(["--event", "a", "--event=b"])).toEqual({ ok: false, error: "--event may be given once" });
  });
});

describe("what layout-flatten prints", () => {
  it("an event's dry run: every map by what happens to it, each shared set, each copy with its reason, sizes, classes, images, what stays refused", () => {
    expect(formatFlattenEvent(report())).toEqual([
      'event vinterserien "Vinterserien" (dry run)',
      "  maps: 4 to convert, 1 with a layout of its own already, 1 without a template, 1 unreadable",
      "  shared set 1: A4-portrait, 2 objects, on Blå, Röd, All controls; from maps 1, 2",
      '  copied: map 3 "Röd A3", 1 object: the only map with these objects on its paper',
      '  order changed: map 3 "Röd A3": its template\'s objects are now above the 2 shared objects it draws',
      '  left as it is: map 5 "Utan mall" has no template (it holds objects or overrides)',
      '  left as it is: map 6 "Trasig": its stored layout cannot be read (printScale: Too big: expected number to be <=100000)',
      "  overprint sizes: the maps differ; 1 map keeps sizes of its own",
      "  purple: 1 map had a purple of its own, which is not kept",
      "  Show names carried on 1 setter map",
      "  class override stops applying: D21 (scale 1:4000, own template), H16 (own template)",
      "  images: 2 graphics drawn (1 the event's, 1 the club's); graphic 40 is another event's and draws nothing; graphic 41 is missing and draws nothing",
      '  unused templates with objects (they go with the old tables): "Gammal" (3)',
      "  still refused by the guard of the release that stops reading the old columns: maps 5, 6; 2 class overrides",
      "  would write: 4 maps, 2 shared objects",
    ]);
  });

  it("a run that wrote, an event with nothing to do, a failed event", () => {
    const wrote = formatFlattenEvent(report({ dryRun: false, written: { maps: 4, pageObjects: 2, overprint: true } }));
    expect(wrote[0]).toBe('event vinterserien "Vinterserien"');
    expect(wrote.at(-1)).toBe("  written: 4 maps, 2 shared objects, the event's overprint sizes");

    const done = formatFlattenEvent(
      report({
        event: { nameId: "gammal", name: "Gammal", removed: true },
        dryRun: false,
        plan: { rows: [{ id: "m1", seq: 1, name: "Blå", kind: "course", form: "flat" }], shared: [], overprint: { outcome: "default", set: null } },
        classOverrides: [],
        images: [],
        unusedTemplates: [],
        blocked: { maps: [], classOverrides: 0, classMaps: 0 },
      }),
    );
    expect(done).toEqual(['event gammal "Gammal" (removed)', "  maps: 0 to convert, 1 with a layout of its own already", "  nothing to do"]);

    const moved = formatFlattenEvent(report({ plan: { rows: [], shared: [{ paper: "A3-landscape", scope: { courses: "all", setter: true }, objects: [{ object: {} as never, z: 0 }], rows: [9] }], overprint: { outcome: "moved", set: { circle: 1.2, number: 1.5 } } } }));
    expect(moved).toContain("  shared set 1: A3-landscape, 1 object, on every course, the setter maps; from map 9");
    expect(moved).toContain("  overprint sizes: every map had the same, which become the event's (circle 120 %, line 100 %, number 150 %)");

    expect(formatFlattenEvent(report({ plan: undefined, error: "deadlock detected", dryRun: false }))).toEqual(['event vinterserien "Vinterserien"', "  FAILED, nothing of this event was changed: deadlock detected"]);
  });

  it("sizes held for a map that is left: the line says why the maps keep them", () => {
    const base = report();
    const lines = formatFlattenEvent({ ...base, plan: { ...base.plan!, overprint: { outcome: "leftMap", set: null } } });
    expect(lines).toContain("  overprint sizes: the converted maps have the same, but a map that is left as it is can still print without them; 1 map keeps sizes of its own");
  });

  it("the summary and the exit code: 0 clean, 1 when an event failed or a map could not be read", () => {
    const run = (over: Partial<FlattenRun> = {}): FlattenRun => ({ events: [report({ dryRun: false, written: { maps: 4, pageObjects: 2, overprint: false } }), report({ dryRun: false, written: { maps: 1, pageObjects: 0, overprint: true } })], failed: 0, unreadable: 0, ...over });
    expect(formatFlattenSummary(run(), false)).toBe("layout-flatten done: 2 events, 5 maps converted, 2 shared objects made, 1 event given overprint sizes, 0 failed, 0 maps unreadable");
    expect(formatFlattenSummary(run({ failed: 1, unreadable: 2 }), true)).toBe("layout-flatten dry run: 2 events, nothing written, 1 failed, 2 maps unreadable");
    expect(flattenExitCode(run())).toBe(0);
    expect(flattenExitCode(run({ failed: 1 }))).toBe(1);
    expect(flattenExitCode(run({ unreadable: 1 }))).toBe(1);
  });
});

describe("what layout-flatten prints for the club's old templates (K16b)", () => {
  const template = { paper: "A4" as const, orientation: "portrait" as const, objects: [] };
  const club = (over: Partial<ClubConversionRun> = {}): ClubConversionRun => ({
    dryRun: true,
    plan: {
      rows: [
        { id: 3n, name: "Klubbmall A4", form: "convert", newName: "Klubbmall A4", uploadedBy: null, template, images: [{ graphicId: 7, objects: 1, to: "club", clubId: 7 }] },
        { id: 4n, name: "Standard", form: "convert", newName: "Standard (old)", nameTaken: true, uploadedBy: null, template, images: [] },
        { id: 5n, name: " Sprint ", form: "convert", newName: "Sprint", uploadedBy: null, template, images: [
          { graphicId: 40, objects: 2, to: "copy", of: 40 }, { graphicId: 41, objects: 1, to: "copy", of: 40 }, { graphicId: 42, objects: 1, to: "twin", clubId: 8 }, { graphicId: 99, objects: 2, to: "leftOut" },
        ] },
        { id: 6n, name: "Trasig", form: "unreadable", why: "paper: Invalid option" },
      ],
      converted: 2,
      copies: [40],
    },
    failed: [],
    unreadable: 1,
    written: { templates: 0, graphics: 0 },
    ...over,
  });

  it("a dry run: the counts, each row that gets another name, what happens to each image that is not the club's, each row left", () => {
    expect(formatClubConversion(club())).toEqual([
      "club templates (dry run)",
      "  old templates: 3 to convert, 2 converted already, 1 unreadable",
      '  renamed: old template 4 "Standard" becomes "Standard (old)": the library has a template of its name',
      '  renamed: old template 5 " Sprint " becomes "Sprint"',
      '  images of "Sprint": graphic 40 is an event\'s and is copied into the club\'s graphics; graphic 41 is the same picture as graphic 40 and uses its copy; graphic 42 is an event\'s and the club has the same picture (graphic 8), which is used; graphic 99 is missing, 2 images left out',
      '  left as it is: old template 6 "Trasig" cannot be read (paper: Invalid option)',
      "  would write: 3 club templates, 1 club graphic",
    ]);
    expect(formatClubSummary(club())).toBe("layout-flatten club templates dry run: 3 to convert, nothing written, 0 failed, 1 old template unreadable");
  });

  it("the run: what was written; a row that failed is named with its error and not as renamed; nothing to do when no row is left to convert", () => {
    const run = club({ dryRun: false, written: { templates: 2, graphics: 1 }, failed: [{ id: 4n, name: "Standard", error: 'the name "Standard (old)" was taken since the run began' }] });
    const lines = formatClubConversion(run);
    expect(lines[0]).toBe("club templates");
    expect(lines.filter((l) => l.includes('"Standard"'))).toEqual(['  FAILED, nothing of it was kept: old template 4 "Standard": the name "Standard (old)" was taken since the run began']);
    expect(lines.at(-1)).toBe("  written: 2 club templates, 1 club graphic");
    expect(formatClubSummary(run)).toBe("layout-flatten club templates done: 2 converted, 1 graphic copied into the club's, 1 failed, 1 old template unreadable");
    const done = club({ plan: { rows: [], converted: 5, copies: [] }, unreadable: 0 });
    expect(formatClubConversion(done)).toEqual(["club templates (dry run)", "  old templates: 0 to convert, 5 converted already", "  nothing to do"]);
  });

  it("exits 1 when a template failed or cannot be read, alone or after the events", () => {
    const events = { failed: 0, unreadable: 0 };
    expect(flattenExitCode(events, club({ unreadable: 0 }))).toBe(0);
    expect(flattenExitCode(null, club({ unreadable: 0 }))).toBe(0);
    expect(flattenExitCode(null, club())).toBe(1);
    expect(flattenExitCode(events, club({ unreadable: 0, failed: [{ id: 4n, name: "Standard", error: "x" }] }))).toBe(1);
    expect(flattenExitCode({ failed: 1, unreadable: 0 }, club({ unreadable: 0 }))).toBe(1);
    expect(flattenExitCode(events, null)).toBe(0);
  });
});

describe("the job script `scripts/gcp/jobs/layout-flatten.js` (K16b)", () => {
  const job = (env: Record<string, string>) => spawnSync(process.execPath, [resolve(__dirname, "../../../../scripts/gcp/jobs/layout-flatten.js")], { cwd: tmpdir(), env: { PATH: process.env.PATH ?? "", ...env }, encoding: "utf8" });

  it("refuses LAYOUT_FLATTEN_CLUB with any value but \"yes\" before it runs anything: a mistyped value would run the events too", () => {
    for (const value of ["true", "1", "YES", "no"]) {
      const run = job({ LAYOUT_FLATTEN_CLUB: value, LAYOUT_FLATTEN_WRITE: "yes" });
      expect(run.status).toBe(2);
      expect(run.stderr).toContain('LAYOUT_FLATTEN_CLUB must be "yes" or not set');
      // The command line it would have run is printed first when it runs anything.
      expect(run.stdout).toBe("");
    }
  });

  it("passes --club for \"yes\", and --dry-run unless LAYOUT_FLATTEN_WRITE is \"yes\"", () => {
    // In an empty directory there is no dist/cli to run: the line it prints is what it asked for.
    expect(job({ LAYOUT_FLATTEN_CLUB: "yes" }).stdout.split("\n")[0]).toBe("layout-flatten --club --dry-run");
    expect(job({ LAYOUT_FLATTEN_CLUB: "yes", LAYOUT_FLATTEN_WRITE: "true" }).stdout.split("\n")[0]).toBe("layout-flatten --club --dry-run");
    expect(job({ LAYOUT_FLATTEN_CLUB: "", LAYOUT_FLATTEN_EVENT: "vinterserien" }).stdout.split("\n")[0]).toBe("layout-flatten --event vinterserien --dry-run");
    expect(job({ LAYOUT_FLATTEN_CLUB: "yes", LAYOUT_FLATTEN_WRITE: "yes" }).stdout.split("\n")[0]).toBe("layout-flatten --club");
  });
});
