import { describe, it, expect, vi } from "vitest";
import {
  AUTO_WINDOW_MS,
  canAutoSignIn,
  consumeSignInReturn,
  signInOrReload,
  signInUrl,
  startSignIn,
  stripSignInParam,
} from "../sign-in-navigation";
import { bypassesServiceWorker, SIGNIN_PARAM } from "../sw-navigation";

function memory() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

const loc = (pathname: string, search = "", hash = "") => ({ pathname, search, hash });

describe("signInUrl / stripSignInParam", () => {
  it("adds the marker and keeps path, other params and hash", () => {
    expect(signInUrl(loc("/"), 5)).toBe(`/?${SIGNIN_PARAM}=5`);
    expect(signInUrl(loc("/itest/kiosk", "?k=abc", "#x"), 7)).toBe(`/itest/kiosk?k=abc&${SIGNIN_PARAM}=7#x`);
  });

  it("strips only the marker", () => {
    expect(stripSignInParam(loc("/itest", `?k=abc&${SIGNIN_PARAM}=7`, "#x"))).toBe("/itest?k=abc#x");
    expect(stripSignInParam(loc("/", `?${SIGNIN_PARAM}=7`))).toBe("/");
    expect(stripSignInParam(loc("/", "?k=abc"))).toBeNull();
  });
});

describe("the service worker lets sign-in navigations through", () => {
  it("bypasses the precached shell for the marker, API paths only otherwise", () => {
    expect(bypassesServiceWorker(signInUrl(loc("/"), 1))).toBe(true);
    expect(bypassesServiceWorker(signInUrl(loc("/itest/runners", "?k=a"), 1))).toBe(true);
    expect(bypassesServiceWorker("/trpc/users.me")).toBe(true);
    expect(bypassesServiceWorker("/api/version")).toBe(true);
    expect(bypassesServiceWorker("/")).toBe(false);
    expect(bypassesServiceWorker("/itest/runners?k=a")).toBe(false);
  });
});

describe("consumeSignInReturn", () => {
  it("cleans the address bar and records the return", () => {
    const replaceState = vi.fn();
    const storage = memory();
    const win = {
      location: loc("/itest", `?${SIGNIN_PARAM}=1&k=z`),
      history: { state: null, replaceState },
    } as unknown as Pick<Window, "location" | "history">;
    expect(consumeSignInReturn(win, storage, 1000)).toBe(true);
    expect(replaceState).toHaveBeenCalledWith(null, "", "/itest?k=z");
    // Coming back from sign-in: no automatic attempt right away.
    expect(canAutoSignIn({ pathname: "/", activeBaseUrl: "", storage, now: 2000 })).toBe(false);
  });

  it("does nothing on an ordinary load", () => {
    const replaceState = vi.fn();
    const win = { location: loc("/"), history: { state: null, replaceState } } as unknown as Pick<Window, "location" | "history">;
    expect(consumeSignInReturn(win, memory())).toBe(false);
    expect(replaceState).not.toHaveBeenCalled();
  });
});

describe("canAutoSignIn", () => {
  it("allows one attempt per window, however often the session is found expired (no loop)", () => {
    const storage = memory();
    const allowed = Array.from({ length: 20 }, (_, i) =>
      canAutoSignIn({ pathname: "/", activeBaseUrl: "", storage, now: 1_000 + i * 15_000 }),
    ).filter(Boolean);
    expect(allowed).toHaveLength(1);
    expect(canAutoSignIn({ pathname: "/", activeBaseUrl: "", storage, now: 1_000 + AUTO_WINDOW_MS })).toBe(true);
  });

  it("never with a venue node active, on public surfaces, or without storage", () => {
    expect(canAutoSignIn({ pathname: "/", activeBaseUrl: "http://10.0.0.5:3001", storage: memory() })).toBe(false);
    expect(canAutoSignIn({ pathname: "/itest/kiosk", activeBaseUrl: "", storage: memory() })).toBe(false);
    expect(canAutoSignIn({ pathname: "/itest/start-screen/1", activeBaseUrl: "", storage: memory() })).toBe(false);
    expect(canAutoSignIn({ pathname: "/", activeBaseUrl: "", storage: null })).toBe(false);
  });
});

describe("startSignIn / signInOrReload", () => {
  const win = () => {
    const assign = vi.fn();
    const reload = vi.fn();
    return { assign, reload, w: { location: { ...loc("/itest"), assign, reload } } as unknown as Pick<Window, "location"> };
  };

  it("navigates to the marked URL", () => {
    const { assign, w } = win();
    startSignIn(w, 9);
    expect(assign).toHaveBeenCalledWith(`/itest?${SIGNIN_PARAM}=9`);
  });

  it("signs in when expired, reloads otherwise", async () => {
    const a = win();
    await signInOrReload(async () => "expired", a.w);
    expect(a.assign).toHaveBeenCalledTimes(1);
    expect(a.reload).not.toHaveBeenCalled();
    const b = win();
    await signInOrReload(async () => "unreachable", b.w);
    expect(b.assign).not.toHaveBeenCalled();
    expect(b.reload).toHaveBeenCalledTimes(1);
  });
});
