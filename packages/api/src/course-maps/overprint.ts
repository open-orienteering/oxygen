/**
 * The event's overprint sizes as the API reads them (slice K, K13; docs/course-layout.md §10): the
 * `events.overprint` column parsed, `{}` (the IOF sizes) for a value that does not parse. One bad value must
 * not stop every print of the event, so it is logged and read as the default (as an unparseable shared page
 * object is skipped, K5a).
 */
import { type EventOverprint, eventOverprintOf } from "@oxygen/shared";

export function readEventOverprint(stored: unknown, eventId: bigint): EventOverprint {
  const value = eventOverprintOf(stored);
  if (value !== null) return value;
  console.warn(`events.overprint of event ${eventId} does not parse; the IOF sizes are used`);
  return {};
}
