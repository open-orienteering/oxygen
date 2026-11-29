import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { trpc } from "../lib/trpc";
import { isNetworkClassError } from "../lib/session-recovery";
import { canAutoSignIn, startSignIn } from "../lib/sign-in-navigation";
import { probeSession, type ProbeResult } from "../lib/session-probe";
import { getActiveBaseUrl } from "../lib/node-discovery";
import {
  loadLastIdentity,
  resolveCurrentUser,
  saveLastIdentity,
  type Identity,
} from "../lib/current-user-state";

export type CurrentUser = {
  id: string;
  email: string;
  displayName: string;
  isAdmin: boolean;
};

/** "expired": the probe saw a sign-in redirect; "unreachable": no answer, nothing to reload for. */
export type SessionState = "ok" | ProbeResult;

type CurrentUserValue = {
  user: CurrentUser | null;
  identityEmail: string | null;
  authEnabled: boolean;
  isLoading: boolean;
  /** Running on the last known identity while `users.me` cannot be reached. */
  degraded: boolean;
  sessionState: SessionState;
};

const CurrentUserContext = createContext<CurrentUserValue | null>(null);

function hasTrpcCode(err: unknown): boolean {
  const code = (err as { data?: { code?: unknown } | null } | null)?.data?.code;
  return typeof code === "string" && code.length > 0;
}

/** While `users.me` is failing it is retried this often (on top of online / focus refetches). */
const ERROR_REFETCH_MS = 15_000;

export function CurrentUserProvider({ children }: { children: ReactNode }) {
  const me = trpc.users.me.useQuery(undefined, {
    staleTime: 60_000,
    retry: 1,
    refetchInterval: (q) => (q.state.status === "error" ? ERROR_REFETCH_MS : false),
  });
  // No answer from our API: a network-class failure, or an error without
  // a tRPC code (the bundled nginx answers 502/504 with its own JSON).
  const networkClass = me.isError && (isNetworkClassError(me.error) || !hasTrpcCode(me.error));
  const [lastKnown, setLastKnown] = useState<Identity | null>(() => loadLastIdentity());
  const [sessionState, setSessionState] = useState<SessionState>("ok");
  const refetchedAfterOkProbe = useRef(false);
  // Has the server answered `users.me` since this page loaded? Until then
  // the event list has nothing typed into it yet (a restored cache is not
  // an answer), so it may sign in by itself; after that a create form or an
  // Eventor import dialog may be open, and it only gets the banner (WEB-04).
  const [loadedAt] = useState(() => Date.now());
  const answeredThisLoad = useRef(false);
  useEffect(() => {
    if (me.isSuccess && me.dataUpdatedAt >= loadedAt) answeredThisLoad.current = true;
  }, [me.isSuccess, me.dataUpdatedAt, loadedAt]);

  useEffect(() => {
    if (!me.data) return;
    const identity: Identity = {
      authEnabled: me.data.authEnabled,
      user: me.data.user ?? null,
      identityEmail: me.data.identityEmail ?? null,
    };
    saveLastIdentity(identity);
    setLastKnown(identity);
  }, [me.data]);

  const resolved = resolveCurrentUser({
    data: me.data
      ? { authEnabled: me.data.authEnabled, user: me.data.user ?? null, identityEmail: me.data.identityEmail ?? null }
      : undefined,
    isLoading: me.isLoading,
    networkClass,
    lastKnown,
  });
  const nothingMounted = resolved.isLoading;
  const nothingMountedRef = useRef(nothingMounted);
  nothingMountedRef.current = nothingMounted;

  // Each network-class failure of `users.me`: unreachable server, or an
  // expired IAP session? Only the second is fixed by a reload, and only a
  // page with nothing open reloads by itself (WEB-04); a station in use
  // gets a banner instead.
  useEffect(() => {
    if (!networkClass) {
      setSessionState("ok");
      refetchedAfterOkProbe.current = false;
      return;
    }
    let cancelled = false;
    void probeSession(fetch, getActiveBaseUrl()).then((result) => {
      if (cancelled) return;
      if (result === "ok") {
        // The server answers: the failure was transient. Ask once more now
        // rather than waiting for the interval.
        setSessionState("ok");
        if (!refetchedAfterOkProbe.current) {
          refetchedAfterOkProbe.current = true;
          void me.refetch();
        }
        return;
      }
      setSessionState(result);
      // An expired session is renewed by a sign-in navigation that reaches
      // IAP (a reload would be answered by the service worker and change
      // nothing: docs/bugfixes/pwa-iap-reload-loop.md). By itself only
      // where nothing can be lost: nothing mounted yet, or the event list
      // before the server has answered in this page load.
      // One attempt per tab per half hour, none right after a return from
      // sign-in, never on the kiosk / start screen or with a venue node.
      const pathname = window.location.pathname;
      if (
        result === "expired" &&
        (nothingMountedRef.current || (pathname === "/" && !answeredThisLoad.current)) &&
        canAutoSignIn({ pathname, activeBaseUrl: getActiveBaseUrl() })
      ) {
        startSignIn();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [networkClass, me.errorUpdatedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const value: CurrentUserValue = {
    user: resolved.user,
    identityEmail: resolved.identityEmail,
    authEnabled: resolved.authEnabled,
    isLoading: resolved.isLoading,
    degraded: resolved.degraded,
    sessionState,
  };
  return (
    <CurrentUserContext.Provider value={value}>
      {children}
    </CurrentUserContext.Provider>
  );
}

export function useCurrentUser(): CurrentUserValue {
  const ctx = useContext(CurrentUserContext);
  if (!ctx) {
    throw new Error("useCurrentUser must be used within CurrentUserProvider");
  }
  return ctx;
}
