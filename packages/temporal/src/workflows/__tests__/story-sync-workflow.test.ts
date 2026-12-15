/**
 * Workflow-level integration tests for `storySyncWorkflow`.
 *
 * Covers the activity-call orchestration for:
 *   1. REST pull (mcpConfigId=null, synthetic GitLab REST capabilities).
 *      Exercises the path added in T7-T11 where the workflow proceeds past
 *      `discoverPMToolCapabilities` even when no MCPConfig exists, then
 *      dispatches `listWorkItemsFromPM` + `createOrUpdateStoryFromPMItem`
 *      against the REST source.
 *   2. MCP pull regression (mcpConfigId="cfg-1"). Confirms the historical
 *      MCP path is unchanged after T11's input-widening refactor.
 *   3. REST push deferral. The workflow's push branch isn't yet wired to
 *      REST: when capabilities.taskCreation/taskUpdate are absent (which
 *      is what the synthetic REST PMToolCapabilities deliberately returns
 *      per `story-sync.ts:849`), each story falls through to the
 *      "PM tool does not support task creation" error and the workflow
 *      surfaces failedCount > 0 with success=false.
 *
 * Test harness pattern follows existing workflow tests in this repo
 * (e.g. `orchestrator-memory-regression.test.ts`,
 * `incident-lifecycle.test.ts`): we mock `@temporalio/workflow` so
 * `proxyActivities` returns plain vi.fn stubs, then invoke the workflow
 * as a regular async function. This trades Temporal-specific behaviour
 * (retries, signals, queries, timers) for full control over activity
 * return values — the deterministic-replay surface is covered by
 * `__tests__/replay-validation.test.ts`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const activityStubs = vi.hoisted(() => ({
	getStoriesToSync: vi.fn(),
	updateStoryExternalRefs: vi.fn(),
	discoverPMToolCapabilities: vi.fn(),
	listAllFizzyCards: vi.fn(),
	listWorkItemsFromPM: vi.fn(),
	fetchPMItemsByIds: vi.fn(),
	createOrUpdateStoryFromPMItem: vi.fn(),
	deleteStoriesNotInPMList: vi.fn(),
	executeMcpTool: vi.fn(),
	createStoryInPmWithClaim: vi.fn(),
	closeStorySyncJob: vi.fn(),
	createOrUpdateTestCaseFromPMItem: vi.fn(),
	autoFillStoryCategories: vi.fn(async () => ({ assigned: 0 })),
	renderAdoStoryFieldsForPush: vi.fn(),
	checkStoryPmLink: vi.fn(async () => ({ success: true })),
	detectAndStampPmPushConflict: vi.fn(async () => ({
		hasConflict: false,
	})),
}));

const patchedMock = vi.hoisted(() => vi.fn((_patchId: string) => true));

vi.mock("@temporalio/workflow", async () => {
	// Pull the real `ApplicationFailure` / `ActivityFailure` so the
	// workflow's `error instanceof ApplicationFailure` branches still
	// behave correctly when activities reject.
	const actual = await vi.importActual<typeof import("@temporalio/workflow")>(
		"@temporalio/workflow",
	);
	return {
		ApplicationFailure: actual.ApplicationFailure,
		ActivityFailure: actual.ActivityFailure,
		log: {
			info: vi.fn(),
			warn: vi.fn(),
			error: vi.fn(),
			debug: vi.fn(),
		},
		defineSignal: (name: string) => ({ name, type: "signal" as const }),
		defineQuery: (name: string) => ({ name, type: "query" as const }),
		setHandler: vi.fn(),
		patched: patchedMock,
		proxyActivities: vi.fn(() => activityStubs),
	};
});

import { log, setHandler } from "@temporalio/workflow";

import { closeArgsFrom, storySyncWorkflow } from "../story-sync-workflow";
import { testCaseSyncWorkflow } from "../test-case-sync-workflow";

// =============================================================================
// Capability fixtures
// =============================================================================

/**
 * Mirror of the synthetic REST-GitLab capabilities produced by
 * `discoverPMToolCapabilities` when `mcpConfigId == null`. Keeping this
 * inline (rather than importing from the activity) makes the contract
 * the workflow depends on explicit at the test boundary.
 */
const REST_GITLAB_CAPABILITIES = {
	hasPMCapabilities: true,
	containerHierarchy: [],
	taskList: {
		toolName: "rest:gitlab.issues.list",
		containerParam: "containerId",
		allParams: [{ name: "containerId" }],
	},
	taskGet: {
		toolName: "rest:gitlab.issues.get",
		idParam: "id",
		allParams: [{ name: "id" }],
	},
	// taskCreation / taskUpdate intentionally absent — REST push is a
	// separate follow-up (see story-sync.ts:849).
	detectedType: "gitlab" as const,
	availableTools: ["rest:gitlab.issues.list", "rest:gitlab.issues.get"],
};

/**
 * Equivalent MCP-side capability shape for a Fizzy-style server. Includes
 * taskCreation + taskUpdate so a hypothetical push regression test (not
 * required by T12) could re-use this fixture.
 */
const MCP_FIZZY_CAPABILITIES = {
	hasPMCapabilities: true,
	containerHierarchy: [],
	taskCreation: {
		toolName: "create_card",
		containerParam: "board_id",
		titleParam: "title",
		descriptionParam: "description",
		allParams: [
			{ name: "board_id" },
			{ name: "title" },
			{ name: "description" },
		],
	},
	taskUpdate: {
		toolName: "update_card",
		idParam: "card_id",
		titleParam: "title",
		descriptionParam: "description",
		allParams: [
			{ name: "card_id" },
			{ name: "title" },
			{ name: "description" },
		],
	},
	taskGet: {
		toolName: "get_card",
		idParam: "card_id",
		allParams: [{ name: "card_id" }],
	},
	taskList: {
		toolName: "list_cards",
		containerParam: "board_id",
		allParams: [{ name: "board_id" }],
	},
	detectedType: "fizzy" as const,
	availableTools: ["create_card", "update_card", "get_card", "list_cards"],
};

const MCP_GITHUB_CAPABILITIES = {
	hasPMCapabilities: true,
	containerHierarchy: [],
	taskList: {
		toolName: "github_list_issues",
		containerParam: "repo",
		allParams: [{ name: "repo" }],
	},
	detectedType: "github" as const,
	availableTools: ["github_list_issues"],
};

// =============================================================================
// Pull tests
// =============================================================================

describe("storySyncWorkflow — pull orchestration", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		// Defaults that apply to both REST and MCP pull paths.
		activityStubs.getStoriesToSync.mockResolvedValue([]);
		activityStubs.listWorkItemsFromPM.mockResolvedValue({
			items: [
				{
					id: "1",
					title: "Issue 1",
					description: "first",
					url: "https://gitlab.example/issues/1",
				},
				{
					id: "2",
					title: "Issue 2",
					description: "second",
					url: "https://gitlab.example/issues/2",
				},
			],
			total: 2,
		});
		activityStubs.fetchPMItemsByIds.mockResolvedValue({
			items: [
				{
					id: "1",
					title: "Issue 1",
					description: "first",
					url: "https://gitlab.example/issues/1",
				},
				{
					id: "2",
					title: "Issue 2",
					description: "second",
					url: "https://gitlab.example/issues/2",
				},
			],
			failedIds: [],
			failedIdErrors: {},
		});
		activityStubs.createOrUpdateStoryFromPMItem
			.mockResolvedValueOnce({
				created: true,
				storyId: "s-1",
				identifier: "F-1",
				externalId: "1",
				externalUrl: "https://gitlab.example/issues/1",
			})
			.mockResolvedValueOnce({
				created: true,
				storyId: "s-2",
				identifier: "F-2",
				externalId: "2",
				externalUrl: "https://gitlab.example/issues/2",
			});
		activityStubs.deleteStoriesNotInPMList.mockResolvedValue({
			deletedCount: 0,
		});
		activityStubs.updateStoryExternalRefs.mockResolvedValue(undefined);
		activityStubs.listAllFizzyCards.mockResolvedValue(null);
	});

	it.each([true, false])(
		"handles the page cap with patch enabled=%s",
		async (enabled) => {
			patchedMock.mockImplementation((id) =>
				id === "pm-listing-completeness-v1" ? enabled : true,
			);
			activityStubs.discoverPMToolCapabilities.mockResolvedValue(
				MCP_GITHUB_CAPABILITIES,
			);
			activityStubs.listWorkItemsFromPM.mockResolvedValue({
				items: Array.from({ length: 50 }, (_, index) => ({
					id: `example-issue-${index}`,
					title: "Example issue",
				})),
				hasNextPage: true,
			});
			activityStubs.createOrUpdateStoryFromPMItem
				.mockReset()
				.mockResolvedValue({
					created: false,
					storyId: "example-story",
					externalId: "example-issue",
				});
			try {
				await storySyncWorkflow({
					projectId: "example-project",
					mcpServerId: "example-server",
					mcpConfigId: "example-config",
					containerId: "example-repo",
					userId: "example-user",
					organizationId: "example-org",
					direction: "pull",
				});
				expect(activityStubs.listWorkItemsFromPM).toHaveBeenCalledTimes(
					200,
				);
				if (enabled) {
					expect(
						activityStubs.deleteStoriesNotInPMList,
					).not.toHaveBeenCalled();
					expect(log.warn).toHaveBeenCalledWith(
						"PM listing reached the page cap before completion",
						expect.any(Object),
					);
				} else {
					expect(
						activityStubs.deleteStoriesNotInPMList,
					).toHaveBeenCalledTimes(1);
				}
				expect(patchedMock).toHaveBeenCalledWith(
					"pm-listing-completeness-v1",
				);
			} finally {
				patchedMock.mockImplementation(() => true);
			}
		},
	);

	it("passes cumulative raw rows as the offset and deletes after a short listing", async () => {
		activityStubs.discoverPMToolCapabilities.mockResolvedValue(
			MCP_GITHUB_CAPABILITIES,
		);
		activityStubs.listWorkItemsFromPM
			.mockResolvedValueOnce({
				items: [{ id: "example-issue", title: "Example issue" }],
				rawCount: 2,
				total: 3,
				hasNextPage: true,
			})
			.mockResolvedValueOnce({
				items: [],
				rawCount: 1,
				total: 3,
				hasNextPage: false,
			});
		await storySyncWorkflow({
			projectId: "example-project",
			mcpServerId: "example-server",
			mcpConfigId: "example-config",
			containerId: "example-repo",
			userId: "example-user",
			organizationId: "example-org",
			direction: "pull",
		});
		expect(activityStubs.listWorkItemsFromPM).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({ offset: 0 }),
		);
		expect(activityStubs.listWorkItemsFromPM).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({ offset: 2 }),
		);
		expect(activityStubs.deleteStoriesNotInPMList).toHaveBeenCalledTimes(1);
		expect(
			patchedMock.mock.calls.filter(
				([id]) => id === "pm-listing-completeness-v1",
			),
		).toHaveLength(1);
	});

	it.each([
		{ count: 20, hasMore: true, deletes: false },
		{ count: 20, hasMore: false, deletes: true },
		{ count: 20, hasMore: undefined, deletes: true },
		{ count: 0, hasMore: true, deletes: true },
	])(
		"handles a stopping offset page: $count rows, hasMore=$hasMore",
		async ({ count, hasMore, deletes }) => {
			activityStubs.discoverPMToolCapabilities.mockResolvedValue({
				...MCP_GITHUB_CAPABILITIES,
				taskList: {
					...MCP_GITHUB_CAPABILITIES.taskList,
					paginationInfo: { style: "offset-skip", skipParam: "skip" },
				},
			});
			const items = (length: number) =>
				Array.from({ length }, (_, index) => ({
					id: `example-issue-${index}`,
					title: "Example issue",
				}));
			activityStubs.listWorkItemsFromPM
				.mockReset()
				.mockResolvedValueOnce({
					items: items(50),
					rawCount: 50,
					hasMore: true,
				})
				.mockResolvedValueOnce({
					items: items(37),
					rawCount: 37,
				})
				.mockResolvedValueOnce({
					items: items(count),
					rawCount: count,
					hasMore,
				});
			activityStubs.createOrUpdateStoryFromPMItem
				.mockReset()
				.mockResolvedValue({
					storyId: "example-story",
					externalId: "example-issue",
				});
			await storySyncWorkflow({
				projectId: "example-project",
				mcpServerId: "example-server",
				mcpConfigId: "example-config",
				containerId: "example-repo",
				userId: "example-user",
				organizationId: "example-org",
				direction: "pull",
			});
			expect(activityStubs.listWorkItemsFromPM).toHaveBeenCalledTimes(3);
			expect(
				activityStubs.deleteStoriesNotInPMList,
			).toHaveBeenCalledTimes(deletes ? 1 : 0);
			if (!deletes) {
				expect(log.warn).toHaveBeenCalledWith(
					"PM listing stopped on a page reporting more results",
					expect.any(Object),
				);
			}
		},
	);

	it.each([
		{ kind: "story", enabled: true },
		{ kind: "story", enabled: false },
		{ kind: "test-case", enabled: true },
		{ kind: "test-case", enabled: false },
	])(
		"continues after a mid-board short page: $kind, patch=$enabled",
		async ({ kind, enabled }) => {
			patchedMock.mockImplementation((id) =>
				id === "pm-listing-completeness-v1" ? enabled : true,
			);
			activityStubs.discoverPMToolCapabilities.mockResolvedValue(
				MCP_GITHUB_CAPABILITIES,
			);
			const items = (page: number, length: number) =>
				Array.from({ length }, (_, index) => ({
					id: `example-issue-${page}-${index}`,
					title: "Example issue",
				}));
			activityStubs.listWorkItemsFromPM
				.mockReset()
				.mockResolvedValueOnce({ items: items(1, 50), rawCount: 50 })
				.mockResolvedValueOnce({ items: items(2, 37), rawCount: 37 })
				.mockResolvedValueOnce({ items: items(3, 37), rawCount: 37 })
				.mockResolvedValueOnce({ items: [], rawCount: 0 });
			activityStubs.createOrUpdateStoryFromPMItem
				.mockReset()
				.mockResolvedValue({
					storyId: "example-story",
					externalId: "example-issue",
				});
			activityStubs.createOrUpdateTestCaseFromPMItem.mockResolvedValue({
				testCaseId: "example-case",
				externalId: "example-issue",
			});
			try {
				const workflow =
					kind === "story" ? storySyncWorkflow : testCaseSyncWorkflow;
				const output = await workflow({
					projectId: "example-project",
					mcpServerId: "example-server",
					mcpConfigId: "example-config",
					containerId: "example-repo",
					userId: "example-user",
					organizationId: "example-org",
					direction: "pull",
				});
				expect(activityStubs.listWorkItemsFromPM).toHaveBeenCalledTimes(
					4,
				);
				expect(
					activityStubs.listWorkItemsFromPM,
				).toHaveBeenNthCalledWith(
					4,
					expect.objectContaining({ page: 4 }),
				);
				expect(output.syncedCount).toBe(124);
				if (kind === "story") {
					expect(
						activityStubs.deleteStoriesNotInPMList,
					).toHaveBeenCalledWith(
						expect.objectContaining({
							pmExternalIds: expect.arrayContaining([
								"example-issue-3-36",
							]),
						}),
					);
				}
			} finally {
				patchedMock.mockImplementation(() => true);
			}
		},
	);

	it.each(["story", "test-case"])(
		"keeps legacy %s loop decisions despite rawCount",
		async (kind) => {
			patchedMock.mockImplementation(
				(id) => id !== "pm-listing-completeness-v1",
			);
			activityStubs.discoverPMToolCapabilities.mockResolvedValue(
				MCP_GITHUB_CAPABILITIES,
			);
			activityStubs.listWorkItemsFromPM
				.mockResolvedValueOnce({
					items: [{ id: "example-issue", title: "Example issue" }],
					rawCount: 50,
					total: 2,
				})
				.mockResolvedValue({
					items: [],
					rawCount: 37,
					total: 2,
					hasMore: true,
				});
			activityStubs.createOrUpdateTestCaseFromPMItem.mockResolvedValue({
				testCaseId: "example-case",
				externalId: "example-issue",
			});
			try {
				const workflow =
					kind === "story" ? storySyncWorkflow : testCaseSyncWorkflow;
				await workflow({
					projectId: "example-project",
					mcpServerId: "example-server",
					mcpConfigId: "example-config",
					containerId: "example-repo",
					userId: "example-user",
					organizationId: "example-org",
					direction: "pull",
				});
				expect(activityStubs.listWorkItemsFromPM).toHaveBeenCalledTimes(
					2,
				);
				for (const [args] of activityStubs.listWorkItemsFromPM.mock
					.calls) {
					expect(args).not.toHaveProperty("offset");
				}
				if (kind === "story") {
					expect(
						activityStubs.deleteStoriesNotInPMList,
					).toHaveBeenCalledTimes(1);
				}
				expect(
					patchedMock.mock.calls.filter(
						([id]) => id === "pm-listing-completeness-v1",
					),
				).toHaveLength(1);
			} finally {
				patchedMock.mockImplementation(() => true);
			}
		},
	);

	it.each([0, 1])(
		"skips both delete paths for incomplete listings with %i items",
		async (count) => {
			activityStubs.discoverPMToolCapabilities.mockResolvedValue(
				MCP_GITHUB_CAPABILITIES,
			);
			activityStubs.listWorkItemsFromPM
				.mockResolvedValueOnce({
					items: count ? [{ id: "42", title: "Example issue" }] : [],
					total: 100,
					hasNextPage: false,
					listingComplete: false,
				})
				.mockResolvedValue({ items: [], hasNextPage: false });
			const output = await storySyncWorkflow({
				projectId: "example-project",
				mcpServerId: "example-server",
				mcpConfigId: "example-config",
				containerId: "example-repo",
				userId: "example-user",
				organizationId: "example-org",
				direction: "pull",
			});
			expect(
				activityStubs.deleteStoriesNotInPMList,
			).not.toHaveBeenCalled();
			expect(
				activityStubs.createOrUpdateStoryFromPMItem,
			).toHaveBeenCalledTimes(count);
			expect(output.syncedCount).toBe(count);
			const progressHandler = vi
				.mocked(setHandler)
				.mock.calls.find(
					([definition]) => definition.name === "progress",
				)?.[1];
			expect(progressHandler).toBeDefined();
			expect(
				(progressHandler as () => { message: string })().message,
			).toContain(
				"Orphan removal skipped because the PM listing was incomplete",
			);
			expect(log.warn).toHaveBeenCalledWith(
				"Orphan removal skipped because the PM listing was incomplete",
				expect.any(Object),
			);
		},
	);
	it.each([0, 1])(
		"retains delete calls for complete and legacy listings with %i items",
		async (count) => {
			const run = async (listingComplete?: boolean) => {
				vi.clearAllMocks();
				activityStubs.discoverPMToolCapabilities.mockResolvedValue(
					MCP_GITHUB_CAPABILITIES,
				);
				activityStubs.listWorkItemsFromPM.mockResolvedValue({
					items: count ? [{ id: "42", title: "Example issue" }] : [],
					total: count,
					hasNextPage: false,
					...(listingComplete === undefined
						? {}
						: { listingComplete }),
				});
				activityStubs.createOrUpdateStoryFromPMItem
					.mockReset()
					.mockResolvedValue({
						created: true,
						storyId: "example-story",
						identifier: "EX-1",
						externalId: "42",
					});
				const output = await storySyncWorkflow({
					projectId: "example-project",
					mcpServerId: "example-server",
					mcpConfigId: "example-config",
					containerId: "example-repo",
					userId: "example-user",
					organizationId: "example-org",
					direction: "pull",
				});
				expect(
					activityStubs.deleteStoriesNotInPMList,
				).toHaveBeenCalledTimes(1);
				expect(
					activityStubs.deleteStoriesNotInPMList,
				).toHaveBeenCalledWith(
					expect.objectContaining({
						pmExternalIds: count ? ["42"] : [],
					}),
				);
				return {
					output,
					calls: Object.fromEntries(
						Object.entries(activityStubs).map(([name, stub]) => [
							name,
							structuredClone(stub.mock.calls),
						]),
					),
				};
			};
			const legacy = await run();
			expect(await run(true)).toEqual(legacy);
		},
	);
	const pullInput = {
		projectId: "proj-1",
		mcpServerId: "srv-gl",
		mcpConfigId: null,
		containerId: "100",
		userId: "user-1",
		organizationId: "org-1",
		direction: "pull" as const,
	};

	it("fills auto-fill categories for the pulled items", async () => {
		activityStubs.discoverPMToolCapabilities.mockResolvedValue(
			REST_GITLAB_CAPABILITIES,
		);

		await storySyncWorkflow(pullInput);

		expect(activityStubs.autoFillStoryCategories).toHaveBeenCalledWith({
			projectId: "proj-1",
			organizationId: "org-1",
			userId: "user-1",
			storyIds: ["s-1", "s-2"],
		});
	});

	it("keeps histories from before category auto-fill free of the activity", async () => {
		activityStubs.discoverPMToolCapabilities.mockResolvedValue(
			REST_GITLAB_CAPABILITIES,
		);
		patchedMock.mockImplementation(
			(id) => id !== "story-category-auto-fill-v1",
		);

		await storySyncWorkflow(pullInput);

		expect(activityStubs.autoFillStoryCategories).not.toHaveBeenCalled();
		patchedMock.mockImplementation(() => true);
	});

	it("completes the pull when category auto-fill fails", async () => {
		activityStubs.discoverPMToolCapabilities.mockResolvedValue(
			REST_GITLAB_CAPABILITIES,
		);
		activityStubs.autoFillStoryCategories.mockRejectedValueOnce(
			new Error("activity timed out"),
		);

		const output = await storySyncWorkflow(pullInput);

		expect(output.success).toBe(true);
		expect(output.syncedCount).toBe(2);
	});

	it("REST pull: synthetic GitLab capabilities → workflow imports 2 stories", async () => {
		activityStubs.discoverPMToolCapabilities.mockResolvedValue(
			REST_GITLAB_CAPABILITIES,
		);

		const output = await storySyncWorkflow({
			projectId: "proj-1",
			mcpServerId: "srv-gl",
			mcpConfigId: null, // REST path
			containerId: "100",
			userId: "user-1",
			organizationId: "org-1",
			direction: "pull",
		});

		expect(output.success).toBe(true);
		expect(output.totalStories).toBe(2);
		expect(output.syncedCount).toBe(2);
		expect(output.failedCount).toBe(0);

		// Capability guard ran with the REST-shaped input.
		expect(activityStubs.discoverPMToolCapabilities).toHaveBeenCalledWith(
			expect.objectContaining({
				mcpConfigId: null,
				mcpServerId: "srv-gl",
				containerId: "100",
			}),
		);

		// listWorkItemsFromPM was called with mcpConfigId=null — the REST
		// path is plumbed end-to-end through `callPmToolWithFallback`.
		expect(activityStubs.listWorkItemsFromPM).toHaveBeenCalledWith(
			expect.objectContaining({
				mcpConfigId: null,
				mcpServerId: "srv-gl",
				containerId: "100",
				capabilities: REST_GITLAB_CAPABILITIES,
			}),
		);

		// Each PM item produced exactly one story-create call.
		expect(
			activityStubs.createOrUpdateStoryFromPMItem,
		).toHaveBeenCalledTimes(2);
		expect(
			activityStubs.createOrUpdateStoryFromPMItem,
		).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({
				externalId: "1",
				title: "Issue 1",
				mcpConfigId: null,
				mcpServerId: "srv-gl",
				capabilities: REST_GITLAB_CAPABILITIES,
			}),
		);
		expect(
			activityStubs.createOrUpdateStoryFromPMItem,
		).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				externalId: "2",
				title: "Issue 2",
				mcpConfigId: null,
				mcpServerId: "srv-gl",
			}),
		);

		// Orphan deletion ran for a full (non-selective) pull, with the
		// list of PM IDs we just imported.
		expect(activityStubs.deleteStoriesNotInPMList).toHaveBeenCalledWith({
			projectId: "proj-1",
			organizationId: "org-1",
			pmExternalIds: ["1", "2"],
			containerId: "100",
			mcpServerId: "srv-gl",
			mcpConfigId: null,
			userId: "user-1",
			pmTool: "gitlab",
			additionalContext: undefined,
		});
	});

	it("MCP pull regression: existing MCP path still completes with mcpConfigId=cfg-1", async () => {
		activityStubs.discoverPMToolCapabilities.mockResolvedValue(
			MCP_FIZZY_CAPABILITIES,
		);
		// Fizzy uses listAllFizzyCards when detectedType === "fizzy".
		activityStubs.listAllFizzyCards.mockResolvedValue({
			items: [
				{
					id: "1",
					title: "Issue 1",
					description: "first",
				},
				{
					id: "2",
					title: "Issue 2",
					description: "second",
				},
			],
		});

		const output = await storySyncWorkflow({
			projectId: "proj-2",
			mcpServerId: "srv-fizzy",
			mcpConfigId: "cfg-1", // MCP path
			containerId: "board-xyz",
			userId: "user-2",
			organizationId: "org-2",
			direction: "pull",
		});

		expect(output.success).toBe(true);
		expect(output.syncedCount).toBe(2);
		expect(output.failedCount).toBe(0);

		// The MCP path threads mcpConfigId="cfg-1" through every activity
		// — this is the regression we want to guard.
		expect(activityStubs.discoverPMToolCapabilities).toHaveBeenCalledWith(
			expect.objectContaining({ mcpConfigId: "cfg-1" }),
		);
		expect(activityStubs.listAllFizzyCards).toHaveBeenCalledWith(
			expect.objectContaining({ mcpConfigId: "cfg-1" }),
		);
		expect(
			activityStubs.createOrUpdateStoryFromPMItem,
		).toHaveBeenCalledWith(
			expect.objectContaining({ mcpConfigId: "cfg-1" }),
		);
		expect(patchedMock).not.toHaveBeenCalledWith(
			"pm-listing-completeness-v1",
		);
	});

	it("MCP generic pull forwards the discovered capabilities to pagination", async () => {
		activityStubs.discoverPMToolCapabilities.mockResolvedValue(
			MCP_GITHUB_CAPABILITIES,
		);

		const output = await storySyncWorkflow({
			projectId: "proj-github",
			mcpServerId: "srv-github",
			mcpConfigId: "cfg-github",
			containerId: "owner/repo",
			userId: "user-github",
			organizationId: "org-github",
			direction: "pull",
		});

		expect(output.success).toBe(true);
		expect(activityStubs.listAllFizzyCards).not.toHaveBeenCalled();
		expect(activityStubs.listWorkItemsFromPM).toHaveBeenCalledWith(
			expect.objectContaining({
				mcpConfigId: "cfg-github",
				containerId: "owner/repo",
				capabilities: MCP_GITHUB_CAPABILITIES,
			}),
		);
	});

	it("REST pull (selective): uses fetchPMItemsByIds fast path and skips orphan deletion", async () => {
		activityStubs.discoverPMToolCapabilities.mockResolvedValue(
			REST_GITLAB_CAPABILITIES,
		);

		const output = await storySyncWorkflow({
			projectId: "proj-3",
			mcpServerId: "srv-gl",
			mcpConfigId: null,
			containerId: "100",
			userId: "user-1",
			organizationId: "org-1",
			direction: "pull",
			pmExternalIds: ["1", "2"],
		});

		expect(output.success).toBe(true);
		expect(output.syncedCount).toBe(2);
		// Selective pull takes the taskGet fast path — listWorkItemsFromPM
		// must NOT be called (otherwise we'd re-introduce the backlog-
		// pagination failure mode the fast path exists to bypass).
		expect(activityStubs.listWorkItemsFromPM).not.toHaveBeenCalled();
		expect(patchedMock).not.toHaveBeenCalledWith(
			"pm-listing-completeness-v1",
		);
		expect(activityStubs.fetchPMItemsByIds).toHaveBeenCalledWith(
			expect.objectContaining({
				mcpConfigId: null,
				externalIds: ["1", "2"],
			}),
		);
		// Selective pull deliberately skips orphan deletion (the fetched
		// list is intentionally partial).
		expect(activityStubs.deleteStoriesNotInPMList).not.toHaveBeenCalled();
	});
});

// =============================================================================
// Push tests
// =============================================================================

/**
 * `patched` answering false for one patch id: runs the workflow's old branch.
 * This tests that branch's orchestration only; replay compatibility is not
 * covered here (see `__tests__/replay-validation.test.ts`).
 */
function recordedBefore(patchId: string) {
	patchedMock.mockImplementation(
		(id: string) => id !== patchId && id !== "bulk-sync-link-guard-v1",
	);
}

describe("storySyncWorkflow — push orchestration", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		patchedMock.mockImplementation(() => true);
		activityStubs.createStoryInPmWithClaim.mockResolvedValue({
			success: true,
			externalId: "new-1",
			externalUrl: "https://gitlab.example/issues/new-1",
			outcome: "created",
		});
		activityStubs.getStoriesToSync.mockResolvedValue([
			{
				id: "story-1",
				identifier: "F-1",
				title: "First story",
				description: "Body",
				externalId: null,
				externalUrl: null,
			},
		]);
		activityStubs.executeMcpTool.mockResolvedValue({
			success: true,
			output: {
				content: [
					{
						type: "text",
						text: JSON.stringify({
							id: "new-1",
							url: "https://gitlab.example/issues/new-1",
						}),
					},
				],
			},
			durationMs: 10,
		});
		activityStubs.updateStoryExternalRefs.mockResolvedValue(undefined);
	});

	it("pushes embedded notes and release headers across long whitespace promptly", async () => {
		activityStubs.discoverPMToolCapabilities.mockResolvedValue({
			...MCP_FIZZY_CAPABILITIES,
			detectedType: "github",
		});
		const gap = "\n\t".repeat(40_000);
		activityStubs.getStoriesToSync.mockResolvedValue([
			{
				id: "story-1",
				identifier: "F-1",
				title: "First story",
				acceptanceCriteria: `${gap}Done###${gap}**Notes & Links**\nGuide\n##${gap}Release Notes\nShipped`,
			},
		]);
		const start = performance.now();
		await storySyncWorkflow({
			projectId: "proj-5",
			mcpServerId: "srv-1",
			mcpConfigId: "cfg-1",
			containerId: "board-xyz",
			userId: "user-2",
			organizationId: "org-2",
			direction: "push",
		});
		expect(performance.now() - start).toBeLessThan(1_000);
		expect(activityStubs.createStoryInPmWithClaim).toHaveBeenCalledWith(
			expect.objectContaining({
				createArgs: expect.objectContaining({
					description:
						"**Acceptance Criteria:**\n\nDone\n\n**Notes / Links:**\n\nGuide\n\n**Release Notes:**\n\nShipped",
				}),
			}),
		);
	});

	it("REST push deferral: synthetic capabilities lack taskCreation → workflow surfaces failure", async () => {
		// REST capabilities deliberately omit taskCreation/taskUpdate
		// (per story-sync.ts:849) so the workflow's push branch falls
		// through to the explicit "does not support task creation"
		// error. This guards the deferred-push contract: REST push is
		// out-of-scope until a follow-up task wires it through.
		activityStubs.discoverPMToolCapabilities.mockResolvedValue(
			REST_GITLAB_CAPABILITIES,
		);

		const output = await storySyncWorkflow({
			projectId: "proj-4",
			mcpServerId: "srv-gl",
			mcpConfigId: null,
			containerId: "100",
			userId: "user-1",
			organizationId: "org-1",
			direction: "push",
		});

		// Workflow completes (doesn't throw) but every story failed.
		expect(output.success).toBe(false);
		expect(output.failedCount).toBe(1);
		expect(output.syncedCount).toBe(0);
		expect(output.results[0]?.error ?? "").toContain(
			"does not support task creation",
		);
		// executeMcpTool was never called — we never reached an MCP dispatch.
		expect(activityStubs.executeMcpTool).not.toHaveBeenCalled();
	});

	it("old branch (patched false for bulk-sync-create-claim-v1): full Fizzy capabilities → workflow creates via executeMcpTool", async () => {
		recordedBefore("bulk-sync-create-claim-v1");
		activityStubs.discoverPMToolCapabilities.mockResolvedValue(
			MCP_FIZZY_CAPABILITIES,
		);

		const output = await storySyncWorkflow({
			projectId: "proj-5",
			mcpServerId: "srv-fizzy",
			mcpConfigId: "cfg-1",
			containerId: "board-xyz",
			userId: "user-2",
			organizationId: "org-2",
			direction: "push",
		});

		expect(output.success).toBe(true);
		expect(output.syncedCount).toBe(1);
		expect(output.failedCount).toBe(0);

		// The MCP path uses executeMcpTool with the discovered create tool.
		expect(activityStubs.executeMcpTool).toHaveBeenCalledWith(
			expect.objectContaining({
				toolName: "create_card",
				mcpConfigId: "cfg-1",
			}),
		);
		// External refs were persisted for the newly-created card.
		expect(activityStubs.updateStoryExternalRefs).toHaveBeenCalledWith(
			expect.objectContaining({
				storyId: "story-1",
				externalId: "new-1",
			}),
		);
		expect(activityStubs.createStoryInPmWithClaim).not.toHaveBeenCalled();
	});

	it("HTML tools get the shared converter: a nested list and the Fizzy back-link render as HTML", async () => {
		activityStubs.discoverPMToolCapabilities.mockResolvedValue(
			MCP_FIZZY_CAPABILITIES,
		);
		activityStubs.getStoriesToSync.mockResolvedValue([
			{
				id: "story-1",
				identifier: "F-1",
				title: "First story",
				description:
					'- Gap\n  - Impact\n\n<p><a href="https://app.example.com/s/1">View in Fabric</a></p>',
				externalId: null,
				externalUrl: null,
			},
		]);

		await storySyncWorkflow({
			projectId: "proj-5",
			mcpServerId: "srv-fizzy",
			mcpConfigId: "cfg-1",
			containerId: "board-xyz",
			userId: "user-2",
			organizationId: "org-2",
			direction: "push",
			additionalContext: { account_slug: "example-org" },
		});

		expect(activityStubs.createStoryInPmWithClaim).toHaveBeenCalledWith(
			expect.objectContaining({
				createArgs: expect.objectContaining({
					description:
						'<ul><li>Gap<ul><li>Impact</li></ul></li></ul><p><a href="https://app.example.com/s/1">View in Fabric</a></p>',
				}),
			}),
		);
	});

	it("bulk-sync-create-claim-v1: the create goes through createStoryInPmWithClaim with the built create args", async () => {
		activityStubs.discoverPMToolCapabilities.mockResolvedValue(
			MCP_FIZZY_CAPABILITIES,
		);

		const output = await storySyncWorkflow({
			projectId: "proj-5",
			mcpServerId: "srv-fizzy",
			mcpConfigId: "cfg-1",
			containerId: "board-xyz",
			userId: "user-2",
			organizationId: "org-2",
			direction: "push",
			additionalContext: { account_slug: "example-org" },
		});

		expect(patchedMock).toHaveBeenCalledWith("bulk-sync-create-claim-v1");
		expect(activityStubs.createStoryInPmWithClaim).toHaveBeenCalledTimes(1);
		expect(activityStubs.createStoryInPmWithClaim).toHaveBeenCalledWith({
			action: "create",
			storyId: "story-1",
			projectId: "proj-5",
			organizationId: "org-2",
			userId: "user-2",
			mcpConfigId: "cfg-1",
			mcpServerId: "srv-fizzy",
			pmTarget: {
				additionalContext: { account_slug: "example-org" },
				containerId: "board-xyz",
			},
			pmTool: "fizzy",
			toolLabel: "fizzy",
			toolName: "create_card",
			createArgs: {
				board_id: "board-xyz",
				title: "First story",
				description: "<p>Body</p>",
			},
		});
		// Neither the bare create nor the unclaimed link write runs.
		expect(activityStubs.executeMcpTool).not.toHaveBeenCalled();
		expect(activityStubs.updateStoryExternalRefs).not.toHaveBeenCalled();
		expect(output).toMatchObject({
			success: true,
			syncedCount: 1,
			failedCount: 0,
			results: [
				{
					storyId: "story-1",
					identifier: "F-1",
					success: true,
					externalId: "new-1",
					externalUrl: "https://gitlab.example/issues/new-1",
				},
			],
		});
	});

	it("bulk-sync-create-claim-v1: a create the activity could not confirm is counted as failed with its message", async () => {
		activityStubs.discoverPMToolCapabilities.mockResolvedValue(
			MCP_FIZZY_CAPABILITIES,
		);
		activityStubs.createStoryInPmWithClaim.mockResolvedValue({
			success: false,
			error: "a fizzy item may already exist for it",
			outcome: "create-unconfirmed",
		});

		const output = await storySyncWorkflow({
			projectId: "proj-5",
			mcpServerId: "srv-fizzy",
			mcpConfigId: "cfg-1",
			containerId: "board-xyz",
			userId: "user-2",
			organizationId: "org-2",
			direction: "push",
		});

		expect(output).toMatchObject({
			success: false,
			syncedCount: 0,
			failedCount: 1,
			results: [
				{
					storyId: "story-1",
					success: false,
					error: "a fizzy item may already exist for it",
				},
			],
		});
	});

	describe("a story linked to another PM tool", () => {
		const fizzyLinkedStory = {
			id: "story-legacy",
			identifier: "F-9",
			title: "Legacy story",
			description: "Body",
			externalId: "card-7",
			externalUrl: "https://app.fizzy.do/example-org/cards/7",
		};
		const adoInput = {
			projectId: "proj-6",
			mcpServerId: "srv-ado",
			mcpConfigId: "cfg-ado",
			containerId: "MyProject",
			userId: "user-1",
			organizationId: "org-1",
			direction: "push" as const,
		};

		beforeEach(() => {
			recordedBefore("bulk-sync-link-guard-v1");
			activityStubs.discoverPMToolCapabilities.mockResolvedValue(
				ADO_CAPABILITIES,
			);
			activityStubs.getStoriesToSync.mockResolvedValue([
				fizzyLinkedStory,
			]);
			activityStubs.createStoryInPmWithClaim.mockResolvedValue({
				success: false,
				error: "This item is linked to a ticket in a different PM tool, so Fabric did not create a new one in azure-devops.",
				outcome: "legacy-other-tool",
			});
		});

		it("bulk-sync-create-claim-v1: is refused, not created, and counted as failed", async () => {
			const output = await storySyncWorkflow(adoInput);

			expect(
				activityStubs.createStoryInPmWithClaim,
			).toHaveBeenCalledTimes(1);
			expect(activityStubs.createStoryInPmWithClaim).toHaveBeenCalledWith(
				expect.objectContaining({
					action: "refuse-legacy-link",
					storyId: "story-legacy",
					externalId: "card-7",
					projectId: "proj-6",
					toolLabel: "azure-devops",
				}),
			);
			expect(activityStubs.executeMcpTool).not.toHaveBeenCalled();
			expect(
				activityStubs.updateStoryExternalRefs,
			).not.toHaveBeenCalled();
			expect(output).toMatchObject({
				success: false,
				syncedCount: 0,
				failedCount: 1,
				results: [
					{
						storyId: "story-legacy",
						success: false,
						error: expect.stringContaining(
							"linked to a ticket in a different PM tool",
						),
					},
				],
			});
		});

		it("old branch (patched false for bulk-sync-create-claim-v1): still creates and relinks, as it did", async () => {
			recordedBefore("bulk-sync-create-claim-v1");
			activityStubs.executeMcpTool.mockResolvedValue(adoCreateResult());

			await storySyncWorkflow(adoInput);

			expect(
				activityStubs.createStoryInPmWithClaim,
			).not.toHaveBeenCalled();
			expect(activityStubs.executeMcpTool).toHaveBeenCalledWith(
				expect.objectContaining({ toolName: "wit_create_work_item" }),
			);
			expect(activityStubs.updateStoryExternalRefs).toHaveBeenCalledWith(
				expect.objectContaining({
					storyId: "story-legacy",
					externalId: "99",
				}),
			);
		});
	});
});

const ADO_CAPABILITIES = {
	hasPMCapabilities: true,
	containerHierarchy: [],
	taskCreation: {
		toolName: "wit_create_work_item",
		containerParam: "project",
		titleParam: "System.Title",
		additionalRequiredParams: [],
		allParams: [
			{ name: "project", type: "string", required: true },
			{ name: "workItemType", type: "string", required: true },
			{ name: "fields", type: "array", required: true },
		],
		fieldsBased: {
			titleKey: "System.Title",
			descriptionKey: "System.Description",
			workItemTypeParam: "workItemType",
			fieldsParam: "fields",
		},
	},
	taskUpdate: {
		toolName: "wit_update_work_item",
		idParam: "id",
		allParams: [
			{ name: "id", type: "number", required: true },
			{ name: "updates", type: "array", required: true },
		],
	},
	taskGet: {
		toolName: "wit_get_work_item",
		idParam: "id",
		allParams: [{ name: "id", type: "number", required: true }],
	},
	taskList: {
		toolName: "wit_list_work_items",
		containerParam: "project",
		allParams: [{ name: "project", type: "string", required: true }],
	},
	detectedType: "azure-devops" as const,
	availableTools: [
		"wit_create_work_item",
		"wit_update_work_item",
		"wit_get_work_item",
	],
};

function lastCreateArgs() {
	const claimed = activityStubs.createStoryInPmWithClaim.mock.calls.find(
		(c: any[]) => c[0]?.toolName === "wit_create_work_item",
	);
	if (claimed) {
		return claimed[0]?.createArgs as Record<string, unknown> | undefined;
	}
	const calls = activityStubs.executeMcpTool.mock.calls;
	const call = calls.find(
		(c: any[]) => c[0]?.toolName === "wit_create_work_item",
	);
	return call?.[0]?.args as Record<string, unknown> | undefined;
}

function adoCreateResult() {
	return {
		success: true,
		output: {
			content: [
				{
					type: "text",
					text: JSON.stringify({
						id: 99,
						_links: {
							html: {
								href: "https://dev.azure.com/org/proj/_workitems/edit/99",
							},
						},
					}),
				},
			],
		},
		durationMs: 5,
	};
}

describe("storySyncWorkflow — pull workItemType threading (#1305)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		delete process.env.FEATURE_PM_TYPE_MAPPING;
		activityStubs.discoverPMToolCapabilities.mockResolvedValue(
			REST_GITLAB_CAPABILITIES,
		);
		activityStubs.getStoriesToSync.mockResolvedValue([]);
		activityStubs.listWorkItemsFromPM.mockResolvedValue({
			items: [
				{
					id: "bug-1",
					title: "Login crash",
					description: "Steps to repro...",
					url: "https://gitlab.example/issues/bug-1",
					workItemType: "Bug",
				},
			],
			total: 1,
		});
		activityStubs.createOrUpdateStoryFromPMItem.mockResolvedValue({
			created: true,
			storyId: "s-bug-1",
			identifier: "F-BUG-1",
			externalId: "bug-1",
			externalUrl: "https://gitlab.example/issues/bug-1",
		});
		activityStubs.deleteStoriesNotInPMList.mockResolvedValue({
			deletedCount: 0,
		});
		activityStubs.updateStoryExternalRefs.mockResolvedValue(undefined);
		activityStubs.listAllFizzyCards.mockResolvedValue(null);
	});

	afterEach(() => {
		delete process.env.FEATURE_PM_TYPE_MAPPING;
	});

	it("pull with workItemType='Bug' + flag on → createOrUpdateStoryFromPMItem receives workItemType='Bug'", async () => {
		process.env.FEATURE_PM_TYPE_MAPPING = "true";

		const output = await storySyncWorkflow({
			projectId: "proj-pull-wt",
			mcpServerId: "srv-gl",
			mcpConfigId: null,
			containerId: "100",
			userId: "user-1",
			organizationId: "org-1",
			direction: "pull",
		});

		expect(output.success).toBe(true);
		expect(output.syncedCount).toBe(1);

		expect(
			activityStubs.createOrUpdateStoryFromPMItem,
		).toHaveBeenCalledWith(
			expect.objectContaining({
				externalId: "bug-1",
				workItemType: "Bug",
			}),
		);
	});

	it("pull threads input.enableTypeMapping into createOrUpdateStoryFromPMItem (no worker env reliance) (#1305)", async () => {
		// process.env stays unset (beforeEach clears it): the workflow must pass
		// the flag through as an activity arg so the pull reverse-map works on a
		// worker that never sees FEATURE_PM_TYPE_MAPPING.
		const output = await storySyncWorkflow({
			projectId: "proj-pull-flag",
			mcpServerId: "srv-gl",
			mcpConfigId: null,
			containerId: "100",
			userId: "user-1",
			organizationId: "org-1",
			direction: "pull",
			enableTypeMapping: true,
		});

		expect(output.success).toBe(true);
		expect(
			activityStubs.createOrUpdateStoryFromPMItem,
		).toHaveBeenCalledWith(
			expect.objectContaining({
				externalId: "bug-1",
				workItemType: "Bug",
				enableTypeMapping: true,
			}),
		);
	});

	it("pull threads acceptanceCriteria from the listing item into createOrUpdateStoryFromPMItem", async () => {
		activityStubs.listWorkItemsFromPM.mockResolvedValue({
			items: [
				{
					id: "148",
					title: "Sales dashboard",
					description: "<p>Body</p>",
					acceptanceCriteria: "<ul><li>Given x</li></ul>",
					url: "https://dev.azure.com/example-org/Fabric/_workitems/edit/148",
					workItemType: "User Story",
				},
			],
			total: 1,
		});

		const output = await storySyncWorkflow({
			projectId: "proj-pull-ac",
			mcpServerId: "srv-ado",
			mcpConfigId: "cfg-ado",
			containerId: "Fabric",
			userId: "user-1",
			organizationId: "org-1",
			direction: "pull",
		});

		expect(output.success).toBe(true);
		expect(
			activityStubs.createOrUpdateStoryFromPMItem,
		).toHaveBeenCalledWith(
			expect.objectContaining({
				externalId: "148",
				acceptanceCriteria: "<ul><li>Given x</li></ul>",
			}),
		);
	});
});

describe("storySyncWorkflow — push workItemType resolution via enableTypeMapping (#1305)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		patchedMock.mockImplementation(() => true);
		activityStubs.discoverPMToolCapabilities.mockResolvedValue(
			ADO_CAPABILITIES,
		);
		activityStubs.getStoriesToSync.mockResolvedValue([
			{
				id: "s-wt-1",
				identifier: "F-WI-1",
				title: "Feature X",
				kind: "FEATURE",
				externalId: null,
				externalUrl: null,
			},
		]);
		activityStubs.executeMcpTool.mockResolvedValue(adoCreateResult());
		activityStubs.createStoryInPmWithClaim.mockResolvedValue({
			success: true,
			externalId: "99",
			outcome: "created",
		});
		activityStubs.updateStoryExternalRefs.mockResolvedValue(undefined);
	});

	it("flag on + mapping { FEATURE: 'Epic' } + kind='FEATURE' → the create is sent with workItemType='Epic'", async () => {
		const output = await storySyncWorkflow({
			projectId: "proj-wt-1",
			mcpServerId: "srv-ado",
			mcpConfigId: "cfg-ado",
			containerId: "MyProject",
			userId: "user-1",
			organizationId: "org-1",
			direction: "push",
			enableTypeMapping: true,
			additionalContext: {
				workItemTypeMapping: { FEATURE: "Epic" },
			} as any,
		});

		expect(output.success).toBe(true);
		expect(output.syncedCount).toBe(1);

		expect(activityStubs.createStoryInPmWithClaim).toHaveBeenCalledWith(
			expect.objectContaining({
				toolName: "wit_create_work_item",
				createArgs: expect.objectContaining({ workItemType: "Epic" }),
			}),
		);
	});

	it("flag off → workItemType stays 'User Story' (legacy)", async () => {
		const output = await storySyncWorkflow({
			projectId: "proj-wt-2",
			mcpServerId: "srv-ado",
			mcpConfigId: "cfg-ado",
			containerId: "MyProject",
			userId: "user-1",
			organizationId: "org-1",
			direction: "push",
			enableTypeMapping: false,
			additionalContext: {
				workItemTypeMapping: { FEATURE: "Epic" },
			} as any,
		});

		expect(output.success).toBe(true);
		expect(lastCreateArgs()?.workItemType).toBe("User Story");
	});

	it("flag on + no mapping → 'User Story'", async () => {
		const output = await storySyncWorkflow({
			projectId: "proj-wt-3",
			mcpServerId: "srv-ado",
			mcpConfigId: "cfg-ado",
			containerId: "MyProject",
			userId: "user-1",
			organizationId: "org-1",
			direction: "push",
			enableTypeMapping: true,
		});

		expect(output.success).toBe(true);
		expect(lastCreateArgs()?.workItemType).toBe("User Story");
	});

	it("kind='INITIATIVE' → pushes as 'Epic' with flag off, or flag on without mapping", async () => {
		activityStubs.getStoriesToSync.mockResolvedValue([
			{
				id: "s-wt-init",
				identifier: "I-01",
				title: "Initiative 1",
				kind: "INITIATIVE",
				externalId: null,
				externalUrl: null,
			},
		]);

		// Flag off gives "Epic"
		await storySyncWorkflow({
			projectId: "proj-wt-init-1",
			mcpServerId: "srv-ado",
			mcpConfigId: "cfg-ado",
			containerId: "MyProject",
			userId: "user-1",
			organizationId: "org-1",
			direction: "push",
			enableTypeMapping: false,
		});
		expect(lastCreateArgs()?.workItemType).toBe("Epic");

		// Forget run 1's calls so the next check reads run 2.
		activityStubs.createStoryInPmWithClaim.mockClear();
		activityStubs.executeMcpTool.mockClear();

		// Flag on with no mapping also gives "Epic"
		await storySyncWorkflow({
			projectId: "proj-wt-init-2",
			mcpServerId: "srv-ado",
			mcpConfigId: "cfg-ado",
			containerId: "MyProject",
			userId: "user-1",
			organizationId: "org-1",
			direction: "push",
			enableTypeMapping: true,
		});
		expect(lastCreateArgs()?.workItemType).toBe("Epic");
	});
});

// =============================================================================
// PM_STORY_SYNC job row close (FR54)
// =============================================================================

describe("storySyncWorkflow — ADO push writes HTML fields (bulk-sync-ado-html-v1)", () => {
	const input = {
		projectId: "proj-ado-html",
		mcpServerId: "srv-ado",
		mcpConfigId: "cfg-ado",
		containerId: "MyProject",
		userId: "user-1",
		organizationId: "org-1",
		direction: "push" as const,
		additionalContext: {},
	};

	beforeEach(() => {
		vi.clearAllMocks();
		patchedMock.mockImplementation(() => true);
		activityStubs.discoverPMToolCapabilities.mockResolvedValue(
			ADO_CAPABILITIES,
		);
		activityStubs.getStoriesToSync.mockResolvedValue([
			{
				id: "s-html-1",
				identifier: "F-HTML-1",
				title: "Sales dashboard landing page",
				description: "## Scope\n\n- Present the dashboard",
				acceptanceCriteria: "- Given a signed-in user",
				releaseNotes: null,
				kind: "FEATURE",
				externalId: null,
				externalUrl: null,
			},
		]);
		activityStubs.renderAdoStoryFieldsForPush.mockResolvedValue({
			description:
				"<h2>Scope</h2><ul><li>Present the dashboard</li></ul>",
			acceptanceCriteria: "<ul><li>Given a signed-in user</li></ul>",
		});
		activityStubs.executeMcpTool.mockResolvedValue(adoCreateResult());
		activityStubs.createStoryInPmWithClaim.mockResolvedValue({
			success: true,
			externalId: "99",
			outcome: "created",
		});
		activityStubs.updateStoryExternalRefs.mockResolvedValue(undefined);
	});

	it("creates with the activity's HTML and the Acceptance Criteria field", async () => {
		const output = await storySyncWorkflow(input);

		expect(output.syncedCount).toBe(1);
		expect(activityStubs.renderAdoStoryFieldsForPush).toHaveBeenCalledWith({
			story: {
				description: "## Scope\n\n- Present the dashboard",
				acceptanceCriteria: "- Given a signed-in user",
				releaseNotes: null,
			},
			storyId: "s-html-1",
			externalId: null,
			workItemType: "User Story",
			project: "MyProject",
			mcpConfigId: "cfg-ado",
			userId: "user-1",
			organizationId: "org-1",
			additionalContext: {},
			availableTools: ADO_CAPABILITIES.availableTools,
		});
		expect(lastCreateArgs()?.fields).toEqual([
			{ name: "System.Title", value: "Sales dashboard landing page" },
			{
				name: "System.Description",
				value: "<h2>Scope</h2><ul><li>Present the dashboard</li></ul>",
				format: "Html",
			},
			{
				name: "Microsoft.VSTS.Common.AcceptanceCriteria",
				value: "<ul><li>Given a signed-in user</li></ul>",
				format: "Html",
			},
		]);
		// bulk-sync-ado-baseline-v1: the drift baseline is stamped from a
		// readback of ADO's stored body (ADO reserializes HTML on save), so
		// the next drift check compares like with like — not the sent body
		// or a previous path's rendering.
		expect(activityStubs.updateStoryExternalRefs).toHaveBeenCalledWith(
			expect.objectContaining({
				storyId: "s-html-1",
				externalId: "99",
				baseline: expect.objectContaining({
					mcpConfigId: "cfg-ado",
					userId: "user-1",
					containerId: "MyProject",
				}),
			}),
		);
	});

	it("stamps the drift baseline after a bulk update push", async () => {
		activityStubs.getStoriesToSync.mockResolvedValue([
			{
				id: "s-html-1",
				identifier: "F-HTML-1",
				title: "Sales dashboard landing page",
				description: "## Scope\n\n- Present the dashboard",
				acceptanceCriteria: "- Given a signed-in user",
				releaseNotes: null,
				kind: "FEATURE",
				externalId: "99",
				externalUrl: "https://example.com/99",
			},
		]);
		activityStubs.executeMcpTool.mockResolvedValue({
			success: true,
			output: {},
		});

		const output = await storySyncWorkflow(input);

		expect(output.syncedCount).toBe(1);
		expect(activityStubs.updateStoryExternalRefs).toHaveBeenCalledWith(
			expect.objectContaining({
				storyId: "s-html-1",
				externalId: "99",
				baseline: expect.objectContaining({
					mcpConfigId: "cfg-ado",
					userId: "user-1",
					containerId: "MyProject",
				}),
			}),
		);
	});

	it("leaves the Acceptance Criteria field out when the activity kept the criteria in the body", async () => {
		activityStubs.renderAdoStoryFieldsForPush.mockResolvedValue({
			description: "<h2>Scope</h2>",
			acceptanceCriteria: "",
		});

		await storySyncWorkflow(input);

		expect(
			(lastCreateArgs()?.fields as Array<{ name: string }>).map(
				(f) => f.name,
			),
		).toEqual(["System.Title", "System.Description"]);
	});

	it("a history from before the patch keeps the raw markdown create", async () => {
		patchedMock.mockImplementation((id) => id !== "bulk-sync-ado-html-v1");

		await storySyncWorkflow(input);

		expect(
			activityStubs.renderAdoStoryFieldsForPush,
		).not.toHaveBeenCalled();
		const fields = lastCreateArgs()?.fields as Array<{
			name: string;
			format?: string;
		}>;
		expect(fields.map((f) => f.name)).toEqual([
			"System.Title",
			"System.Description",
		]);
		expect(fields[1]?.format).toBe("Markdown");
	});
});

describe("storySyncWorkflow — closes the PM_STORY_SYNC job row", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		patchedMock.mockImplementation(() => true);
		activityStubs.closeStorySyncJob.mockResolvedValue(undefined);
		activityStubs.deleteStoriesNotInPMList.mockResolvedValue({
			deletedCount: 0,
		});
		activityStubs.listAllFizzyCards.mockResolvedValue(null);
	});

	const pullInput = {
		projectId: "proj-close",
		mcpServerId: "srv-gl",
		mcpConfigId: null,
		containerId: "100",
		userId: "user-1",
		organizationId: "org-1",
		direction: "pull" as const,
	};

	it("closes COMPLETED with the counts after a successful pull", async () => {
		activityStubs.discoverPMToolCapabilities.mockResolvedValue(
			REST_GITLAB_CAPABILITIES,
		);
		activityStubs.listWorkItemsFromPM.mockResolvedValue({
			items: [{ id: "1", title: "Issue 1", description: "first" }],
			total: 1,
		});
		activityStubs.createOrUpdateStoryFromPMItem.mockResolvedValueOnce({
			created: true,
			storyId: "s-1",
			identifier: "F-1",
			externalId: "1",
		});

		const output = await storySyncWorkflow(pullInput);

		expect(output.success).toBe(true);
		expect(patchedMock).toHaveBeenCalledWith("story-sync-job-row-v1");
		expect(activityStubs.closeStorySyncJob).toHaveBeenCalledTimes(1);
		expect(activityStubs.closeStorySyncJob).toHaveBeenCalledWith(
			expect.objectContaining({
				outcome: "COMPLETED",
				counts: { total: 1, synced: 1, failed: 0, conflicted: 0 },
			}),
		);
	});

	it('closes COMPLETED on the "No stories to sync" early return', async () => {
		activityStubs.discoverPMToolCapabilities.mockResolvedValue(
			MCP_FIZZY_CAPABILITIES,
		);
		activityStubs.getStoriesToSync.mockResolvedValue([]);

		const output = await storySyncWorkflow({
			...pullInput,
			mcpConfigId: "cfg-1",
			direction: "push",
		});

		expect(output.success).toBe(true);
		expect(activityStubs.closeStorySyncJob).toHaveBeenCalledWith(
			expect.objectContaining({
				outcome: "COMPLETED",
				message: "No stories to sync",
			}),
		);
	});

	it("closes FAILED on a preflight failure", async () => {
		activityStubs.discoverPMToolCapabilities.mockRejectedValue(
			new Error("PM tool unreachable"),
		);

		const output = await storySyncWorkflow(pullInput);

		expect(output.success).toBe(false);
		expect(activityStubs.closeStorySyncJob).toHaveBeenCalledWith(
			expect.objectContaining({
				outcome: "FAILED",
				errorClass: "SyncFailed",
				message: expect.stringContaining("Couldn't reach the PM tool"),
			}),
		);
	});

	it("closes FAILED and still rethrows on the catch path", async () => {
		activityStubs.discoverPMToolCapabilities.mockResolvedValue(
			REST_GITLAB_CAPABILITIES,
		);
		activityStubs.listWorkItemsFromPM.mockRejectedValue(
			new Error("listing exploded"),
		);

		await expect(storySyncWorkflow(pullInput)).rejects.toThrow(
			"listing exploded",
		);
		expect(activityStubs.closeStorySyncJob).toHaveBeenCalledWith(
			expect.objectContaining({
				outcome: "FAILED",
				message: "listing exploded",
			}),
		);
	});

	it("keeps the run's result when the closer rejects", async () => {
		activityStubs.discoverPMToolCapabilities.mockResolvedValue(
			MCP_FIZZY_CAPABILITIES,
		);
		activityStubs.getStoriesToSync.mockResolvedValue([]);
		activityStubs.closeStorySyncJob.mockRejectedValue(
			new Error("database down"),
		);

		const output = await storySyncWorkflow({
			...pullInput,
			mcpConfigId: "cfg-1",
			direction: "push",
		});

		expect(output.success).toBe(true);
	});

	it("does not call the closer on a history recorded before the patch", async () => {
		patchedMock.mockImplementation(() => false);
		activityStubs.discoverPMToolCapabilities.mockResolvedValue(
			MCP_FIZZY_CAPABILITIES,
		);
		activityStubs.getStoriesToSync.mockResolvedValue([]);

		await storySyncWorkflow({
			...pullInput,
			mcpConfigId: "cfg-1",
			direction: "push",
		});

		expect(activityStubs.closeStorySyncJob).not.toHaveBeenCalled();
	});
});

describe("closeArgsFrom", () => {
	const base = {
		totalStories: 4,
		syncedCount: 2,
		failedCount: 1,
		conflictedCount: 1,
		results: [],
	};

	it("maps a cancellation to FAILED / Cancelled", () => {
		expect(
			closeArgsFrom({
				...base,
				status: "cancelled",
				message: "Sync cancelled by user",
			}),
		).toEqual({
			outcome: "FAILED",
			message: "Sync cancelled by user",
			errorClass: "Cancelled",
			counts: { total: 4, synced: 2, failed: 1, conflicted: 1 },
		});
	});

	it("maps a run that never finished to FAILED / SyncFailed", () => {
		expect(
			closeArgsFrom({
				...base,
				status: "syncing",
				message: "Syncing...",
			}),
		).toMatchObject({ outcome: "FAILED", errorClass: "SyncFailed" });
	});
});

describe("testCaseSyncWorkflow — listing offsets", () => {
	it("advances by raw rows when the tool caps the requested page size", async () => {
		vi.clearAllMocks();
		patchedMock.mockImplementation(() => true);
		activityStubs.discoverPMToolCapabilities.mockResolvedValue(
			MCP_GITHUB_CAPABILITIES,
		);
		activityStubs.listWorkItemsFromPM
			.mockReset()
			.mockResolvedValueOnce({
				items: [{ id: "example-issue", title: "Example issue" }],
				rawCount: 2,
				total: 3,
				hasNextPage: true,
			})
			.mockResolvedValueOnce({
				items: [],
				rawCount: 1,
				total: 3,
				hasNextPage: false,
			});
		activityStubs.createOrUpdateTestCaseFromPMItem.mockResolvedValue({
			testCaseId: "example-case",
			identifier: "EXAMPLE-1",
			externalId: "example-issue",
		});
		const output = await testCaseSyncWorkflow({
			projectId: "example-project",
			mcpServerId: "example-server",
			mcpConfigId: "example-config",
			containerId: "example-repo",
			userId: "example-user",
			organizationId: "example-org",
			direction: "pull",
		});
		expect(output.success).toBe(true);
		expect(output.syncedCount).toBe(1);
		expect(activityStubs.listWorkItemsFromPM).toHaveBeenCalledTimes(2);
		expect(activityStubs.listWorkItemsFromPM).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({ offset: 2 }),
		);
		expect(activityStubs.deleteStoriesNotInPMList).not.toHaveBeenCalled();
	});
});
