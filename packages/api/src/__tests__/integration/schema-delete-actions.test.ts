/**
 * schema.prisma's `onDelete` actions match the migrated database's
 * foreign keys. They drifted once: 20260521_course_controls_cascade made
 * course_controls.control_id CASCADE while schema.prisma kept `Restrict`,
 * so `prisma db push` put RESTRICT back, and deleting an event with
 * courses failed on such a database (event:restore --replace, the purge of
 * removed events; docs/bugfixes/restore-replace-course-controls.md).
 *
 * `prisma migrate diff` from the migrated test database to schema.prisma
 * prints the foreign keys it would rebuild; each one's ON DELETE action is
 * compared with the database's. Other differences (ON UPDATE actions, an
 * index, a default) are known and left alone here.
 */

import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { prisma } from "../../db.js";

const API = resolve(__dirname, "../../..");

const ACTION: Record<string, string> = { CASCADE: "c", "SET NULL": "n", RESTRICT: "r", "NO ACTION": "a", "SET DEFAULT": "d" };

describe("schema.prisma against the migrations", () => {
  it("has every foreign key's ON DELETE action the migrations give it", async () => {
    const res = spawnSync("pnpm", ["exec", "prisma", "migrate", "diff", "--from-config-datasource", "--to-schema", "prisma/schema.prisma", "--script"], {
      cwd: API,
      env: process.env,
      encoding: "utf8",
    });
    expect(res.status, res.stderr).toBe(0);
    const wanted = [...res.stdout.matchAll(/ADD CONSTRAINT "([^"]+)" FOREIGN KEY .* ON DELETE (CASCADE|SET NULL|RESTRICT|NO ACTION|SET DEFAULT)/g)].map(
      ([, name, action]) => ({ name, action: ACTION[action] }),
    );
    const actual = new Map(
      (
        await prisma().$queryRawUnsafe<{ name: string; d: string }[]>(
          `SELECT conname AS name, confdeltype::text AS d FROM pg_constraint WHERE contype = 'f' AND connamespace = 'oxygen'::regnamespace`,
        )
      ).map((r) => [r.name, r.d]),
    );
    // Every key the diff rebuilds was read: a change in Prisma's output
    // (a wrapped line, another wording) fails here instead of passing.
    expect(wanted).toHaveLength([...res.stdout.matchAll(/ADD CONSTRAINT "[^"]+" FOREIGN KEY/g)].length);
    const differ = wanted.filter((w) => actual.get(w.name) !== w.action).map((w) => `${w.name}: schema.prisma ${w.action}, migrations ${actual.get(w.name) ?? "none"}`);
    expect(differ).toEqual([]);
  }, 60_000);
});
