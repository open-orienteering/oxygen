# Programming SPORTident units

How Oxygen reads and programs SI stations, and the design of the unit settings page (slice N). The byte map is in [si-protocol/station-sysval.md](../si-protocol/station-sysval.md).

**Status:** the unit settings page below is planned, not built; see [Pending](#pending). Programming on the Controls page is in use.

## Direct and remote

A command goes to one of two stations:

- **Direct**: the station on the USB cable (`SET_MS 'M'`).
- **Remote**: the unit on its coupling stick (`SET_MS 'S'`). Every command after that is forwarded, the destructive ones too, until the station is put back in direct mode.

## Programming on the Controls page

The Controls page programs the unit **on the stick**, never the station on the cable, with the code and type of a control in the event, and records the unit in `control_units`. `SIReaderConnection.programControl` (`packages/web/src/lib/webserial.ts`) sends one bulk `SET_SYS_VAL` over `0x10`–`0x7F`, sets the clock and erases the backup.

On every connect Oxygen also puts the station on the cable in direct mode, turns extended protocol, handshake and feedback on, and turns **auto send off** (`ensureStationConfig`), because a reader that pushes records would break card readout. A station programmed elsewhere as an autosending control therefore stops sending once Oxygen connects to it.

## The unit settings page

Any unit, any setting, without an event's controls: what Config+ does in direct and remote mode.

### Shape

- A page of its own at `/:nameId/station`, opened from the Controls toolbar and from a USB station's row in the reader dialog. No floating panels, no help paragraphs.
- It writes nothing to the database. The Controls page stays the path that records units for an event.
- On top: the reader (when there are several), the target (*This station* / *Unit on the stick*), Read, one status line.
- Sections: **Overview** (identity, battery, clock and drift, backup count, the raw bytes read only), **Configure** (a draft form), **Clock and actions** (set time, beep, switch off), **Backup** (read, export as CSV, clear).
- One button puts the station on the cable back to a readout station.

### Read

Remote reads wake the unit for up to 30 s, with progress and Cancel. sportident-web measured 22.8 s for a sleeping BSF8.

### Apply

1. Read the unit again. Stop if the model is not a known BSx7, BSx8 or BSx9 or the firmware is not three digits below 700 (another byte layout), if the serial number or the target differs from the one the draft was read from, or if a byte the draft changes has changed meanwhile.
2. In remote mode, stop if the answering serial is the reader's own.
3. The review line lists each change as *old → new* and what happens to the backup. An extra tick is needed when records would be erased, or when the station on the cable leaves Readout mode.
4. Write only the byte ranges that change. Check each reply's echoed offset; a NAK or a missing reply stops the run.
5. Set the clock from the computer.
6. **Erase the backup only when the mode changes.**
7. Read back and compare. Show the actual values, and keep the rest of the draft after a failure.

### Never written

`0x00`–`0x0F` (identity, serial ports), `0x10`–`0x6F` except `0x33`, `0x70`, `0x75`–`0x7A`, and in `0x74` bit 4 (password only) and extended protocol off (Oxygen could not talk to the unit afterwards). The page does not use the bulk write of `programControl`, which also writes back battery and backup-pointer bytes from an earlier read.

### Settings that come later

Sprint 4 ms, Stop if backup is full, SI-Card6 with 192 punches, the SIAC functions and Printout come in row N7, after the write check. Their bytes are what Config+ 2.12.0 writes. The operating time is stored twice, so a change writes both `0x7B`–`0x7D` and `0x7E`–`0x7F`.

### Left out

| Config+ feature | Why |
| --- | --- |
| Firmware update | Closed protocol; a failed write can ruin the unit |
| Factory reset | It replaces the unit's calibration values with generic ones and uses the command that also boots firmware |
| *Apply as default*, *Restore* | Browser presets stand in for them (N9). The command is known from Config+ (`0x86`), so N9 can take it up if the user wants it |
| Turning legacy protocol on, changing the baud rate | Oxygen could not talk to the unit afterwards |
| SI-Master modes | Chosen on the unit with the Service/OFF card |
| Card owner data, SIAC feedback length | Writes to cards, a separate feature |
| SRR dongle settings | The sources conflict |
| BS11 *Flip display*, *Punching / Timing*, and any unit with firmware 700 or later | Another byte layout, and no BS11 to test on |

## Pending

The page is slice N; rows, order and the check on real units are in [slice-n.md](../research/vector-map-pipeline/slices/slice-n.md).
