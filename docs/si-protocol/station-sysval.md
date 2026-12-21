# SPORTident station settings (SYS_VAL)

The 128 bytes a station returns to `GET_SYS_VAL` (`0x83`, offset `0x00`, length `0x80`) and what Oxygen knows about each. A reply has three bytes in front: `0x00`, the station code, the echoed offset. The offsets Oxygen uses are `SYSVAL` in `packages/web/src/lib/si-protocol.ts`.

There is no vendor specification in the repository. Every row says where it comes from:

| Mark | Meaning |
| --- | --- |
| **Oxygen** | Seen in a capture in this repository, or written by Oxygen in the field |
| **Config+** | What Config+ 2.12.0 writes and reads for this setting, on BSx7, BSx8 and BSx9 with firmware below 700. It settles the name of a bit, not what a given firmware does with it; not tried on a unit here |
| **Agreed** | The outside sources agree; not checked on a unit here |
| **Conflict** | The sources disagree, or disagree with Oxygen's code |

Outside sources, used for facts only (no code copied): [sireader2.py](https://github.com/per-magnusson/sportident-python), [sportident.js](https://github.com/allestuetsmerweh/sportident.js), [sportident-web](https://github.com/dulcilubio/sportident-web), and SPORTident's [Config+ guide](https://docs.sportident.com/user-guide/config-plus), which names the options but not the bytes. The capture is `packages/web/src/lib/__tests__/fixtures/station-frames-pcap.ts` (one BSM8, firmware 657).

The Config+ rows were read from the program on 2026-12-21 for interoperability: facts only, no code.

**Rule:** a setting marked Conflict is never written by the unit settings page. Two settings go against that on purpose and are written the way Config+ writes them: the feedback pair in `73`, and the second copy of the operating time in `7B-7D`. Both are checked on a unit in N-hw2 ([slice-n.md](../research/vector-map-pipeline/slices/slice-n.md)).

**Firmware 700 and later uses another layout** (among others, a little-endian operating time). Nothing here applies to it, nor to models other than BSx7, BSx8 and BSx9, and Oxygen should refuse to write to such a unit.

## Identity and state (read only)

| Offset | Field | Evidence |
| --- | --- | --- |
| `00-03` | Serial number, big-endian (BSx7 and later) | Oxygen |
| `04` | The two serial ports: bits 3-5 one port, bits 0-2 the other (`110` USB, `101` RS232) | Config+. Oxygen reads bit 0 as "SRR on", which is **wrong**: the captured USB BSM8 has `F7` (row N2). On the SRR dongle sireader2 reads bit 1 as auto send, bit 2 as time sync |
| `05-07` | Firmware, three ASCII digits | Oxygen |
| `08-0A` | Build date, YY MM DD | Oxygen |
| `0B-0C` | Model id (`MODEL_ID_NAMES`) | Oxygen |
| `0D` | Backup memory, KB | Oxygen |
| `15-17` | Battery date, YY MM DD | Agreed, fits the capture |
| `18-1B` | Battery capacity, big-endian, / 3600 mAh | Config+; the capture gives exactly 1000 mAh. sireader2 and sportident-web use `19-1A` × 16/225, which gives 999.96; sportident.js reads it raw. `parseStationInfo` still returns the raw `19-1A` (row N2) |
| `1C-1D`, `21-22` | Backup pointer, high and low half | Oxygen |
| `34-37` | Battery used, big-endian, / 3600 mAh; unknown when `34` is `FF`. Used percent = used / capacity | Config+, sportident.js. sireader2 reads `35-37` |
| `3D` | Backup overflowed when not `00` | Agreed. Before an erase Config+ resets it to `00` and `21-22` to `0100`; Oxygen sends only the erase |
| `50-51` | Battery voltage, × 5/65536 V. `9999` (3.00 V) just after a wake-up is a placeholder | Oxygen |
| `64-6B` | Bitmap of the modes the unit allows: mode *m* has bit `7 - (m mod 8)` of byte `64 + m/8`. SIAC test (`11`) is not listed even where it is allowed | Config+; the captured BSM8 lists 1-5, 7, `0A`, `12`-`14` |
| `75-7A` | Date and time. Config+ stamps it on every Apply as the last configuration change, and sportident.js calls it the last write; sireader2 and sportident-web call it the wake-up time | **Conflict** on the meaning |

## Settings

| Offset | Field | Values | Evidence |
| --- | --- | --- | --- |
| `33` | SI-Card6 with 192 punches | `FF` on, `C1` off; always `FF` in Clear mode | Config+; the capture has `FF`. The outside sources also list `08` and `00` |
| `34` | SRR dongle channel, on the dongle only | `00` red, `01` blue | sireader2; on other units the byte belongs to the battery state |
| `70` | Program | always `30` | Oxygen and Config+ always write `30`, the SIAC functions included. Oxygen's name for it is "competition"; sireader2 and sportident.js read bit 5 as training. sportident-web saw `38` on four stations set with an unnamed Config+ version; that bit is unknown |
| `71` | Operating mode | see below | |
| `72` | Control code, low 8 bits | | Oxygen |
| `73` | Optical feedback; bits 6-7 are control code bits 8-9 | bit 0, with bit 1 set to the same value | Oxygen (code bits), Config+ (bit 0 with bit 1) |
| `73` | Acoustic feedback | bit 2 | Config+ and all three outside sources. Oxygen's reader setup treats bit 1 as the beep, which disagrees; checked by ear in N-hw2. Config+ always sets bits 4 and 5 and clears bit 3 |
| `74` | Protocol bit 0: extended protocol (off = Config+'s "Legacy protocol") | | Oxygen |
| `74` | Bit 1: auto send | | Oxygen |
| `74` | Bit 2: handshake (card readout) | set only in Readout with auto send off | Oxygen, Config+ |
| `74` | Bit 3: Sprint 4 ms | Start, Finish, their beacon forms, Printout and the trigger modes | Config+, sportident.js |
| `74` | Bit 4: access with password only | Config+ never sets it | Agreed. **Never write it** |
| `74` | Bit 5: stop if backup is full | Readout (and Printout on BS7-P) | Config+, sportident.js |
| `74` | Bit 7: read out the card after a punch | Config+ never sets it | Agreed |
| `7E-7F` | Operating time, minutes, big-endian, 2 to 5759 | | Oxygen, Config+ |
| `7B-7D` | The same time again: `7B` counts 12-hour halves, `7C-7D` the remaining seconds, big-endian; the total is the operating time plus 2 s | Write it together with `7E-7F` | **Conflict** on the meaning: Config+ writes it from the operating time, the outside sources call it a sleep time in the same encoding. The captured `00 0E12` (3602 s) stands beside 60 min. `programControl` leaves it stale (row N8) |

Control codes: the code fields hold 1–1023. Config+ allows 1–511.

### Operating mode (`71`)

| Value | Mode | Evidence |
| --- | --- | --- |
| `02` `03` `04` | Control, Start, Finish | Oxygen |
| `05` | Readout | Oxygen |
| `07` `0A` | Clear, Check | Oxygen |
| `0B` | Printout; firmware 649 and later forces auto send on and legacy off | Agreed |
| `0C` `0D` | Start and Finish with trigger (BS7-S) | Agreed |
| `12` `13` `14` `15` | Beacon Control, Start, Finish, Readout, combined with the radio bits below | Oxygen for Control and Finish |
| `1F` | Beacon slave (BS11 gates) | sportident.js, from the old SI Config |
| `01` + code 123 / 124 / 125 / 127 | SIAC battery test / ON / OFF / radio readout; firmware 588 (BSx7, BSx8) or 656 (BSF9, BSM9) and later | Config+, Agreed |
| `11` + code 124 | SIAC test, sent as `31` plus the radio bits; same firmware limits | Config+, Agreed |

In a beacon mode, bits 5-7 choose what the SIAC sends by radio. These values are recorded in the code as seen in Config+ 2.11 traffic (the captures are not in the repository), and Config+ 2.12.0 writes the same. Bit 5 stands for punching mode, which it always sets here:

| Bits 5-7 | Radio |
| --- | --- |
| `20` | No radio |
| `60` | Last record (Oxygen's default) |
| `A0` | All records |
| `E0` | Unsent records |

So Beacon Control with "last record" is `72`. Code that compares modes must mask with `1F` first. sportident-web reports that some units refuse the bare `12`–`15` form without bit 5.

## Commands beside SYS_VAL

| Command | What it does | Evidence |
| --- | --- | --- |
| `86` + `00` / `FF` / `01` | Store the present settings in the unit as its default / restore them / clear the store. The data byte must never be free input: `42` clears the mass start time of a printout station | Config+ |
| `82` + SYS_VAL, `8F`, clock, `F5` | Config+'s factory reset. It overwrites the calibration values in `40-4F` and the battery capacity, and `8F` is also how it boots new firmware. **Never send it** | Config+ |
| Set time | The weekday bits run from Sunday 0 to Saturday 6. Oxygen sends 7 on a Sunday (row N7) | Config+. The capture's `75-7A` is Sunday 2026-05-24, with weekday bits 0 |

## Not known

What the unit keeps in its default store, which of the two operating times the firmware uses, and the meaning of `38` in `70`. For BS11, *Punching / Timing mode* is `71` bit 5 (1 is punching) and *Flip display* is `2F` = 1 from firmware 700, both from Config+ only.
