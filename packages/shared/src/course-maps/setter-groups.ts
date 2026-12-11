/**
 * Setter-map groups (docs/course-layout.md §8; research 08 §4.6 "Setter
 * maps": "controls grouped geographically into N groups (k-means on paper
 * coordinates)"). Deterministic by construction — no random seed:
 *
 * 1. The sites in `seq` order (the input order never matters).
 * 2. Seeds by farthest-first traversal from the lowest-seq site: each next
 *    seed is the site farthest from every seed so far (ties: lower seq).
 * 3. Lloyd iterations (at most `SETTER_KMEANS_MAX_ITERATIONS`): each site to
 *    its nearest centroid — on a tie it stays where it is, else the lower
 *    group —, an emptied group takes the site farthest from its own
 *    centroid among the groups of two or more (ties: lower seq), centroids
 *    the means; until no site moves.
 * 4. Groups numbered west → east by centroid x (then north first, then the
 *    lowest seq), so *Setter 1* is the westernmost and the numbers stay
 *    put when nothing moved; each group's sites in `seq` order.
 *
 * `n` is clamped to 1 … the site count, so no group is ever empty.
 */

export interface GroupSite {
  id: string;
  seq: number;
  /** Paper mm on the map (`controls.xpos` / `ypos`), y up. */
  x: number;
  y: number;
}

export const SETTER_KMEANS_MAX_ITERATIONS = 100;

export function groupSites<T extends GroupSite>(input: readonly T[], n: number): T[][] {
  if (input.length === 0) return [];
  const sites = [...input].sort((a, b) => a.seq - b.seq || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const k = Math.max(1, Math.min(Math.floor(n) || 1, sites.length));
  const d2 = (a: { x: number; y: number }, b: { x: number; y: number }) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;

  // 2. Farthest-first seeds.
  const chosen = new Array<boolean>(sites.length).fill(false);
  chosen[0] = true;
  const seeds = [sites[0]];
  const nearest = sites.map((s) => d2(s, sites[0]));
  while (seeds.length < k) {
    let best = -1;
    for (let i = 0; i < sites.length; i++) if (!chosen[i] && (best < 0 || nearest[i] > nearest[best])) best = i;
    chosen[best] = true;
    seeds.push(sites[best]);
    for (let i = 0; i < sites.length; i++) nearest[i] = Math.min(nearest[i], d2(sites[i], sites[best]));
  }

  // 3. Lloyd.
  let centroids = seeds.map((s) => ({ x: s.x, y: s.y }));
  const assign = new Array<number>(sites.length).fill(-1);
  for (let iter = 0; iter < SETTER_KMEANS_MAX_ITERATIONS; iter++) {
    let changed = false;
    for (let i = 0; i < sites.length; i++) {
      let best = assign[i] >= 0 ? assign[i] : 0;
      let bestD = d2(sites[i], centroids[best]);
      for (let c = 0; c < k; c++) {
        const d = d2(sites[i], centroids[c]);
        if (d < bestD) { best = c; bestD = d; }
      }
      if (best !== assign[i]) { assign[i] = best; changed = true; }
    }
    const count = new Array<number>(k).fill(0);
    for (const c of assign) count[c] += 1;
    for (let c = 0; c < k; c++) {
      if (count[c] > 0) continue;
      let pick = -1, pickD = -1;
      for (let i = 0; i < sites.length; i++) {
        if (count[assign[i]] < 2) continue;
        const d = d2(sites[i], centroids[assign[i]]);
        if (d > pickD) { pick = i; pickD = d; }
      }
      count[assign[pick]] -= 1;
      assign[pick] = c;
      count[c] = 1;
      changed = true;
    }
    centroids = centroids.map((_, c) => {
      let x = 0, y = 0, m = 0;
      for (let i = 0; i < sites.length; i++) if (assign[i] === c) { x += sites[i].x; y += sites[i].y; m += 1; }
      return { x: x / m, y: y / m };
    });
    if (!changed) break;
  }

  // 4. Numbered west → east.
  const groups = centroids.map((centre, c) => ({ centre, sites: sites.filter((_, i) => assign[i] === c) }));
  groups.sort((a, b) => a.centre.x - b.centre.x || b.centre.y - a.centre.y || a.sites[0].seq - b.sites[0].seq);
  return groups.map((g) => g.sites);
}

/**
 * The group a site added after generation joins (CRS-002, docs/course-layout.md §8): the index of the group whose
 * centroid (mean position of its members) is nearest; a tie goes to the lower index (the lower setter number when
 * the groups are in setter order). An empty group has no centroid and is skipped; when every group is empty the
 * first is taken. No groups: -1.
 */
export function nearestGroupIndex(site: { x: number; y: number }, groups: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>): number {
  if (groups.length === 0) return -1;
  let best = -1, bestD = Infinity;
  for (const [i, members] of groups.entries()) {
    if (members.length === 0) continue;
    const cx = members.reduce((n, m) => n + m.x, 0) / members.length;
    const cy = members.reduce((n, m) => n + m.y, 0) / members.length;
    const d = (site.x - cx) ** 2 + (site.y - cy) ** 2;
    if (d < bestD) { best = i; bestD = d; }
  }
  return best < 0 ? 0 : best;
}

/** One setter map's group, as `assignControls` reads and answers it: `sheet` names the map, `controls` its members in stored order. */
export interface SetterGroupOf<Sheet, Control> {
  sheet: Sheet;
  controls: readonly Control[];
}

/** Controls sent to one setter map; `sheet: null` is "in no setter map". */
export interface SetterAssignment<Sheet, Control> {
  sheet: Sheet | null;
  controls: readonly Control[];
}

/** One control that changed maps: where it was (the first map that held it and is not its target; null for none) and where it went. */
export interface MovedControl<Sheet, Control> {
  control: Control;
  from: Sheet | null;
  to: Sheet | null;
}

export interface AssignedControls<Sheet, Control> {
  /** Every group given, in the order given; `changed` when its members are not what they were. */
  groups: Array<{ sheet: Sheet; controls: Control[]; changed: boolean }>;
  /** The controls that changed maps, in the order named. A control already on its target, and only there, is not one. */
  moved: Array<MovedControl<Sheet, Control>>;
}

/**
 * Controls sent to setter maps (docs/course-layout.md §8 "Assign to setter maps"; K19a): each named control leaves
 * every group that holds it and is appended to its target's, in the order named; the other members keep their
 * order. Target null takes it out of every group. A control already on its target and on no other group changes
 * nothing; one held by two groups (which no writer makes) is left on its target alone. A group may be emptied.
 *
 * A move whose sheet is not one of `groups` is left out whole: nothing of it is moved or answered (the server
 * refuses such a call before it gets here; a screen that plans a move from a list it read earlier must not take
 * the controls out of their maps for a map that is gone). The caller has checked that a control is named once.
 */
export function assignControls<Sheet, Control>(
  groups: ReadonlyArray<SetterGroupOf<Sheet, Control>>,
  moves: ReadonlyArray<SetterAssignment<Sheet, Control>>,
): AssignedControls<Sheet, Control> {
  const out = groups.map((g) => ({ sheet: g.sheet, controls: [...g.controls], changed: false }));
  const moved: Array<MovedControl<Sheet, Control>> = [];
  for (const move of moves) {
    const target = move.sheet === null ? null : out.find((g) => g.sheet === move.sheet);
    if (target === undefined) continue;
    for (const control of move.controls) {
      const others = out.filter((g) => g !== target && g.controls.includes(control));
      const there = target?.controls.includes(control) ?? false;
      if (others.length === 0 && (there || target === null)) continue;
      for (const g of others) {
        g.controls = g.controls.filter((c) => c !== control);
        g.changed = true;
      }
      if (target && !there) {
        target.controls.push(control);
        target.changed = true;
      }
      moved.push({ control, from: others[0]?.sheet ?? null, to: target?.sheet ?? null });
    }
  }
  return { groups: out, moved };
}

/** The calls that take `moved` back: each control to the map it came from (null for none), grouped by that map in first-seen order. */
export function inverseAssignments<Sheet, Control>(moved: ReadonlyArray<MovedControl<Sheet, Control>>): Array<{ sheet: Sheet | null; controls: Control[] }> {
  const out: Array<{ sheet: Sheet | null; controls: Control[] }> = [];
  for (const m of moved) {
    const to = out.find((o) => o.sheet === m.from);
    if (to) to.controls.push(m.control);
    else out.push({ sheet: m.from, controls: [m.control] });
  }
  return out;
}
