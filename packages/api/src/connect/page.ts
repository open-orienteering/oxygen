/**
 * What the pages under `/api/connect` share (docs/system/mcp.md §9.4). They are
 * made here and not by the web app: a navigation under `/api` always reaches the
 * login proxy, their headers are their own, and they need no script.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";

export type Lang = "en" | "sv";

/** Swedish where the browser puts it before English; the web app's own choice is not sent along. */
export function langOf(req: Pick<FastifyRequest, "headers">): Lang {
  const wanted = (req.headers["accept-language"] ?? "")
    .split(",")
    .map((entry) => {
      const [tag, ...params] = entry.trim().toLowerCase().split(";");
      const q = Number(params.find((param) => param.trim().startsWith("q="))?.split("=")[1] ?? 1);
      return { lang: tag.split("-")[0], q: Number.isNaN(q) ? 0 : q };
    })
    .filter(({ lang, q }) => q > 0 && (lang === "sv" || lang === "en"))
    .sort((a, b) => b.q - a.q);
  return wanted[0]?.lang === "sv" ? "sv" : "en";
}

/** Markup that is safe to put into a page. */
export class Html {
  constructor(readonly text: string) {}
}

type Part = Html | string | number | null | false | readonly Part[];

const escaped = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const textOf = (part: Part): string => (part instanceof Html ? part.text : Array.isArray(part) ? part.map(textOf).join("") : part === null || part === false ? "" : escaped(String(part)));

/** A template whose values are escaped, unless they are markup made here too. */
export const html = (strings: TemplateStringsArray, ...parts: Part[]) => new Html(strings.reduce((made, string, i) => made + textOf(parts[i - 1]) + string));

const STYLE = new Html(`
:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;background:#f1f5f9;color:#0f172a;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:34rem;margin:2.5rem auto;padding:2rem;background:#fff;border:1px solid #e2e8f0;border-radius:1rem;box-shadow:0 1px 3px #0f172a14}
@media(max-width:36rem){main{margin:0;border:0;border-radius:0;min-height:100vh;padding:1.25rem}}
.brand{margin:0 0 1.25rem;color:#64748b;font-size:.875rem;font-weight:600}
h1{margin:0 0 .75rem;font-size:1.5rem;line-height:1.25;overflow-wrap:anywhere}
h2{margin:1.5rem 0 .5rem;font-size:1rem}
p{margin:.5rem 0;overflow-wrap:anywhere}
.small{color:#475569;font-size:.875rem}
.warn{padding:.75rem 1rem;background:#fffbeb;border:1px solid #fcd34d;border-radius:.5rem;font-size:.9375rem}
.error{padding:.75rem 1rem;background:#fef2f2;border:1px solid #fca5a5;border-radius:.5rem}
dl{margin:1rem 0;display:grid;grid-template-columns:auto 1fr;gap:.25rem 1rem;font-size:.9375rem}
dt{color:#64748b}
dd{margin:0;overflow-wrap:anywhere}
fieldset{padding:0;border:0;min-width:0}
fieldset{margin-top:1.5rem}
legend{margin:0 0 .25rem;padding:0;font-weight:600}
label{display:flex;gap:.75rem;padding:.5rem 0;align-items:flex-start}
label input{width:1.125rem;height:1.125rem;margin:.2rem 0 0;flex:none}
label span span{display:block;color:#475569;font-size:.875rem}
.events{display:none;max-height:16rem;overflow:auto;margin:.25rem 0;padding:.25rem .75rem;border:1px solid #e2e8f0;border-radius:.5rem}
form:has(#some:checked) .events{display:block}
.buttons{display:flex;gap:.75rem;margin-top:1.5rem}
button{flex:1;padding:.7rem 1rem;border-radius:.5rem;border:1px solid #cbd5e1;background:#fff;color:#0f172a;font:inherit;font-weight:600;cursor:pointer}
button.go{background:#1d4ed8;border-color:#1d4ed8;color:#fff}
button.danger{background:#b91c1c;border-color:#b91c1c;color:#fff}
button:focus-visible,input:focus-visible,a:focus-visible{outline:3px solid #93c5fd;outline-offset:2px}
.step{margin:1.25rem 0;padding:1rem;border:1px solid #e2e8f0;border-radius:.75rem}
.step>p:first-child{margin-top:0;font-weight:600}
.step dl{margin:.25rem 0;font-size:.875rem}
.step dl dl{margin:0;padding-left:.75rem;border-left:2px solid #e2e8f0}
.step ul{margin:0;padding-left:1.1rem;font-size:.875rem}
.step h2{font-size:.875rem;margin:.75rem 0 .25rem}
blockquote{margin:.5rem 0;padding-left:1rem;border-left:3px solid #cbd5e1;color:#334155;overflow-wrap:anywhere}
`);

const HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  // No form-action: Chrome would apply it to the way back to the client as well.
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "Cache-Control": "no-store",
  // Not "no-referrer": a browser then sends `Origin: null` with the form.
  "Referrer-Policy": "same-origin",
};

export function sendPage(reply: FastifyReply, status: number, lang: Lang, title: string, body: Html): FastifyReply {
  const page = html`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${STYLE}</style></head><body><main><p class="brand">Oxygen</p>${body}</main></body></html>`;
  return reply.code(status).headers(HEADERS).send(page.text);
}

const COOKIE = "oxygen_connect";

/** Ties a form to the browser it was shown in, and to what it showed: the seal of these values under a cookie no other page can read. */
export function startForm(reply: FastifyReply, secure: boolean, values: readonly string[]): string {
  const secret = randomBytes(32).toString("base64url");
  void reply.header("Set-Cookie", `${COOKIE}=${secret}; Path=/api/connect; HttpOnly; SameSite=Strict; Max-Age=3600${secure ? "; Secure" : ""}`);
  return sealOf(secret, values);
}

const sealOf = (secret: string, values: readonly string[]) => createHmac("sha256", secret).update(JSON.stringify(values)).digest("base64url");

/** Whether a form came from the page this browser was shown, unchanged. */
export function formHolds(req: Pick<FastifyRequest, "headers">, appOrigin: string, values: readonly string[], seal: string): boolean {
  if (req.headers.origin !== appOrigin) return false;
  const secret = new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]{43})(?:;|$)`).exec(req.headers.cookie ?? "")?.[1];
  if (!secret) return false;
  const [made, given] = [Buffer.from(sealOf(secret, values)), Buffer.from(seal)];
  return made.length === given.length && timingSafeEqual(made, given);
}
