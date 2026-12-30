/**
 * The secrets of a connection (docs/system/mcp.md §9.2): random, with a prefix
 * that says which kind it is, and kept only as their hash. Not signed tokens:
 * every call reads the database anyway, and this service then holds no key.
 */
import { createHash, randomBytes } from "node:crypto";

const PREFIX = { access: "oxa_", refresh: "oxr_", code: "oxc_" } as const;
export type SecretKind = keyof typeof PREFIX;

export const mintSecret = (kind: SecretKind) => `${PREFIX[kind]}${randomBytes(32).toString("base64url")}`;

/** Before the database is asked: what has another form was never minted here. */
export const isSecret = (kind: SecretKind, text: string) => text.startsWith(PREFIX[kind]) && /^[A-Za-z0-9_-]{43}$/.test(text.slice(4));

export const hashOf = (secret: string) => createHash("sha256").update(secret).digest("hex");
