/**
 * Audit Log Export Workflow
 *
 * Scheduled every 15 minutes (see `packages/temporal/src/schedules.ts`).
 * Streams the oldest unexported sealed audit-log window to Azure Log
 * Analytics by delegating to `exportAuditLogActivity`. The workflow body
 * has zero side effects — no env reads, no `Date.now()`, no Prisma calls,
 * no fetch — so replay stays deterministic. Every non-deterministic action
 * (clock, env, DB, token, HTTP) happens inside the activity.
 *
 * Replay validation: per CLAUDE.md, any change under
 * `packages/temporal/src/workflows/**` triggers CI replay validation
 * (`.github/workflows/temporal-replay-validation.yml`) on PRs. This is a
 * NEW workflow with no recorded histories, so there is nothing to replay
 * against yet; the first real histories become the replay corpus.
 *
 * Registration: the `audit-log-export` schedule is registered on worker
 * startup only when `FABRIC_AUDIT_LOG_EXPORT_ENABLED === "true"` (mirrors
 * the sealing gate). The schedule id is stable so re-registration is
 * idempotent (ScheduleAlreadyRunning catch).
 *
 * See: docs/audit-log/architecture.md (audit export to Log Analytics)
 */

import { proxyActivities } from "@temporalio/workflow";
import type * as activities from "../activities/audit-log-export";
import type { AuditExportRunResult } from "../activities/audit-log-export";

const { exportAuditLogActivity } = proxyActivities<typeof activities>({
	// The genesis seal can cover all history; batches stream and POST
	// sequentially with a heartbeat per batch, so 30 minutes start-to-close
	// under a 2-minute heartbeat timeout bounds a single attempt while
	// letting a long backfill make progress.
	startToCloseTimeout: "30 minutes",
	heartbeatTimeout: "2 minutes",
	retry: {
		// Idempotent by construction: no marker is written until every batch
		// was accepted, and a retry re-sends the same window with the same
		// AuditIds. A few attempts is enough; the next scheduled run (15 min)
		// continues regardless.
		initialInterval: "30 seconds",
		maximumInterval: "5 minutes",
		backoffCoefficient: 2,
		maximumAttempts: 3,
	},
});

/**
 * Audit Log Export workflow. Deterministic outer: one activity call.
 */
export async function auditLogExportWorkflow(): Promise<AuditExportRunResult> {
	return await exportAuditLogActivity();
}
