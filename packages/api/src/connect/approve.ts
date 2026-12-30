/**
 * The page where a user says yes or no to one risky step of a signed-in
 * connection (docs/system/mcp.md §6.7). It shows what the preview stored and
 * runs nothing: the client comes back with the preview's code, and the code is
 * worth something once this page has a yes.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { prisma } from "../db.js";
import { Prisma } from "../generated/prisma/client.js";
import type { PublicUrls } from "../mcp/config.js";
import { APPROVE_PATH, type Asked } from "../mcp/confirm.js";
import type { McpRisk } from "../mcp/meta.js";
import { digestOf } from "../mcp/log.js";
import type { Context } from "../trpc.js";
import { formHolds, html, langOf, sendPage, startForm, type Html, type Lang } from "./page.js";

const TEXT = {
  en: {
    title: (name: string) => `${name} asks for your approval`,
    app: "A connected app",
    event: (name: string) => `In the event ${name}.`,
    noEvent: "This is about the whole of Oxygen, not one event.",
    risk: {
      destructive: "This takes something away, or replaces it.",
      external: "This reaches a system outside Oxygen, and cannot be taken back there.",
      admin: "This is administration of Oxygen itself.",
    } as Partial<Record<McpRisk, string>>,
    own: "In the app's own words:",
    about: "What it is about now",
    input: "What the app sends",
    more: (n: number) => `and ${n} more`,
    cut: "Not all of it is shown.",
    yes: "Yes",
    no: "No",
    empty: "(nothing)",
    care: "Approve only what you have asked for. The app can do this once, within a few minutes.",
    approve: "Approve",
    deny: "Do not approve",
    approved: "Approved",
    goBack: "Go back to the app and tell it to go on. It has not been done yet.",
    denied: "Not approved",
    deniedText: "Nothing will be done. You can close this page.",
    gone: "Nothing to approve here",
    goneText: "The question is too old, was asked of somebody else, or was never asked. Ask the app to start again.",
    answered: "You have answered this already",
    stale: "This page is out of date. Open the address again.",
  },
  sv: {
    title: (name: string) => `${name} ber om ditt godkännande`,
    app: "En ansluten app",
    event: (name: string) => `I tävlingen ${name}.`,
    noEvent: "Det här gäller hela Oxygen, inte en tävling.",
    risk: {
      destructive: "Det här tar bort något, eller ersätter det.",
      external: "Det här når ett system utanför Oxygen, och kan inte tas tillbaka där.",
      admin: "Det här är administration av själva Oxygen.",
    } as Partial<Record<McpRisk, string>>,
    own: "Med appens egna ord:",
    about: "Vad det gäller just nu",
    input: "Vad appen skickar",
    more: (n: number) => `och ${n} till`,
    cut: "Allt visas inte.",
    yes: "Ja",
    no: "Nej",
    empty: "(inget)",
    care: "Godkänn bara det du har bett om. Appen kan göra det en gång, inom några minuter.",
    approve: "Godkänn",
    deny: "Godkänn inte",
    approved: "Godkänt",
    goBack: "Gå tillbaka till appen och säg åt den att fortsätta. Det är inte gjort än.",
    denied: "Inte godkänt",
    deniedText: "Inget kommer att göras. Du kan stänga sidan.",
    gone: "Det finns inget att godkänna här",
    goneText: "Frågan är för gammal, ställdes till någon annan eller ställdes aldrig. Be appen börja om.",
    answered: "Du har redan svarat på det här",
    stale: "Sidan är för gammal. Öppna adressen igen.",
  },
};

const MOST_ITEMS = 25;
const MOST_DEEP = 5;

/** `courseObjects` as "Course objects". */
const wordsOf = (key: string) => {
  const words = key.replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/_/g, " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};
const isEmpty = (value: unknown) => value === null || value === undefined || value === "" || (typeof value === "object" && Object.keys(value).length === 0);

/** What the page shows of a value. `whole` is for what the user says yes to: nothing is left out, joined or cut. */
export function readable(value: unknown, lang: Lang, whole = false, depth = 0): Html {
  const t = TEXT[lang];
  if (typeof value === "boolean") return html`${value ? t.yes : t.no}`;
  if (isEmpty(value)) return html`${t.empty}`;
  if (typeof value !== "object") return html`${String(value)}`;
  if (depth >= MOST_DEEP) return html`${whole ? JSON.stringify(value) : "…"}`;
  const inner = (part: unknown) => readable(part, lang, whole, depth + 1);
  if (Array.isArray(value)) {
    // A list of one-field things is a list of those fields: the parent's name says what they are.
    const items = whole ? value : value.filter((item) => !isEmpty(item)).map((item: unknown) => (typeof item === "object" && Object.keys(item!).length === 1 ? Object.values(item!)[0] : item));
    const shown = whole ? items : items.slice(0, MOST_ITEMS);
    const more = items.length - shown.length;
    // Short things in a row, others below each other.
    if (items.every((item) => typeof item === "number" || (typeof item === "string" && !item.includes(",")))) return html`${shown.join(", ")}${more > 0 ? ` … ${t.more(more)}` : null}`;
    return html`<ul>${shown.map((item) => html`<li>${inner(item)}</li>`)}${more > 0 ? html`<li>${t.more(more)}</li>` : null}</ul>`;
  }
  const fields = Object.entries(value!).filter(([key, part]) => whole || (!isEmpty(part) && !/^(baseV|v)ersion$/.test(key)));
  return html`<dl>${fields.map(([key, part]) => html`<dt>${wordsOf(key)}</dt><dd>${inner(part)}</dd>`)}</dl>`;
}

/** The question as it stands: somebody's, open, and not too old. */
async function questionOf(id: string, userId: string | undefined) {
  if (!userId || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const approval = await prisma().mcpApproval.findUnique({ where: { callId: id }, include: { call: { select: { userId: true, grantId: true, expiresAt: true } } } });
  if (!approval || approval.call.userId !== userId) return null;
  return approval;
}

export function registerApprove(scope: FastifyInstance, urls: PublicUrls, contextOf: (req: FastifyRequest, reply: FastifyReply) => Promise<Context>): void {
  const url = `${APPROVE_PATH}/:id`;
  const message = (reply: FastifyReply, status: number, lang: Lang, title: string, text: string) => sendPage(reply, status, lang, title, html`<h1>${title}</h1><p>${text}</p>`);

  /** The open question and who it is put to, or null after a page said why there is none. */
  async function begin(req: FastifyRequest, reply: FastifyReply) {
    const lang = langOf(req);
    const t = TEXT[lang];
    const { user } = await contextOf(req, reply);
    const approval = await questionOf((req.params as { id: string }).id, user?.id);
    if (!user || !approval) return void message(reply, user ? 404 : 403, lang, t.gone, t.goneText);
    if (approval.decision) return void message(reply, 200, lang, t.answered, approval.decision === "approved" ? t.goBack : t.deniedText);
    if (!approval.shown || !approval.call.expiresAt || approval.call.expiresAt.getTime() < Date.now()) return void message(reply, 410, lang, t.gone, t.goneText);
    const shown = approval.shown as unknown as Asked;
    return { lang, user, id: approval.callId, grantId: approval.call.grantId, shown, sealed: [user.id, approval.callId, digestOf(shown)] };
  }

  scope.get(url, async (req, reply) => {
    const begun = await begin(req, reply);
    if (!begun) return reply;
    const { lang, id, shown, sealed } = begun;
    const t = TEXT[lang];
    const grant = begun.grantId ? await prisma().mcpGrant.findUnique({ where: { id: begun.grantId }, select: { clientId: true } }) : null;
    const title = t.title(grant ? new URL(grant.clientId).host : t.app);
    const seal = startForm(reply, urls.app.startsWith("https:"), sealed);
    const [{ risk }] = shown.calls;
    return sendPage(
      reply,
      200,
      lang,
      title,
      html`<h1>${title}</h1>
<p>${shown.event ? t.event(shown.event) : t.noEvent}</p>
${shown.calls.map(
  (call) => html`<div class="step"><p>${call.summary}</p>
${isEmpty(call.affected) ? null : html`<h2>${t.about}</h2>${readable(call.affected, lang)}${call.truncated ? html`<p class="small">${t.cut}</p>` : null}`}
${isEmpty(call.input) ? null : html`<h2>${t.input}</h2>${readable(call.input, lang, true)}`}</div>`,
)}
${t.risk[risk] ? html`<p class="warn">${t.risk[risk]}</p>` : null}
<p class="small">${t.own}</p><blockquote>${shown.what}</blockquote>
<p class="small">${t.care}</p>
<form method="post" action="${APPROVE_PATH}/${id}"><input type="hidden" name="seal" value="${seal}">
<div class="buttons"><button name="decision" value="deny" autofocus>${t.deny}</button><button class="${risk === "destructive" ? "danger" : "go"}" name="decision" value="approve">${t.approve}</button></div></form>`,
    );
  });

  scope.post(url, async (req, reply) => {
    const begun = await begin(req, reply);
    if (!begun) return reply;
    const { lang, id, sealed } = begun;
    const t = TEXT[lang];
    const form = req.body instanceof URLSearchParams ? req.body : new URLSearchParams();
    if (!formHolds(req, urls.app, sealed, form.get("seal") ?? "")) return message(reply, 400, lang, t.gone, t.stale);
    const decision = form.get("decision") === "approve" ? "approved" : "denied";
    // What it showed may name people, and nobody needs it any more.
    const { count } = await prisma().mcpApproval.updateMany({ where: { callId: id, decision: null }, data: { decision, decidedAt: new Date(), shown: Prisma.DbNull } });
    if (count === 0) return message(reply, 409, lang, t.answered, t.goneText);
    return decision === "approved" ? message(reply, 200, lang, t.approved, t.goBack) : message(reply, 200, lang, t.denied, t.deniedText);
  });
}
