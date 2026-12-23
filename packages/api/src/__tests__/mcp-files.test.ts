/** Files in a call, without a database (docs/system/mcp.md §6.7). */
import { describe, expect, it } from "vitest";
import { encoded, filesIn, hashOfToken, isToken, mintToken, sniffFile, textOf, withFiles } from "../mcp/files.js";

const bytes = (text: string) => new Uint8Array(Buffer.from(text));
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);

describe("sniffFile", () => {
  it.each([
    ["png", PNG],
    ["ocd", new Uint8Array([0xad, 0x0c, 0, 0])],
    ["omap", bytes('<?xml version="1.0"?>\n<map xmlns="http://openorienteering.org/apps/mapper/xml/v2" version="9">')],
    ["svg", bytes('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ["svg", bytes('\uFEFF<?xml version="1.0"?>\n<!-- a <CourseData> --><!DOCTYPE svg [ <!ENTITY a "b>"> ]>\n<svg:svg xmlns:svg="x">')],
    ["svg", bytes('<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x.dtd"><svg>')],
    ["xml", bytes('<?xml version="1.0"?><CourseData iofVersion="3.0">')],
    ["xml", bytes("<course-scribe-event>")],
    ["xml", new Uint8Array([0xff, 0xfe, ...Buffer.from("<CourseData>", "utf16le")])],
  ])("knows %s by its content", (type, file) => {
    expect(sniffFile(file)).toBe(type);
  });

  it.each([["nothing", ""], ["a page", "<!DOCTYPE html><html><svg></svg></html>"], ["text", "CourseData"], ["another XML", "<ResultList/>"], ["an open comment", "<!-- <svg>"], ["half a PNG", "\x89PNG"]])(
    "refuses %s",
    (_what, text) => expect(sniffFile(bytes(text))).toBeNull(),
  );

  it("is quick with a head made to be slow", () => {
    const started = performance.now();
    for (const text of ["<!--", "<?", "<![", " "]) expect(sniffFile(bytes(text.repeat(200_000)))).toBeNull();
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

it("reads text in the encoding it names, and in UTF-8 when it names none or a wrong one", () => {
  expect(textOf(new Uint8Array(Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><a>Lång</a>', "latin1")))).toContain("Lång");
  expect(textOf(bytes("<a>Lång</a>"))).toBe("<a>Lång</a>");
  expect(textOf(bytes('<?xml version="1.0" encoding="none-such"?><a>Lång</a>'))).toContain("Lång");
  expect(encoded(bytes("Lång"), "text")).toBe("Lång");
  expect(encoded(PNG, "base64")).toBe(Buffer.from(PNG).toString("base64"));
});

describe("a file in an input", () => {
  const files = { data: { takes: ["png"], as: "base64" } } as const;

  it("is found wherever it stands, and belongs in a declared field only", () => {
    const input = { data: { $file: "a" }, other: { $file: "b" }, list: [{ data: { $file: "c" } }], not: { $file: "d", x: 1 }, nor: { $file: 1 } };
    expect(filesIn(input, files)).toEqual([
      { field: "data", id: "a", takes: files.data },
      { field: "other", id: "b", takes: null },
      { field: "list[0].data", id: "c", takes: null },
    ]);
    expect(filesIn({ constructor: { $file: "a" } }, files)).toMatchObject([{ takes: null }]);
    expect(filesIn(undefined)).toEqual([]);
  });

  it("is replaced by its content, or by something that stands in for it", () => {
    const input = { name: "x", data: { $file: "a" } };
    const uses = filesIn(input, files);
    expect(withFiles(input, uses, ({ id }) => `content of ${id}`)).toEqual({ name: "x", data: "content of a" });
    expect(typeof (withFiles(input, uses) as { data: unknown }).data).toBe("string");
    expect(input.data).toEqual({ $file: "a" });
  });

  it("a map file's stand-in has the form of a hash", () => {
    const map = { fileHash: { takes: ["ocd", "omap"], as: "mapSource" } } as const;
    const input = { fileHash: { $file: "a" } };
    expect(withFiles(input, filesIn(input, map))).toEqual({ fileHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
  });
});

it("mints tokens nobody guesses, and keeps their hash", () => {
  const [a, b] = [mintToken(), mintToken()];
  expect(isToken(a)).toBe(true);
  expect(a).not.toBe(b);
  for (const bad of ["", a.slice(1), `${a}x`, "../../etc/passwd"]) expect(isToken(bad)).toBe(false);
  expect(hashOfToken(a)).toMatch(/^[0-9a-f]{64}$/);
});
