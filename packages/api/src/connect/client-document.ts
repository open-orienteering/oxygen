/**
 * Who asks for a connection (docs/system/mcp.md §9.1). A client names itself by
 * the address of a document about itself. Oxygen fetches it when a signed-in
 * user opens the approval page, and only from hosts it is told to trust.
 */
import type { PublicUrls } from "../mcp/config.js";

export interface ClientDocument {
  clientId: string;
  /** What the document calls it: the client's word. */
  name: string;
  redirectUris: readonly string[];
}

/** Why an address is no client; `reason` is for the log and the page's small print. */
export class ClientError extends Error {}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const TIMEOUT_MS = 5000;
const MAX_BYTES = 64 * 1024;
const HOLDS_MS = 60 * 60_000;
const MAX_HELD = 50;

/** `MCP_OAUTH_CLIENT_HOSTS`: where a client document may lie; Claude's own two when nothing is set. */
export function clientHosts(): ReadonlySet<string> {
  const hosts = (process.env.MCP_OAUTH_CLIENT_HOSTS ?? "").split(",").map((host) => host.trim().toLowerCase()).filter(Boolean);
  return new Set(hosts.length > 0 ? hosts : ["claude.ai", "claude.com"]);
}

/**
 * The address, when a document may be fetched from it. `host` holds a port too,
 * so one is only taken when it is listed. A program on this machine may be a
 * client where Oxygen itself runs on this machine, for trials and tests.
 */
export function clientAddressOf(clientId: string, app: PublicUrls["app"]): URL {
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    throw new ClientError("client_id is no address");
  }
  const local = url.protocol === "http:" && LOOPBACK.has(url.hostname) && LOOPBACK.has(new URL(app).hostname);
  if (url.protocol !== "https:" && !local) throw new ClientError("client_id does not start with https://");
  if (url.username || url.password || url.hash || url.href !== clientId) throw new ClientError("client_id is not written the plain way");
  if (!clientHosts().has(url.host)) throw new ClientError(`${url.host} is not one of MCP_OAUTH_CLIENT_HOSTS`);
  return url;
}

/** Without what could make the page say something else than it does. */
export const plainName = (text: string) => text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "").trim().slice(0, 60);

/** The document as far as Oxygen uses it. Throws on one that is not about the client that named it. */
export function readClientDocument(clientId: string, body: unknown): ClientDocument {
  const doc = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  if (doc.client_id !== clientId) throw new ClientError("the document is about another client");
  const uris = doc.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || !uris.every((uri) => typeof uri === "string")) throw new ClientError("the document names no redirect_uris");
  if ((doc.token_endpoint_auth_method ?? "none") !== "none") throw new ClientError("the client wants to prove itself with a secret, and Oxygen gives out none");
  return { clientId, name: typeof doc.client_name === "string" ? plainName(doc.client_name) : "", redirectUris: uris as string[] };
}

async function bodyOf(res: Response): Promise<unknown> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body ?? []) {
    size += part.length;
    if (size > MAX_BYTES) throw new ClientError("the document is too large");
    parts.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString("utf8"));
  } catch {
    throw new ClientError("the document is no JSON");
  }
}

const held = new Map<string, { until: number; document: ClientDocument }>();
export const forgetClientDocuments = () => held.clear();

export async function fetchClientDocument(clientId: string, app: string, fetcher: typeof fetch = fetch, now = Date.now()): Promise<ClientDocument> {
  const url = clientAddressOf(clientId, app);
  const known = held.get(clientId);
  if (known && known.until > now) return known.document;
  let body: unknown;
  try {
    const res = await fetcher(url, { redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: "application/json" } });
    if (res.status !== 200) throw new ClientError(`the document's address answered ${res.status}`);
    body = await bodyOf(res);
  } catch (err) {
    throw err instanceof ClientError ? err : new ClientError(`the document could not be fetched: ${err instanceof Error ? err.message : String(err)}`);
  }
  const document = readClientDocument(clientId, body);
  if (held.size >= MAX_HELD) held.delete(held.keys().next().value!);
  held.set(clientId, { until: now + HOLDS_MS, document });
  return document;
}

/** Where the approval goes: a program on the user's computer, or a host. */
export type RedirectTarget = { url: URL; here: boolean };

/**
 * The redirect address, when the document has it. A program on the user's own
 * computer listens on another port every time, so there the port is not compared.
 */
export function matchRedirect(asked: string, { redirectUris }: Pick<ClientDocument, "redirectUris">): RedirectTarget | null {
  let url: URL;
  try {
    url = new URL(asked);
  } catch {
    return null;
  }
  if (url.hash || url.username || url.password) return null;
  if (url.protocol === "https:") return redirectUris.includes(asked) && clientHosts().has(url.host) ? { url, here: false } : null;
  if (url.protocol !== "http:" || !LOOPBACK.has(url.hostname)) return null;
  const withoutPort = (uri: string) => {
    try {
      const { protocol, hostname, pathname, search } = new URL(uri);
      return `${protocol}//${hostname}${pathname}${search}`;
    } catch {
      return "";
    }
  };
  return redirectUris.some((uri) => withoutPort(uri) === withoutPort(asked)) ? { url, here: true } : null;
}
