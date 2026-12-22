/**
 * A synthetic SI-Card6, built from the documented layout
 * (docs/si-protocol/card-layouts.md). There is no captured SI6 yet.
 */
export interface Si6Spec {
  cardNumber: number;
  /** One entry per punch slot; null is a blank slot. */
  punches: Array<{ code: number; time: number } | null>;
  /** Defaults to the number of punches. */
  pointer?: number;
  /** Defaults to pointer + 1. */
  reserve?: number;
  /** Seconds since midnight. */
  clear?: number;
  check?: number;
  start?: number;
  finish?: number;
  /** Weekday bits as a station writes them, Sunday 0. */
  weekday?: number;
}

export const SI6_BLOCKS_IN_PUNCH_ORDER = [6, 7, 2, 3, 4, 5];

export function si6Blocks(spec: Si6Spec): Map<number, Uint8Array> {
  const blocks = new Map(
    Array.from({ length: 8 }, (_, n) => [n, new Uint8Array(128).fill(0xee)] as const),
  );
  const flags = (time: number) => ((spec.weekday ?? 3) << 1) | (time >= 43200 ? 1 : 0);
  const record = (code: number, time: number) => {
    const t = time % 43200;
    return [flags(time), code & 0xff, t >> 8, t & 0xff];
  };
  const b0 = blocks.get(0)!;
  const cn = spec.cardNumber;
  const pointer = spec.pointer ?? spec.punches.length;
  b0.set([0xed, 0xed, 0xed, 0xed], 4);
  b0.set([(cn >> 16) & 0xff, (cn >> 8) & 0xff, cn & 0xff], 11);
  b0.set([pointer, (spec.reserve ?? pointer + 1) & 0xff], 18);
  if (spec.finish !== undefined) b0.set(record(2, spec.finish), 20);
  if (spec.start !== undefined) b0.set(record(3, spec.start), 24);
  if (spec.check !== undefined) b0.set(record(4, spec.check), 28);
  if (spec.clear !== undefined) b0.set(record(1, spec.clear), 32);
  spec.punches.forEach((p, k) => {
    if (p) blocks.get(SI6_BLOCKS_IN_PUNCH_ORDER[k >> 5])!.set(record(p.code, p.time), (k & 31) * 4);
  });
  return blocks;
}
