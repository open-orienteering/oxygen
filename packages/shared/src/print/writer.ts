/**
 * `PdfWriter` — the only file that knows the PDF library (research 05
 * §6 B; docs/course-print.md §1). `@cantoo/pdf-lib` serves as object
 * model, Flate and cross-reference writer; content streams come from
 * `operators.ts`, font programs from `fonts.ts`. Replacing the library
 * (05 §6 C) means rewriting this file only.
 *
 * Per document: one font object per bundled face (subset at `save()`
 * to the glyphs every page used), one form XObject per distinct glyph
 * part and `/Matrix`, shared by all pages (05 §5.10). `deterministic` = fixed dates and
 * a fixed `/ID`, so equal input gives equal bytes (05 §5.8).
 */

import { PDFDict, PDFDocument, PDFHexString, PDFName, type PDFPage, type PDFRef, PDFString } from "@cantoo/pdf-lib";
import { WGS84_WKT } from "./geo.js";
import type { GeoViewport } from "./page.js";
import { UM_TO_PT } from "./operators.js";
import type { BlendMode, FontFamily, FontRef, GlyphMesh } from "../render/pass-stream.js";
import { type TrueTypeFont, parseTrueType } from "../render/truetype.js";
import { cidWidths, fontDescriptorValues, subsetTag, subsetTrueType, toUnicodeCMap } from "./fonts.js";
import { type Matrix, type OperatorResources, glyphFormBBox, glyphFormContent } from "./operators.js";
import type { ColourMode } from "./colour.js";

/**
 * Where a resource name is registered: a page's `/Resources`, or a
 * transparency-group form's own (§3.9). `page` is the page the content
 * ends up on, whose `/Group` an ExtGState sets.
 */
interface ResourceTarget {
  page: PDFPage;
  font(name: string, ref: PDFRef): void;
  xobject(name: string, ref: PDFRef): void;
  extGState(name: string, ref: PDFRef): void;
}

const pageTarget = (page: PDFPage): ResourceTarget => ({
  page,
  font: (name, ref) => page.node.setFontDictionary(PDFName.of(name), ref),
  xobject: (name, ref) => page.node.setXObject(PDFName.of(name), ref),
  extGState: (name, ref) => page.node.setExtGState(PDFName.of(name), ref),
});

/** A form's resources, collected while its content is drawn; written into the form's dictionary. */
class FormTarget implements ResourceTarget {
  readonly fonts = new Map<string, PDFRef>();
  readonly xobjects = new Map<string, PDFRef>();
  readonly extGStates = new Map<string, PDFRef>();
  readonly page: PDFPage;
  constructor(page: PDFPage) {
    this.page = page;
  }
  font(name: string, ref: PDFRef): void {
    this.fonts.set(name, ref);
  }
  xobject(name: string, ref: PDFRef): void {
    this.xobjects.set(name, ref);
  }
  extGState(name: string, ref: PDFRef): void {
    this.extGStates.set(name, ref);
  }
  /** Stable text of the resources, for de-duplicating equal forms. */
  key(): string {
    const part = (m: Map<string, PDFRef>) => [...m].map(([n, r]) => `${n}=${r.toString()}`).sort().join(",");
    return `${part(this.fonts)};${part(this.xobjects)};${part(this.extGStates)}`;
  }
}

/** An embedded raster image: its resource name on the page and its pixel size. */
export interface PdfImage {
  name: string;
  width: number;
  height: number;
}

/** A font file the writer may embed (`packages/shared/fonts/`). */
export interface PdfFontFace {
  family: FontFamily;
  data: ArrayBuffer | Uint8Array;
}

export interface PdfWriterOptions {
  faces?: PdfFontFace[];
  /** Fixed dates and `/ID`: equal input → equal bytes (test fixtures, golden files). */
  deterministic?: boolean;
  /** Creation date when not deterministic; default now. */
  now?: Date;
  info?: { title?: string; author?: string; subject?: string; keywords?: string[] };
  /** `outline` draws text as glyph outlines instead of embedding fonts (the 05 §5.6 fallback). */
  text?: "font" | "outline";
}

export interface PdfPageInit {
  widthPt: number;
  heightPt: number;
  /** `[llx lly urx ury]` in points; default the MediaBox (the paper, 05 §5.8). */
  trimBox?: [number, number, number, number];
  /** Page label (`/PageLabels` prefix, the course or map name). */
  label?: string;
  /** Title of this page's item in the document outline; absent = no item. */
  outlineTitle?: string;
}

/** The fixed timestamp of deterministic output. */
export const DETERMINISTIC_DATE = new Date("2000-01-01T00:00:00Z");

const POSTSCRIPT_NAMES: Record<FontFamily, string> = {
  "liberation-sans": "LiberationSans",
  "liberation-sans-narrow": "LiberationSansNarrow",
  "liberation-serif": "LiberationSerif",
  "liberation-mono": "LiberationMono",
};

interface Face {
  family: FontFamily;
  metrics: TrueTypeFont;
  data: Uint8Array;
  /** Subsetting works for this file (checked once at load); otherwise outlines. */
  embeddable: boolean;
  name?: string;
  ref?: PDFRef;
  glyphs: Set<number>;
}

const toArrayBuffer = (d: ArrayBuffer | Uint8Array): ArrayBuffer =>
  d instanceof Uint8Array ? (d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) as ArrayBuffer) : d;

export class PdfWriter {
  private readonly faces: Face[] = [];
  private readonly forms = new Map<string, { name: string; ref: PDFRef }>();
  private readonly formsByMesh = new WeakMap<GlyphMesh, Map<string, { name: string; ref: PDFRef }>>();
  private readonly extGStates = new Map<string, { name: string; ref: PDFRef }>();
  private readonly groupForms = new Map<string, { name: string; ref: PDFRef }>();
  private readonly images = new Map<string, { ref: PDFRef; width: number; height: number; name: string; bytes: Uint8Array; alpha?: Uint8Array }[]>();
  private imageCount = 0;
  private readonly pages: { page: PDFPage; label?: string; outlineTitle?: string }[] = [];
  private fontCount = 0;
  private saved = false;
  /** Why a face falls back to outlines (unreadable file); for the caller to log. */
  readonly warnings: string[] = [];

  // Plain fields, not parameter properties: the web build compiles this module with `erasableSyntaxOnly` (G16).
  private readonly doc: PDFDocument;
  private readonly opts: PdfWriterOptions;

  private constructor(doc: PDFDocument, opts: PdfWriterOptions) {
    this.doc = doc;
    this.opts = opts;
    for (const f of opts.faces ?? []) {
      const data = f.data instanceof Uint8Array ? f.data : new Uint8Array(f.data);
      const metrics = parseTrueType(toArrayBuffer(data), f.family);
      let embeddable = opts.text !== "outline";
      try {
        if (embeddable) subsetTrueType(data, [metrics.glyphId(0x30)]);
      } catch (err) {
        embeddable = false;
        this.warnings.push(`PDF_FONT_OUTLINES: ${f.family} cannot be subset, text drawn as outlines (${err instanceof Error ? err.message : String(err)})`);
      }
      this.faces.push({ family: f.family, metrics, data, embeddable, glyphs: new Set() });
    }
  }

  static async create(opts: PdfWriterOptions = {}): Promise<PdfWriter> {
    const doc = await PDFDocument.create({ updateMetadata: false });
    return new PdfWriter(doc, opts);
  }

  private face(ref: FontRef): Face | undefined {
    return (
      this.faces.find((f) => f.family === ref.family && f.metrics.bold === ref.bold && f.metrics.italic === ref.italic) ??
      this.faces.find((f) => f.family === ref.family)
    );
  }

  /** A new page; draw on it with `PdfWriterPage.addContent` and its `resources`. */
  addPage(init: PdfPageInit): PdfWriterPage {
    if (this.saved) throw new Error("PdfWriter: page added after save()");
    const page = this.doc.addPage([init.widthPt, init.heightPt]);
    const [x0, y0, x1, y1] = init.trimBox ?? [0, 0, init.widthPt, init.heightPt];
    page.node.set(PDFName.of("TrimBox"), this.doc.context.obj([x0, y0, x1, y1]));
    this.pages.push({ page, label: init.label, outlineTitle: init.outlineTitle });
    return new PdfWriterPage(this, page);
  }

  /**
   * `count` more pages identical to `source` (course-print.md §4.5, F8's
   * hand-out stacks): each shares its content streams and resources —
   * the page is written once, the copies cost a page object each. A copy
   * repeats the page label and has no outline item. Call it after
   * `source` is drawn.
   */
  copyPage(source: PdfWriterPage, count: number): void {
    if (this.saved) throw new Error("PdfWriter: page added after save()");
    const src = source.page;
    const entry = this.pages.find((p) => p.page === src);
    const { width, height } = src.getSize();
    for (let i = 0; i < count; i++) {
      const page = this.doc.addPage([width, height]);
      for (const key of ["TrimBox", "Contents", "Resources", "VP", "Group"]) {
        const value = src.node.get(PDFName.of(key));
        if (value) page.node.set(PDFName.of(key), value);
      }
      this.pages.push({ page, label: entry?.label });
    }
  }

  /**
   * Embeds a raster once per distinct bytes per document (05 §5.10) and makes it a resource of `page`.
   * A PNG goes through pdf-lib (`/FlateDecode`, its alpha as an `/SMask` when any alpha is under 255).
   * A JPEG (M3, `course-print.md` §6.3 "Encoding by content", known by its `FF D8 FF` start) is
   * `/DCTDecode /DeviceRGB`; `alpha`, an 8-bit grey PNG of the JPEG's size, becomes its lossless
   * `/SMask` (the PNG's IDAT data kept as it is, with its PNG predictor). A bad alpha throws.
   */
  /** @internal */ async imageFor(page: PDFPage, bytes: Uint8Array, alpha?: Uint8Array): Promise<PdfImage> {
    let h = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193) >>> 0;
    if (alpha) {
      h = Math.imul(h ^ 0xff, 0x01000193) >>> 0;
      for (let i = 0; i < alpha.length; i++) h = Math.imul(h ^ alpha[i], 0x01000193) >>> 0;
    }
    const key = `${h.toString(16)}/${bytes.length}/${alpha?.length ?? -1}`;
    const bucket = this.images.get(key) ?? [];
    const same = (a: Uint8Array | undefined, b: Uint8Array | undefined) =>
      a === b || (!!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]));
    let img = bucket.find((b) => same(b.bytes, bytes) && same(b.alpha, alpha));
    if (!img) {
      const jpeg = isJpeg(bytes);
      // Checked before anything is embedded, so a refused image leaves no object in the PDF.
      const grey = jpegAlphaData(bytes, alpha);
      const embedded = jpeg ? await this.doc.embedJpg(bytes) : await this.doc.embedPng(bytes);
      if (grey) {
        await embedded.embed();
        const ctx = this.doc.context;
        const smask = ctx.register(
          ctx.stream(grey.idat, {
            Type: "XObject",
            Subtype: "Image",
            Width: grey.width,
            Height: grey.height,
            BitsPerComponent: 8,
            ColorSpace: "DeviceGray",
            Filter: "FlateDecode",
            DecodeParms: { Predictor: 15, Colors: 1, BitsPerComponent: 8, Columns: grey.width },
          }),
        );
        const stream = ctx.lookup(embedded.ref);
        const dict = stream instanceof PDFDict ? stream : (stream as { dict?: PDFDict } | undefined)?.dict;
        if (!dict) throw new Error("JPEG image object not found");
        dict.set(PDFName.of("SMask"), smask);
      }
      img = { ref: embedded.ref, width: embedded.width, height: embedded.height, name: `Im${this.imageCount++}`, bytes, alpha };
      bucket.push(img);
      this.images.set(key, bucket);
    }
    page.node.setXObject(PDFName.of(img.name), img.ref);
    return { name: img.name, width: img.width, height: img.height };
  }

  /** @internal */ viewports(page: PDFPage, vps: readonly GeoViewport[]): void {
    const ctx = this.doc.context;
    const pt = (v: number) => Math.round(v * UM_TO_PT * 1000) / 1000;
    const arr = vps.map((vp) =>
      ctx.obj({
        Type: "Viewport",
        BBox: vp.bboxUm.map(pt),
        Measure: {
          Type: "Measure",
          Subtype: "GEO",
          Bounds: [0, 0, 0, 1, 1, 1, 1, 0],
          GCS: { Type: "GEOGCS", EPSG: 4326, WKT: PDFString.of(WGS84_WKT) },
          GPTS: vp.gpts.flatMap(([lat, lng]) => [Math.round(lat * 1e8) / 1e8, Math.round(lng * 1e8) / 1e8]),
          LPTS: vp.lpts.flat(),
          PDU: ["M", "SQM", "DEG"],
        },
      }),
    );
    page.node.set(PDFName.of("VP"), ctx.obj(arr));
  }

  /** @internal */ fontFor(target: ResourceTarget, ref: FontRef, glyphIds: ArrayLike<number>): string | undefined {
    const face = this.face(ref);
    if (!face || !face.embeddable) return undefined;
    if (!face.ref) {
      face.ref = this.doc.context.nextRef();
      face.name = `F${this.fontCount++}`;
    }
    for (let i = 0; i < glyphIds.length; i++) face.glyphs.add(glyphIds[i]);
    target.font(face.name!, face.ref);
    return face.name;
  }

  /** @internal */ outlineFor(ref: FontRef, glyphId: number) {
    const face = this.face(ref);
    const path = face?.metrics.outline(glyphId);
    return face && path ? { path, unitsPerEm: face.metrics.unitsPerEm } : undefined;
  }

  /** @internal */ glyphFor(target: ResourceTarget, mesh: GlyphMesh, matrix?: Matrix): string {
    const identity = !matrix || (matrix[0] === 1 && matrix[1] === 0 && matrix[2] === 0 && matrix[3] === 1 && matrix[4] === 0 && matrix[5] === 0);
    const m = identity ? "" : matrix.join(" ");
    let byMatrix = this.formsByMesh.get(mesh);
    if (!byMatrix) this.formsByMesh.set(mesh, (byMatrix = new Map()));
    let form = byMatrix.get(m);
    if (!form) {
      const content = glyphFormContent(mesh);
      const bbox = glyphFormBBox(mesh);
      // Equal parts share one XObject even when two streams number them differently.
      const key = `${m}\n${bbox.join(" ")}\n${content}`;
      form = this.forms.get(key);
      if (!form) {
        const dict = { Type: "XObject", Subtype: "Form", BBox: bbox, ...(identity ? {} : { Matrix: matrix }) };
        const stream = this.doc.context.flateStream(content, dict);
        form = { name: `G${this.forms.size}`, ref: this.doc.context.register(stream) };
        this.forms.set(key, form);
      }
      byMatrix.set(m, form);
    }
    target.xobject(form.name, form.ref);
    return form.name;
  }

  /**
   * An ExtGState for opacity and blend (§3.9), one per distinct pair per
   * document, named `GS<n>` in first-use order. The page that uses one
   * gets `/Group << /S /Transparency /CS … >>` in the page's colour space.
   */
  /** @internal */ alphaFor(target: ResourceTarget, opacity: number | undefined, blend: BlendMode | undefined, mode: ColourMode): string {
    const a = opacity === undefined ? 1 : Math.round(opacity * 10000) / 10000;
    const key = `${a}/${blend ?? "normal"}`;
    let gs = this.extGStates.get(key);
    if (!gs) {
      const ctx = this.doc.context;
      const dict = ctx.obj({ Type: "ExtGState", ca: a, CA: a, ...(blend === "multiply" ? { BM: "Multiply" } : {}) });
      gs = { name: `GS${this.extGStates.size}`, ref: ctx.register(dict) };
      this.extGStates.set(key, gs);
    }
    target.extGState(gs.name, gs.ref);
    const page = target.page;
    if (!page.node.get(PDFName.of("Group"))) {
      page.node.set(
        PDFName.of("Group"),
        this.doc.context.obj({ Type: "Group", S: "Transparency", CS: mode === "rgb" ? "DeviceRGB" : "DeviceCMYK" }),
      );
    }
    return gs.name;
  }

  /**
   * An isolated transparency-group form (§3.9): `draw` writes its content
   * against the form's own resources; `bbox` in the content's units.
   * Equal content, box and resources share one XObject (`TG<n>`).
   * `undefined` when `draw` writes nothing.
   */
  /** @internal */ groupFor(target: ResourceTarget, bbox: [number, number, number, number], draw: (resources: OperatorResources) => string): string | undefined {
    const child = new FormTarget(target.page);
    const content = draw(this.resourcesFor(child));
    if (!content) return undefined;
    const key = `${bbox.join(" ")}\n${child.key()}\n${content}`;
    let form = this.groupForms.get(key);
    if (!form) {
      const ctx = this.doc.context;
      const res = PDFDict.withContext(ctx);
      const sub = (name: string, m: Map<string, PDFRef>) => {
        if (m.size === 0) return;
        const d = PDFDict.withContext(ctx);
        for (const [n, ref] of [...m].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))) d.set(PDFName.of(n), ref);
        res.set(PDFName.of(name), d);
      };
      sub("Font", child.fonts);
      sub("XObject", child.xobjects);
      sub("ExtGState", child.extGStates);
      const dict = ctx.obj({ Type: "XObject", Subtype: "Form", BBox: bbox, Group: { Type: "Group", S: "Transparency", I: true } });
      dict.set(PDFName.of("Resources"), res);
      const stream = ctx.flateStream(content, {});
      for (const [k, v] of dict.entries()) stream.dict.set(k, v);
      form = { name: `TG${this.groupForms.size}`, ref: ctx.register(stream) };
      this.groupForms.set(key, form);
    }
    target.xobject(form.name, form.ref);
    return form.name;
  }

  /** @internal */ resourcesFor(target: ResourceTarget, mode?: ColourMode): OperatorResources {
    return {
      font: (ref, glyphIds) => this.fontFor(target, ref, glyphIds),
      glyphOutline: (ref, glyphId) => this.outlineFor(ref, glyphId),
      glyph: (mesh, matrix) => this.glyphFor(target, mesh, matrix),
      alpha: (opacity, blend, m) => this.alphaFor(target, opacity, blend, m ?? mode ?? "cmyk"),
      group: (bbox, draw) => this.groupFor(target, bbox, draw),
    };
  }

  /** @internal */ content(page: PDFPage, ops: string): void {
    page.node.addContentStream(this.doc.context.register(this.doc.context.flateStream(ops)));
  }

  private writeFonts(): void {
    const ctx = this.doc.context;
    for (const face of this.faces) {
      if (!face.ref) continue;
      const glyphs = [...face.glyphs];
      const program = subsetTrueType(face.data, glyphs);
      const d = fontDescriptorValues(face.data);
      const style = face.metrics.bold ? (face.metrics.italic ? "-BoldItalic" : "-Bold") : face.metrics.italic ? "-Italic" : "";
      const baseFont = `${subsetTag(face.family + style, glyphs)}+${POSTSCRIPT_NAMES[face.family]}${style}`;
      const fontFile = ctx.register(ctx.flateStream(program, { Length1: program.length }));
      const descriptor = ctx.register(
        ctx.obj({
          Type: "FontDescriptor",
          FontName: baseFont,
          Flags: d.flags,
          FontBBox: d.bbox,
          ItalicAngle: d.italicAngle,
          Ascent: d.ascent,
          Descent: d.descent,
          CapHeight: d.capHeight,
          StemV: d.stemV,
          FontFile2: fontFile,
        }),
      );
      const cidFont = ctx.register(
        ctx.obj({
          Type: "Font",
          Subtype: "CIDFontType2",
          BaseFont: baseFont,
          CIDSystemInfo: { Registry: PDFString.of("Adobe"), Ordering: PDFString.of("Identity"), Supplement: 0 },
          FontDescriptor: descriptor,
          W: cidWidths(face.metrics, glyphs),
          CIDToGIDMap: "Identity",
        }),
      );
      const toUnicode = ctx.register(ctx.flateStream(toUnicodeCMap(face.metrics, glyphs)));
      ctx.assign(
        face.ref,
        ctx.obj({
          Type: "Font",
          Subtype: "Type0",
          BaseFont: baseFont,
          Encoding: "Identity-H",
          DescendantFonts: [cidFont],
          ToUnicode: toUnicode,
        }),
      );
    }
  }

  private fileId(): string {
    const bytes = new Uint8Array(16);
    if (this.opts.deterministic) {
      // A fixed identifier: FNV-1a of the title, repeated — no randomness, still per document kind.
      let h = 0x811c9dc5;
      for (const ch of this.opts.info?.title ?? "") h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
      for (let i = 0; i < 16; i++) bytes[i] = (h >>> ((i % 4) * 8)) & 0xff;
    } else {
      globalThis.crypto.getRandomValues(bytes);
    }
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  /** `/PageLabels` with each page's label as its prefix, and a flat `/Outlines` with one item per titled page. */
  private writeNavigation(): void {
    const ctx = this.doc.context;
    const catalog = this.doc.catalog;
    if (this.pages.some((p) => p.label)) {
      const nums: unknown[] = [];
      this.pages.forEach((p, i) => nums.push(i, ctx.obj(p.label ? { P: PDFHexString.fromText(p.label) } : {})));
      // `obj()`'s overloads take literals, not a mixed number / dict array built in a loop.
      catalog.set(PDFName.of("PageLabels"), ctx.obj({ Nums: ctx.obj(nums as never) }));
    }
    const titled = this.pages.filter((p) => p.outlineTitle);
    if (titled.length === 0) return;
    const root = ctx.nextRef();
    const refs = titled.map(() => ctx.nextRef());
    titled.forEach((p, i) => {
      ctx.assign(
        refs[i],
        ctx.obj({
          Title: PDFHexString.fromText(p.outlineTitle!),
          Parent: root,
          ...(i > 0 ? { Prev: refs[i - 1] } : {}),
          ...(i < refs.length - 1 ? { Next: refs[i + 1] } : {}),
          Dest: [p.page.ref, "Fit"],
        }),
      );
    });
    ctx.assign(root, ctx.obj({ Type: "Outlines", First: refs[0], Last: refs[refs.length - 1], Count: refs.length }));
    catalog.set(PDFName.of("Outlines"), root);
  }

  /** Finishes fonts, metadata and the file. The writer cannot be used afterwards. */
  async save(): Promise<Uint8Array> {
    if (this.saved) throw new Error("PdfWriter: save() called twice");
    this.saved = true;
    this.writeFonts();
    this.writeNavigation();
    const { info } = this.opts;
    if (info?.title) this.doc.setTitle(info.title);
    if (info?.author) this.doc.setAuthor(info.author);
    if (info?.subject) this.doc.setSubject(info.subject);
    if (info?.keywords) this.doc.setKeywords(info.keywords);
    this.doc.setCreator("Oxygen");
    this.doc.setProducer("Oxygen (@oxygen/shared/print)");
    const date = this.opts.deterministic ? DETERMINISTIC_DATE : (this.opts.now ?? new Date());
    this.doc.setCreationDate(date);
    this.doc.setModificationDate(date);
    const id = PDFHexString.of(this.fileId());
    this.doc.context.trailerInfo.ID = this.doc.context.obj([id, id]);
    return this.doc.save({ useObjectStreams: true });
  }
}

/** One page of a `PdfWriter`: its resources for `operators.ts` and its content. */
export class PdfWriterPage {
  readonly resources: OperatorResources;

  private readonly writer: PdfWriter;
  /** @internal */
  readonly page: PDFPage;

  constructor(writer: PdfWriter, page: PDFPage) {
    this.writer = writer;
    this.page = page;
    this.resources = writer.resourcesFor(pageTarget(page));
  }

  /** Appends a content stream (operators from `operators.ts`, in page points). */
  addContent(ops: string): void {
    this.writer.content(this.page, ops);
  }

  /** Embeds a PNG, or a JPEG with its optional grey-PNG alpha (M3), once per distinct bytes per document, as a resource of this page. */
  image(bytes: Uint8Array, alpha?: Uint8Array): Promise<PdfImage> {
    return this.writer.imageFor(this.page, bytes, alpha);
  }

  /** `/VP`: one `/Measure /GEO` viewport per georeferenced map frame (05 §5.9). */
  setGeoViewports(vps: readonly GeoViewport[]): void {
    if (vps.length) this.writer.viewports(this.page, vps);
  }
}

/**
 * A raster's alpha checked for the writer (M3): none for a PNG (an alpha with a PNG throws); for a JPEG,
 * its size from the SOF marker (throws when it has none) and the alpha's grey data, which must be the same
 * size. `course-pages` calls it before the hiding check (CRS-010) so a refused JPEG counts as missing.
 */
export function jpegAlphaData(bytes: Uint8Array, alpha: Uint8Array | undefined): { width: number; height: number; idat: Uint8Array } | null {
  if (!isJpeg(bytes)) {
    if (alpha) throw new Error("an alpha goes with a JPEG only");
    return null;
  }
  const size = jpegSize(bytes);
  if (!alpha) return null;
  const grey = greyPngData(alpha);
  if (grey.width !== size.width || grey.height !== size.height) {
    throw new Error(`alpha is ${grey.width}×${grey.height}, the JPEG ${size.width}×${size.height}`);
  }
  return grey;
}

/** A JPEG's size from its first SOF marker (baseline, progressive or other); throws when there is none. */
export function jpegSize(bytes: Uint8Array): { width: number; height: number } {
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) throw new Error("not a JPEG marker");
    const marker = bytes[at + 1];
    if (marker === 0xff) { at++; continue; }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue; }
    const len = (bytes[at + 2] << 8) | bytes[at + 3];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (at + 9 > bytes.length) break;
      const height = (bytes[at + 5] << 8) | bytes[at + 6], width = (bytes[at + 7] << 8) | bytes[at + 8];
      if (!width || !height) throw new Error("JPEG has no size");
      return { width, height };
    }
    if (marker === 0xda || marker === 0xd9) break;
    at += 2 + len;
  }
  throw new Error("JPEG has no frame header");
}

/** A JPEG starts with SOI and a marker: `FF D8 FF`. */
export function isJpeg(bytes: Uint8Array): boolean {
  return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * Whether a PNG can carry transparency, from its header alone (M4, flatten transparency): colour type 4 or 6
 * (grey or RGB with alpha), or a `tRNS` chunk before the image data. Errs towards yes: an alpha channel that is
 * opaque everywhere counts. Not a PNG: false.
 */
export function pngHasAlpha(png: Uint8Array): boolean {
  if (png.length < 33 || PNG_SIGNATURE.some((v, i) => png[i] !== v)) return false;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let at = 8;
  while (at + 8 <= png.length) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(png[at + 4], png[at + 5], png[at + 6], png[at + 7]);
    if (type === "IHDR" && (png[at + 17] === 4 || png[at + 17] === 6)) return true;
    if (type === "tRNS") return true;
    if (type === "IDAT" || type === "IEND") return false;
    at += 12 + len;
  }
  return false;
}

/**
 * An 8-bit, non-interlaced greyscale PNG's size and its IDAT data joined (a zlib stream of
 * filtered rows, which a PDF reads with `/FlateDecode` and `/Predictor 15`). Anything else throws.
 */
export function greyPngData(png: Uint8Array): { width: number; height: number; idat: Uint8Array } {
  if (png.length < 33 || PNG_SIGNATURE.some((v, i) => png[i] !== v)) throw new Error("alpha is not a PNG");
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let at = 8;
  let width = 0, height = 0;
  const parts: Uint8Array[] = [];
  let total = 0;
  while (at + 8 <= png.length) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(png[at + 4], png[at + 5], png[at + 6], png[at + 7]);
    const data = at + 8;
    if (data + len + 4 > png.length) throw new Error("alpha PNG is cut short");
    if (type === "IHDR") {
      width = view.getUint32(data);
      height = view.getUint32(data + 4);
      const depth = png[data + 8], colour = png[data + 9], interlace = png[data + 12];
      if (depth !== 8 || colour !== 0 || png[data + 10] !== 0 || png[data + 11] !== 0 || interlace !== 0) throw new Error("alpha must be an 8-bit grey non-interlaced PNG");
    } else if (type === "IDAT") {
      parts.push(png.subarray(data, data + len));
      total += len;
    } else if (type === "IEND") break;
    at = data + len + 4;
  }
  if (!width || !height || !parts.length) throw new Error("alpha PNG has no image data");
  const idat = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { idat.set(p, o); o += p.length; }
  return { width, height, idat };
}
