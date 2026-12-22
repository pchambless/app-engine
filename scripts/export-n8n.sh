#!/usr/bin/env bash
# export-n8n.sh: refresh n8n/*.json, the five engine workflows, from the DEV n8n (task 1107, Sprint 850).
#
#   bash scripts/export-n8n.sh          rewrite n8n/<name>.json from dev
#   bash scripts/export-n8n.sh --check  change nothing; exit 1 if dev no longer matches what is committed
#
# These are the templates scripts/make-suite.sh copies for another database. They keep dev's credential names
# (Postgres Dev2, wf-webhook-secret, Slack account); make-suite.sh swaps them. Needs N8N_DEV2_API_KEY in wf-agents/.env.
set -euo pipefail
cd "$(dirname "$0")/.."
AGENTS_ENV="${AGENTS_ENV:-$(cd .. && pwd)/wf-agents/.env}"
N8N_BASE="${N8N_DEV_URL:-https://n8n.whatsfresh.app}"
NAMES=(app-styled-html app-engine-actions app-page-structure app-hydrate-guide server-query)

KEY="$(sed -n 's/^N8N_DEV2_API_KEY=//p' "$AGENTS_ENV" | head -1 | tr -d '"')"
[ -n "$KEY" ] || { echo "export-n8n: N8N_DEV2_API_KEY missing from $AGENTS_ENV" >&2; exit 1; }
api() { curl -sf -m 60 -H "X-N8N-API-KEY: $KEY" "$@"; }
LIST="$(api "$N8N_BASE/api/v1/workflows?limit=250")"

rc=0
for n in "${NAMES[@]}"; do
  id="$(echo "$LIST" | jq -r --arg n "$n" '.data[] | select(.name == $n) | .id' | head -1)"
  [ -n "$id" ] || { echo "export-n8n: '$n' not found on $N8N_BASE" >&2; exit 1; }
  # Positions and ids of nodes are kept (they make a readable diff); instance ids and timestamps are not.
  json="$(api "$N8N_BASE/api/v1/workflows/$id" | jq -S '{name, nodes, connections, settings: {executionOrder: (.settings.executionOrder // "v1")}}')"
  if [ "${1:-}" = "--check" ]; then
    if [ "$json" = "$(jq -S . "n8n/$n.json")" ]; then echo "ok      n8n/$n.json"; else echo "DRIFTED n8n/$n.json"; rc=1; fi
  else
    echo "$json" > "n8n/$n.json"; echo "wrote   n8n/$n.json ($id)"
  fi
done
exit $rc
