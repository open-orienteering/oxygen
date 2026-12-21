# Reading a unit's backup twice doubled its punches

**What happened.** Reading the backup memory of the same control unit twice stored every punch twice on the Backup Punches page, and wrote every journal entry twice.

**Why.** `control.importBackupPunches` relied on `createMany({ skipDuplicates: true })`. That skips rows that break a unique index, but the only unique index on `punches` covers `source = 'online_input'`. Each imported row also gets a new id, so nothing ever counted as a duplicate.

**Fix.** The import loads the event's backup rows for the cards in the batch and inserts only what is new (`packages/api/src/backupPunchDedupe.ts`). Two rows are the same record when card, control code and time agree, the unit agrees or is unknown on one side, and date and fraction agree where both rows have them. A row that came from another node through the journal has no date, unit or fraction. Dates count as equal within 20 hours, because each browser converts the unit's clock in its own time zone. Two units at one control keep their own rows on the node that imported them. A per-event lock keeps two imports at once from missing each other's rows. The answer now has `inserted` and `duplicates`.

**Not changed.** Duplicates that are already stored stay. There is no unique index: existing events hold duplicates, so creating it would fail, and the key has nullable columns.

Tests: `packages/api/src/__tests__/backupPunchDedupe.test.ts`, `integration/backup-punch-import.test.ts`.
