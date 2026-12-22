# SI card protocol: what package 6 left out

Items found while fixing [SI-04, SI-05, SI-06, SI-09, SI-13, SI-18 and SI-24](si-card-protocol.md) that were left for later, with the reason.

- **Midnight unwrap (decision D2).** The card order is kept (SI-09), but times are never unwrapped across midnight. The plan is to unwrap card times to within +-12 h of the start end to end (about 18 `finish - start` sites in 13 files), together with SI-33 and SI-34. Until then a run that crosses midnight is as wrong as before in running time.
- **tCard decoder (D4).** Done 2026-12-22 (slice R, row R9), from the documented layout; no real tCard has been read. An fCard in a readout-station backup is still skipped by the backup parser, reported on `BackupResult.skippedSlots` and blocks the auto-clear (the raw bytes go to the console). The skipped slot is **not uploaded**: `importReadoutBackups` would store it with no punches and `pushReadoutBackup` could promote it as an empty readout.
- **Owner data of SI8/SI9/pCard.** The SI8 text in the capture (`2220164;SPORTident Swede;` at byte 32) is not parsed.
- **SI-25, SI-28 and the rest of SI-48; SI-43.** Not touched.
- **`getCardType` ranges and PTD bit 7.** Settled 2026-12-22 (slice R, row R5): see [card-layouts.md](../si-protocol/card-layouts.md).
- **0xFF extended branch of `extractFrame`.** The extended frame form is only resynchronised on a bad CRC; its length handling is otherwise as before.
- **SI-31 leftovers.** `buildSetTime`, `encodeStationCode`/`decodeStationCode`, `parseTimeDrift`, `parseBackupPage` table tests and `addRecentCard` have no unit tests. The new fake serial port (`webserial.test.ts`) makes them cheap to add.
- **E2E for SI-06.** The mock reader has no backup memory, so the incomplete-backup message and the no-clear rule are covered by unit tests of the walk only.
- **Bluetooth retries and timeouts.** Reader BT retries a read once and then gives up (it now reports `si:card-read-failed`); an unsolicited card message that cannot be decoded reports no failure (the card number is unknown).
- **SI9 and pCard offsets** (56 and 176) come from MeOS, not from a capture. Check them with a real card before relying on them.
- **SI5 in the serial reader** expects the 130-byte `0xB1` frame (station code + 128 bytes, no block number) the protocol describes; no live SI5 read is in the capture.
- **Code-only punch with time 0 (L3).** `packages/shared/src/readout.ts` (split times, about :388-406): a punch kept as `{controlCode, time: 0}` (a code with no time, SI-24) gives a negative split and resets the previous-time reference. Fix together with SI-33.
- **Merge heuristic (L4).** A card punch whose clock runs ahead attracts later radio punches in front of it: card 31@10:06, 32@11:12, 33@10:18 plus radio 34@10:25 gives 31, 34, 32, 33. The old sort by time also gave a mispunch here, so it is not a regression; a better rule needs the course.
