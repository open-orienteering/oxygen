/**
 * The page where a user lets a client in (docs/system/mcp.md §9.4). It stands on
 * the web app's address, behind the login proxy, so who approves is whoever the
 * proxy signed in. The page decides what the connection may do, not the request.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AuthUser } from "../auth.js";
import { prisma } from "../db.js";
import { writesOn, type PublicUrls } from "../mcp/config.js";
import type { McpScope } from "../mcp/context.js";
import { choiceOf, choosableEvents, mayConnect } from "../mcp/oauth/choice.js";
import { approvedUntil, SCOPES } from "../mcp/oauth/grants.js";
import { CONSENT_PATH, logSignIn } from "../mcp/oauth/routes.js";
import { connectionSettings } from "../mcp/oauth/settings.js";
import { hashOf, mintSecret } from "../mcp/oauth/tokens.js";
import { clientAddress } from "../mcp/public-guard.js";
import type { Context } from "../trpc.js";
import { ClientError, fetchClientDocument, matchRedirect, type ClientDocument, type RedirectTarget } from "./client-document.js";
import { formHolds, html, langOf, sendPage, startForm, type Html, type Lang } from "./page.js";

const CODE_MS = 60_000;
/** Ticked before the user has chosen anything. */
const FIRST_CHOICE: readonly McpScope[] = ["read", "write", "render"];

const TEXT = {
  en: {
    title: (host: string) => `Let ${host} into Oxygen?`,
    calls: (name: string) => `The app calls itself “${name}”.`,
    here: "The approval goes to a program on this computer. Go on only if you have just started connecting it yourself: any program here can say it is this one.",
    there: (host: string) => `The approval goes to ${host}. Go on only if you have just started connecting it yourself.`,
    account: "Signed in as",
    address: "Address",
    until: "Until",
    untilHint: "The approval lasts until the date above. You can end it before that in Oxygen, under Settings → Connected apps.",
    may: "What it may do",
    scopes: {
      read: ["Read", "Events, classes, courses, controls and settings. Always on."],
      write: ["Ordinary edits", "Change courses, controls, classes and layouts. Oxygen makes restore points on its own."],
      render: ["Pictures of maps", "See a map with its courses as a picture. The map file itself never leaves Oxygen."],
      people: ["Personal data", "Runners with their club, birth year and card number, their results, and who uses Oxygen."],
      danger: ["Dangerous operations", "Delete things, go back to a restore point, and send to Eventor and LiveResults. You approve each one on a page in Oxygen."],
      admin: ["Administration of Oxygen", "Users, settings and what the club shares, and every event. Without it, this app only works in events where you have a role yourself."],
    } satisfies Record<McpScope, [string, string]>,
    writesOff: "Edits by connected apps are switched off in this Oxygen.",
    where: "In which events",
    all: ["All my events", "Also those that are added later."],
    some: ["Only these", "Others do not exist for this app, and it cannot change what the club shares."],
    noEvent: "Tick at least one event, or choose all.",
    leaves: "What the app reads leaves Oxygen and goes to the company that runs it.",
    approve: "Approve",
    deny: "Do not approve",
    errorTitle: "This app cannot connect",
    close: "Nothing was approved. You can close this page.",
    unknownClient: "Oxygen does not know the app that sent you here.",
    badRedirect: "The app asks for the approval to be sent to an address it has not declared.",
    noUser: "You are not signed in to Oxygen, or your account is not active.",
    adminsOnly: "Only administrators of this Oxygen may connect apps.",
    paused: "Connections to this Oxygen are paused.",
    stale: "This page is out of date. Go back to the app and connect again.",
  },
  sv: {
    title: (host: string) => `Släppa in ${host} i Oxygen?`,
    calls: (name: string) => `Appen kallar sig ”${name}”.`,
    here: "Godkännandet går till ett program på den här datorn. Fortsätt bara om du själv just har börjat ansluta det: vilket program som helst här kan säga att det är det här.",
    there: (host: string) => `Godkännandet går till ${host}. Fortsätt bara om du själv just har börjat ansluta det.`,
    account: "Inloggad som",
    address: "Adress",
    until: "Till och med",
    untilHint: "Godkännandet gäller till datumet ovan. Du kan avsluta det tidigare i Oxygen, under Inställningar → Anslutna appar.",
    may: "Vad den får göra",
    scopes: {
      read: ["Läsa", "Tävlingar, klasser, banor, kontroller och inställningar. Alltid på."],
      write: ["Vanliga ändringar", "Ändra banor, kontroller, klasser och layouter. Oxygen gör återställningspunkter själv."],
      render: ["Bilder av kartor", "Se en karta med banor som en bild. Själva kartfilen lämnar aldrig Oxygen."],
      people: ["Personuppgifter", "Löpare med klubb, födelseår och bricknummer, deras resultat, och vilka som använder Oxygen."],
      danger: ["Farliga åtgärder", "Ta bort saker, gå tillbaka till en återställningspunkt och skicka till Eventor och LiveResults. Du godkänner var och en på en sida i Oxygen."],
      admin: ["Administration av Oxygen", "Användare, inställningar och det klubben delar, samt alla tävlingar. Utan den fungerar appen bara i tävlingar där du själv har en roll."],
    } satisfies Record<McpScope, [string, string]>,
    writesOff: "Ändringar från anslutna appar är avstängda i den här Oxygen.",
    where: "I vilka tävlingar",
    all: ["Alla mina tävlingar", "Även de som läggs till senare."],
    some: ["Bara de här", "Andra finns inte för appen, och den kan inte ändra det klubben delar."],
    noEvent: "Kryssa i minst en tävling, eller välj alla.",
    leaves: "Det appen läser lämnar Oxygen och går till företaget som driver den.",
    approve: "Godkänn",
    deny: "Godkänn inte",
    errorTitle: "Appen kan inte ansluta",
    close: "Inget godkändes. Du kan stänga sidan.",
    unknownClient: "Oxygen känner inte till appen som skickade dig hit.",
    badRedirect: "Appen vill få godkännandet skickat till en adress som den inte har uppgett.",
    noUser: "Du är inte inloggad i Oxygen, eller så är ditt konto inte aktivt.",
    adminsOnly: "Bara administratörer av den här Oxygen får ansluta appar.",
    paused: "Anslutningar till den här Oxygen är pausade.",
    stale: "Sidan är för gammal. Gå tillbaka till appen och anslut igen.",
  },
};
type Problem = "unknownClient" | "badRedirect" | "noUser" | "adminsOnly" | "paused" | "stale";

/** What a client asked for, all of it checked. */
interface Ask {
  client: ClientDocument;
  redirect: RedirectTarget;
  redirectUri: string;
  challenge: string;
  state: string | null;
  /** The scopes it named, which only narrows what is ticked at first. */
  scopes: readonly string[];
}

type Checked = { ask: Ask } | { page: Problem; why?: string } | { back: string; error: string };

/** Until the client and its redirect address are known to be right, nobody is sent anywhere. */
async function checkAsk(query: URLSearchParams, urls: PublicUrls): Promise<Checked> {
  const one = (name: string) => (query.getAll(name).length === 1 ? query.get(name)! : null);
  let client: ClientDocument;
  try {
    client = await fetchClientDocument(one("client_id") ?? "", urls.app);
  } catch (err) {
    if (!(err instanceof ClientError)) throw err;
    return { page: "unknownClient", why: err.message };
  }
  const redirectUri = one("redirect_uri") ?? "";
  const redirect = matchRedirect(redirectUri, client);
  if (!redirect) return { page: "badRedirect" };

  const state = one("state");
  const back = (error: string): Checked => ({ back: answerUrl(redirect.url, urls, state, { error }), error });
  if (query.get("response_type") !== "code") return back("unsupported_response_type");
  const challenge = one("code_challenge") ?? "";
  if (one("code_challenge_method") !== "S256" || !/^[\w-]{43}$/.test(challenge)) return back("invalid_request");
  // There is one address here to ask for, so a client that names none means it.
  if (query.getAll("resource").some((resource) => resource !== urls.mcp)) return back("invalid_target");
  if ((state ?? "").length > 2000) return back("invalid_request");
  return { ask: { client, redirect, redirectUri, challenge, state, scopes: (query.get("scope") ?? "").split(" ").filter(Boolean) } };
}

function answerUrl(redirect: URL, urls: PublicUrls, state: string | null, answer: Record<string, string>): string {
  const url = new URL(redirect);
  for (const [name, value] of Object.entries({ ...answer, iss: urls.issuer })) url.searchParams.set(name, value);
  if (state !== null) url.searchParams.set("state", state);
  return url.href;
}

const sealed = ({ client, redirectUri, challenge, state }: Ask, user: AuthUser) => [user.id, client.clientId, client.name, redirectUri, challenge, state ?? ""];

const errorPage = (reply: FastifyReply, status: number, lang: Lang, problem: Problem, why?: string) => {
  const t = TEXT[lang];
  return sendPage(reply, status, lang, t.errorTitle, html`<h1>${t.errorTitle}</h1><p class="error">${t[problem]}</p>${why ? html`<p class="small">${why}</p>` : null}<p>${t.close}</p>`);
};

interface Shown {
  scopes: readonly string[];
  /** Null for all. */
  events: readonly string[] | null;
  noEvent?: boolean;
}

/** What the user chose for this client last time, or the first choice. */
async function lastChoice(userId: string, { client, scopes }: Ask): Promise<Shown> {
  const last = await prisma().mcpGrant.findFirst({
    where: { userId, clientId: client.clientId, activatedAt: { not: null } },
    orderBy: { approvedAt: "desc" },
    include: { events: { select: { eventId: true } } },
  });
  if (last) return { scopes: last.scopes, events: last.allEvents ? null : last.events.map(({ eventId }) => String(eventId)) };
  const named = scopes.filter((scope) => (SCOPES as readonly string[]).includes(scope));
  return { scopes: FIRST_CHOICE.filter((scope) => named.length === 0 || named.includes(scope)), events: null };
}

function consentForm(lang: Lang, urls: PublicUrls, user: AuthUser, ask: Ask, choosable: Awaited<ReturnType<typeof choosableEvents>>, shown: Shown, seal: string): Html {
  const t = TEXT[lang];
  const host = new URL(ask.client.clientId).host;
  const off = (scope: McpScope) => !writesOn() && ["write", "danger", "admin"].includes(scope);
  const box = (scope: McpScope) => {
    const [name, hint] = t.scopes[scope];
    const checked = scope === "read" || (shown.scopes.includes(scope) && !off(scope));
    return html`<label><input type="checkbox" name="scope" value="${scope}"${checked ? html` checked` : null}${scope === "read" || off(scope) ? html` disabled` : null}><span>${name}<span>${hint}</span></span></label>`;
  };
  const radio = (value: "all" | "some", [name, hint]: readonly string[]) =>
    html`<label><input type="radio" name="events" id="${value}" value="${value}"${(shown.events === null) === (value === "all") ? html` checked` : null}><span>${name}<span>${hint}</span></span></label>`;
  const until = approvedUntil(new Date()).toLocaleDateString(lang === "sv" ? "sv-SE" : "en-GB", { dateStyle: "long" });
  return html`<h1>${t.title(host)}</h1>
${ask.client.name ? html`<p>${t.calls(ask.client.name)}</p>` : null}
<p${ask.redirect.here ? html` class="warn"` : null}>${ask.redirect.here ? t.here : t.there(ask.redirect.url.host)}</p>
<dl><dt>${t.account}</dt><dd>${user.email}</dd><dt>${t.address}</dt><dd>${urls.mcp}</dd><dt>${t.until}</dt><dd>${until}</dd></dl>
<form method="post" action="${CONSENT_PATH}">
${Object.entries(fieldsOf(ask, urls)).map(([name, value]) => html`<input type="hidden" name="${name}" value="${value}">`)}<input type="hidden" name="seal" value="${seal}">
<fieldset><legend>${t.may}</legend>${writesOn() ? null : html`<p class="small">${t.writesOff}</p>`}${SCOPES.filter((scope) => scope !== "admin" || user.isAdmin).map(box)}</fieldset>
<fieldset><legend>${t.where}</legend>${shown.noEvent ? html`<p class="error">${t.noEvent}</p>` : null}${radio("all", t.all)}${radio("some", t.some)}
<div class="events">${choosable.map(({ id, name, date }) => html`<label><input type="checkbox" name="event" value="${id}"${shown.events?.includes(id) ? html` checked` : null}><span>${name}<span>${date}</span></span></label>`)}</div></fieldset>
<p class="small">${t.leaves} ${t.untilHint}</p>
<div class="buttons"><button name="decision" value="deny" autofocus>${t.deny}</button><button class="go" name="decision" value="approve">${t.approve}</button></div>
</form>`;
}

/** The request again, as the form carries it: every value is checked anew when it comes back. */
const fieldsOf = (ask: Ask, urls: PublicUrls): Record<string, string> => ({
  response_type: "code",
  client_id: ask.client.clientId,
  redirect_uri: ask.redirectUri,
  code_challenge: ask.challenge,
  code_challenge_method: "S256",
  resource: urls.mcp,
  ...(ask.state === null ? {} : { state: ask.state }),
});

export function registerConsent(scope: FastifyInstance, urls: PublicUrls, contextOf: (req: FastifyRequest, reply: FastifyReply) => Promise<Context>): void {
  /** The signed-in user and what they were sent here with, or null after a page or redirect said why not. */
  async function begin(req: FastifyRequest, reply: FastifyReply, query: URLSearchParams) {
    const lang = langOf(req);
    const ctx = await contextOf(req, reply);
    const { user } = ctx;
    if (!user) return void errorPage(reply, 403, lang, "noUser");
    const settings = await connectionSettings();
    if (settings.paused) return void errorPage(reply, 503, lang, "paused");
    if (!mayConnect(user, settings)) return void errorPage(reply, 403, lang, "adminsOnly");
    const checked = await checkAsk(query, urls);
    if ("page" in checked) return void errorPage(reply, 400, lang, checked.page, checked.why);
    if ("back" in checked) return void reply.redirect(checked.back, 303);
    return { lang, ctx, user, ask: checked.ask };
  }
  const show = async (reply: FastifyReply, { lang, ctx, user, ask }: NonNullable<Awaited<ReturnType<typeof begin>>>, shown: Shown, status = 200) => {
    const seal = startForm(reply, urls.app.startsWith("https:"), sealed(ask, user));
    return sendPage(reply, status, lang, TEXT[lang].title(new URL(ask.client.clientId).host), consentForm(lang, urls, user, ask, await choosableEvents(ctx), shown, seal));
  };

  scope.get(CONSENT_PATH, async (req, reply) => {
    const begun = await begin(req, reply, new URL(req.url, urls.app).searchParams);
    return begun ? show(reply, begun, await lastChoice(begun.user.id, begun.ask)) : reply;
  });

  scope.post(CONSENT_PATH, async (req, reply) => {
    const form = req.body instanceof URLSearchParams ? req.body : new URLSearchParams();
    const begun = await begin(req, reply, form);
    if (!begun) return reply;
    const { lang, ctx, user, ask } = begun;
    if (!formHolds(req, urls.app, sealed(ask, user), form.get("seal") ?? "")) return errorPage(reply, 400, lang, "stale");

    const who = { userId: user.id, clientName: ask.client.name };
    if (form.get("decision") !== "approve") {
      await logSignIn("denied", who, clientAddress(req));
      return reply.redirect(answerUrl(ask.redirect.url, urls, ask.state, { error: "access_denied" }), 303);
    }
    const asked = { scopes: form.getAll("scope"), events: form.get("events") === "all" ? null : form.getAll("event") };
    const choice = choiceOf(user, asked, await choosableEvents(ctx));
    if (!choice) return show(reply, begun, { ...asked, noEvent: true }, 422);

    const code = mintSecret("code");
    const now = new Date();
    const grant = await prisma().mcpGrant.create({
      data: {
        userId: user.id,
        clientId: ask.client.clientId,
        clientName: ask.client.name,
        redirectUri: ask.redirectUri,
        resource: urls.mcp,
        scopes: choice.scopes,
        allEvents: choice.events === null,
        events: { create: (choice.events ?? []).map((eventId) => ({ eventId })) },
        approvedAt: now,
        codes: { create: { codeHash: hashOf(code), codeChallenge: ask.challenge, expiresAt: new Date(now.getTime() + CODE_MS) } },
      },
      select: { id: true },
    });
    await logSignIn("approved", { ...who, grantId: grant.id }, clientAddress(req));
    return reply.redirect(answerUrl(ask.redirect.url, urls, ask.state, { code }), 303);
  });
}
