# SI card memory layouts

How Oxygen decodes the memory image of an SI card (`parseSI8CardData`, `parseSI10CardData` in `packages/web/src/lib/si-protocol.ts`; table in `SI_CARD_LAYOUT`). There is no vendor specification in the repository: every row says where its offset comes from. The punch area, not the header, is what differs between series.

## Which card is it

The station's detection message decides how a card is read (`parseCardDetection`), not the card number:

| Message | Series nibble | Read as | Name |
| --- | --- | --- | --- |
| `E5` | | SI5, one block | SI5 |
| `E6` | | SI6, one to seven blocks | SI6, whatever the number |
| `E8` | 1 / 2 / 4 / 6 | small, two blocks | SI9 / SI8 (ComCard for 2,800,000-2,999,999) / pCard / tCard |
| `E8` | 15 | large, up to eight blocks | SI10 for 7M, SI11 for 9M, otherwise SIAC |
| `E8` | 14 | refused (`unsupported`): no layout is known | fCard |
| `E8` | other | as the number range suggests, warning `series-unknown`; refused when that says nothing | |

Series 14, the ComCard range and 9M as SI11 are observed Config+ behaviour, not tried on a card. `getCardType(number)` is for lists that have only a number. It adds fCard for 14.0-14.99M and SI6 for 16,711,680-16,777,215.

An SI5 number is the 16-bit value when the series byte is 0 or 1, otherwise series x 100,000 plus that value.

## Header (block 0, all cards from SI8 up)

| Bytes | Field | Evidence |
| --- | --- | --- |
| 4-7 | clear station + time (the backup overwrites it with `ea ea ea ea`) | capture (see [readout-backup-format.md](readout-backup-format.md)); unverifiable on a live read |
| 8-11 | check: PTD, code, time (2) | capture: SI8 2220164 check `2 Sa 10:20:12` |
| 12-15 | start | capture |
| 16-19 | finish | capture: 2164102 finish `11 Sa 11:37:35` |
| 20 | reserve punch pointer, SI10 / SI11 / SIAC: byte 22 minus 1. A mismatch gives the warning `reserve-pointer` | capture (four SIACs) |
| 22 | punch counter (**can include blank slots**) | capture: 2164102 counter 27, records 1-5 blank |
| 24 | series, low nibble (`& 0x0f`) | capture: SI8 `02`, SIAC `0f`; MeOS `getCard9Data` |
| 25-27 | card number, big-endian | capture |
| 28-29 | production month and year, only on a card with the battery mark | capture (four SIACs) |

PTD byte: bit 0 = PM (+12 h), bits 1-3 day of week, bits 6-7 high bits of the control code (`code = ((PTD & 0xC0) << 2) | CN`). In check, start and finish records bit 7 instead means that the code byte is the fraction of the second in 1/256 s (capture: 8506707 start `87 e4 5c 58`, finish `87 9c 5f a3`). Oxygen keeps the time in whole seconds and stores the fraction as `startSubSecond` / `finishSubSecond`.

In a punch record MeOS takes only bit 6 for the code. Oxygen uses bits 6-7, because it can itself program codes above 511; a punch with bit 7 gives the warning `code-above-511`.

## Block 3 of a card with a battery (SIAC)

Offsets are within the block. The battery mark `73 69 61 63` at 112-115 tells such a card; without it there is no voltage and no production date.

| Bytes | Field |
| --- | --- |
| 56-59 | second copy of the clear record; used when bytes 4-7 of block 0 are `ea ea ea ea` |
| 60-62 | battery date: year, month, day |
| 64-65, 66-67 | hardware and software version |
| 71 | battery voltage, raw 0-15: `1.9 + raw x 0.09` V; anything else means none |
| 72-73 | clear counter |
| 84 | the card's own low-battery threshold, same scale as byte 71 (normally 2.44 V) |
| 85 | battery flag: `AA` is good, anything else means the card reports a bad battery |

### Making a SIAC measure its battery

Byte 71 holds the card's latest measurement, which can be old. The write `EA` with data `7E 05 05 05 05` (the word address, then a fixed pattern) makes a SIAC measure and store a new value; the station answers `EA`. Observed Config+ behaviour, not yet tried by Oxygen on a real card. Oxygen writes nothing else to a card.

## Punch area per series

Offsets are into the concatenated image (block 0 at 0, block 1 at 128, ...).

| Series | Card | First punch | Record | Max | Blocks read | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | SI9 | 56 | 4 B | 50 | 0-1 | MeOS `getCard9Data` only, not captured |
| 2 | SI8 | 136 | 4 B | 30 | 0-1 | capture, two cards: 2220164 first punch (48 @ 10:27:46) at image byte 136, owner text `2220164;SPORTident Swede;` at 32; 2164102 first slot at 136, record 6 (72 @ 11:27:37) at 156. MeOS agrees |
| 4 | pCard | 176 | 4 B | 20 | 0-1 | MeOS only, not captured |
| 6 | tCard | 56 | 8 B | 25 | 0-1 | observed Config+ behaviour only, not captured |
| 15 | SI10 / SI11 / SIAC | 512 (block 4, byte 0) | 4 B | 128 | 0-3 personal data + 4..7 punches | capture (three SIACs) and MeOS |

Each small layout ends inside the 256-byte image (`56 + 50*4 = 256`, `136 + 30*4 = 256`, `176 + 20*4 = 256`, `56 + 25*8 = 256`). For a large card slot k is at block `4 + floor(k/32)`, byte `(k % 32) * 4`.

The series byte decides the layout; an unknown series falls back to the card-number range (`getCardType`).

The SI5 has one block: punch pointer at byte 23 (count plus one, at most 37). `00`, `EE` or `FF` is an erased pointer: no punches, warning `pointer-erased`. Above 37 all 36 slots are read, warning `pointer-out-of-range`.

## tCard

**From observed Config+ behaviour only: no tCard has been captured or tried.** The header is an SI8's. A punch has 8 bytes (`parseTCardPunch`):

| Byte | Field |
| --- | --- |
| 0 | control code (0: no punch) |
| 1-3 | bits 23-6, big-endian: serial number of the unit |
| 3-4 | bits 13-10 year (modulo 16), 9-6 month, 5-1 day, 0 PM |
| 5-6 | seconds since midnight or noon |
| 7 | 1/256 s |

No punch counter is known for this card, so all 25 slots are read and the blank ones left out. A record left over from an earlier race would therefore count as a punch; whether a clear wipes them is not checked on a card. Punches more than a day apart give the warning `mixed-dates`; none is dropped, because a unit with a wrong clock would then lose a real punch. A live read stores the unit serial and the fraction with the punch; an imported readout backup does not.

## SI6

**From documentation only: no SI6 has been captured or tried.** The layout is in `sireader2.py` and agrees with observed Config+ behaviour (`parseSI6CardData`). The station answers `E1` with one block, in the same frame as `EF`.

| Block 0 bytes | Field |
| --- | --- |
| 4-7 | block mark `ed ed ed ed` |
| 11-13 | card number, big-endian |
| 18 | punch pointer, the number of slots in use (at most 192). `EE` or `FF` counts as 0, warning `pointer-erased` |
| 19 | reserve pointer: byte 18 plus 1. A mismatch gives the warning `reserve-pointer` |
| 20-23, 24-27, 28-31, 32-35 | finish, start, check, clear |

All records have the 4 bytes of an SI8 record, with PM flag and weekday. So the times need no 12-hour guess, unlike an SI5's.

Punches 1-64 are in blocks 6 and 7, punches 65-192 in blocks 2 to 5, 32 slots each. Oxygen reads block 0 and then only the blocks the pointer asks for, in that order. Block 1 and the end of block 0 hold owner text, which is not read. Whether a station sends blocks 2 to 5 with its 192-punch setting off is not known. When block 2 does not come, the read fails and the message suggests checking that setting.

SI6 cards in a readout station's backup are not decoded yet; they are reported as skipped.

## Reading the slots

- A card has `min(counter, max)` slots to look at. Nothing after slot `n - 1` is read: SIAC 8506707 has counter 12 and a stale record 13 (`124 We 18:22:12`) that must not become a punch.
- Slots are consumed by position. A blank slot (`ee ee ee ee` or `00 00 00 00`) emits nothing but still counts toward the counter: SI8 2164102 has counter 27 with five blank slots, so 22 punches. Do not reject a card because `punches.length < counter`.
- A slot with a control code and no time (`ee ee` time) is kept as `{ controlCode, time: 0 }`; code 0 is dropped. `punchCount` stays the raw counter (display only).
- Times are seconds since midnight (+43200 with the PM bit); no day or midnight handling here.

## Not verified

- Clear time on a live read (bytes 4-7); the capture is a backup. A SIAC's copy in block 3 is (8007045: cleared 18:40:31, checked 18:40:34).
- SI9 and pCard offsets and capacities (MeOS only), all of tCard and SI6, owner data of SI8/SI9/pCard (the SI8 text in the capture sits in 32..135).
- PTD bit 7 in a punch record: a control code above 511, or a fraction as in start and finish.
- Midnight: a card that crosses midnight lists its punches in card order with times that wrap. Matching keeps the card order (SI-09); unwrapping times to the event day is a follow-up.
