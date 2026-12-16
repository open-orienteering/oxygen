/**
 * The print job (docs/course-print.md §8.5, G15): what `maps.pdf` hands
 * its print worker, less the bytes, as JSON — and `renderPrintJob`, the
 * one entry that composes it on any host. The API's
 * `GET /api/maps/:nameId/print-job` answers the job; the browser's Web
 * Worker (G16) and the API's byte-identity test compose it here, so a job
 * composed anywhere gives the server's bytes (slice G answer 3; equal
 * writer options, §8.5).
 *
 * Isomorphic (§1): the document, the fonts and the graphics arrive through
 * the host. The browser never rasterises SVG: an SVG graphic is asked from
 * the host by id at the pixel box the composer computes (`svgRasterBox`),
 * which the server's `print.png` serves.
 */

import type { ImageWindow } from "../render/image-window.js";
import type { ColourMode } from "./colour.js";
import { type CoursePagesOptions, type CoursePagesResult, type PrintFonts, type PrintGraphic, type PrintQuality, type PrintSheet, renderCoursePages } from "./course-pages.js";
import { type PrintPatch, prepareDocument } from "./prepared-document.js";
import { isJpeg } from "./writer.js";

/**
 * The job format a host composes; another version is refused. 2 (G14):
 * the document carries the event's patch. 3 (J5): images are passes in
 * graphics rows, under upper purple — a version-2 host would print them
 * on top, so it must not compose a version-3 job. 4 (J13): a corridor band
 * below opacity 1 is a translucent fill — a version-3 host would print it as
 * the opaque clip. 5 (SVG windows, 2026-11-19): a cropped SVG is asked over
 * its crops' window (`print.png?…&crop=`) — an offline store prepared for
 * version 4 holds the whole-graphic rasters only, so it must be prepared
 * again rather than print without the logo. 6 (J15): an image may cut out
 * the images below it (`knockout`) — a version-5 host would print the
 * overlay whole over the hatches' openings. 7 (J18, J19): an attached image
 * may hide its control's circle and number, and a knockout image cuts by its
 * graphic's outline (the objects carry it) — a version-6 host would draw the
 * hidden circles and numbers and cut by the box. 8 (J21, J22): a filter
 * region or white-out may keep clear of the knockout images' footprints
 * (`exceptCutouts`) — a version-7 host would let the region act inside the
 * hatches and draw the white-out over them. 9 (control names): a setter or
 * all-controls sheet may label its controls "<code> <name>"
 * (`viewOptions.controlNames`) — a version-8 host would print the codes alone.
 * 10 (part sheets, 2026-12-08): a map exchange's part sheet keeps the
 * exchange's kind — a job stored at 9 holds it as a plain control and would
 * print the whole course on every part. 11 (K12, moved numbers): an
 * all-controls or setter sheet may carry `viewOptions.labelOffsets` — a
 * version-10 host would print those numbers where the placer puts them.
 * 12 (M2, export quality): the job carries `quality` and a PNG graphic's
 * pixel box (`graphics[].box`) — a version-11 host would embed the stored
 * PNG and rasterise SVG at 600 dpi whatever the export asked.
 * 13 (M3, encoding by content): the shape is 12's, but at Draft and High a
 * PNG graphic is asked with the job's quality and may come back as a JPEG
 * with its alpha asked after it — a version-12 host would embed the
 * lossless PNG and miss `maps.pdf`'s bytes.
 * 14 (M4, flatten transparency): the job may carry `flatten: true` — a
 * version-13 host would ignore it and print the transparent pages in vector,
 * the file the printer stalls on. A flatten job needs `host.rasterisePage`.
 */
export const PRINT_JOB_VERSION = 14;

export type PrintJobGraphicMime = "image/png" | "image/svg+xml";

export interface PrintJob {
  version: typeof PRINT_JOB_VERSION;
  /**
   * The pinned document by hash (`GET /api/map-documents/:hash`), its
   * `map_files.rotation_correction`, and the event's patch printed on top
   * of it (docs/map-patches.md §2): null when there is none, or it is
   * disabled, op-less or dormant (G14).
   */
  document: { hash: string; rotationCorrectionDeg: number; patch: PrintPatch | null };
  /** The resolved sheets, in print order, each with its copies (§4.5). */
  sheets: PrintSheet[];
  /**
   * Every graphic a sheet's image objects reference that exists, ascending
   * id. `box` (M2, §6.3): a PNG resampled for this export, fetched as
   * `print.png?w=&h=` — absent for a PNG embedded as stored and for SVG
   * (whose box the composer computes per page).
   */
  graphics: { id: number; mime: PrintJobGraphicMime; box?: [widthPx: number, heightPx: number] }[];
  /** Export quality (M2): the cap PNG boxes were computed at and the SVG raster density. */
  quality: PrintQuality;
  /** M4 (§6.3 "Flatten transparency"): pages that qualify are printed as one raster each; absent = off. */
  flatten?: true;
  /** Always `cmyk` from the route (§8.2). */
  mode: ColourMode;
  info: { title: string; author?: string };
  /** `maps.pdf`'s download name (§8.3). */
  filename: string;
}

/** What `PrintJobHost.graphic` asks of a PNG beyond its box (M3). */
export type PrintGraphicAsk = { quality: "draft" | "high" } | { alpha: true };

export interface PrintJobHost {
  /** The document's bytes (`prepareDocument`'s loader; not called when this thread holds the hash and patch version). */
  document(hash: string): Promise<Uint8Array> | Uint8Array;
  /** The bundled faces in the order regular, narrow, bold (§8.5). */
  fonts: PrintFonts;
  /**
   * A graphic's print image: as stored for a PNG without a box, resampled to `box` for a PNG with one (M2),
   * rasterised at `box` for an SVG (`print.png?w=&h=`), over `window` of it when given (`&crop=`, §6.3).
   * M3: for a PNG, `opts.quality` asks the prepared image (`&quality=`, a JPEG or PNG by content, §6.3
   * "Encoding by content"), `opts.alpha` the alpha of that JPEG as a grey PNG (`&alpha=1`; empty bytes =
   * opaque).
   */
  graphic(id: number, box?: [widthPx: number, heightPx: number], window?: ImageWindow, opts?: PrintGraphicAsk): Promise<Uint8Array>;
  /** The page rasteriser a flatten job needs (M4; the server's poppler). A host without one refuses a flatten job. */
  rasterisePage?: CoursePagesOptions["rasterisePage"];
  deterministic?: boolean;
  yieldToHost?: CoursePagesOptions["yieldToHost"];
  onPage?: CoursePagesOptions["onPage"];
}

/**
 * Compose a print job into one PDF. PNG graphics are fetched up front; a
 * PNG the host cannot fetch is left out (the writer's `IMAGE_MISSING`), an
 * SVG it cannot fetch gives `SVG_RASTER` — the PDF is still written, as on
 * the server. Throws for another job version and, like `maps.pdf`,
 * `course.CourseStackError` for a document whose colour stack is not aligned.
 */
export async function renderPrintJob(job: PrintJob, host: PrintJobHost): Promise<CoursePagesResult> {
  if (job.version !== PRINT_JOB_VERSION) throw new Error(`Unsupported print job version ${String(job.version)}`);
  // M4: never printed unflattened (answer 6: a device hands a flatten export to the server).
  if (job.flatten && !host.rasterisePage) throw new Error("This host cannot flatten transparency; the server prints this export");
  const document = await prepareDocument(job.document.hash, () => host.document(job.document.hash), job.document.patch);
  const graphics = new Map<number, PrintGraphic>();
  const empty = new Uint8Array(0);
  await Promise.all(
    job.graphics.map(async ({ id, mime, box }) => {
      if (mime === "image/svg+xml") {
        // The bytes are never needed here: `rasteriseSvg` asks the host by id.
        graphics.set(id, { mime, data: empty });
        return;
      }
      try {
        const q = job.quality === "draft" || job.quality === "high" ? job.quality : undefined;
        if (!q) {
          graphics.set(id, { mime, data: await (box ? host.graphic(id, box) : host.graphic(id)) });
          return;
        }
        // M3: the prepared image at the job's quality; after a JPEG, its alpha (none = opaque).
        const data = await host.graphic(id, box, undefined, { quality: q });
        if (!isJpeg(data)) {
          graphics.set(id, { mime, data });
          return;
        }
        const alpha = await host.graphic(id, box, undefined, { alpha: true });
        graphics.set(id, { mime, data, ...(alpha.length ? { alpha } : {}) });
      } catch {
        // Absent: the writer reports IMAGE_MISSING for the page (a JPEG is never drawn without its alpha).
      }
    }),
  );
  return renderCoursePages({
    document,
    rotationCorrectionDeg: job.document.rotationCorrectionDeg,
    sheets: job.sheets,
    fonts: host.fonts,
    graphics,
    mode: job.mode,
    quality: job.quality,
    ...(job.flatten ? { flatten: true, rasterisePage: host.rasterisePage } : {}),
    deterministic: host.deterministic,
    info: job.info,
    rasteriseSvg: (_svg, w, h, id, window) => (window ? host.graphic(id, [w, h], window) : host.graphic(id, [w, h])),
    yieldToHost: host.yieldToHost,
    onPage: host.onPage,
  });
}
