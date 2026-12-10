/**
 * Moved numbers of an all-controls or setter map (K12; docs/course-layout.md §8 "Moved numbers") between the
 * wire and the row: `courseMap.saveLayout` and `courseMap.resolveSheet` name a control by its public id (as
 * text, the id `sheet.setter.controls` lists), `course_maps.props.labelOffsets` by its `controls.id`.
 *
 * Two controls can share a public id (one's code equal to another's seq, `publicControlId`; new writes refuse
 * such a clash, older or imported data may hold one): the control whose code it is is the one named, else the
 * first by seq, both ways, so what the read answers is what a save of it stores.
 */
import type { LabelOffsets } from "@oxygen/shared";
import { firstCode, publicControlId } from "../control-id.js";

export interface OffsetControl {
  id: string;
  seq: number;
  codes: string;
}

/** The event's controls (not removed) by public id as text; when two share one, the control with a code, then the first by seq. */
function byPublicId(controls: readonly OffsetControl[]): Map<string, OffsetControl> {
  const out = new Map<string, OffsetControl>();
  const coded = (c: OffsetControl) => (firstCode(c.codes) ? 0 : 1);
  for (const c of [...controls].sort((a, b) => coded(a) - coded(b) || a.seq - b.seq)) {
    const key = String(publicControlId(c));
    if (!out.has(key)) out.set(key, c);
  }
  return out;
}

/**
 * What a save stores: the given record by control uuid. A key that names no control of the event is left out
 * (a control deleted elsewhere between the read and the write must not fail the save). `undefined` when
 * nothing is left, so the key is dropped from `props`.
 */
export function labelOffsetsToStored(wire: LabelOffsets, controls: readonly OffsetControl[]): LabelOffsets | undefined {
  const named = byPublicId(controls);
  const out: LabelOffsets = {};
  for (const [key, off] of Object.entries(wire)) {
    const c = named.get(key);
    if (c) out[c.id] = { dx: off.dx, dy: off.dy };
  }
  return Object.keys(out).length ? out : undefined;
}

/** What the read answers: every stored entry whose control is still in the event, by public id, drawn on the map or not. */
export function labelOffsetsToWire(stored: LabelOffsets, controls: readonly OffsetControl[]): LabelOffsets {
  const out: LabelOffsets = {};
  for (const [key, c] of byPublicId(controls)) {
    const off = stored[c.id];
    if (off) out[key] = { dx: off.dx, dy: off.dy };
  }
  return out;
}
