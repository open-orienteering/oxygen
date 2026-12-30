import type { FastifyRequest } from "fastify";
import { describe, expect, it } from "vitest";
import { addressFilter, clientAddress, createRateLimiter } from "../mcp/public-guard.js";

const from = (forwarded?: string | string[], remoteAddress = "10.0.0.9") =>
  ({ headers: forwarded === undefined ? {} : { "x-forwarded-for": forwarded }, socket: { remoteAddress } }) as unknown as FastifyRequest;

describe("clientAddress", () => {
  it.each([
    [from(), "10.0.0.9"],
    [from("203.0.113.7"), "203.0.113.7"],
    [from("160.79.104.1, 203.0.113.7"), "203.0.113.7"],
    [from(["160.79.104.1", "203.0.113.7"]), "203.0.113.7"],
    [from(" "), "10.0.0.9"],
  ])("is what the platform saw, not what the caller wrote", (req, expected) => {
    expect(clientAddress(req)).toBe(expected);
  });
});

describe("addressFilter", () => {
  it("admits Claude's own addresses when nothing is set", () => {
    const allowed = addressFilter("");
    expect(["160.79.104.0", "160.79.111.255", "153.61.223.255", "::ffff:160.79.104.10"].filter((address) => !allowed(address))).toEqual([]);
    expect(["160.79.112.0", "153.61.224.0", "127.0.0.1", "2001:db8::1", "", "160.79.104.1, x"].filter(allowed)).toEqual([]);
  });

  it("takes single addresses and both families", () => {
    const allowed = addressFilter("203.0.113.7, 2001:db8::/32");
    expect(allowed("203.0.113.7")).toBe(true);
    expect(allowed("203.0.113.8")).toBe(false);
    expect(allowed("2001:db8:1::5")).toBe(true);
    expect(allowed("2001:db9::5")).toBe(false);
    expect(addressFilter("ANY")("whoever")).toBe(true);
  });

  it.each(["example.com", "10.0.0.0/33", "10.0.0.0/", "10.0.0.0/8/8", "10.0.0/8", "2001:db8::/129"])("throws on %s, rather than let nobody or everybody in", (range) => {
    expect(() => addressFilter(range)).toThrow(/MCP_ALLOWED_CIDRS/);
  });
});

describe("createRateLimiter", () => {
  it("counts per key and starts over with a new window", () => {
    let now = 0;
    const limiter = createRateLimiter({ limit: 2, windowMs: 60_000, now: () => now });
    expect([limiter.take("a"), limiter.take("a"), limiter.take("b")]).toEqual([null, null, null]);
    now = 20_500;
    expect(limiter.take("a")).toBe(40);
    now = 60_000;
    expect(limiter.take("a")).toBeNull();
  });

  it("counts amounts, and leaves out the one that is too much", () => {
    const limiter = createRateLimiter({ limit: 100, windowMs: 1000, now: () => 0 });
    expect(limiter.take("a", 60)).toBeNull();
    expect(limiter.take("a", 60)).toBe(1);
    expect(limiter.take("a", 40)).toBeNull();
  });

  it("holds no more than so many keys", () => {
    const limiter = createRateLimiter({ limit: 1, windowMs: 1000, maxKeys: 2, now: () => 0 });
    for (const key of ["a", "b", "c"]) limiter.take(key);
    expect(limiter.take("c")).toBe(1);
    expect(limiter.take("a")).toBeNull();
  });
});
