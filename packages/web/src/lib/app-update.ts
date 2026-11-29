/**
 * Staleness detection for the running app.
 *
 * Two things go stale independently. The API process is caught by a new
 * `startedAt` from `/api/version`, and the web bundle by a service worker
 * waiting to take over. Only the first is fixed by reloading: while a
 * worker is waiting, the active one keeps serving the cached bundle, so a
 * soft reload leaves the operator on the old code. That is how a web-only
 * deploy used to strand a tab that had been open since before it.
 */

export type UpdateAction = "activate-service-worker" | "reload";

/**
 * The identity the version poller compares between checks.
 *
 * Deployments that bake a build id into the image (Cloud Run) report it in
 * `/api/version`; the process there restarts all the time without a code
 * change (scale-to-zero, instance swaps), so `startedAt` alone would show
 * a false "update available" prompt on every cold start. Dev and compose
 * servers have no build id and keep the restart-based behavior, where a
 * process restart really does imply new code.
 */
export function versionIdentity(payload: {
  startedAt: string;
  buildId?: string | null;
}): string {
  return payload.buildId || payload.startedAt;
}

export function resolveUpdateAction(sources: {
  apiRestarted: boolean;
  bundleWaiting: boolean;
}): { updateAvailable: boolean; action: UpdateAction | null } {
  if (sources.bundleWaiting) {
    return { updateAvailable: true, action: "activate-service-worker" };
  }
  if (sources.apiRestarted) {
    return { updateAvailable: true, action: "reload" };
  }
  return { updateAvailable: false, action: null };
}

/**
 * Wrap the service-worker activation with a hard-reload fallback.
 *
 * `updateServiceWorker(true)` reloads via the `controlling` event — which
 * never fires when the tab isn't controlled by a service worker (first
 * visit, hard reload, DevTools bypass) or when the waiting worker has
 * already been consumed by another tab. In those cases the button appeared
 * to do nothing. If the SW-driven reload hasn't torn the page down within
 * `fallbackMs`, force a plain reload; the page dies on reload, so a timer
 * that became redundant never fires.
 */
export function createUpdateActivator(opts: {
  activate: () => void;
  reload: () => void;
  fallbackMs?: number;
}): () => void {
  let fallbackScheduled = false;
  return () => {
    opts.activate();
    if (fallbackScheduled) return;
    fallbackScheduled = true;
    setTimeout(opts.reload, opts.fallbackMs ?? 2500);
  };
}

/**
 * Render the injected build timestamp as a compact local `YYYY-MM-DD HH:MM`.
 *
 * Non-date values (a placeholder in a dev build, say) are passed through so
 * the display never turns into "Invalid Date".
 */
export function formatBuildVersion(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    ` ${pad(d.getHours())}:${pad(d.getMinutes())}`
  );
}

/** Compact commit identity for the footer (`abcdef0`). */
export function formatBuildCommit(buildId: string | null | undefined): string | null {
  if (!buildId) return null;
  const sha = buildId.split("-", 1)[0];
  return sha.slice(0, 7);
}

/**
 * Reduce a full container reference to the tag/digest operators recognize.
 *
 * With the running `version`, a ref that is that version's own tag
 * (`v0.7.0` or `0.7.0` for `0.7.0`) gives `null`: the footer's
 * `Image:` part appears only when it says something the version does not
 * (`edge`, `stable`, `sha-…`, `source-…`, another release).
 */
export function formatDeployRef(deployRef: string, version?: string | null): string | null {
  const digestAt = deployRef.lastIndexOf("@");
  if (digestAt >= 0) return deployRef.slice(digestAt + 1);
  const tagAt = deployRef.lastIndexOf(":");
  const slashAt = deployRef.lastIndexOf("/");
  const tag = tagAt > slashAt ? deployRef.slice(tagAt + 1) : deployRef;
  if (version && (tag === version || tag === `v${version}`)) return null;
  return tag;
}

/**
 * The application version the footer shows: the server's (`OXYGEN_VERSION`
 * baked into its image), else the bundle's own (`__APP_VERSION__`, which is
 * `<package version>-dev` on a local build).
 */
export function displayVersion(
  serverVersion: string | null | undefined,
  bakedVersion: string,
): string {
  return serverVersion || bakedVersion;
}

const REPO_URL = "https://github.com/open-orienteering/oxygen";

/**
 * Where the footer's version links (docs/releases/README.md): a release
 * (`0.9.0`, `v0.10.0-rc.1`) to its GitHub release page; a build past a tag
 * (`0.9.0-3-gabc1234`, `git describe`) to its commit; a local `-dev` build
 * or anything else to nothing.
 */
export function versionUrl(version: string | null | undefined): string | null {
  if (!version) return null;
  const v = version.replace(/^v/, "");
  const described = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?-\d+-g([0-9a-f]{7,40})$/.exec(v);
  if (described) return `${REPO_URL}/commit/${described[1]}`;
  if (/-dev$/.test(v)) return null;
  if (/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/.test(v)) return `${REPO_URL}/releases/tag/v${v}`;
  return null;
}
