/**
 * The event's setter maps for Field mode's picker and the picked one's rows (F10, K11; the pick is the page's,
 * slice L). Its own module so FieldMode.tsx exports components only (fast refresh).
 */

import { useMemo } from "react";
import { displayCode } from "@oxygen/shared";
import { trpc } from "../../lib/trpc";
import { fieldRows, type FieldMarksById } from "../../lib/editor/field";
import { setterSheetsOf, setterRowInputs } from "../../lib/editor/setter-maps";

type Pt = { x: number; y: number };

/** The event's setter maps for Field mode's picker, and the picked one's rows (F10, K11; the pick is the page's, slice L). */
export function useFieldSetters({ setterSeq, fix, mapScale, marks }: {
  setterSeq: number | null;
  fix: Pt | null;
  mapScale: number | null;
  marks: FieldMarksById;
}) {
  const maps = trpc.courseMap.list.useQuery(undefined, { staleTime: 30_000 });
  const controls = trpc.control.list.useQuery();
  const coords = trpc.course.controlCoordinates.useQuery(undefined, { staleTime: Number.POSITIVE_INFINITY });
  // The event's setter maps only (K11): an old setter map of one course is not offered.
  const setters = useMemo(() => setterSheetsOf(maps.data ?? []), [maps.data]);
  const picked = setters.find((s) => s.seq === setterSeq) ?? null;
  const rows = useMemo(() => {
    if (!picked?.setter) return null;
    const pts = new Map((coords.data ?? []).map((c) => [c.id, c.mapX !== 0 || c.mapY !== 0 ? { x: c.mapX, y: c.mapY } : null]));
    const info = new Map((controls.data ?? []).map((c) => [c.id, { code: displayCode({ codes: c.codes, name: c.name, seq: c.id, kind: c.kind }), kind: c.kind, pt: pts.get(c.id) ?? null }]));
    const checked = new Set((controls.data ?? []).filter((c) => c.checkedAt).map((c) => c.id));
    return fieldRows(setterRowInputs(picked.setter.controls, info), fix, mapScale, checked, marks);
  }, [picked, coords.data, controls.data, fix, mapScale, marks]);
  const codeOf = useMemo(() => new Map((controls.data ?? []).map((c) => [c.id, displayCode({ codes: c.codes, name: c.name, seq: c.id, kind: c.kind })])), [controls.data]);
  /** The setter maps and the controls are loaded: `rows` is the picked map's, or null as none is picked (or it is gone). */
  const loaded = maps.data !== undefined && controls.data !== undefined && coords.data !== undefined;
  return { setters, picked, rows, codeOf, loaded };
}

export type FieldSetters = ReturnType<typeof useFieldSetters>;
