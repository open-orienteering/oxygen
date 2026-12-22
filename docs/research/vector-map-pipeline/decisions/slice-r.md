# Decision log: Slice R — Reading every SI card, and safe backup reads

Part of the vector map pipeline's decision log; the index and the rules for adding rows are in [../README.md](../README.md#decision-log). Rows are in the order they were recorded.

| Date | Topic | Decision | Rationale |
|------|-------|----------|-----------|
| 2026-12-21 | Scope | **The user: "I want to fix all issues that we found. And implement support for all card types as well."** The issues are eight gaps found by comparing Oxygen with observed Config+ behaviour, plus what planning found on the way | Three of them can lose data when a unit is cleared after reading |
| 2026-12-22 | R1: no unique index for backup punches | The import compares before it inserts; existing duplicates stay | Existing events hold duplicates, so an index migration would fail; the key has nullable columns |
| 2026-12-22 | Branch | **The user: "merge all 9 PRs into one feature branch instead, without asking."** Branch `slice-r/si-card-reading` | One review and one release of the slice |
| 2026-12-22 | R5: codes above 511 | A punch with flag bit 7 keeps its code (`+512`) and gets a warning; observed Config+ behaviour reads the bit as a fraction | Oxygen can program such codes, and a silent change would lose them |
| 2026-12-22 | R5: fractions | Start and finish stay whole seconds; the fraction is stored beside them | Results in tenths are a separate decision |
| 2026-12-22 | R5: series check | Block 0 is refused only when both its series and the message's are known and differ | An unknown byte must not make a card unreadable that reads today |
| 2026-12-22 | R5: 15.0-16.7M | No longer named SIAC by number; with an unknown series too, such a card is refused | No card is known in that range. With series 15 it still reads as a SIAC |
| 2026-12-22 | R5: SI5 number in a control's backup | Left to N2 (slice N), which already changes that rule | Two PRs changing the same lines |
| 2026-12-22 | R8: empty records | A header record of four zero bytes names no weekday, instead of Sunday | It was never written; calling it Sunday would ask about cards for no reason |
| 2026-12-22 | R6: the 192-punch setting | Suggested in the message only when block 2 is what did not come (`si6Setting` on the failure) | No station has been tried; when block 2 came, the setting is not the cause |
| 2026-12-22 | R9: built without a real card | The record layout is now known from observed Config+ behaviour, bit by bit, so the row the plan held back is built. All 25 slots are read; punches more than a day apart give a warning and are kept | The user asked for every card type; no punch counter is known for a tCard |
| 2026-12-22 | R7: measuring is on by default | A switch in the reader dialog turns it off, per browser | A voltage that may be months old is no help; the request changes nothing else on the card. Not released before a check on a real SIAC |
| 2026-12-22 | R7: the verdict is stored | `card_readouts.battery_low`, a column that existed and was never filled, is set at storing from voltage, threshold and flag. The plan had the web work it out | The list shows only the voltage; with the verdict it needs no metadata, and the filter and the detail agree |
| 2026-12-22 | R7: no receipt change | Both receipt printers have a SIAC battery line, but the server never fills it (`siac: null`), so nothing uses the rule there yet | Whoever fills it must take the verdict from `siacBatteryState` |
