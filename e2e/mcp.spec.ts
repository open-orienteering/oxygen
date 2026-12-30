/**
 * An app connects to Oxygen (docs/system/mcp.md §9): from the 401 through the
 * approval page to a call that works, and to its end under Settings →
 * Connected apps. The stack runs with `AUTH_MODE=proxy`; the stub plays the
 * app. The tools are covered by the API's own tests.
 */
import { createHash } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { E2E_API_PORT, E2E_EVENTOR_PORT } from "./helpers/ports";

const API = `http://127.0.0.1:${E2E_API_PORT}`;
const MCP = `${API}/api/mcp`;
const APP = `http://127.0.0.1:${E2E_EVENTOR_PORT}`;
const VERIFIER = "e2e-verifier-0123456789-0123456789-0123456789";
const redirect_uri = `${APP}/mcp-callback`;
const client_id = `${APP}/mcp-client.json`;

const call = (request: APIRequestContext, token?: string, message: object = { method: "tools/list" }) =>
  request.post(MCP, {
    headers: { accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    data: { jsonrpc: "2.0", id: 1, ...message },
  });
/** What a tool answers. */
async function tool(request: APIRequestContext, token: string, name: string, args: object) {
  const text = await (await call(request, token, { method: "tools/call", params: { name, arguments: args } })).text();
  const { result } = JSON.parse(text.startsWith("{") ? text : /^data: (.*)$/m.exec(text)![1]);
  return JSON.parse(result.content[0].text);
}

/** As a client finds it: from the refusal to the address of the approval page. */
async function approvalPage(request: APIRequestContext): Promise<string> {
  const refused = await call(request);
  expect(refused.status()).toBe(401);
  const metadata = /resource_metadata="([^"]+)"/.exec(refused.headers()["www-authenticate"])![1];
  const { resource, authorization_servers } = await (await request.get(metadata)).json();
  const { authorization_endpoint } = await (await request.get(`${authorization_servers[0]}/.well-known/oauth-authorization-server`)).json();
  const query = { response_type: "code", client_id, redirect_uri, resource, state: "e2e", code_challenge: createHash("sha256").update(VERIFIER).digest("base64url"), code_challenge_method: "S256" };
  return `${authorization_endpoint}?${new URLSearchParams(query)}`;
}

async function approve(page: Page, request: APIRequestContext): Promise<string> {
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByText("Back in the app")).toBeVisible();
  const back = new URL(page.url()).searchParams;
  expect([back.get("state"), back.get("iss")]).toEqual(["e2e", API]);
  const res = await request.post(`${API}/api/mcp/oauth/token`, { form: { grant_type: "authorization_code", client_id, redirect_uri, code: back.get("code")!, code_verifier: VERIFIER } });
  expect(res.status()).toBe(200);
  return (await res.json()).access_token;
}

test("an app connects through the approval page, and is changed and ended in Settings", async ({ page, request }) => {
  await page.goto(await approvalPage(request));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Let 127.0.0.1:${E2E_EVENTOR_PORT} into Oxygen?`);
  await expect(page.getByText("e2e-admin@oxygen.test")).toBeVisible();
  await expect(page.getByRole("button", { name: "Do not approve" })).toBeFocused();
  // The page starts from the last choice, which an earlier run on this database may have made.
  for (const [box, on] of [["Ordinary edits", true], ["Pictures of maps", true], ["Personal data", false], ["Dangerous operations", false], ["Administration of Oxygen", false]] as const) await page.getByLabel(box).setChecked(on);
  const token = await approve(page, request);
  expect((await call(request, token)).status()).toBe(200);

  await page.goto("/settings?tab=apps");
  const app = page.getByTestId("connected-app").first();
  await expect(app).toContainText("Stub app");
  await expect(app.getByTestId("connected-app-scopes")).toHaveText("Read · Ordinary edits · Pictures of maps");
  await app.getByTestId("connected-app-change").click();
  await app.getByTestId("scope-write").uncheck();
  await app.getByTestId("scope-people").check();
  await app.getByTestId("connected-app-save").click();
  await expect(app.getByTestId("connected-app-scopes")).toHaveText("Read · Pictures of maps · Personal data");
  await app.getByTestId("connected-app-activity").click();
  await expect(app.getByTestId("connected-app-calls")).toContainText("Changed");

  const count = await page.getByTestId("connected-app").count();
  await app.getByTestId("connected-app-end").click();
  await app.getByTestId("connected-app-end-confirm").click();
  await expect(page.getByTestId("connected-app")).toHaveCount(count - 1);
  expect((await call(request, token)).status()).toBe(401);
});

test("a no goes back to the app, and only some events can be chosen", async ({ page, request }) => {
  const address = await approvalPage(request);
  await page.goto(address);
  const events = page.locator(".events");
  await expect(events).toBeHidden();
  await page.getByLabel("Only these").check();
  await expect(events).toBeVisible();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByText("Tick at least one event")).toBeVisible();
  await page.getByRole("button", { name: "Do not approve" }).click();
  await expect(page.getByText("Back in the app")).toBeVisible();
  expect(new URL(page.url()).searchParams.get("error")).toBe("access_denied");
});

test("a risky step waits for a yes on Oxygen's own page", async ({ page, request }) => {
  await page.goto(await approvalPage(request));
  await page.getByLabel("Dangerous operations").check();
  await page.getByLabel("Administration of Oxygen").check();
  const token = await approve(page, request);
  const read = await tool(request, token, "oxygen_read", { event: "itest", calls: [{ op: "course.list", limit: 1, fields: ["id", "name"] }] });
  const [{ id, name }] = read.results[0].result;
  const ask = { what: `Delete the course ${name} in the test event`, event: "itest", calls: [{ op: "course.delete", input: { id } }] };
  const { approve: address, confirm } = await tool(request, token, "oxygen_preview", ask);

  await page.goto(address);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("asks for your approval");
  await expect(page.locator(".step")).toContainText(name);
  await expect(page.locator("blockquote")).toHaveText(ask.what);
  expect((await tool(request, token, "oxygen_danger", { ...ask, confirm })).error.code).toBe("NOT_APPROVED");
  await page.getByRole("button", { name: "Do not approve" }).click();
  await expect(page.getByText("Nothing will be done")).toBeVisible();
  expect((await tool(request, token, "oxygen_danger", { ...ask, confirm })).error.code).toBe("DENIED");
});
