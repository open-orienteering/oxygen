# An SI6 gave its number but no punches

**What happened.** An SI6 at the readout gave an empty readout: the card number, no punches and no finish. A runner with an SI6 looked as if they had not started, or the read was held as "no finish". The guide said SI6 was supported.

**Why.** Only the detection message was handled. No block was ever read.

**Fix.** The card is read in full, up to 192 punches, with check, start, finish and weekday. A card that stops answering half way fails the read, as for the other cards. When the station does not send the blocks above punch 64, the message suggests checking its 192-punch setting, the likely cause.

**Not verified.** The layout comes from documentation. No SI6 has been read by this code yet, and SI6 cards in a readout station's backup are still skipped.

Tests: `si6.test.ts` and `webserial.test.ts` with a synthetic card, `e2e/webserial.spec.ts`.
