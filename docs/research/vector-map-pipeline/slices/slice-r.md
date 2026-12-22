# SLICES — Slice R — Reading every SI card, and safe backup reads (user 2026-12-21)

The full rows of this slice. New rows are added here; open rows are also listed in [SLICES.md](../SLICES.md).

A unit's backup is read whole or the operator is told what is missing; a unit is never cleared automatically while anything was left out; every card type a USB station can report is read, or refused with a clear message. Spec home: `docs/system/registration-and-readout.md` and `docs/si-protocol/`.

**Order.** R1 stands alone. R5 comes before the other card rows (R6–R9). R2 waits for slice N's N10 and N2, which rework how station commands are sent; R3 and R4 follow R2.

**Branch.** The PRs of this slice merge into `slice-r/si-card-reading`, not `main` (user 2026-12-22). The whole slice then goes to `main` in one PR.

| Id | Sub-slice | Depends on | Area | Status |
|----|-----------|------------|------|--------|
| R1 | **Control backup import makes no duplicates.** `importBackupPunches` inserts only records the event lacks and answers `inserted` and `duplicates`. Unit and integration tests; bugfix note | — | `api/{backupPunchDedupe,routers/control}.ts` | done (PR 367) |
| R2 | **Backup read plan.** The full flag (`0x3D`), the memory size and the pointer decide what is read; a unit that has started over is read as a ring. Failed punches (time high byte `F0` or more), records without a time and undecodable records are shown, never imported as punches. Automatic clear runs only when nothing was left out. The raw copy can be downloaded | N10, N2, R1 | `web/lib/{si-backup,webserial,backup-readout}.ts`, `web/pages/ControlsPage.tsx` | blocked: N10, N2 |
| R3 | **Readout backup cut by marks.** A card runs from its start block to the next start block instead of taking a fixed eight blocks; a doubtful slot is reported with its bytes | R2 | `web/lib/{si-backup,si-protocol}.ts` | blocked: R2 |
| R4 | **Backup reads kept on the server.** One new table with the raw bytes and findings of each read; failed punches listed on Backup Punches. They never enter `punches`, whose readers would count them | R2 | `api/prisma`, `api/routers/control.ts`, backup, restore, checkout, `web/pages/BackupPunchesPage.tsx` | blocked: R2 |
| R5 | **Card type from the station's message** instead of the number; SI11 and ComCard named; fCard refused clearly; SI5 with an erased punch pointer; SIAC production date; fractions in start and finish records | — | `web/lib/{si-protocol,webserial}.ts`, `web/lib/reader-bt/protocol.ts`, badges, search anchors | in review |
| R6 | **SI-Card6** read in full, up to 192 punches, live and in a readout backup | R5; R3 for the backup half | `web/lib/{si-protocol,webserial}.ts` | live half in review; backup half blocked: R3 |
| R7 | **SIAC voltage measured at readout** by a trigger that changes nothing else on the card and can never fail a read; one low-battery rule | R5 | `web/lib/{si-protocol,webserial}.ts`, `shared`, `web/pages/CardsPage.tsx`, `web/components/ReaderConnectionDialog.tsx`, `web/lib/offline/card-read-payload.ts`, card search anchors, `api/routers/cardReadout.ts` | in review |
| R8 | **Sunday is weekday 0** on the card, so a card last used on a Sunday is recognised as old | R5 | `web/lib/si-protocol.ts`, mock | in review |
| R9 | **tCard**: 25 records of 8 bytes with date, time and unit serial | R5 | `web/lib/{si-protocol,webserial}.ts` | in review |
| R-hw | **Hardware checks**: a unit that has started over, short SIAC slots, failed punches, clear on a full unit, a Sunday punch, the battery trigger, and any card type not yet read on a real card | R2, R3, R7 | — | manual |
