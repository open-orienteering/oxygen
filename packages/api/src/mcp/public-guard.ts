/**
 * What stands before the token check on an address the internet can reach
 * (docs/system/mcp.md §8.3): a filter on the caller's address and a count of
 * its requests. Both keep noise out. The lock is the token.
 */
import { BlockList, isIP } from "node:net";
import type { FastifyRequest } from "fastify";

/** Where Claude's hosted apps call from (platform.claude.com, "IP addresses", outbound). */
const ANTHROPIC = "160.79.104.0/21,153.61.208.0/20";

/**
 * The caller. The platform puts the address it saw last, behind whatever the
 * caller wrote there itself, so only the last entry counts.
 */
export function clientAddress(req: Pick<FastifyRequest, "headers" | "socket">): string {
  const forwarded = [req.headers["x-forwarded-for"] ?? ""].flat().join(",");
  return forwarded.split(",").at(-1)!.trim() || (req.socket.remoteAddress ?? "");
}

/** Whether `MCP_ALLOWED_CIDRS` admits an address; `any` admits all. Throws on what is no range. */
export function addressFilter(ranges = process.env.MCP_ALLOWED_CIDRS): (address: string) => boolean {
  const text = ranges?.trim() || ANTHROPIC;
  if (text.toLowerCase() === "any") return () => true;
  const list = new BlockList();
  for (const range of text.split(",").map((entry) => entry.trim()).filter(Boolean)) {
    const [net, prefix, ...rest] = range.split("/");
    const family = isIP(net);
    const bits = family === 4 ? 32 : 128;
    const length = prefix === undefined ? bits : /^\d{1,3}$/.test(prefix) ? Number(prefix) : NaN;
    if (!family || rest.length > 0 || !(length <= bits)) throw new Error(`MCP_ALLOWED_CIDRS: "${range}" is no address range, such as 160.79.104.0/21.`);
    list.addSubnet(net, length, family === 4 ? "ipv4" : "ipv6");
  }
  return (address) => {
    const family = isIP(address);
    return family !== 0 && list.check(address, family === 4 ? "ipv4" : "ipv6");
  };
}

export interface RateLimiter {
  /** Counts `amount`; the seconds to wait when that is over the limit, else null. */
  take(key: string, amount?: number): number | null;
}

/** So many per key in each window. In memory: one instance serves the address, and a restart may forget. */
export function createRateLimiter({ limit, windowMs, maxKeys = 10_000, now = Date.now }: { limit: number; windowMs: number; maxKeys?: number; now?: () => number }): RateLimiter {
  const windows = new Map<string, { endsAt: number; used: number }>();
  return {
    take(key, amount = 1) {
      const at = now();
      let window = windows.get(key);
      if (!window || window.endsAt <= at) {
        // The oldest go first: a map keeps its order.
        windows.delete(key);
        for (const [old, { endsAt }] of windows) {
          if (windows.size < maxKeys && endsAt > at) break;
          windows.delete(old);
        }
        window = { endsAt: at + windowMs, used: 0 };
        windows.set(key, window);
      }
      if (window.used + amount > limit) return Math.ceil((window.endsAt - at) / 1000);
      window.used += amount;
      return null;
    },
  };
}
