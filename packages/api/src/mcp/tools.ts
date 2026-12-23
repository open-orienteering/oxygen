/** The tools a client sees (docs/system/mcp.md §4). */
import type { CallToolResult, Tool } from "@modelcontextprotocol/server";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { type RenderAsk, renderAskSchema, RenderInputError } from "../course-maps/render-limits.js";
import { PicturesOffError, RenderBusyError, renderSheetPicture } from "../course-maps/render-picture.js";
import { prisma } from "../db.js";
import { buildMcpContext, UnknownEventError, type McpPrincipal } from "./context.js";
import { lookUp, refusalFor, runOperation } from "./dispatch.js";
import { issuesOf, toToolError, type ToolError } from "./errors.js";
import { areasOf, findOperations } from "./find.js";
import type { Operation, Registry } from "./registry.js";
import { inputJsonSchema } from "./schema.js";
import { fit, MAX_RESULT_CHARS, page, project, shares } from "./trim.js";

export interface ToolContext {
  registry: Registry;
  principal: McpPrincipal;
  version: string;
}

interface ToolDefinition<Input> {
  name: string;
  title: string;
  description: string;
  annotations: Tool["annotations"];
  input: z.ZodType<Input>;
  run(input: Input, ctx: ToolContext): Promise<ToolAnswer>;
}

interface ToolAnswer {
  value: unknown;
  /** Goes before the value, as a picture. The only bytes a tool answers with. */
  png?: Uint8Array;
  failed?: boolean;
}

const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;

const eventField = z.string().min(1).describe("The event's nameId, as oxygen_events lists it");

const isError = (value: Operation | ToolError): value is ToolError => "code" in value;

/** Runs an operation the tool itself needs; the caller's rights apply as ever. */
async function own(ctx: ToolContext, path: string, event: string | null, input?: unknown): Promise<unknown> {
  const op = ctx.registry.operations.get(path);
  if (!op) throw new Error(`${path} is not described`);
  return runOperation(await buildMcpContext(ctx.principal, event), op, input);
}

/** The list of events leaves room for what else oxygen_events says. */
const EVENTS_ROOM = MAX_RESULT_CHARS - 10_000;

const events: ToolDefinition<{ event?: string; query?: string }> = {
  name: "oxygen_events",
  title: "Events",
  description:
    "Start here. Lists the events on this Oxygen instance and says what this connection may do. " +
    "With `event`, also what you may do in that event and whether its courses are released.",
  annotations: READ_ONLY,
  input: z
    .object({
      event: eventField.optional(),
      query: z.string().max(100).describe("Only events with this in their name or date (2026-05)").optional(),
    })
    .strict(),
  async run({ event, query }, ctx) {
    const all = (await own(ctx, "event.list", null)) as Record<string, unknown>[];
    const wanted = query?.trim().toLowerCase();
    const list = wanted ? all.filter((e) => `${String(e.name)} ${String(e.date)}`.toLowerCase().includes(wanted)) : all;
    // The owner is a person; event.list has the name for a connection that may read it.
    const { value: shown, truncated } = fit(list.map(({ owner: _owner, ...rest }) => rest), EVENTS_ROOM);
    const value: Record<string, unknown> = {
      instance: { name: "Oxygen", version: ctx.version },
      connection: { mode: "read-only", personalData: ctx.principal.people },
      total: list.length,
      events: shown,
      ...(truncated ? { truncated, hint: "Too many to list. Name a part of the event's name or date in query." } : {}),
    };
    if (event) {
      value.event = {
        nameId: event,
        capabilities: await own(ctx, "permission.myCapabilities", event),
        courseRelease: await own(ctx, "permission.courseRelease", event),
      };
    }
    return { value };
  },
};

const find: ToolDefinition<{ query?: string; area?: string; limit: number }> = {
  name: "oxygen_find",
  title: "Find an operation",
  description:
    "Searches the operations by English words, by area, or both. Answers with their names, one line each, and their risk. " +
    "Without either it lists the areas.",
  annotations: READ_ONLY,
  input: z
    .object({
      query: z.string().max(200).describe("Words for what you want to do, such as \"controls of a course\"").optional(),
      area: z.string().max(50).describe("Only this area: the part of an operation's name before the dot").optional(),
      limit: z.number().int().min(1).max(100).default(20).describe("The most operations to answer with"),
    })
    .strict(),
  async run({ query, area, limit }, { registry }) {
    const areas = areasOf(registry);
    if (!query && !area) return { value: { areas } };
    const found = findOperations(registry, query, area, limit);
    return { value: found.total > 0 ? found : { ...found, areas } };
  },
};

const describe: ToolDefinition<{ ops?: string[]; area?: string }> = {
  name: "oxygen_describe",
  title: "Describe operations",
  description:
    "What an operation does and the JSON Schema of its input. Name one or more operations, or an area for all of its operations. " +
    "Read this before running an operation you have not used.",
  annotations: READ_ONLY,
  input: z
    .object({
      ops: z.array(z.string().max(100)).min(1).max(30).describe("Names of operations, such as course.detail").optional(),
      area: z.string().max(50).describe("All operations of this area").optional(),
    })
    .strict()
    .refine((input) => input.ops || input.area, { message: "Give ops or area" }),
  async run({ ops, area }, { registry }) {
    const names = ops ?? [...registry.operations.values()].filter((op) => op.area === area).map((op) => op.path);
    if (names.length === 0) return { value: { error: `There is no area "${area}"`, areas: areasOf(registry) }, failed: true };
    const described = names.map((name) => {
      const op = lookUp(registry, name);
      if (isError(op)) return { op: name, error: op };
      const { summary, description, risk, data, looseInput, example } = op.meta;
      return {
        op: op.path,
        kind: op.type === "query" ? "read" : "edit",
        risk,
        data,
        summary,
        description,
        input: op.input ?? "none",
        inputOptional: op.input && op.inputOptional ? true : undefined,
        untyped: looseInput,
        example,
      };
    });
    const { value: shown, truncated, returned } = fit(described, MAX_RESULT_CHARS - 2_000);
    const cut = truncated ? { truncated, returned, hint: "Too long. Name fewer operations at a time." } : {};
    return { value: { operations: shown, ...cut }, failed: described.every((d) => "error" in d) };
  },
};

interface ReadCall {
  op: string;
  input?: unknown;
  event?: string;
  fields?: string[];
  limit?: number;
  offset?: number;
}

const read: ToolDefinition<{ event?: string; calls: ReadCall[] }> = {
  name: "oxygen_read",
  title: "Read",
  description:
    "Runs one or more read operations, in order. Each call names an operation from oxygen_find, with its input as oxygen_describe shows it. " +
    "Ask for the fields you need: long answers are cut.",
  annotations: READ_ONLY,
  input: z
    .object({
      event: eventField.optional(),
      calls: z
        .array(
          z
            .object({
              op: z.string().max(100).describe("The operation, such as course.list"),
              input: z.unknown().describe("Its input; leave it out when it takes none").optional(),
              event: eventField.describe("Another event than the one above").optional(),
              fields: z
                .array(z.string().min(1))
                .min(1)
                .max(50)
                .describe("Only these fields, as dot paths; lists are mapped through: [\"id\", \"controls.code\"]")
                .optional(),
              limit: z.number().int().min(1).max(5000).describe("The most items, when the answer is a list").optional(),
              offset: z.number().int().min(0).describe("How many items to skip, when the answer is a list").optional(),
            })
            .strict(),
        )
        .min(1)
        .max(20)
        .describe("What to read"),
    })
    .strict(),
  async run({ event, calls }, ctx) {
    const answers: { op: string; error?: ToolError; value?: unknown; total?: number; offset?: number }[] = [];
    for (const call of calls) {
      const op = lookUp(ctx.registry, call.op);
      const refused = isError(op)
        ? op
        : op.type !== "query" || op.meta.risk !== "read"
          ? { code: "NOT_A_READ", message: `${op.path} is not a read operation.` }
          : refusalFor(op, ctx.principal);
      if (refused || isError(op)) {
        answers.push({ op: call.op, error: refused ?? undefined });
        continue;
      }
      try {
        const trpc = await buildMcpContext(ctx.principal, call.event ?? event ?? null);
        const paged = page(await runOperation(trpc, op, call.input), call.limit, call.offset);
        answers.push({ op: op.path, ...paged, value: call.fields ? project(paged.value, call.fields) : paged.value });
      } catch (err) {
        answers.push({ op: op.path, error: errorOf(err) });
      }
    }
    const sizeOf = (value: unknown) => JSON.stringify(value)?.length ?? 0;
    if (sizeOf(answers.map(({ error }) => error)) > MAX_RESULT_CHARS / 3) {
      for (const { error } of answers) if (error?.issues) error.issues = error.issues.slice(0, 2);
    }
    const errors = sizeOf(answers.map(({ error }) => error));
    // The rest is for the frame around the answers.
    const room = shares(answers.map(({ value }) => sizeOf(value)), Math.max(0, MAX_RESULT_CHARS - errors - 6_000));
    const results = answers.map(({ op, error, value, total, offset }, i) => {
      if (error) return { op, error };
      const { value: result, ...cut } = fit(value, room[i]);
      return { op, total, offset, ...cut, result };
    });
    return { value: { results }, failed: answers.every((answer) => answer.error) };
  },
};

const render: ToolDefinition<{ event: string } & RenderAsk> = {
  name: "oxygen_render",
  title: "Picture of a printed map",
  description:
    "Shows a printed map as it prints, or a part of it larger: the map, the course, the texts and the description. " +
    "Look before and after a change of layout. A region is in millimetres on the paper, like mapFrame and the page objects of courseMap.get; regionMm with widthPx and heightPx in the answer say where a pixel lies.",
  annotations: READ_ONLY,
  input: renderAskSchema.extend({ event: eventField }).strict(),
  async run({ event, ...ask }, ctx) {
    const may = (await own(ctx, "permission.myCapabilities", event)) as string[];
    if (!may.includes("courses.view")) {
      return { value: { error: { code: "FORBIDDEN", message: "You may not see the courses of this event, or not yet." } }, failed: true };
    }
    try {
      const { png, ...facts } = await renderSheetPicture(prisma(), event, ask);
      return { png, value: { ...facts, bytes: png.byteLength } };
    } catch (err) {
      const refusal = renderRefusal(err);
      if (!refusal) console.error("[MCP ERROR]", err);
      return { value: { error: refusal ?? { code: "RENDER_FAILED", message: "The map could not be drawn. The server's log has the details." } }, failed: true };
    }
  },
};

function renderRefusal(err: unknown): ToolError | null {
  if (err instanceof RenderBusyError) return { code: "BUSY", message: err.message };
  if (err instanceof PicturesOffError) return { code: "NOT_OFFERED", message: err.message };
  if (err instanceof RenderInputError) return { code: "BAD_REQUEST", message: err.message };
  return null;
}

/** In the order a client lists them; the order never changes between calls. */
const TOOLS: readonly ToolDefinition<never>[] = [events, find, describe, read, render] as never;

export const TOOL_LIST: Tool[] = TOOLS.map(({ name, title, description, annotations, input }) => ({
  name,
  title,
  description,
  annotations,
  inputSchema: inputJsonSchema(input) as Tool["inputSchema"],
}));

function errorOf(err: unknown): ToolError {
  if (err instanceof UnknownEventError) return { code: "UNKNOWN_EVENT", message: err.message };
  // tRPC's own middleware has logged a TRPCError already.
  if (!(err instanceof TRPCError)) console.error("[MCP ERROR]", err);
  return toToolError(err);
}

function resultOf({ value, png, failed }: ToolAnswer): CallToolResult {
  const content: CallToolResult["content"] = [{ type: "text", text: JSON.stringify(value) }];
  if (png) content.unshift({ type: "image", mimeType: "image/png", data: Buffer.from(png).toString("base64") });
  return { content, ...(failed ? { isError: true } : {}) };
}

/** Null when there is no such tool. Never throws: the SDK would send the message to the client. */
export async function callTool(name: string, args: unknown, ctx: ToolContext): Promise<CallToolResult | null> {
  const tool = TOOLS.find((candidate) => candidate.name === name);
  if (!tool) return null;
  const parsed = tool.input.safeParse(args ?? {});
  if (!parsed.success) {
    const error = { code: "BAD_REQUEST", message: `The input of ${name} does not fit.`, issues: issuesOf(parsed.error) };
    return resultOf({ value: { error }, failed: true });
  }
  try {
    return resultOf(await tool.run(parsed.data, ctx));
  } catch (err) {
    return resultOf({ value: { error: errorOf(err) }, failed: true });
  }
}
