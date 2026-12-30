#!/usr/bin/env bash
# Close the MCP address of Claude's apps, for good or for a while
# (docs/ops/mcp.md "Turning it off"). The app itself is not touched.
#
#   ./mcp-off.sh            nobody reaches it from the internet; holds over deploys
#   ./mcp-off.sh --on       open again; the connections people have go on working
#   ./mcp-off.sh --delete   remove the service (take MCP_HOST out of env.sh too)
#
# Quicker, for an admin: Settings → Connected apps → Pause, in the app.
set -euo pipefail
cd "$(dirname "$0")"
source "${OXYGEN_GCP_ENV:-./env.sh}"
MCP_SERVICE="${SERVICE}-mcp"

case "${1:-}" in
  "") ingress=internal ;;
  --on) ingress=all ;;
  --delete)
    # Asks before it deletes.
    gcloud run services delete "$MCP_SERVICE" --project="$PROJECT_ID" --region="$REGION"
    echo "Removed ${MCP_SERVICE}. Take MCP_HOST out of env.sh before the next deploy."
    exit 0
    ;;
  *)
    sed -n '5,7s/^# *//p' "$0" >&2
    exit 1
    ;;
esac

gcloud run services update "$MCP_SERVICE" \
  --project="$PROJECT_ID" \
  --region="$REGION" \
  --ingress="$ingress"

if [[ "$ingress" == internal ]]; then
  echo "MCP is OFF: ${MCP_SERVICE} answers nobody outside the project. ./mcp-off.sh --on opens it again."
else
  echo "MCP is ON."
fi
