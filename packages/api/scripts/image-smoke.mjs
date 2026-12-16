#!/usr/bin/env node
/**
 * Native-module smoke test for the production image (CI job "Docker image
 * smoke", docs/migrations/2026-11-dependency-upgrade.md). The API loads sharp and @resvg/resvg-js by
 * dynamic import only when a course graphic or print is rendered, so a broken
 * native binary would not stop the server from starting. This script loads
 * both, renders one SVG to PNG with resvg and resamples it with sharp, and
 * (slice M row M4) rasterises one PDF page with poppler's pdftocairo as the
 * image's user, the way flatten transparency does.
 *
 *   docker run --rm -w /app/packages/api <image> node scripts/image-smoke.mjs
 */
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const isPng = (b) => Buffer.from(b).subarray(0, 8).equals(PNG);

const { Resvg } = await import("@resvg/resvg-js");
const svg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">' +
  '<circle cx="32" cy="32" r="24" fill="none" stroke="#a626ff" stroke-width="4"/></svg>';
const rendered = new Resvg(svg).render().asPng();
if (!isPng(rendered)) throw new Error("resvg did not return a PNG");

const sharp = (await import("sharp")).default;
const resized = await sharp(rendered).resize(16, 16).png().toBuffer();
const meta = await sharp(resized).metadata();
if (!isPng(resized) || meta.width !== 16 || meta.height !== 16) {
  throw new Error(`sharp resample failed: ${JSON.stringify(meta)}`);
}

// M4: pdftocairo is in the image and runs as this user, into a TIFF sharp reads.
const { execFileSync } = await import("node:child_process");
const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
const { tmpdir } = await import("node:os");
const { join } = await import("node:path");
const dir = mkdtempSync(join(tmpdir(), "image-smoke-"));
const ops = "0 0 1 rg 0 0 36 36 re f";
const objs = [
  "<< /Type /Catalog /Pages 2 0 R >>",
  "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] /Contents 4 0 R >>",
  `<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`,
];
let body = "%PDF-1.4\n";
const offsets = [];
objs.forEach((o, i) => {
  offsets.push(body.length);
  body += `${i + 1} 0 obj\n${o}\nendobj\n`;
});
const xref = body.length;
body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
body += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
writeFileSync(join(dir, "page.pdf"), body);
execFileSync("pdftocairo", ["-tiff", "-tiffcompression", "none", "-singlefile", "-scale-to-x", "20", "-scale-to-y", "20", join(dir, "page.pdf"), join(dir, "page")]);
const tiff = await sharp(join(dir, "page.tif")).metadata();
rmSync(dir, { recursive: true, force: true });
if (tiff.width !== 20 || tiff.height !== 20) throw new Error(`pdftocairo raster failed: ${JSON.stringify(tiff)}`);

console.log(
  `image-smoke OK: node ${process.version}, sharp ${sharp.versions.sharp}, ` +
    `libvips ${sharp.versions.vips}, resvg PNG ${rendered.length} B, pdftocairo TIFF 20 × 20`,
);
