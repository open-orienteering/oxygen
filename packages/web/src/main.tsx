import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { QueryClient } from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { httpBatchLink } from "@trpc/client";
import { eventScopedTrpcFetch, trpc } from "./lib/trpc";
import { cloudOwnedApart } from "./lib/trpc-links";
import { queryCachePersister, WEB_BUILD } from "./lib/offline/persister";
import { claimCacheBuild } from "./lib/offline/cache-scope";
import { isPersistableQuery } from "./lib/offline/cache-scope";
import { startNodeDiscovery } from "./lib/node-discovery";
import { dropLegacyCaches } from "./lib/legacy-caches";
import { consumeSignInReturn } from "./lib/sign-in-navigation";
import { CurrentUserProvider } from "./context/CurrentUserContext";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import "./index.css";

// 24 hours — how long unused query data is kept in the persisted cache
const GC_TIME_DEFAULT = 24 * 60 * 60 * 1000;

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5000,
      retry: 1,
      gcTime: GC_TIME_DEFAULT,
    },
  },
});

const persister = queryCachePersister;
// Before the first restore and the first write: what is persisted from here on names this build.
claimCacheBuild(queryClient, WEB_BUILD);

// In dev, Vite proxies /trpc → localhost:3002.
// In Docker, nginx proxies /trpc → localhost:3001.
// Override with VITE_API_URL for other setups.
const API_URL = import.meta.env.VITE_API_URL
  ? `${import.meta.env.VITE_API_URL}/trpc`
  : "/trpc";

// Back from a sign-in navigation (lib/sign-in-navigation.ts): drop its
// marker from the address bar before the router reads it.
consumeSignInReturn();

// Venue-node discovery (pivot Step 5): with a pinned venue URL, API calls
// route to the healthy venue box over LAN (Chrome LNA); otherwise
// everything stays same-origin against the cloud.
startNodeDiscovery();

const trpcClient = trpc.createClient({
  links: [
    // Cloud-owned mutations batch apart: a venue refuses a mixed batch (row G18).
    cloudOwnedApart(() => httpBatchLink({
      url: API_URL,
      // Rewrites onto the active venue node when one is up; pass-through
      // otherwise.
      fetch: eventScopedTrpcFetch,
      headers() {
        // Extract the first path segment as the competition nameId.
        // e.g. /my_competition/dashboard → "my_competition"
        // Pages outside a competition (selector, /settings) have no nameId.
        // Keep this list in sync with RESERVED_EVENT_SLUGS in the API.
        const match = window.location.pathname.match(/^\/([^/]+)/);
        const nameId = match?.[1];
        const reserved =
          nameId === "admin" || nameId === "library" || nameId === "settings";
        const headers: Record<string, string> = {};
        if (nameId && !reserved) headers["x-competition-id"] = nameId;
        const kioskKey = new URLSearchParams(window.location.search).get("k");
        if (kioskKey) headers["x-kiosk-key"] = kioskKey;
        return headers;
      },
    })),
  ],
});

// The tile cache of the retired tile layer (E4b): its route is gone, its entries are not.
void dropLegacyCaches();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <trpc.Provider client={trpcClient} queryClient={queryClient}>
      <PersistQueryClientProvider
        client={queryClient}
        persistOptions={{
          persister,
          // Max age for persisted cache: 24 hours.
          // Station pages override gcTime to Infinity for their critical queries.
          maxAge: GC_TIME_DEFAULT,
          // Dehydrate mutations too so pending offline mutations survive reload
          dehydrateOptions: {
            shouldDehydrateMutation: () => true,
            // Per-card lookups stay in memory (WEB-02, cache-scope.ts).
            shouldDehydrateQuery: isPersistableQuery,
          },
        }}
      >
        {/* Outermost boundary (WEB-15): a throw in a provider (user, devices,
            printer) shows a fallback with Try again / Reload, not a blank page. */}
        <ErrorBoundary>
          <BrowserRouter>
            <CurrentUserProvider>
              <App />
            </CurrentUserProvider>
          </BrowserRouter>
        </ErrorBoundary>
      </PersistQueryClientProvider>
    </trpc.Provider>
  </StrictMode>,
);
