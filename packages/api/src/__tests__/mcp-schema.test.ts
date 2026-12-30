import { describe, expect, it } from "vitest";
import { z } from "zod";
import { inputJsonSchema, looseLeaves, readableSchema, schemaHash, surfaceProjection, undescribedFields, unknownFields } from "../mcp/schema.js";

const missing = (input: z.ZodType) => undescribedFields(inputJsonSchema(input));
const loose = (input: z.ZodType) => looseLeaves(inputJsonSchema(input));
const hash = (input: z.ZodType) => schemaHash(inputJsonSchema(input), false);

describe("undescribedFields", () => {
  it("finds a description before and after the modifiers", () => {
    expect(
      missing(
        z.object({
          a: z.string().describe("a"),
          b: z.string().describe("b").optional(),
          c: z.string().optional().describe("c"),
          d: z.string().describe("d").nullable(),
          e: z.string().nullable().describe("e"),
          f: z.number().describe("f").default(1),
          bare: z.string(),
          bareNull: z.string().nullable(),
        }),
      ),
    ).toEqual(["bare", "bareNull"]);
  });

  it("goes into nested objects, arrays, tuples and records", () => {
    const point = z.object({ x: z.number().describe("x"), y: z.number() });
    expect(
      missing(
        z.object({
          at: point.describe("Where"),
          line: z.array(point).describe("Points"),
          pair: z.tuple([point]).describe("One"),
          byName: z.record(z.string(), point).describe("Each"),
        }),
      ),
    ).toEqual(["at.y", "line.[].y", "pair.[0].y", "byName.*.y"]);
  });

  it("exempts the tag of a discriminated union, not its other fields", () => {
    const shape = z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("circle"), radius: z.number() }),
      z.object({ kind: z.literal("line"), length: z.number().describe("mm") }),
    ]);
    expect(missing(z.object({ shape: shape.describe("Shape") }))).toEqual(["shape.radius"]);
    expect(
      missing(
        z.object({
          confirm: z.literal(true),
          mode: z.union([z.literal("fit"), z.literal("fill")]),
          alone: z.literal("x").nullable(),
        }),
      ),
    ).toEqual(["confirm", "mode", "alone"]);
  });

  it("ends on a recursive schema", () => {
    interface Node {
      name: string;
      kids: Node[];
    }
    const node: z.ZodType<Node> = z.lazy(() =>
      z.object({ name: z.string(), kids: z.array(node).describe("Children") }),
    );
    expect(missing(z.object({ root: node.describe("Root") })).length).toBeGreaterThan(0);
  });
});

describe("looseLeaves", () => {
  it("names the parts that take anything", () => {
    expect(
      loose(
        z.object({
          props: z.record(z.string(), z.unknown()).describe("Props"),
          any: z.any().optional().describe("Any"),
          noted: z.unknown().meta({ examples: [1] }),
          typed: z.string(),
        }),
      ),
    ).toEqual(["props.*", "any", "noted"]);
    expect(loose(z.object({ typed: z.union([z.string(), z.null()]) }))).toEqual([]);
  });
});

describe("inputJsonSchema", () => {
  it("refuses a type JSON has no form for", () => {
    expect(() => inputJsonSchema(z.object({ at: z.date() }))).toThrow();
  });
});

describe("schemaHash", () => {
  const base = z.object({ a: z.number().int().describe("A"), b: z.string().describe("B").optional() });

  it("moves with a field, a bound, a description and the optional root, not with the order", () => {
    const h = hash(base);
    expect(hash(z.object({ b: z.string().describe("B").optional(), a: z.number().int().describe("A") }))).toBe(h);
    expect(hash(base.extend({ c: z.string().describe("C") }))).not.toBe(h);
    expect(hash(z.object({ a: z.number().int().min(1).describe("A"), b: z.string().describe("B").optional() }))).not.toBe(h);
    expect(hash(z.object({ a: z.number().int().describe("A2"), b: z.string().describe("B").optional() }))).not.toBe(h);
    expect(schemaHash(inputJsonSchema(base), true)).not.toBe(h);
    expect(schemaHash(null, true)).toBeNull();
    expect(hash(z.object({ n: z.number().multipleOf(5) }))).not.toBe(hash(z.object({ n: z.number() })));
    const keyed = (keys: [string, ...string[]]) => hash(z.object({ r: z.partialRecord(z.enum(keys), z.string()) }));
    expect(keyed(["a", "b"])).not.toBe(keyed(["a", "c"]));
  });

  // A zod release that changes what it emits for these fails here, before it moves every line of the snapshot.
  it("projects a known schema to a known form", () => {
    const schema = inputJsonSchema(
      z.object({
        id: z.number().int().positive().describe("Number"),
        email: z.email().describe("Address"),
        kind: z.enum(["a", "b"]).default("a").describe("Kind"),
        name: z.string().max(9).nullable().describe("Name"),
        either: z.union([z.object({ x: z.number() }), z.string()]).describe("Either"),
        byKey: z.record(z.string(), z.number()).describe("By key"),
        pair: z.tuple([z.number(), z.number()]).describe("Pair"),
        both: z.intersection(z.object({ p: z.string() }), z.object({ q: z.string() })).describe("Both"),
      }),
    );
    expect(surfaceProjection(schema)).toMatchInlineSnapshot(`
      {
        "properties": {
          "both": {
            "description": "Both",
            "properties": {
              "p": {
                "type": "string",
              },
              "q": {
                "type": "string",
              },
            },
            "required": [
              "p",
              "q",
            ],
            "type": "object",
          },
          "byKey": {
            "additionalProperties": {
              "type": "number",
            },
            "description": "By key",
            "type": "object",
          },
          "either": {
            "anyOf": [
              {
                "properties": {
                  "x": {
                    "type": "number",
                  },
                },
                "required": [
                  "x",
                ],
                "type": "object",
              },
              {
                "type": "string",
              },
            ],
            "description": "Either",
          },
          "email": {
            "description": "Address",
            "type": "string",
          },
          "id": {
            "description": "Number",
            "exclusiveMinimum": 0,
            "type": "integer",
          },
          "kind": {
            "description": "Kind",
            "enum": [
              "a",
              "b",
            ],
            "type": "string",
          },
          "name": {
            "anyOf": [
              {
                "maxLength": 9,
                "type": "string",
              },
              {
                "type": "null",
              },
            ],
            "description": "Name",
          },
          "pair": {
            "description": "Pair",
            "items": false,
            "maxItems": 2,
            "minItems": 2,
            "prefixItems": [
              {
                "type": "number",
              },
              {
                "type": "number",
              },
            ],
            "type": "array",
          },
        },
        "required": [
          "both",
          "byKey",
          "either",
          "email",
          "id",
          "name",
          "pair",
        ],
        "type": "object",
      }
    `);
    expect(schemaHash(schema, false)).toMatchInlineSnapshot(`"95243e1923041f1c"`);
  });
});

describe("unknownFields", () => {
  const unknown = (input: z.ZodType, value: unknown) => unknownFields(inputJsonSchema(input), value);
  const site = z.object({ id: z.number(), at: z.object({ x: z.number() }).nullable().optional() });

  it("finds a field the schema does not have, at any depth", () => {
    expect(unknown(site, { id: 1, baseVersion: "1", at: { x: 1, z: 2 } })).toEqual(["baseVersion", "at.z"]);
    expect(unknown(z.object({ sites: z.array(site) }), { sites: [{ id: 1 }, { id: 2, ID: 3 }] })).toEqual(["sites[1].ID"]);
    expect(unknown(site, { id: 1, at: null })).toEqual([]);
    expect(unknown(site.optional(), undefined)).toEqual([]);
  });

  it("says nothing of a part that is open, or whose form a union decides", () => {
    expect(unknown(z.object({ any: z.unknown(), rec: z.record(z.string(), z.number()), open: z.looseObject({}) }), { any: { a: 1 }, rec: { b: 2 }, open: { c: 3 } })).toEqual([]);
    expect(unknown(z.object({ u: z.union([z.object({ a: z.number() }), z.object({ b: z.number() })]) }), { u: { c: 1 } })).toEqual([]);
  });

  it("reads the branch that a tag names, and both halves of an intersection", () => {
    const shape = z.discriminatedUnion("kind", [z.object({ kind: z.literal("dot"), x: z.number() }), z.object({ kind: z.literal("line"), x1: z.number() })]);
    const objects = z.object({ objects: z.array(z.preprocess((v) => v, shape)) });
    expect(unknown(objects, { objects: [{ kind: "dot", x: 1 }, { kind: "line", x1: 1, colour: "red" }] })).toEqual(["objects[1].colour"]);
    // Such as whiteoutRect, which a preprocess step still turns into a rectangle.
    expect(unknown(objects, { objects: [{ kind: "nope", y: 1 }, { y: 1 }] })).toEqual([]);
    const row = shape.and(z.object({ z: z.number().optional() }));
    expect(unknown(row, { kind: "dot", x: 1, z: 2 })).toEqual([]);
    expect(unknown(row, { kind: "dot", x: 1, zz: 2 })).toEqual(["zz"]);
  });

  it("passes over what the caller says it cannot see into", () => {
    expect(unknownFields(inputJsonSchema(site), { at: { $ref: "a.b" } }, (value) => typeof value === "object" && value !== null && "$ref" in value)).toEqual([]);
  });
});

describe("readableSchema", () => {
  const shown = (input: z.ZodType) => readableSchema(inputJsonSchema(input), input);

  it("leaves out the bounds every whole number has, and keeps the real ones", () => {
    expect(shown(z.object({ a: z.number().int(), b: z.number().int().min(0).max(9) })).properties).toEqual({
      a: { type: "integer" },
      b: { type: "integer", minimum: 0, maximum: 9 },
    });
  });

  it("writes a part that a long schema repeats only once", () => {
    const part = z.object(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`field${i}`, z.string().describe("A field with a description")])));
    const long = z.object({ one: part, two: part, three: part });
    const schema = shown(long);
    expect(JSON.stringify(schema).length).toBeLessThan(JSON.stringify(inputJsonSchema(long)).length / 2);
    expect(Object.keys(schema.$defs as object)).toHaveLength(1);
  });
});
