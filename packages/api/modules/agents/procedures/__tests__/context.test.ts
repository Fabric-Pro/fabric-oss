import {
	OVERVIEW_PLANNED_MARKER,
	withOverviewPlannedMarker,
} from "@repo/database/src/project-overview-prompt-marking";
import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Hoisted mocks ────────────────────────────────────────────────────────────

const {
	handlersByPath,
	mockProjectFindFirst,
	mockStatusFindMany,
	mockUserStoryFindMany,
	mockDocumentFindMany,
	mockCodingRunFindMany,
	mockCountArchitectureDecisionsByStatus,
	mockListDecisionLogThreads,
	mockGetLatestProjectScan,
	mockScanFindingCount,
	mockHasProjectAccess,
	mockRankStoryIdsBySemanticActivity,
	mockMarkPlannedOverviewFieldsForPrompt,
} = vi.hoisted(() => ({
	handlersByPath: new Map<string, (args: unknown) => unknown>(),
	mockProjectFindFirst: vi.fn(),
	mockStatusFindMany: vi.fn(),
	mockUserStoryFindMany: vi.fn(),
	mockDocumentFindMany: vi.fn(),
	mockCodingRunFindMany: vi.fn(),
	mockCountArchitectureDecisionsByStatus: vi.fn(),
	mockListDecisionLogThreads: vi.fn(),
	mockGetLatestProjectScan: vi.fn(),
	mockScanFindingCount: vi.fn(),
	mockHasProjectAccess: vi.fn(),
	mockRankStoryIdsBySemanticActivity: vi.fn(),
	mockMarkPlannedOverviewFieldsForPrompt: vi.fn(),
}));

vi.mock("@repo/database/prisma/client", () => ({
	db: {
		project: { findFirst: (...a: unknown[]) => mockProjectFindFirst(...a) },
		projectStoryStatus: {
			findMany: (...a: unknown[]) => mockStatusFindMany(...a),
		},
		userStory: {
			findMany: (...a: unknown[]) => mockUserStoryFindMany(...a),
			findFirst: vi.fn(),
		},
		projectDocument: {
			findMany: (...a: unknown[]) => mockDocumentFindMany(...a),
		},
		codingRun: {
			findMany: (...a: unknown[]) => mockCodingRunFindMany(...a),
		},
		scanFinding: {
			count: (...a: unknown[]) => mockScanFindingCount(...a),
		},
		storyTask: { findFirst: vi.fn() },
	},
}));

vi.mock("@repo/database/prisma/queries/projects/projects", () => ({
	hasProjectAccess: (...a: unknown[]) => mockHasProjectAccess(...a),
}));

vi.mock(
	"@repo/database/prisma/queries/projects/architecture-decisions",
	() => ({
		countArchitectureDecisionsByStatus: (...a: unknown[]) =>
			mockCountArchitectureDecisionsByStatus(...a),
	}),
);

vi.mock("@repo/database/prisma/queries/feature-maturation", () => ({
	listDecisionLogThreads: (...a: unknown[]) =>
		mockListDecisionLogThreads(...a),
}));

vi.mock(
	"@repo/database/prisma/queries/projects/overview-prompt-marking",
	() => ({
		markPlannedOverviewFieldsForPrompt: (...a: unknown[]) =>
			mockMarkPlannedOverviewFieldsForPrompt(...a),
	}),
);

vi.mock("@repo/database/prisma/queries/projects/scan", () => ({
	getLatestProjectScan: (...a: unknown[]) => mockGetLatestProjectScan(...a),
}));

vi.mock(
	"@repo/database/prisma/queries/projects/story-activity-ranking",
	() => ({
		rankStoryIdsBySemanticActivity: (...a: unknown[]) =>
			mockRankStoryIdsBySemanticActivity(...a),
	}),
);

vi.mock("../../../../orpc/procedures", () => {
	function makeChainable() {
		const c: Record<string, unknown> = {};
		let routePath: string | undefined;
		Object.assign(c, {
			use: () => c,
			route: (route: { path: string }) => {
				routePath = route.path;
				return c;
			},
			input: () => c,
			handler: (fn: (args: unknown) => unknown) => {
				if (!routePath) {
					throw new Error(
						"Procedure handler registered without a route path",
					);
				}
				handlersByPath.set(routePath, fn);
				return { _handler: fn };
			},
		});
		return c;
	}
	return {
		get tenantProtectedProcedure() {
			return makeChainable();
		},
		Permissions: { PROJECT_READ: "PROJECT_READ", STORY_READ: "STORY_READ" },
		requireProjectPermission: () => (c: unknown) => c,
		resolveOrganizationId: (
			input: string | null | undefined,
			session: { activeOrganizationId?: string | null },
		) => input ?? session.activeOrganizationId ?? null,
	};
});

// Import AFTER mocks so vi.mock hoisting applies and handlers[] is populated.
import { withVisibleStories } from "@repo/database/prisma/queries/projects/initiative-visibility";
import "../context";

describe("getAgentProjectContext — architecture decisions risk signal", () => {
	const baseContext = {
		user: { id: "user_1" },
		session: { activeOrganizationId: null },
	};

	beforeEach(() => {
		vi.clearAllMocks();
		mockHasProjectAccess.mockResolvedValue(true);
		// Planned-marking off: the loader hands its input back (Fizzy #2188).
		mockMarkPlannedOverviewFieldsForPrompt.mockImplementation(
			async (fields: unknown) => fields,
		);
		mockProjectFindFirst.mockResolvedValue({
			id: "project_1",
			name: "Fabric",
			description: "desc",
			goals: "goals",
			status: "ACTIVE",
			tags: [],
			repositoryUrl: null,
			repositoryOwner: null,
			repositoryName: null,
			defaultBranch: null,
			updatedAt: new Date("2024-01-01"),
			createdAt: new Date("2024-01-01"),
			organizationId: null,
		});
		mockStatusFindMany.mockResolvedValue([]);
		mockUserStoryFindMany.mockResolvedValue([]);
		mockDocumentFindMany.mockResolvedValue([]);
		mockCodingRunFindMany.mockResolvedValue([]);
		mockCountArchitectureDecisionsByStatus.mockResolvedValue({
			total: 0,
			proposed: 0,
		});
		mockListDecisionLogThreads.mockResolvedValue([]);
		mockGetLatestProjectScan.mockResolvedValue(null);
		mockScanFindingCount.mockResolvedValue(0);
		mockRankStoryIdsBySemanticActivity.mockImplementation(async () => {
			const stories = (await mockUserStoryFindMany()) ?? [];
			return stories.map((s: { id: string }) => s.id);
		});
	});

	function callProjectHandler(input: Record<string, unknown> = {}) {
		const handler = handlersByPath.get(
			"/agents/context/project/{projectId}",
		);
		if (!handler) {
			throw new Error("getAgentProjectContext handler was not captured");
		}
		return handler({
			input: { projectId: "project_1", organizationId: null, ...input },
			context: baseContext,
		});
	}

	it("adds an architecture_decisions risk signal when decisions are recorded", async () => {
		mockCountArchitectureDecisionsByStatus.mockResolvedValue({
			total: 3,
			proposed: 2,
		});

		const result = (await callProjectHandler()) as {
			riskSignals: Array<{
				type: string;
				severity: string;
				sourceId: string;
				sourceLabel: string;
				message: string;
			}>;
		};

		const signal = result.riskSignals.find(
			(s) => s.type === "architecture_decisions",
		);

		expect(signal).toBeDefined();
		expect(signal).toMatchObject({
			type: "architecture_decisions",
			severity: "medium",
			sourceId: "decisions-tab",
			sourceLabel: "Decisions tab",
		});
		expect(signal?.message).toContain(
			"3 architecture decision(s) recorded",
		);
		expect(signal?.message).toContain("2 are PROPOSED (awaiting review)");
		expect(signal?.message).toContain(
			"Use fabric_list_architecture_decisions to read them.",
		);

		expect(mockCountArchitectureDecisionsByStatus).toHaveBeenCalledWith(
			"project_1",
		);
	});

	it("omits the PROPOSED sentence when no decisions are pending review", async () => {
		mockCountArchitectureDecisionsByStatus.mockResolvedValue({
			total: 2,
			proposed: 0,
		});

		const result = (await callProjectHandler()) as {
			riskSignals: Array<{ type: string; message: string }>;
		};

		const signal = result.riskSignals.find(
			(s) => s.type === "architecture_decisions",
		);

		expect(signal).toBeDefined();
		expect(signal?.message).not.toContain("PROPOSED");
	});

	it("does not add the risk signal when there are no recorded decisions", async () => {
		mockCountArchitectureDecisionsByStatus.mockResolvedValue({
			total: 0,
			proposed: 0,
		});

		const result = (await callProjectHandler()) as {
			riskSignals: Array<{ type: string }>;
		};

		expect(
			result.riskSignals.find((s) => s.type === "architecture_decisions"),
		).toBeUndefined();
	});

	it("does not add the risk signal when decision counts resolve null", async () => {
		mockCountArchitectureDecisionsByStatus.mockResolvedValue(null);

		const result = (await callProjectHandler()) as {
			riskSignals: Array<{ type: string }>;
		};

		expect(
			result.riskSignals.find((s) => s.type === "architecture_decisions"),
		).toBeUndefined();
	});

	it("uses the live open high-severity finding count for the security signal", async () => {
		mockGetLatestProjectScan.mockResolvedValue({
			id: "scan_1",
			securityFindingCount: 99,
		});
		mockScanFindingCount.mockResolvedValue(2);

		const result = (await callProjectHandler()) as {
			riskSignals: Array<{
				type: string;
				sourceId: string;
				message: string;
			}>;
		};

		const signal = result.riskSignals.find(
			(s) => s.type === "security_findings",
		);

		expect(signal).toMatchObject({
			type: "security_findings",
			sourceId: "scan_1",
		});
		expect(signal?.message).toContain(
			"2 open high-severity security findings",
		);
		expect(signal?.message).not.toContain("99");
		expect(mockScanFindingCount).toHaveBeenCalledWith({
			where: {
				scanId: "scan_1",
				projectId: "project_1",
				project: { organizationId: null },
				category: "SECURITY",
				status: "OPEN",
				severity: { in: ["CRITICAL", "HIGH"] },
			},
		});
	});

	it("omits the security signal when all findings have been triaged", async () => {
		mockGetLatestProjectScan.mockResolvedValue({
			id: "scan_1",
			securityFindingCount: 12,
		});
		mockScanFindingCount.mockResolvedValue(0);

		const result = (await callProjectHandler()) as {
			riskSignals: Array<{ type: string }>;
		};

		expect(
			result.riskSignals.find((s) => s.type === "security_findings"),
		).toBeUndefined();
	});

	it("adds a feature_decisions risk signal on feature context when Decision Log threads exist", async () => {
		mockUserStoryFindMany.mockResolvedValue([
			{
				id: "story_1",
				identifier: "F-001",
				title: "Example Feature",
				description: null,
				acceptanceCriteria: null,
				priority: null,
				size: null,
				storyPoints: null,
				labels: [],
				draftingStage: null,
				assigneeId: null,
				externalUrl: null,
				createdAt: new Date("2024-01-01"),
				updatedAt: new Date("2024-01-01"),
				status: {
					id: "status_1",
					name: "Todo",
					isFinal: false,
					requiresApproval: false,
				},
				tasks: [],
			},
		]);
		mockListDecisionLogThreads.mockResolvedValue([
			{ root: { status: "OPEN" } },
			{ root: { status: "RESOLVED" } },
		]);

		const featureHandler = handlersByPath.get(
			"/agents/context/project/{projectId}/feature/{storyId}",
		);
		if (!featureHandler) {
			throw new Error("getAgentFeatureContext handler was not captured");
		}

		const result = (await featureHandler({
			input: {
				projectId: "project_1",
				organizationId: null,
				storyId: "story_1",
			},
			context: baseContext,
		})) as {
			riskSignals: Array<{
				type: string;
				sourceId: string;
				sourceLabel: string;
				message: string;
			}>;
		};

		const signal = result.riskSignals.find(
			(s) => s.type === "feature_decisions",
		);
		expect(signal).toBeDefined();
		expect(signal).toMatchObject({
			type: "feature_decisions",
			sourceId: "story_1",
			sourceLabel: "F-001 Decisions tab",
		});
		expect(signal?.message).toContain(
			"2 feature decision thread(s) recorded",
		);
		expect(signal?.message).toContain("1 remain unresolved");
		expect(signal?.message).toContain("fabric_list_feature_decisions");

		expect(mockListDecisionLogThreads).toHaveBeenCalledWith({
			tenantFilter: { userId: "user_1", organizationId: null },
			projectId: "project_1",
			userStoryId: "story_1",
			excludeSuperseded: true,
		});
	});

	it("uses the organization resolved from the active session for decision threads", async () => {
		mockUserStoryFindMany.mockResolvedValue([
			{
				id: "story_1",
				identifier: "F-001",
				title: "Example Feature",
				description: null,
				acceptanceCriteria: null,
				priority: null,
				size: null,
				storyPoints: null,
				labels: [],
				draftingStage: null,
				assigneeId: null,
				externalUrl: null,
				createdAt: new Date("2024-01-01"),
				updatedAt: new Date("2024-01-01"),
				status: {
					id: "status_1",
					name: "Todo",
					isFinal: false,
					requiresApproval: false,
				},
				tasks: [],
			},
		]);
		mockCountArchitectureDecisionsByStatus.mockResolvedValue({
			total: 0,
			proposed: 0,
		});
		const featureHandler = handlersByPath.get(
			"/agents/context/project/{projectId}/feature/{storyId}",
		);
		if (!featureHandler) {
			throw new Error("getAgentFeatureContext handler was not captured");
		}

		await featureHandler({
			input: { projectId: "project_1", storyId: "story_1" },
			context: {
				...baseContext,
				session: { activeOrganizationId: "org_1" },
			},
		});

		expect(mockListDecisionLogThreads).toHaveBeenCalledWith({
			tenantFilter: { userId: "user_1", organizationId: "org_1" },
			projectId: "project_1",
			userStoryId: "story_1",
			excludeSuperseded: true,
		});
	});

	it("skips project-level decision and security queries for task context", async () => {
		mockUserStoryFindMany.mockResolvedValue([
			{
				id: "story_1",
				identifier: "F-001",
				title: "Example Feature",
				description: null,
				acceptanceCriteria: null,
				priority: null,
				size: null,
				storyPoints: null,
				labels: [],
				draftingStage: null,
				assigneeId: null,
				externalUrl: null,
				createdAt: new Date("2024-01-01"),
				updatedAt: new Date("2024-01-01"),
				status: {
					id: "status_1",
					name: "Todo",
					isFinal: false,
					requiresApproval: false,
				},
				tasks: [
					{
						id: "task_1",
						identifier: "T-001",
						title: "Example Task",
						isCompleted: false,
						agentStatus: null,
						agentError: null,
						artifactUrl: null,
						repositoryUrl: null,
						updatedAt: new Date("2024-01-01"),
					},
				],
			},
		]);
		const taskHandler = handlersByPath.get(
			"/agents/context/project/{projectId}/feature/{storyId}/task/{taskId}",
		);
		if (!taskHandler) {
			throw new Error("getAgentTaskContext handler was not captured");
		}

		await taskHandler({
			input: {
				projectId: "project_1",
				organizationId: null,
				storyId: "story_1",
				taskId: "task_1",
			},
			context: baseContext,
		});

		expect(mockCountArchitectureDecisionsByStatus).not.toHaveBeenCalled();
		expect(mockGetLatestProjectScan).not.toHaveBeenCalled();
		expect(mockScanFindingCount).not.toHaveBeenCalled();
	});

	it("ranks recent stories using visibility-wrapped where clause", async () => {
		await callProjectHandler();
		expect(mockRankStoryIdsBySemanticActivity).toHaveBeenCalledWith(
			withVisibleStories({ projectId: "project_1" }),
			expect.any(Number),
		);
	});

	describe("goals planned-marking (Fizzy #2188)", () => {
		const TO_BE_GOAL = "Run every service on Kubernetes";

		function withGoals(goals: string) {
			mockProjectFindFirst.mockResolvedValue({
				id: "project_1",
				name: "Fabric",
				description: "desc",
				goals,
				status: "ACTIVE",
				tags: [],
				repositoryUrl: null,
				repositoryOwner: null,
				repositoryName: null,
				defaultBranch: null,
				updatedAt: new Date("2024-01-01"),
				createdAt: new Date("2024-01-01"),
				organizationId: "org-example-owner",
			});
		}

		function markToBeGoal() {
			mockMarkPlannedOverviewFieldsForPrompt.mockImplementation(
				async (fields: { goals?: string | null }) => ({
					...fields,
					goals: fields.goals?.replace(
						TO_BE_GOAL,
						withOverviewPlannedMarker(TO_BE_GOAL),
					),
				}),
			);
		}

		it("flag off: goals are returned exactly as today", async () => {
			const result = (await callProjectHandler({
				organizationId: "org-example-session",
			})) as { project: { goals: string | null } };
			expect(result.project.goals).toBe("goals");
		});

		it("flag on: a To Be goal is marked, scoped by the project row's organization", async () => {
			withGoals(`Keep the API stable\n\n${TO_BE_GOAL}`);
			markToBeGoal();
			const result = (await callProjectHandler({
				organizationId: "org-example-session",
			})) as { project: { goals: string | null } };
			expect(result.project.goals).toBe(
				`Keep the API stable ${TO_BE_GOAL} ${OVERVIEW_PLANNED_MARKER}`,
			);
			expect(
				mockMarkPlannedOverviewFieldsForPrompt,
			).toHaveBeenCalledExactlyOnceWith(
				{ goals: `Keep the API stable\n\n${TO_BE_GOAL}` },
				{ projectId: "project_1", organizationId: "org-example-owner" },
			);
		});

		it("flag on: long goals are marked before the 700-character cut, and the limit holds", async () => {
			const filler = "Grow the example audience steadily. ".repeat(18);
			const goals = `${filler.trim()}\n\n${TO_BE_GOAL}`;
			expect(goals.length).toBeLessThan(700);
			withGoals(goals);
			markToBeGoal();

			const result = (await callProjectHandler()) as {
				project: { goals: string | null };
			};

			// The loader saw the whole column, original whitespace included.
			expect(mockMarkPlannedOverviewFieldsForPrompt).toHaveBeenCalledWith(
				{ goals },
				expect.objectContaining({ projectId: "project_1" }),
			);
			const marked = `${filler.trim()} ${TO_BE_GOAL} ${OVERVIEW_PLANNED_MARKER}`;
			expect(marked.length).toBeGreaterThan(700);
			expect(result.project.goals).toBe(`${marked.slice(0, 699)}…`);
			expect(result.project.goals?.length).toBe(700);
		});
	});
});
