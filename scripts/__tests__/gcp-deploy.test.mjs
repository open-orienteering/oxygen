import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DEPLOY = path.join(ROOT, "scripts/gcp/deploy.sh");

// A gcloud stand-in first on PATH: logs every call's argv (one line per call)
// and answers from fixture environment variables.
const STUB = `#!/usr/bin/env bash
echo "$*" >> "$STUB_LOG"
case "$1 $2 $3" in
  "run services list")
    [[ ",$STUB_FAIL," == *,services-list,* ]] && { echo "ERROR: (gcloud.run.services.list) 503 unavailable" >&2; exit 1; }
    case "$*" in
      *"metadata.name=oxygen-mcp "*) [[ "$STUB_MCP_EXISTS" == 1 ]] && echo oxygen-mcp ;;
      *) [[ "$STUB_SERVICE_EXISTS" == 1 ]] && echo oxygen ;;
    esac
    exit 0 ;;
  "run deploy oxygen-mcp")
    [[ ",$STUB_FAIL," == *,mcp-deploy,* ]] && { echo "ERROR: the container failed to start" >&2; exit 1; }
    exit 0 ;;
  "run services describe")
    [[ "$4" == oxygen-mcp ]] && { cat "$STUB_MCP_JSON"; exit 0; }
    [[ ",$STUB_FAIL," == *,describe,* ]] && { echo "ERROR: (gcloud.run.services.describe) timeout" >&2; exit 1; }
    # With STUB_DESCRIBE_JSON2 the second describe answers from that file.
    n=$(grep -c "^run services describe" "$STUB_LOG")
    if [[ -n "$STUB_DESCRIBE_JSON2" && $n -ge 2 ]]; then cat "$STUB_DESCRIBE_JSON2"; else cat "$STUB_DESCRIBE_JSON"; fi
    exit 0 ;;
  "secrets list "*)
    [[ ",$STUB_FAIL," == *,secrets-list,* ]] && { echo "ERROR: (gcloud.secrets.list) 500" >&2; exit 1; }
    IFS=, read -ra have <<<"$STUB_SECRETS"
    for s in "\${have[@]}"; do
      [[ "$*" == *"/secrets/$s$"* ]] && echo "projects/1/secrets/$s"
    done
    exit 0 ;;
esac
exit 0
`;

function describeJson({ min = "0", throttle = "true", env = [] } = {}) {
  return JSON.stringify({
    spec: {
      template: {
        metadata: {
          annotations: {
            "autoscaling.knative.dev/minScale": min,
            "run.googleapis.com/cpu-throttling": throttle,
          },
        },
        spec: {
          containers: [
            {
              // A string is a literal variable; an object is used as given
              // (e.g. a valueFrom.secretKeyRef entry).
              env: env.map((e) => (typeof e === "string" ? { name: e, value: "x" } : e)),
            },
          ],
        },
      },
    },
  });
}

const MANAGED_LIVE = [
  "DATABASE_URL", "NODE_OPTIONS", "DATABASE_POOL_MAX", "MAP_RENDER_CONCURRENCY", "AUTH_MODE",
  "AUTH_HEADER", "AUTH_AUTO_PROVISION", "OXYGEN_ADMIN_EMAILS", "OXYGEN_DEPLOY_REF",
];
const SECRET_BACKED_SYNC = {
  name: "SYNC_SHARED_SECRET",
  valueFrom: { secretKeyRef: { name: "oxygen-sync-secret", key: "latest" } },
};

describe("scripts/gcp/deploy.sh", () => {
  let dir;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "gcp-deploy-"));
    writeFileSync(path.join(dir, "gcloud"), STUB);
    chmodSync(path.join(dir, "gcloud"), 0o755);
    writeFileSync(
      path.join(dir, "env.sh"),
      [
        'export PROJECT_ID="proj"',
        'export REGION="europe-north1"',
        'export SERVICE="oxygen"',
        'export SQL_CONNECTION="proj:europe-north1:pg"',
        'export OXYGEN_ADMIN_EMAILS="me@example.com"',
        "",
      ].join("\n"),
    );
    writeFileSync(path.join(dir, "describe.json"), describeJson());
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function run(args = [], { env = {}, extraEnvFile = "", describe: json } = {}) {
    if (extraEnvFile) {
      writeFileSync(path.join(dir, "env.sh"), readFileSync(path.join(dir, "env.sh"), "utf8") + extraEnvFile + "\n");
    }
    if (json) writeFileSync(path.join(dir, "describe.json"), json);
    const log = path.join(dir, "calls.log");
    writeFileSync(log, "");
    const result = spawnSync("bash", [DEPLOY, "v1.2.3", ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        OXYGEN_GCP_ENV: path.join(dir, "env.sh"),
        STUB_LOG: log,
        STUB_DESCRIBE_JSON: path.join(dir, "describe.json"),
        STUB_SERVICE_EXISTS: "0",
        STUB_SECRETS: "",
        STUB_FAIL: "",
        STUB_DESCRIBE_JSON2: "",
        STUB_MCP_EXISTS: "0",
        STUB_MCP_JSON: path.join(dir, "mcp.json"),
        ...env,
      },
    });
    const calls = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
    return { ...result, calls };
  }

  const deployCall = (r) => r.calls.find((c) => c.startsWith("run deploy "));
  const migrated = (r) => r.calls.some((c) => c.startsWith("run jobs"));
  const flag = (call, name) => new RegExp(`--${name}=(\\S*)`).exec(call)?.[1];

  it("exits 1 without deploying or migrating when the service listing fails", () => {
    const r = run([], { env: { STUB_FAIL: "services-list" } });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /gcloud run services list failed/);
    assert.match(r.stderr, /503 unavailable/);
    assert.equal(deployCall(r), undefined);
    assert.equal(migrated(r), false);
  });

  it("exits 1 without deploying when the describe of an existing service fails", () => {
    const r = run([], { env: { STUB_SERVICE_EXISTS: "1", STUB_FAIL: "describe" } });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /describe failed/);
    assert.equal(deployCall(r), undefined);
    assert.equal(migrated(r), false);
  });

  it("treats an absent service as a first deploy: min-instances=0, throttled", () => {
    const r = run();
    assert.equal(r.status, 0, r.stderr);
    const call = deployCall(r);
    assert.equal(flag(call, "min-instances"), "0");
    assert.match(call, /--cpu-throttling /);
    assert.match(r.stdout, /First deploy: idle mode/);
  });

  it("keeps a live event mode and prints it", () => {
    const r = run([], {
      env: { STUB_SERVICE_EXISTS: "1" },
      describe: describeJson({ min: "1", throttle: "false", env: MANAGED_LIVE }),
    });
    assert.equal(r.status, 0, r.stderr);
    const call = deployCall(r);
    assert.equal(flag(call, "min-instances"), "1");
    assert.match(call, /--no-cpu-throttling/);
    assert.match(r.stdout, /Mode kept from the running service: event mode \(min-instances=1, cpu-throttling=0\)/);
    assert.doesNotMatch(r.stdout, /unchanged/);
  });

  it("binds the sync secret when it exists", () => {
    const r = run([], { env: { STUB_SECRETS: "oxygen-sync-secret" } });
    assert.equal(r.status, 0, r.stderr);
    assert.match(flag(deployCall(r), "set-secrets"), /SYNC_SHARED_SECRET=oxygen-sync-secret:latest/);
  });

  it("warns, and leaves it out, when the sync secret is absent", () => {
    const r = run();
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(flag(deployCall(r), "set-secrets"), /SYNC_SHARED_SECRET/);
    assert.match(r.stderr, /venue-box sync is OFF/);
  });

  it("honours SYNC_SECRET from env.sh", () => {
    const r = run([], { env: { STUB_SECRETS: "club-sync" }, extraEnvFile: 'export SYNC_SECRET="club-sync"' });
    assert.match(flag(deployCall(r), "set-secrets"), /SYNC_SHARED_SECRET=club-sync:latest/);
  });

  it("passes EXTRA_ENV through with the managed variables", () => {
    const r = run([], { extraEnvFile: 'export EXTRA_ENV="PRINT_WORKERS=2;MAP_HEIGHTFIELD_MAX_CELLS=30000000"' });
    assert.equal(r.status, 0, r.stderr);
    const env = flag(deployCall(r), "set-env-vars");
    assert.match(env, /^\^;\^NODE_OPTIONS=/);
    assert.match(env, /;PRINT_WORKERS=2;MAP_HEIGHTFIELD_MAX_CELLS=30000000;OXYGEN_DEPLOY_REF=v1\.2\.3$/);
  });

  for (const [label, value, message] of [
    ["an entry without =", "PRINT_WORKERS", /not NAME=value/],
    ["a bad name", "1BAD=2", /not NAME=value/],
    ["a managed name", "AUTH_MODE=off", /may not set AUTH_MODE/],
  ]) {
    it(`rejects EXTRA_ENV with ${label}, before migrating`, () => {
      const r = run([], { extraEnvFile: `export EXTRA_ENV="${value}"` });
      assert.equal(r.status, 1);
      assert.match(r.stderr, message);
      assert.equal(migrated(r), false);
      assert.equal(deployCall(r), undefined);
    });
  }

  it("aborts before migrating when the live service has a variable it would drop", () => {
    const r = run([], {
      env: { STUB_SERVICE_EXISTS: "1" },
      describe: describeJson({ env: [...MANAGED_LIVE, "PRINT_WORKERS", "SYNC_SHARED_SECRET"] }),
    });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /would REMOVE: PRINT_WORKERS SYNC_SHARED_SECRET/);
    assert.equal(migrated(r), false);
    assert.equal(deployCall(r), undefined);
  });

  it("tells the operator to create the secret from the live literal when SYNC_SHARED_SECRET would be dropped", () => {
    const r = run([], {
      env: { STUB_SERVICE_EXISTS: "1" },
      describe: describeJson({ env: [...MANAGED_LIVE, "SYNC_SHARED_SECRET"] }),
    });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /gcloud run services describe oxygen/);
    assert.match(r.stderr, /printf %s "<current value>" \| gcloud secrets create oxygen-sync-secret/);
    assert.match(r.stderr, /\.\/provision\.sh/);
    assert.equal(migrated(r), false);
    assert.equal(deployCall(r), undefined);
  });

  it("does not treat SYNC_SHARED_SECRET moving from a literal to the secret as a drop", () => {
    const r = run([], {
      env: { STUB_SERVICE_EXISTS: "1", STUB_SECRETS: "oxygen-sync-secret" },
      describe: describeJson({ env: [...MANAGED_LIVE, "SYNC_SHARED_SECRET"] }),
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(flag(deployCall(r), "set-secrets"), /SYNC_SHARED_SECRET=oxygen-sync-secret:latest/);
  });

  it("sees a secret-backed (valueFrom.secretKeyRef) live variable: dropped when unmanaged, kept when bound", () => {
    const live = describeJson({ env: [...MANAGED_LIVE, SECRET_BACKED_SYNC, { name: "OTHER_SECRET", valueFrom: { secretKeyRef: { name: "o", key: "latest" } } }] });
    const dropped = run([], { env: { STUB_SERVICE_EXISTS: "1", STUB_SECRETS: "oxygen-sync-secret" }, describe: live });
    assert.equal(dropped.status, 1);
    assert.match(dropped.stderr, /would REMOVE: OTHER_SECRET$/m);
    assert.doesNotMatch(dropped.stderr, /REMOVE:.*SYNC_SHARED_SECRET/);
    const kept = run([], {
      env: { STUB_SERVICE_EXISTS: "1", STUB_SECRETS: "oxygen-sync-secret" },
      describe: describeJson({ env: [...MANAGED_LIVE, SECRET_BACKED_SYNC] }),
    });
    assert.equal(kept.status, 0, kept.stderr);
  });

  it("re-reads scaling right before the deploy and uses the fresh values", () => {
    writeFileSync(path.join(dir, "describe2.json"), describeJson({ min: "2", throttle: "false", env: MANAGED_LIVE }));
    const r = run([], {
      env: { STUB_SERVICE_EXISTS: "1", STUB_DESCRIBE_JSON2: path.join(dir, "describe2.json") },
      describe: describeJson({ min: "0", throttle: "true", env: MANAGED_LIVE }),
    });
    assert.equal(r.status, 0, r.stderr);
    const call = deployCall(r);
    assert.equal(flag(call, "min-instances"), "2");
    assert.match(call, /--no-cpu-throttling/);
    assert.match(r.stdout, /event mode \(min-instances=2, cpu-throttling=0\)/);
    assert.equal(r.calls.filter((c) => c.startsWith("run services describe")).length, 2);
  });

  it("does not abort when EXTRA_ENV and the sync secret cover the live variables", () => {
    const r = run([], {
      env: { STUB_SERVICE_EXISTS: "1", STUB_SECRETS: "oxygen-sync-secret" },
      extraEnvFile: 'export EXTRA_ENV="PRINT_WORKERS=2"',
      describe: describeJson({ env: [...MANAGED_LIVE, "PRINT_WORKERS", "SYNC_SHARED_SECRET"] }),
    });
    assert.equal(r.status, 0, r.stderr);
  });

  it("--drop-unlisted deploys anyway and names what is removed", () => {
    const r = run(["--drop-unlisted"], {
      env: { STUB_SERVICE_EXISTS: "1" },
      describe: describeJson({ env: [...MANAGED_LIVE, "PRINT_WORKERS"] }),
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /removing live variables not set by this deploy: PRINT_WORKERS/);
    assert.ok(deployCall(r));
    assert.ok(migrated(r));
  });

  it("exits 1 when listing the DEM secret fails", () => {
    const r = run([], { env: { STUB_FAIL: "secrets-list" } });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /gcloud secrets list \(oxygen-geotorget-credentials\) failed/);
    assert.equal(deployCall(r), undefined);
    assert.equal(migrated(r), false);
  });

  describe("the MCP service", () => {
    const HOSTS = 'export MCP_HOST="mcp.example.com"\nexport APP_HOST="app.example.com"';
    const mcpCall = (r) => r.calls.find((c) => c.startsWith("run deploy oxygen-mcp "));
    const MCP_LIVE = [
      "DATABASE_URL", "NODE_OPTIONS", "DATABASE_POOL_MAX", "DATABASE_POOL_WAIT_MS", "MAP_RENDER_CONCURRENCY",
      "AUTH_MODE", "MCP_MAX_UPLOAD_MB", "MCP_PUBLIC_URL", "MCP_APP_URL", "OXYGEN_DEPLOY_REF",
    ];

    it("is not there without MCP_HOST, and the app keeps its database connections", () => {
      const r = run();
      assert.equal(mcpCall(r), undefined);
      assert.match(flag(deployCall(r), "set-env-vars"), /;DATABASE_POOL_MAX=8;/);
      assert.doesNotMatch(flag(deployCall(r), "set-env-vars"), /MCP_/);
    });

    it("goes out after the app, on the same image, as its own program and account", () => {
      const r = run([], { extraEnvFile: HOSTS });
      assert.equal(r.status, 0, r.stderr);
      const [app, mcp] = r.calls.filter((c) => c.startsWith("run deploy "));
      assert.match(app, /^run deploy oxygen /);
      assert.match(mcp, /^run deploy oxygen-mcp /);
      assert.equal(flag(mcp, "image"), flag(app, "image"));
      assert.equal(flag(mcp, "args"), "packages/api/dist/mcp-only.js");
      assert.equal(flag(mcp, "service-account"), "oxygen-mcp-run@proj.iam.gserviceaccount.com");
      assert.equal(flag(mcp, "set-secrets"), "DATABASE_URL=oxygen-database-url:latest");
      assert.equal(flag(mcp, "max-instances"), "1");
      assert.match(mcp, /--no-invoker-iam-check/);
      assert.doesNotMatch(app, /--no-invoker-iam-check/);
      assert.doesNotMatch(mcp, /--ingress/);
      for (const call of [app, mcp]) {
        assert.match(flag(call, "set-env-vars"), /;MCP_PUBLIC_URL=https:\/\/mcp\.example\.com\/api\/mcp;MCP_APP_URL=https:\/\/app\.example\.com;/);
      }
      // 2 × 7 + 1 × 2: what the database has room for.
      assert.match(flag(app, "set-env-vars"), /;DATABASE_POOL_MAX=7;/);
      assert.match(flag(mcp, "set-env-vars"), /;DATABASE_POOL_MAX=2;/);
      assert.match(flag(mcp, "set-env-vars"), /;AUTH_MODE=proxy;/);
      // No login proxy stands in front of it, so it must not be told to trust one's header.
      assert.doesNotMatch(flag(mcp, "set-env-vars"), /AUTH_HEADER|OXYGEN_ADMIN_EMAILS/);
    });

    it("gets MCP_EXTRA_ENV, as the app does", () => {
      const r = run([], { extraEnvFile: `${HOSTS}\nexport MCP_EXTRA_ENV="MCP_REAPPROVE_DAYS=14"` });
      assert.match(flag(deployCall(r), "set-env-vars"), /;MCP_REAPPROVE_DAYS=14;/);
      assert.match(flag(mcpCall(r), "set-env-vars"), /;MCP_REAPPROVE_DAYS=14;/);
    });

    for (const [label, file, message] of [
      ["no address of the app", 'export MCP_HOST="mcp.example.com"', /MCP_HOST and APP_HOST are host names/],
      ["an address that is no host name", 'export MCP_HOST="https://mcp.example.com"\nexport APP_HOST="app.example.com"', /are host names/],
      ["one address for both", 'export MCP_HOST="app.example.com"\nexport APP_HOST="app.example.com"', /must be two addresses/],
      ["a managed name in MCP_EXTRA_ENV", `${HOSTS}\nexport MCP_EXTRA_ENV="AUTH_MODE=off"`, /MCP_EXTRA_ENV may not set AUTH_MODE/],
    ]) {
      it(`stops before migrating with ${label}`, () => {
        const r = run([], { extraEnvFile: file });
        assert.equal(r.status, 1);
        assert.match(r.stderr, message);
        assert.equal(migrated(r), false);
      });
    }

    it("stops before migrating when it would lose a variable, or be left behind on an old image", () => {
      writeFileSync(path.join(dir, "mcp.json"), describeJson({ env: [...MCP_LIVE, "MCP_WRITES"] }));
      const left = run([], { env: { STUB_MCP_EXISTS: "1" } });
      assert.equal(left.status, 1);
      assert.match(left.stderr, /oxygen-mcp exists, but MCP_HOST is not set/);
      const drops = run([], { env: { STUB_MCP_EXISTS: "1" }, extraEnvFile: HOSTS });
      assert.equal(drops.status, 1);
      assert.match(drops.stderr, /oxygen-mcp has variables this deploy would REMOVE: MCP_WRITES/);
      assert.match(drops.stderr, /Add them to MCP_EXTRA_ENV/);
      assert.equal(migrated(left) || migrated(drops), false);
    });

    it("lets the app's MCP settings go once MCP_HOST and the service are gone, and nothing else", () => {
      const live = (...more) => describeJson({ env: [...MANAGED_LIVE, "MCP_PUBLIC_URL", "MCP_APP_URL", "MCP_REAPPROVE_DAYS", ...more] });
      const off = run([], { env: { STUB_SERVICE_EXISTS: "1" }, describe: live() });
      assert.equal(off.status, 0, off.stderr);
      assert.match(off.stdout, /goes off in the app too/);
      const other = run([], { env: { STUB_SERVICE_EXISTS: "1" }, describe: live("PRINT_WORKERS") });
      assert.equal(other.status, 1);
      assert.match(other.stderr, /would REMOVE: PRINT_WORKERS$/m);
    });

    it("says that the app is deployed when only the MCP service failed", () => {
      const r = run([], { env: { STUB_FAIL: "mcp-deploy" }, extraEnvFile: HOSTS });
      assert.equal(r.status, 1);
      assert.match(r.stderr, /oxygen is on \S+, but oxygen-mcp is not/);
    });

    it("mcp-off.sh closes the address and opens it again, and touches no other service", () => {
      const off = (...args) => {
        writeFileSync(path.join(dir, "calls.log"), "");
        const r = spawnSync("bash", [path.join(ROOT, "scripts/gcp/mcp-off.sh"), ...args], {
          encoding: "utf8",
          env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, OXYGEN_GCP_ENV: path.join(dir, "env.sh"), STUB_LOG: path.join(dir, "calls.log"), STUB_FAIL: "" },
        });
        return { status: r.status, calls: readFileSync(path.join(dir, "calls.log"), "utf8").trim() };
      };
      assert.match(off().calls, /^run services update oxygen-mcp .*--ingress=internal$/);
      assert.match(off("--on").calls, /^run services update oxygen-mcp .*--ingress=all$/);
      assert.match(off("--delete").calls, /^run services delete oxygen-mcp /);
      assert.deepEqual(off("--nope"), { status: 1, calls: "" });
    });
  });

  it("--migrate-only neither reads scaling nor deploys", () => {
    const r = run(["--migrate-only"], { env: { STUB_FAIL: "services-list" } });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(migrated(r));
    assert.equal(deployCall(r), undefined);
    assert.equal(r.calls.some((c) => c.startsWith("run services list")), false);
  });
});
