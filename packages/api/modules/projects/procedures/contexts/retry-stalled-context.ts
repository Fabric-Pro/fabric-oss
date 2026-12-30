/**
 * retryStalled — restart a context source whose processing stopped (Fizzy #2886).
 *
 * The Context tab's stall banner names the stuck sources and sends the viewer
 * to each one's row; this is the Retry on that row. Until it existed the only
 * way out was removing the source and adding it again, and "Sync now" could
 * not help a link either — it refuses any row still marked in flight, which a
 * stuck one always is.
 *
 * ## Only a source that really stopped
 *
 * The guard is the stall verdict itself, read for one row: in flight, with an
 * extraction lifecycle, and quiet for longer than the window the banner uses —
 * no write to the row, or a processing job that stopped heartbeating. Anything
 * else is refused except a direct upload with no text whose last workflow
 * has stopped. Failed Notion pages with saved text instead require the
 * full embedding retry quiet window below; pending Notion pages use the stall
 * verdict. A run with a live job heartbeat is refused, and a live
 * integration whose status never moves has nothing to restart.
 *
 * ## Which workflow
 *
 * The one that would have produced the row in the first place, under a FRESH
 * workflow id — the first run's id may still be held by the dead execution, and
 * reusing it would be refused as a duplicate (the same reason the company
 * context retry suffixes its id):
 *
 * - an uploaded transcript file is read again by its own workflow: the document
 *   pipeline would finish the row with no transcript behind it (Fizzy #1877);
 * - a row with a stored original (`s3Path`: uploads, and Google Docs, which
 *   are exported to storage) is re-extracted from it, as a retry;
 * - a link is crawled again, with whichever scraper the tenant has enabled
 *   now (the same choice `processLink` makes), not necessarily the one it
 *   was first added with;
 * - anything else that holds its own text is embedded again from the row.
 *
 * A row with none of those has nothing to retry from, and says so.
 */
import { ORPCError } from "@orpc/server";
import {
	canEditProject,
	createBackgroundJob,
	db,
	failBackgroundJob,
	getContextById,
	hasProjectAccess,
	seedSteps,
	updateContextExtractionStatus,
} from "@repo/database";
import { logger } from "@repo/logs";
import { getTemporalClient } from "@repo/temporal";
import { isTranscriptFileProvider } from "@repo/utils";
import { z } from "zod";
import { withCorrelationMemo } from "../../../../lib/temporal-correlation";
import {
	Permissions,
	requireProjectPermission,
	resolveOrganizationId,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import { STALL_MINUTES_BY_SOURCE } from "../../../capabilities/thresholds";
import {
	CONTEXT_EMBEDDING_RETRY_WINDOW_MS,
	hasExtractionLifecycle,
	isEmptyDirectUpload,
} from "../../lib/extraction-lifecycle";
import {
	providerWorkflowArgs,
	resolveUrlSourceProvider,
} from "./lib/url-source-provider";

const TASK_QUEUE = "project-documents";

const IN_FLIGHT_STATUSES = new Set(["PENDING", "EXTRACTING"]);

type RetryDispatch = "processing" | "transcript" | "crawl" | "embedding";

export const retryStalledContextProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.CONTEXT_UPDATE))
	.route({
		method: "POST",
		path: "/projects/:projectId/contexts/:contextId/retry-stalled",
		tags: ["Projects", "Contexts"],
		summary: "Retry a stalled context source",
		description:
			"Restart processing for a context source that stopped partway through, under a fresh workflow id.",
	})
	.input(
		z.object({
			contextId: z.string(),
			projectId: z.string(),
		}),
	)
	.handler(async ({ input, context }) => {
		const user = context.user;
		// From the session, never the input: nothing on this call has a
		// reason to name an organization, and a caller-supplied one is
		// returned unchecked.
		const organizationId = resolveOrganizationId(
			undefined,
			context.session,
		);

		const hasAccess = await hasProjectAccess(
			input.projectId,
			user.id,
			organizationId,
		);
		if (!hasAccess) {
			throw new ORPCError("FORBIDDEN", {
				message: "You don't have access to this project",
			});
		}

		// Tenant + IDOR guard — the same XOR filter the other context doors use.
		const existing = await getContextById(
			input.contextId,
			input.projectId,
			{
				userId: user.id,
				organizationId: organizationId ?? null,
			},
		);
		if (!existing) {
			throw new ORPCError("NOT_FOUND", {
				message: "Context not found",
			});
		}

		const isNotion =
			existing.type === "INTEGRATION" &&
			(existing.metadata as { provider?: unknown } | null)?.provider ===
				"notion";
		if (isNotion && !existing.content.trim()) {
			throw new ORPCError("BAD_REQUEST", {
				message:
					"Fabric could not read any content from this Notion page. Remove it and add the page again.",
			});
		}
		const retryableNotion =
			isNotion &&
			(existing.extractionStatus === "FAILED" ||
				(existing.extractionStatus === "PENDING" &&
					!existing.qdrantId &&
					!existing.embeddedAt));
		if (isNotion && !retryableNotion) {
			throw new ORPCError("BAD_REQUEST", {
				message:
					"Only an unindexed pending or failed Notion source can be retried.",
			});
		}
		const emptyUpload = isEmptyDirectUpload(existing);
		const failedFile =
			existing.extractionStatus === "FAILED" && emptyUpload;
		const metadata =
			existing.metadata &&
			typeof existing.metadata === "object" &&
			!Array.isArray(existing.metadata)
				? existing.metadata
				: {};
		const initialId = `project-context-processing-${existing.id}`;
		const previousRetry =
			typeof metadata.uploadRetryId === "string" &&
			metadata.uploadRetryId.startsWith(`${initialId}-retry-`)
				? metadata.uploadRetryId
				: undefined;
		// A lost start acknowledgement may leave the claim in EXTRACTING.
		// It must still pass the stall threshold and use the non-destructive path.
		const recoveringUpload =
			failedFile ||
			(emptyUpload &&
				!!previousRetry &&
				existing.extractionStatus === "EXTRACTING");
		if (
			recoveringUpload &&
			(!organizationId ||
				!(await canEditProject(input.projectId, user.id)))
		) {
			throw new ORPCError("FORBIDDEN", {
				message:
					"You need permission to edit this project to retry a file.",
			});
		}
		if (!hasExtractionLifecycle(existing)) {
			throw new ORPCError("BAD_REQUEST", {
				message:
					"This source is a live connection with no processing to retry.",
			});
		}
		if (
			!retryableNotion &&
			!failedFile &&
			!IN_FLIGHT_STATUSES.has(existing.extractionStatus)
		) {
			throw new ORPCError("BAD_REQUEST", {
				message:
					"Only a source that stopped processing can be retried.",
			});
		}

		const now = new Date();
		const cutoff = new Date(
			now.getTime() - STALL_MINUTES_BY_SOURCE.backgroundJob * 60 * 1000,
		);
		const runningJobs = await db.backgroundJob.findMany({
			where: {
				projectId: input.projectId,
				kind: "CONTEXT_PROCESSING",
				status: "RUNNING",
				sourceType: "projectContext",
				sourceId: existing.id,
			},
			select: { workflowId: true, heartbeatAt: true },
		});
		const liveJob = runningJobs.some((job) => job.heartbeatAt >= cutoff);
		if (recoveringUpload) {
			// An activity marks the row FAILED between attempts. Only the workflow
			// knows whether it will run again. Never infer failure from a timeout.
			const lastJob = await db.backgroundJob.findFirst({
				where: {
					organizationId,
					projectId: input.projectId,
					kind: "CONTEXT_PROCESSING",
					sourceType: "projectContext",
					sourceId: existing.id,
				},
				orderBy: { startedAt: "desc" },
				select: { workflowId: true },
			});
			// Job Hub writes are best effort. Check the claimed run even if
			// it never acquired a job row. The original start uses a stable ID.
			const runs = new Set([lastJob?.workflowId ?? initialId]);
			if (previousRetry) {
				runs.add(previousRetry);
			}
			if (
				liveJob ||
				!(await Promise.all([...runs].map(confirmedStopped))).every(
					Boolean,
				)
			) {
				throw new ORPCError("CONFLICT", {
					message:
						"Could not confirm that file processing has stopped. Check the source again shortly.",
				});
			}
		}
		const stalled =
			!liveJob && (existing.updatedAt < cutoff || runningJobs.length > 0);
		const oldFailedNotion =
			isNotion &&
			existing.extractionStatus === "FAILED" &&
			existing.updatedAt.getTime() <
				now.getTime() - CONTEXT_EMBEDDING_RETRY_WINDOW_MS;
		if (
			liveJob ||
			!(
				failedFile ||
				oldFailedNotion ||
				(stalled && existing.extractionStatus !== "FAILED")
			)
		) {
			throw new ORPCError("CONFLICT", {
				message:
					"This source is still processing or failed less than 15 minutes ago, so it can't be retried yet. Try again later.",
			});
		}

		// An upload, or a file imported from a OneDrive folder (#3507): both
		// are read by the upload's ingest, so both are retried there.
		const isUploadedTranscript = isTranscriptFileProvider(
			(existing.metadata as { provider?: string } | null)?.provider,
		);
		const dispatch: RetryDispatch | null = isNotion
			? "embedding"
			: existing.s3Path
				? isUploadedTranscript
					? "transcript"
					: "processing"
				: existing.type === "LINK" && existing.sourceUrl
					? "crawl"
					: existing.content.trim().length > 0
						? "embedding"
						: null;
		if (dispatch === null) {
			throw new ORPCError("BAD_REQUEST", {
				message:
					"Nothing is stored for this source to retry from. Remove it and add it again.",
			});
		}

		// A multi-page crawl writes its pages, not the parent row, until it
		// ends — so a long one can be quiet past the window while it is very
		// much alive. Ask Temporal about the crawl the row names before
		// starting a second one to race it.
		if (dispatch === "crawl" && existing.urlActiveWorkflowId) {
			if (await isWorkflowRunning(existing.urlActiveWorkflowId)) {
				throw new ORPCError("CONFLICT", {
					message:
						"This source is still processing. Retry becomes available if it stops.",
				});
			}
		}

		// The crawl carries the scraper and its key in its arguments. Resolved
		// before anything is written, so a missing provider leaves the row
		// exactly as it was.
		const crawlProvider =
			dispatch === "crawl"
				? await resolveUrlSourceProvider({
						organizationId,
						userId: user.id,
						scope: existing.urlScope ?? "SINGLE_PAGE",
					})
				: null;

		const uploadRetryId = recoveringUpload
			? `${initialId}-retry-${Date.now()}`
			: undefined;
		// Claim the row: restart its clock and clear the dead run's message, so
		// it reads as freshly queued and the banner clears on the next read.
		// Conditional on the row being exactly as read, because the checks
		// above and this write are not one statement: two Retry presses —
		// two tabs, two teammates — both pass them, and an unconditional
		// write would let both start a workflow. The first claim moves
		// `updatedAt`, so the second matches nothing and stops here. The same
		// two fields `updateContextExtractionStatus` writes for PENDING.
		const claim = await db.projectContext.updateMany({
			where: {
				id: existing.id,
				updatedAt: existing.updatedAt,
				...(recoveringUpload
					? {
							projectId: input.projectId,
							organizationId,
							content: "",
							indexingExcluded: false,
						}
					: {}),
				extractionStatus: {
					in:
						failedFile || retryableNotion
							? [existing.extractionStatus]
							: ["PENDING", "EXTRACTING"],
				},
			},
			data: {
				extractionStatus: recoveringUpload ? "EXTRACTING" : "PENDING",
				...(uploadRetryId
					? { metadata: { ...metadata, uploadRetryId } }
					: {}),
				extractionError: null,
			},
		});
		if (claim.count === 0) {
			throw new ORPCError("CONFLICT", {
				message: "This source is already being retried.",
			});
		}

		// The dead run's job rows would otherwise keep the banner's clock
		// stopped: the stall verdict prefers a running job's heartbeat over
		// the row's own write, so touching the row alone would not clear it.
		for (const job of runningJobs) {
			await failBackgroundJob(
				{ workflowId: job.workflowId, sourceId: existing.id },
				{
					error: "Stopped responding — restarted by a retry",
					errorClass: "TimedOut",
				},
			);
		}

		const contextOrganizationId = existing.organizationId ?? undefined;
		let workflowId: string;
		try {
			const temporalClient = await getTemporalClient();
			if (dispatch === "transcript") {
				workflowId = `uploaded-transcript-ingest-${existing.id}-retry-${Date.now()}`;
				await temporalClient.workflow.start(
					"uploadedTranscriptIngestWorkflow",
					withCorrelationMemo({
						taskQueue: TASK_QUEUE,
						workflowId,
						args: [
							{
								contextId: existing.id,
								projectId: input.projectId,
								userId: user.id,
								organizationId: contextOrganizationId,
							},
						],
					}),
				);
			} else if (dispatch === "processing") {
				workflowId =
					uploadRetryId ?? `${initialId}-retry-${Date.now()}`;
				await temporalClient.workflow.start(
					"projectContextProcessingWorkflow",
					withCorrelationMemo({
						taskQueue: TASK_QUEUE,
						workflowId,
						args: [
							{
								contextId: existing.id,
								projectId: input.projectId,
								userId: user.id,
								organizationId: contextOrganizationId,
								extractionStrategy: "local-only",
								// This upload has no extracted state to clean up. Use the
								// initial path after checking edit access at the API boundary.
								isRetry: !recoveringUpload,
							},
						],
					}),
				);
				await createBackgroundJob({
					kind: "CONTEXT_PROCESSING",
					title:
						existing.sourceTitle ||
						existing.originalFilename ||
						"Document processing",
					projectId: input.projectId,
					userId: user.id,
					organizationId: contextOrganizationId ?? null,
					workflowId,
					sourceType: "projectContext",
					sourceId: existing.id,
					steps: seedSteps([
						"download",
						"extract",
						"chunk",
						"embed",
						"store",
					]),
				});
			} else if (dispatch === "crawl") {
				workflowId = `url-crawl-${existing.id}-retry-${Date.now()}`;
				await temporalClient.workflow.start(
					"urlSourceCrawlWorkflow",
					withCorrelationMemo({
						taskQueue: TASK_QUEUE,
						workflowId,
						args: [
							{
								contextId: existing.id,
								url: existing.sourceUrl,
								scope: existing.urlScope ?? "SINGLE_PAGE",
								maxPages: existing.urlMaxPages ?? 100,
								projectId: input.projectId,
								userId: user.id,
								organizationId: organizationId ?? null,
								...(crawlProvider
									? providerWorkflowArgs(crawlProvider)
									: {}),
								urlRefreshMode:
									existing.urlRefreshMode ?? undefined,
								parentSourceTitle: existing.sourceTitle ?? null,
								mode: "manual-resync",
							},
						],
					}),
				);
				// For the cancel procedure, as on every other crawl start.
				await db.projectContext.update({
					where: { id: existing.id },
					data: { urlActiveWorkflowId: workflowId },
				});
			} else {
				workflowId = `context-embedding-${existing.id}-${Date.now()}`;
				await temporalClient.workflow.start(
					"contextEmbeddingWorkflow",
					withCorrelationMemo({
						taskQueue: TASK_QUEUE,
						workflowId,
						args: [
							{
								// Notion uses the creation input shape; other
								// sources read their body from the row.
								contextId: existing.id,
								projectId: input.projectId,
								userId: user.id,
								organizationId: contextOrganizationId,
								...(isNotion
									? { content: existing.content }
									: {}),
								type: existing.type,
								metadata: (existing.metadata ?? undefined) as
									| Record<string, unknown>
									| undefined,
							},
						],
					}),
				);
			}
		} catch (error) {
			if (recoveringUpload) {
				logger.error(
					`[RetryStalledContext] Cannot confirm upload retry ${uploadRetryId}`,
				);
				// A lost acknowledgement or Job Hub failure does not prove the
				// workflow failed. Preserve its status and the normal stall clock.
				throw new ORPCError("INTERNAL_SERVER_ERROR", {
					message:
						"Could not confirm the restart. Check the file status before trying again.",
					cause: error,
				});
			}
			const message =
				error instanceof Error ? error.message : "Unknown error";
			logger.error(
				`[RetryStalledContext] Failed to restart ${dispatch} for context ${existing.id}: ${message}`,
			);
			// Honest about it: the row goes to Needs Care rather than back to
			// a "processing" state nothing is behind.
			await updateContextExtractionStatus(existing.id, "FAILED", {
				extractionError: `Failed to restart processing: ${message}`,
			}).catch(() => {
				/* swallow secondary failure */
			});
			throw new ORPCError("INTERNAL_SERVER_ERROR", {
				message: "Failed to restart processing for this source",
			});
		}

		logger.info(
			`[RetryStalledContext] Restarted ${dispatch} for context ${existing.id} as ${workflowId}`,
		);

		return { contextId: existing.id, dispatch, workflowId };
	});

/**
 * Whether Temporal still reports this execution as running. An execution it
 * cannot find — expired from retention, never started — is not running.
 */
async function isWorkflowRunning(workflowId: string): Promise<boolean> {
	try {
		const temporalClient = await getTemporalClient();
		const description = await temporalClient.workflow
			.getHandle(workflowId)
			.describe();
		return description.status.name === "RUNNING";
	} catch {
		return false;
	}
}

async function confirmedStopped(workflowId: string): Promise<boolean> {
	try {
		const client = await getTemporalClient();
		const description = await client.workflow
			.getHandle(workflowId)
			.describe();
		return ["FAILED", "TIMED_OUT", "TERMINATED", "CANCELLED"].includes(
			description.status.name,
		);
	} catch (error) {
		// Expired histories are no longer running. A service outage is
		// ambiguous and must not allow a second workflow.
		return error instanceof Error && error.name === "WorkflowNotFoundError";
	}
}
