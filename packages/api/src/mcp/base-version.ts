/**
 * An edit names the version it was made from (docs/system/mcp.md §6.2). The
 * routers let `baseVersion` be left out, which then overwrites whatever is
 * there; an MCP client may not.
 */
import { isObject, isReference } from "./refs.js";

/**
 * The version fields the input leaves out although it has what they belong to.
 * What a reference stands for is not known yet: look again once it is.
 */
export function missingVersions(fields: readonly string[], input: unknown): string[] {
  const missing: string[] = [];
  const walk = (value: unknown, [head, ...rest]: readonly string[], at: string) => {
    if (isReference(value)) return;
    if (head === "[]") {
      if (Array.isArray(value)) value.forEach((item, i) => walk(item, rest, `${at}[${i}]`));
      return;
    }
    if (head === "*") {
      if (isObject(value)) for (const [key, item] of Object.entries(value)) walk(item, rest, at ? `${at}.${key}` : key);
      return;
    }
    const place = /^\[(\d+)\]$/.exec(head);
    if (place) {
      if (Array.isArray(value) && value.length > Number(place[1])) walk(value[Number(place[1])], rest, `${at}${head}`);
      return;
    }
    const path = at ? `${at}.${head}` : head;
    if (rest.length > 0) {
      if (isObject(value) && value[head] != null) walk(value[head], rest, path);
    } else if (at === "" ? !isObject(value) || value[head] == null : isObject(value) && value[head] == null) {
      missing.push(path);
    }
  };
  for (const field of fields) walk(input, field.split("."), "");
  return missing;
}
