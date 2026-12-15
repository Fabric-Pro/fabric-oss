using '../main.bicep'

// =============================================================================
// Development Environment Parameters
// =============================================================================

param envName = 'dev'
param baseName = 'fabric'
param imageTag = 'dev'

// Audit Log Export (SOC 2 CC7.2/CC7.3) — ON in dev first: provision
// FabricAudit_CL + DCE/DCR, run grant-audit-export-publisher.sh, and
// observe heartbeat rows before enabling prod. Audit alerts ride along.
// Note: deploy.sh does not read this file (it passes explicit parameters
// and takes template defaults for the rest), so these values also have to
// reach the deployment pipeline's template copy — see OBSERVABILITY.md.
param enableAuditLogExport = true
param enableAuditAlerts = true
param auditLogRetentionEnabled = true
param auditLogRetentionDays = 365
