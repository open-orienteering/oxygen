# A class's first start was shown relative to the zero time

**Found:** 2026-12-23, while the class operations were described for MCP clients.

## What happened

After a start draw, the class panel said "First start 01:00:00" for a class that starts at 10:00:00 in an event with zero time 09:00:00. `class.detail` answered the stored column as it is, which is relative to the event's zero time, and the panel shows it as a time of day. `class.create`, `class.update` and `class.bulkUpdate` wrote their `firstStart` into the column without a conversion. Nothing in the web app sends it, so no wrong row was made, but any other client that did, with the time of day that every other operation takes, would have stored a time that is hours late.

The draw itself was never affected: `draw.defaults` and `draw.execute` convert.

## The fix

`classRouter.ts` converts at the boundary, as AGENTS.md §8 asks: `toAbsolute` on the way out, `toRelativeChecked` on the way in, so a time exactly at the zero time is refused like everywhere else. The input has the bounds of a time of day (`absoluteTimeSchema`). Rows and the journal are unchanged.

## Test

`class.test.ts`, "a class's first start".
