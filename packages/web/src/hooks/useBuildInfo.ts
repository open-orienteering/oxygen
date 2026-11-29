import { useEffect, useState } from "react";

const API_BASE = import.meta.env.VITE_API_URL ?? "";

export interface BuildInfo {
  startedAt: string;
  buildId?: string | null;
  deployRef?: string | null;
  /** `OXYGEN_VERSION` baked into the server's image (`0.7.0`,
   *  `0.7.0-3-gabc1234`); null on a build without one. */
  version?: string | null;
}

/** Runtime provenance for the image currently serving the API. */
export function useBuildInfo(): BuildInfo | null {
  const [info, setInfo] = useState<BuildInfo | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(`${API_BASE}/api/version`, {
      cache: "no-store",
      // An expired IAP session answers with a redirect to Google sign-in;
      // following it only fails on CORS. Unfollowed, it is an opaque
      // response that is not `ok`: nothing to show, nothing logged.
      redirect: "manual",
      signal: controller.signal,
    })
      .then((response) => response.ok ? response.json() as Promise<BuildInfo> : null)
      .then((data) => {
        if (data) setInfo(data);
      })
      .catch((error: unknown) => {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          console.warn("Could not load build provenance", error);
        }
      });

    return () => controller.abort();
  }, []);

  return info;
}
