/**
 * PM State Poll — Project Child Workflow
 *
 * Polls PM tool work item states for a single project and reconciles
 * terminal state changes into PendingPmStateChange entries.
 */

import {
	log,
	patched,
	proxyActivities,
	workflowInfo,
} from "@temporalio/workflow";
import type {
	fetchAdoWorkItemStates as FetchAdoWorkItemStatesFn,
	reconcileAdoStates as ReconcileAdoStatesFn,
	reconcileMissingTickets as ReconcileMissingTicketsFn,
	reportPmScanJobClosed as ReportPmScanJobClosedFn,
	reportPmScanJobOpened as ReportPmScanJobOpenedFn,
	updateProjectPollTimestamp as UpdateProjectPollTimestampFn,
} from "../activities/pm-integration/pm-state-poll";
import { redactDatabaseErrorText } from "../activities/pm-integration/pm-sync-user-error";
import { unwrapPmSyncError } from "./pm-sync-error-unwrap";

// =============================================================================
// Types
// =============================================================================

export interface AdoStatePollProjectInput {
	projectId: string;
	mcpConfigId: string | null;
	mcpServerId?: string;
	sourceKind?: "mcp" | "rest-gitlab" | "rest-github";
	pmTool?: string | null;
	containerId: string;
	containerName: string | null;
	lastAdoStatePollAt: Date | null;
	userId: string;
	organizationId?: string;
	/** Optional for compatibility with child-workflow inputs recorded before #289. */
	projectManagementAdditionalContext?: unknown;
}

export interface AdoStatePollProjectOutput {
	projectId: string;
	success: boolean;
	itemsChecked?: number;
	pendingChangesCreated?: number;
	storiesAutoHidden?: number;
	error?: string;
}

// =============================================================================
// Activity Proxies
// =============================================================================

const { fetchAdoWorkItemStates } = proxyActivities<{
	fetchAdoWorkItemStates: typeof FetchAdoWorkItemStatesFn;
}>({
	startToCloseTimeout: "5 minutes",
	// Server-side liveness backstop (#1741). Root cause of the frozen poll was
	// NOT starvation but an oversized activity return: the fetch used to pack
	// title+description for every linked card, exceeding Temporal's 4 MB gRPC
	// limit so RespondActivityTaskCompleted was rejected and reconcile never
	// ran. That is fixed by the slim verdict (title/description no longer cross
	// the boundary). heartbeatTimeout is kept as a general backstop: the
	// activity heartbeats every 10s during each MCP call AND is throttled
	// through the post-fetch content-drift loop (every 20 items), so 60s
	// cannot false-positive on a healthy-but-slow poll or a large drift backlog.
	heartbeatTimeout: "60 seconds",
	retry: {
		initialInterval: "5s",
		maximumInterval: "60s",
		backoffCoefficient: 2,
		maximumAttempts: 3,
	},
});

const { reconcileAdoStates } = proxyActivities<{
	reconcileAdoStates: typeof ReconcileAdoStatesFn;
}>({
	// 3m (was 1m): the first successful poll after the payload-size freeze
	// applies the whole backed-up terminal backlog in one call (#1741 DEC-5).
	startToCloseTimeout: "3 minutes",
	retry: {
		initialInterval: "2s",
		backoffCoefficient: 2,
		maximumAttempts: 3,
	},
});

const { reconcileMissingTickets } = proxyActivities<{
	reconcileMissingTickets: typeof ReconcileMissingTicketsFn;
}>({
	startToCloseTimeout: "1 minute",
	retry: {
		initialInterval: "2s",
		backoffCoefficient: 2,
		maximumAttempts: 3,
	},
});

const { updateProjectPollTimestamp } = proxyActivities<{
	updateProjectPollTimestamp: typeof UpdateProjectPollTimestampFn;
}>({
	startToCloseTimeout: "10 seconds",
	retry: {
		initialInterval: "1s",
		backoffCoefficient: 2,
		maximumAttempts: 5,
	},
});

/**
 * Bookkeeping only, so it retries little and never fails the poll: the row it
 * writes exists to let the generation queue see this scan, and a scan that
 * cannot announce itself is still worth running.
 */
const { reportPmScanJobOpened, reportPmScanJobClosed } = proxyActivities<{
	reportPmScanJobOpened: typeof ReportPmScanJobOpenedFn;
	reportPmScanJobClosed: typeof ReportPmScanJobClosedFn;
}>({
	startToCloseTimeout: "10 seconds",
	retry: {
		initialInterval: "1s",
		backoffCoefficient: 2,
		maximumAttempts: 2,
	},
});

// =============================================================================
// Workflow
// =============================================================================

export async function adoStatePollProjectWorkflow(
	input: AdoStatePollProjectInput,
): Promise<AdoStatePollProjectOutput> {
	const { projectId } = input;

	// Fizzy #2199 FR29 — announce the scan so document generation can wait for
	// it. Gated: every call below adds a command to the history, and a poll
	// recorded before this shipped has to replay with all of them absent. The
	// flag is read once and reused on the closing paths rather than calling
	// `patched()` again there, so open and close can never land on opposite
	// sides of the gate.
	const scanVisibleToQueue = patched("pm-scan-generation-gating-2026-09-09");
	if (scanVisibleToQueue) {
		await reportPmScanJobOpened({
			projectId,
			userId: input.userId,
			organizationId: input.organizationId,
			containerName: input.containerName,
		});
	}

	try {
		log.info("Starting ADO state poll for project", { projectId });

		const fetched = await fetchAdoWorkItemStates({
			projectId: input.projectId,
			mcpConfigId: input.mcpConfigId,
			mcpServerId: input.mcpServerId,
			sourceKind: input.sourceKind,
			pmTool: input.pmTool,
			containerId: input.containerId,
			containerName: input.containerName,
			lastAdoStatePollAt: input.lastAdoStatePollAt,
			userId: input.userId,
			organizationId: input.organizationId,
			projectManagementAdditionalContext:
				input.projectManagementAdditionalContext,
		});

		const reconcileResult = await reconcileAdoStates({
			projectId,
			items: fetched.items,
			pmTool: input.pmTool,
			terminalStatusesHash: fetched.terminalStatusesHash,
		});
		const { pendingChangesCreated, storiesAutoHidden } = reconcileResult;
		// Version-skew safety (Codex round-1): a pre-#1741 reconcile result recorded
		// without settingsStable (old code applied ungated → effectively stable) must
		// default to true, or resuming/replaying it under new code would freeze the
		// watermark on a complete poll for no settings reason.
		const settingsStable = reconcileResult.settingsStable ?? true;

		// FLAG_MISSING producer (#1360). Source-scoped to the active server, so
		// it needs mcpServerId; poll projects always have one (getAdoActiveProjects
		// requires projectManagementMcpServerId not-null), but guard for the type.
		// This child workflow is a FRESH execution per scheduled tick (the parent
		// `adoStatePollWorkflow` fans out `executeChild(... uuid4())` hourly), so
		// `workflowInfo().runId` is unique per poll cycle — the correct
		// idempotency token for the missing-streak (review Fix C). Only DEFINITE
		// not-found ids feed detection (review Fix A).
		// Gate the FLAG_MISSING producer (#1360) behind a Temporal patch so
		// pre-existing histories — recorded before this activity existed — replay
		// deterministically (they skip it); only new executions run it. Call
		// patched() unconditionally so the marker is recorded the same way every
		// run, independent of mcpServerId.
		const flagMissingEnabled = patched("pm-flag-missing-producer-v1");
		let missingFlags = 0;
		if (flagMissingEnabled && input.mcpServerId) {
			missingFlags = await reconcileMissingTickets({
				projectId,
				activeServerId: input.mcpServerId,
				activePmTarget: fetched.activePmTarget,
				pollRunId: workflowInfo().runId,
				seenExternalIds: fetched.seenExternalIds,
				notFoundIds: fetched.notFoundIds,
				totalLinked: fetched.totalLinked,
			});
		}

		// #1741 DEC-6: advance the changed-date watermark only when the fetch fully
		// observed the board AND settings/story-state were stable across
		// fetch→reconcile. A mid-run change (settingsStable:false) holds the
		// watermark so the next poll re-classifies every card cleanly.
		await updateProjectPollTimestamp(
			projectId,
			fetched.complete && settingsStable,
		);

		log.info("ADO state poll completed for project", {
			projectId,
			itemsChecked: fetched.items.length,
			pendingChangesCreated: pendingChangesCreated + missingFlags,
			storiesAutoHidden,
		});

		if (scanVisibleToQueue) {
			await reportPmScanJobClosed({ projectId });
		}

		return {
			projectId,
			success: true,
			itemsChecked: fetched.items.length,
			pendingChangesCreated: pendingChangesCreated + missingFlags,
			storiesAutoHidden,
		};
	} catch (error) {
		// The activity's own reason sits under Temporal's generic
		// "Activity task failed" wrapper.
		const { message: errorMessage, errorClass } = unwrapPmSyncError(error);
		log.error("ADO state poll failed for project", {
			projectId,
			error: errorMessage,
		});

		if (scanVisibleToQueue) {
			// Closed on the failure path too. The workflow returns rather than
			// throwing here, so nothing else would ever terminalize the row —
			// it would sit RUNNING until the background-job watchdog swept it,
			// and every generation in the project would wait out that window
			// for a scan that had already stopped.
			await reportPmScanJobClosed({
				projectId,
				error: redactDatabaseErrorText(errorMessage, errorClass),
			});
		}

		return {
			projectId,
			success: false,
			error: redactDatabaseErrorText(errorMessage, errorClass),
		};
	}
}
