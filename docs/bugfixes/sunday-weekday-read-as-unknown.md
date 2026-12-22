# A card last used on a Sunday was never seen as old

**What happened.** Oxygen asks before it uses punches from another day. Punches made on a Sunday never gave that question, on any later day.

**Why.** A station writes the weekday beside each time, with Sunday as 0. `parseDayOfWeek` read 0 as "no weekday", and a card without a weekday counts as today's.

**Fix.** 0 is Sunday. So is 7, which Oxygen has used when it set station clocks. The weekday is only read for a check or finish that has a time; a record of four zero bytes was never written and names no day. The Reader BT was right already.

**Side effect.** A card whose weekday bits are 0 for some other reason, for example from a station whose clock was never set, is now asked about on other days than Sunday and Monday. Nothing is lost: the operator can confirm.

The E2E mock reader wrote weekday 0 on every card; it now writes today's.

Tests: `si-protocol.test.ts`, `reader-bt-mapping.test.ts` (`isPunchDataFresh`).
