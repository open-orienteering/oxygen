/**
 * One printed map, or a part of its paper, as a PNG
 * (docs/course-print.md §8.8): the page `maps.pdf` prints, composed in
 * the print worker in RGB at Draft, then rasterised by poppler in a child
 * process. The one-page PDF is vector map data and stays in here; only
 * pixels go out.
 */
import { course } from "@oxygen/shared";
import type { prisma } from "../db.js";
import { renderGate, Semaphore } from "../map-render-limits.js";
import { withPopplerTiff } from "./flatten-transparency.js";
import { printGate, renderCoursePagesInWorker } from "./print-worker-host.js";
import { type RenderAsk, renderBox, type RenderBox, RenderInputError, renderMaxDpi } from "./render-limits.js";
import { buildPrintJob, type PrintPage, printJobGraphics } from "./routes.js";

/** Pictures waiting while one is drawn; the next one is told to come back. */
export const MAX_WAITING = 4;
export const LIMITS = {
  /** To get at the print worker. */
  slotMs: 20_000,
  /** To compose the page once there. */
  composeMs: 30_000,
  rasterMs: 30_000,
  /** The largest PNG, bytes. */
  bytes: 1_500_000,
};

/** Too many pictures or a long print ahead of this one. */
export class RenderBusyError extends Error {
  constructor(
    readonly retryAfterS: number,
    message = "Other pictures or prints are being drawn. Ask again in a moment.",
  ) {
    super(message);
  }
}

/** `MCP_RENDER_MAX_DPI=0`. */
export class PicturesOffError extends Error {
  constructor() {
    super("Pictures of maps are turned off here (MCP_RENDER_MAX_DPI=0).");
  }
}

/** One picture at a time gets as far as the print queue, so a print never waits for more than one. */
const pictures = new Semaphore(1);
let admitted = 0;

/**
 * Runs `prepare`, then `compose` on a print worker, then `raster` off it. A
 * caller that gave up is not drawn when its turn comes; a composition that
 * takes too long goes on without its caller, because stopping it would throw
 * the worker's prepared map away.
 */
export async function inPictureQueue<J, P, T>(steps: {
  prepare: () => Promise<J>;
  compose: (job: J) => Promise<P>;
  raster: (page: P, job: J) => Promise<T>;
}): Promise<T> {
  if (admitted > MAX_WAITING) throw new RenderBusyError(10);
  admitted++;
  let gone = false;
  const slot = setTimer(LIMITS.slotMs);
  const compose = setTimer(null);
  try {
    return await Promise.race([
      slot.fired.then((): never => { throw new RenderBusyError(10); }),
      compose.fired.then((): never => {
        throw new RenderBusyError(10, "The map is being prepared, which takes a while the first time. Ask again in a moment.");
      }),
      pictures.run(async () => {
        const job = gone ? null : { value: await steps.prepare() };
        const page = await printGate(() =>
          renderGate().run(async () => {
            slot.stop();
            if (gone || !job) return null;
            compose.start(LIMITS.composeMs);
            const value = await steps.compose(job.value);
            compose.stop();
            return { value };
          }),
        );
        // Without a page the caller has left already: this answers nobody.
        if (!page || !job || gone) throw new RenderBusyError(10);
        return steps.raster(page.value, job.value);
      }),
    ]);
  } finally {
    gone = true;
    slot.stop();
    compose.stop();
    admitted--;
  }
}

/** A timer whose firing can be raced; it never fires once stopped. */
function setTimer(ms: number | null) {
  let timer: NodeJS.Timeout | undefined;
  let fire!: () => void;
  const fired = new Promise<void>((resolve) => (fire = resolve));
  const start = (after: number) => {
    timer = setTimeout(fire, after);
  };
  if (ms !== null) start(ms);
  return { fired, start, stop: () => clearTimeout(timer) };
}

export interface PagePng {
  png: Uint8Array;
  dpi: number;
  widthPx: number;
  heightPx: number;
  notes: string[];
}

/** The box of a one-page PDF as a PNG of at most `LIMITS.bytes`: first in full colour, then 256 colours, then smaller. */
export async function pagePng(pdf: Uint8Array, box: RenderBox): Promise<PagePng> {
  const args = ["-r", String(box.dpi), "-x", String(box.left), "-y", String(box.top), "-W", String(box.widthPx), "-H", String(box.heightPx)];
  return withPopplerTiff(pdf, args, LIMITS.rasterMs, async (tiff) => {
    const sharp = (await import("sharp")).default;
    const raster = await sharp(tiff).removeAlpha().toColourspace("srgb").png({ compressionLevel: 6 }).toBuffer();
    const drawn: PagePng = { png: new Uint8Array(raster), dpi: box.dpi, widthPx: box.widthPx, heightPx: box.heightPx, notes: box.notes };
    if (raster.byteLength <= LIMITS.bytes) return drawn;
    for (let step = 0, scale = 1; step < 6; step++, scale *= 0.8) {
      const widthPx = Math.max(1, Math.round(box.widthPx * scale));
      const heightPx = Math.max(1, Math.round(box.heightPx * scale));
      const smaller = await sharp(raster).resize(widthPx, heightPx, { fit: "fill" }).png({ palette: true, colours: 256, effort: 4 }).toBuffer();
      if (smaller.byteLength > LIMITS.bytes) continue;
      const dpi = Math.round(box.dpi * scale * 10) / 10;
      const note = step === 0 ? "Drawn in 256 colours to keep the picture small." : `Drawn in 256 colours at ${dpi} dpi to keep the picture small.`;
      return { png: new Uint8Array(smaller), dpi, widthPx, heightPx, notes: [...box.notes, note] };
    }
    throw new Error("the picture is too large");
  });
}

export interface SheetPicture extends PagePng {
  sheet: { seq: number; name: string; paperMm: { width: number; height: number } };
  regionMm: RenderBox["regionMm"];
}

/** So many keys and no more fit in a refusal. */
const listed = (keys: string[]) => (keys.length > 20 ? `${keys.slice(0, 20).join(", ")} and ${keys.length - 20} more (course.variantList)` : keys.join(", "));

/** Set on a row drawn as one variant (`rowForVariant`). */
const variantOf = (page: PrintPage): string | undefined => (page.row as { variantKey?: string }).variantKey;

/** The one page asked for; a course with variations prints one page per variant, so it needs a key. */
function pickPage(variant: string | undefined) {
  return (pages: PrintPage[]): PrintPage[] => {
    const keys = pages.map(variantOf).filter((key) => key !== undefined);
    if (variant === undefined) {
      if (keys.length > 0) throw new RenderInputError(`This map prints once per variant. Give variant: ${listed(keys)}`);
      return pages.slice(0, 1);
    }
    if (keys.length === 0) throw new RenderInputError("The course of this map has no variations; leave variant out");
    const page = pages.find((candidate) => variantOf(candidate) === variant);
    if (!page) throw new RenderInputError(`There is no variant ${variant}. Give one of: ${listed(keys)}`);
    return [page];
  };
}

/** `buildPrintJob` says what is wrong with the event's maps in plain errors ("No base map uploaded"); anything else is a fault. */
function refusal(err: unknown): never {
  if (err instanceof Error && err.constructor === Error) throw new RenderInputError(err.message);
  throw err;
}

/** Draws it. Whether the caller may see the event's courses is the caller's to check. */
export async function renderSheetPicture(
  db: ReturnType<typeof prisma>,
  nameId: string,
  ask: RenderAsk,
  deps: { renderCoursePages?: typeof renderCoursePagesInWorker } = {},
): Promise<SheetPicture> {
  if (renderMaxDpi() === 0) throw new PicturesOffError();
  const event = await db.event.findUnique({ where: { nameId } });
  if (!event || event.removed) throw new RenderInputError("Event not found");
  const map = await db.courseMap.findUnique({ where: { eventId_seq: { eventId: event.id, seq: ask.sheet } }, select: { name: true } });
  if (!map) throw new RenderInputError(`There is no printed map ${ask.sheet}; courseMap.list has them`);

  // Under the queue's one place, so that a caller told to come back has cost nothing.
  const prepare = async () => {
    const built = await buildPrintJob(db, event, { maps: String(ask.sheet), quality: "draft" }, { pick: pickPage(ask.variant) }).catch(refusal);
    return { ...built, paper: built.job.sheets[0].paper, box: renderBox(built.job.sheets[0].paper, ask) };
  };
  type Prepared = Awaited<ReturnType<typeof prepare>>;
  const compose = async ({ job, graphics, source }: Prepared) => {
    const page = await (deps.renderCoursePages ?? renderCoursePagesInWorker)({
      document: { hash: job.document.hash, bytes: source.bytes, patch: job.document.patch },
      rotationCorrectionDeg: job.document.rotationCorrectionDeg,
      sheets: job.sheets,
      graphics: await printJobGraphics(job, graphics),
      mode: "rgb",
      quality: job.quality,
      info: job.info,
    }).catch((err: unknown): never => {
      // The map itself cannot be printed; `maps.pdf` says so in the same words.
      throw err instanceof course.CourseStackError ? new RenderInputError(err.message) : err;
    });
    return page.bytes;
  };
  return inPictureQueue({
    prepare,
    compose,
    raster: async (pdf, { paper, box }): Promise<SheetPicture> => ({
      ...(await pagePng(pdf, box)),
      sheet: { seq: ask.sheet, name: map.name, paperMm: { width: paper.widthMm, height: paper.heightMm } },
      regionMm: box.regionMm,
    }),
  });
}
