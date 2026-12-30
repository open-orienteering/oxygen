/** What the server's own log keeps of a request. */
import type { FastifyRequest } from "fastify";
import { UPLOAD_PATH } from "./mcp/files.js";

/** Fastify's own fields. The address of a place for a file is its credential (docs/system/mcp.md §6.7), so that one is cut short. */
export function requestForLog(req: FastifyRequest) {
  const url = req.url.startsWith(`${UPLOAD_PATH}/`) ? `${UPLOAD_PATH}/…` : req.url;
  return { method: req.method, url, host: req.host, remoteAddress: req.ip, remotePort: req.socket?.remotePort };
}
