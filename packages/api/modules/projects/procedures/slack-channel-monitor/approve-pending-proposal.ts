import { ORPCError } from "@orpc/server";
import {
	type AttachmentWarningRecord,
	appendAppliedChangeIndexes,
	buildBacklogDedupGuard,
	claimPendingProposalWithReview,
	db,
	getAppliedChangeIndexes,
	getPendingBacklogProposal,
	inferDedupFamily,
	markPendingProposalFailed,
	markProposalApplyDispatched,
	recordProposalApplication,
	recordProposalDuplicateResolution,
	type SkippedDuplicate,
	setPendingProposalAttachmentResult,
	settleCreatesOnlyApply,
	updateStory,
} from "@repo/database";
import { getSlackCredentials } from "@repo/integrations/slack";
import { logger } from "@repo/logs";
import {
	createStoryFromProposal,
	triggerDuplicateDetection,
	unwrapPmSyncError,
} from "@repo/temporal";
import { mapPriority, mapSize } from "@repo/temporal/activities";
import {
	describeSyncErrorForUser,
	isDatabaseError,
	redactDatabaseErrorText,
} from "@repo/temporal/pm-sync-user-error";
import { z } from "zod";
import { recordAuditFromRequest } from "../../../../lib/audit";
import { withCorrelationMemo } from "../../../../lib/temporal-correlation";
import {
	Permissions,
	requireProjectPermission,
	resolveOrganizationId,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import {
	appendWarningLinesToAttachmentsBlock,
	attachPendingMediaToStory,
	formatAttachmentWarningLines,
} from "../../lib/attach-pending-media-to-story";
import { isChannelMonitorSource } from "../../lib/channel-monitor-source";
import {
	backlogChangeSnapshot,
	extractDecisionPrecheck,
	filterFindingsToApprovedChanges,
	recordDecisionOverridesAccepted,
} from "../../lib/decision-override-audit";
import { enqueuePmSync } from "../../lib/enqueue-pm-sync";
import { canPushNewItemToPm } from "../../lib/pm-push-target";
import {
	type ChangeItem,
	changeItemSchema,
	pmSyncOverridesSchema,
	remapPmSyncOverrides,
} from "../backlog/change-item-schema";
import {
	APPROVABLE_PROPOSAL_STATUSES,
	assertProposalItemsUnresolved,
	assertProposalRevision,
	holdBackInvalidUpdateTargets,
	lostClaimConflict,
	PROPOSAL_ALREADY_ACTIONED_MESSAGE,
} from "../backlog/proposal-approval-guards";
import {
	buildProposalReviewEntries,
	PROPOSAL_REVIEW_MAX_CHANGES,
	resolveApprovedChangeIndexes,
} from "../backlog/proposal-review";
import { backlogApplyWorkflowId } from "../backlog/workflow-id";

/**
 * AUTHORIZATION: Uses canEditProject() — only project owners/editors can
 * approve proposals.
 *
 * Approves a Slack-sourced PendingBacklogProposal. Identical handler shape to
 * the Teams approval flow (createStoryFromProposal for CREATE changes, the
 * existing backlogApplyChangesWorkflow for UPDATE changes) — the only
 * Slack-specific bits are:
 *   - reporterSource = "SLACK" (matches the BugReporterSource enum branch
 *     added for F-171's bug-attribution flow).
 *   - Reporter URL is built from Slack permalink format
 *     `https://<workspaceDomain>.slack.com/archives/<channelId>/p<ts>`
 *     (with the dot removed from `ts`) when sourceMetadata carries the bits.
 *   - Transcript building reads Slack-shaped `messages` (`user`/`text`)
 *     before falling back to the LLM rationale.
 *
 * Status transitions mirror Teams, except that the approved row is held in
 * APPROVED (Teams claims it as APPLYING):
 *   - All-create proposals, no errors → APPLIED synchronously.
 *   - Mixed / update-only → APPROVED with the update workflow's id recorded
 *     at approval; the workflow flips terminal state on completion.
 *   - Any CREATE errors → FAILED with `applyError` populated.
 */

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Structural shape of a single Slack pending-attachment ref as persisted on
 * `PendingBacklogProposal.sourceMetadata.attachments` by the Slack monitor's
 * analyze activity (spec § 7.2 / FR-5). We never trust the JSON blindly —
 * `collectSlackAttachmentRefs` narrows it.
 */
interface SlackPendingAttachmentRef {
	source: "slack";
	file: {
		id: string;
		name?: string;
		title?: string;
		mimetype: string;
		urlPrivate: string;
		size: number;
	};
	messageTs?: string;
}

/**
 * Defensively extract Slack-source attachment refs from a proposal's
 * `sourceMetadata`. The persisted JSON shape is `unknown` per Prisma so we
 * narrow only the fields we recognize and drop refs that don't have the
 * required `{source: "slack", file: {…}}` shape.
 *
 * Cross-source refs (e.g. `source: "teams"` landing on a row routed to the
 * Slack approve endpoint) are dropped AND warn-logged so a UI dispatch
 * regression never silently swallows attachments — that's exactly the bug
 * uncovered during PR validation. Symmetric with the Teams collector.
 */
function collectSlackAttachmentRefs(
	sourceMetadata: unknown,
	proposalId: string,
): SlackPendingAttachmentRef[] {
	if (!sourceMetadata || typeof sourceMetadata !== "object") {
		return [];
	}
	const meta = sourceMetadata as Record<string, unknown>;
	const raw = meta.attachments;
	if (!Array.isArray(raw)) {
		return [];
	}
	const out: SlackPendingAttachmentRef[] = [];
	const droppedCrossSource: { count: number; sourcesSeen: Set<string> } = {
		count: 0,
		sourcesSeen: new Set(),
	};
	for (const entry of raw) {
		if (!entry || typeof entry !== "object") {
			continue;
		}
		const e = entry as Record<string, unknown>;
		if (e.source !== "slack") {
			if (typeof e.source === "string") {
				droppedCrossSource.count += 1;
				droppedCrossSource.sourcesSeen.add(e.source);
			}
			continue;
		}
		if (!e.file || typeof e.file !== "object") {
			continue;
		}
		const f = e.file as Record<string, unknown>;
		if (
			typeof f.id !== "string" ||
			typeof f.mimetype !== "string" ||
			typeof f.urlPrivate !== "string" ||
			typeof f.size !== "number"
		) {
			continue;
		}
		out.push({
			source: "slack",
			file: {
				id: f.id,
				name: typeof f.name === "string" ? f.name : undefined,
				title: typeof f.title === "string" ? f.title : undefined,
				mimetype: f.mimetype,
				urlPrivate: f.urlPrivate,
				size: f.size,
			},
			messageTs:
				typeof e.messageTs === "string" ? e.messageTs : undefined,
		});
	}
	if (droppedCrossSource.count > 0) {
		logger.warn(
			{
				event: "chat-thread-attachments.cross_source_dropped",
				proposalId,
				expectedSource: "slack",
				droppedCount: droppedCrossSource.count,
				droppedSources: Array.from(droppedCrossSource.sourcesSeen),
			},
			"Slack approve dropped non-Slack attachment refs — UI dispatch may be misrouting proposals",
		);
	}
	return out;
}

/**
 * Stable per-ref identifier for warnings + log lines. Mirrors the
 * orchestrator's internal `refIdOf` so the call-site warnings line up with
 * what the orchestrator would have emitted.
 */
function refIdOf(ref: SlackPendingAttachmentRef): string {
	return ref.file.id;
}

/**
 * Return a copy of `sourceMetadata` with `attachments` filtered to ONLY the
 * Slack refs the orchestrator will accept. Defensive against a proposal row
 * that may carry mixed-source refs (shouldn't happen — channel monitors
 * persist single-source — but the filter is cheap and protects the
 * orchestrator from cross-source dispatch).
 */
function filterSourceMetadataForSlack(
	sourceMetadata: unknown,
	slackRefs: SlackPendingAttachmentRef[],
): unknown {
	if (!sourceMetadata || typeof sourceMetadata !== "object") {
		return { attachments: slackRefs };
	}
	return {
		...(sourceMetadata as Record<string, unknown>),
		attachments: slackRefs,
	};
}

/**
 * Reduce an unknown error to its constructor name for safe logging.
 * `err.message` can carry URL fragments / token tails that the chat-thread
 * security contract forbids in logs.
 */
function redactErrorName(err: unknown): string {
	if (err instanceof Error) {
		return err.name || "Error";
	}
	return "unknown";
}

/**
 * Build a Slack permalink from sourceMetadata. Slack's permalink format is:
 *   https://<workspaceDomain>.slack.com/archives/<channelId>/p<ts-no-dot>
 * The Temporal analysis activity is expected to persist `permalink` directly;
 * we accept either a pre-built URL or the raw parts.
 */
function buildSlackReporterInfo(sourceMetadata: unknown): {
	reporterSourceUrl: string | null;
	reporterName: string | null;
} {
	const meta =
		sourceMetadata && typeof sourceMetadata === "object"
			? (sourceMetadata as Record<string, unknown>)
			: {};

	let reporterSourceUrl: string | null = null;
	if (typeof meta.permalink === "string" && meta.permalink) {
		reporterSourceUrl = meta.permalink;
	} else if (
		typeof meta.workspaceDomain === "string" &&
		typeof meta.channelId === "string" &&
		typeof meta.threadTs === "string"
	) {
		const tsNoDot = meta.threadTs.replace(".", "");
		reporterSourceUrl = `https://${meta.workspaceDomain}.slack.com/archives/${meta.channelId}/p${tsNoDot}`;
	} else if (typeof meta.channelWebUrl === "string" && meta.channelWebUrl) {
		reporterSourceUrl = meta.channelWebUrl;
	}

	let reporterName: string | null = null;
	if (typeof meta.reporterName === "string" && meta.reporterName) {
		reporterName = meta.reporterName;
	} else if (Array.isArray(meta.messages)) {
		for (const m of meta.messages as Array<Record<string, unknown>>) {
			const from =
				typeof m.user === "string"
					? m.user
					: typeof m.from === "string"
						? m.from
						: typeof m.author === "string"
							? m.author
							: null;
			if (from) {
				reporterName = from;
				break;
			}
		}
	}

	return { reporterSourceUrl, reporterName };
}

/**
 * Build the `additionalContext` string passed to the drafting LLM. Mirrors
 * the Teams equivalent (`buildThreadTranscript`) but recognizes Slack-shaped
 * message arrays where the author is `user` (Slack id) before falling back
 * to the LLM rationale.
 */
function buildThreadTranscript(
	sourceMetadata: unknown,
	reasoning: string,
): string {
	const meta =
		sourceMetadata && typeof sourceMetadata === "object"
			? (sourceMetadata as Record<string, unknown>)
			: {};

	if (typeof meta.transcript === "string" && meta.transcript.length > 0) {
		return meta.transcript;
	}

	if (Array.isArray(meta.messages) && meta.messages.length > 0) {
		const channelName =
			typeof meta.channelDisplayName === "string"
				? meta.channelDisplayName
				: typeof meta.channelName === "string"
					? meta.channelName
					: "channel";
		const lines = [`## Slack thread in #${channelName}`];
		for (const m of meta.messages as Array<Record<string, unknown>>) {
			const author =
				typeof m.user === "string"
					? m.user
					: typeof m.from === "string"
						? m.from
						: typeof m.author === "string"
							? m.author
							: "unknown";
			const content =
				typeof m.text === "string"
					? m.text
					: typeof m.content === "string"
						? m.content
						: "";
			if (content) {
				lines.push(`**${author}**: ${content}`);
			}
		}
		return lines.join("\n");
	}

	const channelName =
		typeof meta.channelDisplayName === "string"
			? meta.channelDisplayName
			: typeof meta.channelName === "string"
				? meta.channelName
				: null;

	const parts: string[] = [];
	if (channelName) {
		parts.push(`Based on a Slack channel thread in #${channelName}.`);
	}
	if (reasoning) {
		parts.push(`Reasoning from discussion analysis:\n${reasoning}`);
	}
	return parts.join("\n\n");
}

// ---------------------------------------------------------------------------
// Procedure
// ---------------------------------------------------------------------------

export const approvePendingProposalProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_UPDATE))
	.route({
		method: "POST",
		path: "/projects/{projectId}/slack-channel-monitor/pending-proposals/{proposalId}/approve",
		tags: ["Projects", "Slack Channel Monitor"],
		summary: "Approve a pending backlog proposal",
		description:
			"Materializes approved CREATE changes via the Add-Feature path and dispatches UPDATEs to the backlog apply workflow.",
	})
	.input(
		z.object({
			projectId: z.string(),
			organizationId: z.string().nullable().optional(),
			proposalId: z.string(),
			approvedChanges: z.array(changeItemSchema),
			approvedChangeIndexes: z
				.array(z.number().int().min(0).max(PROPOSAL_REVIEW_MAX_CHANGES))
				.max(PROPOSAL_REVIEW_MAX_CHANGES)
				.optional(),
			// `proposalRevision` of the detail the reviewer approved from.
			expectedProposalRevision: z.string().max(128).optional(),
			// Optional opt-out for PM sync. Undefined ⇒ sync if PM is wired
			// up. Explicit `false` skips. See Teams mirror for full rationale.
			syncToPM: z.boolean().optional(),
			pmConfig: z
				.object({
					mcpConfigId: z.string(),
					containerId: z.string(),
					additionalContext: z
						.record(z.string(), z.string())
						.optional(),
				})
				.optional(),
			// Per-item opt-out keyed by position in `approvedChanges`: an item
			// with `skip` is applied in Fabric but never pushed to the PM tool.
			pmSyncOverrides: pmSyncOverridesSchema.optional(),
		}),
	)
	.handler(async ({ input, context }) => {
		const user = context.user;
		const organizationId = resolveOrganizationId(
			input.organizationId,
			context.session,
		);

		// Load + verify the proposal
		const proposal = await getPendingBacklogProposal(input.proposalId);
		if (!proposal || proposal.projectId !== input.projectId) {
			throw new ORPCError("NOT_FOUND", {
				message: "Proposal not found",
			});
		}

		// A roadmap-recommendation batch has its own accept path (Clean Spec
		// pre-flight, partial accept, the AI_RECOMMENDED stamp).
		if (proposal.source === "ROADMAP_RECOMMENDATION") {
			throw new ORPCError("BAD_REQUEST", {
				message:
					"Recommended features are accepted through backlog.applyChanges.",
			});
		}

		if (!APPROVABLE_PROPOSAL_STATUSES.includes(proposal.status)) {
			// PENDING/FAILED are the normal review states; BACKLOG is admitted so
			// a deferred proposal can be approved (transition out of backlog — a
			// backlogged proposal never materialized a story, so approving it
			// behaves identically to approving a pending one). Anything else
			// (APPROVED/APPLIED/REJECTED/SUPERSEDED) means another reviewer already
			// actioned it — surface a conflict so the inbox shows the "already
			// approved or rejected" toast.
			throw new ORPCError("CONFLICT", {
				message: PROPOSAL_ALREADY_ACTIONED_MESSAGE,
			});
		}
		assertProposalRevision(
			proposal.proposal,
			input.expectedProposalRevision,
		);

		const project = await db.project.findUnique({
			where: { id: input.projectId },
			select: {
				id: true,
				organizationId: true,
				projectManagementContainerName: true,
				// Read PM config to gate the auto-push enqueue below — with
				// no container, or no MCP config outside GitLab's REST
				// routine, there's nowhere to sync to.
				projectManagementMcpConfigId: true,
				projectManagementMcpServerId: true,
				projectManagementContainerId: true,
			},
		});

		if (!project) {
			throw new ORPCError("NOT_FOUND", {
				message: "Project not found",
			});
		}

		// Idempotent retry tracking — see the Teams equivalent for the full
		// rationale. Map each approved change back to its original index in
		// the proposal so partial approvals & retries stay aligned with the
		// `appliedChangeIndexes` ledger.
		const proposalChanges = (() => {
			const raw = proposal.proposal;
			if (
				raw &&
				typeof raw === "object" &&
				"changes" in raw &&
				Array.isArray((raw as { changes: unknown }).changes)
			) {
				return (raw as { changes: ChangeItem[] }).changes;
			}
			return [] as ChangeItem[];
		})();

		// Bug 1429 / Codex round 4: epic-suppression gated on proposal.source.
		// Slack's own endpoint only ever serves SLACK_CHANNEL proposals, so
		// this is effectively always true here — but we gate identically to
		// the Teams procedure for symmetry and defense against a future
		// inbox dispatch change that routes another source here.
		const forbidEpics = isChannelMonitorSource(proposal.source);

		// Channel-monitor flow only: normalize epic->feature here too. CREATE
		// changes are materialized synchronously below via
		// `createStoryFromProposal` (only UPDATEs reach the workflow's
		// `forbidEpics` gate), so we MUST normalize before the create/update
		// split. We mutate the approved changes in place: set
		// `type: "feature"`, drop the parent-epic references, and warn for
		// auditability. `"epic"` stays in `changeItemSchema` for backward-
		// compat with stored proposals.
		const submittedChanges = structuredClone(input.approvedChanges);
		if (forbidEpics) {
			for (const change of input.approvedChanges) {
				if ((change as { type: string }).type === "epic") {
					logger.warn(
						"[approvePendingProposal:slack] forbidEpics — normalizing epic-typed change to feature (Bug 1429)",
						{
							proposalId: input.proposalId,
							title: change.title.to,
							action: change.action,
						},
					);
					change.type = "feature";
					change.parentEpicIdentifier = null;
					change.parentEpicTitle = null;
				}
			}
		}

		// Epic-tolerant type comparison for index resolution. The stored
		// proposal JSON may still carry `type: "epic"` while the approved
		// change has already been normalized to `feature` (above, or by the
		// web `normalizeChange` before it was sent). Treat epic + feature as
		// one family so the lookup still lines up — otherwise the stored
		// Bug 1429 epic proposal would 400 as "stale".
		// Codex round 5: the epic->feature collapse is gated on
		// `forbidEpics`. For the channel-monitor flow a stored `epic` and a
		// web-normalized `feature` are the same family (so the lookup lines
		// up); for AI_UPDATE_SIDEBAR (epics first-class, NOT normalized) we
		// use STRICT matching so an epic only matches an epic — otherwise a
		// feature sharing an epic's action+title could resolve to the epic's
		// stored index and corrupt `appliedChangeIndexes`.
		const typeForMatch = (t: string): string =>
			forbidEpics && t === "epic" ? "feature" : t;
		const alreadyApplied = await getAppliedChangeIndexes(input.proposalId);
		for (const index of proposal.appliedChangeIndexes ?? []) {
			alreadyApplied.add(index);
		}

		// Does stored change `c` match approved `change`? (action + type
		// [forbidEpics-gated collapse] + title + parentFeature + the
		// forbidEpics-gated parentEpic skip.)
		const matchesStored = (c: ChangeItem, change: ChangeItem): boolean =>
			c.action === change.action &&
			typeForMatch(c.type) === typeForMatch(change.type) &&
			c.title.to === change.title.to &&
			(c.parentFeatureIdentifier ?? null) ===
				(change.parentFeatureIdentifier ?? null) &&
			// Parent-epic ids are nulled during epic normalization, so
			// skip that field ONLY when (a) we're in the channel-monitor
			// flow (`forbidEpics`) AND (b) the STORED side is a genuine
			// epic (Bug 1429) — a normalized feature has parentEpic null
			// and would never match a stored epic's value. For
			// AI_UPDATE_SIDEBAR (`!forbidEpics`) the full parentEpic
			// comparison always runs (strict matching). Gate on the raw
			// stored `c.type === "epic"`, NOT `typeForMatch(...)` (which
			// is also true for real features and would wrongly let two
			// distinct feature rows differing only by parentEpic cross-match).
			((forbidEpics && c.type === "epic") ||
				(c.parentEpicIdentifier ?? null) ===
					(change.parentEpicIdentifier ?? null));

		// Codex round 7: consumed-index assignment. The matcher was
		// stateless (a fresh `findIndex` per approved change), so when the
		// epic-tolerant collapse makes a stored `epic` and `feature`
		// (same action+title+parentFeature) match-equal, two approved
		// changes could both resolve to the SAME stored index — leaving
		// the other index unrecorded in `appliedChangeIndexes` and
		// replay-eligible. Assign each approved change the FIRST stored
		// index that matches AND hasn't already been claimed, so every
		// approved change maps to a DISTINCT stored index. (Same
		// action+title+parentFeature rows are interchangeable for
		// index-bookkeeping, so which-of-the-two is harmless.)
		const indexes = resolveApprovedChangeIndexes(
			proposalChanges,
			input.approvedChanges,
			input.approvedChangeIndexes,
			matchesStored,
		);
		const indexedChanges = input.approvedChanges.map(
			(change, position) => ({
				change,
				index: indexes[position]!,
				position,
			}),
		);

		// Refuse before the claim: an item another reviewer resolved.
		assertProposalItemsUnresolved({
			indexes,
			applied: alreadyApplied,
			sourceMetadata: proposal.sourceMetadata,
			allowApplied: proposal.status === "FAILED",
		});
		// An update whose target is not a work item in this project is left
		// out and stays in review, named in `heldBack`; the other items apply.
		const { heldBack, refusals: heldBackRefusals } =
			await holdBackInvalidUpdateTargets(
				input.projectId,
				indexedChanges
					.filter(({ index }) => !alreadyApplied.has(index))
					.map(({ change }) => change),
			);
		const approved = indexedChanges.filter(
			({ change }) => !heldBack.has(change),
		);
		const approvedChanges = approved.map(({ change }) => change);
		const approvedChangeIds = approved.map(({ position }) =>
			String(position),
		);
		const creates = approved.filter(
			({ change, index }) =>
				change.action === "create" && !alreadyApplied.has(index),
		);
		const updates = approved.filter(
			({ change, index }) =>
				change.action === "update" && !alreadyApplied.has(index),
		);

		// Preserve Slack's APPROVED finalization protocol while fencing concurrent approvals.
		const updateApplyWorkflowId = backlogApplyWorkflowId(input.projectId);
		const claimed = await claimPendingProposalWithReview({
			proposalId: input.proposalId,
			reviewedBy: user.id,
			applyWorkflowId: updateApplyWorkflowId,
			admitBacklog: true,
			expectedSourceMetadata: proposal.sourceMetadata,
			expectedProposal: proposal.proposal,
			claimStatus: "APPROVED",
			syncToPM:
				input.syncToPM ??
				!!(
					project.projectManagementMcpConfigId &&
					project.projectManagementContainerId
				),
			pmConfig:
				input.pmConfig ??
				(project.projectManagementMcpConfigId &&
				project.projectManagementContainerId
					? {
							mcpConfigId: project.projectManagementMcpConfigId,
							containerId: project.projectManagementContainerId,
						}
					: undefined),
			offeredListComplete: true,
			entries: buildProposalReviewEntries(
				proposalChanges,
				approved.map(({ position }) => submittedChanges[position]!),
				approved.map(({ index }) => index),
				input.pmSyncOverrides
					? remapPmSyncOverrides(
							input.pmSyncOverrides,
							approved.map(({ position }) => position),
						)
					: undefined,
			),
		});
		if (!claimed) {
			throw await lostClaimConflict(
				input.proposalId,
				APPROVABLE_PROPOSAL_STATUSES,
			);
		}

		const createdStoryIds: string[] = [];
		const createErrors: string[] = [];
		const freshlyApplied: number[] = [];

		// Title-collision dedup guard. Mirrors the AI Update sidebar guard
		// (PR #1137, `applyBacklogChanges`) and the Teams equivalent —
		// shared via `buildBacklogDedupGuard` so all three flows produce
		// the same equivalence class.
		const skipped: SkippedDuplicate[] = [];
		const dedupGuard = await buildBacklogDedupGuard(input.projectId);

		// Cumulative attachment warnings across every CREATE in this approval
		// loop. Persisted once at the end via `setPendingProposalAttachmentResult`
		// so the proposal-inbox UI's `⚠ M` chip reflects the apply-time outcome
		// (spec § 4.6 step 8, FR-22). Lazy-resolved Slack credentials: we only
		// pay the DB lookup + decrypt cost when the proposal actually carries
		// attachment refs.
		const cumulativeWarnings: AttachmentWarningRecord[] = [];
		const slackAttachmentRefs = collectSlackAttachmentRefs(
			proposal.sourceMetadata,
			proposal.id,
		);
		let slackAccessToken: string | null = null;
		let slackCredentialResolutionError: Error | null = null;
		const projectTakesPmPush = await canPushNewItemToPm(project);

		for (const { change, index, position } of creates) {
			// Gate for the initial PM push and the per-row auto-sync stamp:
			// the project's PM tool can take a push, the caller did not opt
			// out via `syncToPM: false`, and this item's own override does
			// not skip it.
			const syncsToPm =
				input.syncToPM !== false &&
				!input.pmSyncOverrides?.[position]?.skip &&
				projectTakesPmPush;
			try {
				// Title-collision dedup. Family inference mirrors the
				// kind-hint logic below so the guard checks the same family
				// the create lands in. The classifier inside
				// `createStoryFromProposal` may still flip kind after the
				// fact — matches the sidebar guard.
				const dedupFamily = inferDedupFamily(change);
				const collision = dedupGuard.findCollision(
					dedupFamily,
					change.title.to,
				);
				if (collision) {
					try {
						await recordProposalDuplicateResolution({
							proposalId: input.proposalId,
							changeIndex: index,
							existingEntityId: collision.existingId,
							existingEntityType:
								dedupFamily === "BUG" ? "bug" : "story",
						});
					} catch {
						logger.warn(
							"Failed to record proposal duplicate resolution",
							{
								proposalId: input.proposalId,
								changeIndex: index,
							},
						);
					}

					logger.warn(
						"[approvePendingProposal:slack] Skipping duplicate CREATE — title matches existing item",
						{
							proposalId: input.proposalId,
							changeIndex: index,
							family: dedupFamily,
							title: change.title.to,
							existingIdentifier: collision.existingIdentifier,
							existingId: collision.existingId,
						},
					);
					skipped.push({
						changeIndex: index,
						title: change.title.to,
						existingIdentifier: collision.existingIdentifier,
						existingId: collision.existingId,
					});
					freshlyApplied.push(index);
					await appendAppliedChangeIndexes(input.proposalId, [index]);
					continue;
				}

				const additionalContext = buildThreadTranscript(
					proposal.sourceMetadata,
					change.reasoning ?? proposal.summary ?? "",
				);
				const { reporterSourceUrl, reporterName } =
					buildSlackReporterInfo(proposal.sourceMetadata);
				// When the PM picks a kind in the approval UI we honor it
				// verbatim and skip the F-171 classifier. The label is derived
				// from the effective kind so the PM-sync work-item-type
				// mapping (Jira/ADO/Fizzy "Bug" vs "Story") matches the row.
				const overrideKind = change.kindOverride ?? undefined;
				const effectiveKindHint =
					overrideKind ?? (change.type === "bug" ? "BUG" : undefined);
				const labels =
					(overrideKind ??
						(change.type === "bug" ? "BUG" : "FEATURE")) === "BUG"
						? ["bug"]
						: [];
				if (overrideKind) {
					// Audit trail: PM corrected the classifier inline. Pairs
					// with the "classifier overrode caller-provided kind" log
					// inside createStoryFromProposal so we can reconstruct the
					// kind decision chain from logs alone.
					console.info(
						"[approvePendingProposal:slack] PM-supplied kindOverride honored — classifier bypassed",
						{
							proposalId: input.proposalId,
							changeIndex: index,
							changeType: change.type,
							overrideKind,
							title: change.title.to,
						},
					);
				}
				// When the reviewer opened this proposal, its body was already
				// drafted through the kind prompt at review time (lazy draft on
				// open). Persist that body verbatim instead of re-drafting from the
				// thread transcript at approve — that's the "draft right away, not
				// on ticket creation" behavior. Unopened / bulk-approved creates
				// draft from the transcript and analyzer body, retaining the latter
				// as the fallback if drafting fails.
				const isPredrafted =
					change.predrafted === true &&
					Boolean(
						change.description?.to || change.acceptanceCriteria?.to,
					);
				const predraftKind: "BUG" | "FEATURE" =
					overrideKind ?? (change.type === "bug" ? "BUG" : "FEATURE");
				const { story } = await createStoryFromProposal({
					projectId: input.projectId,
					organizationId,
					createdById: user.id,
					title: change.title.to,
					description: change.description?.to,
					acceptanceCriteria: change.acceptanceCriteria?.to,
					...(isPredrafted
						? {
								kind: predraftKind,
								skipClassifier: true,
								skipDrafting: true,
								bodyAlreadyDrafted: true,
								needsMoreInfo:
									change.needsMoreInfo ?? undefined,
							}
						: {
								kind: effectiveKindHint,
								skipClassifier: overrideKind !== undefined,
								additionalContext,
							}),
					priority: mapPriority(change.priority?.to),
					size: mapSize(change.size?.to),
					labels,
					draftingStage: "PLACEHOLDER",
					source: "APPROVED_PROPOSAL",
					// F-171: attribute the new story to its Slack origin so the
					// bug-lifecycle UI can deep-link back to the conversation.
					reporterSource: "SLACK",
					reporterSourceUrl,
					reporterName,
					// Record which proposal produced this item so the roadmap
					// can link back to it. Written inside the creating INSERT,
					// so an approved change can never lose its provenance.
					createdFromProposalId: input.proposalId,
					proposalApplicationKey: `proposal:${input.proposalId}:${index}`,
					// Persist the per-row PM-sync gate so later Fabric edits
					// also push to the PM tool (see `[[project_pm_sync_gate]]`).
					// Match the enqueue gate: stamp on whenever the row will
					// actually be PM-pushed (PM configured + not opted out).
					enablePmAutoSync: syncsToPm ? true : undefined,
				});
				try {
					await recordProposalApplication(
						db,
						{
							proposalId: input.proposalId,
							changeIndex: index,
							action: "create",
							createdEntityType:
								story.kind === "BUG" ? "bug" : "story",
							createdEntityId: story.id,
						},
						{ skipDuplicates: true },
					);
				} catch {
					logger.warn("Failed to record proposal application", {
						proposalId: input.proposalId,
						changeIndex: index,
					});
				}

				createdStoryIds.push(story.id);
				freshlyApplied.push(index);
				await appendAppliedChangeIndexes(input.proposalId, [index]);

				// Audit trail (AI Backlog change history) — the proposal content
				// is AI-generated, so attribute the create to the AI agent. Shows
				// as "AI" in the read-only Audit tab. Fire-and-forget.
				recordAuditFromRequest(context, {
					action: "story.created",
					category: "story",
					actor: {
						type: "agent",
						userId: user.id,
						nameSnapshot: "Fabric AI",
					},
					organizationId,
					projectId: input.projectId,
					resource: {
						type: "story",
						id: story.id,
						name: change.title.to,
					},
					metadata: {
						source: "APPROVED_PROPOSAL",
						reporterSource: "SLACK",
						kind: change.type,
					},
				});

				// Record on the in-batch dedup index so the analyzer's
				// occasional same-batch duplicate is caught on the next
				// iteration.
				dedupGuard.recordCreated(dedupFamily, change.title.to, {
					id: story.id,
					identifier: story.identifier,
				});

				// Chat-thread image attachments (spec § 4.6, § 8.6, FR-18,
				// FR-23). Only fires when the proposal carries Slack image
				// refs in `sourceMetadata.attachments`. Defense-in-depth
				// try/catch — `attachPendingMediaToStory` already catches its
				// own exceptions and never throws (FR-23), but a logger fault
				// or unexpected synchronous throw must NOT take down the
				// approve handler.
				if (slackAttachmentRefs.length > 0) {
					// Resolve the Slack bot token once per approval. The token
					// belongs to the channel-monitor owner (proposal.userId /
					// proposal.organizationId), not the approving user —
					// mirrors `fetch-thread-context.ts`.
					if (
						slackAccessToken === null &&
						slackCredentialResolutionError === null
					) {
						try {
							const tokenSubjectUserId =
								proposal.userId ?? user.id;
							const tokenSubjectOrgId =
								proposal.organizationId ??
								organizationId ??
								undefined;
							const creds = await getSlackCredentials(
								tokenSubjectUserId,
								tokenSubjectOrgId ?? undefined,
							);
							slackAccessToken = creds.accessToken;
						} catch (credErr) {
							slackCredentialResolutionError =
								credErr instanceof Error
									? credErr
									: new Error(
											"Failed to resolve Slack credentials",
										);
							logger.warn(
								"[chat-thread-attachments] slack credential lookup failed",
								{
									span: "chat-thread-attachments",
									step: "download",
									outcome: "failed",
									source: "slack",
									proposalId: proposal.id,
									projectId: input.projectId,
									storyId: story.id,
									errorName: redactErrorName(
										slackCredentialResolutionError,
									),
								},
							);
							// Record one warning per attachment ref so the UI
							// surfaces the failure mode (defense-in-depth —
							// the orchestrator would emit the same shape).
							for (const ref of slackAttachmentRefs) {
								cumulativeWarnings.push({
									source: "slack",
									refId: refIdOf(ref),
									reason: "scope_missing",
								});
							}
						}
					}

					// Even when the orchestrator never runs (credential lookup
					// failed), patch the story's description with the same
					// `## Attachments` warning line the orchestrator would have
					// emitted on a download failure (spec § 4.6 step 6, § 4.8).
					// Without this the `⚠ M` chip shows on the proposal card
					// but the reviewer who opens the story sees nothing about
					// the missing attachments — exactly what FR-23 (no silent
					// failure) is meant to prevent. Idempotent thanks to
					// `appendWarningLinesToAttachmentsBlock`'s `.includes`
					// dedup.
					if (slackCredentialResolutionError !== null) {
						const warningLines = formatAttachmentWarningLines(
							slackAttachmentRefs.map((ref) => ({
								source: "slack" as const,
								refId: refIdOf(ref),
								reason: "scope_missing" as const,
							})),
						);
						const baseDescription = story.description ?? "";
						const patchedDescription =
							appendWarningLinesToAttachmentsBlock(
								baseDescription,
								warningLines,
							);
						if (patchedDescription !== baseDescription) {
							try {
								await updateStory(
									story.id,
									input.projectId,
									{ description: patchedDescription },
									{
										userId: user.id,
										organizationId:
											organizationId ?? undefined,
										changedBy: user.id,
										changeDescription:
											"Record chat-thread attachment warnings (Slack credential lookup failed)",
										lastEditedByName: user.name ?? null,
										lastEditedSource: "AI_BACKLOG_UPDATE",
									},
								);
							} catch (patchErr) {
								logger.warn(
									"[chat-thread-attachments] patch_description",
									{
										span: "chat-thread-attachments",
										step: "patch_description",
										source: "slack",
										outcome: "failed",
										proposalId: proposal.id,
										projectId: input.projectId,
										storyId: story.id,
										errorName:
											patchErr instanceof Error
												? patchErr.name
												: "Unknown",
									},
								);
							}
						}
					}

					if (
						slackAccessToken !== null &&
						slackCredentialResolutionError === null
					) {
						const startedAt = Date.now();
						try {
							const { uploaded, warnings } =
								await attachPendingMediaToStory({
									proposal: {
										id: proposal.id,
										sourceMetadata:
											filterSourceMetadataForSlack(
												proposal.sourceMetadata,
												slackAttachmentRefs,
											),
									},
									story: {
										id: story.id,
										description: story.description ?? null,
									},
									source: "slack",
									accessToken: slackAccessToken,
									projectId: input.projectId,
									organizationId: organizationId ?? null,
									userId: user.id,
									userName: user.name ?? null,
									logger,
								});
							for (const w of warnings) {
								cumulativeWarnings.push(
									w as AttachmentWarningRecord,
								);
							}
							logger.info(
								"[chat-thread-attachments] approve_orchestrator",
								{
									span: "chat-thread-attachments",
									step: "approve_orchestrator",
									source: "slack",
									outcome: "success",
									proposalId: proposal.id,
									projectId: input.projectId,
									storyId: story.id,
									durationMs: Date.now() - startedAt,
									uploadedCount: uploaded.length,
									warningCount: warnings.length,
								},
							);
						} catch (err) {
							logger.warn(
								"[chat-thread-attachments] approve_orchestrator",
								{
									span: "chat-thread-attachments",
									step: "approve_orchestrator",
									source: "slack",
									outcome: "failed",
									proposalId: proposal.id,
									projectId: input.projectId,
									storyId: story.id,
									durationMs: Date.now() - startedAt,
									uploadedCount: 0,
									warningCount: 0,
									errorName: redactErrorName(err),
								},
							);
						}
					}
				}

				// Wire the initial PM push for newly-approved stories — mirrors
				// the Teams handler. Sync when `syncsToPm`: PM configured, the
				// caller hasn't opted out via `syncToPM: false`, and this item
				// is not skipped. `undefined` defaults to sync — matches the
				// user's promise that approvals on PM-configured projects reach
				// the PM tool.
				if (syncsToPm) {
					const itemTypeForEnqueue =
						story.kind === "BUG" ? "bug" : "story";
					try {
						const enqueueResult = await enqueuePmSync({
							itemId: story.id,
							itemType: itemTypeForEnqueue,
							projectId: input.projectId,
							userId: user.id,
							forceInitialPush: true,
							triggerSource: "auto-push",
						});
						logger.info(
							"[approvePendingProposal:slack] enqueued PM sync for created story",
							{
								proposalId: input.proposalId,
								storyId: story.id,
								changeIndex: index,
								enqueued: enqueueResult.enqueued,
								reason: enqueueResult.reason,
								workflowId: enqueueResult.workflowId,
							},
						);
					} catch (enqueueErr) {
						logger.warn(
							"[approvePendingProposal:slack] enqueuePmSync threw — story persisted without sync attempt",
							{
								proposalId: input.proposalId,
								storyId: story.id,
								changeIndex: index,
								errorName:
									enqueueErr instanceof Error
										? enqueueErr.name
										: "Unknown",
								message:
									enqueueErr instanceof Error
										? enqueueErr.message
										: String(enqueueErr),
							},
						);
					}
				}
			} catch (err) {
				const msg =
					err instanceof Error
						? isDatabaseError(err)
							? describeSyncErrorForUser(err)
							: redactDatabaseErrorText(
									describeSyncErrorForUser(err),
									unwrapPmSyncError(err).errorClass,
								)
						: "Failed to create story from proposal";
				console.error(
					"[approvePendingProposal:slack] create failed:",
					msg,
					err,
				);
				createErrors.push(msg);
				break;
			}
		}

		// Persist the apply-time warning ledger once per approval (spec § 4.6
		// step 8). Idempotent: if the proposal has no warnings AND no prior
		// warnings, the query is a no-op write.
		if (slackAttachmentRefs.length > 0) {
			try {
				await setPendingProposalAttachmentResult(
					input.proposalId,
					cumulativeWarnings,
				);
				logger.info("[chat-thread-attachments] persist_warnings", {
					span: "chat-thread-attachments",
					step: "persist_warnings",
					source: "slack",
					outcome: "success",
					proposalId: proposal.id,
					projectId: input.projectId,
					warningCount: cumulativeWarnings.length,
				});
			} catch (err) {
				// Persist failure does NOT block the approval. The user-facing
				// approve response must succeed even when the warning ledger
				// can't be written (FR-23).
				logger.warn("[chat-thread-attachments] persist_warnings", {
					span: "chat-thread-attachments",
					step: "persist_warnings",
					source: "slack",
					outcome: "failed",
					proposalId: proposal.id,
					projectId: input.projectId,
					errorName: redactErrorName(err),
				});
			}
		}

		if (createErrors.length > 0) {
			// Classify the first reported error so the inbox + roadmap banner
			// can show plain-English copy. Database details stay in server logs.
			const joinedErrors = createErrors.join("\n");
			const classified = unwrapPmSyncError(
				new Error(createErrors[0] ?? "create failed"),
			);
			await markPendingProposalFailed(input.proposalId, {
				errorClass: classified.errorClass,
				errorMessage: redactDatabaseErrorText(
					classified.message,
					classified.errorClass,
				),
				rawApplyError: joinedErrors,
			});
			return {
				approvedChangeIds,
				createdStoryIds,
				updateWorkflowId: null,
				status: "failed" as const,
				remainingChangeCount: null,
				errors: createErrors,
				skipped,
				heldBack: heldBackRefusals,
			};
		}

		// Monitored-channel proposals are "capture as-is": the analyzer only ever
		// proposes CREATE changes (allowUpdates:false) — it never suggests updating
		// an existing ticket. But genuine near-duplicates are still surfaced for the
		// reviewer: the exact-title guard above already drops title collisions, and
		// this runs semantic duplicate detection over the just-created stories so
		// different-title lookalikes get flagged as PENDING StoryDuplicateLinks →
		// the roadmap "Possible duplicate" chip + Merge/Dismiss dialog (a flag for
		// the PM, NOT an auto-merge). Fire-and-forget, retried Temporal workflow.
		if (createdStoryIds.length > 0) {
			await triggerDuplicateDetection({
				projectId: input.projectId,
				userId: user.id,
				organizationId,
				targetStoryIds: createdStoryIds,
			});
		}

		let updateWorkflowId: string | null = null;
		if (updates.length > 0) {
			// The workflow reads overrides by position in the `approvedChanges`
			// it receives, so move each from its submitted position.
			const updatePmSyncOverrides = input.pmSyncOverrides
				? remapPmSyncOverrides(
						input.pmSyncOverrides,
						updates.map(({ position }) => position),
					)
				: {};
			try {
				const { getTemporalClient } = await import("@repo/temporal");
				const client = await getTemporalClient();
				const workflowId =
					updateApplyWorkflowId ??
					backlogApplyWorkflowId(input.projectId);
				const handle = await client.workflow.start(
					"backlogApplyChangesWorkflow",
					withCorrelationMemo({
						taskQueue: "ai-chat",
						workflowId,
						args: [
							{
								projectId: input.projectId,
								userId: user.id,
								approvedByName: user.name ?? null,
								// A person clicked and waits for this: it may run on their own ChatGPT plan (Fizzy #2770).
								planEligible: true,
								organizationId:
									organizationId ??
									project.organizationId ??
									undefined,
								approvedChanges: updates.map((u) => u.change),
								approvedChangeIndexes: updates.map(
									(u) => u.index,
								),
								pendingProposalId: input.proposalId,
								syncToPM: input.syncToPM,
								...(Object.keys(updatePmSyncOverrides).length >
								0
									? { pmSyncOverrides: updatePmSyncOverrides }
									: {}),
								// Bug 1429 / Codex round 4: gated on proposal.source
								// (computed above). Always true for Slack's own
								// endpoint (SLACK_CHANNEL only), but gated for
								// symmetry with the Teams procedure.
								forbidEpics,
								pmConfig: input.pmConfig
									? {
											...input.pmConfig,
											containerName:
												project.projectManagementContainerName ??
												undefined,
										}
									: undefined,
							},
						],
					}),
				);
				updateWorkflowId = handle.workflowId;
				// Stamp only the still-approved row; a fast finalize may have moved it on.
				try {
					await markProposalApplyDispatched({
						proposalId: input.proposalId,
						applyWorkflowId: updateWorkflowId,
						mode: "approved",
					});
				} catch (persistErr) {
					console.error(
						"[approvePendingProposal:slack] failed to stamp apply dispatch (non-fatal):",
						persistErr,
					);
				}
			} catch (err) {
				const msg =
					err instanceof Error
						? isDatabaseError(err)
							? describeSyncErrorForUser(err)
							: redactDatabaseErrorText(
									err.message,
									unwrapPmSyncError(err).errorClass,
								)
						: "Failed to start backlog apply workflow";
				console.error(
					"[approvePendingProposal:slack] apply workflow start failed:",
					msg,
					err,
				);
				// Same classifier the workflow uses on FAILED transitions so
				// inbox + banner copy stays consistent across error paths.
				const classified = unwrapPmSyncError(err);
				await markPendingProposalFailed(input.proposalId, {
					errorClass: classified.errorClass,
					errorMessage: redactDatabaseErrorText(
						classified.message,
						classified.errorClass,
					),
					rawApplyError: msg,
				});
				return {
					approvedChangeIds,
					createdStoryIds,
					updateWorkflowId: null,
					status: "failed" as const,
					remainingChangeCount: null,
					errors: [msg],
					skipped,
					heldBack: heldBackRefusals,
				};
			}
		}

		// "dispatched" while the update workflow runs (it settles the proposal,
		// so nothing is counted yet); "pending" when the proposal went back to
		// review because some of its items are still undecided.
		let finalStatus: "applied" | "pending" | "dispatched" = "dispatched";
		let remainingChangeCount: number | null = null;
		if (!updateWorkflowId) {
			const settled = await settleCreatesOnlyApply({
				proposalId: input.proposalId,
			});
			finalStatus = settled.status;
			remainingChangeCount = settled.remainingChangeCount;
		}

		// Server-authoritative override log: the reviewer accepted this proposal.
		// If it carries unresolved decision-contradiction findings, record one
		// immutable row per conflicting decision. Flag-gated + best-effort inside
		// the helper; only reached on the success path (failures returned above).
		// Filter to findings whose change was actually approved+applied (title
		// correlation against `approvedChanges`, mirroring the AI-Update apply
		// path) — a reviewer who DESELECTED the conflicting change logs no
		// override for it.
		const persistedPrecheck = extractDecisionPrecheck(
			(proposal.sourceMetadata as Record<string, unknown> | null)
				?.decisionPrecheck,
		);
		recordDecisionOverridesAccepted(context, {
			projectId: input.projectId,
			organizationId,
			surface: "backlog_proposal",
			artifactType: "pending_backlog_proposal",
			artifactId: proposal.id,
			precheck: persistedPrecheck
				? filterFindingsToApprovedChanges(
						persistedPrecheck,
						approvedChanges,
					)
				: persistedPrecheck,
			resolveSnapshot: (finding) =>
				backlogChangeSnapshot(proposalChanges, finding),
		});

		return {
			approvedChangeIds,
			createdStoryIds,
			updateWorkflowId,
			status: finalStatus,
			remainingChangeCount,
			errors: createErrors,
			skipped,
			heldBack: heldBackRefusals,
		};
	});
