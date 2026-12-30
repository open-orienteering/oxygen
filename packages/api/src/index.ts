// Mount the BigInt JSON polyfill before anything else loads — Prisma
// models surface BigInt PKs throughout the response pipeline.
import "./bigint-json.js";
import { createShutdown, installUnhandledRejectionLogger } from "./process-guards.js";

import { accessSync, constants } from "node:fs";
import type { AppRouter } from "./routers/index.js";
export type { AppRouter };
import { disconnectAll } from "./db.js";
import { buildServer, profileFromEnv } from "./server.js";
import { describeSyncAuth } from "./sync/googleIdToken.js";
import { nodeRole } from "./sync/nodeIdentity.js";
import "dotenv/config";

const PORT = parseInt(process.env.PORT ?? "3002", 10);
const HOST = process.env.HOST ?? "0.0.0.0";

async function main() {
  installUnhandledRejectionLogger();
  const { server, startBackground, stopBackground } = await buildServer(profileFromEnv());
  await startBackground();

  await server.listen({ port: PORT, host: HOST });

  if (nodeRole() === "venue") {
    const auth = describeSyncAuth(process.env, (p) => {
      try {
        accessSync(p, constants.R_OK);
        return true;
      } catch {
        return false;
      }
    });
    server.log[auth.level](auth.message);
  }

  const shutdown = createShutdown({
    steps: [
      {
        // Hands the lease back so the replacement instance picks the
        // background jobs up immediately instead of waiting out the TTL.
        name: "background",
        run: () => {
          server.log.info("Shutting down");
          return stopBackground();
        },
      },
      { name: "server", run: () => server.close() },
      { name: "database", run: () => disconnectAll() },
    ],
  });
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
