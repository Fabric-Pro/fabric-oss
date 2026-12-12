import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The create claim (`pm-create-claim.ts`) has its own tests
// (pm-create-claim.test.ts); here every create takes it.
vi.mock("../pm-create-claim", async (importOriginal) => ({
	...(await importOriginal<object>()),
	acquirePmCreateClaim: vi.fn(async () => ({ claimId: "claim-test" })),
	releasePmCreateClaim: vi.fn(async () => true),
}));

vi.mock("@temporalio/activity", async () => {
	const actual = await vi.importActual<object>("@temporalio/activity");
	return {
		...actual,
		Context: {
			current: () => ({ heartbeat: vi.fn() }),
		},
	};
});

vi.mock("@repo/agent-core/backend", () => ({
	getMcpClient: vi.fn(),
	closeMcpClientSafe: vi.fn().mockResolvedValue(undefined),
	getDetailedMcpToolInfo: vi.fn().mockResolvedValue([]),
}));

vi.mock("../../orchestrator/execution/execute-mcp-tool", () => ({
	executeMcpTool: vi.fn(),
}));

// Mock @repo/storage so resolveStoryMediaSignedUrls (called from
// hierarchy-sync's transformFieldForMarkdownPmTool / the non-ADO path) does
// not reach a real S3 client. Returns deterministic signed URLs for any
// story-media key the description references.
vi.mock("@repo/storage", () => ({
	getStorageProvider: vi.fn(() => ({
		getSignedUrl: vi.fn(
			async (key: string) =>
				`https://signed.example.com/${key}?Sig=test&Expires=999999`,
		),
	})),
}));

vi.mock("@repo/config", () => ({
	config: {
		storage: {
			bucketNames: {
				projectContexts: "test-project-contexts",
			},
		},
	},
}));

/**
 * The `where` a status write from a run without an attempt id adds: it skips a
 * row that is PENDING for an attempt (`writePmSyncStatusUnattempted`).
 */
const UNLESS_PENDING_FOR_AN_ATTEMPT = {
	OR: [
		{ lastPmSyncStatus: null },
		{ lastPmSyncStatus: { not: "PENDING" } },
		{ lastPmSyncAttemptId: null },
	],
};

const { userStoryUpdateMock, userStoryUpdateManyMock } = vi.hoisted(() => ({
	userStoryUpdateMock: vi.fn(),
	userStoryUpdateManyMock: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	// No caller-owned config: the GitLab instance check has nothing to refuse.
	getMcpConfigById: async () => null,
	setAiUsageRecorder: vi.fn(),
	// Read-only mode gate — default: project is writable
	isProjectReadOnly: vi.fn(async () => false),
	db: {
		userStory: {
			update: userStoryUpdateMock,
			updateMany: userStoryUpdateManyMock,
		},
		mCPConfig: {
			findFirst: vi.fn().mockResolvedValue(null),
		},
	},
	PmSyncStatus: {
		PENDING: "PENDING",
		SUCCESS: "SUCCESS",
		CONFLICT: "CONFLICT",
		FAILED: "FAILED",
	},
	getStoryById: vi.fn(),
	updateStory: vi.fn().mockResolvedValue(undefined),
	upsertPendingChange: vi.fn().mockResolvedValue({
		action: "created",
		pendingId: "pending-1",
	}),
	// Mirror the real regex + helper from fabric-url.ts so the back-link
	// extract / reorder logic in syncWorkItemToPM exercises the same behavior
	// the production code does. Keep in sync with packages/database/.../fabric-url.ts.
	HTML_BACK_LINK_RE:
		/<p>\s*<a\s+[^>]*href=["']([^"']+)["'][^>]*>\s*View in Fabric\s*<\/a>\s*<\/p>/i,
	formatBackLinkForProvider: (
		description: string | null | undefined,
		providerDetectedType: string | null | undefined,
	) => {
		const current = description ?? "";
		if ((providerDetectedType ?? "").toLowerCase() !== "fizzy") {
			return current;
		}
		const re =
			/<p>\s*<a\s+[^>]*href=["']([^"']+)["'][^>]*>\s*View in Fabric\s*<\/a>\s*<\/p>/i;
		const m = current.match(re);
		if (!m) {
			return current;
		}
		return current.replace(re, `[View in Fabric](${m[1]})`);
	},
}));

vi.mock("../story-sync", async () => {
	const actual = await vi.importActual<{
		markdownToSimpleHtml: (s: string) => string;
	}>("../story-sync");
	return {
		...actual,
		discoverPMToolCapabilities: vi.fn(),
		fetchPMItemsByIds: vi.fn(),
		HTML_DESCRIPTION_TOOLS: new Set<string>(),
		// Default: identity (preserves existing tests). Real-transform tests
		// can swap this in via mockImplementation.
		markdownToSimpleHtml: vi.fn((s: string) => s),
		__realMarkdownToSimpleHtml: actual.markdownToSimpleHtml,
	};
});

import {
	db,
	getStoryById,
	updateStory,
	upsertPendingChange,
} from "@repo/database";
import { executeMcpTool } from "../../orchestrator/execution/execute-mcp-tool";
import { clearAdoAcceptanceCriteriaCache } from "../ado-acceptance-criteria";
import { normalizePolledState } from "../extract-pm-item-state";
import {
	readbackPmCanonicalHash,
	stampPmSyncSuccess,
	syncWorkItemToPM,
} from "../hierarchy-sync";
import { computePmHash } from "../pm-sync-hash";
import { discoverPMToolCapabilities, fetchPMItemsByIds } from "../story-sync";

const STORY_ID = "story-1";
const PROJECT_ID = "project-1";
const EXTERNAL_ID = "PM-42";
const STORY_TITLE = "Story title";
const STORY_DESCRIPTION = "Story description";

function makeCapabilities() {
	return {
		hasPMCapabilities: true,
		containerHierarchy: [],
		availableTools: ["update_card", "get_card", "create_card"],
		detectedType: "fizzy",
		taskUpdate: {
			toolName: "update_card",
			idParam: "card_id",
			titleParam: "title",
			descriptionParam: "description",
			updatesBased: undefined,
			allParams: [
				{ name: "card_id", type: "string", required: true },
				{ name: "title", type: "string", required: false },
				{ name: "description", type: "string", required: false },
			],
		},
		taskCreation: {
			toolName: "create_card",
			containerParam: "board_id",
			titleParam: "title",
			descriptionParam: "description",
			fieldsBased: undefined,
			allParams: [],
		},
		taskGet: {
			toolName: "get_card",
			idParam: "card_id",
			additionalRequiredParams: [],
			allParams: [],
		},
	};
}

function makeStory(overrides: Record<string, unknown> = {}) {
	return {
		id: STORY_ID,
		title: STORY_TITLE,
		description: STORY_DESCRIPTION,
		acceptanceCriteria: null,
		identifier: "US-001",
		externalId: EXTERNAL_ID,
		lastSyncedPmHash: null,
		...overrides,
	};
}

const baseInput = {
	itemType: "story" as const,
	itemId: STORY_ID,
	projectId: PROJECT_ID,
	mcpConfigId: "mcp-1",
	containerId: "board-1",
	userId: "user-1",
	triggerSource: "ai-update" as const,
};

describe("syncWorkItemToPM", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		userStoryUpdateMock.mockResolvedValue({});
		userStoryUpdateManyMock.mockResolvedValue({ count: 1 });
		vi.mocked(discoverPMToolCapabilities).mockResolvedValue(
			makeCapabilities() as never,
		);
		vi.mocked(executeMcpTool).mockResolvedValue({
			success: true,
			output: {},
		} as never);
	});

	it("fieldsObjectBased capability → update call wraps title/description in fields object (regression #1270)", async () => {
		// Regression for #1270 (verified live 2026-05-28 on staging Jira
		// F-002): hierarchy-sync was missing the `fieldsObjectBased`
		// branch that story-sync.ts already had, so the editJiraIssue
		// call sent only {issueIdOrKey, cloudId} with no `fields` key.
		// Atlassian's Rovo server then rejected with
		// `path: ["fields"], message: "Required"`. This test wires up an
		// Atlassian-shaped capability (fieldsObjectBased set, no
		// updatesBased) and asserts the final args include
		// `fields: {summary, description}` populated from the story.
		vi.mocked(discoverPMToolCapabilities).mockResolvedValue({
			hasPMCapabilities: true,
			containerHierarchy: [],
			availableTools: [
				"editJiraIssue",
				"getJiraIssue",
				"createJiraIssue",
			],
			detectedType: "jira",
			taskUpdate: {
				toolName: "editJiraIssue",
				idParam: "issueIdOrKey",
				updatesBased: undefined,
				fieldsObjectBased: {
					fieldsParam: "fields",
					titleField: "summary",
					descriptionField: "description",
				},
				allParams: [
					{ name: "cloudId", type: "string", required: true },
					{ name: "issueIdOrKey", type: "string", required: true },
					{ name: "fields", type: "object", required: true },
				],
			},
			taskCreation: {
				toolName: "createJiraIssue",
				containerParam: "projectKey",
				titleParam: "summary",
				descriptionParam: "description",
				fieldsBased: undefined,
				allParams: [],
			},
			taskGet: {
				toolName: "getJiraIssue",
				idParam: "issueIdOrKey",
				additionalRequiredParams: [],
				allParams: [],
			},
		} as never);
		vi.mocked(getStoryById).mockResolvedValue(
			makeStory({ lastSyncedPmHash: null }) as never,
		);

		const result = await syncWorkItemToPM(baseInput);

		expect(result.status).toBe("SUCCESS");
		const updateCall = vi
			.mocked(executeMcpTool)
			.mock.calls.find(
				([arg]) =>
					(arg as { toolName: string }).toolName === "editJiraIssue",
			);
		expect(updateCall).toBeDefined();
		const args = (updateCall as [{ args: Record<string, unknown> }])[0]
			.args;
		// The whole point of the regression: `fields` MUST be present.
		expect(args).toHaveProperty("fields");
		expect(args.issueIdOrKey).toBe(EXTERNAL_ID);
		expect(args.fields).toEqual({
			summary: STORY_TITLE,
			description: STORY_DESCRIPTION,
		});
		// AND it must NOT degrade to top-level title/description — those
		// keys are absent on the Atlassian editJiraIssue schema and the
		// server's `additionalProperties: false` would reject them.
		expect(args).not.toHaveProperty("summary");
		expect(args).not.toHaveProperty("description");
	});

	it("Jira v2 create → fills cloudId and issueType on executeMcpTool", async () => {
		vi.mocked(discoverPMToolCapabilities).mockResolvedValue({
			hasPMCapabilities: true,
			detectedType: "jira",
			availableTools: [
				"createJiraIssue",
				"getAccessibleAtlassianResources",
				"getJiraProjectIssueTypesMetadata",
			],
			taskCreation: {
				toolName: "createJiraIssue",
				containerParam: "projectKey",
				titleParam: "summary",
				descriptionParam: "description",
				fieldsBased: undefined,
				allParams: [{ name: "cloudId" }, { name: "issueType" }],
			},
		} as never);
		vi.mocked(getStoryById).mockResolvedValue(
			makeStory({ externalId: null, lastSyncedPmHash: null }) as never,
		);
		vi.mocked(executeMcpTool).mockImplementation(async (args: unknown) => {
			const { toolName } = args as { toolName: string };
			if (toolName === "getAccessibleAtlassianResources") {
				return {
					success: true,
					output: {
						content: [
							{
								type: "text",
								text: JSON.stringify([{ id: "cloud-42" }]),
							},
						],
					},
				} as never;
			}
			if (toolName === "getJiraProjectIssueTypesMetadata") {
				return {
					success: true,
					output: {
						content: [
							{
								type: "text",
								text: JSON.stringify({
									data: {
										issueTypes: [
											{ name: "Story", subtask: false },
										],
									},
								}),
							},
						],
					},
				} as never;
			}
			if (toolName === "createJiraIssue") {
				return {
					success: true,
					output: {
						content: [
							{
								type: "text",
								text: JSON.stringify({
									data: { id: "10001", key: "SAN-1" },
								}),
							},
						],
					},
				} as never;
			}
			return { success: true, output: {} } as never;
		});

		const result = await syncWorkItemToPM(baseInput);

		expect(result.status).toBe("SUCCESS");
		expect(result.externalId).toBe("10001");
		const createCall = vi
			.mocked(executeMcpTool)
			.mock.calls.find(
				([arg]) =>
					(arg as { toolName: string }).toolName ===
					"createJiraIssue",
			);
		expect(createCall).toBeDefined();
		const createArgs = (
			createCall as [{ args: Record<string, unknown> }]
		)[0].args;
		expect(createArgs).toMatchObject({
			projectKey: "board-1",
			cloudId: "cloud-42",
			issueType: "Story",
			summary: STORY_TITLE,
			description: STORY_DESCRIPTION,
		});
	});

	it("ADO create → executeMcpTool args are unchanged and do not leak cloudId or issueType", async () => {
		vi.mocked(discoverPMToolCapabilities).mockResolvedValue({
			hasPMCapabilities: true,
			detectedType: "azure-devops",
			availableTools: ["wit_create_work_item"],
			taskCreation: {
				toolName: "wit_create_work_item",
				containerParam: "project",
				fieldsBased: {
					workItemTypeParam: "workItemType",
					fieldsParam: "fields",
					titleKey: "System.Title",
					descriptionKey: "System.Description",
				},
				allParams: [
					{ name: "project" },
					{ name: "workItemType" },
					{ name: "fields" },
				],
			},
		} as never);
		vi.mocked(getStoryById).mockResolvedValue(
			makeStory({ externalId: null, lastSyncedPmHash: null }) as never,
		);
		vi.mocked(executeMcpTool).mockResolvedValue({
			success: true,
			output: {
				id: 1234,
				_links: {
					web: {
						href: "https://dev.azure.com/tf/proj/_workitems/edit/1234",
					},
				},
			},
		} as never);

		const result = await syncWorkItemToPM({
			...baseInput,
			containerName: "MyProject",
		});

		expect(result.status).toBe("SUCCESS");
		const createCall = vi
			.mocked(executeMcpTool)
			.mock.calls.find(
				([arg]) =>
					(arg as { toolName: string }).toolName ===
					"wit_create_work_item",
			);
		expect(createCall).toBeDefined();
		const createArgs = (
			createCall as [{ args: Record<string, unknown> }]
		)[0].args;
		expect(createArgs).not.toHaveProperty("cloudId");
		expect(createArgs).not.toHaveProperty("issueType");
		expect(createArgs).toMatchObject({
			project: "MyProject",
			workItemType: "User Story",
			fields: expect.any(Array),
		});
	});

	it("null baseline → pushes and stamps SUCCESS", async () => {
		vi.mocked(getStoryById).mockResolvedValue(
			makeStory({ lastSyncedPmHash: null }) as never,
		);

		const result = await syncWorkItemToPM(baseInput);

		expect(result.status).toBe("SUCCESS");
		expect(executeMcpTool).toHaveBeenCalledWith(
			expect.objectContaining({ toolName: "update_card" }),
		);
		// Without an attempt id: the baseline by id, the SUCCESS unless the
		// row is PENDING for an attempt.
		expect(userStoryUpdateMock).toHaveBeenCalledWith({
			where: { id: STORY_ID },
			data: {
				lastSyncedPmHash: computePmHash(STORY_TITLE, STORY_DESCRIPTION),
				lastSyncedAt: expect.any(Date),
			},
		});
		expect(userStoryUpdateManyMock).toHaveBeenCalledWith({
			where: { id: STORY_ID, ...UNLESS_PENDING_FOR_AN_ATTEMPT },
			data: expect.objectContaining({
				lastPmSyncStatus: "SUCCESS",
				lastPmSyncError: null,
			}),
		});
	});

	it("with the run's attempt id: baseline by id, SUCCESS scoped to that attempt", async () => {
		vi.mocked(getStoryById).mockResolvedValue(
			makeStory({ lastSyncedPmHash: null }) as never,
		);
		userStoryUpdateManyMock.mockResolvedValue({ count: 1 });

		const result = await syncWorkItemToPM({
			...baseInput,
			pmSyncAttemptId: "attempt-A",
		});

		expect(result.status).toBe("SUCCESS");
		// The push happened: its baseline is written whoever owns the status.
		expect(userStoryUpdateMock).toHaveBeenCalledWith({
			where: { id: STORY_ID },
			data: {
				lastSyncedPmHash: computePmHash(STORY_TITLE, STORY_DESCRIPTION),
				lastSyncedAt: expect.any(Date),
			},
		});
		expect(userStoryUpdateManyMock).toHaveBeenCalledWith({
			where: { id: STORY_ID, lastPmSyncAttemptId: "attempt-A" },
			data: expect.objectContaining({
				lastPmSyncStatus: "SUCCESS",
				lastPmSyncError: null,
			}),
		});
		expect(userStoryUpdateMock).not.toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ lastPmSyncStatus: "SUCCESS" }),
			}),
		);
	});

	it("equal hash → pushes and re-stamps SUCCESS", async () => {
		const baseline = computePmHash(STORY_TITLE, STORY_DESCRIPTION);
		vi.mocked(getStoryById).mockResolvedValue(
			makeStory({ lastSyncedPmHash: baseline }) as never,
		);
		vi.mocked(executeMcpTool).mockImplementation(async (args: unknown) => {
			const { toolName } = args as { toolName: string };
			if (toolName === "get_card") {
				return {
					success: true,
					output: {
						title: STORY_TITLE,
						description: STORY_DESCRIPTION,
					},
				} as never;
			}
			return { success: true, output: {} } as never;
		});

		const result = await syncWorkItemToPM(baseInput);

		expect(result.status).toBe("SUCCESS");
		expect(userStoryUpdateManyMock).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: STORY_ID, ...UNLESS_PENDING_FOR_AN_ATTEMPT },
				data: expect.objectContaining({
					lastPmSyncStatus: "SUCCESS",
				}),
			}),
		);
	});

	it("hash differs and pushAnyway=false → CONFLICT, no push", async () => {
		const baseline = computePmHash(STORY_TITLE, STORY_DESCRIPTION);
		vi.mocked(getStoryById).mockResolvedValue(
			makeStory({ lastSyncedPmHash: baseline }) as never,
		);
		vi.mocked(executeMcpTool).mockImplementation(async (args: unknown) => {
			const { toolName } = args as { toolName: string };
			if (toolName === "get_card") {
				return {
					success: true,
					output: {
						title: "PM edited title",
						description: "PM edited body",
					},
				} as never;
			}
			return { success: true, output: {} } as never;
		});

		const result = await syncWorkItemToPM(baseInput);

		expect(result.status).toBe("CONFLICT");
		const calls = vi.mocked(executeMcpTool).mock.calls;
		const updateCalled = calls.some(
			([arg]) => (arg as { toolName: string }).toolName === "update_card",
		);
		expect(updateCalled).toBe(false);
		expect(userStoryUpdateManyMock).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: STORY_ID, ...UNLESS_PENDING_FOR_AN_ATTEMPT },
				data: expect.objectContaining({
					lastPmSyncStatus: "CONFLICT",
				}),
			}),
		);
	});

	it("PM read fails with baseline present → throws and does NOT push (no silent overwrite)", async () => {
		const baseline = computePmHash(STORY_TITLE, STORY_DESCRIPTION);
		vi.mocked(getStoryById).mockResolvedValue(
			makeStory({ lastSyncedPmHash: baseline }) as never,
		);
		vi.mocked(executeMcpTool).mockImplementation(async (args: unknown) => {
			const { toolName } = args as { toolName: string };
			if (toolName === "get_card") {
				return {
					success: false,
					output: { error: "ADO permission denied" },
				} as never;
			}
			return { success: true, output: {} } as never;
		});

		await expect(syncWorkItemToPM(baseInput)).rejects.toThrow(
			/PM ticket fetch failed/,
		);

		const calls = vi.mocked(executeMcpTool).mock.calls;
		const updateCalled = calls.some(
			([arg]) => (arg as { toolName: string }).toolName === "update_card",
		);
		expect(updateCalled).toBe(false);
	});

	it("hash differs and pushAnyway=true → pushes and stamps SUCCESS", async () => {
		const baseline = computePmHash(STORY_TITLE, STORY_DESCRIPTION);
		vi.mocked(getStoryById).mockResolvedValue(
			makeStory({ lastSyncedPmHash: baseline }) as never,
		);
		vi.mocked(executeMcpTool).mockImplementation(async (args: unknown) => {
			const { toolName } = args as { toolName: string };
			if (toolName === "get_card") {
				return {
					success: true,
					output: { title: "differs", description: "differs" },
				} as never;
			}
			return { success: true, output: {} } as never;
		});

		const result = await syncWorkItemToPM({
			...baseInput,
			pushAnyway: true,
		});

		expect(result.status).toBe("SUCCESS");
		const calls = vi.mocked(executeMcpTool).mock.calls;
		const updateCalled = calls.some(
			([arg]) => (arg as { toolName: string }).toolName === "update_card",
		);
		expect(updateCalled).toBe(true);
		expect(userStoryUpdateManyMock).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: STORY_ID, ...UNLESS_PENDING_FOR_AN_ATTEMPT },
				data: expect.objectContaining({
					lastPmSyncStatus: "SUCCESS",
				}),
			}),
		);
	});

	it("update path receives success:false → throws PmUpdateError, no SUCCESS stamp", async () => {
		vi.mocked(getStoryById).mockResolvedValue(
			makeStory({ lastSyncedPmHash: null }) as never,
		);
		vi.mocked(executeMcpTool).mockResolvedValue({
			success: false,
			output: { error: "auth expired" },
		} as never);

		await expect(syncWorkItemToPM(baseInput)).rejects.toMatchObject({
			type: "PmUpdateError",
		});
		for (const write of [userStoryUpdateMock, userStoryUpdateManyMock]) {
			expect(write).not.toHaveBeenCalledWith(
				expect.objectContaining({
					data: expect.objectContaining({
						lastPmSyncStatus: "SUCCESS",
					}),
				}),
			);
		}
	});

	// Fix 1: an on-demand push that 404s (the linked PM card was deleted) must
	// be classified as PmNotFoundError AND immediately propose a FLAG_MISSING
	// unlink, so the user can heal the stale link from the Review Center instead
	// of dead-ending at a generic FAILED (which only the hourly poll would
	// eventually flag, ~3 cycles later).
	describe("push not-found (404) → classify + propose FLAG_MISSING", () => {
		const NOT_FOUND_OUTPUT = {
			success: false as const,
			failureKind: "indeterminate" as const,
			output: {
				error: 'Resource not found: {"status":404,"error":"Not Found"}',
			},
		};

		it("STORY update 404 → throws PmNotFoundError and proposes a FLAG_MISSING unlink with row provenance", async () => {
			vi.mocked(getStoryById).mockResolvedValue(
				makeStory({
					externalMcpServerId: "srv-1",
					draftingStage: "PUBLISHED",
				}) as never,
			);
			vi.mocked(executeMcpTool).mockResolvedValue(
				NOT_FOUND_OUTPUT as never,
			);

			await expect(syncWorkItemToPM(baseInput)).rejects.toMatchObject({
				type: "PmNotFoundError",
			});
			expect(upsertPendingChange).toHaveBeenCalledWith(
				expect.objectContaining({
					projectId: PROJECT_ID,
					entityType: "STORY",
					entityId: STORY_ID,
					externalId: EXTERNAL_ID,
					newState: "MISSING",
					proposedAction: "FLAG_MISSING",
					// Provenance = the row's CURRENT server, so the atomic unlink
					// predicate matches the row exactly.
					expectedExternalMcpServerId: "srv-1",
					previousState: "PUBLISHED",
				}),
			);
		});

		it.each(["feature", "epic"] as const)(
			"legacy %s itemType fails fast with PmCapabilitiesError (folder tables removed)",
			async (itemType) => {
				await expect(
					syncWorkItemToPM({
						...baseInput,
						itemType,
						itemId: `${itemType}-1`,
					}),
				).rejects.toMatchObject({ type: "PmCapabilitiesError" });
				// No PM-side call and no FLAG_MISSING proposal — the guard fires
				// before any lookup or push.
				expect(executeMcpTool).not.toHaveBeenCalled();
				expect(upsertPendingChange).not.toHaveBeenCalled();
			},
		);

		it("an update 404 result with no failureKind still proposes FLAG_MISSING", async () => {
			vi.mocked(getStoryById).mockResolvedValue(
				makeStory({ externalMcpServerId: "srv-1" }) as never,
			);
			const { failureKind: _omitted, ...withoutFailureKind } =
				NOT_FOUND_OUTPUT;
			vi.mocked(executeMcpTool).mockResolvedValue(
				withoutFailureKind as never,
			);

			await expect(syncWorkItemToPM(baseInput)).rejects.toMatchObject({
				type: "PmNotFoundError",
			});
			expect(upsertPendingChange).toHaveBeenCalledWith(
				expect.objectContaining({ proposedAction: "FLAG_MISSING" }),
			);
		});

		it("BUG update 404 → proposes FLAG_MISSING logged as entityType STORY (bugs are UserStory rows)", async () => {
			vi.mocked(getStoryById).mockResolvedValue(
				makeStory({ externalMcpServerId: "srv-1" }) as never,
			);
			vi.mocked(executeMcpTool).mockResolvedValue(
				NOT_FOUND_OUTPUT as never,
			);

			await expect(
				syncWorkItemToPM({ ...baseInput, itemType: "bug" }),
			).rejects.toMatchObject({ type: "PmNotFoundError" });
			expect(upsertPendingChange).toHaveBeenCalledWith(
				expect.objectContaining({
					entityType: "STORY",
					proposedAction: "FLAG_MISSING",
				}),
			);
		});

		it.each([
			{ failureKind: "rejected" as const },
			{
				failureKind: "indeterminate" as const,
				localDatabaseError: true as const,
			},
		])(
			"a local not-found-looking failure $failureKind keeps the link out of deletion handling",
			async (failure) => {
				vi.mocked(getStoryById).mockResolvedValue(
					makeStory({ externalMcpServerId: "srv-1" }) as never,
				);
				vi.mocked(executeMcpTool).mockResolvedValue({
					...NOT_FOUND_OUTPUT,
					...failure,
				} as never);

				await expect(syncWorkItemToPM(baseInput)).rejects.toMatchObject(
					{
						type: "PmUpdateError",
					},
				);
				expect(upsertPendingChange).not.toHaveBeenCalled();
			},
		);

		it("permission error (403) is NOT treated as missing → PmUpdateError, no FLAG_MISSING", async () => {
			vi.mocked(getStoryById).mockResolvedValue(
				makeStory({ externalMcpServerId: "srv-1" }) as never,
			);
			vi.mocked(executeMcpTool).mockResolvedValue({
				success: false,
				output: { error: "403 Forbidden: access denied" },
			} as never);

			await expect(syncWorkItemToPM(baseInput)).rejects.toMatchObject({
				type: "PmUpdateError",
			});
			expect(upsertPendingChange).not.toHaveBeenCalled();
		});

		it("a FLAG_MISSING write failure is swallowed and does not mask the PmNotFoundError", async () => {
			vi.mocked(getStoryById).mockResolvedValue(
				makeStory({ externalMcpServerId: "srv-1" }) as never,
			);
			vi.mocked(executeMcpTool).mockResolvedValue(
				NOT_FOUND_OUTPUT as never,
			);
			vi.mocked(upsertPendingChange).mockRejectedValueOnce(
				new Error("db unavailable"),
			);

			await expect(syncWorkItemToPM(baseInput)).rejects.toMatchObject({
				type: "PmNotFoundError",
			});
		});
	});

	it("DB stamp failure after successful push → throws PmStampError", async () => {
		vi.mocked(getStoryById).mockResolvedValue(
			makeStory({ lastSyncedPmHash: null }) as never,
		);
		userStoryUpdateMock.mockRejectedValueOnce(
			new Error("connection pool exhausted"),
		);

		await expect(syncWorkItemToPM(baseInput)).rejects.toMatchObject({
			type: "PmStampError",
		});
	});

	it("adapter throws on push → ApplicationFailure propagates", async () => {
		vi.mocked(getStoryById).mockResolvedValue(
			makeStory({ lastSyncedPmHash: null }) as never,
		);
		vi.mocked(executeMcpTool).mockImplementation(async (args: unknown) => {
			const { toolName } = args as { toolName: string };
			if (toolName === "update_card") {
				throw new Error("boom");
			}
			return { success: true, output: {} } as never;
		});

		await expect(syncWorkItemToPM(baseInput)).rejects.toThrow();
		for (const write of [userStoryUpdateMock, userStoryUpdateManyMock]) {
			expect(write).not.toHaveBeenCalledWith(
				expect.objectContaining({
					data: expect.objectContaining({
						lastPmSyncStatus: "SUCCESS",
					}),
				}),
			);
		}
	});

	// Round-trip: the hash baseline must equal what fetchPmTicket reads back
	// from the PM tool — i.e. the transformed string we pushed, NOT the raw
	// markdown stored in Fabric. Otherwise every subsequent sync sees a
	// false CONFLICT.
	it("HTML tool with AC → baseline hash matches the pushed transformed body", async () => {
		const storySync = (await import("../story-sync")) as unknown as {
			HTML_DESCRIPTION_TOOLS: Set<string>;
			markdownToSimpleHtml: ReturnType<typeof vi.fn>;
			__realMarkdownToSimpleHtml: (s: string) => string;
		};
		// Switch the shared mock to use the real transforms for this test.
		storySync.HTML_DESCRIPTION_TOOLS.add("fizzy");
		storySync.markdownToSimpleHtml.mockImplementation(
			storySync.__realMarkdownToSimpleHtml,
		);

		vi.mocked(getStoryById).mockResolvedValue(
			makeStory({
				description: "Body **bold** text",
				acceptanceCriteria: "- One\n- Two",
				lastSyncedPmHash: null,
			}) as never,
		);

		let pushedDescription: string | undefined;
		vi.mocked(executeMcpTool).mockImplementation(async (args: unknown) => {
			const { toolName, args: callArgs } = args as {
				toolName: string;
				args: Record<string, unknown>;
			};
			if (toolName === "update_card") {
				pushedDescription = callArgs.description as string;
				return { success: true, output: {} } as never;
			}
			return { success: true, output: {} } as never;
		});

		const result = await syncWorkItemToPM(baseInput);

		// Cleanup so other tests aren't polluted.
		storySync.HTML_DESCRIPTION_TOOLS.delete("fizzy");
		storySync.markdownToSimpleHtml.mockImplementation((s: string) => s);

		expect(result.status).toBe("SUCCESS");
		expect(pushedDescription).toBeDefined();
		expect(pushedDescription).toContain("<strong>bold</strong>");

		// The stamped baseline hash must equal hashing the body that was
		// actually sent to PM (which is what fetchPmTicket will return on
		// the next sync). Hashing item.description (raw markdown) is the
		// bug we are fixing.
		const expectedHash = computePmHash(STORY_TITLE, pushedDescription);
		const rawMarkdownHash = computePmHash(
			STORY_TITLE,
			"Body **bold** text",
		);
		expect(expectedHash).not.toEqual(rawMarkdownHash);
		expect(userStoryUpdateMock).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					lastSyncedPmHash: expectedHash,
				}),
			}),
		);
	});

	it("plain-text tool with AC → baseline hash matches the stripped body", async () => {
		vi.mocked(getStoryById).mockResolvedValue(
			makeStory({
				description: "Body **bold** text",
				acceptanceCriteria: "Done when X",
				lastSyncedPmHash: null,
			}) as never,
		);

		let pushedDescription: string | undefined;
		vi.mocked(executeMcpTool).mockImplementation(async (args: unknown) => {
			const { toolName, args: callArgs } = args as {
				toolName: string;
				args: Record<string, unknown>;
			};
			if (toolName === "update_card") {
				pushedDescription = callArgs.description as string;
				return { success: true, output: {} } as never;
			}
			return { success: true, output: {} } as never;
		});

		const result = await syncWorkItemToPM(baseInput);

		expect(result.status).toBe("SUCCESS");
		expect(pushedDescription).toBeDefined();
		// stripMarkdownForPlainText strips the ** markers
		expect(pushedDescription).toContain("Body bold text");
		expect(pushedDescription).not.toContain("**bold**");

		const expectedHash = computePmHash(STORY_TITLE, pushedDescription);
		expect(userStoryUpdateMock).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					lastSyncedPmHash: expectedHash,
				}),
			}),
		);
	});

	// Verifies that the AI Update / hierarchy sync push path
	// (`syncWorkItemToPM`) shares the same table + media transforms as the
	// user-initiated sync path (`syncStoryToPM`). Without this, AI Update
	// generates new content with a Tiptap table → push → table escaped/
	// stripped in the PM tool. See bug spec ACs 1+2.
	describe("AI-Update push applies story-media + table transforms", () => {
		const TIPTAP_TABLE =
			'<table class="tiptap-table"><tbody><tr><th><p>Field</p></th><th><p>Value</p></th></tr><tr><td><p>A</p></td><td><p>1</p></td></tr></tbody></table>';

		it("Jira (plain-text branch) converts Fabric Tiptap tables to GFM markdown", async () => {
			vi.mocked(discoverPMToolCapabilities).mockResolvedValue({
				...makeCapabilities(),
				detectedType: "jira",
			} as never);
			vi.mocked(getStoryById).mockResolvedValue(
				makeStory({
					description: TIPTAP_TABLE,
					acceptanceCriteria: null,
					lastSyncedPmHash: null,
				}) as never,
			);
			let pushedDescription: string | undefined;
			vi.mocked(executeMcpTool).mockImplementation(
				async (args: unknown) => {
					const { toolName, args: callArgs } = args as {
						toolName: string;
						args: Record<string, unknown>;
					};
					if (toolName === "update_card") {
						pushedDescription = callArgs.description as string;
						return { success: true, output: {} } as never;
					}
					return { success: true, output: {} } as never;
				},
			);

			const result = await syncWorkItemToPM(baseInput);

			expect(result.status).toBe("SUCCESS");
			expect(pushedDescription).toBeDefined();
			// HTML table → GFM markdown (renders natively in Jira).
			expect(pushedDescription).toContain("| Field | Value |");
			expect(pushedDescription).toContain("| --- | --- |");
			expect(pushedDescription).toContain("| A | 1 |");
			// No Tiptap markers leaked.
			expect(pushedDescription).not.toContain('class="tiptap-table"');
			expect(pushedDescription).not.toContain("<table");
		});

		it("HTML tool (Fizzy) emits a Lexxy <figure> table from a Tiptap source", async () => {
			const storySync = (await import("../story-sync")) as unknown as {
				HTML_DESCRIPTION_TOOLS: Set<string>;
				markdownToSimpleHtml: ReturnType<typeof vi.fn>;
				__realMarkdownToSimpleHtml: (s: string) => string;
			};
			storySync.HTML_DESCRIPTION_TOOLS.add("fizzy");
			storySync.markdownToSimpleHtml.mockImplementation(
				storySync.__realMarkdownToSimpleHtml,
			);

			vi.mocked(getStoryById).mockResolvedValue(
				makeStory({
					description: TIPTAP_TABLE,
					acceptanceCriteria: null,
					lastSyncedPmHash: null,
				}) as never,
			);
			let pushedDescription: string | undefined;
			vi.mocked(executeMcpTool).mockImplementation(
				async (args: unknown) => {
					const { toolName, args: callArgs } = args as {
						toolName: string;
						args: Record<string, unknown>;
					};
					if (toolName === "update_card") {
						pushedDescription = callArgs.description as string;
						return { success: true, output: {} } as never;
					}
					return { success: true, output: {} } as never;
				},
			);

			const result = await syncWorkItemToPM(baseInput);

			// Cleanup so subsequent tests aren't polluted.
			storySync.HTML_DESCRIPTION_TOOLS.delete("fizzy");
			storySync.markdownToSimpleHtml.mockImplementation((s: string) => s);

			expect(result.status).toBe("SUCCESS");
			expect(pushedDescription).toContain(
				'<figure class="lexxy-content__table-wrapper">',
			);
			expect(pushedDescription).toContain(
				'<th class="lexxy-content__table-cell--header"><p>Field</p></th>',
			);
			expect(pushedDescription).toContain("<td><p>A</p></td>");
			expect(pushedDescription).not.toContain("&lt;table");
		});

		it("rewrites story-media ![alt](key) to signed URLs in the pushed body", async () => {
			vi.mocked(discoverPMToolCapabilities).mockResolvedValue({
				...makeCapabilities(),
				detectedType: "jira",
			} as never);
			vi.mocked(getStoryById).mockResolvedValue(
				makeStory({
					description:
						"![flow](story-media/p/s/diagram.png)\n\n_caption_",
					acceptanceCriteria: null,
					lastSyncedPmHash: null,
				}) as never,
			);
			let pushedDescription: string | undefined;
			vi.mocked(executeMcpTool).mockImplementation(
				async (args: unknown) => {
					const { toolName, args: callArgs } = args as {
						toolName: string;
						args: Record<string, unknown>;
					};
					if (toolName === "update_card") {
						pushedDescription = callArgs.description as string;
						return { success: true, output: {} } as never;
					}
					return { success: true, output: {} } as never;
				},
			);

			const result = await syncWorkItemToPM(baseInput);

			expect(result.status).toBe("SUCCESS");
			expect(pushedDescription).toBeDefined();
			// Story-media key replaced with the mocked signed URL.
			expect(pushedDescription).toContain(
				"![flow](https://signed.example.com/story-media/p/s/diagram.png?Sig=test",
			);
			expect(pushedDescription).not.toMatch(
				/!\[flow\]\(story-media\/p\/s\/diagram\.png\)/,
			);
		});

		it("preserves pulled-from-PM HTML byte-for-byte (no Tiptap markers)", async () => {
			vi.mocked(discoverPMToolCapabilities).mockResolvedValue({
				...makeCapabilities(),
				detectedType: "jira",
			} as never);
			const PULLED =
				"<p>Plain PM-tool description.</p><table><tbody><tr><td>A</td></tr></tbody></table>";
			vi.mocked(getStoryById).mockResolvedValue(
				makeStory({
					description: PULLED,
					acceptanceCriteria: null,
					lastSyncedPmHash: null,
				}) as never,
			);
			let pushedDescription: string | undefined;
			vi.mocked(executeMcpTool).mockImplementation(
				async (args: unknown) => {
					const { toolName, args: callArgs } = args as {
						toolName: string;
						args: Record<string, unknown>;
					};
					if (toolName === "update_card") {
						pushedDescription = callArgs.description as string;
						return { success: true, output: {} } as never;
					}
					return { success: true, output: {} } as never;
				},
			);

			await syncWorkItemToPM(baseInput);

			// HTML table preserved (no GFM conversion applied).
			expect(pushedDescription).toContain("<table><tbody>");
			expect(pushedDescription).toContain("<td>A</td>");
			expect(pushedDescription).not.toContain("| A |");
		});

		it("ADO push (AI Update path) sends clean HTML — not GFM markdown — for Fabric-authored tables", async () => {
			// ADO capability shape with `updatesBased` + `fieldsBased` so the
			// update path lands on the JSON-Patch branch (which has no
			// format hint) and the create path on the fields-array branch.
			vi.mocked(discoverPMToolCapabilities).mockResolvedValue({
				hasPMCapabilities: true,
				containerHierarchy: [],
				availableTools: [
					"wit_update_work_item",
					"wit_get_work_item",
					"wit_create_work_item",
				],
				detectedType: "azure-devops",
				taskUpdate: {
					toolName: "wit_update_work_item",
					idParam: "id",
					updatesBased: { updatesParam: "updates" },
					allParams: [
						{ name: "id", type: "number", required: true },
						{ name: "updates", type: "array", required: true },
					],
				},
				taskCreation: {
					toolName: "wit_create_work_item",
					containerParam: "project",
					fieldsBased: {
						workItemTypeParam: "workItemType",
						fieldsParam: "fields",
						titleKey: "System.Title",
						descriptionKey: "System.Description",
					},
					allParams: [
						{ name: "project", type: "string", required: true },
						{
							name: "workItemType",
							type: "string",
							required: true,
						},
						{ name: "fields", type: "array", required: true },
					],
				},
				taskGet: {
					toolName: "wit_get_work_item",
					idParam: "id",
					additionalRequiredParams: [],
					allParams: [{ name: "id", type: "number", required: true }],
				},
			} as never);
			vi.mocked(getStoryById).mockResolvedValue(
				makeStory({
					externalId: "42",
					description: TIPTAP_TABLE,
					acceptanceCriteria: null,
					lastSyncedPmHash: null,
				}) as never,
			);
			let pushedUpdates:
				| Array<{ path: string; value: string }>
				| undefined;
			vi.mocked(executeMcpTool).mockImplementation(
				async (args: unknown) => {
					const { toolName, args: callArgs } = args as {
						toolName: string;
						args: Record<string, unknown>;
					};
					if (toolName === "wit_update_work_item") {
						pushedUpdates = callArgs.updates as Array<{
							path: string;
							value: string;
						}>;
						return { success: true, output: {} } as never;
					}
					return { success: true, output: {} } as never;
				},
			);

			const result = await syncWorkItemToPM(baseInput);

			expect(result.status).toBe("SUCCESS");
			const descEntry = pushedUpdates?.find(
				(u) => u.path === "/fields/System.Description",
			);
			expect(descEntry).toBeDefined();
			const desc = descEntry?.value ?? "";
			// Clean HTML preserved.
			expect(desc).toContain("<table>");
			expect(desc).toContain("<th>Field</th>");
			expect(desc).toContain("<td>A</td>");
			// Tiptap noise stripped.
			expect(desc).not.toContain("tiptap-table");
			expect(desc).not.toContain("colspan=");
			// And — regression guard — NO GFM markdown pipes.
			expect(desc).not.toContain("| Field |");
			expect(desc).not.toContain("| --- |");
		});

		it("ADO Bug push folds acceptance criteria into the description when the Bug type has no Acceptance Criteria field", async () => {
			clearAdoAcceptanceCriteriaCache();
			vi.mocked(discoverPMToolCapabilities).mockResolvedValue({
				hasPMCapabilities: true,
				containerHierarchy: [],
				availableTools: [
					"wit_update_work_item",
					"wit_get_work_item",
					"wit_get_work_item_type",
					"wit_create_work_item",
				],
				detectedType: "azure-devops",
				taskUpdate: {
					toolName: "wit_update_work_item",
					idParam: "id",
					updatesBased: { updatesParam: "updates" },
					allParams: [
						{ name: "id", type: "number", required: true },
						{ name: "updates", type: "array", required: true },
					],
				},
				taskCreation: {
					toolName: "wit_create_work_item",
					containerParam: "project",
					fieldsBased: {
						workItemTypeParam: "workItemType",
						fieldsParam: "fields",
						titleKey: "System.Title",
						descriptionKey: "System.Description",
					},
					allParams: [
						{ name: "project", type: "string", required: true },
						{
							name: "workItemType",
							type: "string",
							required: true,
						},
						{ name: "fields", type: "array", required: true },
					],
				},
				taskGet: {
					toolName: "wit_get_work_item",
					idParam: "id",
					additionalRequiredParams: [],
					allParams: [{ name: "id", type: "number", required: true }],
				},
			} as never);
			vi.mocked(getStoryById).mockResolvedValue(
				makeStory({
					externalId: "42",
					kind: "BUG",
					description: "## Scope\n\n- Present the dashboard",
					acceptanceCriteria: "- Given a signed-in user",
					lastSyncedPmHash: null,
				}) as never,
			);
			let pushedUpdates:
				| Array<{ path: string; value: string }>
				| undefined;
			vi.mocked(executeMcpTool).mockImplementation(
				async (args: unknown) => {
					const { toolName, args: callArgs } = args as {
						toolName: string;
						args: Record<string, unknown>;
					};
					if (toolName === "wit_get_work_item") {
						return {
							success: true,
							output: {
								fields: { "System.WorkItemType": "Bug" },
							},
						} as never;
					}
					if (toolName === "wit_get_work_item_type") {
						return {
							success: true,
							output: {
								fields: [
									{ referenceName: "System.Title" },
									{ referenceName: "System.Description" },
								],
							},
						} as never;
					}
					if (toolName === "wit_update_work_item") {
						pushedUpdates = callArgs.updates as Array<{
							path: string;
							value: string;
						}>;
					}
					return { success: true, output: {} } as never;
				},
			);

			const result = await syncWorkItemToPM({
				...baseInput,
				itemType: "bug",
			});

			expect(result.status).toBe("SUCCESS");
			const paths = pushedUpdates?.map((u) => u.path) ?? [];
			expect(paths).not.toContain(
				"/fields/Microsoft.VSTS.Common.AcceptanceCriteria",
			);
			const expectedDesc =
				"<h2>Scope</h2><ul><li>Present the dashboard</li></ul>" +
				"<p><strong>Acceptance Criteria:</strong></p>" +
				"<ul><li>Given a signed-in user</li></ul>";
			expect(
				pushedUpdates?.find(
					(u) => u.path === "/fields/System.Description",
				)?.value,
			).toBe(expectedDesc);
			// The Bug ReproSteps mirror carries the same folded body.
			expect(
				pushedUpdates?.find(
					(u) => u.path === "/fields/Microsoft.VSTS.TCM.ReproSteps",
				)?.value,
			).toBe(expectedDesc);
		});

		it("ADO User Story push sends acceptance criteria to their own field when the type has one", async () => {
			clearAdoAcceptanceCriteriaCache();
			vi.mocked(discoverPMToolCapabilities).mockResolvedValue({
				hasPMCapabilities: true,
				containerHierarchy: [],
				availableTools: [
					"wit_update_work_item",
					"wit_get_work_item",
					"wit_get_work_item_type",
					"wit_create_work_item",
				],
				detectedType: "azure-devops",
				taskUpdate: {
					toolName: "wit_update_work_item",
					idParam: "id",
					updatesBased: { updatesParam: "updates" },
					allParams: [
						{ name: "id", type: "number", required: true },
						{ name: "updates", type: "array", required: true },
					],
				},
				taskCreation: {
					toolName: "wit_create_work_item",
					containerParam: "project",
					fieldsBased: {
						workItemTypeParam: "workItemType",
						fieldsParam: "fields",
						titleKey: "System.Title",
						descriptionKey: "System.Description",
					},
					allParams: [
						{ name: "project", type: "string", required: true },
						{
							name: "workItemType",
							type: "string",
							required: true,
						},
						{ name: "fields", type: "array", required: true },
					],
				},
				taskGet: {
					toolName: "wit_get_work_item",
					idParam: "id",
					additionalRequiredParams: [],
					allParams: [{ name: "id", type: "number", required: true }],
				},
			} as never);
			vi.mocked(getStoryById).mockResolvedValue(
				makeStory({
					externalId: "42",
					description: "## Scope\n\n- Present the dashboard",
					acceptanceCriteria: "- Given a signed-in user",
					lastSyncedPmHash: null,
				}) as never,
			);
			let pushedUpdates:
				| Array<{ path: string; value: string }>
				| undefined;
			vi.mocked(executeMcpTool).mockImplementation(
				async (args: unknown) => {
					const { toolName, args: callArgs } = args as {
						toolName: string;
						args: Record<string, unknown>;
					};
					if (toolName === "wit_get_work_item") {
						return {
							success: true,
							output: {
								fields: { "System.WorkItemType": "User Story" },
							},
						} as never;
					}
					if (toolName === "wit_get_work_item_type") {
						return {
							success: true,
							output: {
								fields: [
									{ referenceName: "System.Title" },
									{
										referenceName:
											"Microsoft.VSTS.Common.AcceptanceCriteria",
									},
								],
							},
						} as never;
					}
					if (toolName === "wit_update_work_item") {
						pushedUpdates = callArgs.updates as Array<{
							path: string;
							value: string;
						}>;
					}
					return { success: true, output: {} } as never;
				},
			);

			const result = await syncWorkItemToPM(baseInput);

			expect(result.status).toBe("SUCCESS");
			expect(pushedUpdates).toEqual([
				{ op: "add", path: "/fields/System.Title", value: STORY_TITLE },
				{
					op: "add",
					path: "/fields/System.Description",
					value: "<h2>Scope</h2><ul><li>Present the dashboard</li></ul>",
				},
				{
					op: "add",
					path: "/fields/Microsoft.VSTS.Common.AcceptanceCriteria",
					value: "<ul><li>Given a signed-in user</li></ul>",
				},
			]);
		});
	});

	// PM tool mismatch detection. Without these guards, a story whose
	// externalId was stamped by a previous PM tool (e.g. project migrated
	// from Fizzy to Azure DevOps) gets fed to `wit_update_work_item`, where
	// ADO's `z.coerce.number()` rejects the non-numeric Fizzy ULID with
	// "Expected number, received nan". The guards either block (hard
	// signal: `externalMcpServerId` set to a different server) or silently
	// clear + re-create (legacy rows with no server-id stamp).
	describe("cross-tool migration safety", () => {
		const adoCapabilities = {
			hasPMCapabilities: true,
			containerHierarchy: [],
			availableTools: [
				"wit_update_work_item",
				"wit_get_work_item",
				"wit_create_work_item",
			],
			detectedType: "azure-devops",
			taskUpdate: {
				toolName: "wit_update_work_item",
				idParam: "id",
				updatesBased: {
					updatesParam: "updates",
				},
				allParams: [
					{ name: "id", type: "number", required: true },
					{ name: "updates", type: "array", required: true },
				],
			},
			taskCreation: {
				toolName: "wit_create_work_item",
				containerParam: "project",
				fieldsBased: {
					workItemTypeParam: "workItemType",
					fieldsParam: "fields",
					titleKey: "System.Title",
					descriptionKey: "System.Description",
				},
				allParams: [
					{ name: "project", type: "string", required: true },
					{ name: "workItemType", type: "string", required: true },
					{ name: "fields", type: "array", required: true },
				],
			},
			taskGet: {
				toolName: "wit_get_work_item",
				idParam: "id",
				additionalRequiredParams: [],
				allParams: [{ name: "id", type: "number", required: true }],
			},
		};

		it("legacy story with Fizzy URL + no externalMcpServerId → fails asking for Unlink & re-create; no create, link untouched", async () => {
			vi.mocked(discoverPMToolCapabilities).mockResolvedValue(
				adoCapabilities as never,
			);
			// F-004 from staging: Fizzy ULID-style externalId, fizzy.do URL,
			// no externalMcpServerId (predates the column).
			vi.mocked(getStoryById).mockResolvedValue(
				makeStory({
					externalId: "03fzkovwwbnhh82sk1hfprp7p",
					externalUrl: "https://app.fizzy.do/000000/cards/1075",
					externalMcpServerId: null,
					lastSyncedPmHash: null,
				}) as never,
			);
			vi.mocked(executeMcpTool).mockResolvedValue({
				success: true,
				output: { id: 1234 },
			} as never);
			const { acquirePmCreateClaim } = await import("../pm-create-claim");

			const failure = await syncWorkItemToPM({
				...baseInput,
				containerName: "MyProject",
			}).catch((error: unknown) => error);

			// Thrown non-retryable, like the stamped-mismatch block, so the
			// workflow stamps FAILED with this message.
			expect(failure).toMatchObject({
				type: "PmToolMismatchError",
				nonRetryable: true,
			});
			expect((failure as Error).message).toMatch(
				/linked to a ticket in a different PM tool/,
			);
			expect((failure as Error).message).toMatch(/Unlink & re-create/);
			// Nothing sent to the PM tool: no create, no update of the other
			// tool's id.
			expect(executeMcpTool).not.toHaveBeenCalled();
			expect(acquirePmCreateClaim).not.toHaveBeenCalled();
			// The stored link is neither cleared nor replaced.
			expect(
				vi
					.mocked(updateStory)
					.mock.calls.filter(([, , data]) =>
						Object.hasOwn(data as object, "externalId"),
					),
			).toEqual([]);
		});

		it("story with externalMcpServerId pointing at a different active server → throws PmToolMismatchError, no PM call", async () => {
			vi.mocked(discoverPMToolCapabilities).mockResolvedValue(
				adoCapabilities as never,
			);
			vi.mocked(getStoryById).mockResolvedValue(
				makeStory({
					externalId: "1101",
					externalUrl: "https://app.fizzy.do/000000/cards/1101",
					externalMcpServerId: "mcp-server-fizzy",
					lastSyncedPmHash: null,
				}) as never,
			);
			// Active MCP config points at the ADO server.
			const { db } = (await import("@repo/database")) as unknown as {
				db: {
					mCPConfig: {
						findFirst: ReturnType<typeof vi.fn>;
					};
				};
			};
			db.mCPConfig.findFirst.mockResolvedValueOnce({
				baseUrl: null,
				mcpServerId: "mcp-server-ado",
				mcpServer: { defaultUrl: null },
			});

			await expect(
				syncWorkItemToPM({
					...baseInput,
					containerName: "MyProject",
				}),
			).rejects.toThrow(/different PM tool/i);

			expect(executeMcpTool).not.toHaveBeenCalled();
		});

		it("numeric externalId from current ADO server → updates (no false-positive clear)", async () => {
			vi.mocked(discoverPMToolCapabilities).mockResolvedValue(
				adoCapabilities as never,
			);
			vi.mocked(getStoryById).mockResolvedValue(
				makeStory({
					externalId: "99",
					externalUrl:
						"https://dev.azure.com/example-org/proj/_workitems/edit/99",
					externalMcpServerId: null,
					lastSyncedPmHash: null,
				}) as never,
			);

			const result = await syncWorkItemToPM({
				...baseInput,
				containerName: "MyProject",
			});

			expect(result.status).toBe("SUCCESS");
			const toolNames = vi
				.mocked(executeMcpTool)
				.mock.calls.map(
					([arg]) => (arg as { toolName: string }).toolName,
				);
			expect(toolNames).toContain("wit_update_work_item");
			expect(toolNames).not.toContain("wit_create_work_item");
		});

		describe("a legacy link and a personal GitLab config on a self-hosted instance", () => {
			const gitlabCapabilities = {
				...makeCapabilities(),
				detectedType: "gitlab",
			};
			const selfHostedConfig = () => {
				vi.mocked(db.mCPConfig.findFirst).mockResolvedValueOnce({
					baseUrl: "https://gitlab.example.com",
					mcpServerId: "srv-gitlab",
					mcpServer: { defaultUrl: null, key: "gitlab" },
				} as never);
			};
			const linkedTo = (externalUrl: string) =>
				vi.mocked(getStoryById).mockResolvedValue(
					makeStory({
						externalId: "77",
						externalUrl,
						externalMcpServerId: null,
						lastSyncedPmHash: null,
					}) as never,
				);

			it("a gitlab.com link → PmToolMismatchError, nothing sent to the instance", async () => {
				vi.mocked(discoverPMToolCapabilities).mockResolvedValue(
					gitlabCapabilities as never,
				);
				selfHostedConfig();
				linkedTo("https://gitlab.com/example/project/-/issues/77");

				await expect(syncWorkItemToPM(baseInput)).rejects.toMatchObject(
					{
						type: "PmToolMismatchError",
						nonRetryable: true,
						message: expect.stringMatching(
							/linked to a ticket in a different PM tool/,
						),
					},
				);
				expect(executeMcpTool).not.toHaveBeenCalled();
			});

			it("a link on the instance → updates", async () => {
				vi.mocked(discoverPMToolCapabilities).mockResolvedValue(
					gitlabCapabilities as never,
				);
				selfHostedConfig();
				linkedTo(
					"https://gitlab.example.com/example/project/-/issues/77",
				);

				const result = await syncWorkItemToPM(baseInput);

				expect(result.status).toBe("SUCCESS");
				const toolNames = vi
					.mocked(executeMcpTool)
					.mock.calls.map(
						([arg]) => (arg as { toolName: string }).toolName,
					);
				expect(toolNames).toContain("update_card");
				expect(toolNames).not.toContain("create_card");
			});
		});
	});

	describe("FEATURE_PM_TYPE_MAPPING — wit_create_work_item work-item-type resolution", () => {
		const adoCapabilitiesForMapping = {
			hasPMCapabilities: true,
			containerHierarchy: [],
			availableTools: [
				"wit_update_work_item",
				"wit_get_work_item",
				"wit_create_work_item",
			],
			detectedType: "azure-devops",
			taskUpdate: {
				toolName: "wit_update_work_item",
				idParam: "id",
				updatesBased: { updatesParam: "updates" },
				allParams: [
					{ name: "id", type: "number", required: true },
					{ name: "updates", type: "array", required: true },
				],
			},
			taskCreation: {
				toolName: "wit_create_work_item",
				containerParam: "project",
				fieldsBased: {
					workItemTypeParam: "workItemType",
					fieldsParam: "fields",
					titleKey: "System.Title",
					descriptionKey: "System.Description",
				},
				allParams: [
					{ name: "project", type: "string", required: true },
					{ name: "workItemType", type: "string", required: true },
					{ name: "fields", type: "array", required: true },
				],
			},
			taskGet: {
				toolName: "wit_get_work_item",
				idParam: "id",
				additionalRequiredParams: [],
				allParams: [{ name: "id", type: "number", required: true }],
			},
		};

		beforeEach(() => {
			vi.mocked(discoverPMToolCapabilities).mockResolvedValue(
				adoCapabilitiesForMapping as never,
			);
			vi.mocked(executeMcpTool).mockImplementation(
				async (args: unknown) => {
					const { toolName } = args as { toolName: string };
					if (toolName === "wit_create_work_item") {
						return {
							success: true,
							output: {
								id: 999,
								_links: {
									web: {
										href: "https://dev.azure.com/tf/proj/_workitems/edit/999",
									},
								},
							},
						} as never;
					}
					return { success: true, output: {} } as never;
				},
			);
		});

		afterEach(() => {
			delete process.env.FEATURE_PM_TYPE_MAPPING;
		});

		it("flag ON + mapping FEATURE→Epic → wit_create_work_item receives workItemType='Epic'", async () => {
			process.env.FEATURE_PM_TYPE_MAPPING = "true";
			vi.mocked(getStoryById).mockResolvedValue(
				makeStory({
					externalId: null,
					externalUrl: null,
					externalMcpServerId: null,
					lastSyncedPmHash: null,
					kind: "FEATURE",
				}) as never,
			);

			const result = await syncWorkItemToPM({
				...baseInput,
				containerName: "MyProject",
				additionalContext: {
					workItemTypeMapping: { FEATURE: "Epic" },
				} as never,
			});

			expect(result.status).toBe("SUCCESS");
			const createCall = vi
				.mocked(executeMcpTool)
				.mock.calls.find(
					([arg]) =>
						(arg as { toolName: string }).toolName ===
						"wit_create_work_item",
				);
			expect(createCall).toBeDefined();
			const createArgs = (
				createCall as [{ args: Record<string, unknown> }]
			)[0].args;
			expect(createArgs.workItemType).toBe("Epic");
		});

		it("flag ON + no mapping → wit_create_work_item receives legacyFallback 'User Story'", async () => {
			process.env.FEATURE_PM_TYPE_MAPPING = "true";
			vi.mocked(getStoryById).mockResolvedValue(
				makeStory({
					externalId: null,
					externalUrl: null,
					externalMcpServerId: null,
					lastSyncedPmHash: null,
					kind: "FEATURE",
				}) as never,
			);

			const result = await syncWorkItemToPM({
				...baseInput,
				containerName: "MyProject",
			});

			expect(result.status).toBe("SUCCESS");
			const createCall = vi
				.mocked(executeMcpTool)
				.mock.calls.find(
					([arg]) =>
						(arg as { toolName: string }).toolName ===
						"wit_create_work_item",
				);
			expect(createCall).toBeDefined();
			const createArgs = (
				createCall as [{ args: Record<string, unknown> }]
			)[0].args;
			expect(createArgs.workItemType).toBe("User Story");
		});

		it("flag OFF → wit_create_work_item receives legacyFallback 'User Story' regardless of mapping", async () => {
			vi.mocked(getStoryById).mockResolvedValue(
				makeStory({
					externalId: null,
					externalUrl: null,
					externalMcpServerId: null,
					lastSyncedPmHash: null,
					kind: "FEATURE",
				}) as never,
			);

			const result = await syncWorkItemToPM({
				...baseInput,
				containerName: "MyProject",
				additionalContext: {
					workItemTypeMapping: { FEATURE: "Epic" },
				} as never,
			});

			expect(result.status).toBe("SUCCESS");
			const createCall = vi
				.mocked(executeMcpTool)
				.mock.calls.find(
					([arg]) =>
						(arg as { toolName: string }).toolName ===
						"wit_create_work_item",
				);
			expect(createCall).toBeDefined();
			const createArgs = (
				createCall as [{ args: Record<string, unknown> }]
			)[0].args;
			expect(createArgs.workItemType).toBe("User Story");
		});

		it("kind='INITIATIVE' → wit_create_work_item receives 'Epic' with flag off, or flag on without mapping", async () => {
			vi.mocked(getStoryById).mockResolvedValue(
				makeStory({
					externalId: null,
					externalUrl: null,
					externalMcpServerId: null,
					lastSyncedPmHash: null,
					kind: "INITIATIVE",
				}) as never,
			);

			// Flag off gives "Epic"
			const resultOff = await syncWorkItemToPM({
				...baseInput,
				containerName: "MyProject",
			});
			expect(resultOff.status).toBe("SUCCESS");
			let createCall = vi
				.mocked(executeMcpTool)
				.mock.calls.find(
					([arg]) =>
						(arg as { toolName: string }).toolName ===
						"wit_create_work_item",
				);
			expect(
				(createCall as [{ args: Record<string, unknown> }])[0].args
					.workItemType,
			).toBe("Epic");

			// Flag on with no mapping also gives "Epic"
			vi.clearAllMocks();
			process.env.FEATURE_PM_TYPE_MAPPING = "true";
			const resultOn = await syncWorkItemToPM({
				...baseInput,
				containerName: "MyProject",
			});
			expect(resultOn.status).toBe("SUCCESS");
			createCall = vi
				.mocked(executeMcpTool)
				.mock.calls.find(
					([arg]) =>
						(arg as { toolName: string }).toolName ===
						"wit_create_work_item",
				);
			expect(
				(createCall as [{ args: Record<string, unknown> }])[0].args
					.workItemType,
			).toBe("Epic");
		});
	});
});

// Legacy feature/epic item types: the Epic/Feature folder tables were
// dropped, so syncWorkItemToPM fails fast with PmCapabilitiesError before
// touching the DB or the PM tool. (Persisted Temporal histories may still
// carry these item types.)
describe.each(["feature", "epic"] as const)(
	"syncWorkItemToPM (legacy %s fail-fast)",
	(itemType) => {
		beforeEach(() => {
			vi.clearAllMocks();
		});

		it("throws PmCapabilitiesError without any DB or MCP access", async () => {
			await expect(
				syncWorkItemToPM({
					itemType,
					itemId: `${itemType}-1`,
					projectId: PROJECT_ID,
					mcpConfigId: "mcp-1",
					containerId: "board-1",
					userId: "user-1",
					triggerSource: "ai-update" as const,
				}),
			).rejects.toMatchObject({ type: "PmCapabilitiesError" });

			expect(executeMcpTool).not.toHaveBeenCalled();
			expect(getStoryById).not.toHaveBeenCalled();
			expect(userStoryUpdateMock).not.toHaveBeenCalled();
		});
	},
);

describe("readbackPmCanonicalHash", () => {
	const READBACK_INPUT = {
		mcpConfigId: "mcp-1",
		containerId: "board-1",
		externalId: EXTERNAL_ID,
		userId: "user-1",
	};

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("hashes the content the PM tool STORED (re-rendered), not the pushed content", async () => {
		vi.mocked(fetchPMItemsByIds).mockResolvedValue({
			items: [
				{
					id: EXTERNAL_ID,
					title: "Stored title",
					description: "Re-rendered <action-text-attachment> body",
				},
			],
			hasNextPage: false,
			failedIds: [],
			notFoundIds: [],
		});

		const hash = await readbackPmCanonicalHash(READBACK_INPUT);

		expect(hash).toBe(
			computePmHash(
				"Stored title",
				"Re-rendered <action-text-attachment> body",
			),
		);
		// Reused the poll's exact fetch for just the pushed item.
		expect(fetchPMItemsByIds).toHaveBeenCalledWith(
			expect.objectContaining({
				mcpConfigId: "mcp-1",
				containerId: "board-1",
				externalIds: [EXTERNAL_ID],
				userId: "user-1",
			}),
		);
	});

	it("matches the poll's drift hash byte-for-byte (lock-step, no false negatives)", async () => {
		// The poll hashes normalizePolledState(item).title/description; the
		// readback hashes item.title/description. normalizePolledState passes
		// title/description through unchanged, so the two MUST stay identical —
		// this is what guarantees a genuine external edit still registers as drift.
		const item = {
			id: EXTERNAL_ID,
			title: "Stored title",
			description: "Stored body",
			raw: { column: { name: "In Progress" } },
		};
		vi.mocked(fetchPMItemsByIds).mockResolvedValue({
			items: [item],
			hasNextPage: false,
		});

		const readbackHash = await readbackPmCanonicalHash(READBACK_INPUT);

		const polled = normalizePolledState(item, {
			kind: "mcp",
			pmTool: "fizzy",
		});
		const pollHash = computePmHash(polled.title, polled.description);

		expect(readbackHash).toBe(pollHash);
	});

	it("returns null on fetch error → caller falls back to the pushed-content hash", async () => {
		vi.mocked(fetchPMItemsByIds).mockRejectedValue(
			new Error("MCP timeout"),
		);
		expect(await readbackPmCanonicalHash(READBACK_INPUT)).toBeNull();
	});

	it("returns null when the item was not found (no baseline guess)", async () => {
		vi.mocked(fetchPMItemsByIds).mockResolvedValue({
			items: [],
			hasNextPage: false,
			failedIds: [EXTERNAL_ID],
			notFoundIds: [EXTERNAL_ID],
		});
		expect(await readbackPmCanonicalHash(READBACK_INPUT)).toBeNull();
	});

	it("returns null when the fetch yields no items", async () => {
		vi.mocked(fetchPMItemsByIds).mockResolvedValue({
			items: [],
			hasNextPage: false,
		});
		expect(await readbackPmCanonicalHash(READBACK_INPUT)).toBeNull();
	});
});

describe("stampPmSyncSuccess — pmCanonicalHash baseline", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		userStoryUpdateMock.mockResolvedValue({});
		userStoryUpdateManyMock.mockResolvedValue({ count: 1 });
	});

	it("baselines lastSyncedPmHash from pmCanonicalHash (the readback) when provided", async () => {
		await stampPmSyncSuccess({
			itemType: "story",
			itemId: STORY_ID,
			title: "pushed title",
			description: "pushed description",
			pmCanonicalHash: "READBACK_HASH",
		});

		expect(userStoryUpdateMock).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: STORY_ID },
				data: expect.objectContaining({
					lastSyncedPmHash: "READBACK_HASH",
				}),
			}),
		);
		expect(userStoryUpdateManyMock).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: STORY_ID, ...UNLESS_PENDING_FOR_AN_ATTEMPT },
				data: expect.objectContaining({ lastPmSyncStatus: "SUCCESS" }),
			}),
		);
	});

	it("falls back to hashing the pushed content when pmCanonicalHash is null or omitted", async () => {
		const expected = computePmHash("pushed title", "pushed description");

		await stampPmSyncSuccess({
			itemType: "story",
			itemId: STORY_ID,
			title: "pushed title",
			description: "pushed description",
			pmCanonicalHash: null,
		});
		expect(userStoryUpdateMock).toHaveBeenLastCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ lastSyncedPmHash: expected }),
			}),
		);

		await stampPmSyncSuccess({
			itemType: "story",
			itemId: STORY_ID,
			title: "pushed title",
			description: "pushed description",
		});
		expect(userStoryUpdateMock).toHaveBeenLastCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ lastSyncedPmHash: expected }),
			}),
		);
	});
});

describe("failed-media placeholders are stripped before the AI-update push", () => {
	// The pull ingester substitutes `[Image could not be imported …]` when a
	// PM-tool attachment can't be downloaded (Fizzy card 2027). Pushing that
	// token back overwrites the live attachment reference in the PM tool — the
	// real `_apis/wit/attachments/…` markup becomes inert text and the image is
	// gone from the work item. `syncStoryToPM` and `syncStoryViaRest`
	// both strip it; this path (AI-update / hierarchy) must too.
	const PLACEHOLDER =
		"[Image could not be imported from Azure DevOps: shot.png]";

	beforeEach(() => {
		vi.clearAllMocks();
		userStoryUpdateMock.mockResolvedValue({});
		userStoryUpdateManyMock.mockResolvedValue({ count: 1 });
		vi.mocked(discoverPMToolCapabilities).mockResolvedValue(
			makeCapabilities() as never,
		);
		vi.mocked(executeMcpTool).mockResolvedValue({
			success: true,
			output: {},
		} as never);
	});

	function pushedDescription(): string {
		const call = vi
			.mocked(executeMcpTool)
			.mock.calls.find(
				([arg]) =>
					(arg as { toolName: string }).toolName === "update_card",
			);
		if (!call) {
			throw new Error("update_card was never called");
		}
		return String(
			(call[0] as { args: Record<string, unknown> }).args.description ??
				"",
		);
	}

	it("does not push an image placeholder to the PM tool", async () => {
		vi.mocked(getStoryById).mockResolvedValue(
			makeStory({
				description: `<p>Before</p><p><em>${PLACEHOLDER}</em></p><p>After</p>`,
			}) as never,
		);

		await syncWorkItemToPM(baseInput);

		expect(pushedDescription()).not.toContain("could not be imported");
	});

	it("keeps the surrounding description when stripping", async () => {
		vi.mocked(getStoryById).mockResolvedValue(
			makeStory({
				description: `<p>Before</p><p><em>${PLACEHOLDER}</em></p><p>After</p>`,
			}) as never,
		);

		await syncWorkItemToPM(baseInput);

		expect(pushedDescription()).toContain("Before");
		expect(pushedDescription()).toContain("After");
	});
});
