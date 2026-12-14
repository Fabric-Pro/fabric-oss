using '../main.bicep'

// =============================================================================
// Production Environment Parameters
// =============================================================================

param envName = 'prod'
param baseName = 'fabric'
param imageTag = 'latest'

// Audit Log Export (SOC 2 CC7.2/CC7.3) — OFF in prod until dev has been
// observed (heartbeat rows landing, alerts quiet). Retention is ON here
// regardless: the sweep only deletes unsealed rows past 365d (sealed rows
// are withheld by the seal floor), so it is safe ahead of the LAW copy
// existing, and the LAW copy, once enabled, retains independently. Note: deploy.sh does not read this file (it passes
// explicit parameters and takes template defaults for the rest), so these
// values also have to reach the deployment pipeline's template copy —
// see OBSERVABILITY.md.
param enableAuditLogExport = false
param enableAuditAlerts = false
param auditLogRetentionEnabled = true
param auditLogRetentionDays = 365
