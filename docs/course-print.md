# Course print

How a course map is printed from the vector pipeline: the PDF
operators, the colour stack on paper and the base map facts a print
reads.
Normative for slice C of the vector map pipeline (research:
`docs/research/vector-map-pipeline/` 05, 09 §4 C).

> §1–3 (writer, colour modes, fonts and determinism) are C1's; §4–7
> (page model, `resolveSheet`, layers, page objects and graphics, boxes,
> metadata and geospatial) C2's; §8–9 (route, golden PDFs, CI) C3's;
> §10 (`getBaseMapInfo`; the layout-editor preview until E4a) is C6's; §11 (corpus numbers) C7's. How a *pass* becomes PDF content is
> `docs/map-rendering.md` §5.3; this chapter owns everything around it.

Status: **draft** — §1–3 written by C1, §10 by C6 (2026-10-23), §4–7 by
C2, §8–9 by C3, §11 by C7 (2026-10-24); the pipeline moved into
`@oxygen/shared` by G13 (2026-11-13: §1, §5, §8.2); the print job, §8.5,
by G15 (2026-11-13); composing on the device, §8.6, by G16 (2026-11-14);
the event's map patch in print by G14 (2026-11-14: §4.3, §8.2, §8.5,
§8.6); the preview-build smoke of offline print by G29 (2026-11-14:
§8.6 "Offline", §9.1).

## 1. The print module and its writer

`packages/shared/src/print/` — the PDF backend of the shared stage.
**Isomorphic**: no Node API (`node:*`, `Buffer`, `process`,
`setImmediate`, `worker_threads`); fonts arrive as bytes, SVG logos as
PNG or through an injected rasteriser, randomness (non-deterministic
`/ID`) comes from Web Crypto, so the same code runs in the API and in the
browser's print worker (05 §5.11; §8.6, G16). The rule holds for every file the module and
the layout half below reach, transitively (`isomorphic.test.ts`, §7.5). It is *not*
re-exported from the package root (`import { render } from
"@oxygen/shared"` stays free of the PDF library, which keeps it out of the
web bundle); it is the package's `@oxygen/shared/print` subpath
(`exports` in `packages/shared/package.json`: `.`, `./print`, and
`./src/*` for the declaration references tsc emits). The Dockerfile's
build-stage patch rewrites all three entries to `dist/src/…` together
with `main` — with `exports` present Node ignores `main`.

| File | Contents |
|---|---|
| `print/operators.ts` | pass stream → content-stream operators (`map-rendering.md` §5.3); `mapLayerOperators`, `layerMatrix`, `clipOperators`, glyph form content and bounding box, number formatting (`fmtMm` for the page layer: mm, 3 decimals) |
| `print/colour.ts` | colour modes (§2) |
| `print/fonts.ts` | font programs: subsetter, widths, descriptor values, subset tag, ToUnicode (§3) |
| `print/writer.ts` | `PdfWriter` — the only file that imports the PDF library |
| `print/page.ts` | the page model (§4): `PageInput`, `ComposedPage`, `T_map`, `flipPageObject`, `transformPassStream` |
| `print/compose.ts` | `composePage`, `writePage` (§4, §6.3) |
| `print/description.ts` | the description block and the IOF pictogram glyphs (§6.2) |
| `print/description-sheet.ts` | description sheets: the block tiled on A4, a page drawn on the writer (§6.4); the options' constants are `course-maps/description-sheet-options.ts` (root export, read by the web dialog too) |
| `print/geo.ts` | the `/Measure /GEO` viewport (§7.3) |
| `print/prepared-document.ts` | `prepareDocument` (decode, apply the event's patch, bridge, cut features; the per-thread cache of the last two hash + patch-version keys, §8.2), `PrintPatch`, `livePrintPatch`, `preparedDocumentKey` (G14), `objectsNear`, `WINDOW_OBJECT_MARGIN_MM` (G13) |
| `print/course-pages.ts` | `renderCoursePages` (many sheets → one PDF, §4.5), `pageInputFor`, `documentPaperFrame`, `svgRasterBox` (§6.3), `PrintFonts` / `printFontsFromFaces`, `PrintSheet`, `PrintGraphic` (G13) |
| `print/print-job.ts` | `PrintJob`, `PRINT_JOB_VERSION`, `renderPrintJob(job, host)` — a job composed on any host (§8.5, G15) |
| `print/flatten-transparency.ts` | `flattenReason`, `flattenPixels`, `writeFlatPage` — which pages an export with `flatten=1` rasterises, at what size, and the flat page (§6.3 "Flatten transparency", M4); the raster itself comes from the host's `rasterisePage` |
| `print/__tests__/print-job-fixture.ts` | the fixture job every byte-identity test composes (§8.6, G16); test-only, not exported |
| `print/__fixtures__/pages.ts` | the page scenes (§7.5) |
| `print/__fixtures__/description-sheets.ts` | description-sheet blocks and the `descriptions-a4` scene (§6.4, §7.5) |
| `print/index.ts` | the module's exports |

**The layout half** (G13) is pure as well, but needs no PDF library, so
it sits in the root export under `course-maps/`: `resolve-layout.ts`
(`resolveMapLayout`, `layoutCourseEnds`, `layoutCrossings`, …),
`resolve-sheet.ts` (`resolveSheet`, §5; `PageInput` is a type import) and
`sheet-rows.ts` (the row → sheet functions: `sheetForMapRow`,
`sheetInputForMapRow`, `rowForClass`, `rowForVariant`, `allVariationsRow`,
`sharedWindowCentre`, `setterControlIds`). The pure helpers they read
moved with them: the sequence rule and the column split
(`course/sequence.ts`: `courseSequenceOf`, `splitStructure`, `rowKind`,
`crossingRowsOf`), `firstCode` (`control-display.ts`) and
`objectsInScope` / `StoredCourseObject` (`course/objects.ts`); the API's
`course-structure.ts`, `control-id.ts` and `course-objects.ts` re-export
them. So the browser resolves, composes and writes the same pages as the
API (05 §5.11; slice G answer 3).

**What stays in the API** (`packages/api/src/course-maps/`): the
database (`pinnedPrintSource`, `loadPinnedPrintDocument`, the route's
row loading), the print worker and its host (§8.2), resvg
(`rasteriseSvgGraphic`, §6.3) and the font files on disk
(`render/fonts.ts`). `pdf-page.ts` is the Node binding of
`renderCoursePages` under the same name: the shared function with
`fonts: bundledPrintFonts()`, `rasteriseSvg` defaulting to resvg and a
`setImmediate` yield between pages; the worker and the tests call it.

**Writer.** `@cantoo/pdf-lib` (the maintained fork of `pdf-lib`, 05 §6
B) is used as object model, Flate encoder and cross-reference writer
only: content streams are strings from `operators.ts`, font objects are
built from `fonts.ts`; no `drawText`, no `embedFont`, no fontkit.
Replacing the library (05 §6 C) is a rewrite of `writer.ts` alone.

```ts
const w = await PdfWriter.create({ faces, deterministic, info, text });
const page = w.addPage({ widthPt, heightPt, trimBox? });
page.addContent(mapLayerOperators(stream, { colours, mode, resources: page.resources, originUm, matrix }));
const bytes = await w.save();
```

- `faces`: `{ family, data }` for the bundled files
  (`packages/shared/fonts/`). A text pass uses the face of its
  `FontRef.family` (matching `bold` / `italic` first, else the family).
- `page.resources` is the `OperatorResources` the operators ask for
  names: `font(ref, glyphIds)` records the glyphs a page draws and returns
  `F<n>`; `glyph(mesh, matrix?)` returns `G<n>` for the part drawn
  through `matrix` (the form's `/Matrix`: glyph µm → the layer unit, a
  turn class folded in, C11); `glyphOutline` serves the
  fallback (§3.1). Names are handed out in first-use order — never a
  random suffix.
- **Per document, not per page** (05 §5.10): one font object per face,
  subset at `save()` to the union of every page's glyphs; one form
  XObject per distinct glyph part and `/Matrix` (none for the identity),
  deduplicated by matrix, content and bounding box, so equal parts from
  two separately symbolised streams share one object even when the
  streams number them differently.
- Boxes: `MediaBox` = the page; `TrimBox` = `trimBox`, default the
  `MediaBox` (the paper, 05 §5.8). No bleed and no marks in slice C (they
  belong to `cmyk-offset`, §2).
- File: PDF 1.7 header, object streams, Flate on every content stream,
  form and font file.
- `Info`: `Title`, `Author`, `Subject`, `Keywords` from `info`;
  `Creator` "Oxygen", `Producer` "Oxygen (@oxygen/shared/print)";
  `CreationDate` = `ModDate` (§3.2).

## 2. Colour modes

The document's colour stack is the source of truth (03 §6.3): every
entry carries CMYK. A pass's `colour` indexes it.

| Mode | Stack colours | RGB page colours (C2: text, lines, rectangles a user picked) | Never emitted |
|---|---|---|---|
| `cmyk` (default) | `k` / `K` with the entry's CMYK (0..1) | the **inverse naive conversion** (`rgbToCmykNaive`): maximal K, then C/M/Y from the rest, so `cmykToHex(rgbToCmykNaive(hex)) === hex`; `#000000` → 0/0/0/1 and `#ffffff` → 0/0/0/0 special-cased (single-plate black text and white-outs) | `rg`, `RG` |
| `rgb` | `rg` / `RG` with the shared naive sRGB (`cmykToHex`, the screen's colour) | the hex as is | `k`, `K` |

Components are written clamped to 0..1 with at most four decimals.
No overprint, no spot colours: the IOF layering is the colour stack's
order (05 §5.4). **Transparency only where a pass asks for it**
(map-rendering.md §3.9, slice J): an ExtGState with `/ca` `/CA` and
`/BM /Multiply`, glyph and text passes through isolated
transparency-group forms, and a page `/Group` in the page's colour space
on the pages that use one (map-rendering.md §5.3). A page without them
is byte-identical to before (J1 checked the 69 golden and page-scene
PDFs, both modes). `rgb` is for proofs and the golden
comparison against the other backends (C3); `cmyk` for printing.

Not in slice C (user decision 2026-10-23, decision log): `cmyk-offset`
(`/Separation` purple and brown, `/OP` overprint, PDF/X-4 with an output
intent), print profiles with `colourOverrides`, `minLineWidthMm` and the
test sheet (05 §5.5) — a later row before the default flips.

## 3. Fonts, text and determinism

### 3.1 Fonts

The bundled faces (Liberation Sans Regular and Bold, Liberation Sans
Narrow; `map-rendering.md` §4.10) are embedded per document, each as its own font object, as

```
Type0  /Encoding /Identity-H  /ToUnicode <CMap>  /DescendantFonts [
  CIDFontType2  /CIDSystemInfo (Adobe, Identity, 0)  /CIDToGIDMap /Identity  /W [...]
    FontDescriptor  /FontFile2 <subset, /Length1>  ]
```

- **Glyph ids are kept.** The stream's text passes carry glyph ids from
  the shared shaper (`render/text.ts`, `TrueTypeFont`); the content
  stream writes them as 2-byte Identity-H codes and CID = GID. The
  subsetter (`subsetTrueType`) therefore does **not renumber**: unused
  glyphs become empty `glyf` entries and the font is cut after the
  highest used id (`maxp.numGlyphs`). Kept: `.notdef`, the drawn glyphs
  and the components of composite glyphs (Å = A + ring), recursively.
  Tables: `head` (long `loca`, new `checkSumAdjustment`), `hhea`
  (`numberOfHMetrics` = glyph count), `maxp`, `hmtx` (one long metric per
  glyph), `loca`, `glyf`, `cvt `, `fpgm`, `prep`, `OS/2`, `name`, `post`
  (format 3). `cmap`, `kern`, `GPOS`, `GSUB`, `GDEF` and the rest are
  dropped — the PDF addresses glyphs by id and the shaper already applied
  kerning. (05 §5.6 expected pdf-lib's fontkit embedder; it only accepts
  strings and re-shapes them, so the stream's glyph ids cannot reach it —
  decision log 2026-10-23.)
- `W`: the advance of every used glyph in 1000 units per em, runs of
  consecutive ids grouped.
- `FontDescriptor`: `FontBBox`, `Ascent`, `Descent` (`hhea`),
  `CapHeight` (`OS/2`), `ItalicAngle` (`post`), `Flags` 4 (symbolic, +64
  italic), `StemV` 80 (120 bold), all in 1000 units.
- `BaseFont` / `FontName`: `XXXXXX+LiberationSans` (`…Narrow`, `-Bold`
  …), the six-letter tag derived from the face and the sorted glyph set
  (FNV-1a) — deterministic.
- `ToUnicode`: one `bfchar` per used glyph that some code point maps to,
  the lowest such code point (BMP), so text is selectable and searchable.
- **Fallback: outlines.** A face whose file the subsetter cannot read
  (checked once when the writer loads the face; the reason is pushed to
  `PdfWriter.warnings` as `PDF_FONT_OUTLINES: …` for the caller to log) or
  `text: "outline"` draws text as the glyph outlines the reference raster draws
  (`map-rendering.md` §5.3). A family without a face draws nothing — the
  stage has already warned `NO_FONT` (§4.9) for families no file ships.

### 3.2 Determinism

`deterministic: true` (test fixtures, golden files) — equal input gives
equal bytes:

- `CreationDate` = `ModDate` = 2000-01-01T00:00:00Z
  (`DETERMINISTIC_DATE`); otherwise `now` (default the current time).
- `/ID`: 16 bytes from the FNV-1a hash of the title, both halves equal;
  otherwise random (Web Crypto).
- No other source of variation: resource names in first-use order,
  subset tags from the glyph set, Flate (fflate) and the object order are
  deterministic; the font programs copy the source file's `head` dates.
  Images the server prepares (M2, M3) and pages it flattens (M4, §6.3)
  are equal for equal input on one libvips and poppler build only; such
  pages are compared as rasters across builds.

### 3.3 Tests

| Test | Covers |
|---|---|
| `print/__tests__/operators.test.ts` | tier 1 (05 §7), see `map-rendering.md` §5.3 |
| `print/__tests__/colour.test.ts` | stack CMYK in `cmyk`, naive sRGB in `rgb`; inverse naive round-trips through `cmykToHex`; black / white single-plate; grey on K; operator formatting |
| `print/__tests__/fonts.test.ts` | subset keeps ids: kept glyph records and advances byte-equal, composite components kept, others empty, cut after the highest id, < ¼ of the file; checksums (`0xB1B0AFBA`), byte-identical across runs, dropped tables; `W` grouping; ToUnicode pairs; hex runs; subset tag; descriptor metrics |
| `print/__tests__/writer.test.ts` | §7 |

`qpdf --check` and the rasterised comparison against the reference
raster are §9.2–9.3 (C3).

## 4. The page model

One course-map page is a set of **layers** in page space (05 §5.1),
built by `composePage(input, fonts)` (`print/compose.ts`) and written by
`writePage(writer, page, { mode, images })`:

```
page (page µm, y-up, origin bottom-left — PDF's own orientation)
├─ sheet        white rectangle over the MediaBox
├─ map layer    one pass stream in paper µm under T_map, clipped to the frame
│                 = document window objects ⊕ courseLayer() (C0), one symbolise call
├─ page layer   page-anchored objects + the description block, page µm, unclipped
└─ marks layer  null: offset marks belong to print profiles (§2)
```

The templates' page mm are y-down from the top-left (the editor's
convention, unchanged); `frameRectUm` and `flipPageObject` turn them into
y-up page µm once, on the way in. Nothing else in the composer knows the
y-down convention.

### 4.1 Input and output

`PageInput` (`print/page.ts`): `paper` (mm), `frame` (template mm),
`window` (`mapWindowForFrame`, rotation clockwise on the page), `map`
(`objects` near the window, the document's `symbols`, its
`CourseDocumentContext`, its `cutFeatures`), `course` (structure, sites,
appearance, view options, filter regions, and the event's course objects
in scope of the sheet — `objects`, `docs/course-layer.md` §8.3 — the
course layer's input without the document, `docs/course-layer.md` §2;
stored `filter_region` objects reach the page's clip paths through them),
`objects` (the template's and the
sheet's layout objects, all page-anchored since F12), `textValues`, `description` (§6.2, or null), `label`, `geo`
(§7.3, or null). `resolveSheet` (§5) builds everything but `map` and
`geo`; `pageInputFor` (`print/course-pages.ts`) adds them from the
prepared document.

`ComposedPage`: `frameUm`, one `colours` table both layers index,
`mapLayer { stream, transform }`, `pageLayer { stream }`, `marksLayer:
null`, `images` (§6.3), `geo`, `label`, `warnings` (course-layer and
`symbolise` warnings, prefixed by layer).

### 4.2 `T_map`

`mapLayerTransform(frame, window, paperHeightMm)` is today's `mapToPage`
(`geometry.ts`) in y-up page µm: paper µm relative to the **window
centre** (`originUm`) → scale `frame.width / window.width` (=
`baseMapScale / printScale`) → rotate by **−window rotation** (the
window's clockwise page rotation is a negative, counter-clockwise angle on
the y-up page; the window rotation is −meridian tilt, so the matrix turns
by +tilt) → translate to the **frame centre** (`atUm`). Unit-tested
against `mapToPage` at 0°, 20° and −15°. Symbol dimensions scale with
the matrix (the ISOM rule that the overprint enlarges with the map);
`documentFactor` stays the document's (03 §6.6).

Base-map scale and meridian tilt come from `getBaseMapInfo` only (§10).

### 4.3 The map layer

The map layer draws the **effective document** (`docs/map-patches.md`
§2; G14): the pinned document with the event's patch applied by
`prepareDocument` (§8.2), so the window's objects (`objectsNear` over
`documentRenderInput`) leave out what the patch hides and include what
it adds, and the cut features the course is cut around
(`PreparedDocument.cutFeatures`, `course-layer.md` §3.4) are the
effective document's too. With no live patch — none, disabled, without
ops, or keyed onto another document — the effective document is the
pinned one itself (`map-patches.md` §2.1) and the page is byte-identical
to an event without corrections.

1. `courseLayer({ …input.course, objects, viewOptions: { …, window,
   textValues }, document: map.context, cutFeatures })`. `window` is the
   frame mapped back through `T_map⁻¹`, grown by 1 mm
   (`RING_BLEED_UM`), as the outer ring of a toner saver's white-out
   outside: the clip trims it, and no anti-aliased seam of map ink is left
   where a ring edge and the clip edge coincide.
2. `courseRenderInput(map, layer)` → one `symbolise` call: lower purple
   under the line art, white-out course objects at upper white, upper
   purple and the course objects' colours on top, a toner saver's white
   above them all (`course-layer.md` §3.6, P1) — the stack's order, no
   sandwich, nothing drawn twice. The layer's filter regions go into the
   same call (`regions`, `regionObjectLimit`; `map-rendering.md` §4.11):
   hidden objects leave the stream, clipped passes carry masks that the
   operators write as `q <frame + region> W* n … Q` (`map-rendering.md`
   §5.3); a region that consecutive masks share is written once and kept
   open in a level of its own (M1), so a whole-sheet region kept clear of
   cut-outs is not repeated at every mask change.
3. Emitted — the operators also get the frame, which they take back
   through `T_map⁻¹` and use to leave out what cannot paint inside it
   (C13, `map-rendering.md` §5.3 "Frame culling") — as `q <frame> re W n  q <T_map> cm 4 M <passes> Q  Q`, image course
   objects among the passes (J5); coordinates integers in the layer unit
   (≤ 5 µm printed, a whole fraction of 10 µm; C11) relative to the
   window centre moved onto the 10 µm grid, each path under its own
   anchor, under a 9-decimal `cm` that folds both in (05 §5.2,
   `map-rendering.md` §5.3). The page layer is written the same way at
   1:1 (5 µm units of page µm).

A document whose stack is not aligned (no lower / upper purple) throws
`CourseStackError` out of `composePage`; `maps.pdf` answers 400 with its
reason (§8.1).

### 4.4 The page layer

`course.pageLayer` (`packages/shared/src/course/page-layer.ts`, beside the
course layer so the web worker has it without the PDF writer) builds it;
`composePage` calls it, and the editor's Layout mode draws the same
stream (`course-layout.md` §1).

Layout objects (all page-anchored) are flipped to y-up page mm
(`flipPageObject`) and drawn by the course layer's object builder in its
page form (`pageObjects`, `objects.ts`; F12 split it from the course
objects' `courseObjects`) with the frame, grown by the same 1 mm
(`RING_BLEED_UM`), as the white-out-outside ring (legacy: the ring against
the map frame; the extra millimetre is white on the white sheet and keeps
the ring's outer edge off the frame clip's edge, so no map ink seam shows
there either), plus the description block
(§6.2), in one `symbolise` call. Emitted as `q <µm → pt> cm 4 M <passes> Q`
(layout images among the passes, J5) after the map layer, **unclipped**: 05 §5.1 clips the
page layer to the printable area, but legacy never clipped to
`printMarginMm` (it only warns, `validate.ts`), and slice C keeps that.

**Colour table.** The page layer shares the map layer's table: the
course layer's completed stack (`layer.colours`, upper white included,
ending with the toner saver white when the map layer draws one),
then `#ffffff` and the block's ink when a block is drawn, then the hex
colours of page objects in first-use order (`withObjectColours`), then —
only when a layout image is on the page — `page:graphics`, the row
every layout image draws in (J5), so a layout graphic covers every other
page object. So a
page white-out prints in the stack's upper white, a page 709 in its upper
purple at the size the map draws it (`documentFactor × scaleRatio`), and
the block and page objects follow the map. Page-layer order is
therefore colour order: page white-outs, then the block's white sheet
and ink, then other page-object colours (legacy: page white-outs, block,
page foreground — the same order).

### 4.5 Many pages

`renderCoursePages` (`print/course-pages.ts`) writes every sheet into
**one** `PdfWriter` (05 §5.10): one font object per face subset at `save()` to the union of
all pages' glyphs, one form XObject per distinct glyph part (7xx parts
and IOF pictograms included), one image XObject per distinct PNG.

**Copies** (F8): a sheet may carry `copies` (`PrintSheet = SheetInput &
{ copies? }`, absent = 1, 0 = no page). It is composed and written once;
`PdfWriter.copyPage(page, n − 1)` adds the other pages, each a page
object that shares the written page's content streams and resources
(`/Contents`, `/Resources`, `/TrimBox`, `/VP`), so a stack of twelve
costs one page's bytes plus eleven small page objects. A copy repeats
the page label and has no outline item (one per composed page).
`writePage` returns its `PdfWriterPage` for this; `renderCoursePages`'s
`pageCount` counts the copies, `onPage` fires once per composed sheet.

**Inputs a host supplies** (G13): `fonts` (`PrintFonts`: the face files
the writer subsets and the parsed faces the composer measures with, in
`symbolise`'s order — regular before bold; `printFontsFromFaces` parses
the files for a host without a font cache), `rasteriseSvg` (optional,
§6.3) and `yieldToHost` (optional, awaited before each composed sheet;
absent = no yield). The function reads no file and imports no
rasteriser.

### 4.6 Variant pages

(Description sheets print per variant too: §6.4.)

A **root** (a course with variation groups, `course-layer.md` §12) has
no page of its own: print is always one variant (08 §5.3). Each of its
own `kind = 'course'` sheets — the layout the variants share (08 §4.6,
`course-maps.md` "Forking contract") — prints once per live child
(`courses.parent_course_id`), in key order (`course.variantList`'s),
whatever selected the sheet (`courses`, `classes`, `maps`, the unfiltered
export):

- **`rowForVariant(row, child)`** (`course-maps/sheet-rows.ts`): the row's template,
  overrides, objects and window centre; the course's name, length,
  climb, structure (the linear `variantStructure`), `course_controls`
  (label offsets), ends and description instructions are the child's;
  its id and classes stay the root's — course objects are scoped to the
  root, and a class prints its root (`rowForClass` first). So the page
  label, outline title, block header and `{course}` are `<root> <key>`
  (`Long AB`), `{variant}` is the key, numbering and legs the
  variant's.
- **The shared window**: a stored centre wins; a NULL one centres on
  every site any alternative visits and the course's ends
  (`sharedWindowCentre`), so every variant page — and the
  all-variations page, and the root's own read in the editor and
  `courseMap.list` — shows the same window. A course split by map
  exchanges keeps its parts' own centring (§5.2 "Part sheets").
- **The all-variations page** (`?allVariations=`, answer 4: for
  officials; the runners' maps are the variant pages):
  `allVariationsRow(row, keys)` prints each own sheet once with the
  spine and every alternative's branch (`course.allVariationStructures`
  — the editor's All-variations view, `course-layer.md` §12.7) in **the
  one purple**: no `tint`, no `allVariations` view option (F7's fixture
  holds). **Labels** (F15; the user's answer Q4, 2026-11-08): numbers
  when every visited site has exactly one sequence number across all
  variants (`course.uniformVariantNumbers`, `course-layer.md` §12.1 —
  equal forks), else codes (unequal forks, every loop with two or more non-empty petals). The numbers go as
  `viewOptions.labels` (`PageInput.course.viewOptions` gains `labels`;
  `labelMode` stays `code`), computed in `course-maps/resolve-sheet.ts`
  (`allVariationNumbers`: a positioned site that is a control, as the
  layer numbers it; the editor's All-variations view computes the same,
  `course-editor.md` §12); `numberHidden` is ignored. The block lists
  every visited control once, **by number when the labels are set** — each
  row carries the number the variants share (`BuildDescriptionSheetInput
  .controls[i].sequence`, `LayoutControlSource.sequence`), two rows
  (the alternatives' second controls) may share one, listed in first-seen
  order within a number, the thick rule after every third row counting
  rows, a control without a number (unplaced) last — else in first-seen order without numbers (the course is passed
  as `free_order` to the layout; its structures stay ordered, so legs
  draw); the name, label and `{variant}` carry the keys joined by `/`
  (`Long AB/BA`; after five, `…`: `allVariationsSuffix`). The length is
  the root's (its first-alternatives path).
- **Copies for the hand-out** (`&copies=runners[&spare=n]`, answer 3 —
  variants are pre-set per runner, F6b): each page is repeated once per
  runner it is for, plus `spare`: a variant page per non-removed runner
  with `runner.course_id` = the child (the count
  `course.variantList.runnerCount` shows), a plain course page per runner
  whose own course, else class course, it is; with `?classes=` only that
  class's runners. Pages stay in key order, so the stack comes out
  sorted. A page with no runner and no spare is left out; nothing at all
  is a 400. A per-runner page with the runner's name is **not** printed
  (a separate feature if wanted, SLICES F0).

`courseMap.resolveSheet { seq, variantKey }` reads the same
row (`course-layout.md` §1), so Layout mode draws what
prints (the `{ classSeq }` form went with Class view's page in K14). Decided on the user's standing instruction (2026-11-07), for
review: `{course}` is the child's name (templates use `{course}`, and the
runner's map then names her course); copies share one content stream
rather than being re-written; the all-variations block without numbers (F15: with the shared numbers when the variants number alike);
the 200-page cap counts composed pages, copies up to 5 000 pages.

## 5. `resolveSheet`

`packages/shared/src/course-maps/resolve-sheet.ts` (root export; in the
API until G13) — the 08 §4.6 boundary
for slice C: `resolveSheet(input)` calls `resolveMapLayout` (unchanged,
so the legacy SVG page and this one resolve the same layout; templates
and `course_maps` rows unchanged, 09 §4 C) and returns `{ layout, sheet }`
with `sheet` = `PageInput` minus `map` and `geo`.

**The read rule** (slice K, K4a; `layoutSourceOfRow` in
`course-maps/sheet-rows.ts`): what `resolveMapLayout` is given for a
`course_maps` row depends on the row's form
([`course-maps.md`](course-maps.md) "A map's own layout").

| Row | `template` | `overrides` | `objects` |
|---|---|---|---|
| **flat** (`layout` is not NULL, `isFlatRow`) | the layout itself as a template without objects (`layoutTemplateSource`: paper, orientation, custom size, scale, margin, frame, block; the sizes `layout.appearance ?? defaultMapAppearance`) | `{}`, or `{ controlNames: true }` on a setter map whose `props.controlNames` is true | `layout.objects` |
| **legacy** (`layout` NULL or absent) | the row's template; none throws `Map "<name>" has no template` | the row's `overrides` | the row's `objects` |

A flat row's template, `overrides` and `objects` are not read, and it
resolves without a template. `resolveMapLayout` itself is unchanged: both
forms go through the one resolver, so a legacy row and the same row made
flat (`storedLayoutOf(document)` as its layout) give the same sheet. A
stored layout that does not parse throws, as stored overrides do. Every
reader takes the row through `sheetInputForMapRow` or
`layoutSourceOfRow`: `maps.pdf` and the print job (the rows carry the
column), `courseMap.list` and `courseMap.resolveSheet`. A class's print
(`rowForClass`, [`course-layout.md`](course-layout.md) §6) narrows only
the header of a flat row: the class's template and scale are not applied
to it. Class print overrides are retired (K14): nothing sets one, and a
stored one is read on a legacy course row only, until that row is flat.
An old class row (`class_id` set, `isFrozenMapRow`) prints as it is,
legacy or flat, with the header narrowed to its class.

**Shared page objects** (slice K, K5a; `sharedObjectsOfMapRow` and
`pageObjectInScope` in `course-maps/sheet-rows.ts`). A map also draws
the event's shared page objects (`page_objects`,
[`course-maps.md`](course-maps.md) "Shared page objects") that are in
scope and on its paper, from `MapRowContext.pageObjects`:

- **Scope**, read against the row's own `course_id` and `class_id`
  (`PrintMapRow.courseId`, `classId`): a course map (`kind = 'course'`)
  when `scope.courses` is `"all"` or lists its course; the all-controls
  map when `scope.allControls`; a setter map of the event when
  `scope.setter`. Never an old class row (`class_id`, K14), a setter map of one
  course (`course_id`), or a row given without its ids (a template's
  preview): those keep what they have. A variant's page and a class's
  print of a course map are the course map's row, so they draw what it
  draws.
- **Same paper only**: the object's `paper` equals `paperKeyOf` of the
  paper the page prints on by the read rule: a flat row's own, a legacy
  row's template's (for a class with a stored print template of its
  own printing a legacy course row, that template's).
- **Order**: by `z`, then the row's `id`; below the map's own objects.
  On a legacy row that is template objects, shared, own; on a flat row
  shared, own.

They reach `resolveSheet` as `sharedObjects` (the bodies) and are put on
the sheet only (`sheet.objects`); `layout.document` stays the map's own
document, so storing it (`storedLayoutOf`) never copies a shared object
into a map. Placeholders in a shared text are filled per sheet
(`textValues`), so one `{course}` names each map's course. Without
`pageObjects`, or with none in scope, the sheet is exactly what it was.

A print job reads the sheets and what they draw (controls, course
objects, shared page objects) in one repeatable-read snapshot
(`inOneSnapshot`, K6a), so an object that a share or an unshare moves
while the job is built is on its page once
([`bugfixes/shared-page-object-half-moved-read.md`](bugfixes/shared-page-object-half-moved-read.md)).
The pinned document and the graphics' bytes are read after it, and a
knockout image's outline is added after it too (`withOutlines`: it may
trace a graphic and store the outline, a write).

### 5.1 Fields

| Page input | From |
|---|---|
| `paper` | `getPaperDimensions(paper, orientation, custom)` |
| `frame`, `window` | `document.mapFrame`, `layout.window` (`mapScale` and `meridianTiltDeg` from `getBaseMapInfo`) |
| `course.appearance` | `sheetOverprintSizes(document.appearance, input.overprint)` (K13, `course-layout.md` §10): the map's own sizes when the document's differ from the default (`legacySizesOf`, whole), else the event's `events.overprint` (`ResolveSheetInput.overprint` from `MapRowContext.overprint`; a missing key 1) — multipliers of the library sizes (`docs/course-layer.md` §2), always `circle`, `line`, `number` in that order |
| `course.viewOptions` | `allControls` = `kind` is `"all_controls"` or `"setter"` (F10), `setterMarks` likewise (F4: the map-issue points and every crossing point among the sheet's sites, `course-layer.md` §10.3), `labelMode` from the layout; `controlNames` = `layout.controlNames` (a setter sheet with `overrides.controlNames`, or `props.controlNames` on a flat row, §5 "The read rule"; no key otherwise; each site then carries its `name`, `course-layer.md` §3.5); `labelOffsets` = the row's moved numbers (K12: `ResolveSheetInput.labelOffsets`, which `sheetInputForMapRow` reads from `props.labelOffsets` of an all-controls or setter row, `labelOffsetsOfRow`; only the entries of sites the sheet draws, keyed by site id, and no key when none is left, so a map without moved numbers has the stream it had; a course sheet never carries the key, its offsets are its structure's, §5.2; `course-layer.md` §3.5); `autoCuts: false` when the event's **Auto cuts** toggle is off (`ResolveSheetInput.autoCuts` from `MapRowContext.autoCuts`; no key when on — `docs/course-layer.md` §3.4, D17); `section` = the row's `section_index` when the course has ≥ 2 parts and it is in range (`layout.section`, F5 — `course-layer.md` §11; no key otherwise, so a one-part course's stream is unchanged) |
| `objects`, `textValues` | `document.objects` (template + sheet; a flat row's `layout.objects` alone), with `input.sharedObjects` put in before the map's own objects (§5 "Shared page objects"; the list itself when there are none); `layout.textValues` |
| `description` | `document.description` position and cell size, `layout.descriptionRows` / `descriptionHeader`, title = course name, else map name; null when the template hides the block |
| `label` | course name, else map name (page label and outline title, §7.2) |

### 5.2 Course structure

- **Sites**: `layout.controls`, one per id, positions from the
  `controls` rows. A course sheet's are its start, its `course_controls`
  and its finish; all-controls sheets take every placed control. Since
  E6 nothing comes from `courses.geometry`: the caller resolves the
  start and finish (`layoutCourseEnds` in `course-maps/resolve-layout.ts`) by the one
  sequence rule every course reader uses (`courseSequenceOf`,
  `course-layer.md` §6.2 "Readers"): the stored structure's explicit
  ends, else the columns' (`start_name`, `finish_control_id`, the
  flags — a NULL structure reads as the editor reads it), completed by
  the event's lowest-seq start / finish unless `first_as_start` /
  `last_as_finish`; an unplaced (0, 0) start or finish is not drawn.
  `maps.pdf`, `courseMap.resolveSheet` and `courseMap.list` pass the
  event's live controls with `name` and `kind` for it (all the
  rule looks up: a structure's ends are its first and last items). The layout's `legs` (`resolveMapLayout`'s;
  no wire answers them since E-pages) are straight centre-to-centre lines between the
  drawn controls, none under free order; the page draws the course
  layer's own legs. `CourseOverlayControl.cuts` is no longer filled.
- **Course sheets**: a v1 structure with one item per layout control in
  order, `role` = its type, each item's whole stored leg (F1–F4);
  `labelOffsets` = stored label position − site. The **crossing points**
  the stored legs run through join the sites (F4, `course-layer.md`
  §10.3: `courseInputOfLayout` reads them from `ResolveSheetInput.allControls`;
  no other crossing or map-issue point is drawn), and the block derives
  their 13.3 / 13.4 rows (`LayoutCourseSource.crossings`). The course-level lines and areas are course objects (`course-layer.md`
  §8), no longer read from the geometry. Free order is carried as `orderMode`.
- **Part sheets** (F5, `course-layer.md` §11): `PrintMapRow.sectionIndex`
  (`course_maps.section_index`) reaches `resolveMapLayout { section }`.
  On a course of ≥ 2 parts with the section in range, a NULL window
  centre centres on **that part's** placed controls (the exchange
  included, `sectionsOf` over the layout's controls split at those
  marked `exchange`) and the sheet's `viewOptions.section` draws the part.
  A course control whose `kind` is `map_exchange` keeps `type: "control"`
  in the layout (the block and `{controls}` read it as a control) and
  carries `CourseOverlayControl.exchange`; `courseInputOfLayout` gives its
  site `kind: "map_exchange"`, the kind the layer splits at
  (`docs/bugfixes/part-sheet-whole-course.md`). Of a part sheet,
  the description block, its header and `{controls}` stay the whole
  course's (answer 2) and carry a **13.5** row after each exchange
  control (derived from the course's own control rows' `kind`, so a
  NULL structure gets it too). A stored centre wins as on any sheet. Out
  of range (a part sheet whose exchange was removed) the sheet is the
  whole course.
- **Variant sheets** (F8, §4.6): a root's sheet as one variant — the
  row's `course` from the child (`rowForVariant`), so the structure,
  sites, block and label are the variant's; `variantKey` reaches
  `textValues.variant`; a NULL window centre is the shared one.
- **The all-variations sheet** (F8, §4.6): `ResolveSheetInput.allVariations`
  with the root's stored structure: `course.structure` is an **array**
  — the spine, then one branch per alternative (ids
  `<course>:<group>:<label>`), each with the sheet's label offsets, the
  layout's start / finish completing an implicit spine end, the crossing
  points any branch runs through among the sites — and the course's
  controls (`allVariationControls`) every visited control once. No
  `tint` is set; `viewOptions` has no `allVariations` key.
- **All-controls sheets**: `structure: null`, every site drawn with
  codes (`viewOptions.allControls`), typed by `kind` (`resolveMapLayout`,
  F4: crossing points as 710, map-issue points as 702, an exchange as a
  control); the block lists the controls only.
- **Setter sheets** (F10, `course-layout.md` §8): `kind = 'setter'` joins
  the all-controls branch of `resolveMapLayout` (no layer change) with
  `ResolveSheetInput.allControls` = the group only — `sheetInputForMapRow`
  filters `ctx.allControls` by `props.controlIds` (`setterSheetInput`,
  `PrintMapRow.props`) and passes no course (a course's setter map draws no
  legs), the `all`-scoped course objects and the row's name as title. So:
  `structure: null`, the group's sites typed by `kind` (702 / 710), codes,
  setter marks, the block the group's control rows in code order with no
  header, at the row's 5 mm cells (its layout's `description.cellSizeMm`;
  `overrides.description.cellSizeMm` on an older setter map).
- **Authored geometry** comes from the stored structure and the controls
  (D1 retired deviation (e), which read the `ocd` GeoJSON): circle gaps
  from `controls.circle_gaps`, legs from the structure's `LegProps` —
  the item's whole stored leg: gaps, style and bends since F1, its
  corridor since F2 (`course-layer.md` §10.1, §10.2; `courses.structure`; aligned to the layout's
  controls on the first site both name, so a start the layout does not
  draw shifts nothing), an empty gap list meaning the automatic cuts. A
  `marked_route` leg prints 707's dashes as one subpath per dash
  (§4.3); a corridor's band is a clip region over the map passes (a
  `W*` clip, §4.3) at opacity 1, below 1 a white fill under an ExtGState
  `/ca` in a page `/Group` (J13, `course-layer.md` §10.2), its edge a lower-purple 705 stroke. Every course gets legs and
  automatic cuts from the course layer, with cut features from the
  pinned document (`cutFeaturesOfDocument`, §3.4 there) — unless the
  event's **Auto cuts** toggle is off: then the sheet carries
  `viewOptions.autoCuts: false` and the page has no automatic slits or
  leg gaps, while the stored circle and leg gaps still print (the
  screen's rule, `course-layer.md` §3.4, D17).

`sheetForMapRow(row, { event, allControls, mapInfo, courseObjects?,
classesByCourse?, autoCuts? })` (`course-maps/sheet-rows.ts`) maps a
`course_maps` row (with template and course, as `maps.pdf` loads it) to
its sheet through `resolveSheet`. The map part is added per page by
`pageInputFor(doc, sheet, geo)` (`print/course-pages.ts`): the document
objects within 20 mm of the window's bounding box (C6's `objectsNear`,
the legacy crop's padding), the symbols, the document context and the
cut features. The API's `loadPinnedPrintDocument(db, eventId)`
(`course-maps/pdf-page.ts`) returns the prepared document,
`getBaseMapInfo` and the pinned `map_files` row's rotation correction.

## 6. Page objects, the description block and graphics

### 6.1 Page-anchored objects

All `course-maps` schema kinds (`docs/course-layer.md` §3.6) in page mm:
text with placeholders, lines and paths (dashes as
legacy print draws them), rectangles, `solid` fills, `whiteout`,
`whiteoutInverted` (ring against the frame + 1 mm, §4.4), `outOfBounds` (709 / 709.b /
709.c from the library), images (§6.3). Sizes are page mm as stored.
Opacity and Multiply print per pass through the ExtGStates of §2 (J4):
every object kind, every fill mode, the fill and the stroke of one shape
each at the object's opacity. A rotated rectangle prints as its turned
corners about the box centre and a rotated text at its anchor
(`course-layer.md` §3.6); `flipPageObject` flips the box and leaves
`rotationDeg` as stored, since clockwise as seen is the same on the
y-down page and in y-up page mm.
User colours print through the inverse
naive conversion in `cmyk` and as the hex in `rgb` (§2).

### 6.2 Description block

`descriptionBlock(input, paperHeightMm, colourOf)` (`print/description.ts`)
reproduces the legacy SVG block (`description-svg.ts`, deleted in E4c)
formula for formula, as objects for the shared stage:

- white sheet (area) with a 0.35 mm border; 8 cells wide; 3 header rows
  (event, classes, course · length · climb with thick verticals after
  columns 3 and 6) or 1 title row; rules 0.15 / 0.35 mm by
  `DESCRIPTION_THICK_COLUMNS` and `hasThickRuleBelow`;
- text in Liberation Sans, centred: header 0.42 / 0.40 × cell at
  baselines 0.68 / 1.68 / 2.68 × cell, title 0.48, sequence and code
  0.43 at 0.67, F dimension 0.34, wide-row length 0.9 × 0.43; header
  text, title and lengths carry `weight: 700` and print in Liberation Sans
  Bold, embedded as its own font object (`map-rendering.md` §4.9–4.10);
- pictograms as **point symbols**: `iofSymbolGlyph(key)` converts the
  `iof-symbols.ts` data (absolute `M` / `L` / `C` / `Z` paths and
  circles) into a glyph at 100 µm per unit, y flipped — `fill="black"` →
  fill or disc, a stroke width → stroke or ring with flat caps and the
  element's join; converted once per key at first use (no generated
  file: one source of truth) and scaled to 0.8 × cell per 200 units (the
  legacy 10 % inset). Start in column A, C–H by `descriptionCells`, wide
  special / finish symbols centred across the block. In the PDF each
  pictogram is one form XObject per document (05 §5.6).

### 6.3 Graphics

Image objects are **image passes** in their layer's stream (J5,
`map-rendering.md` §3.10): an `image` course object in the map layer's
`course:graphics` row (paper µm under `T_map`, so it turns with a rotated
window; below upper purple, so control circles and numbers draw over
it), a layout object in the page layer's `page:graphics` row (page µm,
on top of the page objects). Its quad carries the box, the flips and the
rotation; its pass the opacity and blend (course-layer.md §3.6
"Images"). A knockout image (J15, course-layer.md §3.6 "Knockout
images") cuts the images below it in its layer: in the PDF each cut
image's `Do` is drawn inside a `W* n` clip of its mask (the page outside
the footprints, map-rendering.md §5.3), the knockout's own `Do` after it
unclipped. No extra XObject is written; a job without knockouts writes the same bytes as before. The composer also lists each placement as a `PageImage`
`{ layer, graphicId, sizeUm, crop? }` — the fetch list: which graphics
to load, and the placed size an SVG is rasterised to (`svgRasterBox`).
`writePage` embeds each distinct PNG once, before either layer is
written (`/Subtype /Image`, `Im<n>` in first-use order; RGB with an
`/SMask` when the PNG has alpha), and hands the names to both layers'
operators, which draw `q <quad> cm [0 0 1 1 re W n <crop> cm] /Imn Do
Q` in stream order — stretched to the box like the legacy
`preserveAspectRatio="none"`, the crop's part filling it. A placement
without bytes is skipped with `IMAGE_MISSING` (one warning each) — except
an attached image that hides its control's circle or number
(`hideControlCircle` / `hideControlNumber`), whose absence prints the
control bare: that fails the print (`PrintGraphicMissingError`, CRS-010,
§8.2 item 5); a page
without images writes the same bytes as before J5 (a digest test).

**SVG logos** are rasterised in the API at render time (05 §5.7 a), so
`graphics` rows stay as stored: resvg at 600 dpi of the placed size, at
most 4096 px per side (`svgRasterBox`), text in the bundled faces only
(no system fonts), stretched to the exact pixel box. Since the SVG
sharpness fix (2026-11-19) only the part a page shows is rasterised:
per page and graphic, the **window** is the union of its placements'
crops (`unionWindow`, edges rounded out to 1/1024; none when a placement
is uncropped), and the box is the largest a placement needs for the
window (`svgRasterBox` of the placed size with the crop taken relative
to the window, `cropInWindow`). Before, the whole graphic was rasterised
at the crop's source size, so a small crop of a large drawing hit the
4096 px cap and printed with few pixels. `writePage` takes the windows
(`WritePageOptions.windows`) and the image operator draws each crop
relative to its graphic's window. Cached per graphic, box and window
within one export. `renderCoursePages` asks its `rasteriseSvg` input for
the PNG with the window (the API's binding passes resvg,
`rasteriseSvgGraphic(svg, w, h, window?)`, which wraps the original root
in an outer `<svg>` whose `viewBox` is the window in the canvas's pixels,
`svg-window.ts`; since G15 it also receives the graphic id, which
`renderPrintJob` uses to ask the server's `print.png` for that box and
window, §8.5). The wrapper keeps everything before the root (the XML
declaration, a DOCTYPE and its entities, comments) in place and reads the
root's start tag with quoted values, so entity references and a `>` in an
attribute survive; a document it still cannot carry (it does not parse
wrapped, e.g. a prefixed `<s:svg>` root, which uploads refuse) gets the
window cut from a whole raster at the window's density, at most 16384 px
a side. Without a rasteriser an
SVG graphic is left out with `SVG_RASTER: … no SVG rasteriser` (and the
writer's `IMAGE_MISSING`), as when resvg fails — a host that cannot
rasterise is sent PNGs instead (slice G: "the browser never rasterises
SVG"). The composer itself never sees SVG — `@oxygen/shared/print`
stays isomorphic (§1; a test reads the module's imports). Images are
DeviceRGB in both modes: CMYK conversion of images belongs to the
offset profile (05 §5.7, §2).

**Export quality (M2, user 2026-12-12 and 2026-12-15).** Every export has
a quality: `draft`, `high` or `original`, the `quality=` query of
`maps.pdf` and `print-job` (another value: 400 `quality must be draft,
high or original`), carried in the job (§8.5, version 12). Without the
query an export prints at the event's stored quality (M2b, user Q8):
`events.print_quality` (`TEXT NOT NULL DEFAULT 'high'`, a CHECK on the
three values), read by `course.getPrintQuality` (courses view, as the
exports) and written by `course.setPrintQuality { quality }` (courses
edit). Every export point that builds a job without the query (Export ▾,
the Courses page, a venue box, the offline store, user Q9; the kiosk
renders no export today, and one that comes would build its job the same
way) therefore prints at
it (the offline store at its next refresh, as for any other change); a
query wins. The column is the cloud's: `course.setPrintQuality` is
cloud-owned (`CLOUD_OWNED_MUTATIONS`, `EVENT_ROW_WRITERS`), forwarded from
a venue box, which then refreshes its event row (`SETTINGS_REFRESH_PATHS`,
`system/offline-architecture.md` "The event row during a lease"). The web has no control
for it yet (M5).
- **PNG.** `printGraphicBoxes(sheets, sizes, quality)` gives each PNG one
  pixel box for the whole export: per placement the pixels its placed
  size needs at the cap (Draft 300, High 600 dpi; `(mm / crop) / 25.4 ×
  dpi` on each axis, a page object at its size, a course image at its map
  size × `frame.width / window.width`), the largest need over every image
  object of every printed sheet as one uniform scale `k` of the stored
  size. `k ≥ 1`, `original`, or a size not known (`widthPx` NULL): no box,
  the stored bytes. Otherwise `round(stored × k)`, never larger than
  stored, aspect kept. One box per graphic, so a PNG placed at two sizes
  is still one image XObject. The server resamples with `printPng`
  (§8.5 `print.png`); `maps.pdf` embeds what `print.png` serves for the
  box. Placements counted are a superset of what is drawn (an attached
  image whose control is not drawn still counts): that can only keep a
  box nearer the stored size.
- **SVG.** Rasterised at the quality's density (`svgRasterDpi`: Draft 300,
  High and Original 600, user Q4), at most 4096 px, per page as before.
- The upload cap (4096 px on the longer side) stays (Q4).
- Equal input gives equal resampled bytes on one libvips build only
  (§3.2): resampled pages are compared within one run, never against a
  stored digest. Pages without images keep their bytes; so do images
  under the cap at Original, and at Draft and High those that also stay
  lossless under M3 ("Encoding by content" below). Existing events'
  exports change where a PNG is placed above the cap or becomes a JPEG
  (user Q11: accepted; compared as rasters).

**Encoding by content (M3, user 2026-12-15, answers 1–3).** At Draft and
High each PNG graphic is prepared by `printImage` (`api/course-maps/
graphics.ts`) after its box: an image of at least 250 000 pixels
(`PRINT_JPEG_MIN_PIXELS`, measured after the box) becomes a JPEG —
baseline, sRGB, 3 channels, no metadata, quality 90 with 4:4:4 at High,
82 with 4:2:0 at Draft (`PRINT_JPEG_QUALITY`) — when the JPEG plus its
alpha is under half the lossless size (`keepJpeg`; the lossless size is
the deflated RGB samples plus the deflated alpha, what the PDF would
carry). Otherwise, and always under Original, the lossless PNG as in M2.
- **Alpha kept exactly** (answer 3): the JPEG's colour is the image's own
  RGB (a half-transparent pixel is not flattened onto black); its alpha,
  when any value is under 255, is an 8-bit grey PNG (`printAlpha`), which
  the writer embeds as a lossless `/SMask` (the PNG's IDAT data as is,
  `/FlateDecode` with `/Predictor 15`). A fully opaque image has no
  `/SMask`, JPEG or PNG (pdf-lib already drops an all-255 alpha).
- **The writer** (`PdfWriter.imageFor`) knows a JPEG by its first bytes
  (`FF D8 FF`) and writes `/DCTDecode /DeviceRGB`; equal JPEG and alpha
  bytes share one XObject. A JPEG whose alpha cannot be read, or is not
  the JPEG's size, is left out (`IMAGE_MISSING`), never drawn without it.
- **SVG rasters stay lossless** (they are rasterised while composing, in
  the print worker, where no encoder runs); an SVG that embeds a photo
  is not made smaller by M3.
- **Measured** (`print-size.test.ts`): a painted 2000 × 2800 RGBA artwork
  on Multiply over an A4 page writes 1.4 MB at High against 13.5 MB at
  Original, and rasterises within 16 levels of Original on more than
  98 % of its pixels (answer 11).
- The colour is taken after the box's resample, which leaves fully
  transparent pixels black; JPEG ringing can darken a partly
  transparent edge a little. Both are under the alpha, within answer 3.
- A JPEG and its alpha are checked (`jpegAlphaData`: the SOF size, an
  8-bit grey non-interlaced alpha of that size) before the page's
  hiding check and before anything is embedded, so a refused one fails a
  hiding graphic's print (CRS-010) and leaves no object in the file.

**Flatten transparency (M4, user 2026-12-15 answers 5, 7, 11 and
2026-12-16 answer 6).** An export option, `flatten=1` on `maps.pdf` and
`print-job` (off by default, per export, never stored; §8), for printers
that stall on transparency. The code calls it "flatten transparency"
(`print/flatten-transparency.ts`, `api/course-maps/flatten-transparency.ts`):
"flatten" alone is K4's flat layout.
- **Which pages** (`flattenReason`): a page with an image pass that has
  bytes and covers more than a quarter of the paper (`FLATTEN_LARGE_SHARE`;
  its quad's area, a map-layer image × `scaleRatio²` and at most the
  frame's area), when that image is transparent itself — opacity, a blend,
  or an alpha of its own (a JPEG with an alpha, a PNG of colour type 4 or 6
  or with `tRNS`, any SVG raster; M4 card 3) — or any pass with opacity or
  a blend, or an image with an alpha of its own, is drawn after it (map
  layer, then page layer). There is no
  overlap test: conservative, and the option is asked for. Every other
  page of the export keeps its bytes, and an export where no page
  qualifies is the unflagged file.
- **The flat page** (`renderCoursePages`): the composed page is written
  alone in `rgb` to a deterministic writer (the screen's colours, black
  `#000000`, never poppler's CMYK conversion), rasterised by the host's
  `rasterisePage` at the quality's density (`svgRasterDpi`: Draft 300,
  High and Original 600 dpi; `round(mm / 25.4 × dpi)` per side, the dpi
  lowered to stay under `FLATTEN_MAX_PIXELS` = 70 MP, about A3 at 600 dpi,
  with a `FLATTEN_DPI` warning), and written as a page of the paper's size
  holding one `/DCTDecode /DeviceRGB` image over the whole page
  (`writeFlatPage`): no `/SMask`, `/ExtGState`, `/Group` or fonts. It keeps
  its TrimBox (= MediaBox), page label, outline item and `/Measure /GEO`;
  copies share it (§4.5). In a `cmyk` export it is DeviceRGB (answer 7) and
  has no selectable text. Its bytes are equal for equal input on one
  poppler and libvips build only (§3.2); across builds it is compared as
  a raster (answer 11). A side is also kept within cairo's 32 767 px
  (`FLATTEN_MAX_SIDE`), for a long narrow custom paper.
- **The rasteriser** (answer 6: server only; the venue box runs the
  server's code, §8.7): `rasterisePageWithPoppler` runs poppler's
  `pdftocairo` in a child process of the print worker on a temporary file
  under `os.tmpdir()`, to an uncompressed TIFF (PNG output costs eight
  times the time; TIFF cannot go to stdout), and sharp encodes it at
  `PRINT_JPEG_QUALITY`'s settings: High 90 with 4:4:4, Draft 82 with 4:2:0,
  Original as High (M4 card 2). The child runs under coreutils `timeout`
  with a minimal environment (no database URL or secrets): past
  `FLATTEN_PAGE_TIMEOUT_MS` (120 s) it is stopped, and the hard limit holds
  even when the print worker that started it was terminated; a directory an
  earlier run left is removed by the next one. A child that crashes or is
  killed (the OOM killer) fails the page; the message never carries the
  temporary path.
- **A page that cannot be flattened fails the export** (`PrintFlattenError`,
  a 400 `<label>: the page could not be flattened: <reason>`): poppler
  missing, failing, timing out, or a raster of the wrong size. It is never
  printed in vector instead, which is the file the printer stalls on.
- **Measured** (M4 step 1, 4 cores, poppler 24.02; `/mnt` notes of the
  slice thread): an A4 page at 600 dpi rasterises in about 1 s and
  encodes in 0.5 s; an A3 page at 600 dpi peaks at 283 MB in the child;
  the painted A4 artwork page is 4.2 MB flattened at High and 0.56 MB at
  Draft. Flattening fixes stalls, not size: that page is 1.4 MB unflattened
  at High after M3. A flattened page rasterises within 16 levels of the
  vector page on 98.1 % of its pixels, the rest at line edges and none
  over 32 levels (`print-flatten-transparency.test.ts`, answer 11).

### 6.4 Description sheets

Control descriptions printed on their own, many to a sheet, to cut apart
and hand out at the start (08 §1 Organiser row, §3 "print sheets by
participant count", §4.6 "Control-description sheets"; F11). Printed on
demand from the request's options: no `course_maps` row (the slice F
split's decision, 08 §4.8 — a row would hold three fields and need a list
UI), no base map and no template.

**Route.** `GET /api/maps/:nameId/descriptions.pdf` (`courses.view`;
`packages/api/src/course-maps/descriptions-pdf.ts`):

| Parameter | Values | Default |
|---|---|---|
| `classes` | class seqs, comma-separated, printed in the order given | — |
| `courses` | course seqs, comma-separated; exclusive with `classes` (400) | — |
| (neither) | every class with a course, in class order (`sort_index`, then seq) | |
| `copies` | `count` · `fill` · a number 1–500 | `count` |
| `cell` | `5` · `6` · `7` (mm) | `6` |
| `gap` | mm between blocks, 0–30 | `5` |

- **One block per class** (or per course with `courses=`), **per variant on
  a forked course** (below). The block is
  the map page's (§6.2): rows and header from `resolveMapLayout` — the
  function every sheet resolves through (§5) — on a stand-in A4
  template, so start, controls, special rows, the finish and its
  measured length (with a base map; else the instructions' length only;
  never measured on a free-order course, which has no last control)
  are the sheet's by construction. The header names the class
  (`classes=`, as a class prints its map, `course-layout.md` §6) or every
  class of the course (`courses=`). A class without a course is skipped.
- **A forked course prints one block per variant** (CRS-009, review D5).
  A class (or `courses=`) on a root with live variants prints one block
  per variant, in key order, each on its own page: the child's own rows,
  codes, ends and instructions, labelled `<class> <key>` (`H21 AB`;
  `courses=` labels it with the child's name, `Long AB`) and with the
  header's course name the child's. `courses=<child seq>` is that one
  variant on its root's classes; a child asked beside its root is
  absorbed, as `maps.pdf`'s `courses=` does. There is no special case for a
  root whose variants number alike.
- **Copies.** `count` = the class's runners (not removed, not withdrawn:
  `class.list`'s count) + its `vacant_count`; a course's = the sum over its
  classes; at least 1, so a class with nobody yet still prints a proof.
  `fill` = as many as one sheet holds; a number = that many. On a forked
  course a variant's `count` = the class's runners whose `course_id` is
  that variant; the rest (vacancies, runners without a variant, runners on
  another course) are allotted one at a time to the variant with the
  fewest copies so far, ties in key order (`pickLeastPopulated`, which
  `assignVariant` uses too, except that it counts withdrawn runners). The floor of 1 copy per block stays.
- **Tiling** (`tileDescriptionSheets`, `print/description-sheet.ts`; pure):
  A4 portrait, a 10 mm margin; the block `8 × cell` wide and
  `cell × (rows + 3)` high (`descriptionBlockSize`); columns =
  `⌊(190 + gap) / (8·cell + gap)⌋`, rows likewise over 277 mm. Blocks are
  placed row-major from the top-left. **Blocks never share a page** (a
  forked class has one block per variant): a
  class's copies run onto as many pages as they need, the next class
  starts a new page, so every page has one label. A 14-row block (12
  controls) fits 4 × 3 at 5 mm, 3 × 2 at 6 and 7 mm (gap 5). A block
  taller than the usable page is a 400 `DESCRIPTION_TOO_TALL` naming the
  class and the cell size (a 40-control course at 7 mm).
- **Pages.** `composeDescriptionPage` puts every block of a page through
  `descriptionBlock()` and one `symbolise` (page µm, y-up; white and the
  ink as the page's colours, as `pageLayer` adds the block's);
  `writeDescriptionPage` writes the white sheet and the stream under
  µm → pt — `writePage`'s page-layer lines without a frame or map layer
  (§4.3–4.4). All pages go through one `PdfWriter`, so a pictogram is one
  form XObject and each face one font for the document (§1, 05 §5.10).
  `/PageLabels` and the outline carry the class (or course) name (§7.2).
  **In process**, not in the print worker: there is no document to
  decode, and §8.2's other concern — composing and writing on the event
  loop — is met by writing **one page per turn of the loop**
  (`setImmediate` between pages, as the API's `renderCoursePages` binding does) under a
  **render-gate permit** (`renderGate()`, so prints never exceed
  `MAP_RENDER_CONCURRENCY` together). Measured 2026-11-07 (14-row block,
  6 mm, `cmyk`): ~18 ms a page; 200 pages (the cap) in 3.5 s with the
  event loop's longest wait 32 ms, the save included.
- **Response** as `maps.pdf` (§8.3): `application/pdf`,
  `attachment; filename="<event>_descriptions.pdf"`, `no-store`, `cmyk`,
  real dates (the builder takes `deterministic` for tests, §3.2);
  `Info /Title` `<event> descriptions`, `/Author` the organiser. 400 for
  a bad parameter, an unknown class or course, a block too tall, or more
  than 200 pages (the `maps.pdf` cap, counted before drawing); 404 "Event
  not found" / "Unknown event"; 404 `{ error: "No descriptions" }` when
  nothing selected has a course.
- **UI**: Export ▾ *Description sheets…* in the editor and the Courses
  page's export menu open one dialog (`course-layout.md` §7). `gap` is the
  route's only (the dialog uses the default).

## 7. Boxes, metadata and geospatial

### 7.1 Boxes and metadata

`MediaBox` = `TrimBox` = the paper; no `CropBox`, no bleed (§1, §2).
`Info` from the caller: C3 passes the title (`<event> · <map>` for one
page, `<event> maps` for several, as `maps.pdf` names them today) and
the organiser as author; `Creator` / `Producer` / dates per §1 and §3.2.

### 7.2 Page labels and outlines

`/PageLabels` gives every page its label as the prefix (`/P`, UTF-16) —
the course name, else the map name — so viewers show "Blå" rather than
"1". `/Outlines` is flat: one item per page with the same title,
`/Dest [page /Fit]`, `/Prev` / `/Next`, `/Count` = pages. Both are written
at `save()` (`PdfWriter.addPage({ label, outlineTitle })`).

### 7.3 `/Measure /GEO`

Every map frame of a georeferenced document gets a viewport (05 §5.9;
ISO 32000-2 §12.9.3), on the page's `/VP`:

```
<< /Type /Viewport /BBox [frame in pt]
   /Measure << /Type /Measure /Subtype /GEO /Bounds [0 0 0 1 1 1 1 0]
     /GCS << /Type /GEOGCS /EPSG 4326 /WKT (GEOGCS["WGS 84",…]) >>
     /GPTS [lat lng ×4] /LPTS [0 0 0 1 1 1 1 0] /PDU [/M /SQM /DEG] >> >>
```

`geoViewport(frameUm, T_map, paperFrame)` (`print/geo.ts`): the frame's
corners (lower-left, upper-left, upper-right, lower-right — the `LPTS`
order) through `T_map⁻¹` to paper µm, to native units
(`× unitsPerMm / 1000`), through A11's `mapGeo.paperToWgs84` with the
`PaperFrame` of the header's georeferencing and the pinned row's
`rotation_correction`. Four points carry window rotation and grid
convergence with no special case. No viewport when `epsgOf` is null
(no projectable CRS). Lat / long are written with 8 decimals.

### 7.4 Differences from the legacy page for C3's list

A record since E4a deleted the legacy page (§8.4). Beyond the base
map's (§8.4 `library-symbols`, `stack-order`) and the two differences
of decision (3): spec-sized 7xx
symbols, the 701 turned to the first control, 709 from the library and
start / finish clearance (C0); Liberation Sans in the block (the legacy font stack lists
DejaVu Sans first); image and text course objects and control numbers
turn with a rotated window (legacy drew the overprint upright in page
space); imported `marked_route` / `restricted_line` / `forbidden_route`
lines drawn by the library; images DeviceRGB in `cmyk`.

### 7.5 Tests

| Test | Covers |
|---|---|
| `print/__tests__/page.test.ts` | `T_map` against `mapToPage` (0°, ±rotation), inverse, frame in map space, `flipPageObject` (J4: rotation, flips, opacity and blend kept), `transformPassStream` (slices kept, widths / taper / glyph instances / text scaled and turned, hatch lines on the transformed lines, J4: each pass's opacity and blend kept) |
| `print/__tests__/description.test.ts` | §6.2: description symbols, block size and position, rules, header |
| `print/__tests__/compose.test.ts` | one colour-sorted map stream with lower purple < black < upper purple; block text / rules / pictograms on appended colours; no block → empty page layer; map ring outer boundary = frame (+1 mm) through `T_map⁻¹` in the toner saver white, page ring = frame + 1 mm, page white-out at upper white; P1: with a 709 area and a course text outside a map toner saver, its ring is the map layer's last pass (the page layer still draws after); placeholders; rotated `T_map`; images in layer space; J4: image opacity / blend / rotation / flips on the page images of both layers; J5: an image course object and a layout image as image passes (course:graphics below upper purple, page:graphics last), each listed as a `PageImage` with its `sizeUm`, no `page:graphics` row without a layout image; `CourseStackError`; auto cuts off = the stream without cut features (D17) |
| `print/__tests__/writer.test.ts` (C8) | a bold text symbol and a regular one embed two font objects, `…+LiberationSans` and `…+LiberationSans-Bold` |
| `print/__tests__/write-page.test.ts` | §4.2, §7: page operators, colour modes, rotation, fonts and images, labels, outlines, `/Measure /GEO` |
| `print/__tests__/isomorphic.test.ts` | §1 (G13): no Node API, sharp or resvg reached from the print module |
| `print/__tests__/course-pages.test.ts` (G13) | §4.5, §8.2 (G13): `renderCoursePages`, determinism, copies, yielding |
| `print/__tests__/prepared-document.test.ts` (G13) | `prepareDocument`: decode once per key, the last two kept, a concurrent decode shared, a failed one forgotten; `objectsNear` by extent plus margin |
| `packages/shared/src/__tests__/sheet-rows.test.ts` (G13) | §4.6, §5 (G13): print rows per class, variant and setter sheet |
| `sheet-rows.test.ts` "shared page objects: scope, paper, order" and `resolve-sheet.test.ts` "shared page objects on the sheet" (K5a) | §5 "Shared page objects": the scope table by kind of map; never a class's map, a course's setter map or a row without its ids; same paper only, a legacy row's key from its template and a flat row's from its layout; order by `z` then `id`, below own objects and above a legacy row's template objects; the sheet unchanged without objects in scope; one shared `{course}` text filled per map; a variant's page and a class's print of a course map (another paper for a class's template: none); the document's objects stay the map's own |
| `sheet-rows.test.ts` "old class rows (K14)"; `packages/api/src/__tests__/integration/auto-templates.test.ts` "maps.pdf?classes=" (K14) | §4.6, §5 "Printing a class" after K14: `isFrozenMapRow`; a class prints its old rows of the course it runs as they are, else its course's sheets with the header narrowed (a stored override applied on a legacy course row only); `copies=runners`; `courses=` and the unfiltered export leave an old row out, `maps=` prints it |
| `sheet-rows.test.ts` "the read rule: a flat row is read from its own layout" (K4a) | §5 "The read rule": NULL and absent are legacy; a row made flat resolves to the sheet it had (a course sheet, a part, the all-controls sheet, a setter map with names from `props`); a flat row reads neither template nor legacy columns and needs no template, a legacy row without one throws; an unparsable layout throws; `storedLayoutOf` / `layoutTemplateSource`; `rowForClass` on a flat row |
| `packages/shared/src/__tests__/resolve-sheet.test.ts` (in the API as `course-print-sheet.test.ts` until G13) | `resolveSheet`: paper / frame / window / tilt, structure and roles, unique sites, label offsets, extras, authored gaps from the structure only (start and finish rows, no GeoJSON, E6), description block / hidden, all-controls, free order, the event's auto cuts off on the view options (D17); "part sheets of a map exchange" (§5.2): the exchange a `map_exchange` site, each part's drawn sites and numbers through the course layer |
| `packages/shared/src/__tests__/resolve-layout.test.ts` "course sites", "layoutCourseEnds" (E6; the API's `course-map-layout.test.ts` until G13) | §5.2 (E6): course sites and ends from the structure |
| `packages/api/src/__tests__/integration/course-maps.test.ts` "a course's first map is made on a template's page…" (E6; read through `resolveSheet`; the template preview and its test went with slice K's K17a) | a course with no structure and no GeoJSON resolves start → controls → finish (the event's first start / finish) and its description rows |
| `packages/api/src/__tests__/integration/course-print.test.ts` | §7, §8: the vector print path end to end on the fixture map |
| `packages/api/src/render/__tests__/page-raster.test.ts` | the page oracle: white outside the frame and the ring, map inside, page box on top; rotated building where `T_map` puts it; block position on A4; J4: the layered Multiply product at a probe pixel, `backdropPng` byte for byte at supersample 2 |
| `packages/api/src/render/__tests__/golden-files.test.ts` | `page-sprint-a4`, `page-ring`, `page-rotated`, `page-objects-alpha` (J4: a 50 % filled and stroked rectangle, a Multiply rectangle over map and purple, a 30° white-out at 60 %, a 20° text at 50 %, a 50 % page 709, a 50 % course white-out and a turned course text), `page-graphics` (J5: the lucka PNG around control 31 under its circle and number, turned 15° at 70 % around control 32, a Multiply page image over map and purple, a striped RGB graphic cropped, flipped and turned −20°) match the page oracle; `descriptions-a4` matches the description-sheet oracle (F11) |
| `print/__tests__/description-sheet.test.ts` (F11) | §6.4 |

The page goldens (`e2e/__golden__/map-gl/page-*.png`, 05 §7 tier 3) are
the page oracle (`render/page-raster.ts`): the map layer moved through
`T_map` into page µm (`transformPassStream`) and rasterised over the
frame alone — the frame clip is the raster's extent — composited with the
page layer on white paper, at 10 px/mm, supersampled 2× (an A4 sheet at
the scene goldens' 4× would be a ~400 MB intermediate). A page layer with
a Multiply pass is **layered** (J4): drawn by resvg onto the sheet so far
(`backdropPng`, scaled nearest-neighbour) instead of composited over it,
so it multiplies the map under it as the PDF's page does; pages without
Multiply are composited as before, their goldens unchanged. The
description-sheet golden (`descriptions-a4.png`, F11:
`descriptionSheetScene()`, one class at 6 mm cells, `fill` → 3 × 4
blocks) is the same oracle with no map layer
(`rasteriseDescriptionPage`). The WebGL2
golden spec does not draw pages (the viewer has no page view until slice
D); the PDF golden tier compares the `rgb` page rasterised by
`pdftocairo` against them (§9.2).

## 8. The `maps.pdf` route

`GET /api/maps/:nameId/maps.pdf` (`docs/course-maps.md` API: query
`maps` / `courses` / `classes` / `allControls` / `setter` / `variants` /
`allVariations`, `copies` / `spare`, `quality` (M2, §6.3), `flatten` (`0` or `1`, M4, §6.3 "Flatten transparency"); `courses.view`; 200 composed pages
and 5 000 pages with copies at most; pages ordered by course,
`sort_order`, `seq`, then variant key) prints every event through the
composer (`packages/api/src/course-maps/routes.ts`) since E3, the flip
(`history/map-pipeline-switch.md`, history note). It reads the `course_maps`,
`map_templates`, course, control and graphics rows and writes nothing.
The composer is the only path: the rsvg branch (OCAD → SVG →
`rsvg-convert`, `svg-to-pdf.ts`, `map-page-svg.ts`) went in E4a.

### 8.1 Which path prints

| Event | Answer |
|---|---|
| the latest `map_files` row pins a document | the composer, §8.2 |
| no pin | 400 "No base map uploaded" (slice E1) |
| a pin whose colour stack is not aligned (`course.CourseStackError`: no lower / upper purple) | 400 with the error's reason (`{ error: <message> }`) |
| any other composer error | 400 with its message |

`pinnedPrintSource(db, eventId)` (the API's `course-maps/pdf-page.ts`;
`loadPinnedPrintDocument` is its in-process wrapper) reads
`getBaseMapInfo` (§10) — the same function the layout procedures read. There is
no fallback since E3 (decision log "E3, the flip"): an unaligned stack
was printed through rsvg until then; E0 found no such document on prod,
and a broken print must be seen, not hidden. The fix for such a map is a
re-import (the review's colour decisions).

### 8.2 The vector path

1. **The job** (`buildPrintJob`, §8.5 — the builder `print-job` answers
   from too): the pages `selectPrintPages` selects (the rows; a root's sheet once
   per variant or as its all-variations page; each with its copies —
   §4.6, `course-layout.md` §7 lists the query), each turned into a sheet by
   `sheetForMapRow` (§5; `@oxygen/shared`, `course-maps/sheet-rows.ts`) with the event, its controls, its
   `autoOverprintCuts` (`MapRowContext.autoCuts`, §5.2) and the pinned
   document's `getBaseMapInfo` scale and meridian tilt. The pinned
   document is identified, not decoded, on the request thread:
   `pinnedPrintSource` gives its hash, `rotationCorrectionDeg`, a
   `bytes()` reader of the `map_documents` blob and the event's **patch**
   on it (G14): `eventPrintPatch(db, eventId, hash)` reads the
   `map_patches` row with the hash already in hand, so a patch is never
   paired with another document (`map-patches.md` §3.3), and answers
   `{ version, patch }` only when it changes the document
   (`livePrintPatch`: enabled, at least one op, keyed onto this hash),
   else null.
2. Graphics referenced by any sheet's image objects — page objects and
   image course objects in scope (§8.5; the course objects' since G15) —
   that exist for the event (event or club scope), loaded once, with
   their stored pixel size; `printGraphicBoxes` gives each PNG its box at
   the export's quality (M2, §6.3), and inside `printGate`,
   `printJobGraphics` prepares each PNG: through `printImage` at its box
   and, at Draft and High, encoded by content (M3; a JPEG carries its
   alpha as `alpha`), under Original through `printPng` at its box — the
   bytes `print.png` serves for that ask (a PNG that cannot be prepared
   is left out: `IMAGE_MISSING`, or CRS-010 for a hiding graphic). The
   quality goes to the worker for the SVG density.
3. `renderCoursePagesInWorker({ document: { hash, bytes, patch }, rotationCorrectionDeg,
   sheets, graphics, mode: "cmyk", info, onPage })`: the same
   `renderCoursePages` (`@oxygen/shared/print`, through the API's binding
   in `pdf-page.ts`, §1; one `PdfWriter`, one page per sheet, fonts, glyph
   forms and images shared, §4.5) running in a `worker_threads` worker
   (`course-maps/print-worker.ts`, host `print-worker-host.ts`), so
   decoding the document, composing and writing never occupy the API's
   event loop and a card readout does not wait on a print. Not
   `deterministic`: real dates (§3.2). The worker's output is
   byte-identical to the in-process call's for the same inputs (tested
   with `deterministic: true`); `renderCoursePages` itself stays in
   process for the tests. With `flatten` (M4, §6.3) the worker spawns
   `pdftocairo` per qualifying page in a child process, under the same
   `printGate` slot and render permit, each child with its own 120 s
   timeout inside `PRINT_WORKER_TIMEOUT_MS`.
   - **Messages.** Everything that crosses is structured-cloneable: the
     sheets, the graphics as `[id, { mime, data, alpha? }]`, the writer options.
     Host → worker `print` (with the patch, or null — a patch is
     kilobytes, so it travels with every print and the `NeedDocument`
     retry is unchanged; G14); worker → host `page` after each page (index,
     label, that page's warnings — the route logs them as they arrive),
     then `done` with the PDF bytes **transferred**, or `error`. The
     writer is pdf-lib's whole-document `save()` (xref and object streams
     at the end), so bytes cannot stream per page: the response is one
     buffer (§8.3), and "pages streamed back" is progress and warnings.
     Host → worker `raster { svg, width, height }` → `png` with the bytes
     transferred, or `error` (G15): `print.png`'s SVG rasterising
     (`rasteriseSvgInWorker`, under `printGate`, §8.5), queued behind the
     worker's print in flight.
   - **Prepared once per worker.** The worker keeps `prepareDocument`'s
     cache (last two keys; `print/prepared-document.ts`, module-level,
     so one per thread). The key is **hash + patch version**
     (`preparedDocumentKey`, G14): the hash alone without a live patch,
     else `<hash>:<version>` (`map_patches.version`, `map-patches.md`
     §3.1). A prepared entry is the decoded document with the patch
     applied, bridged, with its cut features — one level, no separate
     decoded-document cache (worker memory, "Pool" below): a new patch
     version reads and decodes the blob again, which happens only on the
     first print after a correction; switching the patch off finds the
     unpatched entry if it is still held. The host remembers which keys
     the worker instance holds and reads and sends the blob only on a
     miss; a worker that reports it lacks the document (`NeedDocument`)
     gets it on one retry. A replaced worker starts empty. The key
     carries no event: two events on one document share an entry when
     their patch versions are equal, which is exact because a version
     is an HLC minted by the cloud's clock on every write that changes a
     row (`map-patches.md` §3.1) — two rows never share one unless one
     is a copy of the other (a venue box's checkout, a restored dump),
     and a copy carries the token with its ops.
   - **Pool.** Workers start on first use, are `unref`'d while idle and
     replaced after an exit. `PRINT_WORKERS` (default `1`, at most `4`)
     sets how many prints compose at once; each worker holds a decoded
     document and the fonts (C7 measured 2.6 GB peak RSS for a whole Club-full print run), so it is
     sized with the container's memory and CPU (2 vCPU / 4 GiB: one, or
     two). A worker needs no database connection, so it does not count
     against `DATABASE_POOL_MAX`. A request is timed out after 10 min
     (`PRINT_WORKER_TIMEOUT_MS`, as the import worker): the worker is
     terminated and the request fails; the next one starts a fresh worker.
   - **Errors.** An error in the worker is an `Error` with its message
     on the host (a 400, §8.1). `CourseStackError` crosses with a `code`
     and is re-created on the host (a 400 with its reason, §8.1). A worker that dies fails the request in flight.
   - **Shutdown.** The route's server `onClose` hook terminates the
     workers (`resetPrintWorkers`).
4. A worker slot (`printGate`), **then** a permit of the process's
   render gate (`renderGate()`, `MAP_RENDER_CONCURRENCY`, default 2, 3 on Cloud Run;
   `map-render-limits.ts`), **without a queue cap**: the request waits
   and never answers 503 — the export is a browser download, where a
   503 body would arrive as a broken file. Since E4a nothing else takes
   the gate (the tiles and `window.png` that shared it are gone), so it
   bounds only the prints composing at once; `PRINT_WORKERS` is the
   tighter bound by default. The slot comes first so a print waiting
   for a worker holds no permit.
5. Composer and writer warnings (`NO_FONT` for a page text in a family
   with no face, `IMAGE_MISSING`, `SVG_RASTER`) go to the log at `warn`;
   the PDF is still served — except that a graphic that stands in for a
   control (an attached image with `hideControlCircle` or
   `hideControlNumber`, drawn on the page) that could not be loaded fails
   the print (CRS-010): `renderCoursePages` throws
   `PrintGraphicMissingError` (message `<sheet>: graphic <id> could not be
   loaded and it replaces the circle or number of control <code>; restore
   the graphic or untick the hide options`), a 400 on the route; the
   device's worker answers `error` and the server composes and answers the
   same 400. Any other missing graphic (a logo) stays a warning. So do the patch's skipped ops (G14,
   `map-patches.md` §2.3): `renderCoursePages` puts one
   `PATCH_ISSUE: <opId>: <code>` per `PreparedDocument.patchIssues` entry
   into `warnings` before any page's (no page owns them), and the route logs
   them after the print.

The route always writes `cmyk` (decision (2), 2026-10-23: print profiles
are a later row). `rgb` exists for the golden tier and proofs; no query
parameter reaches it.

### 8.3 Response

As before slice C: `Content-Type: application/pdf`,
`Content-Disposition: attachment; filename="<event>_<map>.pdf"` for one
composed page (a variant's `<map>` with its key after it, `Long_BA`; the
all-variations page's with its keys, `Long_AB_BA`; copies of one page
still one) and `"<event>_maps.pdf"` for several, `Cache-Control: no-store`;
404 for an unknown event or no maps, 400 for a bad selection, no pin or
a composer error (§8.1). The `X-Print-Pipeline` header of slices C–D is
gone with the switch (E3). `Info /Title` per §7.1 (`<event> · <map>`
for one page — `<event> · Long BA` for a variant — `<event> maps` for
several), `/Author` the organiser.

### 8.4 Sanctioned differences from the legacy PDF

The 03 §6.9 rule as `map-rendering.md` §6.4 applies it: a place where
the vector page differs from the legacy page of the same sheet is either
on this list or a bug. C7's corpus print run classified by these codes;
S2 judges the print shop's view of the first two. Since E4a there is no
legacy page to compare with: the list is the record of what changed for
the user when every event moved to the composer (v0.6.0).

| Code | Difference | Decided |
|---|---|---|
| `cmyk-colour` | DeviceCMYK from the colour stack (§2) against the legacy page's RGB from rsvg: on screen and through a printer's own conversion the colours shift | user, 2026-10-23 (3) |
| `colour-overrides` | the event map's `colorOverrides` are not applied (the column stays, unused) | user, 2026-10-23 (3) |
| `north-lines-below` | `northLinesBelow` is not applied | user, 2026-10-23 (3) |
| `description-font` | Liberation Sans in the block (the legacy font stack lists DejaVu Sans first) | C2, §7.4 |
| `course-symbol-sizes` | 7xx symbols at the library's dimensions × the document factor, the template's appearance as multipliers (`course-layer.md` §2); since K13 the multipliers are the event's, a template's only where an older one differs from the default (`course-layout.md` §10) | user, 2026-10-24 (C0 question); 2026-12-07 (slice K, decision 12) |
| `start-turned` | the 701 start triangle turned to the first control | C0 |
| `library-course-lines` | 709 out-of-bounds boundary and imported `marked_route` / `restricted_line` / `forbidden_route` lines drawn by the library | C0, C2 |
| `start-finish-clearance` | legs cut at the start / finish symbols' own outlines | C0 |
| `size-aware-cuts` | automatic circle and leg cuts from the pinned document with clearance = feature radius + line width / 2 + 0.25 mm | user, 2026-10-24 (C5 question) |
| `rotated-overprint` | on a rotated window, image and text course objects (map-anchored layout objects until F12) and control numbers turn with the map (legacy drew the overprint upright in page space) | C2, §7.4 |
| `image-rgb` | images stay DeviceRGB in `cmyk` (CMYK images are the profiles row) | C2, §7.4 |
| `flatten-rgb` | with `flatten=1`, a page with transparency over a large image is one DeviceRGB JPEG of the whole page, rasterised from the page written in `rgb`, with no fonts, text or vector edges (§6.3 "Flatten transparency") | user, 2026-12-15 (slice M answers 5, 7) |
| `library-symbols`, `stack-order` | the base map as the GL viewer draws it: matched symbols drawn by the library, every `map-rendering.md` §6.4 code, and the document's own colour order — where a map draws an area colour above lower purple (`COLOUR_AREA_ABOVE_LOWER_PURPLE`) or a 100 % line colour under it, legs follow that order (until `ocad-16`, C14, the inserted lower purple also went under every area on `e2e/test.ocd` and the club maps) | 2026-10-23 slice C split; C6 |

Geometry is not on the list: paper size, frame, window, scale, rotation
and control positions agreed with the legacy page (the integration and
E2E tests check page count and size; C7 compared the rasters).

### 8.5 The print job (G15)

The job is what the print worker gets (§8.2 "Messages"), less the bytes,
as JSON: everything a host needs to compose the same PDF as `maps.pdf`
(slice G answer 3 — the browser composes whenever the device can, the
bytes identical to the server's). It is resolved on the server — the
pages `selectPrintPages` selects, turned into sheets by `sheetForMapRow`
— so a host composes, it never resolves. Both sorts the pipeline makes
by label — `resolveMapLayout`'s site order and the label placement's
tie-break, which the host does run — use `compareLabels` (pinned to
`en`, G16, §8.6), not the host's locale.

```text
GET /api/maps/:nameId/print-job?<the maps.pdf query>
GET /api/maps/:nameId/graphics/:id/print.png[?w=&h=[&crop=]]
```

`print.png` answers the event's kiosk key as well as `courses.view` (J2,
`course-maps.md` API).

**`print-job`** takes `maps.pdf`'s query (§8, `course-maps.md` API)
and answers through the same builder, `buildPrintJob`
(`course-maps/routes.ts`), which `maps.pdf` composes from: one
selection, order, copies and set of caps for both routes.

```ts
interface PrintJob {
  version: 12;                      // PRINT_JOB_VERSION; a host refuses another (1: G15, no patch; 2: before J5's image passes; 3: before J13's translucent band; 4: before the SVG windows; 5: before J15's knockout images; 6: before J18's hidden circles and numbers and J19's outline cuts; 7: before J21/J22's keep clear of cut-outs; 8: before control names on setter sheets; 9: before part sheets kept the exchange's kind; 10: before moved numbers on the all-controls and setter sheets; 11: before export quality, M2)
  document: {
    hash: string;
    rotationCorrectionDeg: number;
    patch: { version: string; patch: MapPatch } | null;   // G14; null = print the pinned document
  };
  sheets: PrintSheet[];             // SheetInput & { copies? }, plain JSON
  graphics: { id: number; mime: "image/png" | "image/svg+xml"; box?: [w: number, h: number] }[];  // ascending id; box: a PNG resampled for this export (M2, §6.3)
  mode: "cmyk";
  quality: "draft" | "high" | "original";   // M2: the PNG boxes' cap and the SVG density (§6.3 "Export quality")
  info: { title: string; author?: string };
  filename: string;                 // maps.pdf's Content-Disposition name (§8.3)
}
```

| Condition | Status | Body |
|---|---|---|
| anonymous / signed in without `courses.view` | 401 / 403 | `{ error }` (`assertRestAccess`, as `maps.pdf`) |
| unknown or removed event | 404 | `{ error: "Unknown event" }` (`assertRestAccess`, before the capability) |
| a bad selection, a cap (200 composed pages; 5 000 with copies; `spare` ≤ 500), no pin ("No base map uploaded"), a `quality` not one of the three (`quality must be draft, high or original`, M2), a `flatten` other than `0` or `1` (`flatten must be 0 or 1`, M4) | 400 | `{ error }` — `maps.pdf`'s message, word for word |
| otherwise | 200 | the job; `Content-Type: application/json`, `Cache-Control: no-store` |

- **The patch inline** (G14; decided overnight on the user's standing
  instruction, 2026-11-13, for review): `document.patch` is
  `eventPrintPatch`'s answer (§8.2 step 1) — the `map_patches` row's
  content and version when it changes the document, else null (no row,
  disabled, op-less, dormant). Inline rather than by reference to
  `GET /api/maps/:nameId/patch`: that route serves the latest patch, so a
  host fetching it could pair the job's sheets with a newer patch and
  miss `maps.pdf`'s bytes, and a stored job (G17) would not be
  self-contained. The version went from 1 to 2 so that a host built for
  version 1 refuses the job instead of silently printing without the
  corrections. `renderPrintJob` hands the patch to `prepareDocument`
  (keyed by hash + version, as the worker); it does not re-validate it
  (the job is the server's, as the sheets are).
- **The document by hash**, never bytes: the host fetches it from
  `GET /api/map-documents/:hash?event=<nameId>` (`map-storage.md` §4;
  `courses.view` on the pinning event suffices) or its document cache.
  The job route does not decode it, so a `CourseStackError` (§8.1)
  surfaces when the job is composed, not here.
- **Graphics** are every graphic an image object of a sheet references —
  the template's and sheet's page objects (`sheet.objects`) and the
  image course objects in scope (`sheet.course.objects`) — that exists
  for the event (event or club scope), by id and mime; an unknown id is
  absent (the writer's `IMAGE_MISSING`). The bytes are fetched from
  `print.png`. Since G15 `maps.pdf` loads the same set (it read the
  sheet rows' and templates' objects only, so an `image` course object
  printed as `IMAGE_MISSING`; `docs/bugfixes/course-object-image-print.md`).
  The set is read off the resolved sheets (`sheetGraphicIds`), so a
  shared page object's image (§5 "Shared page objects", K5a) is in it
  like any other object of the sheet, and it
  follows §5's read rule with no rule of its own (K4b): a map with its
  own layout needs the graphics its `layout.objects` draws, and not the
  ones only its template or its earlier `objects` column draws. (What
  *travels* to a venue box is wider on purpose: the union of the
  columns, `map-storage.md` §7.2 "Graphics".)
- **Shared page objects need no new job version** (K5a): they are
  ordinary entries of `sheet.objects`, in the place the draw order gives
  them, so a host of the current version draws them, and a job for an
  event without `page_objects` rows is the job it was.
- **A PNG's pixel box is in the job, an SVG's is not** (M2): an SVG's
  box depends on the composed page (the placed rectangle, `scaleRatio`
  for a map-layer image, the crop; §6.3), so the host composes with the
  shared `svgRasterBox` at the job's density and asks `print.png` for
  that box while composing. A PNG has one box for the whole export
  (`graphics[].box`, "Export quality" in §6.3), decided by the server
  when it builds the job, so the box-learning sub-jobs, the offline store
  and the device all ask the same `print.png?w=&h=`.
- **Version 12** (M2): the job carries `quality` (`draft`, `high`,
  `original`) and `graphics[].box`; a host at 11 refuses it, and a job
  stored offline at 11 is `notStored`.
- **Version 13** (M3): the shape is 12's. At Draft and High the host asks
  each PNG graphic as `print.png?[w=&h=&]quality=` (the prepared image,
  JPEG or PNG, §6.3 "Encoding by content") and, after a JPEG answer, its
  alpha once as `print.png?[w=&h=&]alpha=1` (empty = opaque); under
  Original as in 12. A host at 12 would embed the lossless PNG and miss
  `maps.pdf`'s bytes, so it refuses 13 and a job stored at 12 is
  `notStored`.
- **Version 14** (M4): the job may carry `flatten: true` (only when the
  query says `flatten=1`, so an unflagged job is 13's). A host at 13
  would print the transparent pages in vector without a word, so it
  refuses 14 and a job stored at 13 is `notStored`. `renderPrintJob`
  refuses a flatten job when the host has no `rasterisePage` (`This host
  cannot flatten transparency; the server prints this export`); the
  server's binding is poppler, a browser has none (answer 6).
- **Fonts are not in the job**: the host supplies the three bundled
  faces (`packages/shared/fonts/`) in the order regular, narrow, bold —
  `render/fonts.ts`'s `FACES`, the order `bundledPrintFonts` and
  `printFontsFromFaces(bundledPdfFaces())` give — which is part of the
  contract (a different order numbers the writer's fonts differently).
- `mode` is always `cmyk` (§8.2: no query reaches `rgb`); `text`
  (`font`) and `deterministic` (off) are host options, not job fields.
- **Byte identity** (user 2026-11-13, G15 question 2) means equal bytes
  **for equal writer options**: with `deterministic: true` on both sides
  a composed job equals `maps.pdf`'s bytes. Without it each PDF has its
  own `CreationDate` and `/ID` (§3.2), as two downloads from the server
  already do; the job carries no date.
- **JSON-safe**: the sheets hold no `undefined`-valued key, no
  non-finite number, no `Map`, `Date` or typed array, so
  `JSON.parse(body)` composes to the same bytes as the builder's object.

**`print.png`** serves a graphic as the image the print worker embeds
(a PNG, or for a PNG graphic at Draft or High possibly a JPEG, M3):

| Graphic | `w`, `h` | Body |
|---|---|---|
| SVG | required, integers 1–4096 (`SVG_RASTER_MAX_PX`), else 400 | `rasteriseSvgGraphic(data, w, h, crop)` — resvg at that exact box, the bundled faces only (§6.3) — run in a print worker under `printGate` (§8.2: print CPU stays off the event loop; the request may wait behind a running print, as `maps.pdf` does) |
| PNG | absent: the stored bytes. Given (M2): integers 1–4096, else 400 `w and h must be integers 1–4096 for a resampled PNG`; a box smaller than the stored size on either side is `printPng` — sharp, Lanczos, exactly w × h, alpha kept, no metadata — under `printGate`; a box at least the stored size is the stored bytes | as stated |
| PNG with `quality=draft\|high` (M3) | as above | `printImage` at the box: `Content-Type: image/jpeg` or `image/png` by §6.3 "Encoding by content"; `quality=original` is the row above |
| PNG with `alpha=1` (M3) | as above | `printAlpha` at the box: the alpha as an 8-bit grey PNG, or 204 with no body when every alpha is 255 |
| SVG resvg cannot read, a worker that dies, the 10 min timeout | — | 400 `{ error }` with the message (`maps.pdf`'s convention, §8.1) |
| `quality` not one of the three; `alpha` other than `1`; `alpha` on an SVG (M3) | — | 400 `quality must be draft, high or original` / `alpha must be 1` / `alpha is for a PNG graphic`; an SVG ignores a valid `quality` |

Optional `crop=x,y,w,h` (2026-11-19, §6.3): the window of an SVG to
rasterise, as fractions of its canvas, top-left origin — what the
composer and the map's texture loader ask (`windowParam`, exact 1/1024
steps). Each a plain decimal, the size positive and the window inside
0–1, else 400 `crop must be x,y,w,h: …`. Absent = the whole graphic. A
PNG ignores it. The map's loader asks a window at its screen size too
(`map-rendering.md` §5.2), so a zoom adds `print.png` requests — one per
power-of-two step that grows the box, at most 8 MP each — which queue
under `printGate` with `maps.pdf` as the print's own do; a client that
gets a server without `crop` (an older API) would draw the whole raster
as the window, so web and API deploy together (one image pair).

`courses.view` on the event; the graphic must be the event's or a club
graphic (`event_id NULL`), as `GET /api/maps/:nameId/graphics/:id`
(404 otherwise, 400 for a non-positive id). `Content-Type: image/png`
(`image/jpeg` for a JPEG answer, M3),
`Cache-Control: private, max-age=3600` (graphics rows are created and
deleted, never updated). The job route reads the graphics' id and mime
only, not their bytes. `print.png` takes a worker slot (`printGate`) but
not a render permit: a 4096 × 4096 raster is about 64 MB of RGBA in the
worker, bounded by `PRINT_WORKERS` as a print is; G16, which asks once
per SVG and box, revisits it if devices ask many at once. The path is event-scoped (user 2026-11-13, G15
question 1; the SLICES row wrote `/api/graphics/:id/print.png`):
capabilities are per event, and a venue box answers it from its copy
unchanged (G18). The browser never rasterises SVG (slice G).

**Composing a job** — `renderPrintJob(job, host)` (`@oxygen/shared/print`,
`print/print-job.ts`) is the one entry G15's test and G16's Web Worker
call:

```ts
interface PrintJobHost {
  document(hash: string): Promise<Uint8Array> | Uint8Array;  // prepareDocument's loader
  fonts: PrintFonts;
  graphic(id: number, box?: [w: number, h: number], window?: ImageWindow): Promise<Uint8Array>;  // print.png[?w=&h=[&crop=]]
  deterministic?: boolean;
  yieldToHost?: () => Promise<void>;
  onPage?: CoursePagesOptions["onPage"];
}
```

It refuses an unknown `version`, prepares the document by its hash and
the job's patch (`prepareDocument`'s cache, keyed by hash + patch
version, G14), loads every PNG graphic up front (at the job's `box`
when it has one, M2) and passes
SVG graphics through `rasteriseSvg`, which since G15 receives the graphic
id as a fourth argument and asks `host.graphic(id, [w, h])` (the API's
binding ignores the id). A graphic the host cannot fetch is left out:
`IMAGE_MISSING` for a PNG, `SVG_RASTER` for an SVG — the PDF is still
written, as on the server, unless the graphic hides a control's circle or
number (`PrintGraphicMissingError`, §8.2 item 5; CRS-010).

**The event's overprint sizes and the version** (K13,
`course-layout.md` §10). The job's shape did not change with
`events.overprint`: `sheets[].course.appearance` is the three sizes as
before, in the same key order, so a job at the default has the bytes it
had and `PRINT_JOB_VERSION` did not move with it (it was 10). A job stored on a device
before the setting was changed (G17, §8.6) composes with the sizes it
was stored with, as it keeps every other thing it was stored with; the
next store run replaces it.

**Moved numbers and the version** (K12, `course-layout.md` §8 "Moved
numbers"). `sheets[].course.viewOptions.labelOffsets` is a new key on an
all-controls or setter sheet whose map has a moved number; a sheet
without one has no key and the bytes it had. A composer built before
K12 would not read the key and would print such a sheet with every
number where the placer puts it, not where the setter did, without a
word. So `PRINT_JOB_VERSION` is 11 (research 11 §4 wrote "9 to 10";
`main` took 10 for the part sheets meanwhile, decision log): a device at
10 refuses the job and a job stored at 10 is prepared again (§8.6).

### 8.6 Composing on the device (G16)

The web app's map exports (`course-layout.md` §7: Export ▾'s `maps.pdf`
entries and the Courses page's) compose `maps.pdf` in the browser
whenever the device can (slice G answer 3); the server composes
otherwise and for API callers. Where it is made is invisible: the same
job, composer, faces and graphics, so with equal writer options the bytes
are the server's (§8.5 "Byte identity"; what that rests on is below).

**Path.** `downloadMapsPdf(nameId, query)` (`lib/download-api.ts`;
Export ▾ reaches it through `downloadExport`, which recognises a
`maps.pdf` URL) → `printMapsPdf` (`print/client.ts`, a dynamic import, so
it loads on the first export):

0. A query with `flatten=1` (M4, answer 6) → `maps.pdf`; no job is asked
   and no worker starts. Offline (`navigator.onLine` false) it is
   `OfflinePrintError("needsServer")`: flattening needs the server or the
   venue box (M4 card 1).
1. `deviceLimit` is 0 → `maps.pdf`; no job is asked.
2. `GET /api/maps/:nameId/print-job<query>` through `venueAwareFetch`. A
   non-2xx is the export's error — its body is `maps.pdf`'s message, word
   for word (§8.5) — and no second request is made.
3. A 2xx body that is not a job (a proxy's login page, a cut body), a
   `version` other than the client's (`DEVICE_PRINT_JOB_VERSION`, kept
   equal to `PRINT_JOB_VERSION` by `client.test.ts`), a job carrying
   `flatten` (the query's backstop), or `printCost(job)` above the limit →
   `maps.pdf`.
4. The print worker composes the job; the PDF is saved under
   `job.filename` (`maps.pdf`'s `Content-Disposition` name).
5. Any failure after the job arrived — the worker does not start or dies,
   the document cannot be read, the worker answers `error`, or the worker
   says nothing for `PRINT_WORKER_SILENCE_MS` (60 s) while this thread
   owes it nothing (a watchdog re-armed on every `need`, `page` and reply,
   paused while the main thread fetches) — → `maps.pdf` once; its response
   or error is what the user gets. The reason goes to the console. (A
   job from the device's store, step 2a below, never falls back.)

Exports run one at a time per tab (a queue in `printMapsPdf`).

**Capability** (`print/capability.ts`). `printCost` is the composed
sheets (`copies ≥ 1`; absent = 1) in A4-equivalents of their paper
(`widthMm × heightMm / (210 × 297)`); copies are free, they share one
content stream (§4.5). `deviceLimit(env)`:

| Device | Limit (A4-equivalents) |
|---|---|
| no `Worker` | 0 — the server |
| `navigator.deviceMemory` < 2 | 0 — the server |
| `deviceMemory` 2 | 8 |
| `deviceMemory` 4 | 24 |
| `deviceMemory` ≥ 8 (Chromium caps it at 8) | 64 |
| no `deviceMemory` (Safari, Firefox), `(pointer: coarse)` | 8 |
| no `deviceMemory`, otherwise | 24 |

The limits are **estimates** from §11.5's sizes — about 1.2 MB of
compressed content per dense A4 page, held about three times at `save()`
and in the Blob, beside the decoded document; 64 is roughly 0.5 GB — not
device measurements (Pending). There is no module-worker probe: the
production build emits the worker in Vite's default format, as the
viewer's (`map-gl/engine.ts`), and a worker that does not start is case
5. (Decided overnight on the user's standing instruction, 2026-11-13, for
review: `decisions/slice-g.md` G16.)

**Worker** (`print/worker.ts`, `createPrintWorker`, bound to `self` by
`print/print-worker-entry.ts`). The only web module that imports
`@oxygen/shared/print` at runtime (`imports.test.ts`); it calls
`renderPrintJob` with no `yieldToHost` (it is its own thread). Messages
(`print/protocol.ts`; byte payloads transferred):

```text
→ init     { faces }                         once per worker
→ compose  { id, job, deterministic? }
← need     { id, reqId, what: "document", hash }
           { id, reqId, what: "graphic", graphicId, box? }
→ reply    { reqId, bytes } | { reqId, error }
← page     { id, index, label, warnings }
← done     { id, bytes, pageCount, warnings }
← error    { id, message }
```

The main thread owns every request: the document through
`loadMapDocument(hash, { eventId })` (`lib/map-document-cache.ts`; a copy
is transferred, the cache keeps its bytes; Cache Storage's
`map-documents` is the persistent copy and, since G17, the request goes
through `venueAwareFetch` like the job's, `map-storage.md` §7.1), each
graphic through `venueAwareFetch` of `print.png` — a PNG once without a
box, an SVG once per box the composer asks (§8.5) — and the faces through
`loadMapFonts()` (`lib/map-fonts.ts`): the files of
`packages/shared/fonts/` in the order regular, narrow, bold, the vector
viewer's own (already runtime-cached as `map-fonts`). A graphic that
cannot be fetched is answered with `error`: the writer's `IMAGE_MISSING`
/ `SVG_RASTER`, as on the server; a hiding graphic that is missing is
`PrintGraphicMissingError`'s message and name as `error` (the client falls back to
the server, whose 400 is the export's error line; a stored offline job is
`OfflinePrintError("failed", message)`; the offline store step skips that
job, lists it in `skipped` and goes on, partial, while any other compose
failure still ends it as an `OfflinePrepareError`). The worker keeps `prepareDocument`'s
cache (the last two hash + patch-version keys, §8.2; G14), so a second
export of the same event asks the document no more until the event's
patch changes; it is terminated after 60 s idle
(`PRINT_WORKER_IDLE_MS`) and after any failure. Warnings go to the
console, as the server logs them. Not `deterministic` in use:
`CreationDate` is the device's clock and `/ID` Web Crypto's, as two
downloads from the server already differ (§3.2).

**What identity rests on.**

- *Fonts*: the same three files in the same order.
- *Graphics*: `print.png` serves the image the server embeds (M3: the
  JPEG and its alpha too, by the same `printImage`); the browser never
  rasterises SVG.
- *Document*: the same blob by hash.
- *Patch* (G14): the job's own `document.patch` (§8.5), applied by the
  same `prepareDocument` the server's worker runs, so an event's
  corrections print the same on the device; the client composes job
  version 14 (`DEVICE_PRINT_JOB_VERSION`; M4 raised it to 14, since a version-13 host would print a flatten job unflattened; M3 raised it to 13, since a version-12 store holds no prepared JPEGs or alphas; M2 raised it to 12, since a version-11 store holds PNGs as stored only; J5 raised it to 3, since a
  device built before image passes would print graphics without their
  rotation, opacity or place under upper purple; J13 to 4, since a device
  built before it would print a translucent corridor band as the opaque
  clip; the SVG windows (2026-11-19) to 5, since a store prepared at 4
  holds a cropped SVG only as the whole-graphic raster, which the
  composer no longer asks, so it would print without the logo; J15 to 6,
  since a device built before knockout images would print the overlay
  whole over the hatches' openings; J18 and J19 to 7, since a device built
  before them would draw an attached hatch's hidden circle and number and
  cut by the box instead of the outline the objects now carry; J21 and J22 to 8, since a device built before them would let a flagged region act inside the hatches and draw a flagged white-out over them; control names (2026-12-07) to 9, since a device built before them would print a setter sheet's labels without the names, `course-layer.md` §3.5; part sheets (2026-12-08) to 10, since a job stored before them holds a map exchange's part sheet with the exchange as a plain control site and would print the whole course on every part, `docs/bugfixes/part-sheet-whole-course.md`; moved numbers (K12, 2026-12-10) to 11, since a device built before them would print an all-controls or setter sheet's moved numbers where the placer puts them, §8.5). A job stored offline at an older version reads as not stored and
  is prepared again.
- *Writer*: `@cantoo/pdf-lib` with fflate's `zlibSync` — pure
  JavaScript, the same code in Node and the browser (§3.2).
- *Sorting*: `compareLabels` (`course-maps/collate.ts`,
  `Intl.Collator("en", { numeric: true })`) for `resolveMapLayout`'s site
  order and the label placement's tie-break; no host locale. It equals the
  server's previous default (en-US), so pinning it moved no server bytes.
  The locale is pinned, the collation data is not: each engine ships its
  own ICU / CLDR release, so two labels whose root-collation order changed
  between releases could still sort apart (labels are codes and control
  names; none is known). Same class as the arithmetic below (Pending).
- *Arithmetic*: the composer's transcendental `Math` calls (`sin`,
  `cos`, `atan2`, …; proj4's for `/Measure /GEO`) are not specified to the
  last bit, and Node 20 and Chromium differ by one ulp on a few percent of
  inputs (the G16 planner's measurement, 2026-11-14). Coordinates are
  written at 3–4 decimals, so a difference would be a last written digit
  or, in principle, a near-tie in label placement. Not seen: the
  guarantee is tested as below. Identity independent of the engine is
  not pursued: the user confirmed (2026-11-15) that the device PDF need
  not be byte-identical across engines, so a last-digit difference is
  accepted (decided overnight on the user's standing instruction,
  2026-11-13; confirmed).

Tested twice: `packages/api/src/__tests__/print-device.test.ts` drives
the browser's worker as its main thread does and compares it with the
server's print worker (`renderCoursePagesInWorker`: `worker_threads`,
resvg) on the fixture job (`print/__tests__/print-job-fixture.ts`: a course
sheet with copies, a map exchange's two part sheets, the all-controls and
a setter sheet, a rotated window, a PNG and two SVGs) — equal bytes, both
`deterministic` — and on the same job with a patch that hides, moves and
adds an object (`fixturePatchedPrintJob`, G14); and `e2e/course-maps.spec.ts` compares the PDF the app
downloads in Chromium with `maps.pdf` of the same
query object for object — every indirect object but `Info`, the
cross-reference and the object streams (the date and `/ID`). The E2E runs
the Vite **dev server** (`playwright.config.ts`): an unbundled module
worker with the pre-bundled PDF library, not the production chunk. The
production chunk is composed end to end by the preview-build smoke
(G29; "Offline", last paragraph).

**Delivery** (05 §5.11 phase 2 "lazy-loaded and service-worker cached").
The worker is its own chunk (`assets/print-worker-entry-<hash>.js`), out
of the precache (`globIgnores`) and kept by a `CacheFirst` runtime route
(`print-worker`, `vite.config.ts`) after the first export, so devices
that never print do not download it (the `map-fonts` precedent); storing
an event for offline (below) starts the worker, which puts it there. The client is a separate chunk: 3.3 kB (1.6 kB gzip) at G16, 4.2 kB
(1.9 kB gzip) since G17, beside the store step's 4.8 kB (2.2 kB gzip).
Sizes at G16 (`pnpm --filter @oxygen/web build`, 07 §15): the worker
1 128 kB raw, 409 kB gzip; the faces 390 kB, shared with the viewer. The
dev server pre-bundles the PDF library (`optimizeDeps.include`): its
scanner does not follow `new Worker(new URL(…))`, and discovering it on
the first export would reload the page.

**Offline: the job kept on the device** (G17; 05 §5.11 phase 2 "print
the maps in the forest when the venue has no network"). A device that
stored an event's print jobs composes its map exports with no network,
from the stored job, and says when it was stored.

*Storing* (`prepareOfflinePrint(nameId, { auto })`,
`print/offline-prepare.ts`). Run by **Make maps available offline** —
Export ▾'s `editor-export-offline`, the Courses page's export menu
(`course-export-offline`) and the sync panel's Maps block
(`offline-maps-store`, `map-storage.md` §7.1) — and, silently, when
Layout mode opens. One run per event per tab: a second caller joins it,
except an explicit action that finds the silent run in flight, which
waits for it and then makes its own (with step 1, unthrottled);
`deviceLimit` 0 stores nothing (the step answers `unsupported`: this
device cannot compose). In order:

1. Explicit action with `courses.edit` only: the sheets are ensured as
   *All courses* and *All controls* do (`layout.autoSheets {}`, then
   `{ allControls: true }`, best effort as in §8.7), so the stored jobs
   print what an export would.
2. **The stored set** (`offlineMapQueries`, `lib/editor/export-menu.ts`):
   every `maps.pdf` query Export ▾ and the Courses page can issue for
   the event (the user's answer, 2026-11-14): `exportEntries`
   (`course-layout.md` §7) run over each course — a root with its
   variants and their runners from `course.variantList` — each class and
   each sheet of `courseMap.list`; the map entries that are not disabled,
   deduplicated by normalised query. So *This sheet*, *This course*, each
   variant, *All variations*, *One map per runner*, each class's entry
   (*Class <name>*, K14), *All
   courses*, *All controls* and *Setter maps* all compose offline, and
   the set cannot drift from the menu.
3. Each query's job (`GET print-job<query>`, four at a time). A 2xx job
   is stored; an HTTP error (e.g. 400 "No requested maps found" for an
   event without setter sheets) is listed in the manifest's `skipped`; a
   failure without a response — here or in steps 4–6 (the document
   `offline`, a face or a `print.png` request) — ends the run
   (`complete: false`).
4. The document: `loadMapDocument(hash, { eventId })`, kept in
   `map-documents` (`map-storage.md` §7.1 "App-code copy").
5. The faces: `loadMapFonts()`, and their files added to `map-fonts`.
6. The graphics: those of the jobs' resolved sheets, so a map with its
   own layout stores what its layout draws (§8.5 "Graphics", K4b; no
   change in the store), and a shared page object's image is among them
   too (K5a, K5b: it is an entry of the sheet's objects, so the store
   needed no change for it either). A PNG's `print.png` once per graphic
   and box its jobs ask (M2: the job's `graphics[].box`, so the event's
   quality only, user 2026-12-15 Q9; without a box, as stored); at Draft
   and High it is asked as `print.png?[w=&h=&]quality=` and kept with its
   content type, and after a JPEG answer its alpha `…alpha=1` too (a 204
   kept as empty bytes, read as opaque; M3). The unboxed copy is stored
   only where a job asks it (Original): Layout mode offline reads any
   stored copy (user 2026-12-16, `map-rendering.md` §5.2). The box-learning chunks never put two jobs that box one
   PNG differently together. An SVG's
   box depends on the composed page (§8.5 "A PNG's pixel box is in the job, an SVG's is not"), so
   the boxes are **learned by composing once**: the distinct sheets that
   draw an SVG graphic (a sheet without its `copies`, the same sheet
   under several queries once) are composed in jobs of at most
   `deviceLimit` A4-equivalents through the export queue, and every
   `print.png?w=&h=` the worker asks is stored. The PDF is dropped. A
   `print.png` the server answers with an HTTP error is listed in
   `skipped` (its request as the `query`) and leaves the run partial, so
   the panel never says *stored* for a PDF that would print without a
   logo.
   Composing, or `warmPrintWorker()` where nothing needs it, starts the
   print worker, so on a page the service worker controls its chunk is in
   `print-worker` (Delivery, above).
7. The manifest, last — written whenever a job was stored, also when the
   run ends early, so the stored jobs are always under one. Any other
   failure (Cache Storage refuses a write, the lists or the document are
   refused) is an `OfflinePrepareError` after that manifest: the callers
   show *The maps could not be stored on this device*, the cause goes to
   the console.

The silent run (Layout mode) starts `LAYOUT_OFFLINE_DELAY_MS` (5 s)
after the mode opens, cancelled if it closes first; it creates no sheet,
runs only online, and only when the event's manifest is older than
`OFFLINE_PRINT_REFRESH_MS` (30 min), absent or partial; it reports
nothing but the sync panel's line (a surface shows the progress only of
a run it started). A job the server answers in another
version is skipped like an HTTP error. A run the network cut short
(`complete: false`) keeps what earlier runs stored. The explicit action
says *Maps stored on this device: {{count}} exports, {{time}}* in the same
notice as an offline export.

*Store* (`print/offline-store.ts`; Cache Storage `offline-print`,
written by app code only — no service-worker route, so it works on a
page no service worker controls, which includes the dev server):

| Key (same origin) | Body |
|---|---|
| `/api/maps/<nameId>/print-job?<query>` — the query normalised (`normaliseQuery`: parameters sorted by name, then value) | the job as served (JSON), header `x-oxygen-stored-at` (ISO time) |
| `/api/maps/<nameId>/graphics/<id>/print.png[?w=&h=[&crop=]]` | the PNG as served |
| `/offline-print/<nameId>` | the manifest `{ storedAt, documentHash, jobVersion, queries, skipped, complete }` |

A run replaces the event's entries and deletes those outside its new
set; the five events stored most recently are kept
(`OFFLINE_PRINT_EVENTS`), an older event's entries are deleted. No
IndexedDB copy (07 §9.1).

*Exporting* (Path, above, gains):

- **2a.** The `print-job` request rejects (no response: no network, the
  box gone) → the stored job of the event and normalised query; none →
  `OfflinePrintError("notStored")`. An HTTP answer is never replaced by
  a stored job: a 4xx / 5xx stays the export's error.
- **2b.** A stored job composes as in steps 3–4, with the stored
  `print.png` answers (a miss is answered `error`: the writer's
  `IMAGE_MISSING` / `SVG_RASTER`, §8.5) and the document through
  `loadMapDocument` (memory, then `map-documents`). Another version
  (`notStored`), a job above the limit (`tooLarge`: export per course)
  or any failure (`failed`) is an `OfflinePrintError` — no `maps.pdf`
  request is made, the network has just failed. `deviceLimit` 0 with
  the network gone is `unsupported`. A stored job carrying `flatten`
  (none is stored; the device checks) is `needsServer` (M4).
- **2c.** Online, for an event that has a manifest, the job and every
  `print.png` an export fetches are written through, so the store follows
  the event between runs; the manifest's time is unchanged.

The result carries the job's `storedAt`. Export ▾ shows it as
`editor-export-notice` and the Courses page as `course-maps-notice`:
"Printed offline from the maps stored on {{time}}" (the date and time in
the user's language). `OfflinePrintError` codes are translated by the
caller; the client stays free of i18n. The export's `layout.autoSheets`
step is skipped on a network failure (`ensureSheetsBestEffort`, as for a
box's `CLOUD_UNREACHABLE`, §8.7), so the ensuring entries print offline.

What is printed offline is the event **as stored**: a sheet, template or
course edited since prints as it was; the notice's time says how old.
The same holds for a shared page object and for the maps it is drawn with
(K6a, K6b): an edit, a share, an unshare or a scope change does not store
the jobs again; the next silent run does (Layout mode opening with a copy
over its age limit), or the explicit action.
Identity (above) is unchanged: the stored job is the server's job, with
its patch inline (§8.5, G14), composed by the same worker with the same
faces, document and `print.png` bytes.

In the dev-server E2E (`course-maps.spec.ts`, no service worker) the
module worker cannot be restarted offline, so the test exports within
`PRINT_WORKER_IDLE_MS` of the store. In a production build the chunk and
the faces come from the service worker's `print-worker` and `map-fonts`
caches after a reload, and the document from `map-documents`.

**The preview-build smoke** (G29; `e2e/offline-print.preview.spec.ts`,
project `preview`: `vite build` + `vite preview` on :4400 with the
service worker registered, `docs/dev/e2e-sharding.md` "The preview stack").
On the production bundle it checks what the dev server cannot reach:

1. The service worker installs on the first load, and the next load is
   controlled (`registerType: "prompt"` claims no client).
2. `globIgnores`: the precache holds the bundle and no
   `print-worker-entry-<hash>.js`; `print-worker` is empty.
3. *Make maps available offline* (the Courses page) puts the built chunk
   in `print-worker`, the three faces in `map-fonts`, the document in
   `map-documents`, and the course's job and the manifest in
   `offline-print`.
4. A reload drops everything held in memory. Then
   `context.setOffline(true)`: a `.ttf` the service worker has not
   cached is refused, so the offline state reaches the service worker.
5. The course's export downloads, composed from the stored job by the
   built worker. That worker is the IIFE chunk, constructed with
   `{ type: "module" }` (Delivery, above), started with no network: its
   chunk is asked offline and answered by the service worker
   (`response.fromServiceWorker()`). The reloaded page reads the faces
   and the document while it loads, still online, and keeps them in
   memory for the export. They too are answered by the service worker,
   and since the reload it has fetched none of them, nor the chunk, from
   the network (its own requests, `request.serviceWorker()`): they come
   from its caches. The one face it does try the network for is the
   uncached probe's. The same detection sees it fetch the chunk and the
   faces while storing, so it is not blind.
6. The notice shows the manifest's time, no `maps.pdf` is asked, and the
   PDF equals `maps.pdf` of the same query object for object.

With the `print-worker` cache deleted before going offline, the export
does not download. So the chunk comes from that cache, not from the
browser's HTTP cache. Checked by hand at G29; not part of the suite.

The smoke does not cover:
- offline navigation (the `navigateFallback` shell);
- the update prompt;
- graphics (`print.png`), which the dev-server E2E stores.

(The `trpc-api` and `api-misc` routes it did not cover either were removed
in review package 9, SYNC-16; `e2e/outage.preview.spec.ts` checks that no
tRPC answer is cached.)

### 8.7 On a venue box (G18)

Slice G answer 4: a venue box that checked the event out prints from its
own copy, so printing works with the uplink down. `maps.pdf`,
`print-job`, `graphics/:id`, `graphics/:id/print.png` and
`descriptions.pdf` need no change for it: every row they read — the
pinned document and its patch (G14; `map-patches.md` §3.4, carried with
its exact token), controls, courses, classes, runners, templates, sheets,
course objects and graphics — is on the box after a checkout
(`map-storage.md` §7.2: the layout rows verbatim with their exact tokens,
the event's graphics and the club graphics its layout rows draw under the
cloud's ids), and none of them calls the cloud or writes. With equal
writer options (`deterministic`) the box's `maps.pdf` and description
sheets are byte-equal to the cloud's, its `print-job` equal and every
`print.png` equal (`venue-print.test.ts`); the event's local id on the box
differs and appears in none of them. A flattened page (M4, §6.3) is equal
only when the box's image carries the cloud's poppler and libvips (the
same image release). That holds for a map with its own
layout as well (K4b): the row arrives flat with its `layout`, and a club
graphic only that layout draws is among the graphics that travel. And
for shared page objects (K5b): the `page_objects` rows arrive verbatim
with their exact tokens, the box draws them by the same rule (§5), and a
club graphic only a shared image draws travels too.

What the box prints is its copy, which follows the cloud's (row G19,
`map-storage.md` §7.2 "Following the cloud during a lease"): a sheet or
template edited on the cloud during the lease reaches the box at the
next settings refresh, and one written from the box (those writes are
forwarded to the cloud, `system/offline-architecture.md` "Non-critical data")
reaches it before the forwarded write's reply, so an editor on the box
reads its own write and its token. Layout can be edited on the box while
the cloud answers. An export's sheet-ensuring step
(`layout.autoSheets`, `course-layout.md` §7) is such a write: on a box
whose cloud is unreachable the web skips it (the forwarder's
`CLOUD_UNREACHABLE` refusal) and downloads from the copy, so a course
with a sheet prints; a course without one answers "No requested maps
found", as on the cloud before the step existed.

A device that composes (§8.6) reads the job and `print.png` through
`venueAwareFetch`, so on a venue session they come from the box's copy
too, and the device's PDF equals the box's `maps.pdf`. Since G17 the
document comes from the box as well (`venueAwareFetch`, `map-storage.md`
§7.1), so a cloud-served PWA on a venue session composes on the device
with the uplink down; if the device cannot read the document, it falls
back to the box's `maps.pdf`.

### 8.8 A picture of a sheet (`render.png`)

`GET /api/maps/:nameId/render.png?sheet=&variant=&region=x,y,width,height&dpi=`
answers one printed map, or a rectangle of its paper, as a PNG
(`courses.view`, no kiosk key; `Cache-Control: no-store`; the resolution in
`X-Render-Dpi`). The MCP tool `oxygen_render` answers the same bytes
([system/mcp.md](system/mcp.md) §4.6). `sheet` is the map's `seq`;
`variant` is needed for a course with variations and refused otherwise;
`region` is in millimetres from the paper's top left, cut at its edge.

**How.** `renderSheetPicture` (`course-maps/render-picture.ts`) builds the
print job of that one page (`buildPrintJob` with `pick`), composes it in the
print worker in `rgb` at Draft, and rasterises the box with `pdftocairo` in a
child process, through the TIFF of "Flatten transparency" (§6.3). The one-page
PDF is vector map data and never leaves the server.

**Limits.**

| | |
|---|---|
| Resolution | 150 dpi by default; at most 150 for a whole sheet and 300 for a region; `MCP_RENDER_MAX_DPI` lowers both, `0` turns pictures off (`404`) |
| Size | At most 2,000 px on the long side: the dpi is lowered to fit (A3 comes at 120) |
| Bytes | At most 1.5 MB: a larger picture gets a palette of 256 colours, then steps of 0.8 in size |

A picture over a limit comes smaller, and the tool's `notes` say why. Refused
(`400`) are a dpi under 25, a region with a side under 5 mm or that starts
outside the paper, and an unknown map or variant. An `MCP_RENDER_MAX_DPI` that
is no number counts as `0`, because it says what may leave the instance. Measured on the demo map: A4 at 150 dpi is 1.4 MB and takes
2.2 s with a cold worker, 0.8 s for a region at 300 dpi after it.

**The queue.** A picture takes a gate of its own first (one at a time, four
waiting), then `printGate` and the render permit as `maps.pdf` does, so a
print never waits for more than the one picture being drawn. The job is built
inside that gate as well, so a picture that is turned away has read nothing.
Beyond the four, after 20 s of waiting, and when its page takes more than 30 s
to compose, a picture answers `429` with `Retry-After`. One that gave up while
it waited is not drawn; one that gave up while it was composed is finished by
the worker without its caller, because terminating the worker would throw the
prepared map away, and the next try finds it ready. A caller that disconnects
is not noticed: its picture is drawn. The raster runs outside the print
gate, with 30 s of its own.

A bad request, an event without a map and a map that cannot be printed
(`CourseStackError`) are a `400` with the reason; a fault is a `500` without
detail, logged.

Tests: `render-limits.test.ts` (sizes, query), `render-queue.test.ts`,
`render-picture.test.ts` (poppler, the byte limit),
`integration/render-picture.test.ts` (route and tool against a database), and
the built stack in `e2e/course-maps.spec.ts`.

## 9. Tests and CI

### 9.1 Tests

| Test | Covers |
|---|---|
| `packages/api/src/__tests__/integration/course-map-layout.test.ts` (K4a) | §5 "The read rule" through the print job (`buildPrintJob`, compared as JSON): a course sheet with template furniture (an image among it), own objects, overrides and template sizes of its own, the all-controls sheet, a setter map with names and a class's print are the same job before and after the row is made flat, by a direct write and by `saveLayout`; a flat row follows no template edit and prints without a template; a class's scale does not reach a flat course sheet; K4b (§8.5 "Graphics"): a flat row's job lists and loads (bytes equal) the graphic only its layout draws and not the one only its earlier `objects` draw, which a legacy row's job lists before and after |
| `packages/api/src/__tests__/integration/course-maps.test.ts` "maps.pdf through the composer", "course map REST rendering" | §8.1–§8.3: `maps.pdf` through the composer and the REST route |
| `packages/api/src/__tests__/integration/course-maps.test.ts` "a readout-path request is answered…" | 150 extra pages in one print while `race.recentActivity` is polled every 10 ms: every probe is answered within 500 ms and more than three were answered before the PDF finished; the PDF has all pages. A smoke test of the route wiring — the event-loop bound itself is `print-worker.test.ts`'s |
| `packages/api/src/__tests__/integration/course-print.test.ts` | §7.5's row, plus `qpdf --check` of both colour modes; the worker's bytes equal the in-process bytes (`deterministic: true`) and `onPage` fires once per sheet |
| `packages/api/src/__tests__/integration/print-patch.test.ts` (G14) | §8.2 (G14): the event patch in `maps.pdf` |
| `packages/api/src/__tests__/svg-window.test.ts` (SVG sharpness fix, 2026-11-19) | §6.3: SVG graphics rasterised over a window (SVG sharpness fix) |
| `packages/shared/src/render/__tests__/image-window.test.ts` | `unionWindow` (rounded out to 1/1024, uncropped = whole), `cropInWindow`, `windowParam` |
| `packages/api/src/__tests__/print-worker.test.ts` | the worker on `e2e/test.ocd`: bytes equal in-process; with a patch (G14): equal to the in-process bytes over the patched document and unlike the unpatched ones, the blob read once per hash + version and again for a new version (which shows), a disabled patch the unpatched bytes; a `raster` request equals the in-process `rasteriseSvgGraphic` at the exact box (G15); the blob read and sent once per worker; `page` order; an error keeps the worker usable; `CourseStackError` re-created (a document with palette ids stripped); a reset rejects the request in flight and the next call recovers; the main thread's event-loop delay stays under 25 ms (or half a page) during a 10-page A3 print; `PRINT_WORKERS` parsing |
| `packages/api/src/__tests__/integration/print-job.test.ts` (G15) | §8.5: the job's shape (version, document hash and rotation, sheets in print order, graphics ascending with the image course object's and without another event's, `cmyk`, `info`, file name), JSON-safe, `no-store`; `buildPrintJob`'s in-memory job holds no `undefined`, non-finite number, `Map`, `Date` or typed array and equals its JSON round trip and the route's body; composed over HTTP through `renderPrintJob` (document from `/api/map-documents/:hash`, graphics from `print.png`, the bundled faces) it equals `maps.pdf`'s bytes (both `deterministic`) for every sheet, one sheet, `allControls`, `classes`, `copies=runners&spare=1`, and on a butterfly root `courses`, `variants` and `allVariations` (labels `Long AB` / `Long BA`, `_Long_A4_AB_BA.pdf`), the SVG fetched at `svgRasterBox`'s box and only the foreign graphic `IMAGE_MISSING`; the caps and selection 400s word for word `maps.pdf`'s (201 sheets, `spare=501`, `spare` alone, two selections, unknown map, `copies=all`); no pin 400, unknown event 404; `print.png`: SVG = `rasteriseSvgGraphic` at w × h, PNG as stored without a box or at one at least its size, the `w`/`h` 400s, `crop` = `rasteriseSvgGraphic` over that window (unlike the whole raster) and its 400s, a PNG ignoring it, club graphic 200, another event's / unknown 404, bad id 400; 401 / 403 / 200 under `AUTH_MODE=proxy` on the job and `print.png` |
| `packages/api/src/__tests__/course-map-graphics.test.ts` (G15 part) | §6.3 (G15): `parseRasterBox`, `sheetGraphicIds`; regression for `docs/bugfixes/course-object-image-print.md`; K4b: over `sheetForMapRow` a legacy row needs its template's and its own objects' graphics, the same row with a layout of its own only what the layout draws |
| `packages/api/src/__tests__/integration/page-objects.test.ts` (K5a) | §5 "Shared page objects" through the print job and the editor's read: below a map's own objects by `z` then id, above a legacy row's template objects, on a flat row with the layout's objects alone; All controls and the event's setter maps by their flags, never a class's map or a setter map of one course, same paper only; a shared image's graphic in `job.graphics`; the job unchanged once the rows are gone; `courseMap.resolveSheet`'s `page`, `document` and `sharedObjects`, none for a class's own map; `courseMap.list`'s document and an off-page shared object K5b: an export that began before a share committed (`exportEventSnapshot`, `exportMapRows`) has the object in the map and no row; a venue-role node without a forwarder runs the writes itself. K6a: a print job built while a share or an unshare commits draws the object once; `page-objects-read.test.ts`: the same for `courseMap.list` and `courseMap.resolveSheet`. |
| `packages/api/src/__tests__/integration/venue-print.test.ts` (G18) | §8.7 (G14); K4b: with the all-controls map a flat row whose layout draws a club graphic nothing else names K5b: with three shared page objects, one an image of a club graphic nothing else draws: the box's rows equal the cloud's and every print is byte-equal. |
| `e2e/course-maps.spec.ts` "export on a venue box whose cloud is unreachable" (G18) | §8.7 |
| `packages/shared/src/print/__tests__/course-pages.test.ts` (CRS-010) | a hiding attached image without bytes (PNG, and SVG without a rasteriser) throws `PrintGraphicMissingError` naming the control; the same image without hide flags, a page logo and a free image with the flags still warn |
| `packages/api/src/__tests__/integration/descriptions-pdf.test.ts` (CRS-009) | a forked class: one block per variant (`H21 AB` 3, `H21 BA` 3 from 3 + 1 runners and 2 vacancies; rows differ), `courses=<root>` the per-variant sum, `courses=<child>` one block on the parent's class, a withdrawn runner not counted, a plain class unchanged, page labels per variant |
| `packages/shared/src/course/__tests__/derive.test.ts` (CRS-024) | an unplaced control takes its number (1, 2, 4, 5), the second part's first number counts it, a `numberHidden` visit keeps its number |
| `packages/api/src/__tests__/integration/course-map-layout.test.ts` "moved numbers of the all-controls map" (K12), `setter-maps.test.ts` "moved numbers (K12, §8)…" | §5.1 `viewOptions.labelOffsets` through the print job: the entries of the drawn sites by site id, no key without one (the job is then the one from before, compared as JSON), a course sheet never; `maps.pdf?setter=1` draws something else once a number is moved (every stream but the metadata, hashed) |
| `packages/shared/src/print/__tests__/print-job.test.ts` "reads the document once per hash and refuses another job version" (K12 part), `packages/web/src/print/__tests__/client.test.ts` "composes the version the shared pipeline writes" | §8.5 "Moved numbers and the version": the version is 12 on both sides (M2) and a version-11 and version-10 job are refused |
| `packages/shared/src/print/__tests__/raster-box.test.ts`, `packages/api/src/__tests__/course-map-graphics.test.ts` "printPng", integration `print-job.test.ts` "export quality", `print-device.test.ts` "every export quality", web `offline-prepare.test.ts` M2, `e2e/course-maps.spec.ts` (M2) | §6.3 "Export quality": the box from one placement, Draft half of High, under the cap / Original / unknown size none, the crop counted, the largest of two sizes over printed sheets only, a course image × `frame.width / window.width`; `parsePrintQuality`; `printPng` exact size and alpha, the stored bytes at no box or one at least the size, equal bytes twice; the job's quality and box at each quality, `maps.pdf` equal to the job composed over HTTP at each quality with Draft < High < Original in size, `print.png` resampling, a failed resample left out (`IMAGE_MISSING`) on both sides alike, the `quality` 400 on both routes; the device's PDF the server's at each quality; offline a boxed PNG stored at its box and as stored, two boxes or two qualities never in one learning chunk; E2E a 1200 × 600 PNG at 1200 dpi asked as `print.png?w=600&h=300`, embedded 600 × 300 and 1200 × 600 under `quality=original` |
| integration `print-job.test.ts` "the event's stored quality", "the column refuses", "the write takes courses.edit", `lease.test.ts` "refreshes cloud-owned settings"; `event-settings-ownership.test.ts`, `map-refresh.test.ts` (M2b) | §6.3 "Export quality" (M2b): High by default, a viewer reads it and is refused the write, a kiosk key neither, a box's refresh copies it, `course.setPrintQuality` read back by `course.getPrintQuality`, a job and `maps.pdf` without the query at the stored quality (`maps.pdf` equal to an explicit Draft), a query wins, an unknown value refused by the input and by the column's CHECK; the writer cloud-owned and forwarded |
| `packages/shared/src/print/__tests__/print-job.test.ts` (G15, G14) | `renderPrintJob` equals `renderCoursePages` for the same inputs (copies, a PNG and an SVG; the PNG fetched once without a box — at the job's box when it has one, M2 —, the SVG once per box by id, at the Draft density under Draft; a cropped SVG asked with its window); a JSON round trip gives equal bytes; an unfetchable graphic gives `SVG_RASTER` / `IMAGE_MISSING` and a PDF; the document read once per hash; version 1 refused; with a patch (G14): `renderCoursePages`' bytes over the patched prepared document and not the unpatched ones, a JSON round trip equal, a disabled patch the unpatched bytes, a skipped op a `PATCH_ISSUE` warning and still a PDF |
| `packages/shared/src/print/__tests__/prepared-document.test.ts` (G13, G14) | §8.2 (G13, G14): the prepared document cache, with and without a patch |
| `e2e/course-maps.spec.ts` "export a course that has no template yet" (G15, G14 part) | §8.5 (G14, G15): the print job of a course with no template yet |
| `e2e/course-maps.spec.ts` "export a course that has no template yet" (G16 part), "the server prints when the device cannot" | §8.6 (G29) |
| `packages/api/src/__tests__/print-device.test.ts` (G16, G14) | §8.6 (G14): the browser and server compose equal bytes |
| `packages/web/src/print/__tests__/worker.test.ts` (G16, G14) | §8.6 (G14): the web print worker |
| `packages/web/src/print/__tests__/client.test.ts`, `capability.test.ts`, `imports.test.ts` (G16) | §8.6 (G16): the device path, capability and imports |
| `shared/src/print/__tests__/write-page.test.ts` "M3", `print-job.test.ts` "M3"; `api/src/__tests__/course-map-graphics.test.ts` "printImage / printAlpha", `print-device.test.ts` "encoding by content", `print-size.test.ts`; integration `print-job.test.ts` "encoding by content"; web `offline-prepare.test.ts` "M3", `client.test.ts`; `e2e/course-maps.spec.ts` (M3) | §6.3 "Encoding by content", §8.5 version 13 and `print.png`'s `quality`/`alpha`, §8.6: the writer's `/DCTDecode` and lossless `/SMask` (samples equal the alpha), dedupe by JPEG and alpha, a bad alpha left out; the rule (photo → JPEG, flat / transparent flat / under 0.25 MP → PNG, Draft smaller, alpha exact, colour of half-transparent pixels kept, equal bytes twice); the host asks the alpha after a JPEG only, empty = opaque; device = server bytes at each quality with a photo; the route's content types, 204, 400s; `maps.pdf` = composed over HTTP; the store keys and content type; a painted A4 artwork at High under half of Original and within 2 % as rasters; E2E a 900 × 600 photo exported as JPEG with `/SMask` at High, none at Original |
| `shared/src/print/__tests__/flatten-transparency.test.ts`, `print-job.test.ts` "flatten"; `api/src/__tests__/flatten-transparency.test.ts`, `print-flatten-transparency.test.ts`, `print-worker.test.ts` "flatten", `print-device.test.ts` "M4"; integration `print-job.test.ts` "flatten transparency", `venue-print.test.ts`; web `client.test.ts` "M4"; `e2e/course-maps.spec.ts` (M4) | §6.3 "Flatten transparency", §8.5 version 14, §8.6 step 0: which pages qualify (blend, opacity, own alpha, a later transparent pass; a quarter exactly is not large; map images × `scaleRatio²` capped at the frame; no bytes never); the pixel size and the 70 MP cap; the flat page's structure (one `/DCTDecode /DeviceRGB`, no `/SMask`, fonts, `/Group`; TrimBox, label, outline, copies); plain pages and flatten off keep their bytes; a page that cannot be flattened fails naming it; poppler's JPEG exact size and settings, missing binary, timeout; worker = in-process; flattened page within 3 % (16 levels) and 0.1 % (64 levels) of the vector raster, `cmyk` flat = `rgb` flat, `qpdf --check`; the job's `flatten` and v14, the 400 on both routes, `maps.pdf` = the job composed over HTTP with poppler, refused without it; the box takes `flatten=1` as the cloud does (no page of its fixture qualifies, so it is the unflagged file; flattening itself is checked in `print-job.test.ts`); the device hands a flatten export to `maps.pdf`, offline `needsServer`; E2E a whole-sheet Multiply photo flattened to one page-size JPEG |
| `packages/web/src/print/__tests__/client.test.ts` "offline" (G17), `offline-store.test.ts`, `offline-prepare.test.ts`; `lib/editor/__tests__/export-menu.test.ts`; `lib/__tests__/trpc-links.test.ts` | §8.6 "Offline" |
| `e2e/course-maps.spec.ts` "offline print: the job kept on the device" (G17) | §8.6 "Offline" |
| `e2e/offline-print.preview.spec.ts` "store, reload, go offline, export…" (G29; project `preview`, `docs/dev/e2e-sharding.md` "The preview stack") | §8.6 "Delivery" |
| `packages/shared/src/print/__tests__/print-job.test.ts` "the fixture job" (G16), `src/__tests__/collate.test.ts` | §8.5, §8.6 (G16): the fixture job and collation |
| `packages/api/src/__tests__/worker-bootstrap.test.ts` | the shared bootstrap: `.js` imported as is, `.ts` through tsx |
| `packages/api/src/render/__tests__/pdf-golden.test.ts` | the PDF golden tier, §9.2, and `qpdf --check` on every file it writes; `boxDown`; the swatch read-back |
| `packages/api/src/__tests__/integration/descriptions-pdf.test.ts` (F11) | §6.4 |
| `packages/api/src/__tests__/descriptions-pdf.test.ts` (F11) | `buildDescriptionsPdf` yields between pages: 40 pages with the event loop's longest wait under 250 ms (the whole build without the yield); more than 200 pages refused before a page is drawn |
| `e2e/course-editor-layout.spec.ts` "F11: description sheets" (`chromium`) | §6.4 (F11): the description sheets dialog and its PDF |
| `e2e/courses.spec.ts` "Export → Description sheets…" (`chromium`) | the Courses page's export menu opens the same dialog; `fill` → `itest_descriptions.pdf`, one page per checked class |
| `packages/api/src/__tests__/integration/variant-pages.test.ts` (F8) | §4.6 on a butterfly (AB / BA) with a class of three runners and a plain course: `?courses=<root>` two pages in key order labelled `Long AB` / `Long BA`, the course id the root's and the runners' course the child's, `{variant}`, `{course}`, the block header and its numbering the variant's, one shared window; `?courses=<variant>` one page (`_Long_BA.pdf`, `Info /Title`) and no new sheet; `?variants=` in key order; `?classes=` per variant with the class in the header (also what replaced `resolveSheet { classSeq }`'s case, K14); `?allVariations=` one page — three structures, no tint, codes, the block once per control without numbers, `_Long_AB_BA.pdf`; F15: a second root with an equal fork — `viewOptions.labels` 1, 2, 2, 3, `labelMode` still `code`, the block rows 1, 2, 2, 3, no tint, no `allVariations`; an unequal fork has neither labels nor row numbers; `copies=runners&spare=1` → AB × 3, BA × 2 sharing `/Contents`, `qpdf --check`; a class's and a plain course's stacks; the unfiltered export; `autoSheets` makes no sheet for a variant and returns the root's; `courseMap.resolveSheet { variantKey }` (block, `{variant}`, the shared window, a key without a variant, a plain course) and `courseMap.list`'s per-variant validation; the 400s (unknown key, a non-root, a bare `variants`, two selections, `copies` ≠ runners, `spare` alone or negative, `copies` without a course selection) |
| `packages/shared/src/print/__tests__/alpha-pdf.test.ts` (J1) | §3.9 |
| `packages/shared/src/print/__tests__/writer.test.ts` "copies a page", `compose.test.ts` "the all-variations page" (F8) | `copyPage`: three pages on one content stream and one resources dictionary, the trim box, the label repeated, one outline item, the bytes about one page's; the all-variations input composes with the plain colour table (no `course-tint:` row) and more course passes than the spine alone; F15: `viewOptions.labels` draws the numbers the sequence would, the colour table unchanged |
| `e2e/course-editor.spec.ts` "F7: variations and loops" (F8 part) | §4.6 (F8): Export with variants, *All variations*, *One map per runner* |
| `e2e/courses.spec.ts` "a course with variations lists its variants…" (F8 part) | §4.6; `course-layout.md` §7 (F8): the variant row export actions |
| `e2e/course-maps.spec.ts` (`chromium`) | §7 |

### 9.2 The PDF golden tier

05 §7 tier 3, the third backend of `map-rendering.md` §6.2: every golden
scene (`render.goldenSceneNames`: the contract fixtures, the pilot scene,
the library and course scenes) and every page scene (§7.5), written by
the print backend and rasterised by poppler, against the reference
raster. `packages/api/src/render/pdf-golden.ts`:

- **Scene pages.** One page the size of the scene's golden frame
  (`goldenFrame(stream).bounds`), the stream at 1:1 under
  `layerMatrix({ scaleRatio: 1, atPt: −frame origin })`, the colours as a
  stack from the scene's hex through `rgbToCmykNaive` (exact for the
  library and course scenes, whose hex is `cmykToHex` of their stack).
  **Page scenes** go through `composePage` → `writePage` exactly as the
  route does.
- **Rasteriser: `pdftocairo`** (poppler-utils), at the oracle's own
  supersample (4× scenes, 2× pages) and box-filtered down, so both sides
  of the comparison average the same sub-pixel grid. `pdftoppm` (Splash)
  was measured first and rejected: it snaps fills and hairlines to the
  pixel grid and puts 0.4–5 % of the pixels of geometry-exact scenes
  beyond the tolerance even supersampled (`lib-hatch` 2.4 %,
  `lib-borders` 2.1 %, `text-with-halo` 5.1 % at 4×); Cairo matches the
  oracle to ≤ 0.036 % on every scene without embedded text.
- **`rgb`** against the committed golden (`e2e/__golden__/map-gl/`) at
  `diffImages(…, 16)` and **≤ 0.5 %** differing pixels. A scene with
  text passes is written twice: with **text as glyph outlines**
  (`text: "outline"`), held to 0.5 % — glyphs are placed by one `Tm`
  each in both modes, so this run proves the text geometry — and with
  **embedded fonts**, held to a provisional **≤ 2.5 %** (user decision
  2026-10-24; tightened once CI's poppler is measured): the rasteriser draws an
  embedded font through FreeType's glyph renderer, not the outlines the
  oracle fills, the same situation as the WebGL2 MSDF text tier
  (`map-rendering.md` §6.2).
- **`cmyk`** against the oracle drawn in the **rasteriser's own CMYK →
  RGB conversion** of each stack colour (`rasteriserCmykColours`: one
  swatch per colour, read back), same budgets. Poppler does not convert
  CMYK naively (purple, brown and greens differ by up to ~100 levels per
  channel; even 100 % K comes back as `#231f20`, not `#000000`), so a
  "naive conversion with a looser tolerance" (05 §7)
  would need a tolerance that hides geometry; making the conversion
  explicit keeps the 16-level tolerance.

Measured at introduction (C3, 2026-10-24; poppler 22.02, percent of
pixels beyond 16 levels; scenes not listed are 0.000 % in all columns):

| Scene | `rgb` embedded fonts | `rgb` outlines | `cmyk` embedded fonts |
|---|---|---|---|
| `dashed-bezier-stroke` | 0.036 | — | 0.021 |
| `pilot-scene` | 0.038 | 0.000 | 0.038 |
| `lib-text` | 1.210 | 0.000 | 0.947 |
| `lib-halos` | 0.369 | 0.000 | 0.369 |
| `lib-text-layout` | 1.964 | 0.000 | 1.662 |
| `lib-colour-order` | 0.118 | 0.000 | 0.038 |
| `course-legs` | 0.125 | 0.000 | 0.085 |
| `course-cuts` | 0.098 | 0.000 | 0.092 |
| `course-objects` | 0.037 | 0.000 | 0.034 |
| `course-sprint` | 0.013 | 0.000 | 0.013 |
| `course-all-controls` | 0.478 | 0.000 | 0.398 |
| `page-sprint-a4` | 0.073 | — | 0.062 |
| `page-ring` | 0.057 | — | 0.045 |
| `page-rotated` | 0.027 | — | 0.015 |
| `page-objects-alpha` (J4) | 0.008 | — | 0.003 |
| `page-graphics` (J5) | 0.025 | — | 0.014 |

K12 (2026-12-10): `course-moved-numbers` is `course-all-controls`
without a course and with two numbers at stored offsets, a text scene
held to the same budgets as its sibling (embedded fonts to the text
budget, outlines to 0.5 %); it passes all three columns and was not
measured apart.

J1 (2026-11-18; poppler 24.02): the alpha scenes `alpha-passes`,
`alpha-text` and `blend-multiply` measure 0.000 % in all three columns;
re-measured after J3 halved `alpha-text`'s halo (250 µm): still 0.000 %.
J4 (2026-11-18, poppler 24.02): `page-objects-alpha` at introduction,
with the layered page oracle (§7.5) for its Multiply rectangle.
J5 (2026-11-18, poppler 24.02): `page-graphics` at introduction. With
resvg's default smooth sampling it measured 0.893 % / 0.879 % (every
band edge of the 64 px lucka enlarged 25× differed); poppler draws an
image without `/Interpolate` nearest-neighbour, so the oracle does too
(`image-rendering="optimizeSpeed"`, `map-rendering.md` §5.1).

C11 (2026-10-24) re-measured `rgb` with the layer unit: every ratio
within 0.014 pp of the µm encoding's (largest: `lib-text-layout`
1.964 → 1.978, `course-all-controls` 0.487 → 0.495 against the 2.5 %
text budget), outline runs ≤ 0.002 %; all 57 golden tests and
`qpdf --check` pass. A 10 µm printed unit was rejected on this tier
(`lib-borders` 0.84 %, `lib-hatch` 0.45 %, `hatch-area` 0.22 %:
`map-rendering.md` §5.3 "Units").

Every outline run is 0.000 %: the residual of the embedded-font runs is
the glyph renderer alone, largest on the small text of `lib-text` and
`lib-text-layout`. The page scenes' outline runs are not written (their
text is a few short strings): the page scenes are held to **0.5 %
with embedded fonts**, in both modes — the text tier applies to scenes
only.

The **description sheet** (`descriptions-a4`, F11) is mostly text —
twelve blocks of headers, numbers and codes — so it is held like the
text scenes: embedded fonts to the 2.5 % text budget in both modes, the
`rgb` page written again with text as outlines and held to 0.5 %.
Measured at introduction (2026-11-07, poppler 22.02): `rgb` 0.459 %,
`cmyk` 0.439 %, outlines 0.023 %.

### 9.3 `qpdf --check`

Every file the golden tier writes (both modes) and the composed route
output in the integration test must pass `qpdf --check` (exit 0, "No
syntax or stream encoding errors"). The tests that need `qpdf` or
`pdftocairo` skip when a tool is missing and **fail under CI**
(`process.env.CI`): `.github/workflows/ci.yml` installs `qpdf` and
`poppler-utils` in the unit and integration jobs, and `poppler-utils` in
the E2E shards too since M4 (the API under E2E calls `pdftocairo` for
`maps.pdf?flatten=1`; raster probes stay in the integration tests).

### 9.4 Tools in the production image (S3)

09 §7 S3: the tools go into the production image if they add ≤ 30 MB,
else they stay CI-only. Measured 2026-10-24 with
`docker build --network host --target api` and `docker image inspect`:
1 001 907 361 bytes without, 1 016 377 611 bytes with `qpdf` and
`poppler-utils` in the base stage's `apt-get install` — **+14.5 MB**
(qpdf 11.3.0, poppler 22.12.0; `libcairo2` is already there for
librsvg) — under the rule's threshold. They are nevertheless **CI-only**
(user decision 2026-10-24, a deviation from 09 §7 recorded in the
decision log): nothing in the image calls them — the golden tier and
`qpdf --check` run in vitest on the CI runner, C7's corpus run is a local
script, S2 is manual — and poppler is a parser with a steady CVE stream
that would ship unused. They join the image when a feature that runs in
it (an in-app preflight) calls them; the measurement above stays the
reference for that. `rsvg-convert` (`librsvg2-bin`) and
`fonts-liberation` left the image and CI in E4a with the legacy path
(09 §9 step 5): the composer embeds the bundled Liberation files
(`render/fonts.ts`), so printing needs no system tool or font. The
v0.5.0 image brings its own, so a rollback is unaffected.

**M4 (user 2026-12-16, answer 6: "Server only, add poppler").**
`poppler-utils` is now in the `api` stage (the `cloud` target inherits
it; a venue box builds the same image), because flattening transparency
(§6.3) calls `pdftocairo` at request time. It goes in its own `RUN` after
the `base` stage, so the dependency and build layers stay cached; `qpdf`
stays CI-only. The 2026-10-24 measurement above (+14.5 MB for qpdf and
poppler together, with cairo already present) is the reference; the
`node:24-slim` image now has no cairo of its own, so the addition is
larger (estimated 25–35 MB with libpoppler, cairo, nss, lcms and
openjpeg). Not measured in the build session (no Docker daemon there):
CI's Docker smoke job logs the image's size, and its smoke script
(`packages/api/scripts/image-smoke.mjs`) rasterises one PDF page with
`pdftocairo` as the image's user. Poppler only reads PDFs the writer
itself made, runs as uid 1000 with a per-page timeout, and writes under
`os.tmpdir()` only.

## 10. `getBaseMapInfo`

`getBaseMapInfo(db, eventId)` (`course-maps/map-source.ts`) answers the
base map facts a print and a layout read and returns
`{ scale, meridianTiltDeg, version, document }`. For every event with a
pin (slice E1, `docs/map-storage.md` §4.6) `scale` is the pinned
document header's `mapScale`, `meridianTiltDeg` the report's
`north.meridian.medianTiltDeg` (0 when there is none) and `version` the
document hash — the values the A11 dual write puts into the `map_files`
columns. `document` is `{ hash }`, always (the `pinnedDocumentHash`
gate went with the switch in E3). Without a pin it throws "No base map
uploaded" (`getBaseMapInfoOrNull` → null), and a pin whose
`map_documents` row is missing throws "Pinned map document is missing"
(both 400 on the route); the OCAD fallback is gone. C2, C3 and the
layout procedures read this one function.

Until E4a this section also specified the layout-editor preview,
`GET /api/maps/:nameId/window.png` — the reference raster of the pinned
document (full and ink layers, rotation, a PNG cache, the render gate's
503) that fed `MapLayoutEditor` its map sandwich. Its last caller was
unreachable since E3 (Layout mode draws the page on the GL canvas,
`course-layout.md`), so E4a deleted the route with its raster
(`renderDocumentWindow`, `inkBoundary`, `filterPassStream` in
`render/window-raster.ts`) and the legacy OCAD → SVG branch
(`map-source.ts` `loadBaseMapSvg`); `MapLayoutEditor` itself went in
E4c. The request is a 404 now.

### Tests

| Test | Covers |
|---|---|
| `packages/api/src/__tests__/integration/course-maps.test.ts` "getBaseMapInfo under a pinned document" | every pinned event carries its document hash and the scale / tilt agree across two events of the file; without a pin "No base map uploaded" and `getBaseMapInfoOrNull` → null |
| `packages/shared/src/print/__tests__/prepared-document.test.ts` (the API's `render/__tests__/window-raster.test.ts` until G13) | `objectsNear` (the print's window crop), `prepareDocument`'s cache |

## 11. Corpus numbers

The slice's regression net (09 §8; SLICES C7): every corpus map printed
as one course page through the route's own function, checked, rasterised
and compared with the two references the slice had — the page oracle
(backend parity) and the legacy rsvg page (what changes for the user).
This section is the record of that run. The tool
(`render/print-run.ts`, `scripts/measure-print.mjs`) and its legacy
reference went in E4a with the rsvg page (decision log 2026-11-06); it
is in git history up to v0.5.0. Its sheet and synthetic course live on
as the print worker tests' fixture (`__tests__/helpers/print-sheet.ts`).
The corpus and everything the run wrote stay in `.local/` (AGENTS.md
§12): the PDFs carry the map's `/Measure /GEO`.

### 11.1 The page

`packages/api/src/render/print-run.ts` (`runPrint`, deleted in E4a), no database:

- **Import** with the API's importer (`importMapToDocument`), the
  document prepared as the route prepares a pinned one
  (`prepareDocument`); the meridian tilt from the import analysis, as
  `getBaseMapInfo` reads it (§10).
- **Sheet** (`printSheetFor`): the OCAD print window (`header.printWindow`,
  PrintPar 1026) at its print scale is the frame, on a custom sheet of
  frame + 3 mm margins, **rounded up to whole mm** — a fractional page
  puts the PDF raster and the oracle up to half a pixel apart at every
  edge (sprint's 105.663 × 48.338 mm page measured 11.7 % before the
  rounding). The window grows by less than 1 mm of paper. Without a print
  window (`e2e/test.ocd`): A4 at the map scale, its orientation from the
  object bounds, centred on them. `--paper`, `--print-scale`, `--centre`
  override, through production's `mapWindowForFrame`.
- **Course** (`syntheticCourse`): start, controls 31–34 and finish at
  fixed fractions (≤ 0.3) of the window, deterministic, with IOF
  descriptions; the description block top right when the frame is at
  least 100 × 80 mm. The legacy page gets the matching GeoJSON (start and
  finish points; both pages draw straight legs, the vector page cuts them
  around document features). A course on every page puts the course
  layer, size-aware cuts and the description block on real maps.
- **Print**: `resolveSheet` → `renderCoursePages` (`deterministic`) in
  `rgb` and `cmyk` — the route's bytes. Each mode is written a second time
  with text as glyph outlines (`renderCoursePages({ text: "outline" })`)
  for the comparison only.

### 11.2 Checks and measures

Per mode: `qpdf --check` (§9.3), the PDF page size against the sheet,
bytes, SHA-256, `renderCoursePages` wall time; once: `composePage` time,
document objects in the window (`objectsNear`).

- **(a) Backend parity**: the PDF rasterised by `pdftocairo` at 10 px/mm,
  2× supersampled (§9.2) against the page oracle (`rasterisePage`, same
  density and supersample) — `rgb` in the naive colours, `cmyk` in the
  rasteriser's own CMYK → RGB (`rasteriserCmykColours`), as the golden
  tier does. Three measures: pixels beyond 16 levels (the golden tier's),
  beyond 32 levels, and B9's **unexplained** pixels (`map-rendering.md`
  §6.4: inked on one side, no ink within one pixel on the other, and
  beyond the channel tolerance there) ÷ ink.
- **(b) Legacy page**: the `rgb` page against the legacy page of the same
  `resolveMapLayout` output — `renderBaseMapLayers` (the event-map
  defaults: colour profile `auto`, no overrides, north lines below) →
  `composeMapPageSvg` → `rsvg-convert` → the same rasteriser and grid.
  The legacy page's text is pinned to the bundled Liberation files through
  a generated `FONTCONFIG_FILE` (B9's pinning, for librsvg). Shape:
  unexplained ÷ ink against the PDF raster; colour: pixels beyond 16
  levels against the page oracle drawn in the **legacy RGB** of each
  source colour, over the same ink (legacy ∪ PDF) (B9's recolouring — the PDF matches the oracle within
  (a)), so OCAD's RGB against the stack's CMYK does not swamp it. Page
  sizes must agree (geometry is not a sanctioned difference, §8.4).
- **Per-symbol attribution**: `runParity` (`map-rendering.md` §6.4) on the
  window's bounding box, canonical; the diverging symbols with their codes.
  A composed page cannot be diffed per symbol; this is the base map's part
  of (b).
- **Sanctioned codes** per page (§8.4): `course-symbol-sizes`,
  `start-turned`, `start-finish-clearance`, `size-aware-cuts`,
  `library-symbols`, `stack-order`, `north-lines-below` (on by default for
  an event map) always; `cmyk-colour` on the `cmyk` page;
  `description-font` with the block;
  `rotated-overprint` on a rotated window. `colour-overrides`,
  `library-course-lines` and `image-rgb` cannot occur (no overrides, no
  imported lines, no images).
- **Previous run**: `.local/print/<map>/summary.json` of the last run is
  compared — equal SHA-256 per mode (equal input gives equal bytes, §3.2),
  bytes, time and ratio deltas — and kept as `summary.previous.json`.

### 11.3 The gate

A map passed when the page composed, `qpdf` found no errors, both pages
had the sheet's size, every diverging symbol carries a sanctioned code,
and in both modes **backend parity** holds: unexplained ≤ **0.01 % of
ink** (the same shapes) and ≤ **0.5 %** of the pixels beyond **32
levels** (user decision 2026-10-24). The 16-level ratio and the
text-as-outlines run are reported, not gated. Why two tolerances: the
golden tier's 0.5 % at 16 levels (§9.2) was calibrated on golden and page
scenes with few edges (≤ 0.073 %); on a dense real map Cairo's and
resvg's edge anti-aliasing alone put 17–32 levels between them on
0.5–1.5 % of the pixels — Crop-A 1.43 %, Club-full 0.83 %, Club-full A4
0.66 % when decided (1.42 / 0.83 / 0.65 % on library 2026.10.4) — with **no** shape difference (0–11 unexplained pixels per page)
and at most 0.134 % beyond 32 levels. It is not text: Crop-A written with
glyph outlines is 1.28 %. The golden tier keeps C3's rule. Size and time
are reported against 05 Appendix B, not gated; the legacy measures are
reported for reading with the images.

### 11.4 Invocation

`node scripts/measure-print.mjs <map.ocd>` wrote the pages, rasters,
diffs and `summary.{md,json}` into `.local/print/<map>/`, one map per
invocation. Deleted in E4a with the legacy page it compared against.

### 11.5 Results

Measured 2026-10-24 (dev machine, poppler 22.02 `pdftocairo`, `qpdf`
11.3 and librsvg 2.54 from the images, one map at a time). The **OCAD
window** rows are the C-gate's pages — what the mapper's own print
settings print; the **Appendix B** rows are the pages 05 priced, by
override (`sprint --paper=A3`, `club-full --paper=A4
--print-scale=10000`; user decision 2026-10-24). Times are wall time for
the one page (`composePage`, then `renderCoursePages` per mode, which
composes again and writes); bytes are the deterministic PDFs; every page
of the second complete run was byte-identical to the first in both modes.
The table is the run on library 2026.10.4 (#76: ISOM 704 control numbers
in upper purple, round cliff baselines). Against the run before it, every
page's bytes changed by a few tens of bytes; shapes (unexplained pixels),
the diverging symbols and the gate did not move; Crop-B's numbers, at 2×
overprint scale, moved most (beyond 32 levels 0.031 → 0.072 %, beyond 16
levels 0.494 → 0.537 %); the legacy colour ratio fell by 0.2–0.4 pp on
four pages. Times vary with the machine's load between runs (Club-full's
write 1.3–3.5 s per mode over three runs). The two Club-full rows are
re-runs on importer `ocad-15` (C10, 2026-10-24: north-oriented point
symbols whose objects carry an angle drawn turned, `map-import.md` §3.3):
against C7's run the four rotation symbols left the diverging list and
both pages pass; bytes grew by 2.2 kB (window) and 0.5 kB (A4) — the
turned glyph instances' `cm` operands —, shapes against the oracle and
the backend-parity ratios did not move, the legacy colour ratio fell by
0.03 pp.

**C13 (2026-11-03, frame culling, `map-rendering.md` §5.3).** The bytes
column has a third figure: the same pages after the composer hands the
frame to the operators. Against C11 nothing but the bytes moved: the
unexplained pixels are the same on every page (0 / 0 / 0 / 3 / 10–11 / 0
/ 5), the 16- and 32-level ratios equal to the third decimal, every page
passes; run without the legacy page and the per-symbol parity (`qpdf` and
`rsvg-convert` were not on the machine; both are unchanged by culling —
the legacy page is a different code path), times not re-measured. The
gain follows how much of the window lies outside the frame: nothing on
Crop-A (the print window is the map), −32 % on Club-full A4 at
1:10 000 (the ≈ −33 % estimated), −34 % to −74 % on the cropped windows.

**The C11 table is the run after C11** (2026-10-24: the layer unit, anchors,
turn-class forms, `map-rendering.md` §5.3), all seven pages in both
modes. "Before C11" is the same page at the encoding before it, on the
same code otherwise (C8's bold face and C10's turned symbols included, so
a few kB above C7's numbers). Against that run nothing but the bytes
moved: the unexplained pixels are identical on every page, the 16- and
32-level ratios within 0.01 pp, the diverging symbols the same, every
`qpdf --check` clean; Club-2026's legacy colour ratio reads 41.51 %
(40.60 % in C7's run).

| Page set | Map | Page (mm) | Map → print scale | Rotation | Objects | Bytes `rgb` / `cmyk` (kB): before C11 → C11 → C13 | compose / write `rgb` / `cmyk` (ms) | > 16 levels `rgb` / `cmyk` (%) | > 32 levels (%) | Unexplained (px) | qpdf | Legacy: unexplained / differing (% of ink) | Symbols compared / diverging | Gate |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| OCAD window | Sprint | 106 × 49 | 1:4000 → 1:4000 | 0° | 2 389 | 218 → 178 → 77 / 77 (−57 % vs C11) | 37 / 129 / 81 | 0.276 / 0.152 | 0.038 / 0.022 | 0 / 0 | ok | 1.54 / 29.32 | 58 / 4 | pass |
| OCAD window | Crop-A | 143 × 117 | 1:15000 → 1:15000 | 0° | 4 927 | 464 → 372 → 372 / 372 (0) | 98 / 252 / 176 | 1.423 / 1.250 | 0.134 / 0.100 | 0 / 0 | ok | 0.18 / 22.19 | 96 / 6 | pass |
| OCAD window | Crop-B | 43 × 52 | 1:15000 → 1:7500 | 0° | 1 005 | 141 → 124 → 32 / 32 (−74 %) | 34 / 118 / 90 | 0.549 / 0.399 | 0.072 / 0.023 | 0 / 0 | ok | 3.66 / 21.95 | 59 / 3 | pass |
| OCAD window | Club-2026 | 426 × 303 | 1:15000 → 1:5000 | -3.296° | 7 664 | 956 → 810 → 537 / 537 (−34 %) | 115 / 428 / 383 | 0.455 / 0.354 | 0.041 / 0.029 | 3 / 3 | ok | 8.91 / 41.51 | 101 / 6 | pass |
| OCAD window | Club-full | 426 × 303 | 1:15000 → 1:15000 | -3.3° | 31 163 | 3 632 → 2 716 → 2 406 / 2 406 (−11 %) | 284 / 1562 / 1390 | 0.835 / 0.650 | 0.135 / 0.114 | 11 / 10 | ok | 0.33 / 20.12 | 142 / 9 | pass |
| Appendix B | Sprint A3 | 420 × 297 | 1:4000 → 1:4000 | 0° | 10 441 | 889 → 683 → 654 / 654 (−4 %) | 225 / 716 / 445 | 0.155 / 0.095 | 0.015 / 0.008 | 0 / 0 | ok | 1.03 / 21.25 | 86 / 7 | pass |
| Appendix B | Club-full A4 1:10 000 | 297 × 210 | 1:15000 → 1:10000 | -3.3° | 13 768 | 1 634 → 1 353 → 917 / 917 (−32 %) | 166 / 766 / 542 | 0.660 / 0.502 | 0.098 / 0.079 | 5 / 5 | ok | 0.83 / 18.32 | 117 / 8 | pass |

**Backend parity.** Every page draws the same shapes as the oracle —
0–11 unexplained pixels on pages of 0.2–13 megapixels — and at most
0.134 % of the pixels lie beyond 32 levels. Beyond 16 levels the dense
1:15 000 pages exceed the golden tier's 0.5 % (§11.3); written with text
as outlines Crop-A still measures 1.28 %. Crop-A's lake hatch is the
largest single cluster: the same ink per period, the PDF's lines 0.07 px
(7 µm) from the oracle's, below every budget; its source was not found
(no global offset, no rotation, `hatchLines` identical on both sides).

**Legacy page.** Differing ink is 18–41 % (colour against the legacy RGB:
the library's and the stack's colours, purple, pattern phase), the shape
difference 0.2–8.9 % of ink, highest on Club-2026, whose dot-pattern
areas (210.1, 407.1) differ in phase (`pattern-origin`). Diverging
symbols on the window, unexplained ÷ ink and their codes:

- Sprint: 407.0 38.1 %, 404.0 27.6 %, 402.0 12.5 % (`pattern-origin`); 512.200 11.1 % (`dash-fitting`, `dash-points`).
- Crop-A: 407.0 36.1 %, 113.0 33.2 %, 520.2 27.9 %, 404.0 13.0 %, 409.0 10.4 % (`pattern-origin`); 507.0 10.1 % (`dash-fitting`, `dash-points`).
- Crop-B: 507.0 20.6 % (`dash-fitting`, `dash-points`); 409.0 20.3 %, 310.0 12.4 % (`pattern-origin`).
- Club-2026: 210.1 60.0 %, 407.1 41.5 %, 404.3 11.0 % (`pattern-origin`); 815.2 52.6 % (`text-fonts`); 507.1 15.9 %, 508.2 13.4 % (`dash-fitting`).
- Club-full: 407.1 42.7 %, 404.3 13.4 % (`pattern-origin`); 414.3 23.2 %, 507.1 12.4 % (`dash-fitting`); 811.5 19.5 %, 825.1 16.1 %, 825.0 10.9 % (`text-fonts`); 107.0 14.1 % (`pointed-caps`); 517.1 11.5 % (`curve-glyphs`, `dash-fitting`, `dash-points`). C7's run also had 504.7 46.6 %, 512.3 45.5 %, 519.0 20.2 % and 504.5 20.2 % without a code — fixed in C10, below.
- Sprint A3: 407.0 37.1 %, 533.0 29.8 %, 404.0 27.7 %, 501.300 19.1 %, 402.0 12.9 % (`pattern-origin`); 507.0 24.7 % (`dash-fitting`, `dash-points`); 416.0 24.6 % (`curve-glyphs`, `glyph-spacing`).
- Club-full A4: 407.1 52.5 %, 409.1 14.5 %, 404.3 13.9 % (`pattern-origin`); 414.3 22.0 %, 508.2 10.9 %, 507.1 10.3 % (`dash-fitting`); 107.0 14.1 % (`pointed-caps`); 517.1 12.7 % (`curve-glyphs`, `dash-fitting`, `dash-points`).

**What the run found** (fixes are rows, not C7):

- **Point-symbol rotation — fixed in C10 (`ocad-15`).** Club-full's 504.5
  / 504.7 (barrier), 512.3 (footbridge) and 519.0 (tunnel) were drawn
  unrotated, canonical rendering on or off, where the legacy turns each
  object to its angle: the symbols are north-oriented (OCAD's rotatable
  flag clear) while every object carries an angle, which OCAD draws
  regardless. The importer now turns such a symbol, as Mapper's OCD
  import does (`map-import.md` §3.3, `docs/bugfixes/ocad-point-rotation.md`);
  both Club-full pages pass. It was the C-gate's only failure.
- **Size against 05 Appendix B (rows C11, C13; C13 landed 2026-11-03: Club-full A4 917 kB, Sprint A3 654 kB, below).** Before C11: Sprint A3
  889 kB against ≈ 0.5 MB, Club-full A4 at 1:10 000 1.63 MB against
  ≈ 0.25 MB. The content stream of Club-full A4 was 4.8 MB raw, flated
  ×0.34 (as Appendix B assumed) — 84 % of it path points, 64 k Béziers
  and 71 k lines, ~14 B raw and ~5.7 B flated per point; 14 k glyph
  instances with a six-number `cm` each (0.73 MB raw); text 20 kB, forms
  3.5 kB, fonts 24 kB. **The estimate's counts, not its bytes per point,
  are off**: the window holds 284 k path points where Appendix B assumed
  ~42 k coordinates (Sprint A3: 142 k against 92 k), and 14 k instances
  against ~1.4 k. C11 cut the encoding (−12 to −25 %: Club-full A4
  1.35 MB, Sprint A3 683 kB); the floor of any absolute encoding of 284 k
  points is about 1 MB, so 0.25 MB is out of reach by encoding.
  **44 % of Club-full A4's points lie more than 5 mm outside the printed
  frame** — the window takes whole objects within 20 mm of it, and long
  contours and large areas cross it. Omitting what cannot paint inside
  the frame (row C13) did not change the stream's geometry inside the
  frame but what is written, so it was its own row (decision 2026-10-24):
  −32 % measured, 917 kB. 05 Appendix B's budgets are re-based on these
  counts: 0.9 MB for this page (1.35 MB × 0.67 estimated, 0.92 MB
  measured). The golden PDF tier needs `qpdf` and skipped on the dev
  machine; its page scenes (the only golden coverage of culling under a
  turned frame) run on CI.
- **Time on the event loop (row C12, fixed).** A Club-full A3 page takes
  0.28–0.81 s to compose and 1.3–3.5 s to write per mode over three runs:
  within 05's "hundreds of ms" only for the smaller pages (Sprint
  0.1–0.2 s, Club-2026 0.4–0.6 s). Closed by C12: composing and writing
  moved to the print worker (§8.2); these numbers are the per-page cost
  the worker now carries.
- **Two measurement defects, fixed in C7** (user decision 2026-10-24: they
  would otherwise falsify these numbers): the page oracle composited
  resvg's premultiplied pixels as straight alpha
  (`docs/bugfixes/page-oracle-premultiplied.md`; Crop-B 4.77 → 0.49 % at
  16 levels; page goldens unchanged), and B9's unexplained measure counted
  a tone on its ink threshold as a missing shape (Crop-A's 214.0 at 206
  against 207: 68 % → 0; `docs/bugfixes/parity-ink-threshold.md`).

### 11.6 Tests

The tool's own tests (`print-run.test.ts`, `measure-print.test.mjs`,
`parity.test.ts`) went with it in E4a. What remains:

| Test | Covers |
|---|---|
| `packages/api/src/render/__tests__/page-raster.test.ts` "composites the layers' premultiplied pixels" | the oracle fix the run forced (`docs/bugfixes/page-oracle-premultiplied.md`) |

## Pending in this chapter

- **Print warnings stay in the log** (CRS-010 follow-up): only a graphic
  that replaces a control's circle or number fails a print; the other
  warnings (`IMAGE_MISSING` for a logo, `SVG_RASTER`, `NO_FONT`) reach no
  one on screen. See `docs/bugfixes/course-print-followups.md`.
- **Variant-less runners of a forked class** on a plain per-runner course
  count as "unassigned" and are dealt over the variants on description
  sheets (§6.4); `maps.pdf`'s `copies=runners` counts withdrawn runners,
  description sheets do not.

- **SVG graphics stored before the upload trim** (2026-11-19) keep the
  canvas they were uploaded with; the window raster (§6.3) keeps their
  crops sharp, and uploading the file again stores it trimmed. No
  migration rewrites stored rows (Marcus's choice: "Trim new uploads").
- **Transparency on the club's printer** (slice J): `/ca`, `/BM
  /Multiply` and transparency-group forms render correctly in poppler
  (`pdftocairo`, the PDF tier) and pass `qpdf --check`; a real printer or
  RIP is unverified until the manual print checkpoint after J5. A PDF/X
  profile (Pending above) must allow or flatten them.
- **PDF size** (rows C11, C13, done): Club-full A4 at 1:10 000 is
  917 kB and Sprint A3 654 kB (§11.5); 05 Appendix B's 0.25 / 0.5 MB
  assumed 6.7× / 1.5× fewer path points than the windows hold and the
  rest is points inside the frame. The object margin of the window (20 mm,
  `print/prepared-document.ts` since G13) is C12's area; text and hatch lines outside the
  frame are still written (`map-rendering.md` §5.3 "Frame culling").
- **Corpus gate** (§11.3): every page passed since C10, until the tool
  went in E4a. Crop-A's 7 µm hatch offset between PDF and oracle is
  unexplained (below every budget).
- **Golden tier on CI's poppler**: the budgets were measured with poppler
  22.02 (dev machine); the CI runner's distribution ships a newer one.
  The embedded-font text tier (≤ 2.5 %, §9.2) is provisional: tightened
  to the observed ratio + margin once CI's numbers are in. A drift beyond the budgets is a rasteriser change, re-measured
  and recorded here, not a reason to loosen the 0.5 %.
- **Print profiles** (05 §5.5) — and with them Layout mode's
  print-preview toggle (`course-layout.md` Pending): `cmyk-offset`, `/Separation`, overprint,
  PDF/X-4 and output intents, `colourOverrides`, `minLineWidthMm`, bleed
  and crop marks (the marks layer), CMYK images, the test sheet — a later
  row (decision (2), 2026-10-23).
- **One window shared by several pages** (05 §5.10): two sheets on the
  same window (a course and its all-controls sheet, a root's variant
  pages since F8) re-symbolise and re-emit the map content per page. F8
  did not take the shared form XObject (decided on the user's standing
  instruction 2026-11-07, for review): `composePage` symbolises document
  ⊕ course in one stream in colour-stack order (legs under the line art
  above areas, `stack-order`), so the base map is not one XObject but
  two halves split at lower purple, and a variant's corridors clip the
  map passes per page (`W*`, §4.3; a translucent band is a fill, J13) — a composer restructuring, not a
  resource flag. By §11.5 (917 kB per Club-full A4 page, nearly all of
  it the map stream) a four-variant course is about 3.7 MB against about
  1.1 MB shared, acceptable for a download; identical **copies** of a
  page do share one content stream (§4.5), which is where a hand-out
  stack multiplies.
- **Vector SVG logos** (05 §5.7 b): a safe SVG subset as form XObjects;
  rasterised at 600 dpi until a club asks.
- **Several frames per sheet** (map exchange on one sheet, 05 §5.9):
  one frame per page in slice C (a variant's page is one page since F8,
  §4.6); F5 prints a map
  exchange as one sheet per part (§5.2), so several frames on one sheet
  stay Pending (decided on the user's standing instruction 2026-11-07,
  for review).
- **Device limits are estimates** (§8.6 "Capability", G16): 8 / 24 / 64
  A4-equivalents by `navigator.deviceMemory` (8 / 24 by pointer where it
  is undefined), derived from §11.5's sizes; replaced by measurements on
  the club's phones and laptops when there are any.
- **Description sheets** (`buildDescriptionsPdf`, §6.4) stay API-only:
  `course-maps/descriptions-pdf.ts` reads its rows from the database and
  has its own writer, fonts and yield; no G row needs them in the browser.
- **Serif and mono faces**: no file ships (`map-rendering.md` §4.10), so
  no PDF font either.

### Printable PDFs: file size and printer load (slice M, under way)

M1 (item 4 below, the repeated clip path), M2 (item 1, the export
quality, stored per event) and M3 (item 2, encoding by content) are
implemented: §4.3 item 2, `map-rendering.md` §5.3 "Filter masks", and
§6.3 "Export quality" and "Encoding by content". Flatten (item 3, M4)
is implemented too (§6.3 "Flatten transparency", §8.5 version 14). The
size estimate (item 5, M5) is not. **Answered (user 2026-12-16, M3):** the prepared `print.png` says its
own format and the alpha is asked after a JPEG (§8.5 version 13). It records a failed print,
what was measured, the direction the user chose on 2026-12-12 and the
questions the spec cannot answer. Rows: SLICES.md slice M
(`slices/slice-m.md`); started 2026-12-14: M1 needs no answer, M2–M5
wait on the open questions below.

**What happened.** The Lusseloppet advent maps (2026-12-12), `maps.pdf`
with three pages: two A4 sheets, each with a whole-sheet artwork image on
Multiply over 17–50 map windows (door PNGs as knockout images, a
whole-sheet filter region that keeps clear of the cut-outs, J21), and one
plain A3 course map. The file was 52.6 MB (about 75 MB spooled by
Acrobat) and the club printer stopped at "receiving" over USB. The A3
page alone (1 MB) printed.

**Measured on that file.**

| Part | Page 1 (A4 portrait) | Page 2 (A4 landscape) |
|---|---|---|
| Backdrop image | 2871 × 4096 px RGB, 357 dpi on paper, 17.5 MB Flate (34 MB raw), with an `/SMask` (alpha at least 188; 12 000 pixels below 255) | 4096 × 2871 px, 27 MB Flate |
| Backdrop drawn | last, under `/BM /Multiply`, `ca` / `CA` 1 | the same |
| Content stream | 1.45 MB Flate, 18.6 MB raw, 1 216 635 `l` | 1.57 MB Flate, 17.7 MB raw, 1 209 038 `l` |
| Of which filter-mask clip paths (`… W* n`) | 1 482 clip paths holding 1 205 958 `l`; one path (the whole-sheet region, 1 916 segments, 27 kB) written 626 times | 914 clip paths holding 1 180 837 `l`; one path (2 011 segments) written 584 times |

So two things load the printer: lossless images of a pencil drawing
(44.5 MB of the 52.6), and one clip path written again for every run of
masked passes (17.0 of the 18.6 MB of page 1's stream), which a RIP
intersects each time. The drawn map content itself is small (10 700 and
28 200 `l` outside the clip paths).

**Cause of the repeated clip path (found while planning).**
`passStreamOperators` (`print/operators.ts`, the mask loop at "Filter
masks") closes the clip and writes every region of the next mask again
whenever the mask index of a pass differs from the one before
(`if (m !== open)`). Masks are sets of regions (`filterStream`,
`applyKnockouts`): on these pages the passes alternate between the mask
with the whole-sheet region alone and masks with that region plus a
small one (339 distinct clip paths on page 1), so the stream reads `Q q
<whole-sheet region> W* n` hundreds of times. §4.3 item 2 and
`map-rendering.md` §5.3 describe one `q <frame + region> W* n … Q` per
run and say nothing about runs that share a region; that silence is the
gap. Where the small regions come from (M1, read from the code):
the whole-sheet region is flagged to keep clear of the door cut-outs
(J21), and where door outlines overlap each other they enclose pockets of
the sheet, which the subtraction returns as regions of their own
(`map-rendering.md` §4.11 "Keeping clear of cut-outs"). Objects near a
pocket get {sheet, pocket}, the others {sheet}. Not yet confirmed on the
event's file, which holds the club's map and stays on the user's laptop.

**What printed.** Pages 1–2 rasterised at 600 dpi to JPEG (quality 88)
placed on the page box, page 3 left as it was: 14.5 MB, printed without
stalling (300 dpi: 7.3 MB). Only re-encoding the two backdrops as JPEG
(quality 90, native resolution) gave 12.9 MB with Multiply and the
repeated clips kept; not tried on the printer. A Ghostscript `pdfwrite`
pass grew the content streams to 24 MB a page and is not a path.

**Decided direction (user 2026-12-12:** "I want to be able to export with
really high res/quality, but there needs to be some limit"**).**

1. **A resolution cap per image** (**done, M2a**; §6.3 "Export quality"). An image is resampled down when its
   effective resolution on paper (its pixels over its placed size,
   crop counted) exceeds the export's cap. Export setting **Draft** (300
   dpi), **High** (600 dpi, the default), **Original** (no resampling).
   Never resampled up.
2. **Encoding by content** (**done, M3**; §6.3 "Encoding by content"; SVG rasters stay lossless). Photographic or painted images are embedded
   as high-quality JPEG (`/DCTDecode`); flat-colour graphics (logos, door
   PNGs, symbols) stay lossless (Flate). A heuristic picks. A fully
   opaque image gets no `/SMask`.
3. **Flatten transparency** (**done, M4**; §6.3 "Flatten transparency"; the menu toggle is M5). An export option, "Flatten transparency
   (recommended for club printers)": a page that carries Multiply or
   opacity over a large image is written as one raster of the page at
   the export's dpi — the variant that printed. Possibly later: an opaque
   backdrop under everything drawn first in Normal, so no blend is
   needed at all.
4. **The repeated clip path is fixed** (cause above): a region shared by
   consecutive masks is written once and stays open. **Done (M1)**: on a
   fixture of the same shape (a 2 000-vertex region, 300 passes
   alternating over 51 masks) the region is written once instead of 300
   times; the size on the Lusseloppet file is to be measured on the
   user's laptop.
5. **Estimated file size** in the export UI, with a warning above a
   threshold (30–50 MB).

**What the direction changes in this chapter** (settled by M2 and M3
except where flattening is named; kept as the record of why).

- **§1, §6.3 and the writer.** `PdfWriter.imageFor` passes every image
  to `embedPng` and shares an XObject between equal bytes ("one image
  XObject per distinct PNG", §4.5, 05 §5.10). With a cap the bytes
  depend on the placed size, so one graphic placed at two sizes is one
  XObject only when the export prepares it once, at its largest
  placement (an SVG's box is per page, §6.3). Done: the PNG's box is in
  the job (M2) and the writer has a JPEG path with an `/SMask` of its
  own (M3).
- **The print module stays isomorphic** (§1): it cannot resample or
  encode. The server prepares the bytes (sharp), as it rasterises SVG
  today, and a composing device fetches the same bytes (§8.5
  `print.png` with a box and, M3, `quality` / `alpha`).
  The canvas keeps reading the unboxed `print.png` (`course-layout.md`
  §1).
- **Byte identity, device and server** (§8.5, §8.6): holds as long as
  both embed the server's prepared bytes. The setting travels in the
  `maps.pdf` / `print-job` query and in the job, so `PRINT_JOB_VERSION`
  went 11 → 12 (M2), 12 → 13 (M3) and 13 → 14 (M4, `flatten`), `DEVICE_PRINT_JOB_VERSION` with
  it. The offline store (§8.6 "Offline") holds what the event's quality
  needs; the canvas reads any of those copies offline.
- **Determinism** (§3.2): resampling and JPEG encoding are equal for
  equal input on one libvips build, not across builds. Digest tests on
  pages with resampled or JPEG images break on an image upgrade; such
  pages are compared as rasters.
- **Goldens** (§9.2): a JPEG image and a flattened page cannot meet the
  0.5 % budgets of vector scenes; they need a budget of their own. M3
  added no golden scene: every existing scene keeps its bytes (its
  images are under 0.25 MP), and the JPEG page is checked as rasters in
  `print-size.test.ts` (High within 16 levels of Original on 98 % of
  pixels).
- **Flattening needs a rasteriser where the PDF is made.** Settled by
  answer 6 (M4): poppler is in the production image (§9.4, reversing the
  2026-10-24 decision for `pdftocairo` only), a browser hands the export
  to `maps.pdf`. A flattened page loses selectable text, fonts and vector
  sharpness, and in `cmyk` mode its raster is DeviceRGB (answer 7).
- **The upload cap** (slice J: a PNG over 4096 px on its longer side is
  resampled on upload) already limits a whole-sheet image to 357 dpi on
  A4 and 248 dpi on A3. On the Lusseloppet sheets High (600 dpi)
  therefore resamples nothing; the saving at High comes from JPEG
  (item 2), the clip fix (item 4) and flattening (item 3).
- **`course-layout.md` §7**: Export ▾ is a menu, and the Courses page
  has its own export buttons; there is no export dialog to put a
  setting or a size in yet.

**Answers (user 2026-12-15, cards in the slice M thread):** 1 JPEG 90 at
High, 82 at Draft, 4:4:4 at High; Original lossless for every image. 2
encode both and keep JPEG only when under half the lossless size; under
0.25 megapixel always lossless. 3 alpha kept exactly (JPEG colour with a
lossless `/SMask`). 4 Draft / High also set the SVG density; the 4096 px
upload cap stays. 5 Flatten is one option per export, off by default, for
pages with blend or opacity over an image larger than a quarter of the
page. 7 a flattened page may be DeviceRGB in a `cmyk` export. 8 the
setting is stored per event and every export point uses it (Export ▾,
the Courses page, kiosk, venue box; **done, M2b**, §6.3). 9 the offline store keeps the
event's quality only. 10 a rough estimate, a warning above 30 MB that
offers Draft and Flatten. 11 accepted: such pages are compared as
rasters. 6 (user 2026-12-16, "Server only, add poppler"): flattening runs
on the server, a venue box included (it runs the server's code), with
poppler in the production image; a device hands a flatten export to
`maps.pdf`. **Raised by M4 and put on cards (2026-12-16), built as
recommended while open:** 1 offline, a flatten export is refused
(`needsServer`), never printed unflattened; 2 under Original a flattened
page is a JPEG at High's settings; 3 an image's own alpha counts as
transparency. Raised by
M2 and answered (user 2026-12-16): Layout mode offline takes any stored
`print.png` copy of a PNG graphic (`graphicCopies`; a PNG copy first,
else a JPEG merged with its alpha), so the store keeps each PNG once, as
its job asks it (`map-rendering.md` §5.2).

**Open questions for the user** (as put before the answers above; each
row that needs one asks before it starts):

1. **JPEG quality.** Which quality at High and at Draft (proposal: 90
   and 82, 4:4:4 chroma at High)? Is Original lossless for every image,
   or only "not resampled"?
2. **The heuristic.** Which rule calls an image photographic: a colour
   count (proposal: more than 256 distinct colours after the resample),
   or "encode both and keep JPEG only when it is under half the Flate
   size"? Is there a size below which an image is never JPEG (proposal:
   under 0.25 megapixel)?
3. **Nearly opaque images.** The backdrop's alpha is at least 188 with
   12 000 pixels below 255. Keep the alpha exactly (JPEG colour with a
   lossless `/SMask`; the proposal), or treat alpha above a threshold as
   opaque?
4. **Scope of the cap.** Does Draft / High also set the SVG raster
   density (fixed 600 dpi, at most 4096 px, §6.3)? Does the 4096 px
   upload cap stay, given that it keeps an A3 backdrop at 248 dpi under
   every setting?
5. **Flatten: scope.** Is it one option per export, applied to the
   pages that carry blend or opacity over a large image (proposal), or
   stored per sheet? What counts as "large"? Is it on or off by default?
6. **Flatten: where and with what.** Server only, with a device handing
   a flattened export to `maps.pdf` (proposal), or also composed on the
   device and on a venue box offline (§8.6, §8.7)? Which rasteriser:
   poppler added to the production image (reverses the 2026-10-24
   decision, §9.4), or the reference raster of the render core?
7. **Flatten and `cmyk`.** May a flattened page be DeviceRGB in a
   `cmyk` export, or is flattening refused there?
8. **The setting's place.** A dialog before every `maps.pdf` export, or
   a setting remembered per device (or stored on the event) with Export
   ▾ unchanged? Does it apply to the Courses page's exports and to
   printing from the kiosk or a venue box?
9. **The offline store.** Which quality does "Make maps available
   offline" store (proposal: High only)?
10. **Size estimate and threshold.** A rough figure without encoding
    (stored bytes scaled by the cap and a JPEG ratio, about 1 MB per map
    page) or the exact size after preparing the images on the server?
    Warn at 30 MB or 50 MB, and only warn or also offer Draft?
11. **Existing exports change.** With High as the default, an event
    whose images exceed 600 dpi or are photographic gets different bytes
    than before the slice (the J gate checked "an old event's `maps.pdf`
    byte-identical"). Accepted? Which tolerance do the goldens of JPEG
    and flattened pages get?
