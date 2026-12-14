#!/usr/bin/env bash
# Grant the Fabric worker's managed identity permission to POST audit-log
# exports to an environment's Data Collection Rule (DCR), so the temporal
# worker's audit-log-export schedule (SOC 2 CC7.2/CC7.3) can ingest sealed
# audit windows into the FabricAudit_CL Log Analytics table.
#
# The role is the built-in "Monitoring Metrics Publisher": ingestion to a
# DCR requires `Microsoft.Insights/dataCollectionRules/dataFlows/action`
# on the rule, which is exactly what that role carries. It is scoped to
# the ONE DCR resource — it grants nothing over the workspace, the
# resource group, or anything else.
#
# WHY THIS IS A SCRIPT AND NOT PART OF THE BICEP TEMPLATE
#
# The deploy service principal does not hold
# `Microsoft.Authorization/roleAssignments/write` (see the comment in
# main.bicep where the Log Analytics Reader assignment used to live: when
# the template declared a role assignment, ARM rejected the WHOLE
# deployment). Giving the deploy SP that right would let it assign any
# role in the resource group, so this grant stays a deliberate, one-time
# operator step run by somebody who already has the rights.
#
# SAFE TO ENABLE THE EXPORTER BEFORE RUNNING THIS. The export activity
# POSTs with the worker's managed-identity token; without this grant
# Azure answers 401/403, the activity throws, Temporal retries, and NO
# export marker is written — nothing is lost and nothing is falsely
# marked exported. The next successful tick after the grant lands simply
# sends the pending sealed window. So the order is: deploy with
# enableAuditLogExport=true, run this script, watch FabricAudit_CL for
# heartbeat rows.
#
# WHY IT CALLS ARM DIRECTLY INSTEAD OF `az role assignment`
#
# Same reason as grant-log-analytics-reader.sh: `az role assignment
# list|create --scope <resource id>` fails with `MissingSubscription` on
# Azure CLI 2.89.0 even with an active default subscription. The script
# speaks to the ARM REST API instead. The role definition id is resolved
# at runtime (`az role definition list`) rather than transcribed, so a
# catalog change cannot silently point the grant at a stale GUID.
#
# SAFE TO RE-RUN. It checks for an existing assignment first (including
# ones inherited from the resource group or subscription) and does
# nothing if one is present.
#
# Usage:
#   ./grant-audit-export-publisher.sh <resource-group> [dcr-name] [identity-name]
#
# Names default to the `<resource-group-prefix>-audit-dcr` / `-identity`
# convention modules/audit-log-export.bicep and main.bicep use, so
# normally only the resource group is needed:
#   ./grant-audit-export-publisher.sh fabric-dev-rg

set -euo pipefail

RG="${1:-}"
if [ -z "$RG" ]; then
	echo "usage: $0 <resource-group> [dcr-name] [identity-name]" >&2
	exit 2
fi

# `fabric-dev-rg` -> `fabric-dev`
PREFIX="${RG%-rg}"
DCR_NAME="${2:-${PREFIX}-audit-dcr}"
IDENTITY="${3:-${PREFIX}-identity}"

ROLE_NAME="Monitoring Metrics Publisher"

SUBSCRIPTION="$(az account show --query id -o tsv)"
if [ -z "$SUBSCRIPTION" ]; then
	echo "no active subscription — run 'az login' and 'az account set'" >&2
	exit 1
fi

# Resolve the built-in role definition id from the live catalog (the id
# returned is the full resource id; the GUID tail is what assignments
# compare on).
ROLE_DEFINITION_ID="$(az role definition list --name "$ROLE_NAME" --query "[0].id" -o tsv)"
if [ -z "$ROLE_DEFINITION_ID" ]; then
	echo "could not resolve role definition '$ROLE_NAME' — check the name and your permissions" >&2
	exit 1
fi
ROLE_ID="${ROLE_DEFINITION_ID##*/}"

PRINCIPAL_ID="$(az identity show -g "$RG" -n "$IDENTITY" --query principalId -o tsv)"

# The DCR resource id is deterministic given subscription + group + name,
# so construct it and verify with a GET rather than depending on a
# specific `az monitor` verb surface.
SCOPE="/subscriptions/${SUBSCRIPTION}/resourceGroups/${RG}/providers/Microsoft.Insights/dataCollectionRules/${DCR_NAME}"
if ! az rest --method get --url "https://management.azure.com${SCOPE}?api-version=2023-01-01" --output none 2>/dev/null; then
	echo "data collection rule not found at scope:" >&2
	echo "  $SCOPE" >&2
	echo "deploy with enableAuditLogExport=true first (modules/audit-log-export.bicep), or pass the DCR name explicitly" >&2
	exit 1
fi

if [ -z "$PRINCIPAL_ID" ]; then
	echo "could not resolve the identity principalId — check the name" >&2
	exit 1
fi

echo "resource group : $RG"
echo "data coll. rule: $DCR_NAME"
echo "identity       : $IDENTITY"
echo "principal      : $PRINCIPAL_ID"
echo "role           : $ROLE_NAME ($ROLE_ID)"
echo "scope          : $SCOPE"

ARM="https://management.azure.com"
LIST_URL="${ARM}${SCOPE}/providers/Microsoft.Authorization/roleAssignments?api-version=2022-04-01&\$filter=atScope()"

# `atScope()` also returns assignments inherited from the resource group and
# subscription, which is what we want: an inherited grant is still a grant, and
# re-granting at the DCR would be noise.
count_existing() {
	az rest --method get --url "$LIST_URL" -o json 2>/dev/null | python -c "
import json,sys
try:
    data = json.load(sys.stdin)
except Exception:
    print(0); raise SystemExit
print(sum(
    1 for a in data.get('value', [])
    if a.get('properties', {}).get('principalId') == '$PRINCIPAL_ID'
    and a.get('properties', {}).get('roleDefinitionId', '').rsplit('/', 1)[-1] == '$ROLE_ID'
))"
}

if [ "$(count_existing)" != "0" ]; then
	echo "already granted — nothing to do"
	exit 0
fi

ASSIGNMENT_ID="$(python -c 'import uuid; print(uuid.uuid4())')"
BODY_FILE="$(mktemp)"
trap 'rm -f "$BODY_FILE"' EXIT
cat > "$BODY_FILE" <<JSON
{
  "properties": {
    "roleDefinitionId": "/subscriptions/${SUBSCRIPTION}/providers/Microsoft.Authorization/roleDefinitions/${ROLE_ID}",
    "principalId": "${PRINCIPAL_ID}",
    "principalType": "ServicePrincipal"
  }
}
JSON

az rest --method put \
	--url "${ARM}${SCOPE}/providers/Microsoft.Authorization/roleAssignments/${ASSIGNMENT_ID}?api-version=2022-04-01" \
	--body "@${BODY_FILE}" \
	--output none

echo "granted Monitoring Metrics Publisher on the DCR"

# Prove it, rather than trusting the exit code: RBAC writes are eventually
# consistent and a create can return before the assignment is readable.
for _ in 1 2 3 4 5 6; do
	if [ "$(count_existing)" != "0" ]; then
		echo "verified"
		exit 0
	fi
	sleep 5
done

echo "created but not yet visible — re-run to confirm" >&2
exit 1
