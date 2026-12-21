/**
 * Course-map pages from the prepared map document (docs/course-print.md
 * §4–7, §8.2): sheet → page input → `composePage` → `writePage`, many
 * pages into one `PdfWriter` so fonts, glyph forms and images are shared
 * (05 §5.10).
 *
 * Isomorphic (§1; 05 §5.11, G13): the API's print worker and the browser
 * run this one function, so equal inputs give equal bytes wherever the PDF
 * is made. What a host differs in arrives as input: the font files and
 * their metrics (`fonts`), the SVG rasteriser (`rasteriseSvg`; the API's
 * is resvg, the browser has none and is sent PNGs, §6.3) and how to yield
 * between pages (`yieldToHost`).
 */

import { windowBoundingBox } from "../course-maps/geometry.js";
import type { MapWindow } from "../course-maps/schema.js";
import type { SheetInput } from "../course-maps/resolve-sheet.js";
import { courseDocumentContext } from "../course/context.js";
import { type PaperFrame, epsgOf } from "../geo/projection.js";
import { type ImageWindow, cropInWindow, unionWindow } from "../render/image-window.js";
import type { FontFamily } from "../render/pass-stream.js";
import { type TrueTypeFont, parseTrueType } from "../render/truetype.js";
import type { ColourMode } from "./colour.js";
import { composePage, writePage } from "./compose.js";
import type { PageInput } from "./page.js";
import { type PreparedDocument, WINDOW_OBJECT_MARGIN_MM, objectsNear } from "./prepared-document.js";
import { FLATTEN_MAX_PIXELS, flattenPixels, flattenReason, writeFlatPage } from "./flatten-transparency.js";
import { type PdfFontFace, type PdfWriterPage, PdfWriter, isJpeg, jpegAlphaData, jpegSize, pngHasAlpha } from "./writer.js";

/** SVG logos are rasterised at this density of their placed size (§6.3). */
export const SVG_RASTER_DPI = 600;
/** …and never above this many pixels per side. */
export const SVG_RASTER_MAX_PX = 4096;

/**
 * Export quality (slice M, M2; course-print.md §6.3): the resolution cap a
 * raster graphic is resampled down to on paper, and the density an SVG is
 * rasterised at. `original` resamples nothing (an SVG keeps 600 dpi).
 */
export type PrintQuality = "draft" | "high" | "original";
export const PRINT_QUALITIES: readonly PrintQuality[] = ["draft", "high", "original"];
/** The default when neither the query nor the event names one. */
export const DEFAULT_PRINT_QUALITY: PrintQuality = "high";
/** The cap per quality, dpi on paper; `original` has none (null). */
export const PRINT_QUALITY_DPI: Record<PrintQuality, number | null> = { draft: 300, high: 600, original: null };
/** The density an SVG is rasterised at under a quality (Q4: Draft 300, High and Original 600). */
export function svgRasterDpi(quality: PrintQuality | undefined): number {
  return PRINT_QUALITY_DPI[quality ?? DEFAULT_PRINT_QUALITY] ?? SVG_RASTER_DPI;
}

/** A quality from a query value; undefined when absent, null when not one of the three. */
export function parsePrintQuality(raw: unknown): PrintQuality | undefined | null {
  if (raw === undefined) return undefined;
  return typeof raw === "string" && (PRINT_QUALITIES as readonly string[]).includes(raw) ? (raw as PrintQuality) : null;
}

/**
 * The pixel box each PNG graphic of an export is resampled to (M2,
 * course-print.md §6.3): per placement the pixels its placed size needs at
 * the quality's cap (crop counted: a part of the source shown at a size
 * needs the whole at that size over the fraction), the largest over every
 * image object of every printed sheet, as one uniform scale of the stored
 * size. A graphic under the cap everywhere, of unknown size, or under
 * `original` gets no box (its stored bytes are embedded); a box is never
 * larger than the stored size. One box per graphic, so one XObject per
 * graphic and document. Course images count at their map size times the
 * sheet's `frame.width / window.width`; page objects at their own size.
 */
export function printGraphicBoxes(
  sheets: readonly PrintSheet[],
  sizes: ReadonlyMap<number, readonly [widthPx: number, heightPx: number]>,
  quality: PrintQuality,
): Map<number, [number, number]> {
  const dpi = PRINT_QUALITY_DPI[quality];
  const boxes = new Map<number, [number, number]>();
  if (dpi === null) return boxes;
  const k = new Map<number, number>();
  const need = (id: number, widthMm: number, heightMm: number, crop?: { width: number; height: number }) => {
    const size = sizes.get(id);
    if (!size || !(size[0] > 0) || !(size[1] > 0)) return;
    const nx = (widthMm / (crop?.width || 1) / 25.4) * dpi, ny = (heightMm / (crop?.height || 1) / 25.4) * dpi;
    const f = Math.max(nx / size[0], ny / size[1]);
    if (Number.isFinite(f)) k.set(id, Math.max(k.get(id) ?? 0, f));
  };
  for (const { copies = 1, ...sheet } of sheets) {
    if (copies < 1) continue;
    for (const o of sheet.objects) if (o.kind === "image") need(o.graphicId, Math.abs(o.width), Math.abs(o.height), o.crop);
    const ratio = sheet.window.width > 0 ? sheet.frame.width / sheet.window.width : 1;
    for (const o of sheet.course?.objects ?? []) {
      if (o.kind !== "image" || o.geometry.length < 2) continue;
      const [p, q] = o.geometry;
      need(o.props.graphicId, Math.abs(p.x - q.x) * ratio, Math.abs(p.y - q.y) * ratio, o.props.crop);
    }
  }
  for (const [id, f] of k) {
    if (f >= 1) continue;
    const [w, h] = sizes.get(id)!;
    boxes.set(id, [Math.max(1, Math.round(w * f)), Math.max(1, Math.round(h * f))]);
  }
  return boxes;
}

export interface PrintGraphic {
  mime: string;
  /** PNG or SVG bytes; for a PNG graphic printed at Draft or High possibly a JPEG (M3, known by its bytes). */
  data: Uint8Array;
  /** A JPEG's alpha as an 8-bit grey PNG (M3); absent = opaque. */
  alpha?: Uint8Array;
}

/**
 * The fonts a print embeds and measures with: the face files the writer
 * subsets (`faces`) and the parsed faces the composer lays text out with
 * (`metrics`), in the order `symbolise` prefers them (regular before bold).
 */
export interface PrintFonts {
  faces: PdfFontFace[];
  metrics: TrueTypeFont[];
}

/** `PrintFonts` from face files alone: each parsed in the given order (a host without a font cache). */
export function printFontsFromFaces(faces: readonly { family: FontFamily; data: Uint8Array }[]): PrintFonts {
  return {
    faces: [...faces],
    metrics: faces.map((f) => {
      const copy = new ArrayBuffer(f.data.byteLength);
      new Uint8Array(copy).set(f.data);
      return parseTrueType(copy, f.family);
    }),
  };
}

export interface CoursePagesOptions {
  /** The pinned document (`prepareDocument`). */
  document: PreparedDocument;
  /** `map_files.rotation_correction` of the pinned row (georeferencing of `/Measure /GEO`). */
  rotationCorrectionDeg?: number;
  sheets: PrintSheet[];
  /** The bundled faces (`packages/shared/fonts/`). */
  fonts: PrintFonts;
  /** Graphics referenced by image objects, by id. */
  graphics?: ReadonlyMap<number, PrintGraphic>;
  mode?: ColourMode;
  deterministic?: boolean;
  info?: { title?: string; author?: string; subject?: string };
  /** Text as embedded fonts (default, what the route prints) or as glyph outlines (the corpus run's geometry check, docs/course-print.md §11). */
  text?: "font" | "outline";
  /**
   * Rasteriser for SVG graphics, to PNG at an exact pixel box; `graphicId`
   * names the graphic (G15: a host without the SVG asks the server's
   * `print.png` for it, §8.5). `window` is the part of the graphic to
   * rasterise (fractions, top-left origin; absent = all, §6.3). Absent: an
   * SVG graphic is left out with an `SVG_RASTER` warning.
   */
  rasteriseSvg?: (svg: Uint8Array, widthPx: number, heightPx: number, graphicId: number, window?: ImageWindow) => Promise<Uint8Array>;
  /**
   * Export quality (M2, §6.3): the density SVG graphics are rasterised at
   * (Draft 300, else 600 dpi). PNG graphics arrive already resampled to the
   * export's box (`printGraphicBoxes`); absent = High.
   */
  quality?: PrintQuality;
  /**
   * Flatten transparency (M4, §6.3): a page that qualifies (`flattenReason`) is written as one JPEG of the whole
   * page, made by `rasterisePage`. Absent or false: every page is vector, the bytes as before.
   */
  flatten?: boolean;
  /**
   * The page rasteriser flattening needs (M4; the server's is poppler, the user's answer 6): a one-page PDF
   * written in `rgb` to a baseline JPEG of exactly `widthPx × heightPx` at the quality's JPEG settings.
   * Absent with `flatten`: a page that qualifies fails the print (it is never printed unflattened).
   */
  rasterisePage?: (pdf: Uint8Array, widthPx: number, heightPx: number, quality: PrintQuality) => Promise<Uint8Array>;
  /** Awaited before each composed sheet: the host's chance to run other work between pages (the API's event loop, §8.2). Absent: no yield. */
  yieldToHost?: () => Promise<void>;
  /** Called after each page is written (the print worker streams these back as progress). */
  onPage?: (page: { index: number; label: string; warnings: string[] }) => void;
}

/**
 * A sheet and how many identical pages it prints (F8's hand-out stack,
 * `copies=runners`; course-print.md §4.5): composed once, the copies
 * share its content stream (`PdfWriter.copyPage`). Absent = 1; 0 = none.
 */
export type PrintSheet = SheetInput & { copies?: number };

/**
 * A graphic that stands in for a control's circle or number could not be loaded (CRS-010, docs/course-print.md §8.2):
 * the page would print the control bare or without its number, so the print fails (a 400 on the route; the device
 * falls back to the server). Any other missing graphic stays a warning.
 */
export class PrintGraphicMissingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PrintGraphicMissingError";
  }
}

export interface CoursePagesResult {
  bytes: Uint8Array;
  pageCount: number;
  warnings: string[];
}

/** Thrown when a page that qualifies for flattening cannot be flattened (M4): the print fails rather than print it in vector. */
export class PrintFlattenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PrintFlattenError";
  }
}

/** What `flattenReason` needs of a graphic on a page: bytes drawn, and an alpha of its own (JPEG with alpha, PNG with alpha, any SVG raster). */
function flattenInfo(g: PrintGraphic | undefined, drawn: Uint8Array | undefined): { bytes: boolean; alpha: boolean } | undefined {
  if (!g || !drawn) return undefined;
  if (g.mime === "image/svg+xml") return { bytes: true, alpha: true };
  return { bytes: true, alpha: isJpeg(drawn) ? !!g.alpha : pngHasAlpha(drawn) };
}

/**
 * One qualifying page flattened (M4, §6.3): written alone in `rgb` to a deterministic writer (the screen's
 * colours, black #000000), rasterised by the host at the quality's dpi (capped at `FLATTEN_MAX_PIXELS`), and
 * written as one JPEG page. Any failure throws `PrintFlattenError` naming the page.
 */
async function flattenPage(
  writer: PdfWriter,
  page: ReturnType<typeof composePage>,
  label: string,
  o: {
    faces: PdfFontFace[];
    text?: "font" | "outline";
    images: Map<number, Uint8Array>;
    alphas: Map<number, Uint8Array>;
    windows: Map<number, ImageWindow>;
    quality: PrintQuality;
    rasterisePage?: CoursePagesOptions["rasterisePage"];
    warnings: string[];
  },
): Promise<{ warnings: string[]; page: PdfWriterPage }> {
  const fail = (why: string) => new PrintFlattenError(`${label}: the page could not be flattened: ${why}`);
  if (!o.rasterisePage) throw fail("no page rasteriser on this host");
  const px = flattenPixels(page.paper, svgRasterDpi(o.quality));
  if (px.capped) o.warnings.push(`${label}: FLATTEN_DPI: flattened at ${px.dpi} dpi to stay under ${FLATTEN_MAX_PIXELS} pixels`);
  const one = await PdfWriter.create({ faces: o.faces, deterministic: true, text: o.text });
  const vector = await writePage(one, page, { mode: "rgb", images: o.images, alphas: o.alphas, windows: o.windows });
  let jpeg: Uint8Array;
  try {
    jpeg = await o.rasterisePage(await one.save(), px.width, px.height, o.quality);
    const size = isJpeg(jpeg) ? jpegSize(jpeg) : null;
    if (!size) throw new Error("the rasteriser did not answer a JPEG");
    if (size.width !== px.width || size.height !== px.height) throw new Error(`the raster is ${size.width}×${size.height}, not ${px.width}×${px.height}`);
  } catch (err) {
    if (err instanceof PrintFlattenError) throw err;
    throw fail(err instanceof Error ? err.message : String(err));
  }
  return { warnings: vector.warnings, page: await writeFlatPage(writer, page, jpeg) };
}

/** Pixel box for a graphic placed at `widthMm × heightMm` (its crop shows a fraction of the source, or of the rasterised window; §6.3). */
export function svgRasterBox(widthMm: number, heightMm: number, crop?: { width: number; height: number }, dpi = SVG_RASTER_DPI): [number, number] {
  const px = (mm: number, frac: number) => Math.max(1, Math.round(((mm / frac) / 25.4) * dpi));
  let w = px(widthMm, crop?.width ?? 1), h = px(heightMm, crop?.height ?? 1);
  const k = Math.min(1, SVG_RASTER_MAX_PX / Math.max(w, h));
  w = Math.max(1, Math.round(w * k));
  h = Math.max(1, Math.round(h * k));
  return [w, h];
}

/** The `PaperFrame` of the document for `/Measure /GEO`; null when it has no projectable CRS. */
export function documentPaperFrame(doc: PreparedDocument, rotationCorrectionDeg = 0): PaperFrame | null {
  const frame: PaperFrame = {
    unitsPerMm: doc.header.unitsPerMm,
    mapScale: doc.header.mapScale,
    georeferencing: doc.header.georeferencing,
    correctionDeg: rotationCorrectionDeg,
  };
  return epsgOf(frame) ? frame : null;
}

/** The sheet plus the document's window objects: one page's composer input. */
export function pageInputFor(doc: PreparedDocument, sheet: SheetInput, geo: PaperFrame | null): PageInput {
  const bbox: MapWindow = windowBoundingBox(sheet.window);
  return {
    ...sheet,
    map: {
      objects: objectsNear(doc.input.objects, bbox, WINDOW_OBJECT_MARGIN_MM),
      symbols: doc.input.symbols,
      context: courseDocumentContext(doc.header),
      cutFeatures: doc.cutFeatures,
    },
    geo,
  };
}

/**
 * Every sheet as one page of one PDF. Throws `course.CourseStackError`
 * for a document whose colour stack is not aligned (a 400 on the route,
 * §8.1).
 */
export async function renderCoursePages(opts: CoursePagesOptions): Promise<CoursePagesResult> {
  const mode = opts.mode ?? "cmyk";
  const warnings: string[] = [];
  const fonts = opts.fonts.metrics;
  const writer = await PdfWriter.create({ faces: opts.fonts.faces, deterministic: opts.deterministic, info: opts.info, text: opts.text });
  warnings.push(...writer.warnings);
  // Patch ops that were skipped (docs/map-patches.md §2.3): the PDF is still written.
  for (const issue of opts.document.patchIssues) warnings.push(`PATCH_ISSUE: ${issue.opId}: ${issue.code}`);
  const geo = documentPaperFrame(opts.document, opts.rotationCorrectionDeg);
  const rasterise = opts.rasteriseSvg;
  const svgDpi = svgRasterDpi(opts.quality);
  const pngCache = new Map<string, Uint8Array>();

  let pageCount = 0;
  for (const [index, { copies = 1, ...sheet }] of opts.sheets.entries()) {
    if (copies < 1) continue;
    const pageWarnings: string[] = [];
    await opts.yieldToHost?.();
    const page = composePage(pageInputFor(opts.document, sheet, geo), fonts);
    for (const w of page.warnings) pageWarnings.push(`${sheet.label}: ${w.code}: ${w.message}`);
    const images = new Map<number, Uint8Array>();
    const alphas = new Map<number, Uint8Array>();
    const windows = new Map<number, ImageWindow>();
    // SVG: one raster per graphic and page, over the union of its crops (§6.3), at the largest box a placement needs.
    const svgPlacements = new Map<number, typeof page.images>();
    const rasterFailures = new Map<number, string>();
    for (const img of page.images) {
      const g = opts.graphics?.get(img.graphicId);
      if (!g) continue;
      if (g.mime === "image/png") {
        if (images.has(img.graphicId) || rasterFailures.has(img.graphicId)) continue;
        try {
          // M3: a JPEG and its alpha are checked here, so one the writer would refuse is missing for CRS-010 too.
          jpegAlphaData(g.data, g.alpha);
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          // The writer then reports it as IMAGE_MISSING; a hiding graphic fails below with this reason.
          rasterFailures.set(img.graphicId, reason);
          continue;
        }
        images.set(img.graphicId, g.data);
        if (g.alpha) alphas.set(img.graphicId, g.alpha);
      }
      else if (g.mime === "image/svg+xml") svgPlacements.set(img.graphicId, [...(svgPlacements.get(img.graphicId) ?? []), img]);
    }
    for (const [graphicId, placed] of svgPlacements) {
      const g = opts.graphics!.get(graphicId)!;
      const window = unionWindow(placed.map((i) => i.crop));
      let box: [number, number] = [0, 0];
      for (const img of placed) {
        // Placed size on paper: page objects in page mm; image course objects enlarge with T_map.
        const k = img.layer === "map" ? page.mapLayer.transform.scaleRatio : 1;
        const b = svgRasterBox((img.sizeUm[0] / 1000) * k, (img.sizeUm[1] / 1000) * k, cropInWindow(img.crop, window), svgDpi);
        if (b[0] * b[1] > box[0] * box[1]) box = b;
      }
      const [w, h] = box;
      const key = `${graphicId}/${w}x${h}${window ? `/${window.x},${window.y},${window.width},${window.height}` : ""}`;
      let png = pngCache.get(key);
      if (!png) {
        try {
          if (!rasterise) throw new Error("no SVG rasteriser");
          png = await (window ? rasterise(g.data, w, h, graphicId, window) : rasterise(g.data, w, h, graphicId));
          pngCache.set(key, png);
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          rasterFailures.set(graphicId, reason);
          pageWarnings.push(`${sheet.label}: SVG_RASTER: graphic ${graphicId}: ${reason}`);
          continue;
        }
      }
      images.set(graphicId, png);
      if (window) windows.set(graphicId, window);
    }
    // A graphic that hides a control's circle or number must be there (CRS-010): without it the control prints bare.
    const onMap = new Set(page.images.filter((i) => i.layer === "map").map((i) => i.graphicId));
    for (const o of sheet.course.objects ?? []) {
      if (o.kind !== "image" || !o.attach || !(o.props.hideControlCircle || o.props.hideControlNumber)) continue;
      const graphicId = o.props.graphicId;
      if (!onMap.has(graphicId) || images.has(graphicId)) continue;
      const controlId = String(o.attach.controlId);
      // Only a hide that is drawn with its control on this page counts (an undrawn control hides nothing).
      const site = sheet.course.sites.find((s) => s.id === controlId);
      if (!site || (site.x === 0 && site.y === 0)) continue;
      const code = site.code ?? controlId;
      const why = rasterFailures.get(graphicId);
      throw new PrintGraphicMissingError(
        `${sheet.label}: graphic ${graphicId} could not be loaded and it replaces the circle or number of control ${code}; restore the graphic or untick the hide options${why ? ` (${why})` : ""}`,
      );
    }
    // M4: a page whose transparency would stall a printer, as one raster of the whole page (§6.3).
    const reason = opts.flatten ? flattenReason(page, (id) => flattenInfo(opts.graphics?.get(id), images.get(id))) : null;
    const written = reason
      ? await flattenPage(writer, page, sheet.label, { faces: opts.fonts.faces, text: opts.text, images, alphas, windows, quality: opts.quality ?? DEFAULT_PRINT_QUALITY, rasterisePage: opts.rasterisePage, warnings: pageWarnings })
      : await writePage(writer, page, { mode, images, alphas, windows });
    if (copies > 1) writer.copyPage(written.page, copies - 1);
    pageCount += copies;
    for (const w of written.warnings) pageWarnings.push(`${sheet.label}: ${w}`);
    warnings.push(...pageWarnings);
    opts.onPage?.({ index, label: sheet.label, warnings: pageWarnings });
  }
  const bytes = await writer.save();
  return { bytes, pageCount, warnings };
}
