/**
 * Argument parsing and output formatting for `layout-flatten` (unit-tested; docs/migrations/2026-layout-model.md
 * "Reading the dry run").
 */
import type { PageObjectScope } from "@oxygen/shared";
import type { CopyReason, FlattenRowPlan } from "../course-maps/flatten.js";
import type { FlattenEventReport, FlattenRun } from "../course-maps/flatten-run.js";
import type { ClubConversionRun, ImagePlan } from "../club-template-conversion.js";

export interface FlattenArgs {
  /** One event's maps only. */
  event: string | null;
  /** The club's old templates only (K16b). Neither: every live event's maps, then the club's old templates. */
  club: boolean;
  dryRun: boolean;
}

export type ParsedFlattenArgs = { ok: true; value: FlattenArgs } | { ok: false; error: string };

export function parseFlattenArgs(argv: readonly string[]): ParsedFlattenArgs {
  const out: FlattenArgs = { event: null, club: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const eq = a.startsWith("--") ? a.indexOf("=") : -1;
    const flag = eq === -1 ? a : a.slice(0, eq);
    if (flag === "--dry-run" && eq === -1) out.dryRun = true;
    else if (flag === "--club" && eq === -1) out.club = true;
    else if (flag === "--event") {
      const v = eq === -1 ? argv[++i] : a.slice(eq + 1);
      if (!v) return { ok: false, error: "--event needs an event nameId" };
      if (out.event !== null) return { ok: false, error: "--event may be given once" };
      out.event = v;
    } else return { ok: false, error: `unknown argument: ${a}` };
  }
  if (out.club && out.event !== null) return { ok: false, error: "--club and --event are two runs: give one of them" };
  return { ok: true, value: out };
}

const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const list = (seqs: readonly number[]) => `${seqs.length === 1 ? "map" : "maps"} ${seqs.join(", ")}`;
const named = (p: Pick<FlattenRowPlan, "seq" | "name">) => `map ${p.seq} "${p.name}"`;

const COPY_REASON: Record<CopyReason, string> = {
  class: "a class's map never draws shared objects",
  setterOfCourse: "a setter map of one course never draws shared objects",
  notShareable: "no shared object can name this map",
  single: "the only map with these objects on its paper",
  otherTemplate: "its course has another map on the same paper with other objects",
  flatMap: "a map that already has a layout of its own, on the same paper, would draw them too",
  setterMapsDiffer: "the event's setter maps do not all have these objects",
  unreadableMap: "a map that cannot be read is on the same paper (its own template's, or a class's it is printed through) and would draw them too",
  noTemplateMap: "its course has a map without a template, which a class prints on this paper through the class's own template",
  courseNotNamed: "its course is removed or a variant, and the objects are not on every course",
  zRange: "no room under the event's shared objects",
  check: "shared, the maps would not draw what they draw now",
};

function scopeText(scope: PageObjectScope<string>, names: Record<string, string>): string {
  const parts = scope.courses === "all" ? ["every course"] : scope.courses.map((id) => names[id] ?? id);
  if (scope.allControls) parts.push("All controls");
  if (scope.setter) parts.push("the setter maps");
  return parts.join(", ");
}

const percent = (factor: number | undefined) => `${Math.round((factor ?? 1) * 1000) / 10} %`;

/** One event as the CLI prints it: a heading and indented lines. */
export function formatFlattenEvent(report: FlattenEventReport): string[] {
  const head = `event ${report.event.nameId} "${report.event.name}"${report.event.removed ? " (removed)" : ""}${report.dryRun ? " (dry run)" : ""}`;
  if (!report.plan) return [head, `  FAILED, nothing of this event was changed: ${report.error ?? "unknown error"}`];
  const { rows, shared, overprint } = report.plan;
  const of = (form: FlattenRowPlan["form"]) => rows.filter((p) => p.form === form);
  const flatten = of("flatten");
  const counts = [`${flatten.length} to convert`];
  if (of("flat").length) counts.push(`${of("flat").length} with a layout of its own already`);
  if (of("noTemplate").length) counts.push(`${of("noTemplate").length} without a template`);
  if (of("unreadable").length) counts.push(`${of("unreadable").length} unreadable`);
  const out = [head, `  maps: ${counts.join(", ")}`];

  shared.forEach((s, i) => out.push(`  shared set ${i + 1}: ${s.paper}, ${n(s.objects.length, "object")}, on ${scopeText(s.scope, report.courseNames)}; from ${list(s.rows)}`));
  for (const p of flatten) if (p.copy) out.push(`  copied: ${named(p)}, ${n(p.templateObjects ?? 0, "object")}: ${COPY_REASON[p.copy]}`);
  for (const p of flatten) if (p.reordered) out.push(`  order changed: ${named(p)}: its template's objects are now above the ${n(p.reordered, "shared object")} it draws`);
  for (const p of of("noTemplate")) out.push(`  left as it is: ${named(p)} has no template${p.holdsData ? " (it holds objects or overrides)" : ""}`);
  for (const p of of("unreadable")) out.push(`  left as it is: ${named(p)}: its stored layout cannot be read${p.why ? ` (${p.why})` : ""}`);

  const own = flatten.filter((p) => p.ownSizes).length;
  if (overprint.outcome === "moved") out.push(`  overprint sizes: every map had the same, which become the event's (circle ${percent(overprint.set?.circle)}, line ${percent(overprint.set?.line)}, number ${percent(overprint.set?.number)})`);
  else if (overprint.outcome === "mixed") out.push(`  overprint sizes: the maps differ; ${n(own, "map keeps", "maps keep")} sizes of its own`);
  else if (overprint.outcome === "leftMap") out.push(`  overprint sizes: the converted maps have the same, but a map that is left as it is can still print without them; ${n(own, "map keeps", "maps keep")} sizes of its own`);
  else if (overprint.outcome === "eventHasSizes" && own > 0) out.push(`  overprint sizes: the event has sizes already, which are left alone; ${n(own, "map keeps", "maps keep")} sizes of its own`);
  const purple = flatten.filter((p) => p.purpleDropped).length;
  if (purple) out.push(`  purple: ${n(purple, "map")} had a purple of its own, which is not kept`);
  const names = flatten.filter((p) => p.showNames).length;
  if (names) out.push(`  Show names carried on ${n(names, "setter map")}`);

  if (report.classOverrides.length) {
    const classes = report.classOverrides.map((c) => `${c.name} (${[c.printScale !== null ? `scale 1:${c.printScale}` : null, c.ownTemplate ? "own template" : null].filter(Boolean).join(", ")})`);
    out.push(`  class override stops applying: ${classes.join(", ")}`);
  }
  if (report.images.length) {
    const at = (home: string) => report.images.filter((i) => i.home === home);
    const drawn = at("event").length + at("club").length;
    const parts = [`${n(drawn, "graphic")} drawn (${at("event").length} the event's, ${at("club").length} the club's)`];
    for (const i of at("otherEvent")) parts.push(`graphic ${i.graphicId} is another event's and draws nothing`);
    for (const i of at("missing")) parts.push(`graphic ${i.graphicId} is missing and draws nothing`);
    out.push(`  images: ${parts.join("; ")}`);
  }
  if (report.unusedTemplates.length) out.push(`  unused templates with objects (they go with the old tables): ${report.unusedTemplates.map((t) => `"${t.name}" (${t.objects})`).join(", ")}`);
  const blocked = [
    ...(report.blocked.maps.length ? [list(report.blocked.maps)] : []),
    ...(report.blocked.classOverrides ? [n(report.blocked.classOverrides, "class override")] : []),
    ...(report.blocked.classMaps ? [n(report.blocked.classMaps, "class map")] : []),
  ];
  if (blocked.length) out.push(`  still refused by the guard of the release that stops reading the old columns: ${blocked.join("; ")}`);

  const objects = shared.reduce((sum, s) => sum + s.objects.length, 0);
  if (flatten.length === 0 && objects === 0) out.push("  nothing to do");
  else if (report.dryRun) out.push(`  would write: ${n(flatten.length, "map")}, ${n(objects, "shared object")}${overprint.set ? ", the event's overprint sizes" : ""}`);
  else out.push(`  written: ${n(report.written.maps, "map")}, ${n(report.written.pageObjects, "shared object")}${report.written.overprint ? ", the event's overprint sizes" : ""}`);
  return out;
}

export function formatFlattenSummary(run: FlattenRun, dryRun: boolean): string {
  const tail = `${run.failed} failed, ${n(run.unreadable, "map")} unreadable`;
  if (dryRun) return `layout-flatten dry run: ${n(run.events.length, "event")}, nothing written, ${tail}`;
  const sum = (pick: (r: FlattenEventReport) => number) => run.events.reduce((total, r) => total + pick(r), 0);
  return `layout-flatten done: ${n(run.events.length, "event")}, ${n(sum((r) => r.written.maps), "map")} converted, ${n(sum((r) => r.written.pageObjects), "shared object")} made, ${n(sum((r) => (r.written.overprint ? 1 : 0)), "event")} given overprint sizes, ${tail}`;
}

const quoted = (name: string) => `"${name}"`;

function imageText(image: ImagePlan): string | null {
  const images = n(image.objects, "image");
  if (image.to === "club") return null;
  if (image.to === "twin") return `graphic ${image.graphicId} is an event's and the club has the same picture (graphic ${image.clubId}), which is used`;
  if (image.to === "copy") return image.of === image.graphicId ? `graphic ${image.graphicId} is an event's and is copied into the club's graphics` : `graphic ${image.graphicId} is the same picture as graphic ${image.of} and uses its copy`;
  return `graphic ${image.graphicId} is missing, ${images} left out`;
}

/** The club's old templates as the CLI prints them (K16b): a heading and indented lines. */
export function formatClubConversion(run: ClubConversionRun): string[] {
  const convert = run.plan.rows.filter((p) => p.form === "convert");
  const counts = [`${convert.length} to convert`, `${run.plan.converted} converted already`];
  if (run.unreadable) counts.push(`${run.unreadable} unreadable`);
  const out = [`club templates${run.dryRun ? " (dry run)" : ""}`, `  old templates: ${counts.join(", ")}`];
  const failed = new Map(run.failed.map((f) => [f.id, f.error]));
  for (const p of convert) {
    if (failed.has(p.id)) continue;
    if (p.newName !== p.name) out.push(`  renamed: old template ${p.id} ${quoted(p.name)} becomes ${quoted(p.newName!)}${p.nameTaken ? ": the library has a template of its name" : ""}`);
    const images = p.images!.map(imageText).filter((t): t is string => t !== null);
    if (images.length) out.push(`  images of ${quoted(p.newName!)}: ${images.join("; ")}`);
  }
  for (const p of run.plan.rows) if (p.form === "unreadable") out.push(`  left as it is: old template ${p.id} ${quoted(p.name)} cannot be read${p.why ? ` (${p.why})` : ""}`);
  for (const f of run.failed) out.push(`  FAILED, nothing of it was kept: old template ${f.id} ${quoted(f.name)}: ${f.error}`);
  if (convert.length === 0) out.push("  nothing to do");
  else if (run.dryRun) out.push(`  would write: ${n(convert.length, "club template")}, ${n(run.plan.copies.length, "club graphic")}`);
  else out.push(`  written: ${n(run.written.templates, "club template")}, ${n(run.written.graphics, "club graphic")}`);
  return out;
}

export function formatClubSummary(run: ClubConversionRun): string {
  const tail = `${run.failed.length} failed, ${n(run.unreadable, "old template")} unreadable`;
  if (run.dryRun) return `layout-flatten club templates dry run: ${run.plan.rows.filter((p) => p.form === "convert").length} to convert, nothing written, ${tail}`;
  return `layout-flatten club templates done: ${run.written.templates} converted, ${n(run.written.graphics, "graphic")} copied into the club's, ${tail}`;
}

/**
 * 0 when every event and every old club template went through and could be read; 1 otherwise (a dry run too).
 * `run` is null when the events were not asked for, `club` when the club's templates were not.
 */
export function flattenExitCode(run: Pick<FlattenRun, "failed" | "unreadable"> | null, club: Pick<ClubConversionRun, "failed" | "unreadable"> | null = null): number {
  const events = run === null || (run.failed === 0 && run.unreadable === 0);
  const templates = club === null || (club.failed.length === 0 && club.unreadable === 0);
  return events && templates ? 0 : 1;
}
