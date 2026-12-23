import { describe, expect, it } from "vitest";
import { z } from "zod";
import { inputJsonSchema, looseLeaves, schemaHash, surfaceProjection, undescribedFields } from "../mcp/schema.js";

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
          typed: z.string(),
        }),
      ),
    ).toEqual(["props.*", "any"]);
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
  });

  // A zod release that changes what it emits for these fails here, before it moves every line of the snapshot.
  it("projects a known schema to a known form", () => {
    const schema = inputJsonSchema(
      z.object({
        id: z.number().int().positive().describe("Number"),
        email: z.email().describe("Address"),
        kind: z.enum(["a", "b"]).default("a").describe("Kind"),
      }),
    );
    expect(surfaceProjection(schema)).toEqual({
      properties: {
        email: { description: "Address", type: "string" },
        id: { description: "Number", exclusiveMinimum: 0, type: "integer" },
        kind: { description: "Kind", enum: ["a", "b"], type: "string" },
      },
      required: ["email", "id"],
      type: "object",
    });
    expect(schemaHash(schema, false)).toMatchInlineSnapshot(`"515ea767462fe648"`);
  });
});
