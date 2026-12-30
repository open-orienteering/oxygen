/**
 * An edit names the version it was made from (docs/system/mcp.md §6.2). The
 * routers let `baseVersion` be left out, which then overwrites whatever is
 * there; an MCP client may not.
 */
import { isObject, isReference } from "./refs.js";
import type { VersionField } from "./schema.js";

/**
 * The version fields the input leaves out although it has what they belong to.
 * What a reference stands for is not known yet: look again once it is.
 */
export function missingVersions(fields: readonly VersionField[], input: unknown): string[] {
  const missing: string[] = [];
  const walk = (value: unknown, beside: readonly string[], [head, ...rest]: readonly string[], at: string) => {
    if (isReference(value)) return;
    if (head === "[]") {
      if (Array.isArray(value)) value.forEach((item, i) => walk(item, beside, rest, `${at}[${i}]`));
      return;
    }
    if (head === "*") {
      if (isObject(value)) for (const [key, item] of Object.entries(value)) walk(item, beside, rest, at ? `${at}.${key}` : key);
      return;
    }
    const place = /^\[(\d+)\]$/.exec(head);
    if (place) {
      if (Array.isArray(value) && value.length > Number(place[1])) walk(value[Number(place[1])], beside, rest, `${at}${head}`);
      return;
    }
    const path = at ? `${at}.${head}` : head;
    if (rest.length > 0) {
      if (isObject(value) && value[head] != null) walk(value[head], beside, rest, path);
    } else if (isObject(value) && beside.some((name) => value[name] == null)) {
      return; // the input has another of its forms
    } else if (at === "" ? !isObject(value) || value[head] == null : isObject(value) && value[head] == null) {
      missing.push(path);
    }
  };
  for (const { path, beside = [] } of fields) walk(input, beside, path.split("."), "");
  return missing;
}
