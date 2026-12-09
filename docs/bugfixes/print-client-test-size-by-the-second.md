# `print/client.test.ts`: the stored job's PDF was a byte or three off the online one, now and then

## What happened

The web unit test "the device's stored job prints the same bytes as the
online export (deterministic aside)"
(`packages/web/src/print/__tests__/client.test.ts`) failed once in a full
`pnpm test` run in the cloud thread (2026-12-09, while K13 was verified)
and passed in every run after. It composes one print job twice, online
and from the device's store, and expects the two PDFs to have the same
size.

## Why

The two compositions are not written at the same time. `PdfWriter.save`
(`packages/shared/src/print/writer.ts`) sets the creation and
modification dates to the clock's time and saves with object streams, so
the dates sit in a deflated stream, and how short a date deflates
depends on its digits. A probe that wrote the same one-page PDF at 400
consecutive seconds got three sizes (775, 777 and 778 bytes). When the
test's two compositions fell in different seconds, their sizes could
differ, although the pages were the same. With the clock moved between
the two compositions, 16 of 40 offsets of one to forty seconds gave
another size.

Nothing was wrong in the product: the test's own comment says that the
date and the file id differ between two compositions. Its assumption
that they never change the size was the mistake.

## Fix

The test holds the clock still for both compositions
(`vi.useFakeTimers({ toFake: ["Date"] })`, real timers otherwise), so
the dates are the same and the sizes are equal whenever the pages are.

## Tests

- `packages/web/src/print/__tests__/client.test.ts`, the test above:
  twelve runs of the file passed before the cause was known (the failure
  is rare), and with the clock held the probe that moved it shows the
  size following the date and nothing else.
