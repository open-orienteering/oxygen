# An SI5 with an erased punch pointer read as 36 punches

**What happened.** An SI5 whose punch pointer (byte 23) is erased (`EE` or `FF`) was read as holding the maximum number of punches, so leftovers in the slots became punches.

**Why.** The count was the pointer minus one, cut to 36. 238 minus one is also "36".

**Fix.** `00`, `EE` and `FF` now mean no punches, with the warning `pointer-erased`. Any other value above 37 still reads all 36 slots, with the warning `pointer-out-of-range`. Warnings are stored with the readout (`metadata.readWarnings`) and shown in the readout history on the Cards page.

The same change adds `reserve-pointer` for SI10, SI11 and SIAC, when the reserve pointer (byte 20) is not one less than the pointer. The card is still read.

Tests: `si-protocol.test.ts` ("punch pointer"), `si-protocol.readout-backup.test.ts`.
