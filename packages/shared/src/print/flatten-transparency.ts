/**
 * Flatten transparency (slice M, M4; docs/course-print.md §6.3 "Flatten
 * transparency"): an export option (`flatten=1`, off by default, the
 * user's answer 5) that prints a page whose transparency would stall a
 * printer's RIP as one raster of the whole page. A page qualifies when a
 * large image is itself transparent (opacity, blend, or its own alpha) or
 * a transparent pass is drawn after it. The raster is made by the host
 * (`rasterisePage`; the server's is poppler, answer 6), so this module
 * stays isomorphic: it decides, sizes and writes the flat page.
 *
 * Named "flatten transparency" in code: "flatten" alone is the K4 layout
 * flatten (`layout-flatten`).
 */

import { passHasAlpha, type ImagePass, type Pass } from "../render/pass-stream.js";
import type { ComposedPage } from "./page.js";
import { fmtMm } from "./operators.js";
import type { PdfWriter, PdfWriterPage } from "./writer.js";

/** An image counts as large above this share of the paper's area (answer 5). */
export const FLATTEN_LARGE_SHARE = 0.25;
/** The most pixels a flattened page is rasterised at (about A3 at 600 dpi); a larger page gets a lower dpi. */
export const FLATTEN_MAX_PIXELS = 70_000_000;
/** The longest side a flattened page is rasterised at: cairo's image surface limit (JPEG's is 65 535). */
export const FLATTEN_MAX_SIDE = 32_767;

/** What the composer knows of a page's graphic: bytes to draw, and whether the bytes carry an alpha of their own. */
export interface FlattenGraphicInfo {
  bytes: boolean;
  alpha: boolean;
}

/** The placed area of an image pass, page µm² (a map-layer pass scaled by `scaleRatio²`). */
function imageAreaUm2(p: ImagePass, scale: number): number {
  const q = p.quad;
  return Math.abs(q[0] * q[3] - q[1] * q[2]) * scale * scale;
}

/**
 * Why `page` qualifies for flattening, or null (answer 5, card 3 of M4):
 * an image pass with bytes whose placed area is more than a quarter of the
 * paper (a map-layer image counted at most at the frame's area) that is
 * transparent itself (opacity, blend, or alpha in its bytes), or after
 * which any pass with opacity or blend, or an image with an alpha of its
 * own, is drawn (map layer, then page layer). No overlap test: conservative, and the option is opt-in.
 */
export function flattenReason(page: ComposedPage, graphic: (graphicId: number) => FlattenGraphicInfo | undefined): string | null {
  const paperUm2 = page.paper.widthMm * 1000 * page.paper.heightMm * 1000;
  const frameUm2 = page.frameUm.width * page.frameUm.height;
  const passes: { pass: Pass; area: (p: ImagePass) => number }[] = [
    ...page.mapLayer.stream.passes.map((pass) => ({ pass, area: (p: ImagePass) => Math.min(imageAreaUm2(p, page.mapLayer.transform.scaleRatio), frameUm2) })),
    ...page.pageLayer.stream.passes.map((pass) => ({ pass, area: (p: ImagePass) => imageAreaUm2(p, 1) })),
  ];
  let large: number | null = null;
  for (const { pass, area } of passes) {
    if (large !== null && passHasAlpha(pass)) return `a transparent pass over graphic ${large}`;
    if (pass.kind !== "image") continue;
    const info = graphic(pass.graphicId);
    // An image with an alpha of its own over the large one is a soft mask over it, like opacity (card 3).
    if (large !== null && info?.bytes && info.alpha) return `graphic ${pass.graphicId} has its own transparency over graphic ${large}`;
    if (!info?.bytes || !(area(pass) > FLATTEN_LARGE_SHARE * paperUm2)) continue;
    if (passHasAlpha(pass)) return `graphic ${pass.graphicId} has ${pass.blend ? "a blend" : "opacity"}`;
    if (info.alpha) return `graphic ${pass.graphicId} has its own transparency`;
    large ??= pass.graphicId;
  }
  return null;
}

/** The pixel size and dpi a flattened page is rasterised at: `round(mm / 25.4 × dpi)`, the dpi lowered to stay under `FLATTEN_MAX_PIXELS` and `FLATTEN_MAX_SIDE`. */
export function flattenPixels(paper: { widthMm: number; heightMm: number }, dpi: number): { width: number; height: number; dpi: number; capped: boolean } {
  const at = (d: number) => [Math.max(1, Math.round((paper.widthMm / 25.4) * d)), Math.max(1, Math.round((paper.heightMm / 25.4) * d))] as const;
  const fits = ([w, h]: readonly [number, number]) => w * h <= FLATTEN_MAX_PIXELS && Math.max(w, h) <= FLATTEN_MAX_SIDE;
  let [w, h] = at(dpi);
  if (fits([w, h])) return { width: w, height: h, dpi, capped: false };
  let d = Math.floor(dpi * Math.min(Math.sqrt(FLATTEN_MAX_PIXELS / (w * h)), FLATTEN_MAX_SIDE / Math.max(w, h)));
  for (; d > 1; d--) {
    [w, h] = at(d);
    if (fits([w, h])) break;
  }
  return { width: w, height: h, dpi: d, capped: true };
}

/**
 * The flattened page: a new writer page of the paper's size with the
 * page's label, outline item and `/Measure /GEO`, drawn as one JPEG over
 * the whole page (`/DCTDecode /DeviceRGB`, no alpha, no fonts, no
 * transparency group).
 */
export async function writeFlatPage(writer: PdfWriter, page: ComposedPage, jpeg: Uint8Array): Promise<PdfWriterPage> {
  const W = page.paper.widthMm * (72 / 25.4), H = page.paper.heightMm * (72 / 25.4);
  const wp = writer.addPage({ widthPt: W, heightPt: H, label: page.label, outlineTitle: page.label });
  const { name } = await wp.image(jpeg);
  wp.addContent(`q ${fmtMm(W)} 0 0 ${fmtMm(H)} 0 0 cm /${name} Do Q`);
  if (page.geo) wp.setGeoViewports([page.geo]);
  return wp;
}
