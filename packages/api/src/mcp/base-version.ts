/**
 * An edit names the version it was made from (docs/system/mcp.md §6.2). The
 * routers let `baseVersion` be left out, which then overwrites whatever is
 * there; an MCP client may not.
 */

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The version fields the input leaves out although it has what they belong to. */
export function missingVersions(fields: readonly string[], input: unknown): string[] {
  const missing: string[] = [];
  const walk = (value: unknown, parts: readonly string[], at: string) => {
    const [head, ...rest] = parts;
    if (head === "[]") {
      if (Array.isArray(value)) value.forEach((item, i) => walk(item, rest, `${at}[${i}]`));
      return;
    }
    const path = at ? `${at}.${head}` : head;
    if (rest.length > 0) {
      if (isObject(value) && value[head] != null) walk(value[head], rest, path);
    } else if ((at === "" || isObject(value)) && (!isObject(value) || value[head] == null)) {
      missing.push(path);
    }
  };
  for (const field of fields) walk(input, field.split("."), "");
  return missing;
}
