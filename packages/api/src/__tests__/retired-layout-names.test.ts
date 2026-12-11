/**
 * What slice K's row K17a removed stays removed (docs/course-layout.md §5 "The template writes are gone", §1, §2, §6;
 * docs/course-maps.md "API"; research 11-layout-model §5): the event's `mapTemplate` router, the fields form of
 * `courseMap.saveLayout`, the three legacy fields of `courseMap.update`, `layout.setClassOverride`, the template
 * form of `courseMap.resolveSheet`, and the key-sync code that lost its last caller.
 *
 * Two proofs, neither needing a database: the router's own registry and input schemas, and a scan of every
 * non-test source of the three packages, the browser tests and the scripts for the removed names.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { CLOUD_OWNED_MUTATION_PREFIXES, isCloudOwnedMutation } from "@oxygen/shared";
import { refreshesMapRows } from "../sync/venueForwarder.js";

const REPO = join(__dirname, "../../../..");

/** The ten procedures of the event's template router (K17a removed the router whole). */
const TEMPLATE_PROCEDURES = ["list", "create", "update", "duplicate", "delete", "applyToCourses", "listClub", "saveToClub", "loadFromClub", "deleteClub"];

type Parser = { safeParse(value: unknown): { success: boolean } };
type Registry = Record<string, { _def: { inputs: Parser[] } }>;

describe("the router after K17a", () => {
  let procedures: Registry;
  const input = (path: string): Parser => {
    const def = procedures[path];
    expect(def, path).toBeDefined();
    expect(def._def.inputs, `${path} has one input`).toHaveLength(1);
    return def._def.inputs[0];
  };
  const layout = { paper: "A4", orientation: "portrait", printScale: 10000, printMarginMm: 5, mapFrame: { x: 10, y: 10, width: 190, height: 277 }, description: { visible: true, x: 150, y: 12, cellSizeMm: 6 }, objects: [] };

  beforeAll(async () => {
    procedures = (await import("../routers/index.js")).appRouter._def.procedures as unknown as Registry;
  });

  it("serves no `mapTemplate.*` procedure and no `layout.setClassOverride`", () => {
    const paths = Object.keys(procedures);
    expect(paths.filter((p) => p.startsWith("mapTemplate."))).toEqual([]);
    expect(paths).not.toContain("layout.setClassOverride");
    // What reads the old class rows stays (K14), and so does the club's library.
    expect(paths).toContain("layout.classOverrides");
    expect(paths).toContain("clubTemplate.list");
  });

  it("`courseMap.update` takes a name, a window centre, a sort order and a version, and refuses any other key", () => {
    const update = input("courseMap.update");
    expect(update.safeParse({ id: 1, name: "Blå", windowCenter: { x: 1, y: 2 }, sortOrder: 3, baseVersion: "7" }).success).toBe(true);
    expect(update.safeParse({ id: 1, windowCenter: null }).success).toBe(true);
    expect(update.safeParse({ id: 1 }).success).toBe(true);
    // An old key is refused, not dropped: dropped, the write would answer OK and change only the version.
    for (const old of [{ templateId: 2 }, { templateId: null }, { overrides: {} }, { overrides: { printScale: 4000 } }, { objects: [] }]) {
      expect(update.safeParse({ id: 1, name: "Blå", ...old }).success, JSON.stringify(old)).toBe(false);
    }
    expect(update.safeParse({ id: 1, nonsense: true }).success).toBe(false);
  });

  it("`courseMap.saveLayout` takes the whole layout only: the fields form is no input", () => {
    const save = input("courseMap.saveLayout");
    expect(save.safeParse({ id: 1, layout, windowCenter: null }).success).toBe(true);
    expect(save.safeParse({ id: 1, layout, windowCenter: { x: 0, y: 0 }, controlNames: true, labelOffsets: { "31": { dx: 1, dy: -2 } }, baseVersion: "3" }).success).toBe(true);
    const fields = { id: 1, windowCenter: { x: 0, y: 0 }, printScale: 4000, description: { visible: true, x: 1, y: 1, cellSizeMm: 6 }, objects: [] };
    expect(save.safeParse(fields).success).toBe(false);
    expect(save.safeParse({ ...fields, controlNames: true, baseVersion: "3" }).success).toBe(false);
    expect(save.safeParse({ id: 1, windowCenter: null }).success).toBe(false);
  });

  it("`courseMap.resolveSheet` reads a map by its seq only: a template is no input", () => {
    const read = input("courseMap.resolveSheet");
    expect(read.safeParse({ seq: 4 }).success).toBe(true);
    expect(read.safeParse({ seq: 4, variantKey: "AB" }).success).toBe(true);
    expect(read.safeParse({ templateSeq: 2 }).success).toBe(false);
    expect(read.safeParse({ templateSeq: 2, courseSeq: 1 }).success).toBe(false);
  });

  it("a venue box forwards no `mapTemplate.*` call: the prefix is in neither list", () => {
    expect(CLOUD_OWNED_MUTATION_PREFIXES.some((p) => p.startsWith("mapTemplate"))).toBe(false);
    expect(isCloudOwnedMutation("mapTemplate.update")).toBe(false);
    // The maps and the club's templates are the cloud's as before.
    expect(isCloudOwnedMutation("courseMap.saveLayout")).toBe(true);
    expect(isCloudOwnedMutation("clubTemplate.create")).toBe(true);
    // Nor does such a call make a box read its map rows again (the rule, and the literal it was written with).
    expect(refreshesMapRows(["mapTemplate.update"])).toBe(false);
    expect(refreshesMapRows(["courseMap.update"])).toBe(true);
    expect(readFileSync(join(REPO, "packages/api/src/sync/venueForwarder.ts"), "utf8")).not.toMatch(/["'`]mapTemplate\./);
  });
});

describe("the removed names are in no source (K17a)", () => {
  const ROOTS = ["packages/api/src", "packages/web/src", "packages/shared/src", "e2e", "scripts"];
  const SKIP_DIRS = new Set(["__tests__", "generated", "node_modules", "dist", "test-results", "__snapshots__"]);
  const isSource = (name: string) => /\.(ts|tsx|mjs|js)$/.test(name) && !/\.test\.(ts|tsx|mjs)$/.test(name);

  function sources(dir: string): string[] {
    const out: string[] = [];
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        if (!SKIP_DIRS.has(name)) out.push(...sources(full));
      } else if (isSource(name)) out.push(full);
    }
    return out;
  }

  /**
   * A name and what it was. `mapTemplate.<procedure>` is matched where it is not a call on a database handle
   * (`db.mapTemplate.create(` is Prisma's model, which stays until the tables go): in a path string, on a tRPC
   * client, or in a comment that would send a reader to a procedure that is not there.
   */
  const RETIRED: [RegExp, string][] = [
    [new RegExp(`(?<![\\w.])mapTemplate\\.(?:${TEMPLATE_PROCEDURES.join("|")})\\b`), "a procedure of the event's template router"],
    [/\b(?:trpc|utils|client|caller)\.mapTemplate\b/, "the event's template router on a client"],
    [/\bmapTemplateRouter\b/, "the event's template router"],
    [/\bsetClassOverride\b/, "layout.setClassOverride"],
    [/\bsyncTemplateKey\b/, "the key sync after a template write"],
    [/\bpromoteAuto\b/, "the key sync's promotion of an auto template"],
  ];

  it("finds the sources it scans", () => {
    const all = ROOTS.flatMap((r) => sources(join(REPO, r)));
    expect(all.length).toBeGreaterThan(500);
    for (const must of ["packages/api/src/routers/courseMap.ts", "packages/web/src/hooks/useCourseMapsOverview.tsx", "e2e/course-editor-layout.spec.ts", "e2e/helpers/legacy-map.ts"]) {
      expect(all, must).toContain(join(REPO, must));
    }
  });

  it("no non-test source of the packages, no browser test and no script names one", () => {
    const found: string[] = [];
    for (const root of ROOTS) {
      for (const file of sources(join(REPO, root))) {
        const lines = readFileSync(file, "utf8").split("\n");
        lines.forEach((line, i) => {
          for (const [pattern, what] of RETIRED) if (pattern.test(line)) found.push(`${file.slice(REPO.length + 1)}:${i + 1} ${what}`);
        });
      }
    }
    expect(found).toEqual([]);
  });

  it("the router's file is gone", () => {
    expect(readdirSync(join(REPO, "packages/api/src/routers"))).not.toContain("mapTemplate.ts");
  });
});
