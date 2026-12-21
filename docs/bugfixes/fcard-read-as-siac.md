# Card types were guessed from the number

**What happened.** An fCard (14,000,000 and up) was read as if it were a SIAC, with eight blocks and the SIAC punch layout. A card in the 9 million range was named SIAC, though it is an SI11. A card whose number fell outside every known range was filed as an empty readout.

**Why.** The station says which kind of card it sees: `E5` for SI5, `E6` for SI6, `E8` plus a series byte for all later cards. Oxygen ignored that and guessed from the card number.

**Fix.** `parseCardDetection` returns a `family` (how the card is read) and a name, both from the message. The number only separates cards that share a series: SI10, SI11 and SIAC, or SI8 and ComCard. A card with no known layout (fCard, tCard, or an unknown series whose number says nothing either) is refused at once: no read, no beep, and a message that names the type (`si:card-read-failed`, reason `unsupported`). A block 0 whose known series differs from the message's is asked for again, then the read fails.

**Not changed.** Readouts stored earlier keep the type they were stored with. The number ranges are observed Config+ behaviour; no fCard, ComCard or SI11 has been tried.

Tests: `si-protocol.test.ts` (typing table), `webserial.test.ts`, `e2e/webserial.spec.ts`.
