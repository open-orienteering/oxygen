/** Graphic uploads (docs/course-maps.md, graphics): type, size and SVG safety. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { type MapRowContext, type PrintMapRow, defaultMapAppearance, resolveSheet, sheetForMapRow, sheetInputForMapRow, storedLayoutOf } from "@oxygen/shared";
import type { PrintSheet } from "@oxygen/shared/print";
import {
  validateGraphicUpload,
  MAX_GRAPHIC_UPLOAD_BYTES,
  parseRasterBox,
  keepJpeg,
  printAlpha,
  printImage,
  printPng,
  sheetGraphicIds,
} from "../course-maps/graphics.js";
import sharp from "sharp";
import { rasteriseSvgGraphic } from "../course-maps/pdf-page.js";
import { analyseSvg } from "../course-maps/svg-sanitize.js";

describe("graphic upload validation", () => {
  it("detects PNG by magic bytes and rejects empty or oversized files", () => {
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      Buffer.alloc(16),
    ]);
    expect(validateGraphicUpload(png)).toBe("image/png");
    expect(() => validateGraphicUpload(Buffer.alloc(0))).toThrow("empty");
    expect(() =>
      validateGraphicUpload(Buffer.alloc(MAX_GRAPHIC_UPLOAD_BYTES + 1)),
    ).toThrow("limited");
  });

  it("accepts self-contained SVG and rejects active or external content", () => {
    const good = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>`,
    );
    expect(validateGraphicUpload(good)).toBe("image/svg+xml");

    const cases: Array<[string, string]> = [
      [
        `<svg viewBox="0 0 1 1"><script>alert(1)</script></svg>`,
        "script",
      ],
      [
        `<svg viewBox="0 0 1 1"><rect onclick="x()" width="1" height="1"/></svg>`,
        "event handler",
      ],
      [
        `<svg viewBox="0 0 1 1"><image href="https://evil.example/x.png"/></svg>`,
        "external references",
      ],
      [`<svg><rect width="1" height="1"/></svg>`, "viewBox"],
      [`<p>not svg</p>`, "root element"],
    ];
    for (const [svg, reason] of cases) {
      expect(() => validateGraphicUpload(Buffer.from(svg))).toThrow(reason);
    }
  });

  it("accepts an Inkscape SVG with metadata and foreign namespaces", () => {
    const inkscape = Buffer.from(`<?xml version="1.0"?>
<!DOCTYPE svg>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 20 20">
  <metadata><rdf:RDF><rdf:Description/></rdf:RDF></metadata>
  <!-- club mark -->
  <circle cx="10" cy="10" r="8" fill="#336699"/>
</svg>`);
    expect(validateGraphicUpload(inkscape)).toBe("image/svg+xml");
  });

  it("accepts an SVG with width and height but no viewBox", () => {
    const svg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="12"><rect width="24" height="12"/></svg>`,
    );
    expect(validateGraphicUpload(svg)).toBe("image/svg+xml");
  });
});

describe("SVG graphic safety (parser-based validation, docs/course-maps.md \"SVG validation\")", () => {
  const NS = `xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"`;
  const svg = (inner: string, head = "") => Buffer.from(`${head}<svg ${NS} viewBox="0 0 10 10">${inner}</svg>`);
  const ent = (decls: string) => `<!DOCTYPE svg [${decls}]>`;
  const rect = `<rect width="1" height="1"/>`;

  it("refuses what the old pattern checks missed, and what a parser reads differently", () => {
    const cases: Array<[string, Buffer, string | RegExp]> = [
      // Comment / CDATA quote desync hiding a local-file image.
      ["an image after a comment holding a quote", svg(`<g><!-- " --><image href="/etc/hostname" width="1" height="1"/></g>`), "external references"],
      ["an image after CDATA holding a quote", svg(`<style><![CDATA[ a{content:"} ]]></style><image href="/etc/hostname" width="1" height="1"/>`), "external references"],
      ["an image after a CDATA holding a comment opener", svg(`<style><![CDATA[ <!-- ]]></style><image href="/etc/hostname"/><!-- -->`), "external references"],
      // Entities.
      ["a duplicate entity (last wins)", svg(`<image href="&u;"/>`, ent(`<!ENTITY u "#a"><!ENTITY u "http://host/x.png">`)), "custom entities"],
      ["a duplicate entity (first wins)", svg(`<image href="&u;"/>`, ent(`<!ENTITY u "http://host/x.png"><!ENTITY u "#a">`)), "custom entities"],
      ["a non-ASCII entity name", svg(`<image href="&é;"/>`, ent(`<!ENTITY é "http://host/x.png">`)), "custom entities"],
      ["an entity in text", svg(`<text>&x;</text>`, ent(`<!ENTITY x "a">`)), "custom entities"],
      ["an undeclared entity", svg(`<text>&nope;</text>`), "custom entities"],
      ["an entity expanding to markup", svg(`&x;`, ent(`<!ENTITY x "&#60;script>alert(1)&#60;/script>">`)), /custom entities|malformed|DOCTYPE/],
      ["an entity in xmlns that is undeclared", Buffer.from(`<svg xmlns="&nope;" viewBox="0 0 1 1"/>`), "custom entities"],
      // DOCTYPE shapes.
      ["a parameter entity", svg(``, ent(`<!ENTITY % p "x">`)), "DOCTYPE"],
      ["an external entity", svg(``, ent(`<!ENTITY x SYSTEM "file:///etc/passwd">`)), "DOCTYPE"],
      ["a public entity", svg(``, ent(`<!ENTITY x PUBLIC "a" "file:///etc/passwd">`)), "DOCTYPE"],
      ["an ATTLIST", svg(``, ent(`<!ATTLIST svg x CDATA "1">`)), "DOCTYPE"],
      ["an ELEMENT declaration", svg(``, ent(`<!ELEMENT svg ANY>`)), "DOCTYPE"],
      ["a NOTATION", svg(``, ent(`<!NOTATION n SYSTEM "x">`)), "DOCTYPE"],
      ["a comment-wrapped declaration after a decoy ]>", svg(``, ent(`<!-- ]> --><!ATTLIST svg x CDATA "1">`)), "DOCTYPE"],
      ["two DOCTYPEs", svg(``, `<!DOCTYPE svg><!DOCTYPE svg>`), "DOCTYPE"],
      // Prolog.
      ["a UTF-16 encoding declaration", Buffer.from(`<?xml version="1.0" encoding="UTF-16"?><svg ${NS} viewBox="0 0 1 1"/>`), "encoding"],
      ["a Latin-1 encoding declaration", Buffer.from(`<?xml version="1.0" encoding="ISO-8859-1"?><svg ${NS} viewBox="0 0 1 1"/>`), "encoding"],
      ["a control character", svg(`<text>a\u0001b</text>`), "control characters"],
      ["a NUL", svg(`<text>a\u0000b</text>`), "control characters"],
      ["a stylesheet instruction", svg(``, `<?xml-stylesheet href="#s" type="text/xsl"?>`), "processing instructions"],
      ["a processing instruction in the body", svg(`<?foo bar?>`), "processing instructions"],
      ["a second XML declaration", svg(``, `<?xml version="1.0"?><?xml version="1.0"?>`), "processing instructions"],
      ["ill-formed markup", Buffer.from(`<svg ${NS} viewBox="0 0 1 1"><g></svg>`), "malformed"],
      ["a bare ampersand", svg(`<text>a & b</text>`), "malformed"],
      // Elements.
      ["a script", svg(`<script>alert(1)</script>`), "script"],
      ["a script inside metadata", svg(`<metadata><script>alert(1)</script></metadata>`), "script"],
      ["a prefixed script", svg(`<s:script xmlns:s="http://www.w3.org/2000/svg">alert(1)</s:script>`), "script"],
      ["a script spelled in character data of a comment-free tag", svg(`<SCRIPT>alert(1)</SCRIPT>`), "SCRIPT"],
      ["iframe", svg(`<iframe src="#a"/>`), "iframe"],
      ["foreignObject", svg(`<foreignObject><p/></foreignObject>`), "foreignObject"],
      ["a handler element", svg(`<handler/>`), "handler"],
      ["a listener element", svg(`<listener/>`), "listener"],
      ["an xsl element", svg(`<xsl:stylesheet xmlns:xsl="urn:x"/>`), "XSLT"],
      ["the XSLT namespace", svg(`<g xmlns:q="http://www.w3.org/1999/XSL/Transform"/>`), "XSLT"],
      ["a non-svg root", Buffer.from(`<p>not svg</p>`), "root element"],
      // Attributes.
      ["an event handler", svg(`<rect onload="x()" width="1" height="1"/>`), "event handler"],
      ["an upper-case event handler", svg(`<rect ONCLICK="x()" width="1" height="1"/>`), "event handler"],
      ["a prefixed event handler", svg(`<rect x:onclick="x()" xmlns:x="urn:x"/>`), "event handler"],
      ["a javascript: href", svg(`<a href="javascript:alert(1)"/>`), "javascript"],
      ["a tab inside javascript:", svg(`<a href="java&#9;script:alert(1)"/>`), "javascript"],
      ["a newline inside javascript:", svg(`<a href="jav&#10;ascript:alert(1)"/>`), "javascript"],
      ["javascript: in an arbitrary attribute", svg(`<a title="x" xlink:title="javascript:alert(1)"/>`), "javascript"],
      ["vbscript:", svg(`<a title="vbscript:x"/>`), "javascript"],
      ["data:text in an attribute", svg(`<a title="data:text/html,x"/>`), "javascript"],
      ["a srcset", svg(`<image srcset="http://host/x.png 1x"/>`), "external references"],
      ["a srcset smuggling a second URL after a data image", svg(`<image srcset="data:image/png;base64,AAAA, http://host/x.png"/>`), "external references"],
      ["a formaction", svg(`<rect formaction="http://host/"/>`), "external references"],
      ["an action", svg(`<rect action="/x"/>`), "external references"],
      ["a ping", svg(`<a ping="http://host/"/>`), "external references"],
      ["a poster", svg(`<rect poster="x.png"/>`), "external references"],
      ["a background", svg(`<rect background="x.png"/>`), "external references"],
      ["an XHTML element", svg(`<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>`), "XHTML"],
      ["a prefixed XHTML element", svg(`<h:p xmlns:h="http://www.w3.org/1999/xhtml"/>`), "XHTML"],
      ["a script after an xpacket", svg(`<?xpacket begin="x"?><script/>`), "script"],
      ["a split javascript: scheme", svg(`<a xlink:href="java&#115;cript:alert(1)"/>`), "javascript"],
      ["a protocol-relative href", svg(`<image href="//host/x.png"/>`), "external references"],
      ["a path href", svg(`<image href="/etc/x.png"/>`), "external references"],
      ["a relative href", svg(`<image href="x.png"/>`), "external references"],
      ["an https xlink:href", svg(`<image xlink:href="https://host/x.png"/>`), "external references"],
      ["a src attribute", svg(`<image src="x.png"/>`), "external references"],
      ["an svg data href", svg(`<image href="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="/>`), "external references"],
      // Animations that set a link.
      ["<set> on href", svg(`<image href="#a"><set attributeName="href" to="http://host/x.png"/></image>`), "animations"],
      ["<animate> on xlink:href", svg(`<image href="#a"><animate attributeName="xlink:href" values="#a;http://host/x.png" dur="1s"/></image>`), "animations"],
      ["<set> on an event handler", svg(`<rect><set attributeName="onclick" to="x()"/></rect>`), "animations"],
      ["<animate> values to a URL", svg(`<rect><animate attributeName="fill" values="red;http://host/x" dur="1s"/></rect>`), "external references"],
      ["<animate> from a path", svg(`<rect><animate attributeName="fill" from="/etc/x" to="red" dur="1s"/></rect>`), "external references"],
      // CSS.
      ["a url() to a host", svg(`<rect fill="url(http://host/x)" width="1" height="1"/>`), "external references"],
      ["a url() to a path", svg(`<rect style="fill:url('/x')" width="1" height="1"/>`), "external references"],
      ["a CSS escape in a style attribute", svg(`<rect style="fill:\\75rl(http://host/x)" width="1" height="1"/>`), "external references"],
      ["a CSS escape in a presentation attribute", svg(`<rect fill="\\75rl(http://host/x)" width="1" height="1"/>`), "external references"],
      ["a CSS escape in a style element", svg(`<style>.a{fill:\\75rl(http://host/x)}</style>`), "external references"],
      ["a CSS escape spelling @import", svg(`<style>@\\69mport "x.css";</style>`), "@import"],
      ["a closing tag with a space", svg(`<style>.a{fill:url(http://host/x)}</style ><rect/>`), "external references"],
      ["a prefixed style element", svg(`<s:style xmlns:s="http://www.w3.org/2000/svg">.a{fill:url(http://host/x)}</s:style>`), "external references"],
      ["a url() hidden after an escaped comment opener", svg(`<style>.a{content:\\/* ; fill:url(http://host/x)} /* */</style>`), "external references"],
      ["an unterminated url(", svg(`<style>.a{fill:url(http://host/x}</style>`), "external references"],
      ["@import", svg(`<style>@import "x.css";</style>`), "@import"],
      ["@import inside CDATA", svg(`<style><![CDATA[@import "x.css";]]></style>`), "@import"],
      ["image-set()", svg(`<style>.a{background:image-set("x.png" 1x)}</style>`), "image-set"],
      ["expression()", svg(`<rect style="width:expression(alert(1))"/>`), "expression"],
      ["javascript: in CSS", svg(`<style>.a{background:url(javascript:alert(1))}</style>`), "javascript"],
      ["a url() whose entity-free value is an svg data URL", svg(`<rect style="fill:url(data:image/svg+xml;base64,AAAA)"/>`), "external references"],
      // Final-review round: offsets shifted by a character whose lower case is longer (U+0130).
      ["a url() after characters whose lower case is longer", svg(`<rect style="font-family:'${"\u0130".repeat(17)}';fill:url(http://evil.com/a#b)"/>`), "external references"],
      ["the same in a style element", svg(`<style>.a{font-family:'${"\u0130".repeat(17)}';fill:url(http://evil.com/a#b)}</style>`), "external references"],
      // An entity value is a namespace URI only: no references, no markup, bounded.
      ["an entity value holding a character reference", Buffer.from(`<!DOCTYPE svg [<!ENTITY ns "http://www.w3.org/1999/xht&#109;l">]><svg xmlns="http://www.w3.org/2000/svg" xmlns:h="&ns;"><h:p/></svg>`), "DOCTYPE"],
      ["an overlong entity value", svg(``, ent(`<!ENTITY a "${"x".repeat(600)}">`)), "DOCTYPE"],
      ["an element nested inside a style element", svg(`<style><style>.a{fill:red}</style></style>`), "elements inside a style element"],
      ["many small namespace declarations expanding past the document budget", Buffer.from(`<!DOCTYPE svg [<!ENTITY e "${"x".repeat(500)}">]><svg xmlns="http://www.w3.org/2000/svg">${`<g xmlns:q="&e;&e;&e;&e;"/>`.repeat(40)}</svg>`), "overlong namespace"],
      // Only ASCII whitespace is ignored in a URL: a browser reads these as relative URLs.
      ["an href after a no-break space", svg(`<use href="\u00a0#a"/>`), "external references"],
      ["an href after a byte-order mark", svg(`<use href="\ufeff#a"/>`), "external references"],
      ["an href after a line separator", svg(`<use href="\u2028#a"/>`), "external references"],
      ["many references expanding a namespace declaration", Buffer.from(`<!DOCTYPE svg [<!ENTITY a "${"x".repeat(500)}">]><svg xmlns="http://www.w3.org/2000/svg" xmlns:q="${"&a;".repeat(50)}"/>`), "overlong namespace"],
    ];
    for (const [name, data, reason] of cases) {
      expect(() => validateGraphicUpload(data), name).toThrow(reason);
    }
  });

  it("accepts local references, embedded rasters and fonts, and the exporters' documents", () => {
    const png = "data:image/png;base64,iVBORw0KGgo=";
    expect(validateGraphicUpload(svg(`<defs><linearGradient id="a"/></defs><use xlink:href="#a"/><rect fill="url(#a)" width="1" height="1"/>`))).toBe("image/svg+xml");
    expect(validateGraphicUpload(svg(`<image href="${png}" width="1" height="1"/>`))).toBe("image/svg+xml");
    expect(validateGraphicUpload(svg(`<image xlink:href='data:image/jpeg;charset=x;base64,/9j/4AAQ' width="1" height="1"/>`))).toBe("image/svg+xml");
    expect(validateGraphicUpload(svg(`<use href= "#a"/><use xlink:href ='#a'/>`))).toBe("image/svg+xml");
    expect(validateGraphicUpload(svg(`<rect fill="url(&quot;#c&quot;)" width="1" height="1"/>`))).toBe("image/svg+xml");
    expect(validateGraphicUpload(svg(`<style>@font-face{font-family:F;src:url(data:font/woff2;base64,d09GMg==)}@font-face{font-family:G;src:url(data:application/font-woff;base64,d09GRg==)}@font-face{font-family:H;src:url('data:application/x-font-ttf;base64,AAEAAA==')}@font-face{font-family:I;src:url(data:application/octet-stream;charset=binary;base64,T1RUTw==)}</style>`))).toBe("image/svg+xml");
    expect(validateGraphicUpload(svg(`<style><![CDATA[@font-face{font-family:I;src:url(data:font/otf;base64,T1RUTw==)}]]></style>`))).toBe("image/svg+xml");
    expect(validateGraphicUpload(svg(`<text>the src=x note, url(http://host/x) and javascript: are text</text>`))).toBe("image/svg+xml");
    expect(validateGraphicUpload(svg(`<text style="font-family:'Foo\\ Bar'">x</text><text style='font-family:"Foo\\ Bar"'>y</text>`))).toBe("image/svg+xml");
    // Labels that merely mention "data: text" are not URLs.
    expect(validateGraphicUpload(svg(`<g data-name="Metadata: Text layer" inkscape:label="Data: text" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape">${rect}</g>`))).toBe("image/svg+xml");
    // Line-wrapped base64 in an embedded raster.
    expect(validateGraphicUpload(svg(`<image href="data:image/png;base64,iVBO\n  Rw0KGgo=" width="1" height="1"/>`))).toBe("image/svg+xml");
    expect(validateGraphicUpload(svg(`<style>.a{fill:#c00}</style><rect style="fill:#c00" width="1" height="1"/>`))).toBe("image/svg+xml");
    expect(validateGraphicUpload(svg(`<rect><animate attributeName="fill" values="red;#00f" dur="1s"/></rect>`))).toBe("image/svg+xml");
    // A comment, even one holding markup, is dropped, not read.
    expect(validateGraphicUpload(svg(`<!-- <script>alert(1)</script> -->${rect}`))).toBe("image/svg+xml");
    // Illustrator: namespace entities in xmlns values, a PUBLIC doctype, a CDATA style.
    const illustrator = Buffer.from(`<?xml version="1.0" encoding="utf-8"?>
<!-- Generator: Adobe Illustrator 27 -->
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [
  <!ENTITY ns_extend "http://ns.adobe.com/Extensibility/1.0/">
  <!ENTITY ns_ai "http://ns.adobe.com/AdobeIllustrator/10.0/">
  <!ENTITY ns_svg "http://www.w3.org/2000/svg">
  <!ENTITY ns_xlink "http://www.w3.org/1999/xlink">
]>
<svg version="1.1" xmlns:x="&ns_extend;" xmlns:i="&ns_ai;" xmlns="&ns_svg;" xmlns:xlink="&ns_xlink;" viewBox="0 0 100 50" i:viewOrigin="0 0">
<style type="text/css"><![CDATA[ .st0{fill:#FF0000;} ]]></style>
<rect class="st0" width="100" height="50"/></svg>`);
    const out = analyseSvg(illustrator);
    expect(out.canonical).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(out.canonical).not.toContain("&ns_");
    expect(out.canonical).not.toContain("DOCTYPE");
    // Inkscape: RDF metadata and foreign namespaces; OCAD-style plain document.
    expect(validateGraphicUpload(Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<svg xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:cc="http://creativecommons.org/ns#" xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:svg="http://www.w3.org/2000/svg" xmlns="http://www.w3.org/2000/svg" xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" viewBox="0 0 20 20" inkscape:version="1.2">
<sodipodi:namedview id="nv" inkscape:zoom="1"/>
<metadata id="m"><rdf:RDF><cc:Work rdf:about=""><dc:format>image/svg+xml</dc:format></cc:Work></rdf:RDF></metadata>
<g inkscape:label="Layer 1"><circle cx="10" cy="10" r="8"/></g></svg>`))).toBe("image/svg+xml");
  });

  it("accepts Illustrator XMP packets, dropping them from the canonical text", () => {
    const xmp = `<?xml version="1.0" encoding="utf-8"?>\n<svg ${NS} viewBox="0 0 10 10"><metadata><?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/></x:xmpmeta><?xpacket end="w"?></metadata><rect width="1" height="1"/></svg>`;
    const out = analyseSvg(Buffer.from(xmp));
    expect(out.canonical).not.toContain("xpacket");
    expect(out.canonical).toContain("<rect");
  });

  it("validates adversarial inputs in linear time (no regex backtracking)", () => {
    const n = 100_000;
    const inputs: Array<[string, string]> = [
      ["spaces after url(", `<rect style="fill:url(${" ".repeat(n)}"/>`],
      ["spaces then an unclosed quote", `<rect style="fill:url(${" ".repeat(n)}'"/>`],
      ["many url( openers", `<style>${"url( ".repeat(n / 5)}</style>`],
      ["many ampersands", `<text>${"&a".repeat(n / 2)}</text>`],
      ["long entity-like run", `<text>&${"a".repeat(n)}</text>`],
      ["many backslashes", `<rect style="${"\\".repeat(n / 2)}"/>`],
      ["many comment openers", `<style>${"/*".repeat(n / 2)}</style>`],
      ["a long width", `<g width="${" ".repeat(n)}x"/>`],
      ["deep nesting", "<g>".repeat(n / 10) + "</g>".repeat(n / 10)],
    ];
    for (const [name, inner] of inputs) {
      const t0 = performance.now();
      try {
        validateGraphicUpload(svg(inner));
      } catch {
        // refused or accepted: only the time matters
      }
      expect(performance.now() - t0, name).toBeLessThan(500);
    }
    const t0 = performance.now();
    expect(() => validateGraphicUpload(Buffer.from(`<svg ${NS} width="${" ".repeat(n)}"/>`))).toThrow();
    expect(performance.now() - t0).toBeLessThan(500);
  });

  it("what is rendered is the re-serialised tree: a stored graphic that no longer validates renders as nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "svg-local-"));
    try {
      const file = join(dir, "secret.png");
      const sharp = (await import("sharp")).default;
      writeFileSync(file, await sharp({ create: { width: 8, height: 8, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } }).png().toBuffer());
      const payload = Buffer.from(`<svg ${NS} viewBox="0 0 8 8"><g><!-- " --><image href="${file}" width="8" height="8"/></g></svg>`);
      expect(() => validateGraphicUpload(payload)).toThrow("external references");
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const png = await rasteriseSvgGraphic(payload, 8, 8);
      expect(warn).toHaveBeenCalled();
      warn.mockRestore();
      const raw = await sharp(png).ensureAlpha().raw().toBuffer();
      expect(raw.every((v) => v === 0)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the canonical text keeps what draws and drops what was only markup", () => {
    const out = analyseSvg(svg(`<!-- note --><text x="1" y="2">a &amp; b &lt; <![CDATA[c < d]]></text>`));
    expect(out.canonical).toBe(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10"><text x="1" y="2">a &amp; b &lt; c &lt; d</text></svg>`);
    expect(out.viewBox).toBe("0 0 10 10");
  });
});

describe("print.png's box (docs/course-print.md §8.5)", () => {
  it("takes integers 1–4096 for both sides, else the 400 message", () => {
    expect(parseRasterBox("473", "236")).toEqual([473, 236]);
    expect(parseRasterBox("1", "4096")).toEqual([1, 4096]);
    for (const [w, h] of [[undefined, undefined], ["10", undefined], ["0", "10"], ["4097", "10"], ["1.5", "2"], ["-3", "2"], ["ten", "2"], ["", "2"], ["1e3", "2"]] as const) {
      expect(parseRasterBox(w, h)).toBe("w and h must be integers 1–4096 for an SVG graphic");
    }
  });
});

describe("the graphics a print needs (docs/course-print.md §8.5)", () => {
  // Regression: an image course object's graphic was not loaded (docs/bugfixes/course-object-image-print.md).
  it("collects page objects' and image course objects' graphics, once each, ascending", () => {
    const sheet = (objects: unknown[], courseObjects?: unknown[]) =>
      ({ objects, course: courseObjects ? { objects: courseObjects } : {} }) as unknown as PrintSheet;
    const sheets = [
      sheet([{ kind: "image", graphicId: 9 }, { kind: "text" }], [{ kind: "image", props: { graphicId: 4 } }, { kind: "whiteout", props: {} }]),
      sheet([{ kind: "image", graphicId: 4 }]),
      sheet([], [{ kind: "image", props: { graphicId: 12, crop: { x: 0, y: 0, width: 1, height: 1 } } }]),
    ];
    expect(sheetGraphicIds(sheets)).toEqual([4, 9, 12]);
    expect(sheetGraphicIds([sheet([])])).toEqual([]);
  });

  // K4b: the job's graphics come from the resolved sheet, so they follow the read rule (course-print.md §5).
  it("a map with its own layout needs the graphics its layout draws, not those of its template or its earlier objects", () => {
    const image = (id: string, graphicId: number) => ({ id, anchor: "page", kind: "image", graphicId, x: 10, y: 10, width: 20, height: 10 });
    const control = { id: "A", seq: 1, codes: "31", name: "", status: "ok", kind: "control", xpos: 0, ypos: 0 };
    const ctx: MapRowContext = { event: { name: "Test", date: new Date("2026-10-24T00:00:00Z") }, allControls: [control], mapInfo: { scale: 10000, meridianTiltDeg: 0 } };
    const legacy: PrintMapRow = {
      name: "All",
      kind: "all_controls",
      overrides: {},
      objects: [image("earlier", 4)],
      windowCenter: null,
      template: {
        paper: "A4",
        orientation: "portrait",
        paperWidthMm: null,
        paperHeightMm: null,
        printScale: 10000,
        settings: { printMarginMm: 3, mapFrame: { x: 8, y: 8, width: 194, height: 281 }, description: { visible: true, x: 150, y: 12, cellSizeMm: 6 }, appearance: defaultMapAppearance },
        objects: [image("template", 9)],
      },
      course: null,
    };
    expect(sheetGraphicIds([sheetForMapRow(legacy, ctx)])).toEqual([4, 9]);
    const own = storedLayoutOf(resolveSheet(sheetInputForMapRow(legacy, ctx)).layout.document);
    const flat: PrintMapRow = { ...legacy, layout: { ...own, objects: [image("own", 12)] } };
    expect(sheetGraphicIds([sheetForMapRow(flat, ctx)])).toEqual([12]);
    // Its layout carries what the merge drew until an object is removed.
    expect(sheetGraphicIds([sheetForMapRow({ ...legacy, layout: own }, ctx)])).toEqual([4, 9]);
  });
});

describe("printPng (M2, docs/course-print.md §6.3, §8.5)", () => {
  const png = async () => new Uint8Array(await sharp({ create: { width: 120, height: 60, channels: 4, background: { r: 200, g: 0, b: 0, alpha: 0.5 } } }).png().toBuffer());

  it("resamples to exactly the box with 4 channels; a transparent pixel stays transparent", async () => {
    const clear = new Uint8Array(await sharp({ create: { width: 40, height: 20, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer());
    const out = await printPng(clear, [10, 5]);
    const { data, info } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height, info.channels]).toEqual([10, 5, 4]);
    expect(data[3]).toBe(0);
    const meta = await sharp(await printPng(await png(), [30, 15])).metadata();
    expect([meta.width, meta.height, meta.channels]).toEqual([30, 15, 4]);
  });

  it("no box, or a box at least the stored size, gives the stored bytes; equal input gives equal bytes", async () => {
    const data = await png();
    expect(await printPng(data, undefined)).toBe(data);
    expect(await printPng(data, [120, 60])).toBe(data);
    expect(await printPng(data, [200, 100])).toBe(data);
    expect(Buffer.from(await printPng(data, [30, 15])).equals(Buffer.from(await printPng(data, [30, 15])))).toBe(true);
  });
});

describe("printImage / printAlpha (M3, docs/course-print.md §6.3 \"Encoding by content\")", () => {
  // A seeded photo-like image: smooth gradients plus noise, as a painted artwork.
  const photo = async (w: number, h: number, alpha?: (x: number, y: number) => number) => {
    const px = Buffer.alloc(w * h * 4);
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 16) & 31;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      px[i] = (x * 255) / w + rnd(); px[i + 1] = (y * 255) / h + rnd(); px[i + 2] = 128 + rnd() * 2;
      px[i + 3] = alpha ? alpha(x, y) : 255;
    }
    return new Uint8Array(await sharp(px, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer());
  };
  const flat = async (w: number, h: number, a = 1) =>
    new Uint8Array(await sharp({ create: { width: w, height: h, channels: 4, background: { r: 0, g: 90, b: 200, alpha: a } } }).png().toBuffer());

  it("keepJpeg: JPEG + alpha under half the lossless size", () => {
    expect(keepJpeg({ jpeg: 40, alpha: 9, lossless: 100 })).toBe(true);
    expect(keepJpeg({ jpeg: 40, alpha: 10, lossless: 100 })).toBe(false);
  });

  it("a photo at Draft and High is a baseline sRGB JPEG, Draft smaller; Original is printPng's PNG", async () => {
    const data = await photo(700, 500);
    const high = await printImage(data, undefined, "high");
    const draft = await printImage(data, undefined, "draft");
    expect(high.mime).toBe("image/jpeg");
    expect(draft.mime).toBe("image/jpeg");
    expect(high.alpha).toBeUndefined();
    expect(draft.data.length).toBeLessThan(high.data.length);
    const meta = await sharp(high.data).metadata();
    expect([meta.width, meta.height, meta.channels, meta.isProgressive, meta.chromaSubsampling]).toEqual([700, 500, 3, false, "4:4:4"]);
    expect((await sharp(draft.data).metadata()).chromaSubsampling).toBe("4:2:0");
    expect(await printImage(data, undefined, "original")).toEqual({ mime: "image/png", data });
    expect(await printImage(data, undefined, undefined)).toEqual({ mime: "image/png", data });
  });

  it("a flat logo, flat transparent door art, and an image under 0.25 MP stay lossless PNG", async () => {
    for (const data of [await flat(700, 500), await flat(700, 500, 0.4), await photo(400, 400)]) {
      const out = await printImage(data, undefined, "high");
      expect(out.mime).toBe("image/png");
      expect(out.data).toBe(data);
    }
  });

  it("the box is applied first: a big photo boxed under 0.25 MP is lossless", async () => {
    const out = await printImage(await photo(1000, 600), [500, 300], "high");
    expect(out.mime).toBe("image/png");
    expect((await sharp(out.data).metadata()).width).toBe(500);
  });

  it("a photo with alpha: JPEG plus an exact grey alpha (printAlpha's bytes); a half-transparent pixel's colour is not darkened", async () => {
    const data = await photo(700, 500, (x) => (x < 100 ? 128 : x < 120 ? 0 : 255));
    const out = await printImage(data, [600, 428], "high");
    expect(out.mime).toBe("image/jpeg");
    expect(out.alpha).toBeDefined();
    expect(Buffer.from(out.alpha!).equals(Buffer.from((await printAlpha(data, [600, 428]))!))).toBe(true);
    // An 8-bit grey PNG (colour type 0), as the PDF writer takes it.
    expect([out.alpha![24], out.alpha![25], out.alpha![28]]).toEqual([8, 0, 0]);
    const a = await sharp(out.alpha!).toColourspace("b-w").raw().toBuffer({ resolveWithObject: true });
    expect(a.info.channels).toBe(1);
    const ref = await sharp(await printPng(data, [600, 428])).raw().toBuffer({ resolveWithObject: true });
    for (let p = 0; p < 600 * 428; p += 997) expect(a.data[p]).toBe(ref.data[p * 4 + 3]);
    // Colour at a 50 % pixel stays near the image's own colour (not flattened onto black).
    const rgb = await sharp(out.data).raw().toBuffer();
    expect(Math.abs(rgb[2 * 3 + 2] - ref.data[2 * 4 + 2])).toBeLessThan(24);
    expect(rgb[2 * 3 + 2]).toBeGreaterThan(100);
  });

  it("a nearly opaque painting (alpha 188–255, most 255) is a JPEG with its exact alpha", async () => {
    const data = await photo(700, 500, (x, y) => (y < 50 ? 188 + (x % 68) : 255));
    const out = await printImage(data, undefined, "high");
    expect(out.mime).toBe("image/jpeg");
    const a = await sharp(out.alpha!).toColourspace("b-w").raw().toBuffer();
    expect(a[0]).toBe(188);
    expect(a[700 * 100]).toBe(255);
  });

  it("printAlpha: null when opaque; equal bytes twice from printImage", async () => {
    const data = await photo(700, 500);
    expect(await printAlpha(data, undefined)).toBeNull();
    const a = await printImage(data, undefined, "high"), b = await printImage(data, undefined, "high");
    expect(Buffer.from(a.data).equals(Buffer.from(b.data))).toBe(true);
  });
});
