import { appRouter } from "../routers/index.js";
import { buildRegistry, type Registry } from "./registry.js";

let registry: Registry | undefined;

/** The registry of Oxygen's own router, built on first use. */
export function appRegistry(): Registry {
  registry ??= buildRegistry(appRouter);
  return registry;
}
