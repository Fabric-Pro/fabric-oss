/**
 * The Direct chat route's workspace context marks accepted To Be goals as
 * planned before they are truncated into the `Goals:` line (Fizzy #2188).
 *
 * That `projectContext` is the workflow input the direct-chat activity wraps
 * as retrieved context, so this route is its only producer. With the marker
 * off the line is byte-identical to today; with it on only the To Be goal
 * carries the suffix, and the loader is scoped by the organization on the
 * project row.
 *
 * Runs the real route with its Temporal, database, auth and rate-limit
 * modules mocked, as the sibling company-context opt-in test does.
 */

import {
	OVERVIEW_PLANNED_MARKER,
	withOverviewPlannedMarker,
} from "@repo/database/src/project-overview-prompt-marking";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getSessionMock = vi.fn();
const getAIModelWithMetadataMock = vi.fn();
const hasOrganizationTieMock = vi.fn();
const startWorkflowMock = vi.fn();
const scopedInstanceMock = vi.fn();
const projectAccessMock = vi.fn();
const projectFindUniqueMock = vi.fn();
const markPlannedMock = vi.fn();

vi.mock("@saas/auth/lib/server", () => ({
	getSession: () => getSessionMock(),
}));

vi.mock("@repo/api/lib/rate-limit", () => ({
	checkRateLimit: vi.fn(async () => ({
		allowed: true,
		remaining: 19,
		resetInSeconds: 60,
	})),
	RATE_LIMIT_PRESETS: { ai: { limit: 20, windowMs: 60_000 } },
}));

vi.mock("@repo/ai", () => ({
	getAIModelWithMetadata: (...args: unknown[]) =>
		getAIModelWithMetadataMock(...args),
	getCurrentDateContext: () => "Today is 2026-10-05.",
}));

vi.mock("@repo/agent-core/backend", () => ({
	getDefaultEnabledMcpConfigIds: vi.fn(async () => []),
}));

vi.mock("@repo/payments", () => ({
	AiUsageLimitExceededError: class AiUsageLimitExceededError extends Error {},
}));

vi.mock("@repo/temporal", () => ({
	decodeHeartbeatDetails: vi.fn(() => undefined),
	getTemporalClient: vi.fn(async () => ({
		workflow: { start: startWorkflowMock },
	})),
	isTemporalAvailable: vi.fn(async () => true),
}));

vi.mock("@repo/database", () => ({
	db: {
		agentConversation: { findFirst: vi.fn(async () => null) },
		project: {
			findUnique: (...args: unknown[]) => projectFindUniqueMock(...args),
		},
		userStory: { findMany: vi.fn(async () => []) },
		projectDocument: { findMany: vi.fn(async () => []) },
		codingRun: { findMany: vi.fn(async () => []) },
	},
	hasOrganizationTie: (...args: unknown[]) => hasOrganizationTieMock(...args),
	getConversationWorkspaces: vi.fn(async () => []),
	getConversationProject: vi.fn(async () => null),
	getProjectAccessContext: (...args: unknown[]) => projectAccessMock(...args),
	getAgentTemplateInstanceForExecution: (...args: unknown[]) =>
		scopedInstanceMock(...args),
	filterAccessibleWorkspaceIds: vi.fn(async () => ({
		allowed: [],
		dropped: [],
	})),
	withVisibleStories: (where: unknown) => where,
	markPlannedOverviewFieldsForPrompt: (...args: unknown[]) =>
		markPlannedMock(...args),
}));

const ORGANIZATION_ID = "example-org";
const PROJECT_ORGANIZATION_ID = "example-org-owner";
const TO_BE_GOAL = "Run every service on Kubernetes";
const GOALS = `Keep the API stable\n\n${TO_BE_GOAL}`;

async function post(body: Record<string, unknown>) {
	const { POST } = await import(
		"../../app/api/agents/fabric-ai/stream/route"
	);
	const response = await POST({ json: async () => body } as never);
	await response.text();
	return response;
}

function startedProjectContext(): string {
	const [, options] = startWorkflowMock.mock.calls[0] ?? [];
	const input = options?.args?.[0] as { projectContext?: string };
	return input.projectContext ?? "";
}

describe("POST fabric-ai/stream — planned goals in the workspace context (Fizzy #2188)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.spyOn(console, "log").mockImplementation(() => undefined);
		vi.spyOn(console, "warn").mockImplementation(() => undefined);

		getSessionMock.mockResolvedValue({
			user: { id: "user-1" },
			session: { activeOrganizationId: ORGANIZATION_ID },
		});
		hasOrganizationTieMock.mockResolvedValue(true);
		scopedInstanceMock.mockResolvedValue({
			instance: { customInstructions: {} },
			projectId: "example-project",
		});
		projectAccessMock.mockResolvedValue({
			organizationId: ORGANIZATION_ID,
		});
		projectFindUniqueMock.mockResolvedValue({
			id: "example-project",
			name: "Example project",
			description: null,
			goals: GOALS,
			status: "ACTIVE",
			repositoryUrl: null,
			repositoryOwner: null,
			repositoryName: null,
			defaultBranch: null,
			updatedAt: new Date("2026-01-01"),
			// Differs from the session's organization on purpose: the loader
			// must be scoped by the project row's.
			organizationId: PROJECT_ORGANIZATION_ID,
		});
		markPlannedMock.mockImplementation(async (fields: unknown) => fields);
		getAIModelWithMetadataMock.mockResolvedValue({ trackUsage: vi.fn() });
		startWorkflowMock.mockImplementation(
			async (_type: string, options: { workflowId: string }) => ({
				workflowId: options.workflowId,
				describe: async () => ({ status: { name: "COMPLETED" } }),
				result: async () => ({
					success: true,
					responseText: "ok",
					toolCalls: [],
				}),
			}),
		);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	const body = {
		message: "What should we build next?",
		organizationId: ORGANIZATION_ID,
		instanceId: "example-agent",
	};

	it("flag off: the Goals line is exactly today's", async () => {
		const response = await post(body);

		expect(response.status).toBe(200);
		const lines = startedProjectContext().split("\n\n");
		expect(lines).toContain(`Goals: Keep the API stable ${TO_BE_GOAL}`);
		expect(startedProjectContext()).not.toContain(OVERVIEW_PLANNED_MARKER);
	});

	it("flag on: only the To Be goal carries the marker, scoped by the project row's organization", async () => {
		markPlannedMock.mockImplementation(
			async (fields: { goals?: string | null }) => ({
				...fields,
				goals: fields.goals?.replace(
					TO_BE_GOAL,
					withOverviewPlannedMarker(TO_BE_GOAL),
				),
			}),
		);

		await post(body);

		const lines = startedProjectContext().split("\n\n");
		expect(lines).toContain(
			`Goals: Keep the API stable ${TO_BE_GOAL} ${OVERVIEW_PLANNED_MARKER}`,
		);
		expect(markPlannedMock).toHaveBeenCalledExactlyOnceWith(
			{ goals: GOALS },
			{
				projectId: "example-project",
				organizationId: PROJECT_ORGANIZATION_ID,
			},
		);
	});
});
