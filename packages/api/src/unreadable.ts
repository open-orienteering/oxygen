import { ZodError } from "zod";

/** What a stored value fails on, short enough for a report line: the first few issues with their paths. */
export function whyUnreadable(error: unknown): string {
  if (error instanceof ZodError) {
    const issues = error.issues.slice(0, 3).map((i) => `${i.path.length ? `${i.path.join(".")}: ` : ""}${i.message}`);
    return `${issues.join("; ")}${error.issues.length > 3 ? `; and ${error.issues.length - 3} more` : ""}`;
  }
  return error instanceof Error ? error.message : String(error);
}
