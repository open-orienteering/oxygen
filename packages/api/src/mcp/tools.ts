/** The tools a client sees (docs/system/mcp.md §4). */
import { randomUUID } from "node:crypto";
import type { CallToolResult, Tool } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type RenderAsk, renderAskSchema, RenderInputError, renderMaxDpi } from "../course-maps/render-limits.js";
import { PicturesOffError, RenderBusyError, renderSheetPicture } from "../course-maps/render-picture.js";
import { prisma } from "../db.js";
import { selectPrintPages } from "../course-maps/routes.js";
import { runBatch, BatchRefusedError, type WriteCall } from "./batch.js";
import { CONFIRM_CODE, runDanger, runPreview } from "./confirm.js";
import { writesOn } from "./config.js";
import { buildMcpContext, callerId, grantIdOf, type McpPrincipal } from "./context.js";
import { isRefusal, lookUp, refusalFor, runOperation, tickTheBox, unknownFieldsRefusal, WRITES_OFF } from "./dispatch.js";
import { errorOf, issuesOf, type ToolError } from "./errors.js";
import { areasOf, findOperations } from "./find.js";
import { FileError, loadFiles, openSlots, SLOT_MS } from "./file-store.js";
import { maxBytesOf, PURPOSES, UPLOAD_PATH, type FilePurpose } from "./files.js";
import { logCall, type McpClientInfo } from "./log.js";
import { confirmationReasons, REASON_TEXT } from "./race-day.js";
import { createRateLimiter } from "./public-guard.js";
import type { Registry } from "./registry.js";
import { inputJsonSchema, readableSchema } from "./schema.js";
import { fit, MAX_RESULT_CHARS, page, project, shares, sizeOf } from "./trim.js";

export interface ToolContext {
  registry: Registry;
  principal: McpPrincipal;
  /** Oxygen's own version. */
  version: string;
  client: McpClientInfo;
  /** Origins for what a client is told to open: where files are sent, and the web app. */
  addresses: { files: string; app: string };
}

interface ToolDefinition<Input> {
  name: string;
  title: string;
  description: string;
  annotations: Tool["annotations"];
  meta?: Tool["_meta"];
  input: z.ZodType<Input>;
  /** Writes its own rows in the call log, one per operation. */
  logsItself?: true;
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
  title: "List the events in Oxygen",
  description:
    "Start here. Lists the events on this Oxygen instance and says what this connection may do. " +
    "With `event`, also what you may do in that event, whether its courses are released and whether edits need a confirmation.",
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
      connection: {
        may: [...ctx.principal.scopes].filter((scope) => scope !== "people"),
        personalData: ctx.principal.scopes.has("people"),
        ...(ctx.principal.kind === "grant" ? { events: ctx.principal.events ? "only those listed here" : "all of the user's", approvedUntil: ctx.principal.approvedUntil.toISOString() } : {}),
      },
      total: list.length,
      events: shown,
      ...(truncated ? { truncated, hint: "Too many to list. Name a part of the event's name or date in query." } : {}),
    };
    if (event) {
      const { event: ref } = await buildMcpContext(ctx.principal, event);
      const why = await confirmationReasons(prisma(), ref!);
      value.event = {
        nameId: event,
        capabilities: await own(ctx, "permission.myCapabilities", event),
        courseRelease: await own(ctx, "permission.courseRelease", event),
        confirmEdits: { needed: why.length > 0, why: why.map((reason) => REASON_TEXT[reason]) },
      };
    }
    return { value };
  },
};

const find: ToolDefinition<{ query?: string; area?: string; limit: number }> = {
  name: "oxygen_find",
  title: "Look up what Oxygen can do",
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
  title: "Look up how an operation works",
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
      if (isRefusal(op)) return { op: name, error: op };
      const { summary, description, risk, data, looseInput, files, example } = op.meta;
      return {
        op: op.path,
        kind: op.type === "query" || risk === "read" ? "read" : "edit",
        risk,
        data,
        summary,
        description,
        input: op.input ? readableSchema(op.input, op.parser) : "none",
        // In the schema it is optional: the app's own pages may leave it out.
        baseVersionRequired: op.versionFields.length > 0 ? `${op.versionFields.map(({ path }) => path).join(", ")}: always give it, the row's version as you last read it` : undefined,
        inputOptional: op.input && op.inputOptional ? true : undefined,
        untyped: looseInput,
        // Each may be {"$file": id} instead of its content (oxygen_file).
        files: files && Object.fromEntries(Object.entries(files).map(([field, { takes }]) => [field, takes])),
        example,
      };
    });
    const { value: shown, truncated, returned } = fit(described, MAX_RESULT_CHARS - 2_000);
    const cut = truncated ? { truncated, returned, hint: "Too long. Name fewer operations at a time." } : {};
    return { value: { operations: shown, ...cut }, failed: described.every((d) => "error" in d) };
  },
};

const limitField = z.number().int().min(1).max(5000).describe("The most items, when the answer is a list").optional();
const offsetField = z.number().int().min(0).describe("How many items to skip, when the answer is a list").optional();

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
  title: "Read from Oxygen",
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
              limit: limitField,
              offset: offsetField,
            })
            .strict(),
        )
        .min(1)
        .max(20)
        .describe("What to read"),
    })
    .strict(),
  logsItself: true,
  async run({ event, calls }, ctx) {
    const batchId = randomUUID();
    const answers: { op: string; error?: ToolError; value?: unknown; total?: number; offset?: number }[] = [];
    for (const [batchIndex, call] of calls.entries()) {
      const started = Date.now();
      const op = lookUp(ctx.registry, call.op);
      const refused = isRefusal(op)
        ? op
        : op.meta.risk !== "read"
          ? { code: "NOT_A_READ", message: `${op.path} is not a read operation: ${op.meta.risk === "write" ? "oxygen_write" : "oxygen_danger"} runs it.` }
          : (refusalFor(op, ctx.principal) ?? unknownFieldsRefusal(op, call.input));
      const log = async (userId: string | null, error?: ToolError) =>
        logCall(
          {
            tool: "oxygen_read",
            client: ctx.client,
            userId,
            grantId: grantIdOf(ctx.principal),
            batchId,
            batchIndex,
            op: call.op,
            event: call.event ?? event,
            ...(isRefusal(op) ? {} : { risk: op.meta.risk, data: op.meta.data, args: call.input }),
          },
          { outcome: refused ? "refused" : error ? "error" : "ok", errorCode: error?.code, durationMs: Date.now() - started },
        );
      if (refused || isRefusal(op)) {
        answers.push({ op: call.op, error: refused ?? undefined });
        await log(await callerId(ctx.principal).catch(() => null), refused ?? undefined);
        continue;
      }
      let userId: string | null = null;
      try {
        const trpc = await buildMcpContext(ctx.principal, call.event ?? event ?? null);
        userId = trpc.user?.id ?? null;
        const paged = page(await runOperation(trpc, op, await loadFiles(prisma(), trpc, op, call.input)), call.limit, call.offset);
        answers.push({ op: op.path, ...paged, value: call.fields ? project(paged.value, call.fields) : paged.value });
        await log(userId);
      } catch (err) {
        const error = errorOf(err);
        answers.push({ op: op.path, error });
        await log(userId, error);
      }
    }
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

const PICTURES_A_MINUTE = 10;
const pictures = createRateLimiter({ limit: PICTURES_A_MINUTE, windowMs: 60_000 });

const render: ToolDefinition<{ event: string } & RenderAsk> = {
  name: "oxygen_render",
  title: "Picture of a printed map",
  description:
    "Shows a printed map as it prints, or a part of it larger: the map, the course, the texts and the description. " +
    "Look before and after a change of layout. A region is in millimetres on the paper, like mapFrame and the page objects of courseMap.get; regionMm with widthPx and heightPx in the answer say where a pixel lies.",
  annotations: READ_ONLY,
  input: renderAskSchema.extend({ event: eventField }).strict(),
  async run({ event, ...ask }, ctx) {
    if (!ctx.principal.scopes.has("render")) {
      return { value: { error: { code: "SCOPE", message: `This connection may not see pictures of maps.${tickTheBox(ctx.principal, "render")}` } }, failed: true };
    }
    const seconds = ctx.principal.kind === "grant" ? pictures.take(ctx.principal.grantId) : null;
    if (seconds !== null) return { value: { error: { code: "RATE_LIMIT", message: `A connection gets ${PICTURES_A_MINUTE} pictures a minute. Wait ${seconds} seconds.` } }, failed: true };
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

interface PdfAsk {
  file: "maps.pdf";
  maps?: number[];
  courses?: number[];
  classes?: number[];
}
type LinkAsk = PdfAsk | ({ file: "render.png" } & RenderAsk);

const seqs = (what: string) => z.array(z.number().int().positive()).min(1).max(200).describe(what).optional();

const file: ToolDefinition<{ event: string; upload?: { purpose: FilePurpose; names: string[] }; link?: LinkAsk }> = {
  name: "oxygen_file",
  title: "Send a file, or get its address",
  description:
    "Files do not go through a tool call. `upload` opens a place for each file and gives an address: send the file there with your shell " +
    "(curl -sS -T title.svg '<put>'), then write {\"$file\": \"<file>\"} in the input of the operation that takes it, " +
    "such as graphics.upload, course.importCourses or course.applyUploadedMap; oxygen_describe lists those fields under files. " +
    "`link` gives the address of a printed map as a PDF, for the user to open, or of a picture as oxygen_render makes it, to save as a file.",
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  input: z
    .object({
      event: eventField,
      upload: z
        .object({
          purpose: z.enum(["graphic", "courses", "map"]).describe("graphic: an SVG or PNG image. courses: courses from another program, as IOF XML, Purple Pen or OCAD. map: a map file, OCAD or OpenOrienteering Mapper"),
          names: z.array(z.string().trim().min(1).max(120)).min(1).max(50).describe("The files' names, one place for each"),
        })
        .strict()
        .describe("Files to send")
        .optional(),
      link: z
        .discriminatedUnion("file", [
          z
            .object({
              file: z.literal("maps.pdf"),
              maps: seqs("Printed maps, by seq in courseMap.list"),
              courses: seqs("All printed maps of these courses"),
              classes: seqs("The printed maps of these classes"),
            })
            .strict(),
          renderAskSchema.extend({ file: z.literal("render.png") }).strict(),
        ])
        .describe("A file to fetch")
        .optional(),
    })
    .strict()
    .refine((input) => !input.upload !== !input.link, { message: "Give upload or link, one of them" }),
  async run({ event, upload, link }, ctx) {
    const scopes = upload ? (["write"] as const) : link!.file === "render.png" ? (["read", "render"] as const) : (["read"] as const);
    const needs = scopes.find((scope) => !ctx.principal.scopes.has(scope));
    if (needs) {
      const error = upload && !writesOn() ? WRITES_OFF : { code: "SCOPE", message: `This connection may not do that: it lacks ${needs}.${tickTheBox(ctx.principal, needs)}` };
      return { value: { error }, failed: true };
    }
    const trpc = await buildMcpContext(ctx.principal, event);
    const may = (await own(ctx, "permission.myCapabilities", event)) as string[];
    const right = upload ? "courses.edit" : "courses.view";
    if (!may.includes(right)) {
      return { value: { error: { code: "FORBIDDEN", message: `You may not ${upload ? "edit" : "see"} the courses of this event, or not yet.` } }, failed: true };
    }
    if (link?.file === "render.png" && ctx.principal.kind === "grant") {
      return { value: { error: { code: "NOT_OFFERED", message: "A picture has no address here: what stands behind the login proxy, your shell cannot reach. oxygen_render shows it." } }, failed: true };
    }
    if (link) return { value: await linkTo(ctx.addresses.app, event, trpc.event!.id, link) };

    const { purpose, names } = upload!;
    const { takes } = PURPOSES[purpose];
    const slots = await openSlots(prisma(), { eventId: trpc.event!.id, userId: trpc.user?.id ?? null, grantId: grantIdOf(ctx.principal) }, purpose, names);
    return {
      value: {
        uploads: slots.map(({ id, name, token }) => ({ file: id, name, put: `${ctx.addresses.files}${UPLOAD_PATH}/${token}` })),
        takes,
        maxBytes: maxBytesOf(purpose),
        expiresAt: slots[0].expiresAt.toISOString(),
        next: `Send each file to its own address: curl -sS -T '<name>' '<put>'. It works once, within ${SLOT_MS / 60_000} minutes. Then use {"$file": "<file>"} within an hour; an edit that succeeds uses the file up.`,
      },
    };
  },
};

/** The address the web app itself opens, once it is known that it answers. */
async function linkTo(origin: string, event: string, eventId: bigint, { file: name, ...ask }: LinkAsk): Promise<unknown> {
  const query = new URLSearchParams();
  const add = (key: string, value: unknown) => value !== undefined && query.set(key, String(value));
  if (name === "render.png") {
    const { sheet, variant, region, dpi } = ask as RenderAsk;
    if (renderMaxDpi() === 0) throw new FileError({ code: "NOT_OFFERED", message: new PicturesOffError().message });
    if (!(await prisma().courseMap.findFirst({ where: { eventId, seq: sheet }, select: { id: true } }))) {
      throw new FileError({ code: "NOT_FOUND", message: `There is no printed map ${sheet} in this event. courseMap.list has them.` });
    }
    add("sheet", sheet);
    add("variant", variant);
    if (region) add("region", [region.x, region.y, region.width, region.height].join(","));
    add("dpi", dpi);
  } else {
    const { maps, courses, classes } = ask as PdfAsk;
    add("maps", maps);
    add("courses", courses);
    add("classes", classes);
    try {
      const pages = await selectPrintPages(prisma(), eventId, Object.fromEntries(query));
      if (pages.length === 0) throw new Error("There is no printed map in that selection");
    } catch (err) {
      // A plain Error is a word to the caller, as in the route; a database's is not.
      if ((err as Error).constructor !== Error) throw err;
      throw new FileError({ code: "BAD_REQUEST", message: (err as Error).message });
    }
  }
  const url = `${origin}/api/maps/${encodeURIComponent(event)}/${name}${query.size > 0 ? `?${query}` : ""}`;
  return name === "maps.pdf"
    ? { url, for: "the user", note: "Give the user this address to open in the browser. Do not fetch it yourself: the PDF holds the map as vectors, which stay here." }
    : { url, for: "your shell", note: "The same picture as oxygen_render shows. curl -sS -o map.png '<url>' saves it." };
}

const batchCall = z
  .object({
    op: z.string().max(100).describe("The operation, such as control.create"),
    input: z.unknown().describe("Its input, as oxygen_describe shows it").optional(),
    as: z
      .string()
      .regex(/^[a-z][A-Za-z0-9_]{0,31}$/)
      .describe("A label, so that later calls can refer to this one's answer")
      .optional(),
    fields: z.array(z.string().min(1)).min(1).max(50).describe("Only these fields of the answer, as dot paths").optional(),
  })
  .strict();

/** First in the input, so that it is the first a user sees when their client asks whether the call may run. */
const whatField = z
  .string()
  .trim()
  .min(10)
  .max(300)
  .describe("One plain sentence for the user, who reads it when asked to allow this call: what it changes, by name, and in which event. No operation names, ids or JSON. Example: \"Move control 45 to the boulder north of the path in Spring Sprint\"");

const write: ToolDefinition<{ what: string; event?: string; calls: WriteCall[]; validateOnly: boolean }> = {
  name: "oxygen_write",
  title: "Change something in Oxygen",
  description:
    "Runs one or more edit operations of risk \"write\", in order. Every input is checked first, and nothing runs when one does not fit. " +
    "Then each edit is saved at once, and the first that fails ends the batch: what was done before it stays done. " +
    "To use what an earlier call answered, label that call with `as` and write {\"$ref\": \"label.path\"} in place of a value: " +
    "{\"op\": \"control.create\", \"as\": \"c1\", …}, then {\"$ref\": \"c1.id\"}. " +
    "An edit whose input has a `baseVersion` must say there which version it was made from.",
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  input: z
    .object({
      what: whatField,
      event: eventField.optional(),
      calls: z
        .array(batchCall)
        .min(1)
        .max(50)
        .describe("The edits, in the order they are to run"),
      validateOnly: z.boolean().default(false).describe("Only check the inputs; nothing is run"),
    })
    .strict(),
  logsItself: true,
  async run({ event, calls, validateOnly }, ctx) {
    const value = await runBatch(ctx, event ?? null, calls, validateOnly);
    return { value, failed: value.failed > 0 };
  },
};

/** What is outside Oxygen or for instance admins is read here as well, and its lists can be long. */
const dangerCall = batchCall.extend({ limit: limitField, offset: offsetField });

const riskyCalls = z.array(dangerCall).min(1).max(50).describe("One operation, or several ordinary edits in the order they are to run");

const preview: ToolDefinition<{ what: string; event?: string; calls: WriteCall[] }> = {
  name: "oxygen_preview",
  title: "See what a risky step would do",
  description:
    "The step before oxygen_danger. For one operation of risk \"destructive\", \"external\" or \"admin\", and for ordinary edits while oxygen_events says that edits need a confirmation. " +
    "It changes nothing: it checks the calls, shows what they are about and what a deletion takes along, and gives a code for oxygen_danger that holds for some minutes. " +
    "On a signed-in connection it also gives the address of a page in Oxygen, where the user approves the step; give it to them.",
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: z.object({ what: whatField, event: eventField.optional(), calls: riskyCalls }).strict(),
  logsItself: true,
  async run({ what, event, calls }, ctx) {
    const value = await runPreview(ctx, event ?? null, calls, what);
    return { value, failed: "failed" in value && value.failed > 0 };
  },
};

const danger: ToolDefinition<{ what: string; event?: string; calls: WriteCall[]; confirm?: string }> = {
  name: "oxygen_danger",
  title: "Do something risky in Oxygen",
  description:
    "Runs what oxygen_preview showed, once the user has agreed: the same event and calls, with the code in `confirm`. Always preview first, tell the user what will happen, and never confirm on your own. " +
    "A query of risk \"external\" or \"admin\", and a dry run, needs no preview and no code: it is answered at once.",
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  // Claude Code asks the user on every call of the tool, also when it asks for nothing else.
  meta: { "anthropic/requiresUserInteraction": true },
  input: z
    .object({
      what: whatField,
      event: eventField.optional(),
      calls: riskyCalls,
      confirm: z.string().regex(CONFIRM_CODE).describe("The code of the preview, once the user has agreed").optional(),
    })
    .strict(),
  logsItself: true,
  async run({ what, event, calls, confirm }, ctx) {
    const value = await runDanger(ctx, event ?? null, calls, confirm, what);
    return { value, failed: "failed" in value && value.failed > 0 };
  },
};

/** In the order a client lists them; the order never changes between calls. */
const TOOLS: readonly ToolDefinition<never>[] = [events, find, describe, read, render, write, preview, danger, file] as never;

export const TOOL_LIST: Tool[] = TOOLS.map(({ name, title, description, annotations, meta, input }) => ({
  name,
  title,
  description,
  annotations,
  inputSchema: inputJsonSchema(input) as Tool["inputSchema"],
  ...(meta ? { _meta: meta } : {}),
}));

function resultOf({ value, png, failed }: ToolAnswer): CallToolResult {
  const content: CallToolResult["content"] = [{ type: "text", text: JSON.stringify(value) }];
  if (png) content.unshift({ type: "image", mimeType: "image/png", data: Buffer.from(png).toString("base64") });
  return { content, ...(failed ? { isError: true } : {}) };
}

const codeOf = (value: unknown) => (value as { error?: { code?: string } }).error?.code ?? "FAILED";

async function logTool(tool: string, args: unknown, ctx: ToolContext, started: number, error?: string, refused = false): Promise<void> {
  const userId = await callerId(ctx.principal).catch(() => null);
  const event = (args as { event?: unknown } | null)?.event;
  await logCall(
    { tool, client: ctx.client, userId, grantId: grantIdOf(ctx.principal), batchId: randomUUID(), event: typeof event === "string" ? event : null, args },
    { outcome: refused ? "refused" : error ? "error" : "ok", errorCode: error, durationMs: Date.now() - started },
  );
}

/** Null when there is no such tool. Never throws: the SDK would send the message to the client. */
export async function callTool(name: string, args: unknown, ctx: ToolContext): Promise<CallToolResult | null> {
  const tool = TOOLS.find((candidate) => candidate.name === name);
  if (!tool) return null;
  const started = Date.now();
  const parsed = tool.input.safeParse(args ?? {});
  if (!parsed.success) {
    const error = { code: "BAD_REQUEST", message: `The input of ${name} does not fit.`, issues: issuesOf(parsed.error) };
    // Not the input: what does not fit could be anything.
    await logTool(name, null, ctx, started, error.code, true);
    return resultOf({ value: { error }, failed: true });
  }
  try {
    const answer = await tool.run(parsed.data, ctx);
    if (!tool.logsItself) await logTool(name, parsed.data, ctx, started, answer.failed ? codeOf(answer.value) : undefined);
    return resultOf(answer);
  } catch (err) {
    const error = err instanceof BatchRefusedError ? err.error : errorOf(err);
    // The input of an operation is logged by what the operation says of it, which only its own row knows.
    const { event } = parsed.data as { event?: string };
    const refused = err instanceof BatchRefusedError;
    if (!(refused && err.logged)) await logTool(name, tool.logsItself ? { event } : parsed.data, ctx, started, error.code, refused);
    return resultOf({ value: { error }, failed: true });
  }
}
