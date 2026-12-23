# The card panel showed punches without control codes

**Found:** 2026-12-23, while the card operations were described for MCP clients.

## What happened

On the Cards page an opened card listed its punches with a time and no control code, and never its check, start or finish. `cardReadout.cardDetail` still read the readout log in the old MeOS shape (`type` instead of `controlCode`), and looked for the start and finish punches there. The log has control punches only: the start, finish and check times of a read are on the card's row.

## The fix

`cardDetail` answers what the card's row holds (`cards.punches_raw`), which has all of them. After a read that is held, such as a hire card that was cleared after the finish, that is still the run the result came from; the read itself is in the panel's history. A card without punches on its row answers the last readout's.

The same list and panel marked a card as rented only when its fee was above 0. A card rented at the event's own fee has a fee below 0 (the MeOS convention) and is marked now, as it is at the reader.

## Test

`card.test.ts`, "cardReadout.cardDetail".
