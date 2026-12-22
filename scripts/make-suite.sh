#!/usr/bin/env bash
# make-suite.sh: generate a prefixed copy of the five engine workflows for another database (task 1107, Sprint 850).
#
#   PREFIX=tmgapp- PG_CRED_ID=... PG_CRED_NAME=... HDR_CRED_ID=... HDR_CRED_NAME=... \
#     bash scripts/make-suite.sh <out_dir>
#
# An n8n Postgres node holds one fixed credential, so an app whose data is in another database needs its own copy of the
# workflows; the app selects it with N8N_WORKFLOW_PREFIX. The copies differ from n8n/*.json in exactly these ways:
#   1. name and webhook path get PREFIX; each webhook gets a webhookId derived from PREFIX + name
#   2. the Postgres credential becomes PG_CRED_ID/PG_CRED_NAME; the webhook header auth becomes HDR_CRED_ID/HDR_CRED_NAME
#   3. each workflow gets a fixed id derived from PREFIX + name, so app-hydrate-guide's sub-workflow link points at the
#      copy of app-styled-html before either exists
#   4. without SLACK_CRED_ID/SLACK_CRED_NAME, Slack nodes (server-query's error alert) are removed and bypassed
# The output is ready for `n8n import:workflow --separate --input=<out_dir>`, inactive. Re-running gives the same ids,
# so an import updates the copies in place.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="${1:?usage: make-suite.sh <out_dir>}"
: "${PREFIX:?}" "${PG_CRED_ID:?}" "${PG_CRED_NAME:?}" "${HDR_CRED_ID:?}" "${HDR_CRED_NAME:?}"
[[ "$PREFIX" =~ ^[A-Za-z0-9_-]+$ ]] || { echo "make-suite: PREFIX may only hold letters, digits, - and _" >&2; exit 1; }
mkdir -p "$OUT"
NAMES=(app-styled-html app-engine-actions app-page-structure app-hydrate-guide server-query)

wf_id() { printf '%s' "$PREFIX$1" | md5sum | cut -c1-16; }                       # n8n ids are 16 characters
uuid()  { printf '%s' "$1" | md5sum | sed -E 's/^(.{8})(.{4})(.{4})(.{4})(.{12}).*/\1-\2-\3-\4-\5/'; }

map="{}"; for n in "${NAMES[@]}"; do map="$(jq -c --arg k "$n" --arg v "$(wf_id "$n")" '. + {($k): $v}' <<<"$map")"; done

for n in "${NAMES[@]}"; do
  jq -S --arg p "$PREFIX" --arg id "$(wf_id "$n")" --arg wid "$(uuid "$PREFIX$n/webhook")" --argjson map "$map" \
     --arg pgid "$PG_CRED_ID" --arg pgname "$PG_CRED_NAME" --arg hid "$HDR_CRED_ID" --arg hname "$HDR_CRED_NAME" \
     --arg sid "${SLACK_CRED_ID:-}" --arg sname "${SLACK_CRED_NAME:-}" '
    ([.nodes[] | select($sid == "" and (.type | endswith(".slack"))) | .name]) as $drop
    | {id: $id, name: ($p + .name), active: false, settings, connections,
       nodes: [.nodes[] | select(.name | IN($drop[]) | not)
         | (if (.type | endswith(".webhook")) then .parameters.path = ($p + .parameters.path) | .webhookId = $wid else . end)
         | (if .credentials.postgres then .credentials.postgres = {id: $pgid, name: $pgname} else . end)
         | (if .credentials.httpHeaderAuth then .credentials.httpHeaderAuth = {id: $hid, name: $hname} else . end)
         | (if .credentials.slackOAuth2Api and $sid != "" then .credentials.slackOAuth2Api = {id: $sid, name: $sname} else . end)
         | (if (.type | endswith(".executeWorkflow")) and ($map[.parameters.workflowId.cachedResultName // ""] != null)
              then .parameters.workflowId = {"__rl": true, mode: "id", value: $map[.parameters.workflowId.cachedResultName],
                                             cachedResultName: ($p + .parameters.workflowId.cachedResultName)}
              else . end)]}
    # a dropped node is bypassed, not cut: links into it go to where it led (server-query: L03-Errored -> L98-Respond-Error)
    | (.connections | with_entries(select(.key | IN($drop[]))) | map_values(.main[0] // [])) as $bypass
    | .connections |= (with_entries(select(.key | IN($drop[]) | not))
        | map_values(map_values(map(map(if (.node | IN($drop[])) then $bypass[.node][] else . end)))))
  ' "n8n/$n.json" > "$OUT/$PREFIX$n.json"
  echo "$OUT/$PREFIX$n.json  id=$(wf_id "$n")"
done
