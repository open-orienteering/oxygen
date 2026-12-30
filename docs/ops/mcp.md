# MCP for Claude's apps on a server with a login

How to let Claude's own apps (claude.ai, the desktop and phone apps, Claude Code) reach an Oxygen that stands behind a login proxy, such as one on Google Cloud. What Claude can then do is in the [guide](../guide/mcp.md); how it works, and what the security rests on, in [system/mcp.md](../system/mcp.md) sections 8 and 9.

Those apps call from Anthropic's servers, which cannot sign in at your proxy. So a second service runs from the same image, on an address of its own without the proxy, with nothing but MCP on it. You approve each app in your browser, on a page behind the proxy, and get no secret to copy anywhere. An Oxygen without a login (`AUTH_MODE=off`) needs none of this.

## Turning it on (Cloud Run)

You need version 0.14.0 or later, and a second host name beside the app's.

1. In `scripts/gcp/env.sh`:

   ```bash
   export MCP_HOST="oxygen-mcp.example.com"   # the new address
   export APP_HOST="oxygen.example.com"       # the app's, where people sign in
   ```

2. `scripts/gcp/provision.sh`. It makes the service's own account (`oxygen-mcp-run`: the database's address and no other secret) and keeps upload addresses out of the platform's request log. It can be run again.
3. `scripts/gcp/deploy.sh v0.14.0`. It migrates, deploys the app, and then the service `<SERVICE>-mcp` from the same image. The app's instances go from 8 database connections to 7 each, so that both services fit ([sizing](deploy-gcp-cloud-run.md#sizing-notes)).
4. **The address.** The same way as for the app ([custom domain](deploy-gcp-cloud-run.md#custom-domain-eg-oxygenskogsluffarnase)):

   ```bash
   gcloud beta run domain-mappings create \
     --service="$SERVICE-mcp" --region="$REGION" --domain="$MCP_HOST"
   ```

   Add the CNAME it prints, and wait for the certificate (15 minutes to a day). `curl https://$MCP_HOST/health` answers `{"status":"ok"}` when it is there. From your own computer `/api/mcp` answers `403`: only Claude's addresses are let in.
5. In Oxygen, Settings → Connected apps: choose who may connect. Everyone who can sign in may, unless you say administrators only.
6. In Claude, Settings → Connectors → Add custom connector, with `https://<MCP_HOST>/api/mcp`. Your browser opens Oxygen's page: tick what Claude may do, and approve.

**Do not put a login proxy, IAP or an invoker check in front of the MCP service**: Claude cannot pass it. The token is its lock. And never point the MCP address at the app's service.

## The first time: what to check

Some of it depends on Google and Anthropic and cannot be tested beforehand:

- Open the approval page signed out: after Google's sign-in you come back to it, with everything filled in.
- The connector on claude.ai, in the desktop app and on the phone. Ask it to list the events.
- Settings → Connected apps shows the connection; "What it did" shows the call.
- The addresses calls come from, in the table `mcp_calls`: `remote_addr` of the rows with `op` `connected` or `refreshed` lies in `160.79.104.0/21` or `153.61.208.0/20`. A `403` in the service's request log from an address of Claude's means that the ranges have changed: set `MCP_ALLOWED_CIDRS`.
- Something that needs approval, on a test event: delete a course. You get an address, press Approve, tell Claude to go on.
- After an hour, ask again: the token has been renewed.
- Pause, ask, and resume.

## Settings

`MCP_EXTRA_ENV` in `env.sh` is for these, `NAME=value` with `;` between. Both services get them.

| | Default | |
|---|---|---|
| `MCP_REAPPROVE_DAYS` | 30 | How long an approval holds |
| `MCP_ALLOWED_CIDRS` | Claude's apps | Who may call. Claude Code on your computer comes from your own address when it connects by itself and not through your Claude account: add that address after the two ranges, with commas. `any` for everybody |
| `MCP_WRITES=off` | on | Claude can read and change nothing |
| `MCP_RENDER_MAX_DPI` | 300 | `0` for no pictures of maps |
| `MCP_LOG_DAYS` | 180 | How long the log is kept |
| `MCP_OAUTH_CLIENT_HOSTS` | `claude.ai,claude.com` | Whose apps may ask |

A map file can be at most 30 MB this way, because Cloud Run takes no larger request. Upload a larger one in the app.

A Claude session in the cloud that is to send files needs `MCP_HOST` among the hosts its network allows.

## Turning it off

| | |
|---|---|
| For a while, at once | Settings → Connected apps → Pause all connections. Everybody's connections stop within ten seconds and are there again when you resume |
| One connection | The same page → End. Also for somebody else's, as an administrator |
| The address | `scripts/gcp/mcp-off.sh`: nobody outside the project reaches the service. It stays so over deploys, until `mcp-off.sh --on` |
| For good | `scripts/gcp/mcp-off.sh --delete`, and take `MCP_HOST` out of `env.sh`; the next deploy takes MCP out of the app. Delete the domain mapping too: `gcloud beta run domain-mappings delete --domain="$MCP_HOST" --region="$REGION"` |

**When somebody leaves the club**, taking them out of IAP closes the app to them and not what they have connected. Deactivate them under Users as well: that ends both.

## Rolling back

`deploy.sh` with an older tag deploys the app and then the MCP service. A version before 0.14.0 has no MCP service: it does not start there, `deploy.sh` says so and stops with an error, and the service goes on with the version it had. The app is rolled back all the same. Close the address with `mcp-off.sh` if you mean to stay on the old version. The tables of 0.14.0 are additions, which older versions leave alone.

If only the MCP service failed for another reason, its log says why: `gcloud run services logs read "$SERVICE-mcp" --region="$REGION" --limit=50`.

## Without Google Cloud

`docker-compose.release.yml` has the same second service as a profile:

```bash
AUTH_MODE=proxy MCP_PUBLIC_URL=https://oxygen-mcp.example.com/api/mcp MCP_APP_URL=https://oxygen.example.com \
  docker compose -f docker-compose.release.yml --profile mcp up -d
```

It listens on `127.0.0.1:8081` (`OXYGEN_MCP_PORT`). Put your HTTPS proxy in front, without the login, and let it add the caller's address **last** in `X-Forwarded-For`; that is where Oxygen reads it. Keep the proxy from logging addresses under `/api/mcp/files/`.
