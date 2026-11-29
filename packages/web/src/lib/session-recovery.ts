/**
 * Helpers for recovering from expired Google IAP sessions in the PWA.
 *
 * When the IAP cookie expires, same-origin `/trpc` fetches redirect to
 * accounts.google.com and fail as CORS `TypeError: Failed to fetch` —
 * a network-class error with no tRPC `data.code`. A full document
 * navigation that reaches IAP refreshes the cookie (lib/sign-in-navigation.ts,
 * which also guards against loops); these helpers classify the failure.
 *
 * Some IAP / proxy setups return the login page as same-origin HTML
 * instead of a CORS-failing redirect. That becomes
 * `Unexpected token '<', "<html><hea"... is not valid JSON` — also a
 * session-class failure (see `isHtmlResponseError`).
 */

import { isHtmlResponseError } from "./html-api-response";

export function isNetworkClassError(err: unknown): boolean {
  if (err == null) return false;

  // tRPC client errors expose `data.code` for real procedure failures.
  const data = (err as { data?: { code?: string } | null }).data;
  if (data && typeof data.code === "string" && data.code.length > 0) {
    return false;
  }

  const message =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : String((err as { message?: unknown }).message ?? "");

  if (isHtmlResponseError(err)) return true;

  return /failed to fetch|networkerror|load failed|network request failed|fetch failed/i.test(
    message,
  );
}

export function isNotFoundError(err: unknown): boolean {
  const code = (err as { data?: { code?: string } | null } | null)?.data?.code;
  return code === "NOT_FOUND";
}
