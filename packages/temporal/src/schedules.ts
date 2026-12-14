/**
 * Temporal Schedule Registration
 *
 * Registers system schedules during worker startup.
 * Schedules are idempotent — if they already exist, registration is normally
 * skipped. One exception: the publishing-suggestion-dispatcher schedule
 * additionally refreshes its Temporal-UI-visible note in place on that
 * branch (Codex fix round 2, §FIX 4) — see its own registration function
 * for why.
 */

import { INSTRUCTION_PROPOSAL_PULL_REQUEST_SWEEP_WORKFLOW_ID } from "@repo/instructions/workflow-ids";
import { ScheduleAlreadyRunning, ScheduleClient } from "@temporalio/client";
import { createConnection, getTemporalConfig } from "./client";
import { retireAgentExecutionReceiptRecoverySchedule } from "./schedules/agent-execution-receipt-recovery";
import { ensureAiUsageSchedules } from "./scripts/ensure-ai-usage-schedules";
import { ensureContextSummarizationSchedules } from "./scripts/ensure-context-summarization-schedules";
import { ensureFabricKnowledgeRefreshSchedule } from "./scripts/ensure-fabric-knowledge-refresh-schedule";
import { ensureFeatureFlagRetentionSchedule } from "./scripts/ensure-feature-flag-retention-schedule";
import { ensureImplementationCandidateSchedule } from "./scripts/ensure-implementation-candidate-schedule";
import { ensureMonitoringSchedules } from "./scripts/ensure-monitoring-schedules";
import { ensureParlumeAutoJoinSchedule } from "./scripts/ensure-parlume-auto-join-schedule";
import { ensureParlumeRetentionSchedule } from "./scripts/ensure-parlume-retention-schedule";
import { ensureParlumeSweepSchedule } from "./scripts/ensure-parlume-sweep-schedule";
import { ensureRecurringErrorSchedules } from "./scripts/ensure-recurring-error-schedules";

const PROJECT_DELETE_SCHEDULE_ID = "project-delete-cleanup";
const PROJECT_DELETE_WORKFLOW_NAME = "projectDeleteCleanupWorkflow";
const TASK_QUEUE = "fabric-worker";

// Daily at midnight US Eastern (Temporal handles DST via timezone)
const PROJECT_DELETE_CRON_SCHEDULE = "0 0 * * *";
const TIMEZONE = "America/New_York";

const ORGANIZATION_DELETE_SCHEDULE_ID = "organization-delete-cleanup";
const ORGANIZATION_DELETE_WORKFLOW_NAME = "organizationDeleteCleanupWorkflow";
// Daily at 04:30 US Eastern. Every other daily sweep in this file is on the
// hour, the quarter or the three-quarter (00:00, 03:00, 03:15, 03:45, 04:00,
// 04:15, 04:45, 05:00, 05:30, 06:00), so the half-hour is the one slot in the
// quiet window that nothing else occupies. The purge is heavy — a hard delete
// that cascades ~168 relations per organization, then Qdrant and S3 teardown —
// so it wants a tick of its own rather than to contend with the attachment
// retention purge fifteen minutes earlier.
const ORGANIZATION_DELETE_CRON_SCHEDULE = "30 4 * * *";

const AGENT_HEALTH_SCHEDULE_ID = "agent-health-monitor";
const AGENT_HEALTH_WORKFLOW_NAME = "agentHealthMonitorWorkflow";
// Every 2 minutes
const AGENT_HEALTH_CRON_SCHEDULE = "*/2 * * * *";

const REPO_HEALTH_SCHEDULE_ID = "repo-integration-health-check";
const REPO_HEALTH_WORKFLOW_NAME = "repoIntegrationHealthCheckWorkflow";
// Every 30 minutes
const REPO_HEALTH_CRON_SCHEDULE = "*/30 * * * *";

const AUTHORITY_CLEANUP_SCHEDULE_ID = "authority-cleanup";
const AUTHORITY_CLEANUP_WORKFLOW_NAME = "authorityCleanupWorkflow";
// Every minute — authority sessions have short TTLs so timely expiration matters
const AUTHORITY_CLEANUP_CRON_SCHEDULE = "* * * * *";

const PM_STATE_POLL_SCHEDULE_ID = "ado-state-poll-system";
const PM_STATE_POLL_WORKFLOW_NAME = "adoStatePollWorkflow";
// Every hour
const PM_STATE_POLL_CRON_SCHEDULE = "0 * * * *";

const PIPELINE_RESULTS_SYNC_SCHEDULE_ID = "qa-pipeline-results-sync";
const PIPELINE_RESULTS_SYNC_WORKFLOW_NAME = "syncAllPipelineResultsWorkflow";
// Every 15 minutes. Chosen as the smallest interval that still feels "automatic"
// to someone watching a CI run finish, without turning provider rate limits into
// the binding constraint: the sweep costs one listing call per connected repo
// per tick, and most ticks find nothing new.
const PIPELINE_RESULTS_SYNC_CRON_SCHEDULE = "*/15 * * * *";

const NEWSLETTER_DISPATCH_SCHEDULE_ID = "newsletter-dispatcher";
const NEWSLETTER_DISPATCH_WORKFLOW_NAME = "newsletterDispatcherWorkflow";
// Every hour (UTC); the dispatcher honors each project's sendHourUtc.
const NEWSLETTER_DISPATCH_CRON_SCHEDULE = "0 * * * *";

// Exported (unlike most schedule-id/name/cron constants in this file) so
// packages/temporal/__tests__/publishing-suggestion/schedule-registration.test.ts
// can assert the registration payload against the same values the function
// actually uses, not a duplicated literal that could drift.
export const PUBLISHING_SUGGESTION_DISPATCH_SCHEDULE_ID =
	"publishing-suggestion-dispatcher";
export const PUBLISHING_SUGGESTION_DISPATCH_WORKFLOW_NAME =
	"publishingSuggestionDispatcherWorkflow";
// Daily at 06:00 UTC — the daily content sweep (Publishing Suite 1A §6.1). The
// findEligibleProjects activity owns "now" and resolves the flag itself, both
// globally and per organization (org-scoped-flags slice, Task 8); each
// project's dispatch is idempotent (active-GENERATING partial index).
export const PUBLISHING_SUGGESTION_DISPATCH_CRON_SCHEDULE = "0 6 * * *";

const DOCUMENT_REFRESH_SCHEDULE_ID = "document-refresh-dispatcher";
const DOCUMENT_REFRESH_WORKFLOW_NAME = "documentRefreshDispatcherWorkflow";
// Every hour (UTC). The find-due activity owns "now" and honors each document's
// cadence; the hourly tick is also the collision-retry granularity — a document
// skipped because someone was editing it is simply re-evaluated an hour later.
const DOCUMENT_REFRESH_CRON_SCHEDULE = "0 * * * *";
// Its OWN queue, not "project-documents". The sweep is unattended and can go
// wide; that queue serves a human waiting on "Update using context".
const DOCUMENT_REFRESH_TASK_QUEUE = "document-refresh";

export const PUBLISHING_RECONCILE_SCHEDULE_ID =
	"publishing-notification-reconcile";
// Exported, unlike its siblings, because the registration test asserts the
// COMPLETE create() payload and a literal it also owns would prove nothing.
export const PUBLISHING_RECONCILE_WORKFLOW_NAME =
	"publishingNotificationReconcileWorkflow";
// worker.ts IMPORTS this to create its poller, so the schedule's target and the
// worker's queue are one string rather than two that agree today.
export const PUBLISHING_RECONCILE_TASK_QUEUE = "publishing-reconcile";

// THESE TWO NUMBERS ARE ONE BUDGET AND MUST BE CHANGED TOGETHER.
//
// The schedule is overlap: "SKIP", which is safe ONLY because a run is bounded
// by an execution timeout STRICTLY SHORTER than the interval between triggers.
// Raise the timeout above the interval — or shorten the cron without shortening
// the timeout — and a wedged run silently swallows every subsequent trigger,
// which is the wedge this workflow exists to be immune to. There is an
// executable assertion on the relationship in
// __tests__/publishing-reconcile/schedule-and-queue.test.ts; it derives the
// interval from the cron rather than restating it, so changing one alone is red.
//
// Hourly, not daily. The design's own §9.9 parameter list states the cadence as
// a configuration value; the "same daily tick" phrasing elsewhere is inherited
// from a draft in which the sweep rode the dispatcher.
export const PUBLISHING_RECONCILE_CRON_SCHEDULE = "0 * * * *";
export const PUBLISHING_RECONCILE_EXECUTION_TIMEOUT_MS = 45 * 60_000;

// One tick, not a backlog. A worker that was down for six hours should resume
// reconciling NOW, not replay six missed triggers whose work the current tick
// would do anyway — every transition is idempotent, so a replayed tick is pure
// waste. One hour is the same value the two sibling hourly sweeps in this file
// use.
export const PUBLISHING_RECONCILE_CATCHUP_WINDOW = "1 hour";

const SCHEDULED_REPORT_SCHEDULE_ID = "scheduled-report-generation";
const SCHEDULED_REPORT_WORKFLOW_NAME = "scheduledReportDispatcherWorkflow";
// Every 15 minutes (UTC); the dispatcher honors each instance's nextRunAt.
const SCHEDULED_REPORT_CRON_SCHEDULE = "*/15 * * * *";

export const URL_SOURCE_RECONCILE_SCHEDULE_ID = "url-source-schedule-reconcile";
const URL_SOURCE_RECONCILE_WORKFLOW_NAME =
	"reconcileUrlSourceSchedulesWorkflow";
// Every Sunday at 00:30 UTC — runs 30 minutes after the per-context
// weekly schedules' fire window so we don't race them. Spec §14.5.
const URL_SOURCE_RECONCILE_CRON_SCHEDULE = "30 0 * * 0";
const URL_SOURCE_RECONCILE_TASK_QUEUE = "project-documents";

const DOC_EMBED_SWEEP_SCHEDULE_ID = "project-document-embedding-sweep";
const DOC_EMBED_SWEEP_WORKFLOW_NAME = "projectDocumentEmbeddingSweepWorkflow";
// Every 5 minutes — reaps stale Qdrant chunks left by superseded embed
// runs (e.g. activities that kept running after TERMINATE_EXISTING).
// 5 min bounds the worst-case retrieval staleness window to a much
// tighter value than the original 15 min, at the cost of running the
// sweep 3× more often. The activity is cheap (one paginated DB query +
// one filter-based Qdrant delete per document) so the extra load is
// negligible. The workflow start stays on project-documents for existing
// schedules; its vector-cleanup activity explicitly uses project-embeddings.
const DOC_EMBED_SWEEP_CRON_SCHEDULE = "*/5 * * * *";
const DOC_EMBED_SWEEP_TASK_QUEUE = "project-documents";

// Exported, unlike most of its siblings, because the registration test asserts
// the COMPLETE create() payload — a literal it also owned would prove nothing.
export const CONVERSATION_BUNDLE_EMBED_SWEEP_SCHEDULE_ID =
	"conversation-bundle-embedding-sweep";
export const CONVERSATION_BUNDLE_EMBED_SWEEP_WORKFLOW_NAME =
	"conversationBundleEmbeddingSweepWorkflow";
// Every 15 minutes. This queue is meant to be EMPTY: it only fills when an
// embed failed or a worker died between taking the lease and the vector write
// (Fizzy #2228, U11 — U5 made those non-fatal, so Temporal never retries them
// and nothing else comes back for the row). The cost of being late is that a
// captured conversation is not yet searchable, not that anything is lost, so
// this runs far less often than the 5-minute document zombie sweep. It is also
// the throughput control: the activity takes ONE bounded batch per tick rather
// than draining in a loop, because a failing row hands its lease straight back
// and an in-run loop would re-select it every batch.
export const CONVERSATION_BUNDLE_EMBED_SWEEP_CRON_SCHEDULE = "*/15 * * * *";
// One tick, not a backlog. Every missed trigger would do the work this one is
// about to do — the queue is read fresh each run — so replaying them is pure
// waste.
export const CONVERSATION_BUNDLE_EMBED_SWEEP_CATCHUP_WINDOW = "15 minutes";

const AUDIT_LOG_RETENTION_SCHEDULE_ID = "audit-log-retention";
const AUDIT_LOG_RETENTION_WORKFLOW_NAME = "auditLogRetentionWorkflow";
// Daily at 03:00 UTC — purges audit_log rows older than
// FABRIC_AUDIT_LOG_RETENTION_DAYS. Off-hours so the batched DELETE
// doesn't compete with peak-hour writes. Registered only when
// FABRIC_AUDIT_LOG_RETENTION_ENABLED === "true" (opt-in by design so a
// self-hosted operator never silently loses audit history).
const AUDIT_LOG_RETENTION_CRON_SCHEDULE = "0 3 * * *";

const REQUEST_SPAN_RETENTION_SCHEDULE_ID = "request-span-retention";
const REQUEST_SPAN_RETENTION_WORKFLOW_NAME = "requestSpanRetentionWorkflow";
// Daily at 04:45 UTC — purges request_span rows older than
// FABRIC_REQUEST_SPAN_RETENTION_DAYS (default 7). Offset off the 03:00–04:15
// retention cluster so the batched DELETE doesn't contend on the fabric-worker
// queue. Registered BY DEFAULT (request spans are ephemeral failure-only debug
// data with a documented TTL); FABRIC_REQUEST_SPAN_RETENTION_ENABLED=false opts out.
const REQUEST_SPAN_RETENTION_CRON_SCHEDULE = "45 4 * * *";

const CONVERSATION_RETENTION_SCHEDULE_ID = "conversation-retention";
const CONVERSATION_RETENTION_WORKFLOW_NAME = "conversationRetentionWorkflow";
// Daily at 05:15 UTC — purges ai_chat + agent_conversation rows untouched for
// longer than FABRIC_CONVERSATION_RETENTION_DAYS. Sits after the 03:00–04:45
// retention cluster so the batched DELETEs (two tables, cascading) don't
// contend on the fabric-worker queue.
//
// OPT-IN, unlike request-span retention: this destroys conversation and agent
// history, and its retention period is a business commitment rather than an
// engineering default. Requires BOTH
// FABRIC_CONVERSATION_RETENTION_ENABLED=true (registers the schedule) and a
// positive FABRIC_CONVERSATION_RETENTION_DAYS (the activity no-ops without it).
const CONVERSATION_RETENTION_CRON_SCHEDULE = "15 5 * * *";

const AUDIT_LOG_SEAL_SCHEDULE_ID = "audit-log-seal";
const AUDIT_LOG_SEAL_WORKFLOW_NAME = "auditLogSealWorkflow";
// Hourly at :15 — advances the audit_log tamper-evidence seal chain. Runs at
// :15 to steer clear of the top-of-hour schedule crowd. Registered only when
// FABRIC_AUDIT_LOG_SEALING_ENABLED === "true" (opt-in: sealing is inert until an
// operator turns it on and, for SOC 2, sets a dedicated AUDIT_LOG_SIGNING_KEY).
const AUDIT_LOG_SEAL_CRON_SCHEDULE = "15 * * * *";

const AUDIT_LOG_EXPORT_SCHEDULE_ID = "audit-log-export";
const AUDIT_LOG_EXPORT_WORKFLOW_NAME = "auditLogExportWorkflow";
// Every 15 minutes — streams the oldest unexported sealed window to Azure
// Log Analytics. Registered only when
// FABRIC_AUDIT_LOG_EXPORT_ENABLED === "true" (opt-in, mirroring the sealing
// gate: inert until an operator also configures the DCE endpoint, DCR id,
// and stream name it POSTs to).
const AUDIT_LOG_EXPORT_CRON_SCHEDULE = "*/15 * * * *";

const PM_SYNC_LOG_RETENTION_SCHEDULE_ID = "pm-sync-log-retention";
const PM_SYNC_LOG_RETENTION_WORKFLOW_NAME = "pmSyncLogRetentionWorkflow";
// Daily at 04:00 UTC — purges pm_sync_log rows older than
// FABRIC_PM_SYNC_LOG_RETENTION_DAYS. Off-hours so the batched DELETE
// doesn't compete with peak-hour writes, and one hour after the
// audit-log retention (03:00) so the two batched purges on the same
// `fabric-worker` queue don't overlap. Registered only when
// FABRIC_PM_SYNC_LOG_RETENTION_ENABLED === "true" (opt-in by design).
const PM_SYNC_LOG_RETENTION_CRON_SCHEDULE = "0 4 * * *";

const WORKFLOW_BUILDER_RECONCILE_SCHEDULE_ID =
	"workflow-builder-schedule-reconcile";
const WORKFLOW_BUILDER_RECONCILE_WORKFLOW_NAME =
	"reconcileWorkflowBuilderSchedulesWorkflow";
// Weekly, Sunday 01:15 UTC. Schedule sync is best-effort — it never fails a
// publish — so drift accumulates only when Temporal was unreachable at exactly
// the wrong moment. Weekly is ample, and 01:15 keeps it clear of both the
// per-workflow schedules (which mostly fire on the hour) and the 00:30
// url-source reconciler.
const WORKFLOW_BUILDER_RECONCILE_CRON_SCHEDULE = "15 1 * * 0";
// MUST match the worker registration in worker.ts.
const WORKFLOW_BUILDER_RECONCILE_TASK_QUEUE = "workflow-builder";

const DRAFT_PROJECT_CLEANUP_SCHEDULE_ID = "draft-project-cleanup-daily";
const DRAFT_PROJECT_CLEANUP_WORKFLOW_NAME = "draftProjectCleanupWorkflow";
// Daily at 03:00 UTC — sweeps abandoned wizard DRAFTs (>14 days old) and
// cancels their in-flight URL crawls before soft-deleting. Spec §6.3.
// Off-hours so the batch doesn't compete with peak-hour wizard activity;
// the existing audit-log retention also runs at 03:00 but on the
// `fabric-worker` queue, so the two don't compete for a single worker.
const DRAFT_PROJECT_CLEANUP_CRON_SCHEDULE = "0 3 * * *";
const DRAFT_PROJECT_CLEANUP_TASK_QUEUE = "project-documents";

const WEAVE_WATCHDOG_SCHEDULE_ID = "weave-execution-watchdog";
const WEAVE_WATCHDOG_WORKFLOW_NAME = "weaveExecutionWatchdogWorkflow";
// Every 5 minutes — bounds the worst-case leak duration after a
// Weave/CodingRun workflow dies ungracefully (force-terminated, OOM,
// worker crash) and never gets its non-cancellable finally block to
// run. Runs on the default `fabric-worker` queue.
const WEAVE_WATCHDOG_CRON_SCHEDULE = "*/5 * * * *";

const DOCUMENT_GENERATION_WATCHDOG_SCHEDULE_ID = "document-generation-watchdog";
const DOCUMENT_GENERATION_WATCHDOG_WORKFLOW_NAME =
	"documentGenerationWatchdogWorkflow";
// Every 10 minutes — fails ProjectDocument rows left GENERATING by a dispatch
// whose workflow never started. Less frequent than the apply watchdog because
// its staleness ceiling is twice as long (30 minutes, so a slow legitimate run
// is never a candidate) and each tick asks Temporal about every candidate row.
// Runs on the default `fabric-worker` queue.
const DOCUMENT_GENERATION_WATCHDOG_CRON_SCHEDULE = "*/10 * * * *";

// Exported because the registration test asserts the complete create()
// payload against them.
export const PM_SYNC_STUCK_WATCHDOG_SCHEDULE_ID = "pm-sync-stuck-watchdog";
export const PM_SYNC_STUCK_WATCHDOG_WORKFLOW_NAME =
	"pmSyncStuckWatchdogWorkflow";
// Every 5 minutes — the cadence the web cron it replaces ran at. Retries
// PM-sync rows left PENDING longer than 10 minutes by a workflow that never
// ran, and gives up on them 60 minutes after their sync began. Runs on the
// default `fabric-worker` queue, so it runs in every deployment that runs a
// worker (the web cron only ran where Vercel Cron triggered it).
export const PM_SYNC_STUCK_WATCHDOG_CRON_SCHEDULE = "*/5 * * * *";

// Exported because the registration test asserts the complete create()
// payload against them.
export const MCP_OAUTH_STATE_CLEANUP_SCHEDULE_ID = "mcp-oauth-state-cleanup";
export const MCP_OAUTH_STATE_CLEANUP_WORKFLOW_NAME =
	"mcpOAuthStateCleanupWorkflow";
// Hourly, the cadence of the Vercel cron it replaces. Purges expired MCP OAuth
// state rows and expired MCP client session rows. Runs on the default
// `fabric-worker` queue, so it runs in every deployment that runs a worker
// (the Vercel cron only ran where Vercel Cron triggered it).
export const MCP_OAUTH_STATE_CLEANUP_CRON_SCHEDULE = "0 * * * *";

const BACKLOG_APPLY_WATCHDOG_SCHEDULE_ID = "backlog-apply-watchdog";
const BACKLOG_APPLY_WATCHDOG_WORKFLOW_NAME = "backlogApplyWatchdogWorkflow";
// Every 5 minutes — recovers PendingBacklogProposal rows stuck mid-apply
// (still PENDING with an apply dispatched longer than
// FABRIC_BACKLOG_APPLY_STALE_MINUTES, default 15) after the apply workflow
// died before its finalize step ran, or was scheduled but never executed.
// Runs on the default `fabric-worker` queue.
const BACKLOG_APPLY_WATCHDOG_CRON_SCHEDULE = "*/5 * * * *";

const MEETING_ARCHIVE_RETENTION_SCHEDULE_ID = "meeting-archive-retention";
const MEETING_ARCHIVE_RETENTION_WORKFLOW_NAME =
	"meetingArchiveRetentionWorkflow";
// Daily at 05:30 UTC — purges meeting-recovery archives past their own
// scheduledPurgeAt. Offset from the 03:00-05:00 retention cluster so the
// batched DELETEs do not stack on one queue.
const MEETING_ARCHIVE_RETENTION_CRON_SCHEDULE = "30 5 * * *";

const BACKGROUND_JOB_RETENTION_SCHEDULE_ID = "background-job-retention";
const BACKGROUND_JOB_RETENTION_WORKFLOW_NAME = "backgroundJobRetentionWorkflow";
// Daily at 05:00 UTC — deletes Job Hub rows older than
// FABRIC_JOB_RETENTION_DAYS (default 7). Offset from the 03:00/04:00
// retention cluster so the batched DELETEs don't stack on one queue.
// Registered unconditionally, unlike the opt-in audit-log purge: job rows are
// ephemeral progress telemetry and the panel already hides anything past the
// window, so an unbounded table would be pure waste.
const BACKGROUND_JOB_RETENTION_CRON_SCHEDULE = "0 5 * * *";

const BACKGROUND_JOB_WATCHDOG_SCHEDULE_ID = "background-job-watchdog";
const BACKGROUND_JOB_WATCHDOG_WORKFLOW_NAME = "backgroundJobWatchdogWorkflow";
// Every 5 minutes — fails Job Hub rows whose heartbeat went stale past
// FABRIC_JOB_STALE_MINUTES (default 45). A worker that dies mid-run never
// writes the closing status, so without this the job shows "Running" forever
// and the nav badge never clears. Runs on the default `fabric-worker` queue.
//
// NOTE: the schedule's `note` is only written when the schedule is CREATED, so
// changing the default here does not update an already-registered schedule's
// description in the Temporal UI — that needs an explicit schedule update.
const BACKGROUND_JOB_WATCHDOG_CRON_SCHEDULE = "*/5 * * * *";

// Exported, like the conversation-bundle sweep's constants, because the
// registration test asserts the COMPLETE create() payload — a literal it also
// owned would prove nothing.
export const PROJECT_INSTRUCTION_REAPER_SCHEDULE_ID =
	"project-instruction-reaper";
export const PROJECT_INSTRUCTION_REAPER_WORKFLOW_NAME =
	"projectInstructionReaperWorkflow";
// Hourly at minute 40. Hourly because an upload abandoned mid-dialog keeps the
// Coding Instructions tab polling it for every viewer until something closes
// it out, and six hours of RECEIVING is already the abandonment threshold —
// a daily pass would add up to another day on top of it. Minute 40 keeps it
// clear of the 03:00/03:15/03:45/04:15/04:45 daily retention cluster that
// shares the `fabric-worker` queue.
export const PROJECT_INSTRUCTION_REAPER_CRON_SCHEDULE = "40 * * * *";

// Exported for the same reason as the reaper's: the registration test asserts
// the COMPLETE create() payload.
export const PROJECT_INSTRUCTION_REPOSITORY_POLL_SCHEDULE_ID =
	"project-instruction-repository-poll";
export const PROJECT_INSTRUCTION_REPOSITORY_POLL_WORKFLOW_NAME =
	"projectInstructionRepositoryPollWorkflow";
// Every five minutes (spec §6.1). The 15-minute interval is carried per sync
// by `nextCheckAt`, not by this cron; the shorter cron drains a backlog.
// Each sync is checked on every third tick, 15 minutes apart (Fizzy #2712:
// dated from its claim, not from when its check finished), so a branch that
// receives no webhook has a pushed change picked up normally within 15
// minutes of the push, longer while the poll works through a backlog or a
// sync is backing off after failures (Decision 55).
export const PROJECT_INSTRUCTION_REPOSITORY_POLL_CRON_SCHEDULE = "*/5 * * * *";
// overlap SKIP is safe only because a run is bounded STRICTLY below the
// interval between triggers, as PUBLISHING_RECONCILE_EXECUTION_TIMEOUT_MS is
// for the reconcile schedule: a wedged run is terminated before the next
// trigger instead of swallowing it. The workflow's own four-minute budget
// ends a healthy run well before this (Decision 32). 270 s leaves 30 s, not
// the reconcile's ten minutes, because the interval is five minutes. The
// schedule test derives the interval from the cron and asserts both sides.
export const PROJECT_INSTRUCTION_REPOSITORY_POLL_EXECUTION_TIMEOUT_MS = 270_000;

// Scheduled code index refresh (spec 2026-10-29 code-index-sync). The
// project's interval (hourly at the shortest) is carried per repository index
// by `nextRefreshCheckAt`; this cron only decides how soon a due index is
// picked up. A tick claims at most 50 indexes and checks four at a time, each
// check bounded by its two-minute start-to-close, so a full tick ends well
// inside the 14-minute execution timeout, below the 15-minute interval that
// overlap SKIP relies on.
export const CODE_INDEX_REFRESH_POLL_SCHEDULE_ID = "code-index-refresh-poll";
export const CODE_INDEX_REFRESH_POLL_WORKFLOW_NAME =
	"codeIndexRefreshPollWorkflow";
export const CODE_INDEX_REFRESH_POLL_CRON_SCHEDULE = "*/15 * * * *";
export const CODE_INDEX_REFRESH_POLL_EXECUTION_TIMEOUT_MS = 14 * 60 * 1000;

// Exported for the same reason as the poll's: the registration test asserts
// the COMPLETE create() payload (Fizzy #2563 spec §9).
export const INSTRUCTION_PROPOSAL_PULL_REQUEST_SWEEP_SCHEDULE_ID =
	"instruction-proposal-pull-request-sweep";
export const INSTRUCTION_PROPOSAL_PULL_REQUEST_SWEEP_WORKFLOW_NAME =
	"instructionProposalPullRequestSweepWorkflow";
// Every five minutes (spec §9): Observe revisits an open pull request every
// 10 minutes, on every second tick (`PROPOSAL_OBSERVE_DUE_AFTER_SECONDS`,
// Fizzy #2761), and a crashed open is recovered within a tick or two.
export const INSTRUCTION_PROPOSAL_PULL_REQUEST_SWEEP_CRON_SCHEDULE =
	"*/5 * * * *";
// 30 s over the sweeper's 4-minute budget, as the poll's (plan Decision 16):
// a wedged run is terminated before the next trigger, so overlap SKIP never
// swallows two ticks in a row.
export const INSTRUCTION_PROPOSAL_PULL_REQUEST_SWEEP_EXECUTION_TIMEOUT_MS = 270_000;

const ATTACHMENT_TEMP_ORPHAN_SWEEP_SCHEDULE_ID = "attachment-temp-orphan-sweep";
const ATTACHMENT_TEMP_ORPHAN_SWEEP_WORKFLOW_NAME =
	"attachmentTempOrphanSweepWorkflow";
// Daily at 03:15 UTC — reclaims abandoned story-attachments-tmp/ objects.
// Minute 15 offsets off the 03:00 UTC retention cluster (audit-log,
// draft-project).
const ATTACHMENT_TEMP_ORPHAN_SWEEP_CRON_SCHEDULE = "15 3 * * *";

const ATTACHMENT_FINAL_ORPHAN_SWEEP_SCHEDULE_ID =
	"attachment-final-orphan-sweep";
const ATTACHMENT_FINAL_ORPHAN_SWEEP_WORKFLOW_NAME =
	"attachmentFinalOrphanSweepWorkflow";
// Daily at 03:45 UTC — reclaims orphaned story-attachments/ final objects.
// Minute 45 offsets off the temp sweep (03:15 UTC) so the two prefix scans do
// not contend on the same bucket.
const ATTACHMENT_FINAL_ORPHAN_SWEEP_CRON_SCHEDULE = "45 3 * * *";

const ATTACHMENT_RETENTION_PURGE_SCHEDULE_ID = "attachment-retention-purge";
const ATTACHMENT_RETENTION_PURGE_WORKFLOW_NAME =
	"attachmentRetentionPurgeWorkflow";
// Daily at 04:15 UTC — purges expired soft-deleted attachments (rows + objects).
// Minute offsets off temp (03:15) and final (03:45) sweeps so the three
// attachment jobs don't contend.
const ATTACHMENT_RETENTION_PURGE_CRON_SCHEDULE = "15 4 * * *";

// Exported, like the reaper's, because the registration test asserts the
// COMPLETE create() payload (Fizzy #3038).
export const CHATGPT_PLAN_SOURCE_SWEEP_SCHEDULE_ID =
	"chatgpt-plan-source-sweep";
export const CHATGPT_PLAN_SOURCE_SWEEP_WORKFLOW_NAME =
	"chatGptPlanSourceSweepWorkflow";
// Daily at 05:45 UTC — removes per-source ChatGPT plan rows whose user or
// organization was deleted. 05:45 is free in the 03:00-06:00 UTC quiet window
// (05:00, 05:15 and 05:30 hold the retention jobs before it, 06:00 the
// publishing dispatcher). The work is small: a handful of short per-source
// transactions.
export const CHATGPT_PLAN_SOURCE_SWEEP_CRON_SCHEDULE = "45 5 * * *";
// overlap SKIP is safe only because a run is bounded STRICTLY below the
// interval between triggers, as PUBLISHING_RECONCILE_EXECUTION_TIMEOUT_MS is
// for the reconcile schedule. A run at its page cap, every activity call at
// its worst with all retries, takes 50 x 16.5 min = 13.75 h
// (`chatGptPlanSourceSweepRunWorstCaseMs`); 16 hours lets that finish and
// terminates anything that wedges past it, still inside the day between
// triggers. A healthy run takes seconds. The schedule test derives the
// interval from the cron and the worst case from the budget module, and
// asserts both sides.
export const CHATGPT_PLAN_SOURCE_SWEEP_EXECUTION_TIMEOUT_MS = 16 * 60 * 60_000;

const QA_EVIDENCE_RETENTION_SCHEDULE_ID = "qa-evidence-retention";
const QA_EVIDENCE_RETENTION_WORKFLOW_NAME = "qaEvidenceRetentionWorkflow";
// Daily at 04:45 UTC — deletes QA run screenshots past their project's window.
// Half an hour after the attachment purge so the two object-store sweeps do not
// contend for the same connection pool.
const QA_EVIDENCE_RETENTION_CRON_SCHEDULE = "45 4 * * *";

// Exported because the registration test asserts the complete create()
// payload against them.
export const PROPOSAL_EXPORT_CLEANUP_SCHEDULE_ID = "proposal-export-cleanup";
export const PROPOSAL_EXPORT_CLEANUP_WORKFLOW_NAME =
	"proposalExportCleanupWorkflow";
// Daily at 06:15 UTC, apart from the other object-store sweeps (03:15–05:45),
// deletes Proposal exports older than their retention window (Fizzy #2946).
export const PROPOSAL_EXPORT_CLEANUP_CRON_SCHEDULE = "15 6 * * *";

/**
 * Register all system Temporal schedules.
 *
 * Uses its own Connection (not the worker's NativeConnection) because
 * ScheduleClient requires a @temporalio/client Connection. The connection
 * comes from the shared factory so it carries the same TLS / API-key /
 * fail-closed policy as every other client connection.
 */
export async function registerSystemSchedules(): Promise<void> {
	const config = getTemporalConfig();
	const connection = await createConnection();

	try {
		const scheduleClient = new ScheduleClient({
			connection,
			namespace: config.namespace,
		});

		await registerProjectDeleteCleanupSchedule(scheduleClient);
		await registerOrganizationDeleteCleanupSchedule(scheduleClient);
		await registerAgentHealthMonitorSchedule(scheduleClient);
		await registerRepoHealthCheckSchedule(scheduleClient);
		await registerAuthorityCleanupSchedule(scheduleClient);
		await registerDocumentEmbeddingSweepSchedule(scheduleClient);
		await registerConversationBundleEmbeddingSweepSchedule(scheduleClient);
		await registerDocumentRefreshSchedule(scheduleClient);
		await registerPmStatePollSchedule(scheduleClient);
		await registerPipelineResultsSyncSchedule(scheduleClient);
		await registerNewsletterDispatcherSchedule(scheduleClient);
		await registerPublishingSuggestionDispatcherSchedule(scheduleClient);
		await registerPublishingNotificationReconcileSchedule(scheduleClient);
		await registerScheduledReportSchedule(scheduleClient);
		await registerUrlSourceReconcileSchedule(scheduleClient);
		await registerAuditLogRetentionSchedule(scheduleClient);
		await registerAuditLogSealSchedule(scheduleClient);
		await registerAuditLogExportSchedule(scheduleClient);
		await registerRequestSpanRetentionSchedule(scheduleClient);
		await registerConversationRetentionSchedule(scheduleClient);
		await registerPmSyncLogRetentionSchedule(scheduleClient);
		await registerWorkflowBuilderReconcileSchedule(scheduleClient);
		await registerDraftProjectCleanupSchedule(scheduleClient);
		await registerWeaveExecutionWatchdogSchedule(scheduleClient);
		await registerBacklogApplyWatchdogSchedule(scheduleClient);
		await registerDocumentGenerationWatchdogSchedule(scheduleClient);
		await registerPmSyncStuckWatchdogSchedule(scheduleClient);
		await registerMcpOAuthStateCleanupSchedule(scheduleClient);
		await registerBackgroundJobRetentionSchedule(scheduleClient);
		await registerMeetingArchiveRetentionSchedule(scheduleClient);
		await registerBackgroundJobWatchdogSchedule(scheduleClient);
		await registerProjectInstructionReaperSchedule(scheduleClient);
		await registerContextQualityRecoverySchedule(scheduleClient);
		await retireAgentExecutionReceiptRecoverySchedule(scheduleClient);
		await registerProjectInstructionRepositoryPollSchedule(scheduleClient);
		await registerCodeIndexRefreshPollSchedule(scheduleClient);
		await registerInstructionProposalPullRequestSweepSchedule(
			scheduleClient,
		);
		await registerAttachmentTempOrphanSweepSchedule(scheduleClient);
		await registerAttachmentFinalOrphanSweepSchedule(scheduleClient);
		await registerAttachmentRetentionPurgeSchedule(scheduleClient);
		await registerQaEvidenceRetentionSchedule(scheduleClient);
		await registerProposalExportCleanupSchedule(scheduleClient);
		await registerChatGptPlanSourceSweepSchedule(scheduleClient);
		await ensureContextSummarizationSchedules(scheduleClient);
		await ensureImplementationCandidateSchedule(scheduleClient);
		// Monitoring schedules
		await ensureMonitoringSchedules(scheduleClient);
		await ensureAiUsageSchedules(scheduleClient);
		await ensureRecurringErrorSchedules(scheduleClient);
		await ensureParlumeAutoJoinSchedule(scheduleClient);
		await ensureParlumeRetentionSchedule(scheduleClient);
		await ensureParlumeSweepSchedule(scheduleClient);
		await ensureFeatureFlagRetentionSchedule(scheduleClient);
		await ensureFabricKnowledgeRefreshSchedule(scheduleClient);
	} finally {
		await connection.close();
	}
}

/**
 * Register the project-delete-cleanup schedule.
 * Runs daily at midnight US Eastern to send deletion reminders and permanently delete expired projects.
 */
async function registerProjectDeleteCleanupSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: PROJECT_DELETE_SCHEDULE_ID,
			spec: {
				cronExpressions: [PROJECT_DELETE_CRON_SCHEDULE],
				timezone: TIMEZONE,
			},
			action: {
				type: "startWorkflow",
				workflowType: PROJECT_DELETE_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [{ batchSize: 100 }],
			},
			policies: {
				overlap: "SKIP",
				catchupWindow: "1 hour",
			},
			state: {
				paused: false,
				note: "Cleans up soft-deleted projects after 7-day retention period. Sends reminder emails 24-48h before permanent deletion.",
			},
		});

		console.log(
			`[Worker] Schedule "${PROJECT_DELETE_SCHEDULE_ID}" registered (daily at midnight US Eastern)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${PROJECT_DELETE_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the organization-delete-cleanup schedule (Fizzy #2462).
 *
 * Runs daily to warn deactivated organizations whose recovery window closes in
 * 24-48 hours, then permanently destroy the ones whose window has closed.
 *
 * REGISTRATION IS CREATE-ONLY. `scheduleClient.create` throws
 * `ScheduleAlreadyRunning` for an id that already exists and the catch below
 * swallows it — so on every worker start after the first, everything in this
 * payload is ignored. CHANGING THE CRON HERE DOES NOT CHANGE A SCHEDULE THAT IS
 * ALREADY REGISTERED, and neither does changing the batch size, the overlap
 * policy or the note. A deployed environment has to be updated out of band
 * (`temporal schedule update`, or delete the schedule and let the next worker
 * start recreate it). Every sibling in this file behaves the same way; the one
 * exception, publishing-suggestion-dispatcher, refreshes its note explicitly
 * because it hit exactly this.
 */
async function registerOrganizationDeleteCleanupSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: ORGANIZATION_DELETE_SCHEDULE_ID,
			spec: {
				cronExpressions: [ORGANIZATION_DELETE_CRON_SCHEDULE],
				timezone: TIMEZONE,
			},
			action: {
				type: "startWorkflow",
				workflowType: ORGANIZATION_DELETE_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [{ batchSize: 100 }],
			},
			policies: {
				// SKIP, not BUFFER: a run that overruns a day has a systemic
				// problem, and queueing a second sweep behind it would have two
				// workers racing the same batch of guarded deletes.
				overlap: "SKIP",
				// One tick, not a backlog. A worker that was down for a week
				// should purge what is due NOW — the queries recompute the due
				// set from the clock, so replaying six missed triggers would do
				// the same work six times.
				catchupWindow: "1 hour",
			},
			state: {
				paused: false,
				note: "Permanently deletes deactivated organizations after their retention window. Sends a reminder 24-48h before.",
			},
		});

		console.log(
			`[Worker] Schedule "${ORGANIZATION_DELETE_SCHEDULE_ID}" registered (daily at 04:30 US Eastern)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${ORGANIZATION_DELETE_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the agent-health-monitor schedule.
 * Runs every 2 minutes to probe registered agents' /health endpoints and update status.
 */
async function registerAgentHealthMonitorSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: AGENT_HEALTH_SCHEDULE_ID,
			spec: {
				cronExpressions: [AGENT_HEALTH_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: AGENT_HEALTH_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [{}],
			},
			policies: {
				overlap: "SKIP",
				catchupWindow: "1 minute",
			},
			state: {
				paused: false,
				note: "Probes registered agent /health endpoints every 2 minutes and marks stale agents.",
			},
		});

		console.log(
			`[Worker] Schedule "${AGENT_HEALTH_SCHEDULE_ID}" registered (every 2 minutes)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${AGENT_HEALTH_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the repo-integration-health-check schedule.
 * Runs every 30 minutes to validate project repository integration tokens,
 * detect expiry, and capture rate limit headers.
 *
 * v1 simplification: Single global schedule. If latency becomes an issue
 * with many integrations, the next step is per-org schedules.
 */
async function registerRepoHealthCheckSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: REPO_HEALTH_SCHEDULE_ID,
			spec: {
				cronExpressions: [REPO_HEALTH_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: REPO_HEALTH_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [{ intervalMinutes: 30 }],
			},
			policies: {
				overlap: "SKIP",
				catchupWindow: "30 minutes",
			},
			state: {
				paused: false,
				note: "Validates project repository integration tokens every 30 minutes. Detects expiry, refreshes GitHub OAuth tokens, and logs rate limits.",
			},
		});

		console.log(
			`[Worker] Schedule "${REPO_HEALTH_SCHEDULE_ID}" registered (every 30 minutes)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${REPO_HEALTH_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the authority-cleanup schedule.
 * Runs every minute to expire authority sessions and grants that have
 * passed their TTL. This is critical for the Pipes-style authorization
 * model — stale grants must be cleaned up promptly so they can't be
 * reused after intended expiration.
 */
async function registerAuthorityCleanupSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: AUTHORITY_CLEANUP_SCHEDULE_ID,
			spec: {
				cronExpressions: [AUTHORITY_CLEANUP_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: AUTHORITY_CLEANUP_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
			},
			policies: {
				overlap: "SKIP",
				catchupWindow: "2 minutes",
			},
			state: {
				paused: false,
				note: "Expires authority sessions and grants that have passed their TTL. Part of Pipes-style runtime authorization.",
			},
		});

		console.log(
			`[Worker] Schedule "${AUTHORITY_CLEANUP_SCHEDULE_ID}" registered (every minute)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${AUTHORITY_CLEANUP_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the project-document-embedding-sweep schedule.
 *
 * Runs every 5 minutes to reap stale Qdrant chunks left by superseded
 * embed runs. Stale points have a `documentVersion` payload lower than
 * the source `ProjectDocument.version`; the sweep deletes them with a
 * filter-based delete scoped to each document.
 *
 * This is the belt-and-suspenders for the race where a stale
 * `embedProjectDocumentActivity` from a `TERMINATE_EXISTING`-d workflow
 * keeps upserting after the newer run has already landed. The
 * versioned point ids already prevent overwrites at the write path;
 * this sweep ensures the zombies eventually get cleaned up so retrieval
 * doesn't drag around orphans indefinitely. A 5 min cadence bounds the
 * worst-case retrieval staleness window to ~5 minutes.
 */
async function registerDocumentEmbeddingSweepSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: DOC_EMBED_SWEEP_SCHEDULE_ID,
			spec: {
				cronExpressions: [DOC_EMBED_SWEEP_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: DOC_EMBED_SWEEP_WORKFLOW_NAME,
				taskQueue: DOC_EMBED_SWEEP_TASK_QUEUE,
				args: [{ batchSize: 100, maxBatches: 50 }],
			},
			policies: {
				overlap: "SKIP",
				catchupWindow: "5 minutes",
			},
			state: {
				paused: false,
				note: "Reaps stale Qdrant document-chunk points left by superseded embed runs (documentVersion < ProjectDocument.version).",
			},
		});

		console.log(
			`[Worker] Schedule "${DOC_EMBED_SWEEP_SCHEDULE_ID}" registered (every 5 minutes)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${DOC_EMBED_SWEEP_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the project-instruction-reaper schedule (Fizzy #2550).
 *
 * Closes out Coding Instructions uploads abandoned in RECEIVING — the upload
 * dialog was closed before `finalize`, so no workflow exists and nothing else
 * will ever move the row — and runs the retention prune that otherwise only
 * happens at the end of a SUCCESSFUL validation workflow, which is what let a
 * project with repeatedly failing uploads accumulate staged copies unbounded.
 * Each tick then completes the repository-sync receipts whose workflow run
 * ended without completing them (Fizzy #2672).
 *
 * On `TASK_QUEUE`, the general `fabric-worker` queue, NOT the
 * `project-instructions` queue: that queue's two activity slots are reserved
 * for user uploads, and a sweep competing for them would make an upload wait
 * on housekeeping. Every worker shares the same workflow bundle, so the
 * workflow type resolves wherever it is polled from.
 *
 * `overlap: "SKIP"` is safe because the run is bounded twice over: every
 * candidate query takes a capped batch, and the two activities'
 * start-to-close timeouts (15 and 5 minutes) are well under the hour between
 * triggers.
 */
export async function registerProjectInstructionReaperSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: PROJECT_INSTRUCTION_REAPER_SCHEDULE_ID,
			spec: {
				cronExpressions: [PROJECT_INSTRUCTION_REAPER_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: PROJECT_INSTRUCTION_REAPER_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
			},
			policies: {
				overlap: "SKIP",
				// One tick, not a backlog: every missed trigger would do the
				// work this one is about to do, because both candidate
				// queries are read fresh each run.
				catchupWindow: "1 hour",
			},
			state: {
				paused: false,
				note: "Reclaims Coding Instructions uploads abandoned in RECEIVING (no finalize within six hours) and prunes snapshots past their retention windows, including the failure path a successful workflow never reaches.",
			},
		});

		console.log(
			`[Worker] Schedule "${PROJECT_INSTRUCTION_REAPER_SCHEDULE_ID}" registered (hourly)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${PROJECT_INSTRUCTION_REAPER_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the Coding Instructions automatic-sync poll (spec §6.1, Fizzy #2540).
 *
 * On `TASK_QUEUE` (`fabric-worker`), like the reaper: the poll's activities
 * inherit it, and the `project-instructions` queue's two slots stay reserved
 * for uploads. `overlap: "SKIP"` is safe because the workflow keeps to its
 * four-minute budget, the 270 s execution timeout terminates a run that does
 * not before the next trigger, and a claimed row it never checks is a
 * two-minute lease that comes due again. A terminated run's checks stop
 * themselves at the budget's end (Decision 50). No arguments: the workflow
 * serves every registered subject kind (Decision 52). The catchup window is one interval:
 * after an outage one tick runs, not a backlog, because every missed tick
 * would claim the same due rows.
 */
export async function registerProjectInstructionRepositoryPollSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: PROJECT_INSTRUCTION_REPOSITORY_POLL_SCHEDULE_ID,
			spec: {
				cronExpressions: [
					PROJECT_INSTRUCTION_REPOSITORY_POLL_CRON_SCHEDULE,
				],
			},
			action: {
				type: "startWorkflow",
				workflowType: PROJECT_INSTRUCTION_REPOSITORY_POLL_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
				workflowExecutionTimeout:
					PROJECT_INSTRUCTION_REPOSITORY_POLL_EXECUTION_TIMEOUT_MS,
			},
			policies: {
				overlap: "SKIP",
				catchupWindow: "5 minutes",
			},
			state: {
				paused: false,
				note: "Checks each automatic Coding Instructions repository sync, so a pushed change is picked up normally 15 to 20 minutes after a push (longer while the poll works through a backlog or a sync is backing off after failures); starts a sync run when its branch moved, and pauses a sync whose branch was deleted or whose delegate lost permission.",
			},
		});

		console.log(
			`[Worker] Schedule "${PROJECT_INSTRUCTION_REPOSITORY_POLL_SCHEDULE_ID}" registered (every 5 minutes)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${PROJECT_INSTRUCTION_REPOSITORY_POLL_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the scheduled code index refresh poll (spec 2026-10-29
 * code-index-sync) on `TASK_QUEUE`. The catchup window is one interval:
 * after an outage one tick runs, since every missed tick would claim the same
 * due indexes.
 */
export async function registerCodeIndexRefreshPollSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: CODE_INDEX_REFRESH_POLL_SCHEDULE_ID,
			spec: { cronExpressions: [CODE_INDEX_REFRESH_POLL_CRON_SCHEDULE] },
			action: {
				type: "startWorkflow",
				workflowType: CODE_INDEX_REFRESH_POLL_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
				workflowExecutionTimeout:
					CODE_INDEX_REFRESH_POLL_EXECUTION_TIMEOUT_MS,
			},
			policies: {
				overlap: "SKIP",
				catchupWindow: "15 minutes",
			},
			state: {
				paused: false,
				note: "Checks each code index whose refresh interval came due, and re-embeds only the files that changed on its branch since the indexed commit.",
			},
		});
		console.log(
			`[Worker] Schedule "${CODE_INDEX_REFRESH_POLL_SCHEDULE_ID}" registered (every 15 minutes)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${CODE_INDEX_REFRESH_POLL_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the Coding Instructions proposal pull-request sweeper (Fizzy
 * #2563 spec §9).
 *
 * On `TASK_QUEUE` (`fabric-worker`), like the poll: the sweeper's activities
 * inherit it, and the `project-instructions` queue's two slots stay reserved
 * for uploads. `overlap: "SKIP"` is safe because the workflow keeps to its
 * four-minute budget and the 270 s execution timeout terminates a run that
 * does not before the next trigger; every action is fenced by the attempt
 * read at selection, so a terminated tick leaves nothing half-claimed. The
 * workflow id is the sweeper's own (`@repo/instructions/workflow-ids`);
 * Temporal suffixes each run's start time. It ignores every project's
 * `automatic` setting. The catchup window is one interval: after an outage
 * one tick runs, not a backlog.
 */
export async function registerInstructionProposalPullRequestSweepSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: INSTRUCTION_PROPOSAL_PULL_REQUEST_SWEEP_SCHEDULE_ID,
			spec: {
				cronExpressions: [
					INSTRUCTION_PROPOSAL_PULL_REQUEST_SWEEP_CRON_SCHEDULE,
				],
			},
			action: {
				type: "startWorkflow",
				workflowType:
					INSTRUCTION_PROPOSAL_PULL_REQUEST_SWEEP_WORKFLOW_NAME,
				workflowId: INSTRUCTION_PROPOSAL_PULL_REQUEST_SWEEP_WORKFLOW_ID,
				taskQueue: TASK_QUEUE,
				args: [],
				workflowExecutionTimeout:
					INSTRUCTION_PROPOSAL_PULL_REQUEST_SWEEP_EXECUTION_TIMEOUT_MS,
			},
			policies: {
				overlap: "SKIP",
				catchupWindow: "5 minutes",
			},
			state: {
				paused: false,
				note: "Moves Coding Instructions proposal pull requests along: closes cancelled ones and confirms their settlement, recovers an interrupted open, observes open pull requests for a merge or close, starts the repository sync after a merge, and restarts an operation whose workflow is gone.",
			},
		});

		console.log(
			`[Worker] Schedule "${INSTRUCTION_PROPOSAL_PULL_REQUEST_SWEEP_SCHEDULE_ID}" registered (every 5 minutes)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${INSTRUCTION_PROPOSAL_PULL_REQUEST_SWEEP_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the conversation-bundle-embedding-sweep schedule (Fizzy #2228, U11).
 *
 * Finishes captured Teams / Slack conversation bundles whose embedding never
 * completed: an embed that failed, or a worker that died between taking the
 * embedding lease and the vector write. U5 deliberately made both of those
 * non-fatal to the channel-monitor activity — the conversation text is durable
 * by then, and failing the activity would re-run an analyzer whose message
 * claims are already gone — which is exactly why Temporal has nothing to retry
 * and why this pass has to exist.
 *
 * `overlap: "SKIP"` is safe because the run is bounded twice over: the activity
 * takes at most one batch, and its start-to-close timeout is far shorter than
 * the interval between triggers.
 */
export async function registerConversationBundleEmbeddingSweepSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: CONVERSATION_BUNDLE_EMBED_SWEEP_SCHEDULE_ID,
			spec: {
				cronExpressions: [
					CONVERSATION_BUNDLE_EMBED_SWEEP_CRON_SCHEDULE,
				],
			},
			action: {
				type: "startWorkflow",
				workflowType: CONVERSATION_BUNDLE_EMBED_SWEEP_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
			},
			policies: {
				overlap: "SKIP",
				catchupWindow: CONVERSATION_BUNDLE_EMBED_SWEEP_CATCHUP_WINDOW,
			},
			state: {
				paused: false,
				note: "Embeds captured Teams/Slack conversation bundles whose embedding never completed (embeddedAt null, no live lease). A run that keeps reporting a full batch means the backlog is not draining.",
			},
		});

		console.log(
			`[Worker] Schedule "${CONVERSATION_BUNDLE_EMBED_SWEEP_SCHEDULE_ID}" registered (every 15 minutes)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${CONVERSATION_BUNDLE_EMBED_SWEEP_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the ado-state-poll-system schedule.
 * Runs every hour to poll PM tool work item states for all active projects
 * and reconcile terminal state changes into PendingPmStateChange entries.
 */
async function registerPmStatePollSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: PM_STATE_POLL_SCHEDULE_ID,
			spec: {
				cronExpressions: [PM_STATE_POLL_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: PM_STATE_POLL_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
			},
			policies: {
				overlap: "SKIP",
				catchupWindow: "1 hour",
			},
			state: {
				paused: false,
				note: "Polls PM tool work item states hourly for projects with adoStatePollActive=true. Creates PendingPmStateChange entries for terminal state transitions.",
			},
		});

		console.log(
			`[Worker] Schedule "${PM_STATE_POLL_SCHEDULE_ID}" registered (every hour)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${PM_STATE_POLL_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the QA pipeline-results sweep.
 *
 * Answers the question the QA card left open for a long time — on demand, on a
 * schedule, or by webhook? The ruling on 2026-07-26 was: **on a schedule, and
 * keep the manual button.** Before this, results arrived only when a human
 * pressed "Sync now", so a team that never pressed it had an empty QA tab rather
 * than a stale one.
 *
 * Webhooks were considered and not chosen: they would be near-instant, but they
 * need a public authenticated endpoint per provider plus per-customer setup —
 * and asking a customer to add a webhook brushes against the constraint that
 * Fabric does not touch their CI configuration.
 *
 * `overlap: SKIP` matters more here than in most schedules. A tick that is still
 * sweeping when the next fires must not stack; the per-project children are
 * ABANDONed and can outlive their parent, so overlapping sweeps would multiply
 * provider calls for no benefit.
 */
async function registerPipelineResultsSyncSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: PIPELINE_RESULTS_SYNC_SCHEDULE_ID,
			spec: {
				cronExpressions: [PIPELINE_RESULTS_SYNC_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: PIPELINE_RESULTS_SYNC_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
			},
			policies: {
				overlap: "SKIP",
				// One tick, not a backlog. Results are a current-state view; a
				// worker that was down for six hours should resume syncing now,
				// not replay 24 missed sweeps against provider rate limits.
				catchupWindow: "15 minutes",
			},
			state: {
				paused: false,
				note: "Every 15 minutes, pulls CI pipeline results for projects with a connected repository. Starts the same per-project workflow as the manual 'Sync now', under the same workflow id, so the two collapse rather than duplicate.",
			},
		});

		console.log(
			`[Worker] Schedule "${PIPELINE_RESULTS_SYNC_SCHEDULE_ID}" registered (every 15 minutes)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${PIPELINE_RESULTS_SYNC_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the Living Documents auto-refresh schedule.
 *
 * Registered unconditionally, even though the feature is behind
 * `FABRIC_FEATURE_LIVING_DOCS_REFRESH`: gating lives in the find-due activity,
 * not here, so flipping the flag on takes effect on the next tick with no
 * redeploy. With the flag off the sweep runs and returns an empty due-list.
 */
async function registerDocumentRefreshSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: DOCUMENT_REFRESH_SCHEDULE_ID,
			spec: { cronExpressions: [DOCUMENT_REFRESH_CRON_SCHEDULE] },
			action: {
				type: "startWorkflow",
				workflowType: DOCUMENT_REFRESH_WORKFLOW_NAME,
				taskQueue: DOCUMENT_REFRESH_TASK_QUEUE,
				args: [],
			},
			policies: { overlap: "SKIP", catchupWindow: "1 hour" },
			state: {
				paused: false,
				note: "Hourly sweep: refreshes living documents whose per-document cadence is due. Gated by FABRIC_FEATURE_LIVING_DOCS_REFRESH in the handler.",
			},
		});
		console.log(
			`[Worker] Schedule "${DOCUMENT_REFRESH_SCHEDULE_ID}" registered (every hour)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${DOCUMENT_REFRESH_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the Publishing Suite reconciliation schedule (1C-2d-2a).
 *
 * Registered unconditionally — and, unlike the dispatcher above, there is no
 * flag gate inside the activity either. That is deliberate, not an
 * oversight, and NOT because the ledger sits empty with the flag off: an
 * organization-level PUBLISHING_SUITE override alone produces PENDING rows
 * regardless of FABRIC_FEATURE_PUBLISHING_SUITE — the entire point of an
 * org-scoped override — so this sweep can have real work to do with the
 * global flag off. It stays ungated because gating it would let the flag
 * hide the READER as well as the producer: this workflow terminalizes stale
 * PENDING cycles, raises the alert on stuck ledger rows, and — via
 * `drainDeferredPublishingNotifications` — sends the outbound customer
 * notifications those rows were already holding. Turning the master flag
 * off during an incident must not be able to silently stop any of that,
 * which is the loss class this sweep exists to prevent. The flag can hide
 * the producer; it must not be able to hide the reader.
 *
 * `args: []` on purpose. The design asked for explicit batch arguments, but
 * registration in THIS FILE is CREATE-ONLY BY CONVENTION, with exactly ONE
 * documented exception: `registerPublishingSuggestionDispatcherSchedule`,
 * below, additionally patches an ALREADY-EXISTING schedule's `note` field
 * (nothing else — cron/action/policies stay create-only there too) on
 * conflict, because that note is the one place the org-scoped-flags fix
 * corrected an operator-facing falsehood, and a note frozen at first
 * registration would keep telling every environment that already had the
 * schedule the old, wrong story forever (Codex fix round 2, §FIX 4 — see that
 * function's own docstring). THIS registration, and every other sibling in
 * this file, has no such exception: it calls `scheduleClient.create()`,
 * swallows `ScheduleAlreadyRunning`, and never otherwise touches a schedule
 * that already exists. A redeploy therefore does not reach one, so a value in
 * `args` is frozen at creation while a module constant is picked up by every
 * redeploy. Batch bounds live in @repo/database, not here.
 *
 * CREATE-ONLY IS THIS FILE'S CONVENTION, NOT AN SDK LIMITATION, and the
 * difference is the whole content of the operator procedure. The SDK exposes
 * in-place editing and this repo already uses it: `upsertWorkflowSchedule()` in
 * ./schedules/workflow-builder-schedule.ts catches the already-exists error and
 * calls `handle.update()` to replace the spec without losing the schedule — same
 * package, one directory down. ./schedules/url-source-schedule.ts names
 * `ScheduleHandle.update` too and declines it, for a reason it states. So
 * CREATE-ONLY here is a deliberate convention, not the absence of an API, and
 * THIS registration follows it with no exception at all — the one narrow
 * exception in this file belongs to a different schedule, named below.
 *
 * The consequence is unchanged by that: as registered, changing the cron,
 * overlap, catchup window, note or execution timeout of an ALREADY-REGISTERED
 * schedule means deleting it first, and a delete discards the schedule's run
 * history and recent-actions list along with the values — true for THIS
 * schedule without qualification, and true for every OTHER field of the one
 * schedule with a note exception. (An earlier version of this comment
 * pointed here at a runbook path that does not exist in this repository —
 * pre-existing, dropped rather than recreated, since the fix for a dangling
 * reference to a nonexistent file is removing the reference, not inventing
 * the file to match it.) There is no
 * `.update()` anywhere in this file for THIS schedule; there now is,
 * narrowly, below, for a different one.
 *
 * EXPORTED — like a couple of other registrations in this file, though most
 * are not. That is not consistency for its own sake being broken — it is the
 * only way this payload can be tested at all, and on a CREATE-ONLY schedule an
 * untested payload is the most expensive mistake available here: a wrong cron, a
 * missing overlap policy or an omitted execution timeout survives every redeploy
 * until an operator deletes the schedule by hand.
 */
export async function registerPublishingNotificationReconcileSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: PUBLISHING_RECONCILE_SCHEDULE_ID,
			spec: { cronExpressions: [PUBLISHING_RECONCILE_CRON_SCHEDULE] },
			action: {
				type: "startWorkflow",
				workflowType: PUBLISHING_RECONCILE_WORKFLOW_NAME,
				taskQueue: PUBLISHING_RECONCILE_TASK_QUEUE,
				args: [],
				// Strictly less than the hourly interval — see the constants.
				workflowExecutionTimeout:
					PUBLISHING_RECONCILE_EXECUTION_TIMEOUT_MS,
			},
			policies: {
				overlap: "SKIP",
				catchupWindow: PUBLISHING_RECONCILE_CATCHUP_WINDOW,
			},
			state: {
				paused: false,
				// AN OPERATOR-VISIBLE RUNTIME STRING, and therefore held to the
				// same standard as a log line: it must not advertise a route
				// that does not exist. It describes 2a AND NOTHING ELSE.
				//
				// An earlier draft named the three ledger transitions as
				// though this sweep performed them. It does not: the workflow
				// calls one activity, `abandonStalePublishingCycles`, and
				// `reclaimPublishingNotificationStates` does not exist in the
				// tree yet. A dead-leased SENDING row is producible today —
				// scripts/redrive-publishing-notification.ts makes them — so
				// an operator who read that note would wait for a reclaim that
				// never comes. The draft's hedge made it worse by blaming
				// 1C-2d-3, which is when the ROWS get a producer; the reason
				// nothing reclaims them is that the CODE ships in 1C-2d-2b.
				//
				// Stating the gap affirmatively rather than staying silent
				// about it is the point. This note is written once and FROZEN:
				// `create()` never runs again in an environment that already
				// has the schedule, so 2b's deploy does not rewrite this
				// string. Under-claiming ages into a note that omits a
				// transition the sweep by then performs, which costs an
				// unnecessary escalation. Over-claiming ages into a note that
				// suppresses a necessary one. Only one of those is survivable.
				note: "Hourly. Marks stale PENDING publishing cycles ABANDONED — that transition, and no other. It does NOT touch the notification ledger: expiring DEFERRED rows and reclaiming dead-leased SENDING rows ship in 1C-2d-2b, so until that deploys a stuck ledger row stays stuck and needs a human. No mail key required; no feature-flag gate by design. This note is frozen at registration and is not rewritten by a redeploy — the code is the authority on what runs.",
			},
		});
		console.log(
			`[Worker] Schedule "${PUBLISHING_RECONCILE_SCHEDULE_ID}" registered (every hour)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${PUBLISHING_RECONCILE_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the newsletter-dispatcher schedule.
 * Runs hourly to sweep projects whose external release-notes newsletter cadence
 * is due (the findDueNewsletterProjects activity owns "now" and honors each
 * project's sendHourUtc), dispatching a generate+send workflow per due project.
 */
async function registerNewsletterDispatcherSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: NEWSLETTER_DISPATCH_SCHEDULE_ID,
			spec: { cronExpressions: [NEWSLETTER_DISPATCH_CRON_SCHEDULE] },
			action: {
				type: "startWorkflow",
				workflowType: NEWSLETTER_DISPATCH_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
			},
			policies: { overlap: "SKIP", catchupWindow: "1 hour" },
			state: {
				paused: false,
				note: "Hourly sweep: dispatches external release-notes newsletters for projects whose cadence is due.",
			},
		});
		console.log(
			`[Worker] Schedule "${NEWSLETTER_DISPATCH_SCHEDULE_ID}" registered (every hour)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${NEWSLETTER_DISPATCH_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * The Temporal-UI-visible note for the publishing-suggestion-dispatcher
 * schedule. A named constant, not an inline literal, so the `create()` payload
 * and the already-exists `update()` below (Codex fix round 2, §FIX 4) can
 * never drift apart into two different stories about the same schedule.
 */
export const PUBLISHING_SUGGESTION_DISPATCH_NOTE =
	"Daily sweep (06:00 UTC): dispatches publishing-suggestion cycles for eligible projects with new content. Restricted to organizations with an enabled PUBLISHING_SUITE override, or every organization except those with a disabled override, when the flag resolves true globally. FABRIC_FEATURE_PUBLISHING_SUITE is only the global seed — to stop the sweep, disable the organization's override or pause this schedule.";

/**
 * Register the publishing-suggestion-dispatcher schedule (Publishing Suite 1A,
 * Task 10). Runs daily at 06:00 UTC to sweep eligible projects and dispatch a
 * per-project suggestion cycle for those with new content.
 *
 * Registered unconditionally. The flag is gated in TWO places, neither of
 * them here — this schedule only decides WHEN the sweep fires, never
 * WHETHER it may act:
 *
 *  1. The SWEEP itself, in the findEligibleProjects activity:
 *     `FABRIC_FEATURE_PUBLISHING_SUITE` is only the GLOBAL seed. Globally
 *     enabled (today's dev/staging path) sweeps every organization EXCEPT
 *     one with an explicit `PUBLISHING_SUITE` override set to disabled;
 *     globally disabled restricts the sweep to organizations with an
 *     enabled override instead. Both levels are read directly from the
 *     database on every tick, with no cache, so flipping either takes
 *     effect on the next tick with no redeploy. With the flag off globally
 *     and no organization enabled, the sweep runs and returns an empty
 *     due-list before the project table is ever touched.
 *  2. The per-project DISPATCH activity, added by Codex fix round 2 (§E):
 *     `runPublishingSuggestionDispatch` re-checks the flag for the
 *     project's CURRENT organization, via the same uncached readers as (1)
 *     (`isPublishingSuiteEnabledForOrganizationUncached`,
 *     find-eligible-projects.ts), immediately before it would create a
 *     cycle or start a generation workflow — closing the window where a
 *     project selected by the sweep has its organization disabled, or is
 *     transferred to a disabled organization, before dispatch runs.
 *
 * EXPORTED (unlike most siblings in this file) so this payload — and the
 * already-exists update below — can be tested directly; see
 * `packages/temporal/__tests__/publishing-suggestion/schedule-registration.test.ts`.
 *
 * The already-exists branch is THIS FILE'S one narrow exception to the
 * CREATE-ONLY convention documented above
 * `registerPublishingNotificationReconcileSchedule`: it patches ONLY the
 * `note` field of an already-registered schedule in place, nothing else
 * (cron/action/policies are untouched, and the update is skipped entirely if
 * the note already matches). Registration is create-only everywhere else in
 * this file, and cron/action/policies stay create-only here too — this is not
 * a return to full upsert semantics. The reason is specific to this one
 * schedule: its `note` is operator-visible in the Temporal UI, and the
 * org-scoped-flags fix corrected that note's text after discovering it told a
 * money-losing falsehood — that `FABRIC_FEATURE_PUBLISHING_SUITE` alone
 * gates the sweep. `ScheduleAlreadyRunning` is caught and skipped in every
 * OTHER registration in this file, which means every environment that
 * already had this schedule would otherwise keep displaying the ORIGINAL,
 * uncorrected note forever — the fix would exist in source but never reach a
 * deployed schedule. The update is failure-tolerant: a failed note update is
 * logged and swallowed, never rethrown, so it can never take down schedule
 * registration on worker startup.
 */
export async function registerPublishingSuggestionDispatcherSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: PUBLISHING_SUGGESTION_DISPATCH_SCHEDULE_ID,
			spec: {
				cronExpressions: [PUBLISHING_SUGGESTION_DISPATCH_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: PUBLISHING_SUGGESTION_DISPATCH_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
			},
			policies: { overlap: "SKIP", catchupWindow: "1 hour" },
			state: {
				paused: false,
				note: PUBLISHING_SUGGESTION_DISPATCH_NOTE,
			},
		});
		console.log(
			`[Worker] Schedule "${PUBLISHING_SUGGESTION_DISPATCH_SCHEDULE_ID}" registered (daily at 06:00 UTC)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${PUBLISHING_SUGGESTION_DISPATCH_SCHEDULE_ID}" already exists, skipping create`,
			);
			await refreshPublishingSuggestionDispatchNote(scheduleClient);
		} else {
			throw error;
		}
	}
}

/**
 * Patch the ALREADY-REGISTERED publishing-suggestion-dispatcher schedule's
 * `note` to the current {@link PUBLISHING_SUGGESTION_DISPATCH_NOTE}, so an
 * environment that registered this schedule before the org-scoped-flags fix
 * stops displaying the corrected note's predecessor forever. See the
 * already-exists-branch reasoning on
 * {@link registerPublishingSuggestionDispatcherSchedule} above.
 *
 * `describe()`s first and skips the `update()` call entirely when the note
 * already matches — true on every worker boot after the first one that
 * applies this fix in a given environment, which is the steady state. Without
 * this check, EVERY worker start would re-describe-and-rewrite an
 * already-correct value against the Temporal server, forever, for no reason.
 *
 * Deliberately swallows its own failure: this runs during worker startup, and
 * an operator-facing string being briefly stale is a far smaller problem than
 * the worker failing to start. Logs and returns either way — never rethrows.
 */
async function refreshPublishingSuggestionDispatchNote(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		const handle = scheduleClient.getHandle(
			PUBLISHING_SUGGESTION_DISPATCH_SCHEDULE_ID,
		);
		const current = await handle.describe();
		if (current.state.note === PUBLISHING_SUGGESTION_DISPATCH_NOTE) {
			return;
		}
		await handle.update((previous) => {
			return {
				...previous,
				state: {
					...previous.state,
					note: PUBLISHING_SUGGESTION_DISPATCH_NOTE,
				},
			};
		});
		console.log(
			`[Worker] Schedule "${PUBLISHING_SUGGESTION_DISPATCH_SCHEDULE_ID}" note refreshed`,
		);
	} catch (error) {
		console.error(
			`[Worker] Failed to refresh the note on schedule "${PUBLISHING_SUGGESTION_DISPATCH_SCHEDULE_ID}" — leaving it as-is`,
			error,
		);
	}
}

/**
 * Register the scheduled-report-generation schedule.
 * Runs every 15 minutes to fire report instances whose nextRunAt is due — the
 * dispatcher reconciles/backfills, finds due instances, and starts
 * templateInstanceExecutionWorkflow for each (advancing nextRunAt idempotently).
 */
async function registerScheduledReportSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: SCHEDULED_REPORT_SCHEDULE_ID,
			spec: { cronExpressions: [SCHEDULED_REPORT_CRON_SCHEDULE] },
			action: {
				type: "startWorkflow",
				workflowType: SCHEDULED_REPORT_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
			},
			policies: { overlap: "SKIP", catchupWindow: "1 hour" },
			state: {
				paused: false,
				note: "Every 15 min: fires due scheduled report instances.",
			},
		});
		console.log(
			`[Worker] Schedule "${SCHEDULED_REPORT_SCHEDULE_ID}" registered (every 15 min)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${SCHEDULED_REPORT_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the URL Source Schedules reconciliation schedule.
 *
 * Runs weekly to delete orphaned `url-source-schedule-*` Temporal Schedules:
 *   - Context row no longer exists.
 *   - Context row's `urlRefreshMode` is no longer scheduled (ONCE/LIVE).
 *   - Context row's `urlScheduleId` doesn't match the schedule's id.
 *
 * Guard against schedule drift from delete-context-hook failures and from
 * direct DB writes that bypass `update-url-source`.
 */
async function registerUrlSourceReconcileSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: URL_SOURCE_RECONCILE_SCHEDULE_ID,
			spec: {
				cronExpressions: [URL_SOURCE_RECONCILE_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: URL_SOURCE_RECONCILE_WORKFLOW_NAME,
				taskQueue: URL_SOURCE_RECONCILE_TASK_QUEUE,
				args: [{ dryRun: false }],
			},
			policies: {
				overlap: "SKIP",
				catchupWindow: "1 day",
			},
			state: {
				paused: false,
				note: "Weekly sweep of orphaned per-context URL-source Temporal Schedules. See spec §14.5.",
			},
		});

		console.log(
			`[Worker] Schedule "${URL_SOURCE_RECONCILE_SCHEDULE_ID}" registered (weekly, Sundays 00:30 UTC)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${URL_SOURCE_RECONCILE_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the audit-log-retention schedule.
 *
 * Opt-in: only registered when `FABRIC_AUDIT_LOG_RETENTION_ENABLED === "true"`.
 * Default is OFF so a self-hosted operator does not silently lose audit
 * history; Fabric Cloud sets the flag to true and `FABRIC_AUDIT_LOG_RETENTION_DAYS=365`.
 *
 * Runs daily at 03:00 UTC. Idempotent registration — the stable
 * `AUDIT_LOG_RETENTION_SCHEDULE_ID` ensures restarts don't create
 * duplicates (the `ScheduleAlreadyRunning` catch branch absorbs the
 * collision).
 *
 * See: docs/audit-log/README.md §9.4
 */
async function registerAuditLogRetentionSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	const enabled = process.env.FABRIC_AUDIT_LOG_RETENTION_ENABLED === "true";
	if (!enabled) {
		console.log(
			`[Worker] Schedule "${AUDIT_LOG_RETENTION_SCHEDULE_ID}" NOT registered (FABRIC_AUDIT_LOG_RETENTION_ENABLED is not "true"). Set the env var to opt in.`,
		);
		return;
	}

	try {
		await scheduleClient.create({
			scheduleId: AUDIT_LOG_RETENTION_SCHEDULE_ID,
			spec: {
				cronExpressions: [AUDIT_LOG_RETENTION_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: AUDIT_LOG_RETENTION_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
			},
			policies: {
				// Don't overlap: a slow purge run shouldn't be paralleled
				// by a fresh trigger 24h later.
				overlap: "SKIP",
				catchupWindow: "12 hours",
			},
			state: {
				paused: false,
				note: "Purges audit_log rows older than FABRIC_AUDIT_LOG_RETENTION_DAYS in 5k-row batches with a 1k-batch safety cap. Self-emits one audit.retention.purged row per run.",
			},
		});

		console.log(
			`[Worker] Schedule "${AUDIT_LOG_RETENTION_SCHEDULE_ID}" registered (daily at 03:00 UTC)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${AUDIT_LOG_RETENTION_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the audit-log-seal schedule.
 *
 * Opt-in: only registered when `FABRIC_AUDIT_LOG_SEALING_ENABLED === "true"`.
 * Default is OFF so upgrading operators do not silently gain a new background
 * workflow; a SOC 2 self-hoster turns it on and sets a dedicated
 * `AUDIT_LOG_SIGNING_KEY` (it otherwise falls back to a key derived from
 * `BETTER_AUTH_SECRET`).
 *
 * Runs hourly at :15. Idempotent registration — the stable
 * `AUDIT_LOG_SEAL_SCHEDULE_ID` ensures restarts don't create duplicates (the
 * `ScheduleAlreadyRunning` catch branch absorbs the collision).
 *
 * See: docs/audit-log/README.md §10
 */
async function registerAuditLogSealSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	const enabled = process.env.FABRIC_AUDIT_LOG_SEALING_ENABLED === "true";
	if (!enabled) {
		console.log(
			`[Worker] Schedule "${AUDIT_LOG_SEAL_SCHEDULE_ID}" NOT registered (FABRIC_AUDIT_LOG_SEALING_ENABLED is not "true"). Set the env var to opt in.`,
		);
		return;
	}

	try {
		await scheduleClient.create({
			scheduleId: AUDIT_LOG_SEAL_SCHEDULE_ID,
			spec: {
				cronExpressions: [AUDIT_LOG_SEAL_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: AUDIT_LOG_SEAL_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
			},
			policies: {
				// Don't overlap: the genesis run can stream all history; a fresh
				// trigger must not parallel an in-progress seal (the sequence
				// unique constraint would reject it anyway).
				overlap: "SKIP",
				catchupWindow: "2 hours",
			},
			state: {
				paused: false,
				note: "Advances the audit_log tamper-evidence seal chain hourly: one chained, HMAC-signed seal over the immutable content of each window. Verify with `pnpm --filter @repo/database verify:audit-seals`.",
			},
		});

		console.log(
			`[Worker] Schedule "${AUDIT_LOG_SEAL_SCHEDULE_ID}" registered (hourly at :15)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${AUDIT_LOG_SEAL_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the audit-log-export schedule.
 *
 * Opt-in: only registered when `FABRIC_AUDIT_LOG_EXPORT_ENABLED === "true"`
 * (mirrors the sealing gate exactly). Default is OFF so upgrading operators
 * do not silently gain a new background workflow; a SOC 2 deployment turns
 * it on and configures `FABRIC_AUDIT_LOG_EXPORT_DCE_ENDPOINT`,
 * `FABRIC_AUDIT_LOG_EXPORT_DCR_ID`, and
 * `FABRIC_AUDIT_LOG_EXPORT_STREAM_NAME` for the Log Analytics ingestion
 * target (without them the activity reports `not_configured` and advances
 * no marker).
 *
 * Runs every 15 minutes. Idempotent registration — the stable
 * `AUDIT_LOG_EXPORT_SCHEDULE_ID` ensures restarts don't create duplicates
 * (the `ScheduleAlreadyRunning` catch branch absorbs the collision).
 */
async function registerAuditLogExportSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	const enabled = process.env.FABRIC_AUDIT_LOG_EXPORT_ENABLED === "true";
	if (!enabled) {
		console.log(
			`[Worker] Schedule "${AUDIT_LOG_EXPORT_SCHEDULE_ID}" NOT registered (FABRIC_AUDIT_LOG_EXPORT_ENABLED is not "true"). Set the env var to opt in.`,
		);
		return;
	}

	try {
		await scheduleClient.create({
			scheduleId: AUDIT_LOG_EXPORT_SCHEDULE_ID,
			spec: {
				cronExpressions: [AUDIT_LOG_EXPORT_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: AUDIT_LOG_EXPORT_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
			},
			policies: {
				// Don't overlap: a fresh trigger must not parallel an in-progress
				// export of the same sealed window (the marker's unique
				// sealSequence would reject the second write anyway).
				overlap: "SKIP",
				// One tick, not a backlog: each run exports the oldest pending
				// sealed window, so replaying missed ticks would redo work the
				// current tick already covers.
				catchupWindow: "15 minutes",
			},
			state: {
				paused: false,
				note: "Streams the oldest unexported sealed audit-log window to Azure Log Analytics every 15 minutes (at-least-once, marker written only after all batches accepted; heartbeat when caught up). Requires FABRIC_AUDIT_LOG_EXPORT_DCE_ENDPOINT / FABRIC_AUDIT_LOG_EXPORT_DCR_ID / FABRIC_AUDIT_LOG_EXPORT_STREAM_NAME.",
			},
		});

		console.log(
			`[Worker] Schedule "${AUDIT_LOG_EXPORT_SCHEDULE_ID}" registered (every 15 minutes)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${AUDIT_LOG_EXPORT_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the request-span-retention schedule.
 *
 * Registered BY DEFAULT — request spans are ephemeral debug data (persisted
 * only on request failure) with a documented 7-day TTL, so purging them is the
 * expected steady state (SOC 2 C1.2). Set
 * `FABRIC_REQUEST_SPAN_RETENTION_ENABLED=false` to opt out. Runs daily at 04:45
 * UTC. Idempotent via the stable schedule id.
 */
/**
 * Register the daily conversation / agent-history retention purge.
 *
 * OPT-IN (mirrors audit-log retention, not request-span retention): this
 * destroys conversation and agent history, and C1.2's "agreed retention
 * schedule" is a business commitment. Registering by default with an
 * engineering-chosen number would start deleting customer data on a schedule
 * nobody agreed to. The activity has a second, independent gate
 * (FABRIC_CONVERSATION_RETENTION_DAYS), so even a registered schedule no-ops
 * until a period is chosen.
 */
async function registerConversationRetentionSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	const enabled =
		process.env.FABRIC_CONVERSATION_RETENTION_ENABLED === "true";
	if (!enabled) {
		console.log(
			`[Worker] Schedule "${CONVERSATION_RETENTION_SCHEDULE_ID}" NOT registered (FABRIC_CONVERSATION_RETENTION_ENABLED is not "true"). Set the env var to opt in.`,
		);
		return;
	}

	try {
		await scheduleClient.create({
			scheduleId: CONVERSATION_RETENTION_SCHEDULE_ID,
			spec: {
				cronExpressions: [CONVERSATION_RETENTION_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: CONVERSATION_RETENTION_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
			},
			policies: {
				// Don't overlap: a slow purge run shouldn't be paralleled by a
				// fresh trigger 24h later.
				overlap: "SKIP",
				catchupWindow: "12 hours",
			},
			state: {
				paused: false,
				note: "Purges ai_chat + agent_conversation rows whose updatedAt is older than FABRIC_CONVERSATION_RETENTION_DAYS, in 5k-row batches with a 1k-batch safety cap per table. Never purges pinned rows. No-ops unless the retention period is set.",
			},
		});

		console.log(
			`[Worker] Schedule "${CONVERSATION_RETENTION_SCHEDULE_ID}" registered (daily at 05:15 UTC)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${CONVERSATION_RETENTION_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

async function registerRequestSpanRetentionSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	if (process.env.FABRIC_REQUEST_SPAN_RETENTION_ENABLED === "false") {
		console.log(
			`[Worker] Schedule "${REQUEST_SPAN_RETENTION_SCHEDULE_ID}" NOT registered (FABRIC_REQUEST_SPAN_RETENTION_ENABLED === "false").`,
		);
		return;
	}

	try {
		await scheduleClient.create({
			scheduleId: REQUEST_SPAN_RETENTION_SCHEDULE_ID,
			spec: {
				cronExpressions: [REQUEST_SPAN_RETENTION_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: REQUEST_SPAN_RETENTION_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
			},
			policies: {
				overlap: "SKIP",
				catchupWindow: "12 hours",
			},
			state: {
				paused: false,
				note: "Purges request_span rows older than FABRIC_REQUEST_SPAN_RETENTION_DAYS (default 7) in 5k-row batches with a 1k-batch safety cap.",
			},
		});

		console.log(
			`[Worker] Schedule "${REQUEST_SPAN_RETENTION_SCHEDULE_ID}" registered (daily at 04:45 UTC)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${REQUEST_SPAN_RETENTION_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the attachment-temp-orphan-sweep schedule.
 *
 * Always registered (feature is GA). Idempotent via the stable schedule id.
 */
async function registerAttachmentTempOrphanSweepSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: ATTACHMENT_TEMP_ORPHAN_SWEEP_SCHEDULE_ID,
			spec: {
				cronExpressions: [ATTACHMENT_TEMP_ORPHAN_SWEEP_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: ATTACHMENT_TEMP_ORPHAN_SWEEP_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
			},
			policies: {
				overlap: "SKIP",
				catchupWindow: "1 hour",
			},
			state: {
				paused: false,
				note: "Reclaims abandoned story-attachments-tmp/ objects older than FABRIC_ATTACHMENT_TEMP_ORPHAN_MAX_AGE_HOURS (default 24) + 1h margin. Skips temps whose final-key row exists but final object is missing (recovery bytes).",
			},
		});

		console.log(
			`[Worker] Schedule "${ATTACHMENT_TEMP_ORPHAN_SWEEP_SCHEDULE_ID}" registered (daily at 03:15 UTC)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${ATTACHMENT_TEMP_ORPHAN_SWEEP_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the chatgpt-plan-source-sweep schedule (Fizzy #3038).
 *
 * Always registered. Idempotent via the stable schedule id, and create-only
 * like every sibling here: a changed payload does not reach an environment
 * that already has the schedule.
 */
export async function registerChatGptPlanSourceSweepSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: CHATGPT_PLAN_SOURCE_SWEEP_SCHEDULE_ID,
			spec: {
				cronExpressions: [CHATGPT_PLAN_SOURCE_SWEEP_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: CHATGPT_PLAN_SOURCE_SWEEP_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
				workflowExecutionTimeout:
					CHATGPT_PLAN_SOURCE_SWEEP_EXECUTION_TIMEOUT_MS,
			},
			policies: {
				overlap: "SKIP",
				// One tick, not a backlog: every run reads its candidates fresh.
				catchupWindow: "1 hour",
			},
			state: {
				paused: false,
				note: "Deletes ChatGPT plan breaker, served-model, budget-observation and window-accuracy rows whose source is gone (the member's sign-in or the shared account was deleted), each source re-checked under its own lock. Walks every candidate in pages of 50, moving past a source that fails; a run with failures fails.",
			},
		});

		console.log(
			`[Worker] Schedule "${CHATGPT_PLAN_SOURCE_SWEEP_SCHEDULE_ID}" registered (daily at 05:45 UTC)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${CHATGPT_PLAN_SOURCE_SWEEP_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the attachment-final-orphan-sweep schedule.
 *
 * Always registered (feature is GA). Idempotent via the stable schedule id.
 */
async function registerAttachmentFinalOrphanSweepSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: ATTACHMENT_FINAL_ORPHAN_SWEEP_SCHEDULE_ID,
			spec: {
				cronExpressions: [ATTACHMENT_FINAL_ORPHAN_SWEEP_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: ATTACHMENT_FINAL_ORPHAN_SWEEP_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
			},
			policies: {
				overlap: "SKIP",
				catchupWindow: "1 hour",
			},
			state: {
				paused: false,
				note: "Reclaims orphaned story-attachments/ final objects (no owning StoryAttachment row) older than FABRIC_ATTACHMENT_FINAL_ORPHAN_MAX_AGE_HOURS (default 24) + 1h margin. Budget counts successful deletes; maximumAttempts 1.",
			},
		});

		console.log(
			`[Worker] Schedule "${ATTACHMENT_FINAL_ORPHAN_SWEEP_SCHEDULE_ID}" registered (daily at 03:45 UTC)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${ATTACHMENT_FINAL_ORPHAN_SWEEP_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the attachment-retention-purge schedule (#1702 Part 5).
 *
 * Always registered (feature is GA). Idempotent via the stable schedule id.
 */
/**
 * Registered unconditionally, even though QA sits behind
 * `FABRIC_FEATURE_TEST_CASES`: the gate lives in the find-and-delete activity,
 * not here, so flipping the flag on takes effect on the next tick with no
 * redeploy. With the flag off the sweep runs and examines nothing.
 */
async function registerQaEvidenceRetentionSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: QA_EVIDENCE_RETENTION_SCHEDULE_ID,
			spec: {
				cronExpressions: [QA_EVIDENCE_RETENTION_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: QA_EVIDENCE_RETENTION_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
			},
			policies: {
				overlap: "SKIP",
				catchupWindow: "1 hour",
			},
			state: {
				paused: false,
				note: "Deletes QA run screenshots older than their project's evidenceRetentionDays (default 90; 0 keeps them indefinitely), object-first then ledger row. Budget counts confirmed object deletes; maximumAttempts 1.",
			},
		});

		console.log(
			`[Worker] Schedule "${QA_EVIDENCE_RETENTION_SCHEDULE_ID}" registered (daily at 04:45 UTC)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${QA_EVIDENCE_RETENTION_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

async function registerAttachmentRetentionPurgeSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: ATTACHMENT_RETENTION_PURGE_SCHEDULE_ID,
			spec: {
				cronExpressions: [ATTACHMENT_RETENTION_PURGE_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: ATTACHMENT_RETENTION_PURGE_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
			},
			policies: {
				overlap: "SKIP",
				catchupWindow: "1 hour",
			},
			state: {
				paused: false,
				note: "Purges StoryAttachment rows whose retention window has elapsed since they were hidden, plus their R2 objects (object-first). The window resolves per tenant: project setting, else organization setting, else the server default. Budget counts successful object deletes; maximumAttempts 1.",
			},
		});

		console.log(
			`[Worker] Schedule "${ATTACHMENT_RETENTION_PURGE_SCHEDULE_ID}" registered (daily at 04:15 UTC)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${ATTACHMENT_RETENTION_PURGE_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the pm-sync-log-retention schedule.
 *
 * Opt-in: only registered when `FABRIC_PM_SYNC_LOG_RETENTION_ENABLED === "true"`.
 * Default is OFF so an operator does not silently lose PM sync history.
 *
 * Runs daily at 04:00 UTC (one hour after audit-log retention to avoid
 * overlapping batched purges on the `fabric-worker` queue). Idempotent
 * registration — the stable `PM_SYNC_LOG_RETENTION_SCHEDULE_ID` ensures
 * restarts don't create duplicates (the `ScheduleAlreadyRunning` catch
 * branch absorbs the collision).
 */
async function registerPmSyncLogRetentionSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	const enabled = process.env.FABRIC_PM_SYNC_LOG_RETENTION_ENABLED === "true";
	if (!enabled) {
		console.log(
			`[Worker] Schedule "${PM_SYNC_LOG_RETENTION_SCHEDULE_ID}" NOT registered (FABRIC_PM_SYNC_LOG_RETENTION_ENABLED is not "true"). Set the env var to opt in.`,
		);
		return;
	}

	try {
		await scheduleClient.create({
			scheduleId: PM_SYNC_LOG_RETENTION_SCHEDULE_ID,
			spec: {
				cronExpressions: [PM_SYNC_LOG_RETENTION_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: PM_SYNC_LOG_RETENTION_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
			},
			policies: {
				// Don't overlap: a slow purge run shouldn't be paralleled
				// by a fresh trigger 24h later.
				overlap: "SKIP",
				catchupWindow: "12 hours",
			},
			state: {
				paused: false,
				note: "Purges pm_sync_log rows older than FABRIC_PM_SYNC_LOG_RETENTION_DAYS in 5k-row batches with a 1k-batch safety cap. Emits one structured pm_sync_log.retention.purged log line per run.",
			},
		});

		console.log(
			`[Worker] Schedule "${PM_SYNC_LOG_RETENTION_SCHEDULE_ID}" registered (daily at 04:00 UTC)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${PM_SYNC_LOG_RETENTION_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the workflow-builder schedule reconciler.
 *
 * Deletes schedules whose workflow was deleted, unpublished, or switched away
 * from a Schedule trigger. Conservative by design: anything it cannot
 * positively identify as an orphan is left alone, because a false positive
 * deletes a live schedule.
 */
async function registerWorkflowBuilderReconcileSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: WORKFLOW_BUILDER_RECONCILE_SCHEDULE_ID,
			spec: {
				cronExpressions: [WORKFLOW_BUILDER_RECONCILE_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: WORKFLOW_BUILDER_RECONCILE_WORKFLOW_NAME,
				taskQueue: WORKFLOW_BUILDER_RECONCILE_TASK_QUEUE,
				args: [{ dryRun: false }],
			},
			policies: {
				overlap: "SKIP",
				catchupWindow: "12 hours",
			},
			state: {
				paused: false,
				note: "Weekly sweep for orphaned workflow-builder schedules (workflow deleted, unpublished, or no longer schedule-triggered).",
			},
		});

		console.log(
			`[Worker] Schedule "${WORKFLOW_BUILDER_RECONCILE_SCHEDULE_ID}" registered (weekly, Sunday 01:15 UTC, workflow-builder queue)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${WORKFLOW_BUILDER_RECONCILE_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the draft-project-cleanup schedule.
 *
 * Daily at 03:00 UTC. Sweeps DRAFT `Project` rows abandoned past the
 * 14-day cutoff: cancels every in-flight URL crawl on the DRAFT, then
 * soft-deletes the DRAFT so the existing 7-day retention cron eventually
 * reaps it.
 *
 * Idempotent registration via the `ScheduleAlreadyRunning` catch — safe
 * to call on every worker boot. Runs on the `project-documents` task
 * queue (matches the wizard-cleanup pattern) so the same worker pool
 * that hosts the URL crawl workflows also services the cancellation
 * calls.
 *
 * The 03:00 UTC slot is shared with `audit-log-retention` but they run
 * on different task queues (`fabric-worker` vs `project-documents`) so
 * there's no contention.
 */
async function registerDraftProjectCleanupSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: DRAFT_PROJECT_CLEANUP_SCHEDULE_ID,
			spec: {
				cronExpressions: [DRAFT_PROJECT_CLEANUP_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: DRAFT_PROJECT_CLEANUP_WORKFLOW_NAME,
				taskQueue: DRAFT_PROJECT_CLEANUP_TASK_QUEUE,
				args: [{ cutoffDays: 14, batchSize: 50 }],
			},
			policies: {
				// Don't overlap: yesterday's sweep should drain before
				// today's fire. Drift past 24h is covered by the
				// catchupWindow.
				overlap: "SKIP",
				catchupWindow: "12 hours",
			},
			state: {
				paused: false,
				note: "Sweeps abandoned wizard DRAFTs (>14 days idle), cancels in-flight URL crawls per DRAFT, then soft-deletes. See spec §6.3.",
			},
		});

		console.log(
			`[Worker] Schedule "${DRAFT_PROJECT_CLEANUP_SCHEDULE_ID}" registered (daily at 03:00 UTC, project-documents queue)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${DRAFT_PROJECT_CLEANUP_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the weave-execution-watchdog schedule.
 *
 * Runs every 5 minutes on the `fabric-worker` queue. Finds Weave
 * (`WeaveExecution`) and CodingRun (`CodingRun`) rows that are still
 * non-terminal but whose `startedAt` is older than
 * `WEAVE_MAX_RUN_MINUTES` (default 120). For each: signals cancel,
 * falls through to terminate when the signal goes unacknowledged,
 * calls the provider cleanup directly, marks the row
 * `TERMINATED_STALE`, and writes a `weave.session.terminated_stale`
 * audit-log entry.
 *
 * Idempotent registration via the `ScheduleAlreadyRunning` catch.
 */
async function registerWeaveExecutionWatchdogSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: WEAVE_WATCHDOG_SCHEDULE_ID,
			spec: {
				cronExpressions: [WEAVE_WATCHDOG_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: WEAVE_WATCHDOG_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [{}],
			},
			policies: {
				overlap: "SKIP",
				catchupWindow: "10 minutes",
			},
			state: {
				paused: false,
				note: "Detects and kills Weave/CodingRun rows non-terminal for longer than WEAVE_MAX_RUN_MINUTES (default 120). Writes a weave.session.terminated_stale audit-log entry per kill.",
			},
		});

		console.log(
			`[Worker] Schedule "${WEAVE_WATCHDOG_SCHEDULE_ID}" registered (every 5 minutes)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${WEAVE_WATCHDOG_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the backlog-apply-watchdog schedule.
 *
 * Runs every 5 minutes on the `fabric-worker` queue. Finds
 * stale dispatched PENDING and claimed APPROVED/APPLYING proposals, including
 * claims that did not reach dispatch. Uses FABRIC_BACKLOG_APPLY_STALE_MINUTES
 * (default 15). Attempts to terminate each leaked workflow, then moves rows
 * still matching the atomic stale guard to FAILED (errorClass "TimedOut"),
 * finalizes session history, and records backlog.proposal.timed_out.
 *
 * Idempotent registration via the `ScheduleAlreadyRunning` catch.
 */
async function registerBacklogApplyWatchdogSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: BACKLOG_APPLY_WATCHDOG_SCHEDULE_ID,
			spec: {
				cronExpressions: [BACKLOG_APPLY_WATCHDOG_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: BACKLOG_APPLY_WATCHDOG_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [{}],
			},
			policies: {
				overlap: "SKIP",
				catchupWindow: "10 minutes",
			},
			state: {
				paused: false,
				note: "Recovers stale dispatched PENDING and claimed APPROVED/APPLYING proposals after FABRIC_BACKLOG_APPLY_STALE_MINUTES without progress (default 15). Writes a backlog.proposal.timed_out audit entry per recovery.",
			},
		});

		console.log(
			`[Worker] Schedule "${BACKLOG_APPLY_WATCHDOG_SCHEDULE_ID}" registered (every 5 minutes)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${BACKLOG_APPLY_WATCHDOG_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the document-generation-watchdog schedule.
 *
 * Runs every 10 minutes on the `fabric-worker` queue. Finds `ProjectDocument`
 * rows still GENERATING whose generation was dispatched longer ago than
 * `FABRIC_DOCUMENT_GENERATION_STALE_MINUTES` (default 30), asks Temporal whether
 * anything is still running under each row's workflow id, and flips only the
 * ones it can confirm are not — every uncertainty reads as live and is retried
 * next tick. The write is scoped to the scanned attempt, so a row re-dispatched
 * in between is left alone.
 *
 * Idempotent registration via the `ScheduleAlreadyRunning` catch.
 */
async function registerDocumentGenerationWatchdogSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: DOCUMENT_GENERATION_WATCHDOG_SCHEDULE_ID,
			spec: {
				cronExpressions: [DOCUMENT_GENERATION_WATCHDOG_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: DOCUMENT_GENERATION_WATCHDOG_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [{}],
			},
			policies: {
				overlap: "SKIP",
				catchupWindow: "10 minutes",
			},
			state: {
				paused: false,
				note: "Fails ProjectDocument rows left GENERATING by a dispatch whose workflow never started (older than FABRIC_DOCUMENT_GENERATION_STALE_MINUTES, default 30). Skips any row Temporal still reports as running.",
			},
		});

		console.log(
			`[Worker] Schedule "${DOCUMENT_GENERATION_WATCHDOG_SCHEDULE_ID}" registered (every 10 minutes)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${DOCUMENT_GENERATION_WATCHDOG_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the hourly MCP OAuth-state / client-session cleanup schedule.
 *
 * Deletes expired `MCPOAuthState` and `MCPClientSession` rows. Both are
 * `deleteMany` on `expiresAt < now`, so a rerun, a skipped tick or a missed
 * tick loses nothing: `overlap: "SKIP"` and a one-interval catchup window are
 * safe.
 *
 * Idempotent registration via the `ScheduleAlreadyRunning` catch.
 */
export async function registerMcpOAuthStateCleanupSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: MCP_OAUTH_STATE_CLEANUP_SCHEDULE_ID,
			spec: {
				cronExpressions: [MCP_OAUTH_STATE_CLEANUP_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: MCP_OAUTH_STATE_CLEANUP_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
			},
			policies: {
				overlap: "SKIP",
				catchupWindow: "1 hour",
			},
			state: {
				paused: false,
				note: "Deletes expired MCP OAuth state rows and expired MCP client session rows. Idempotent: each run deletes whatever has passed its expiry.",
			},
		});

		console.log(
			`[Worker] Schedule "${MCP_OAUTH_STATE_CLEANUP_SCHEDULE_ID}" registered (hourly)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${MCP_OAUTH_STATE_CLEANUP_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the Proposal export cleanup schedule (Fizzy #2946).
 *
 * Deletes exported PDF and Word files older than their retention window.
 * Every run lists the whole `proposal-exports/` prefix and deletes by age, so
 * a skipped or missed tick loses nothing: `overlap: "SKIP"` and a one-hour
 * catchup window are safe.
 *
 * Idempotent registration via the `ScheduleAlreadyRunning` catch.
 */
export async function registerProposalExportCleanupSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: PROPOSAL_EXPORT_CLEANUP_SCHEDULE_ID,
			spec: {
				cronExpressions: [PROPOSAL_EXPORT_CLEANUP_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: PROPOSAL_EXPORT_CLEANUP_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
			},
			policies: {
				overlap: "SKIP",
				catchupWindow: "1 hour",
			},
			state: {
				paused: false,
				note: "Deletes exported Proposal PDF and Word files older than their retention window. Idempotent: each run deletes whatever has aged out.",
			},
		});

		console.log(
			`[Worker] Schedule "${PROPOSAL_EXPORT_CLEANUP_SCHEDULE_ID}" registered (daily at 06:15 UTC)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${PROPOSAL_EXPORT_CLEANUP_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the stuck PM-sync watchdog schedule.
 *
 * Runs every 5 minutes on the `fabric-worker` queue. Finds story, bug and test
 * case rows left PENDING longer than 10 minutes since their last attempt.
 * Story-family rows whose workflow id is not running are re-enqueued as the
 * project owner; any row whose sync began more than 60 minutes ago is stamped
 * FAILED (`pending_timeout`). Every write is scoped to the attempt the scan
 * saw.
 *
 * `overlap: "SKIP"` is safe: a run is a capped batch of short activities, and
 * each tick re-reads the rows, so a skipped or missed tick loses nothing. The
 * catchup window is one interval's worth for the same reason.
 *
 * Idempotent registration via the `ScheduleAlreadyRunning` catch.
 */
export async function registerPmSyncStuckWatchdogSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: PM_SYNC_STUCK_WATCHDOG_SCHEDULE_ID,
			spec: {
				cronExpressions: [PM_SYNC_STUCK_WATCHDOG_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: PM_SYNC_STUCK_WATCHDOG_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [{}],
			},
			policies: {
				overlap: "SKIP",
				catchupWindow: "10 minutes",
			},
			state: {
				paused: false,
				note: "Retries story and bug PM-sync rows left PENDING over 10 minutes whose workflow is not running, and fails any PENDING story, bug or test case (pending_timeout) 60 minutes after its sync began.",
			},
		});

		console.log(
			`[Worker] Schedule "${PM_SYNC_STUCK_WATCHDOG_SCHEDULE_ID}" registered (every 5 minutes)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${PM_SYNC_STUCK_WATCHDOG_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the background-job-retention schedule (Job Hub).
 *
 * Registered unconditionally — unlike the opt-in audit-log purge, these rows
 * are ephemeral progress telemetry and the panel already hides anything past
 * the retention window.
 */
async function registerMeetingArchiveRetentionSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: MEETING_ARCHIVE_RETENTION_SCHEDULE_ID,
			spec: {
				cronExpressions: [MEETING_ARCHIVE_RETENTION_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: MEETING_ARCHIVE_RETENTION_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
			},
			policies: {
				// A slow purge should not be paralleled by the next day's run.
				overlap: "SKIP",
				catchupWindow: "12 hours",
			},
			state: {
				paused: false,
				note: "Deletes deleted_meeting_archive rows past their scheduledPurgeAt, in batches. The 7-day window is stamped per row at deletion time, not read from config, so a row's fate cannot be changed retroactively (Fizzy #2355).",
			},
		});
		console.log(
			`[Worker] Schedule "${MEETING_ARCHIVE_RETENTION_SCHEDULE_ID}" registered (daily at 05:30 UTC)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${MEETING_ARCHIVE_RETENTION_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

async function registerBackgroundJobRetentionSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: BACKGROUND_JOB_RETENTION_SCHEDULE_ID,
			spec: {
				cronExpressions: [BACKGROUND_JOB_RETENTION_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: BACKGROUND_JOB_RETENTION_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
			},
			policies: {
				// A slow purge shouldn't be paralleled by the next day's run.
				overlap: "SKIP",
				catchupWindow: "12 hours",
			},
			state: {
				paused: false,
				note: "Deletes background_job rows older than FABRIC_JOB_RETENTION_DAYS (default 7) in 5k-row batches with a safety cap. Keeps the Job Hub table bounded.",
			},
		});

		console.log(
			`[Worker] Schedule "${BACKGROUND_JOB_RETENTION_SCHEDULE_ID}" registered (daily at 05:00 UTC)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${BACKGROUND_JOB_RETENTION_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/**
 * Register the background-job-watchdog schedule (Job Hub).
 *
 * Bounds how long a crashed run can sit in the panel as "Running": the closing
 * write lives in an activity that never got to run, so nothing else will ever
 * finish those rows.
 */
async function registerBackgroundJobWatchdogSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: BACKGROUND_JOB_WATCHDOG_SCHEDULE_ID,
			spec: {
				cronExpressions: [BACKGROUND_JOB_WATCHDOG_CRON_SCHEDULE],
			},
			action: {
				type: "startWorkflow",
				workflowType: BACKGROUND_JOB_WATCHDOG_WORKFLOW_NAME,
				taskQueue: TASK_QUEUE,
				args: [],
			},
			policies: {
				overlap: "SKIP",
				catchupWindow: "10 minutes",
			},
			state: {
				paused: false,
				note: "Fails background_job rows whose heartbeat is older than FABRIC_JOB_STALE_MINUTES (default 45), so a dead worker's job stops showing as Running.",
			},
		});

		console.log(
			`[Worker] Schedule "${BACKGROUND_JOB_WATCHDOG_SCHEDULE_ID}" registered (every 5 minutes)`,
		);
	} catch (error) {
		if (error instanceof ScheduleAlreadyRunning) {
			console.log(
				`[Worker] Schedule "${BACKGROUND_JOB_WATCHDOG_SCHEDULE_ID}" already exists, skipping`,
			);
		} else {
			throw error;
		}
	}
}

/** Saved evaluation rows are the durable start-outbox and cleanup receipts. */
export async function registerContextQualityRecoverySchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: "context-quality-recovery",
			spec: { intervals: [{ every: "1 minute" }] },
			action: {
				type: "startWorkflow",
				workflowType: "contextQualityRecoveryWorkflow",
				taskQueue: TASK_QUEUE,
				args: [],
			},
			policies: { overlap: "SKIP", catchupWindow: "1 minute" },
			state: {
				paused: false,
				note: "Recover existing context evaluation admissions and remove expired snapshots; preserve unresolved cleanup receipts.",
			},
		});
	} catch (error) {
		if (!(error instanceof ScheduleAlreadyRunning)) throw error;
	}
}
