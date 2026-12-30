import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registerSecurityHeaders } from "../securityHeaders.js";

describe("registerSecurityHeaders", () => {
  it("adds nosniff to ordinary routes, JSON and errors alike, and keeps a route's own value", async () => {
    const app = Fastify();
    registerSecurityHeaders(app);
    app.get("/health", async () => ({ status: "ok" }));
    app.get("/boom", async () => {
      throw new Error("x");
    });
    app.get("/own", async (_req, reply) => reply.header("X-Content-Type-Options", "custom").send("x"));
    await app.ready();
    expect((await app.inject({ url: "/health" })).headers["x-content-type-options"]).toBe("nosniff");
    expect((await app.inject({ url: "/boom" })).headers["x-content-type-options"]).toBe("nosniff");
    expect((await app.inject({ url: "/nowhere" })).headers["x-content-type-options"]).toBe("nosniff");
    expect((await app.inject({ url: "/own" })).headers["x-content-type-options"]).toBe("custom");
    await app.close();
  });

  it("keeps the web app out of other sites' frames, and leaves a page its own rule", async () => {
    const app = Fastify();
    registerSecurityHeaders(app);
    app.get("/", async (_req, reply) => reply.type("text/html; charset=utf-8").send("<p>x</p>"));
    app.get("/own", async (_req, reply) => reply.type("text/html").header("Content-Security-Policy", "frame-ancestors 'none'").header("X-Frame-Options", "DENY").send("<p>x</p>"));
    app.get("/json", async () => ({}));
    await app.ready();
    expect((await app.inject({ url: "/" })).headers).toMatchObject({ "content-security-policy": "frame-ancestors 'self'", "x-frame-options": "SAMEORIGIN" });
    expect((await app.inject({ url: "/own" })).headers).toMatchObject({ "content-security-policy": "frame-ancestors 'none'", "x-frame-options": "DENY" });
    expect((await app.inject({ url: "/json" })).headers["x-frame-options"]).toBeUndefined();
    await app.close();
  });
});
