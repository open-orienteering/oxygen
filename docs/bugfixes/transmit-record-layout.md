# Bugfix: autosent punches read with the wrong card number and time

## Symptom

A BSM7 in Control mode with code 31 and autosend on sent a punch when a SIAC
was put in it. Oxygen's parser read it as card **31277** at **12:31:35**. The
card was in the 8 000 000 range, and the punch was made at about 19:19.

## Root cause

`parseTransmitRecord` in `packages/web/src/lib/si-protocol.ts` read the `0xD3`
transmit record as `CN1 CN0 | card(3) | TD | TH TL`. The station gives the
card four bytes:

```
CN1 CN0 | SI3 SI2 SI1 SI0 | TD | TH TL | TSS | MEM2 MEM1 MEM0
```

So the parser took `SI3 SI2 SI1` as the card number, which divides the number
by 256. It read `SI0 TD` as the time and looked for the PM flag in `SI1`. Its
only test used a made-up fixture in the same wrong layout, so the test
passed. Working the printed values back gives `SI3..SI1 = 00 7A 2D`,
`TD = 0x07` (Wednesday, PM) and `TH = 0x67`, which is 19:19 and matches the
clock. `sireader2.py` (per-magnusson/sportident-python) reads the same layout.

The parser dates from the initial commit. Nothing in the app listens for the
`si:punch` event that `SIReaderConnection` sends with it, so card readout and
results were never affected.

## Fix

The parser now follows the layout above:

- The card number comes from `SI2 SI1 SI0`. As in card detection, a number
  below 500000 is an SI5 card whose series 2–4 becomes the 100000s digit.
- The PM flag is `TD` bit 0, and the time is `TH TL` after it.
- `0xEEEE` (no time) gives `null`.

The test fixture now uses the 13-byte record and checks a PM time, an AM time
and both kinds of SI5 numbering. The record itself was not captured, only the
values the old parser printed from it.
