# A SIAC's production date was its battery date with another day

**What happened.** The Cards page showed a production date in the same month as the battery date, for every SIAC.

**Why.** The date was built from the battery's year and month plus byte 63 of block 3, which is not a production day.

**Fix.** Production month and year are in block 0, bytes 28 and 29. The date is now a month (`2024-02`), and is only given for a card with the battery mark (`73 69 61 63` at byte 112 of block 3). The four SIACs in the captured backup give 2023-05, 2024-02, 2026-03 and 2026-03, never later than their battery dates.

The battery voltage now needs the same mark, and only raw values 0 to 15 count. In a readout backup, where the clear record is overwritten, a SIAC's clear time comes from its second copy in block 3. Start and finish times still are whole seconds; the fraction some stations store beside them is kept in the readout's metadata.

**Not changed.** Readouts stored earlier keep the wrong date.

Tests: `si-protocol.readout-backup.test.ts`, against the captured cards.
