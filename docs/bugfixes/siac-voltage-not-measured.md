# The SIAC battery voltage could be an old one

**What happened.** The Cards page showed a SIAC's battery voltage as if it had been measured at the readout. It was the value the card last stored, which can be months old. A weak battery could look fine.

**Why.** A SIAC measures its battery only when asked. Oxygen read block 3 without asking. It also ignored the threshold and the battery flag that the card keeps beside the voltage.

**Fix.** A USB station now asks a SIAC to measure right after block 0, then reads on. The request can never fail a read: no answer within 300 ms means that the stored value is used, and the card's details say so. It is on by default, with a switch in the reader dialog. One rule, `siacBatteryState`, decides low, getting low or OK, and counts the card's own threshold and flag.

**Not changed.** Readouts stored earlier keep their voltage and are judged by the voltage alone. The Reader BT is not asked to measure.

**Not tried on a real card.** The request comes from observed Config+ behaviour. It must be checked on a real SIAC before a release (row R-hw of [slice R](../research/vector-map-pipeline/slices/slice-r.md)).

Tests: `webserial.test.ts` (measurement and its failure cases), `voltage.test.ts` (the rule), `readout-apply.test.ts` (the stored verdict), `e2e/webserial.spec.ts`.
