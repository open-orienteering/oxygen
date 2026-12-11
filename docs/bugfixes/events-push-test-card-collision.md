# `events-push.test.ts`: a refused registration answered `CARD_TAKEN` once in about 170 runs

## What happened

CI's integration job failed once (2026-12-09, PR 303) in
`packages/api/src/__tests__/integration/events-push.test.ts`, "a refused
runner.registered (unknown status, out-of-day start) creates no runner":
the push was expected to fail with `INVALID_PAYLOAD` and failed with
`CARD_TAKEN`.

## Why

The test picked its card at random in 98000 to 98899. The twelve
"is refused and writes nothing" cases before it, in the same event, each
register a runner on a random card in 95000 to 98999, so the two ranges
overlap. When the test drew a card one of those runners holds,
`runner.registered` on a station push was refused as `CARD_TAKEN`
(another runner on the card, `routers/events.ts`), which is checked before
the payload's status and start time. Two draws against twelve cards in
4000 numbers is a collision in about 0.6 % of the runs.

Nothing was wrong in the product: both refusals are correct, and the order
of the two checks is as intended.

## Fix

The test uses two fixed cards, 99400 and 99401, outside every range the
other tests of that event use (95000 to 98999, 99100, 99200, 99300).
