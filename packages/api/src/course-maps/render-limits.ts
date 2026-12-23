/** How large a picture of a printed map may be (docs/course-print.md §8.8). */
import { z } from "zod";

export const DEFAULT_DPI = 150;
export const WHOLE_SHEET_DPI = 150;
export const REGION_DPI = 300;
/** The longest side, px: a model reads no more, and a browser tab needs no more. */
export const MAX_EDGE_PX = 2000;
const MM_PER_INCH = 25.4;

const mm = (what: string, min: number) => z.number().finite().min(min).max(5000).describe(what);

/** What to picture; the route's query and the MCP tool's input are both this. */
export const renderAskSchema = z
  .object({
    sheet: z.number().int().positive().describe("The printed map's number (seq in courseMap.list)"),
    variant: z.string().min(1).max(64).describe("The variant to draw, for a course with variations (course.variantList)").optional(),
    region: z
      .object({
        x: mm("Left edge", 0),
        y: mm("Top edge", 0),
        width: mm("Width, at least 5", 5),
        height: mm("Height, at least 5", 5),
      })
      .strict()
      .describe("Only this part of the paper, in millimetres from its top left corner, y down. Leave it out for the whole sheet")
      .optional(),
    dpi: z
      .number()
      .int()
      .min(25)
      .describe(`Dots per inch, at least 25, ${DEFAULT_DPI} by default. A whole sheet gets at most ${WHOLE_SHEET_DPI}, a region ${REGION_DPI}`)
      .optional(),
  })
  .strict();

export type RenderAsk = z.infer<typeof renderAskSchema>;

/** The caller asked for something that cannot be pictured; the message is for them. */
export class RenderInputError extends Error {}

/**
 * `MCP_RENDER_MAX_DPI` lowers both limits; 0 turns pictures off, and so does
 * anything that is no number: it says what may leave the instance.
 */
export function renderMaxDpi(): number {
  const raw = process.env.MCP_RENDER_MAX_DPI?.trim();
  if (!raw) return REGION_DPI;
  const dpi = Number(raw);
  return Number.isInteger(dpi) && dpi > 0 ? Math.min(REGION_DPI, dpi) : 0;
}

export interface RenderBox {
  dpi: number;
  widthPx: number;
  heightPx: number;
  /** Where the box starts on the page at that dpi. */
  left: number;
  top: number;
  regionMm: { x: number; y: number; width: number; height: number };
  notes: string[];
}

/** The pixels to draw. A dpi over a limit is lowered and noted, never refused. */
export function renderBox(paper: { widthMm: number; heightMm: number }, ask: Pick<RenderAsk, "region" | "dpi">): RenderBox {
  const notes: string[] = [];
  let region = { x: 0, y: 0, width: paper.widthMm, height: paper.heightMm };
  if (ask.region) {
    const { x, y } = ask.region;
    if (x >= paper.widthMm || y >= paper.heightMm) {
      throw new RenderInputError(`The region is outside the paper, which is ${paper.widthMm} × ${paper.heightMm} mm`);
    }
    region = { x, y, width: Math.min(ask.region.width, paper.widthMm - x), height: Math.min(ask.region.height, paper.heightMm - y) };
    if (region.width < ask.region.width || region.height < ask.region.height) notes.push("The region was cut at the edge of the paper.");
  }
  const asked = ask.dpi ?? DEFAULT_DPI;
  const cap = Math.min(renderMaxDpi(), ask.region ? REGION_DPI : WHOLE_SHEET_DPI);
  const fits = Math.floor((MAX_EDGE_PX * MM_PER_INCH) / Math.max(region.width, region.height));
  const dpi = Math.max(1, Math.min(asked, cap, fits));
  if (dpi < asked) {
    notes.push(
      dpi === fits
        ? `Drawn at ${dpi} dpi so that the longest side stays within ${MAX_EDGE_PX} px; ask for a smaller region to see more.`
        : `Drawn at ${dpi} dpi, the most for ${ask.region ? "a region" : "a whole sheet"}${!ask.region && renderMaxDpi() > cap ? "; ask for a region to see more" : ""}.`,
    );
  }
  const px = (value: number) => Math.round((value / MM_PER_INCH) * dpi);
  return {
    dpi,
    widthPx: Math.max(1, Math.min(MAX_EDGE_PX, px(region.width))),
    heightPx: Math.max(1, Math.min(MAX_EDGE_PX, px(region.height))),
    left: px(region.x),
    top: px(region.y),
    regionMm: region,
    notes,
  };
}

/** `?sheet=&variant=&region=x,y,width,height&dpi=` as a `RenderAsk`. */
export function parseRenderQuery(raw: Record<string, unknown>): RenderAsk {
  for (const [name, value] of Object.entries(raw)) if (typeof value !== "string") throw new RenderInputError(`${name} is given twice`);
  const query = raw as Record<string, string | undefined>;
  const number = (text: string | undefined) => (text === undefined || text.trim() === "" ? undefined : Number(text));
  const parts = query.region?.split(",").map(number);
  if (parts && parts.length !== 4) throw new RenderInputError("region must be x,y,width,height in millimetres");
  const parsed = renderAskSchema.safeParse({
    sheet: number(query.sheet),
    ...(query.variant ? { variant: query.variant } : {}),
    ...(parts ? { region: { x: parts[0], y: parts[1], width: parts[2], height: parts[3] } } : {}),
    ...(query.dpi !== undefined ? { dpi: number(query.dpi) } : {}),
  });
  if (parsed.success) return parsed.data;
  const [issue] = parsed.error.issues;
  throw new RenderInputError(`${issue.path.join(".")}: ${issue.message}`);
}
