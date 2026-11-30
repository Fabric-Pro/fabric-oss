/**
 * Focused tests for the Slack `approve-pending-proposal` procedure's NEW
 * PM-sync auto-enqueue behavior. Mirror of the Teams test — Slack handler is
 * structurally identical (per PRs #1232 / #1238).
 *
 * Bug fix: approving a Slack channel-monitor proposal called
 * `createStoryFromProposal` directly in a loop but never enqueued PM sync,
 * so approved proposals never reached Fizzy/Jira/etc.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { PROPOSAL_REVIEW_MAX_CHANGES } from "../../backlog/proposal-review";

const { handlers, mocks, schemas } = vi.hoisted(() => {
	const handlers: Record<string, (...args: unknown[]) => unknown> = {};
	const schemas: Record<string, z.ZodType> = {};
	const mocks = {
		workflowStart: vi.fn(),
		getPendingBacklogProposal: vi.fn(),
		markPendingProposalApproved: vi.fn(),
		settleCreatesOnlyApply: vi.fn(),
		markPendingProposalFailed: vi.fn(),
		appendAppliedChangeIndexes: vi.fn(),
		recordProposalApplication: vi.fn(),
		recordProposalDuplicateResolution: vi.fn(),
		markProposalApplyDispatched: vi.fn(),
		setPendingProposalAttachmentResult: vi.fn(),
		markPendingProposalRejected: vi.fn(),
		projectFindUnique: vi.fn(),
		mcpServerFindUnique: vi.fn(async () => null),
		featureFindFirst: vi.fn(),
		createStoryFromProposal: vi.fn(),
		attachPendingMediaToStory: vi.fn(),
		getSlackCredentials: vi.fn(),
		uploadFile: vi.fn(),
		enqueuePmSync: vi.fn(),
		loggerWarn: vi.fn(),
		loggerInfo: vi.fn(),
		loggerError: vi.fn(),
		loggerDebug: vi.fn(),
	};
	return { handlers, mocks, schemas };
});

/** The update-target check's ticket query: Fabric ids sit in `OR`. */
type TargetQuery = { where: { OR?: { id?: { in: string[] } }[] } };

vi.mock("@repo/database", () => ({
	getPendingBacklogProposal: mocks.getPendingBacklogProposal,
	markPendingProposalApproved: mocks.markPendingProposalApproved,
	claimPendingProposalWithReview: mocks.markPendingProposalApproved,
	getAppliedChangeIndexes: vi.fn(async () => new Set<number>()),
	readRejectedChangeIndexes: () => [],
	settleCreatesOnlyApply: mocks.settleCreatesOnlyApply,
	markPendingProposalFailed: mocks.markPendingProposalFailed,
	appendAppliedChangeIndexes: mocks.appendAppliedChangeIndexes,
	recordProposalApplication: mocks.recordProposalApplication,
	recordProposalDuplicateResolution: mocks.recordProposalDuplicateResolution,
	markProposalApplyDispatched: mocks.markProposalApplyDispatched,
	setPendingProposalAttachmentResult:
		mocks.setPendingProposalAttachmentResult,
	markPendingProposalRejected: mocks.markPendingProposalRejected,
	updateStory: vi.fn().mockResolvedValue(undefined),
	isPmServerIdKeySentinel: (id: string) => id.startsWith("key:"),
	readPmServerIdKeySentinel: (id: string) => id.slice("key:".length),
	db: {
		project: { findUnique: mocks.projectFindUnique },
		mCPServer: { findUnique: mocks.mcpServerFindUnique },
		feature: { findFirst: mocks.featureFindFirst },
		// Every update target is a ticket of the project.
		userStory: {
			findMany: vi.fn(async ({ where }: TargetQuery) =>
				(where.OR ?? [])
					.flatMap((clause) => clause.id?.in ?? [])
					.map((id) => ({
						id,
						identifier: "EX-1",
						title: "Example ticket",
						externalId: null,
					})),
			),
		},
	},
	normalizeBacklogTitle: (title: string) =>
		title
			.toLowerCase()
			.trim()
			.replace(/^\[bug\]\s+/i, "")
			.trim(),
	buildBacklogDedupGuard: vi.fn().mockResolvedValue({
		findCollision: () => null,
		recordCreated: () => {},
	}),
	inferDedupFamily: (change: {
		kindOverride?: string | null;
		type: string;
	}) =>
		change.kindOverride === "BUG" || change.type === "bug"
			? "BUG"
			: "FEATURE",
}));

vi.mock("@repo/temporal", async () => ({
	unwrapPmSyncError: (
		await import(
			"../../../../../../temporal/src/workflows/pm-sync-error-unwrap"
		)
	).unwrapPmSyncError,
	createStoryFromProposal: mocks.createStoryFromProposal,
	// Fire-and-forget duplicate detection enqueued after the create loop (flags
	// "Possible duplicate"); stub the trigger so it's a no-op in this test.
	triggerDuplicateDetection: vi.fn(async () => ({
		workflowId: "dup-detect-test",
	})),
	getTemporalClient: vi.fn().mockResolvedValue({
		workflow: { start: mocks.workflowStart },
	}),
}));

vi.mock("@repo/temporal/activities", () => ({
	mapPriority: (v: string | undefined) => v ?? "MEDIUM",
	mapSize: (v: string | undefined) => v ?? "M",
}));

vi.mock("../../../lib/attach-pending-media-to-story", () => ({
	attachPendingMediaToStory: mocks.attachPendingMediaToStory,
	formatAttachmentWarningLines: () => [],
	appendWarningLinesToAttachmentsBlock: (description: string) => description,
}));

vi.mock("@repo/integrations/slack", () => ({
	getSlackCredentials: mocks.getSlackCredentials,
}));

vi.mock("@repo/storage", () => ({
	uploadFile: mocks.uploadFile,
}));

vi.mock("@repo/logs", () => ({
	logger: {
		warn: mocks.loggerWarn,
		info: mocks.loggerInfo,
		error: mocks.loggerError,
		debug: mocks.loggerDebug,
	},
}));

vi.mock("../../../../../lib/temporal-correlation", () => ({
	withCorrelationMemo: (input: unknown) => input,
}));

vi.mock("../../../../../orpc/procedures", () => {
	function makeChainable(handlerSlot: string) {
		const chainable: Record<string, unknown> = {};
		Object.assign(chainable, {
			use: () => chainable,
			route: () => chainable,
			input: (schema: z.ZodType) => {
				schemas[handlerSlot] = schema;
				return chainable;
			},
			output: () => chainable,
			handler: (fn: (...args: unknown[]) => unknown) => {
				handlers[handlerSlot] = fn;
				return { _handler: fn };
			},
		});
		return chainable;
	}
	let nextSlot = "approve";
	return {
		get tenantProtectedProcedure() {
			const slot = nextSlot;
			nextSlot = nextSlot === "approve" ? "reject" : slot;
			return makeChainable(slot);
		},
		Permissions: new Proxy({}, { get: (_t, p) => String(p) }),
		requirePermission: () => (c: unknown) => c,
		requireProjectPermission: () => (c: unknown) => c,
		resolveOrganizationId: (organizationId: string | null | undefined) =>
			organizationId ?? null,
	};
});

vi.mock("../../../lib/enqueue-pm-sync", () => ({
	enqueuePmSync: mocks.enqueuePmSync,
}));

import "../approve-pending-proposal";

const PROJECT_ID = "proj-slack-pm-1";
const PROPOSAL_ID = "proposal-slack-pm-1";
const TARGET_STORY_ID = "c0000000000000000000000001";
const APPROVER_ID = "approver-slack-pm-1";
const PROPOSAL_OWNER_ID = "monitor-owner-slack-pm-1";
const ORG_ID = "org-slack-pm-1";
const PM_CONFIG_ID = "mcp-cfg-jira-1";
const PM_CONTAINER_ID = "container-jira-1";

const CHANGE_BUG = {
	action: "create" as const,
	type: "bug" as const,
	title: { to: "Payments failing in checkout" },
	reasoning: "Reported in #cs-alerts",
	sourceContext: "teams_messages" as const,
};

function makeProposalRow(opts: { changes: (typeof CHANGE_BUG)[] }) {
	return {
		id: PROPOSAL_ID,
		projectId: PROJECT_ID,
		userId: PROPOSAL_OWNER_ID,
		organizationId: ORG_ID,
		status: "PENDING" as const,
		sourceMetadata: {
			workspaceDomain: "fabricorg",
			channelId: "C0001",
			threadTs: "1234567890.123456",
			channelName: "cs-alerts",
		},
		appliedChangeIndexes: [],
		proposal: { changes: opts.changes },
		summary: opts.changes[0]?.title.to ?? "Sample",
	};
}

const APPROVAL_CTX = {
	user: { id: APPROVER_ID },
	session: { id: "session-slack-pm-1", activeOrganizationId: ORG_ID },
};

beforeEach(() => {
	vi.clearAllMocks();

	mocks.projectFindUnique.mockResolvedValue({
		id: PROJECT_ID,
		organizationId: ORG_ID,
		projectManagementContainerName: "Sprint 12",
		projectManagementMcpConfigId: PM_CONFIG_ID,
		projectManagementContainerId: PM_CONTAINER_ID,
	});
	mocks.featureFindFirst.mockResolvedValue(null);
	mocks.appendAppliedChangeIndexes.mockResolvedValue(undefined);
	mocks.markPendingProposalApproved.mockResolvedValue(true);
	mocks.settleCreatesOnlyApply.mockResolvedValue({
		status: "applied",
		remainingChangeCount: 0,
	});
	mocks.markPendingProposalFailed.mockResolvedValue(undefined);

	mocks.createStoryFromProposal.mockImplementation(
		async (params: { title: string }) => ({
			story: {
				id: `story-${params.title.toLowerCase().replace(/\s+/g, "-")}`,
				identifier: "F-300",
				kind: "BUG",
				description: null,
			},
			aiDrafted: false,
		}),
	);
	mocks.attachPendingMediaToStory.mockResolvedValue({
		uploaded: [],
		warnings: [],
	});
	mocks.enqueuePmSync.mockResolvedValue({
		enqueued: true,
		workflowId: "wf-test-slack",
	});
});

describe("approvePendingProposal (Slack) — PM sync auto-enqueue on CREATE", () => {
	it("preserves the merge annotations in the actual approval input", () => {
		// `structurePreserved` tells the apply activity the analysis pass already
		// merged this body; stripping it makes apply merge the body a second time.
		const annotations = {
			bodyMergeDeferred: true,
			bodyMergeFallback: true,
			structurePreserved: true,
		};
		expect(
			schemas.approve.parse({
				projectId: PROJECT_ID,
				proposalId: PROPOSAL_ID,
				approvedChanges: [
					{
						...CHANGE_BUG,
						action: "update",
						...annotations,
					},
				],
			}),
		).toMatchObject({ approvedChanges: [annotations] });
	});

	it("enqueues PM sync per CREATE when syncToPM=true and PM is configured", async () => {
		mocks.getPendingBacklogProposal.mockResolvedValueOnce(
			makeProposalRow({ changes: [CHANGE_BUG] }),
		);

		const result = (await handlers.approve?.({
			input: {
				projectId: PROJECT_ID,
				organizationId: ORG_ID,
				proposalId: PROPOSAL_ID,
				approvedChanges: [CHANGE_BUG],
				syncToPM: true,
				pmConfig: {
					mcpConfigId: PM_CONFIG_ID,
					containerId: PM_CONTAINER_ID,
				},
			},
			context: APPROVAL_CTX,
		})) as { status: string; createdStoryIds: string[] };

		expect(result.status).toBe("applied");
		expect(result.createdStoryIds).toHaveLength(1);
		expect(mocks.createStoryFromProposal).toHaveBeenCalledWith(
			expect.objectContaining({
				proposalApplicationKey: `proposal:${PROPOSAL_ID}:0`,
			}),
		);

		expect(mocks.recordProposalApplication).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				proposalId: PROPOSAL_ID,
				changeIndex: 0,
				action: "create",
				createdEntityId: result.createdStoryIds[0],
			}),
			{ skipDuplicates: true },
		);

		const csfpArg = mocks.createStoryFromProposal.mock.calls[0]?.[0] as {
			enablePmAutoSync?: boolean;
		};
		expect(csfpArg.enablePmAutoSync).toBe(true);

		expect(mocks.enqueuePmSync).toHaveBeenCalledTimes(1);
		expect(mocks.enqueuePmSync).toHaveBeenCalledWith(
			expect.objectContaining({
				itemId: result.createdStoryIds[0],
				itemType: "bug",
				projectId: PROJECT_ID,
				userId: APPROVER_ID,
				forceInitialPush: true,
				triggerSource: "auto-push",
			}),
		);
	});

	it("enqueues PM sync when syncToPM is OMITTED and PM is configured (default-on behavior)", async () => {
		mocks.getPendingBacklogProposal.mockResolvedValueOnce(
			makeProposalRow({ changes: [CHANGE_BUG] }),
		);

		await handlers.approve?.({
			input: {
				projectId: PROJECT_ID,
				organizationId: ORG_ID,
				proposalId: PROPOSAL_ID,
				approvedChanges: [CHANGE_BUG],
				// syncToPM intentionally omitted
			},
			context: APPROVAL_CTX,
		});

		expect(mocks.enqueuePmSync).toHaveBeenCalledTimes(1);
		const csfpArg = mocks.createStoryFromProposal.mock.calls[0]?.[0] as {
			enablePmAutoSync?: boolean;
		};
		expect(csfpArg.enablePmAutoSync).toBe(true);
	});

	it("does NOT enqueue PM sync when syncToPM=false (explicit opt-out)", async () => {
		mocks.getPendingBacklogProposal.mockResolvedValueOnce(
			makeProposalRow({ changes: [CHANGE_BUG] }),
		);

		await handlers.approve?.({
			input: {
				projectId: PROJECT_ID,
				organizationId: ORG_ID,
				proposalId: PROPOSAL_ID,
				approvedChanges: [CHANGE_BUG],
				syncToPM: false,
			},
			context: APPROVAL_CTX,
		});

		expect(mocks.enqueuePmSync).not.toHaveBeenCalled();
		const csfpArg = mocks.createStoryFromProposal.mock.calls[0]?.[0] as {
			enablePmAutoSync?: boolean;
		};
		expect(csfpArg.enablePmAutoSync).toBeUndefined();
	});

	it("does NOT enqueue when project has no PM configured", async () => {
		mocks.projectFindUnique.mockResolvedValueOnce({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			projectManagementContainerName: null,
			projectManagementMcpConfigId: null,
			projectManagementContainerId: null,
		});
		mocks.getPendingBacklogProposal.mockResolvedValueOnce(
			makeProposalRow({ changes: [CHANGE_BUG] }),
		);

		await handlers.approve?.({
			input: {
				projectId: PROJECT_ID,
				organizationId: ORG_ID,
				proposalId: PROPOSAL_ID,
				approvedChanges: [CHANGE_BUG],
				syncToPM: true,
			},
			context: APPROVAL_CTX,
		});

		expect(mocks.enqueuePmSync).not.toHaveBeenCalled();
	});

	it("enqueues PM sync for a GitLab project reached through REST, with no MCP config", async () => {
		mocks.projectFindUnique.mockResolvedValueOnce({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			projectManagementContainerName: "example-group/example-project",
			projectManagementMcpConfigId: null,
			projectManagementMcpServerId: "key:gitlab-official",
			projectManagementContainerId: PM_CONTAINER_ID,
		});
		mocks.getPendingBacklogProposal.mockResolvedValueOnce(
			makeProposalRow({ changes: [CHANGE_BUG] }),
		);

		await handlers.approve?.({
			input: {
				projectId: PROJECT_ID,
				organizationId: ORG_ID,
				proposalId: PROPOSAL_ID,
				approvedChanges: [CHANGE_BUG],
				syncToPM: true,
			},
			context: APPROVAL_CTX,
		});

		expect(mocks.enqueuePmSync).toHaveBeenCalledTimes(1);
		const csfpArg = mocks.createStoryFromProposal.mock.calls[0]?.[0] as {
			enablePmAutoSync?: boolean;
		};
		expect(csfpArg.enablePmAutoSync).toBe(true);
	});

	it("enqueues PM sync for a GitLab project whose server is stored as a catalog row id", async () => {
		mocks.projectFindUnique.mockResolvedValueOnce({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			projectManagementContainerName: "example-group/example-project",
			projectManagementMcpConfigId: null,
			projectManagementMcpServerId: "server-row-gitlab",
			projectManagementContainerId: PM_CONTAINER_ID,
		});
		mocks.mcpServerFindUnique.mockResolvedValueOnce({
			key: "gitlab-official",
		});
		mocks.getPendingBacklogProposal.mockResolvedValueOnce(
			makeProposalRow({ changes: [CHANGE_BUG] }),
		);

		await handlers.approve?.({
			input: {
				projectId: PROJECT_ID,
				organizationId: ORG_ID,
				proposalId: PROPOSAL_ID,
				approvedChanges: [CHANGE_BUG],
				syncToPM: true,
			},
			context: APPROVAL_CTX,
		});

		expect(mocks.enqueuePmSync).toHaveBeenCalledTimes(1);
		const csfpArg = mocks.createStoryFromProposal.mock.calls[0]?.[0] as {
			enablePmAutoSync?: boolean;
		};
		expect(csfpArg.enablePmAutoSync).toBe(true);
	});

	it("does NOT enqueue for a selected container with no MCP config outside GitLab", async () => {
		mocks.projectFindUnique.mockResolvedValueOnce({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			projectManagementContainerName: "Sprint 12",
			projectManagementMcpConfigId: null,
			projectManagementMcpServerId: "server-row-github",
			projectManagementContainerId: PM_CONTAINER_ID,
		});
		mocks.mcpServerFindUnique.mockResolvedValueOnce({
			key: "github-remote",
		});
		mocks.getPendingBacklogProposal.mockResolvedValueOnce(
			makeProposalRow({ changes: [CHANGE_BUG] }),
		);

		await handlers.approve?.({
			input: {
				projectId: PROJECT_ID,
				organizationId: ORG_ID,
				proposalId: PROPOSAL_ID,
				approvedChanges: [CHANGE_BUG],
				syncToPM: true,
			},
			context: APPROVAL_CTX,
		});

		expect(mocks.enqueuePmSync).not.toHaveBeenCalled();
		const csfpArg = mocks.createStoryFromProposal.mock.calls[0]?.[0] as {
			enablePmAutoSync?: boolean;
		};
		expect(csfpArg.enablePmAutoSync).toBeUndefined();
	});

	it("logs and continues when enqueuePmSync throws", async () => {
		mocks.getPendingBacklogProposal.mockResolvedValueOnce(
			makeProposalRow({ changes: [CHANGE_BUG] }),
		);
		mocks.enqueuePmSync.mockRejectedValueOnce(
			new Error("Temporal unreachable"),
		);

		const result = (await handlers.approve?.({
			input: {
				projectId: PROJECT_ID,
				organizationId: ORG_ID,
				proposalId: PROPOSAL_ID,
				approvedChanges: [CHANGE_BUG],
				syncToPM: true,
				pmConfig: {
					mcpConfigId: PM_CONFIG_ID,
					containerId: PM_CONTAINER_ID,
				},
			},
			context: APPROVAL_CTX,
		})) as { status: string; createdStoryIds: string[] };

		expect(result.status).toBe("applied");
		expect(result.createdStoryIds).toHaveLength(1);

		const warnedAboutEnqueue = mocks.loggerWarn.mock.calls.some((call) => {
			const meta = call[1] as Record<string, unknown> | undefined;
			return (
				typeof call[0] === "string" &&
				call[0].includes("enqueuePmSync threw") &&
				meta?.storyId === result.createdStoryIds[0]
			);
		});
		expect(warnedAboutEnqueue).toBe(true);
	});
});

// `pmSyncOverrides` is keyed by position in the submitted `approvedChanges`.
describe("approvePendingProposal (Slack) — per-item PM sync overrides", () => {
	const SECOND_BUG = { ...CHANGE_BUG, title: { to: "Second bug" } };
	const FIRST_UPDATE = {
		...CHANGE_BUG,
		action: "update" as const,
		existingId: TARGET_STORY_ID,
		title: { to: "First update" },
	};
	const SECOND_UPDATE = {
		...CHANGE_BUG,
		action: "update" as const,
		existingId: "c0000000000000000000000002",
		title: { to: "Second update" },
	};

	it("skips the initial PM push and the auto-sync stamp only for the skipped create", async () => {
		mocks.getPendingBacklogProposal.mockResolvedValueOnce(
			makeProposalRow({ changes: [CHANGE_BUG, SECOND_BUG] }),
		);

		const result = (await handlers.approve?.({
			input: {
				projectId: PROJECT_ID,
				organizationId: ORG_ID,
				proposalId: PROPOSAL_ID,
				approvedChanges: [CHANGE_BUG, SECOND_BUG],
				approvedChangeIndexes: [0, 1],
				syncToPM: true,
				pmSyncOverrides: { "1": { skip: true } },
			},
			context: APPROVAL_CTX,
		})) as { status: string; createdStoryIds: string[] };

		expect(result.createdStoryIds).toEqual([
			"story-payments-failing-in-checkout",
			"story-second-bug",
		]);
		const stamps = mocks.createStoryFromProposal.mock.calls.map((call) => {
			const arg = call[0] as {
				title: string;
				enablePmAutoSync?: boolean;
			};
			return [arg.title, arg.enablePmAutoSync];
		});
		expect(stamps).toEqual([
			["Payments failing in checkout", true],
			["Second bug", undefined],
		]);
		expect(mocks.enqueuePmSync).toHaveBeenCalledTimes(1);
		expect(mocks.enqueuePmSync).toHaveBeenCalledWith(
			expect.objectContaining({
				itemId: "story-payments-failing-in-checkout",
			}),
		);
		// The review keeps the skip, so a retry of a failed apply honours it.
		const entries = mocks.markPendingProposalApproved.mock.calls[0]?.[0]
			.entries as { pmSyncOverride?: unknown }[];
		expect(entries.map((entry) => entry.pmSyncOverride)).toEqual([
			undefined,
			{ skip: true },
		]);
	});

	it("re-keys an update's override to its position in the workflow's approvedChanges", async () => {
		mocks.getPendingBacklogProposal.mockResolvedValueOnce(
			makeProposalRow({
				changes: [
					CHANGE_BUG,
					FIRST_UPDATE,
					SECOND_UPDATE,
				] as unknown as (typeof CHANGE_BUG)[],
			}),
		);
		mocks.workflowStart.mockImplementationOnce(async (_name, options) => ({
			workflowId: options.workflowId,
		}));

		await handlers.approve?.({
			input: {
				projectId: PROJECT_ID,
				organizationId: ORG_ID,
				proposalId: PROPOSAL_ID,
				approvedChanges: [CHANGE_BUG, FIRST_UPDATE, SECOND_UPDATE],
				approvedChangeIndexes: [0, 1, 2],
				syncToPM: true,
				pmSyncOverrides: { "0": { skip: true }, "2": { skip: true } },
			},
			context: APPROVAL_CTX,
		});

		expect(mocks.enqueuePmSync).not.toHaveBeenCalled();
		const workflowInput = mocks.workflowStart.mock.calls[0]?.[1].args[0];
		expect(workflowInput).toMatchObject({
			approvedChanges: [FIRST_UPDATE, SECOND_UPDATE],
			approvedChangeIndexes: [1, 2],
		});
		expect(workflowInput.pmSyncOverrides).toEqual({ 1: { skip: true } });
	});

	it("sends no pmSyncOverrides to the workflow when no update is overridden", async () => {
		mocks.getPendingBacklogProposal.mockResolvedValueOnce(
			makeProposalRow({
				changes: [
					CHANGE_BUG,
					FIRST_UPDATE,
				] as unknown as (typeof CHANGE_BUG)[],
			}),
		);
		mocks.workflowStart.mockImplementationOnce(async (_name, options) => ({
			workflowId: options.workflowId,
		}));

		await handlers.approve?.({
			input: {
				projectId: PROJECT_ID,
				organizationId: ORG_ID,
				proposalId: PROPOSAL_ID,
				approvedChanges: [CHANGE_BUG, FIRST_UPDATE],
				approvedChangeIndexes: [0, 1],
				syncToPM: true,
				pmSyncOverrides: { "0": { skip: true } },
			},
			context: APPROVAL_CTX,
		});

		expect(
			mocks.workflowStart.mock.calls[0]?.[1].args[0],
		).not.toHaveProperty("pmSyncOverrides");
	});
});

describe("approvePendingProposal (Slack) — ROADMAP_RECOMMENDATION refusal", () => {
	it("refuses a roadmap-recommendation batch with BAD_REQUEST and creates nothing", async () => {
		mocks.getPendingBacklogProposal.mockResolvedValueOnce({
			...makeProposalRow({ changes: [CHANGE_BUG] }),
			source: "ROADMAP_RECOMMENDATION",
		});

		await expect(
			handlers.approve?.({
				input: {
					projectId: PROJECT_ID,
					organizationId: ORG_ID,
					proposalId: PROPOSAL_ID,
					approvedChanges: [CHANGE_BUG],
				},
				context: APPROVAL_CTX,
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(mocks.createStoryFromProposal).not.toHaveBeenCalled();
	});
});

describe("approval failure messages", () => {
	it.each([
		[
			Object.assign(new Error("raw provider auth detail"), {
				name: "ChatGptPlanAuthError",
			}),
			"Your ChatGPT connection needs to be reconnected. Reconnect it, or switch this organization to organization API billing.",
		],
		[
			Object.assign(new Error("raw usage detail"), {
				name: "SubscriptionPlanExhaustedError",
			}),
			"Your ChatGPT plan has no usage left. Wait for its limit to reset, then try again.",
		],
		[
			Object.assign(new Error("Choose another model in settings."), {
				name: "ChatGptPlanModelNotServedError",
			}),
			"Choose another model in settings.",
		],
		[
			Object.assign(new Error("Raise the AI usage limit in settings."), {
				name: "AiUsageLimitExceededError",
			}),
			"Raise the AI usage limit in settings.",
		],

		[
			Object.assign(
				new Error(
					"Invalid `prisma.story.update()` invocation in /app/x.ts: Timed out fetching a new connection from the connection pool",
				),
				{ name: "PrismaClientKnownRequestError", code: "P2024" },
			),
			"database error P2024",
		],
		[new Error("boom"), "boom"],
		[
			new Error("Activity task failed", {
				cause: Object.assign(
					new Error("Connection pool unavailable at /app/x.ts"),
					{ name: "PrismaClientKnownRequestError" },
				),
			}),
			"database error",
		],
		["failure", "Failed to create story from proposal"],
	])(
		"persists and returns safe create failure text for %s",
		async (error, expected) => {
			mocks.getPendingBacklogProposal.mockResolvedValueOnce(
				makeProposalRow({ changes: [CHANGE_BUG] }),
			);
			mocks.createStoryFromProposal.mockRejectedValueOnce(error);
			const log = vi.spyOn(console, "error").mockImplementation(() => {});
			try {
				const result = (await handlers.approve?.({
					input: {
						projectId: PROJECT_ID,
						organizationId: ORG_ID,
						proposalId: PROPOSAL_ID,
						approvedChanges: [CHANGE_BUG],
						syncToPM: false,
					},
					context: APPROVAL_CTX,
				})) as { status: string; errors: string[] };
				expect.soft(result.status).toBe("failed");
				expect.soft(result.errors).toEqual([expected]);
				expect
					.soft(mocks.markPendingProposalFailed)
					.toHaveBeenCalledWith(
						PROPOSAL_ID,
						expect.objectContaining({
							errorMessage: expected,
							rawApplyError: expected,
						}),
					);
				expect
					.soft(JSON.stringify(result.errors))
					.not.toContain("prisma.");
				expect
					.soft(log)
					.toHaveBeenCalledWith(
						expect.any(String),
						expect.any(String),
						error,
					);
			} finally {
				log.mockRestore();
			}
		},
	);
});

describe("approval workflow start failure messages", () => {
	it.each([
		[
			Object.assign(
				new Error(
					"Invalid `prisma.story.update()` invocation in /app/x.ts: pool timeout",
				),
				{ name: "PrismaClientKnownRequestError", code: "P2024" },
			),
			"database error P2024",
			"database error",
		],
		[
			new Error("Activity task failed", {
				cause: Object.assign(new Error("Pool timeout at /app/x.ts"), {
					name: "PrismaClientKnownRequestError",
				}),
			}),
			"database error",
			"database error",
		],
		[new Error("boom"), "boom", "boom"],
		["failure", "Failed to start backlog apply workflow", "failure"],
	])(
		"persists and returns safe workflow failure text for %s",
		async (error, expected, classifiedMessage) => {
			const change = {
				...CHANGE_BUG,
				action: "update" as const,
				existingId: TARGET_STORY_ID,
			};
			mocks.getPendingBacklogProposal.mockResolvedValueOnce(
				makeProposalRow({
					changes: [change as unknown as typeof CHANGE_BUG],
				}),
			);
			mocks.workflowStart.mockRejectedValueOnce(error);
			const log = vi.spyOn(console, "error").mockImplementation(() => {});
			try {
				const result = (await handlers.approve?.({
					input: {
						projectId: PROJECT_ID,
						organizationId: ORG_ID,
						proposalId: PROPOSAL_ID,
						approvedChanges: [change],
						syncToPM: false,
					},
					context: APPROVAL_CTX,
				})) as { status: string; errors: string[] };
				expect.soft(result.status).toBe("failed");
				expect.soft(result.errors).toEqual([expected]);
				expect
					.soft(mocks.markPendingProposalFailed)
					.toHaveBeenCalledWith(
						PROPOSAL_ID,
						expect.objectContaining({
							errorMessage: classifiedMessage,
							rawApplyError: expected,
						}),
					);
				expect
					.soft(log)
					.toHaveBeenCalledWith(
						expect.any(String),
						expect.any(String),
						error,
					);
			} finally {
				log.mockRestore();
			}
		},
	);
});

describe("approve dispatch clock", () => {
	it("stamps the dispatched workflow after synchronous creates", async () => {
		const update = {
			...CHANGE_BUG,
			action: "update" as const,
			existingId: TARGET_STORY_ID,
		};
		mocks.getPendingBacklogProposal.mockResolvedValueOnce(
			makeProposalRow({
				changes: [CHANGE_BUG, update as unknown as typeof CHANGE_BUG],
			}),
		);
		mocks.workflowStart.mockImplementationOnce(async (_name, options) => ({
			workflowId: options.workflowId,
		}));
		const result = await handlers.approve({
			input: {
				projectId: PROJECT_ID,
				organizationId: ORG_ID,
				proposalId: PROPOSAL_ID,
				approvedChanges: [CHANGE_BUG, update],
				syncToPM: false,
			},
			context: APPROVAL_CTX,
		});
		expect(mocks.workflowStart).toHaveBeenCalledTimes(1);
		// The workflow settles the proposal, so nothing is counted yet.
		expect(result).toMatchObject({
			status: "dispatched",
			remainingChangeCount: null,
		});
		const workflowId = mocks.workflowStart.mock.calls[0][1].workflowId;
		expect(mocks.markPendingProposalApproved).toHaveBeenCalledWith(
			expect.objectContaining({
				proposalId: PROPOSAL_ID,
				reviewedBy: APPROVER_ID,
				// Recorded at approval so a fast finalize cannot leave the row without it.
				applyWorkflowId: workflowId,
			}),
		);
		expect(mocks.markProposalApplyDispatched).toHaveBeenCalledWith({
			proposalId: PROPOSAL_ID,
			applyWorkflowId: workflowId,
			mode: "approved",
		});
		expect(
			mocks.createStoryFromProposal.mock.invocationCallOrder[0],
		).toBeLessThan(mocks.workflowStart.mock.invocationCallOrder[0]);
		expect(mocks.workflowStart.mock.invocationCallOrder[0]).toBeLessThan(
			mocks.markProposalApplyDispatched.mock.invocationCallOrder[0],
		);
	});
});

describe("update targets that are not tickets of the project", () => {
	it("applies the other items and holds back the invalid update for review", async () => {
		const { db } = await import("@repo/database");
		vi.mocked(db.userStory.findMany).mockResolvedValueOnce([]);
		mocks.getPendingBacklogProposal.mockResolvedValue(
			makeProposalRow({ changes: [CHANGE_BUG, CHANGE_BUG] }),
		);
		const invalidUpdate = {
			...CHANGE_BUG,
			action: "update" as const,
			existingId: "c0000000000000000000000002",
			existingIdentifier: "EX-404",
			title: { to: "Rerouted item" },
		};

		const result = (await handlers.approve?.({
			input: {
				projectId: PROJECT_ID,
				proposalId: PROPOSAL_ID,
				organizationId: ORG_ID,
				approvedChanges: [CHANGE_BUG, invalidUpdate],
				approvedChangeIndexes: [0, 1],
				syncToPM: false,
			},
			context: APPROVAL_CTX,
		})) as { heldBack: string[] };

		expect(mocks.createStoryFromProposal).toHaveBeenCalledTimes(1);
		expect(mocks.workflowStart).not.toHaveBeenCalled();
		expect(
			mocks.markPendingProposalApproved.mock.calls[0]?.[0].entries,
		).toMatchObject([{ selected: true }, { selected: false }]);
		expect(result.heldBack).toEqual([
			"“Rerouted item” can't update EX-404: it is not a work item in this project. Pick another target or create a new ticket.",
		]);
	});
});

describe("stable review identity", () => {
	it("uses the supplied index for an edited create to update override", async () => {
		mocks.getPendingBacklogProposal.mockResolvedValue(
			makeProposalRow({ changes: [CHANGE_BUG, CHANGE_BUG] }),
		);
		const edited = {
			...CHANGE_BUG,
			action: "update",
			existingId: TARGET_STORY_ID,
			title: { to: "Edited title" },
		};
		await handlers.approve?.({
			input: {
				projectId: PROJECT_ID,
				proposalId: PROPOSAL_ID,
				organizationId: ORG_ID,
				approvedChanges: [edited],
				approvedChangeIndexes: [1],
				syncToPM: false,
			},
			context: APPROVAL_CTX,
		});
		expect(mocks.workflowStart.mock.calls[0]?.[1].args[0]).toMatchObject({
			approvedChanges: [edited],
			approvedChangeIndexes: [1],
		});
		expect(
			mocks.markPendingProposalApproved.mock.calls[0]?.[0].entries,
		).toMatchObject([
			{ selected: false },
			{ selected: true, change: edited },
		]);
	});
	it.each([[2], [0, 0], []].map((indexes) => ({ indexes })))(
		"rejects invalid indexes %j before effects",
		async ({ indexes }) => {
			mocks.getPendingBacklogProposal.mockResolvedValue(
				makeProposalRow({ changes: [CHANGE_BUG, CHANGE_BUG] }),
			);
			await expect(
				handlers.approve?.({
					input: {
						projectId: PROJECT_ID,
						proposalId: PROPOSAL_ID,
						organizationId: ORG_ID,
						approvedChanges:
							indexes.length === 2
								? [CHANGE_BUG, CHANGE_BUG]
								: [CHANGE_BUG],
						approvedChangeIndexes: indexes,
					},
					context: APPROVAL_CTX,
				}),
			).rejects.toMatchObject({ code: "BAD_REQUEST" });
			expect(mocks.markPendingProposalApproved).not.toHaveBeenCalled();
			expect(mocks.createStoryFromProposal).not.toHaveBeenCalled();
			expect(mocks.workflowStart).not.toHaveBeenCalled();
		},
	);
});

it("two concurrent PENDING approvals allow one create and reject the loser", async () => {
	mocks.getPendingBacklogProposal.mockResolvedValue(
		makeProposalRow({ changes: [CHANGE_BUG] }),
	);
	let claimed = false;
	mocks.markPendingProposalApproved.mockImplementation(async () => {
		if (claimed) {
			return false;
		}
		claimed = true;
		return true;
	});
	const run = () =>
		handlers.approve?.({
			input: {
				projectId: PROJECT_ID,
				proposalId: PROPOSAL_ID,
				organizationId: ORG_ID,
				approvedChanges: [CHANGE_BUG],
				approvedChangeIndexes: [0],
				syncToPM: false,
			},
			context: APPROVAL_CTX,
		});
	const results = await Promise.allSettled([run(), run()]);
	expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
	expect(results.find((r) => r.status === "rejected")).toMatchObject({
		reason: { code: "CONFLICT" },
	});
	expect(mocks.createStoryFromProposal).toHaveBeenCalledTimes(1);
});

it("rejects an approved index above int32 as BAD_REQUEST at the input boundary", async () => {
	const schema = schemas.approve;
	const parsed = schema.safeParse({
		projectId: PROJECT_ID,
		proposalId: PROPOSAL_ID,
		approvedChanges: [CHANGE_BUG],
		approvedChangeIndexes: [2 ** 31 + 1],
	});
	expect(parsed.success).toBe(false);
	const { call, os } = await import("@orpc/server");
	const effect = vi.fn();
	await expect(
		call(os.input(schema).handler(effect), {
			projectId: PROJECT_ID,
			proposalId: PROPOSAL_ID,
			approvedChanges: [CHANGE_BUG],
			approvedChangeIndexes: [2 ** 31 + 1],
		}),
	).rejects.toMatchObject({ code: "BAD_REQUEST", status: 400 });
	expect(effect).not.toHaveBeenCalled();
	expect(mocks.createStoryFromProposal).not.toHaveBeenCalled();
});

it("returns BAD_REQUEST 400 for more than the review cap of approved indexes", async () => {
	const { call, os } = await import("@orpc/server");
	const effect = vi.fn();
	await expect(
		call(os.input(schemas.approve).handler(effect), {
			projectId: PROJECT_ID,
			proposalId: PROPOSAL_ID,
			approvedChanges: [CHANGE_BUG],
			approvedChangeIndexes: Array.from(
				{ length: PROPOSAL_REVIEW_MAX_CHANGES + 1 },
				() => 0,
			),
		}),
	).rejects.toMatchObject({ code: "BAD_REQUEST", status: 400 });
	expect(effect).not.toHaveBeenCalled();
});

it("records a duplicate resolution without an application or PM sync", async () => {
	const { buildBacklogDedupGuard } = await import("@repo/database");
	vi.mocked(buildBacklogDedupGuard).mockResolvedValueOnce({
		findCollision: () => ({
			existingId: "example-existing",
			existingIdentifier: "EX-1",
		}),
		recordCreated: () => {},
	});
	mocks.getPendingBacklogProposal.mockResolvedValueOnce(
		makeProposalRow({ changes: [CHANGE_BUG] }),
	);
	await handlers.approve?.({
		input: {
			projectId: PROJECT_ID,
			organizationId: ORG_ID,
			proposalId: PROPOSAL_ID,
			approvedChanges: [CHANGE_BUG],
			syncToPM: true,
		},
		context: APPROVAL_CTX,
	});
	expect(mocks.recordProposalDuplicateResolution).toHaveBeenCalledWith(
		expect.objectContaining({
			proposalId: PROPOSAL_ID,
			changeIndex: 0,
			existingEntityId: "example-existing",
		}),
	);
	expect(mocks.recordProposalApplication).not.toHaveBeenCalled();
	expect(mocks.createStoryFromProposal).not.toHaveBeenCalled();
	expect(mocks.enqueuePmSync).not.toHaveBeenCalled();
	expect(mocks.appendAppliedChangeIndexes).toHaveBeenCalledWith(
		PROPOSAL_ID,
		[0],
	);
});

it.each(["application", "duplicate"])(
	"keeps the approval outcome when %s bookkeeping fails",
	async (kind) => {
		const failure = new Error("Example private change content");
		mocks.getPendingBacklogProposal.mockResolvedValueOnce(
			makeProposalRow({ changes: [CHANGE_BUG] }),
		);
		if (kind === "duplicate") {
			const { buildBacklogDedupGuard } = await import("@repo/database");
			vi.mocked(buildBacklogDedupGuard).mockResolvedValueOnce({
				findCollision: () => ({
					existingId: "example-existing",
					existingIdentifier: "EX-1",
				}),
				recordCreated: () => {},
			});
			mocks.recordProposalDuplicateResolution.mockRejectedValueOnce(
				failure,
			);
		} else {
			mocks.recordProposalApplication.mockRejectedValueOnce(failure);
		}
		const result = (await handlers.approve?.({
			input: {
				projectId: PROJECT_ID,
				organizationId: ORG_ID,
				proposalId: PROPOSAL_ID,
				approvedChanges: [CHANGE_BUG],
				syncToPM: true,
			},
			context: APPROVAL_CTX,
		})) as { status: string; createdStoryIds: string[] };
		expect(result.status).toBe("applied");
		expect(result.createdStoryIds).toHaveLength(
			kind === "application" ? 1 : 0,
		);
		expect(mocks.markPendingProposalFailed).not.toHaveBeenCalled();
		expect(mocks.appendAppliedChangeIndexes).toHaveBeenCalledWith(
			PROPOSAL_ID,
			[0],
		);
		expect(mocks.enqueuePmSync).toHaveBeenCalledTimes(
			kind === "application" ? 1 : 0,
		);
		expect(mocks.loggerWarn).toHaveBeenCalledWith(
			expect.stringContaining("record"),
			{ proposalId: PROPOSAL_ID, changeIndex: 0 },
		);
		expect(JSON.stringify(mocks.loggerWarn.mock.calls)).not.toContain(
			failure.message,
		);
	},
);
