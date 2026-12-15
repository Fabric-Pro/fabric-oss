// =============================================================================
// Audit Log Export Module (SOC 2 CC7.2/CC7.3)
// =============================================================================
// Provisions the Log Analytics landing zone for the audit-log exporter
// (batch C1): a `FabricAudit_CL` custom table in the workspace, a Data
// Collection Endpoint (DCE), and a Data Collection Rule (DCR) whose stream
// declaration maps the exporter's records onto that table 1:1 — there is
// deliberately NO `transformKql`, so what the exporter POSTs is what gets
// stored, and any schema drift between the two sides fails ingestion
// loudly instead of silently reshaping rows.
//
// The payload contract is authoritative in
// `packages/database/prisma/queries/audit-log-export.ts`:
//   - `AuditExportPayload` records (`RecordType == 'audit_log'`) — one per
//     sealed `audit_log` row, `AuditId` is the stable row id and the
//     downstream dedup key for at-least-once re-sends.
//   - `AuditExportHeartbeatPayload` records (`RecordType == 'heartbeat'`) —
//     one per run when no sealed window is pending, so "no heartbeat in
//     Log Analytics" is the alertable signal that the exporter stopped.
// The column list below is the union of both payloads, in payload order
// (audit fields first, heartbeat-only fields appended). `TimeGenerated` is
// declared on the DCR stream only: Log Analytics maintains it implicitly
// on every table, so it is not a custom-table schema column.
//
// Retention: 90 days interactive (`retentionInDays`) on top of a 365-day
// total (`totalRetentionInDays`, archival tier) — an independently retained
// copy that stays queryable even if the Postgres store is compromised or
// unavailable (register L4/L5).
//
// Ingestion auth is NOT granted here. The temporal worker's managed
// identity needs the built-in "Monitoring Metrics Publisher" role on the
// DCR, and the deploy service principal does not hold
// `Microsoft.Authorization/roleAssignments/write` (see the comment in
// main.bicep where the Log Analytics Reader assignment used to live), so
// `grant-audit-export-publisher.sh` next to main.bicep makes that grant as
// a one-time operator step. Until it runs, ingestion POSTs fail 401/403,
// the activity throws, Temporal retries, and NO export marker is written —
// the exporter is safe to leave running ahead of the grant.
// =============================================================================

@description('Resource prefix for naming')
param resourcePrefix string

@description('Azure region')
param location string

@description('Resource ID of the Log Analytics workspace that hosts the FabricAudit_CL custom table')
param logAnalyticsRef string

@description('Tags for resources')
param tags object = {}

// The DCR stream the exporter POSTs to. The name is contractual: the
// exporter sends it as FABRIC_AUDIT_LOG_EXPORT_STREAM_NAME and the tests in
// packages/database + packages/temporal pin this exact value. It follows
// the Azure convention `Custom-<table name without the _CL suffix>`.
var auditStreamName = 'Custom-FabricAuditLog'

// Destination name inside the DCR. Arbitrary, but stable: the data flow
// below references it.
var auditDestinationName = 'fabric-audit-law'

// Shared column declaration for the custom table schema and the DCR stream
// (the stream prepends the implicit TimeGenerated). Field order follows the
// payload builders in audit-log-export.ts.
var auditColumns = [
  { name: 'RecordType', type: 'string' }
  { name: 'AuditId', type: 'string' }
  { name: 'CreatedAt', type: 'string' }
  { name: 'OrganizationId', type: 'string' }
  { name: 'UserId', type: 'string' }
  { name: 'ProjectId', type: 'string' }
  { name: 'ActorType', type: 'string' }
  { name: 'ActorEmailSnapshot', type: 'string' }
  { name: 'ActorNameSnapshot', type: 'string' }
  { name: 'ImpersonatedById', type: 'string' }
  { name: 'Action', type: 'string' }
  { name: 'Category', type: 'string' }
  { name: 'Severity', type: 'string' }
  { name: 'Outcome', type: 'string' }
  { name: 'ResourceType', type: 'string' }
  { name: 'ResourceId', type: 'string' }
  { name: 'ResourceName', type: 'string' }
  { name: 'IpAddress', type: 'string' }
  { name: 'UserAgent', type: 'string' }
  { name: 'RequestId', type: 'string' }
  { name: 'SessionId', type: 'string' }
  { name: 'HeartbeatAt', type: 'string' }
  { name: 'SealedThrough', type: 'string' }
  { name: 'DurationMs', type: 'long' }
  { name: 'NewestSealSequence', type: 'long' }
  { name: 'ExportedThroughSequence', type: 'long' }
  { name: 'RowCount', type: 'long' }
  { name: 'Metadata', type: 'dynamic' }
]

// =============================================================================
// Log Analytics Workspace (existing — the table is a child of it)
// =============================================================================

resource logAnalytics 'Microsoft.OperationalInsights/workspaces@2023-09-01' existing = {
  name: last(split(logAnalyticsRef, '/'))
}

// =============================================================================
// FabricAudit_CL Custom Table
// =============================================================================

resource auditTable 'Microsoft.OperationalInsights/workspaces/tables@2022-10-01' = {
  parent: logAnalytics
  name: 'FabricAudit_CL'
  properties: {
    // 90d interactive + 365d total (archival tier beyond 90d).
    retentionInDays: 90
    totalRetentionInDays: 365
    plan: 'PerGB2018'
    schema: {
      name: 'FabricAudit_CL'
      columns: auditColumns
    }
  }
}

// =============================================================================
// Data Collection Endpoint
// =============================================================================

resource dataCollectionEndpoint 'Microsoft.Insights/dataCollectionEndpoints@2023-01-01' = {
  name: '${resourcePrefix}-audit-dce'
  location: location
  tags: tags
  properties: {
    networkAcls: {
      publicNetworkAccessForIngestion: 'Enabled'
    }
  }
}

// =============================================================================
// Data Collection Rule — identity mapping, no transform
// =============================================================================

resource dataCollectionRule 'Microsoft.Insights/dataCollectionRules@2023-01-01' = {
  name: '${resourcePrefix}-audit-dcr'
  location: location
  tags: tags
  // The destination table must exist before Azure validates the rule
  // against it (the workspace id alone does not imply the table). The
  // endpoint needs no entry: dataCollectionEndpointId below already
  // references it.
  dependsOn: [
    auditTable
  ]
  properties: {
    dataCollectionEndpointId: dataCollectionEndpoint.id
    streamDeclarations: {
      '${auditStreamName}': {
        columns: concat([
          { name: 'TimeGenerated', type: 'datetime' }
        ], auditColumns)
      }
    }
    destinations: {
      logAnalytics: [
        {
          workspaceResourceId: logAnalyticsRef
          name: auditDestinationName
        }
      ]
    }
    dataFlows: [
      {
        streams: [auditStreamName]
        destinations: [auditDestinationName]
      }
    ]
  }
}

// =============================================================================
// Outputs
// =============================================================================

output dceEndpoint string = dataCollectionEndpoint.properties.logsIngestion.endpoint
// The env contract (FABRIC_AUDIT_LOG_EXPORT_DCR_ID) is the rule's IMMUTABLE
// id, not its resource id — the Logs ingestion API addresses rules by
// immutableId in the URL path (see buildAuditExportIngestUrl in C1).
output dcrImmutableId string = dataCollectionRule.properties.immutableId
output streamName string = auditStreamName
// Full resource id of the DCR — the RBAC scope for the one-time
// "Monitoring Metrics Publisher" grant (grant-audit-export-publisher.sh).
output dcrResourceId string = dataCollectionRule.id
