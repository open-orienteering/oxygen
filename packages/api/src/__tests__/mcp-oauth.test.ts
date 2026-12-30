/** The parts of the sign-in that need no database (docs/system/mcp.md §9.2). */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { provesChallenge, refreshVerdict } from "../mcp/oauth/exchange.js";
import { formOf } from "../mcp/oauth/routes.js";
import { hashOf, isSecret, mintSecret } from "../mcp/oauth/tokens.js";

describe("secrets", () => {
  it("are random, say their kind, and are known by their hash", () => {
    const [one, two] = [mintSecret("access"), mintSecret("access")];
    expect(one).toMatch(/^oxa_[\w-]{43}$/);
    expect(one).not.toBe(two);
    expect(hashOf(one)).toMatch(/^[0-9a-f]{64}$/);
    expect(isSecret("access", one)).toBe(true);
    for (const text of ["", mintSecret("refresh"), `${one}x`, one.slice(0, -1), `${one.slice(0, -1)}'`]) expect(isSecret("access", text), text).toBe(false);
  });
});

describe("provesChallenge", () => {
  // RFC 7636, appendix B.
  const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
  it("takes the verifier and nothing else", () => {
    expect(provesChallenge(verifier, challenge)).toBe(true);
    expect(provesChallenge(`${verifier.slice(0, -1)}l`, challenge)).toBe(false);
    expect(provesChallenge(challenge, challenge)).toBe(false);
    expect(provesChallenge(verifier, "")).toBe(false);
  });
  it("takes no verifier that is too short to be one", () => {
    expect(provesChallenge("short", createHash("sha256").update("short").digest("base64url"))).toBe(false);
  });
});

describe("refreshVerdict", () => {
  const now = new Date("2027-01-01T12:00:00Z");
  const at = (seconds: number) => new Date(now.getTime() + seconds * 1000);
  it.each([
    ["rotate", { usedAt: null, revokedAt: null, expiresAt: at(1) }],
    ["dead", { usedAt: null, revokedAt: null, expiresAt: at(0) }],
    ["retry", { usedAt: at(-30), revokedAt: null, expiresAt: at(1) }],
    ["reuse", { usedAt: at(-31), revokedAt: null, expiresAt: at(1) }],
    ["reuse", { usedAt: at(-31), revokedAt: null, expiresAt: at(-1) }],
    ["reuse", { usedAt: null, revokedAt: at(-1), expiresAt: at(1) }],
  ])("is %s", (verdict, token) => {
    expect(refreshVerdict(token, now)).toBe(verdict);
  });
});

describe("formOf", () => {
  it("reads a form, and counts an empty field as left out", () => {
    expect([...formOf("grant_type=refresh_token&a=b%20c+d&empty=")!]).toEqual([["grant_type", "refresh_token"], ["a", "b c d"]]);
    expect(formOf("")!.size).toBe(0);
  });
  it("takes no field twice", () => {
    expect(formOf("code=1&code=2")).toBeNull();
    expect(formOf("code=&code=2")!.get("code")).toBe("2");
  });
});
