import Fastify from "fastify";
import { Writable } from "node:stream";
import { expect, it } from "vitest";
import { requestForLog } from "../request-log.js";

it("the server's log keeps the address of a request, but not the token in one for a file", async () => {
  let log = "";
  const stream = new Writable({ write: (chunk, _encoding, done) => { log += String(chunk); done(); } });
  const server = Fastify({ logger: { level: "info", stream, serializers: { req: requestForLog } } });
  server.put("/*", async () => "ok");
  for (const url of ["/api/mcp/files/up/s3cret?x=1", "/api/maps/ev/maps.pdf?maps=1"]) await server.inject({ method: "PUT", url });
  await server.close();
  expect(log).toContain('"url":"/api/mcp/files/up/…"');
  expect(log).toContain('"url":"/api/maps/ev/maps.pdf?maps=1"');
  expect(log).not.toContain("s3cret");
});
