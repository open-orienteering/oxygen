/** Who may ask for a connection, and where the approval may go (docs/system/mcp.md §9.1). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clientAddressOf, fetchClientDocument, forgetClientDocuments, matchRedirect, readClientDocument } from "../connect/client-document.js";
import { readable } from "../connect/approve.js";
import { formHolds, html, langOf, startForm } from "../connect/page.js";

const APP = "https://oxygen.example.org";
const CLIENT = "https://claude.ai/oauth/client";
const DOCUMENT = { client_id: CLIENT, client_name: "Claude", redirect_uris: ["https://claude.ai/api/mcp/auth_callback", "http://localhost/callback"], token_endpoint_auth_method: "none" };
const answering = (body: unknown, init?: ResponseInit) => vi.fn<typeof fetch>(async () => new Response(typeof body === "string" ? body : JSON.stringify(body), init));

beforeEach(() => vi.stubEnv("MCP_OAUTH_CLIENT_HOSTS", ""));
afterEach(() => {
  forgetClientDocuments();
  vi.unstubAllEnvs();
});

describe("clientAddressOf", () => {
  it.each(["https://claude.ai/oauth/client", "https://claude.com/x"])("takes %s", (id) => expect(clientAddressOf(id, APP).href).toBe(id));
  it.each([
    "", "claude", "http://claude.ai/x", "https://claude.ai:8443/x", "https://user@claude.ai/x", "https://claude.ai/x#y", "https://CLAUDE.ai/x", "https://claude.ai/a/../x",
    "https://claude.ai.evil.example/x", "https://evil.example/claude.ai", "https://169.254.169.254/x", "http://localhost:4300/x", "file:///etc/passwd",
  ])("does not fetch %j", (id) => expect(() => clientAddressOf(id, APP)).toThrow());
  it("takes a program on this machine only where Oxygen runs on it too, and lists it", () => {
    const local = "http://localhost:4300/client.json";
    expect(() => clientAddressOf(local, "http://localhost:4200")).toThrow("MCP_OAUTH_CLIENT_HOSTS");
    vi.stubEnv("MCP_OAUTH_CLIENT_HOSTS", "claude.ai, localhost:4300");
    expect(clientAddressOf(local, "http://localhost:4200").href).toBe(local);
    expect(() => clientAddressOf(local, APP)).toThrow("https://");
  });
});

describe("fetchClientDocument", () => {
  it("follows no redirect, and keeps the answer for an hour", async () => {
    const fetcher = answering(DOCUMENT);
    const document = await fetchClientDocument(CLIENT, APP, fetcher, 0);
    expect(document).toEqual({ clientId: CLIENT, name: "Claude", redirectUris: DOCUMENT.redirect_uris });
    expect(fetcher.mock.calls[0][1]).toMatchObject({ redirect: "error" });
    await fetchClientDocument(CLIENT, APP, fetcher, 3_599_999);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await fetchClientDocument(CLIENT, APP, fetcher, 3_600_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it.each([
    ["an error", answering(DOCUMENT, { status: 404 }), "404"],
    ["no JSON", answering("<html>"), "no JSON"],
    ["too much", answering(" ".repeat(65 * 1024)), "too large"],
    ["nothing", vi.fn<typeof fetch>(async () => Promise.reject(new TypeError("fetch failed"))), "could not be fetched"],
    ["a document about another", answering({ ...DOCUMENT, client_id: `${CLIENT}2` }), "another client"],
  ])("refuses %s, and asks again next time", async (_what, fetcher, message) => {
    await expect(fetchClientDocument(CLIENT, APP, fetcher)).rejects.toThrow(message);
    expect((await fetchClientDocument(CLIENT, APP, answering(DOCUMENT))).name).toBe("Claude");
  });
});

describe("readClientDocument", () => {
  it("refuses one without redirects, or whose client has a secret", () => {
    for (const change of [{ redirect_uris: undefined }, { redirect_uris: [] }, { redirect_uris: [1] }, { token_endpoint_auth_method: "client_secret_basic" }]) expect(() => readClientDocument(CLIENT, { ...DOCUMENT, ...change })).toThrow();
    for (const body of [null, "text", [], 1]) expect(() => readClientDocument(CLIENT, body)).toThrow();
  });
  it("takes a name without what would turn the page's text round", () => {
    expect(readClientDocument(CLIENT, { ...DOCUMENT, client_name: ` Cl\u202eau\u0000de\n${"x".repeat(100)}` }).name).toBe(`Claude${"x".repeat(54)}`);
    expect(readClientDocument(CLIENT, { ...DOCUMENT, client_name: 5 }).name).toBe("");
  });
});

describe("matchRedirect", () => {
  const document = { redirectUris: [...DOCUMENT.redirect_uris, "http://127.0.0.1/callback", "https://evil.example/cb"] };
  it.each([
    ["https://claude.ai/api/mcp/auth_callback", false],
    ["http://localhost:51234/callback", true],
    ["http://127.0.0.1:8/callback", true],
  ])("takes %s", (uri, here) => expect(matchRedirect(uri, document)).toMatchObject({ here }));
  it.each([
    "", "https://claude.ai/api/mcp/auth_callback?x=1", "https://claude.ai/api/mcp/auth_callback/", "https://claude.ai:444/api/mcp/auth_callback", "http://claude.ai/api/mcp/auth_callback",
    "http://localhost:51234/other", "http://localhost.evil.example/callback", "http://user@localhost/callback", "http://localhost/callback#x", "http://[::1]/callback", "https://localhost/callback",
    "https://evil.example/cb", "javascript:alert(1)",
  ])("does not take %j", (uri) => expect(matchRedirect(uri, document)).toBeNull());
});

describe("the page", () => {
  it("escapes what it is given", () => {
    const [bad, inner] = [`"><script>'&`, html`<b>${"<"}</b>`];
    expect(html`<p title="${bad}">${[inner, 1]}${null}${false}</p>`.text).toBe(`<p title="&#34;&#62;&#60;script&#62;&#39;&#38;"><b>&#60;</b>1</p>`);
  });
  it.each([[undefined, "en"], ["sv", "sv"], ["sv-SE,sv;q=0.9,en;q=0.8", "sv"], ["en-GB,sv;q=0.8", "en"], ["de,sv;q=0.5", "sv"], ["en;q=0,sv;q=0.1", "sv"], ["*", "en"]])("speaks for %s: %s", (header, lang) => {
    expect(langOf({ headers: { "accept-language": header } })).toBe(lang);
  });
  it("takes a form back from the browser it was shown in, as it was", () => {
    let cookie = "";
    const seal = startForm({ header: (_name: string, value: string) => void (cookie = value) } as never, true, ["a", "b"]);
    expect(cookie).toMatch(/; Path=\/api\/connect; HttpOnly; SameSite=Strict; Max-Age=3600; Secure$/);
    const headers = { origin: APP, cookie: `other=1; ${cookie.split(";")[0]}` };
    expect(formHolds({ headers }, APP, ["a", "b"], seal)).toBe(true);
    expect(formHolds({ headers }, APP, ["a", "c"], seal)).toBe(false);
    expect(formHolds({ headers }, APP, ["a", "b"], "")).toBe(false);
    for (const change of [{ origin: "https://evil.example" }, { origin: "null" }, { origin: undefined }, { cookie: undefined }, { cookie: `oxygen_connect=${"x".repeat(43)}` }]) expect(formHolds({ headers: { ...headers, ...change } }, APP, ["a", "b"], seal)).toBe(false);
  });
});

describe("readable", () => {
  it("leaves out nothing of what the user says yes to", () => {
    const deep = { a: { b: { c: { d: { e: { isAdmin: true } } } } } };
    expect(readable(deep, "en", true).text).toContain("{&#34;isAdmin&#34;:true}");
    expect(readable(Array.from({ length: 30 }, (_, i) => i), "en", true).text).toContain("29");
    expect(readable({ version: "7", description: null, list: [{ id: 1 }, { id: 2 }] }, "en", true).text).toBe("<dl><dt>Version</dt><dd>7</dd><dt>Description</dt><dd>(nothing)</dd><dt>List</dt><dd><ul><li><dl><dt>Id</dt><dd>1</dd></dl></li><li><dl><dt>Id</dt><dd>2</dd></dl></li></ul></dd></dl>");
  });
  it("shows any value to a person", () => {
    const value = { nameId: "spring", isTestEvent: false, none: null, empty: [], courses: [{ id: 1, name: "<A>" }], codes: [31, { code: 32 }], version: 7 };
    expect(readable(value, "en").text).toBe("<dl><dt>Name id</dt><dd>spring</dd><dt>Is test event</dt><dd>No</dd><dt>Courses</dt><dd><ul><li><dl><dt>Id</dt><dd>1</dd><dt>Name</dt><dd>&#60;A&#62;</dd></dl></li></ul></dd><dt>Codes</dt><dd>31, 32</dd></dl>");
    expect(readable(Array.from({ length: 30 }, (_, i) => i), "sv").text).toContain("och 5 till");
  });
});
