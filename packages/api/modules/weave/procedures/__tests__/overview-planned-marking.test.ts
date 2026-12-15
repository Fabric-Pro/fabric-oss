/**
 * Weave readers of `Project.techStack` mark accepted To Be Overview entries
 * as planned before the list is joined into the A2A `projectContext` or the
 * refinement prompt (Fizzy #2188).
 *
 * With the marker off (the loader returns its input) every reader's output
 * is byte-identical to the unmarked join. With it on, only the To Be entry
 * carries the suffix, and the loader is always scoped by the organization on
 * the PROJECT ROW, never the session's, the input's or the plan's.
 */
import {
	OVERVIEW_PLANNED_MARKER,
	withOverviewPlannedMarker,
} from "@repo/database/src/project-overview-prompt-marking";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PROJECT_ORG = "org-example-owner";
const SESSION_ORG = "org-example-session";
const PLAN_ORG = "org-example-plan";

const mocks = vi.hoisted(() => ({
	projectFindUnique: vi.fn(),
	planFindFirst: vi.fn(),
	planCreate: vi.fn(),
	planUpdate: vi.fn(),
	hasProjectAccess: vi.fn(),
	assertProjectPermission: vi.fn(),
	markPlannedOverviewFieldsForPrompt: vi.fn(),
	runInBackground: vi.fn(),
	runPatternGeneration: vi.fn(),
	sendMessageSecure: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	db: {
		project: { findUnique: mocks.projectFindUnique },
		weavePlan: {
			findFirst: mocks.planFindFirst,
			create: mocks.planCreate,
			update: mocks.planUpdate,
		},
	},
	hasProjectAccess: mocks.hasProjectAccess,
	markPlannedOverviewFieldsForPrompt:
		mocks.markPlannedOverviewFieldsForPrompt,
}));
vi.mock("@repo/agent-core", () => ({
	SecureA2AClient: class {
		sendMessageSecure = mocks.sendMessageSecure;
	},
}));
vi.mock("@repo/ai", () => ({ getAIModelWithMetadata: vi.fn() }));
vi.mock("../../lib/run-in-background", () => ({
	runInBackground: mocks.runInBackground,
}));
vi.mock("../../lib/run-pattern-generation", () => ({
	runPatternGeneration: mocks.runPatternGeneration,
}));
vi.mock("../../lib/weave-preflight", () => ({
	assertWeaveServiceHealthy: vi.fn(async () => "https://weave.example.com"),
}));
vi.mock("../../../../orpc/procedures", () => {
	const chainable: Record<string, unknown> = {};
	Object.assign(chainable, {
		use: () => chainable,
		route: () => chainable,
		input: () => chainable,
		output: () => chainable,
		handler: (fn: (...args: unknown[]) => unknown) => ({ _handler: fn }),
	});
	return {
		protectedProcedure: chainable,
		assertProjectPermission: mocks.assertProjectPermission,
		assertInputOrgMatchesAuthorizedProject: vi.fn(),
		requireProjectPermission: () => () => undefined,
		Permissions: new Proxy({}, { get: (_target, prop) => String(prop) }),
		resolveOrganizationIdForCaller: vi.fn(async () => SESSION_ORG),
	};
});

import { buildRefinePrompt } from "../../lib/refine-request-turn";
import { chatProcedure } from "../chat";
import { createPlanProcedure } from "../create-plan";
import { retryGenerationProcedure } from "../retry-generation";
import { revisePlanProcedure } from "../revise-plan";

type Handler = (args: {
	input: Record<string, unknown>;
	context: Record<string, unknown>;
}) => Promise<unknown>;

function handlerOf(procedure: unknown): Handler {
	return (procedure as { _handler: Handler })._handler;
}

const context = {
	user: { id: "user-example" },
	session: { activeOrganizationId: SESSION_ORG },
};

const projectRow = {
	name: "Example project",
	description: "An example project",
	techStack: ["React", "Kubernetes"],
	organizationId: PROJECT_ORG,
};

const RAW_JOIN = "React, Kubernetes";
const MARKED_JOIN = `React, Kubernetes ${OVERVIEW_PLANNED_MARKER}`;

function plan(status: string) {
	return {
		id: "plan-example",
		projectId: "project-example",
		name: "Example plan",
		description: "Example plan description",
		status,
		organizationId: PLAN_ORG,
		checkboxes: [{ id: "c1", text: "Do it", agent: "thread" }],
		userStoryId: null,
		userStory: null,
		project: projectRow,
	};
}

function markKubernetes() {
	mocks.markPlannedOverviewFieldsForPrompt.mockImplementation(
		async (fields: { techStack?: string[] | null }) => ({
			...fields,
			techStack: fields.techStack?.map((entry) =>
				entry === "Kubernetes"
					? withOverviewPlannedMarker(entry)
					: entry,
			),
		}),
	);
}

function chatTechStack(): unknown {
	const message = mocks.sendMessageSecure.mock.calls[0]?.[1] as {
		metadata: { projectContext: { techStack?: string } };
	};
	return message.metadata.projectContext.techStack;
}

function patternTechStack(): unknown {
	const params = mocks.runPatternGeneration.mock.calls[0]?.[0] as {
		projectContext: { techStack?: string };
	};
	return params.projectContext.techStack;
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.markPlannedOverviewFieldsForPrompt.mockImplementation(
		async (fields: unknown) => fields,
	);
	mocks.projectFindUnique.mockResolvedValue(projectRow);
	mocks.hasProjectAccess.mockResolvedValue(true);
	mocks.assertProjectPermission.mockResolvedValue({
		projectId: "project-example",
		organizationId: PLAN_ORG,
	});
	mocks.planCreate.mockResolvedValue({
		id: "plan-example",
		description: "Example plan description",
	});
	mocks.planUpdate.mockResolvedValue({});
	mocks.runPatternGeneration.mockResolvedValue(undefined);
	mocks.sendMessageSecure.mockResolvedValue({ text: "Example answer" });
});

afterEach(() => vi.clearAllMocks());

const runs: Array<{
	name: string;
	run: () => Promise<unknown>;
	techStack: () => unknown;
}> = [
	{
		name: "weave chat",
		run: () =>
			handlerOf(chatProcedure)({
				input: {
					projectId: "project-example",
					organizationId: SESSION_ORG,
					message: "Example question",
					agent: "thread",
				},
				context,
			}),
		techStack: chatTechStack,
	},
	{
		name: "create-plan",
		run: () =>
			handlerOf(createPlanProcedure)({
				input: {
					projectId: "project-example",
					organizationId: SESSION_ORG,
					name: "Example plan",
					message: "Implement: Example plan",
				},
				context,
			}),
		techStack: patternTechStack,
	},
	{
		name: "retry-generation",
		run: async () => {
			mocks.planFindFirst.mockResolvedValue(plan("FAILED"));
			return handlerOf(retryGenerationProcedure)({
				input: { planId: "plan-example" },
				context,
			});
		},
		techStack: patternTechStack,
	},
	{
		name: "revise-plan",
		run: async () => {
			mocks.planFindFirst.mockResolvedValue(plan("PENDING_APPROVAL"));
			return handlerOf(revisePlanProcedure)({
				input: { planId: "plan-example", feedback: "Shorter" },
				context,
			});
		},
		techStack: patternTechStack,
	},
];

describe("Weave A2A projectContext techStack (Fizzy #2188)", () => {
	it.each(runs)(
		"$name: flag off joins the tech stack exactly as today",
		async ({ run, techStack }) => {
			await run();
			expect(techStack()).toBe(RAW_JOIN);
		},
	);

	it.each(runs)(
		"$name: flag on suffixes only the To Be entry, scoped by the project row's organization",
		async ({ run, techStack }) => {
			markKubernetes();
			await run();
			expect(techStack()).toBe(MARKED_JOIN);
			expect(
				mocks.markPlannedOverviewFieldsForPrompt,
			).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ techStack: ["React", "Kubernetes"] }),
				{ projectId: "project-example", organizationId: PROJECT_ORG },
			);
		},
	);

	it("create-plan keeps a client-supplied techStack raw", async () => {
		markKubernetes();
		await handlerOf(createPlanProcedure)({
			input: {
				projectId: "project-example",
				organizationId: SESSION_ORG,
				name: "Example plan",
				message: "Implement: Example plan",
				techStack: "Vue, Kubernetes",
			},
			context,
		});
		expect(patternTechStack()).toBe("Vue, Kubernetes");
	});

	it("chat with no project row sends no techStack and reads no Overview item", async () => {
		mocks.projectFindUnique.mockResolvedValue(null);
		await runs[0].run();
		expect(chatTechStack()).toBeUndefined();
		expect(mocks.markPlannedOverviewFieldsForPrompt).not.toHaveBeenCalled();
	});
});

describe("Weave refinement prompt (Fizzy #2188)", () => {
	const input = {
		projectId: "project-example",
		currentMessage: "Add login",
		refinementInput: "Use sessions",
		history: [],
	};

	it("flag off renders the project block exactly as today", async () => {
		await expect(buildRefinePrompt(input)).resolves.toBe(
			[
				"<project-context>\nProject: Example project\nTech stack: React, Kubernetes\nDescription: An example project\n</project-context>",
				"Current plan request:\nAdd login",
				"\nUser's latest input: Use sessions",
			].join("\n\n"),
		);
	});

	it("flag on suffixes only the To Be entry, scoped by the project row's organization", async () => {
		markKubernetes();
		const prompt = await buildRefinePrompt(input);
		expect(prompt).toContain(`\nTech stack: ${MARKED_JOIN}\n`);
		expect(prompt.split(OVERVIEW_PLANNED_MARKER)).toHaveLength(2);
		expect(
			mocks.markPlannedOverviewFieldsForPrompt,
		).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ techStack: ["React", "Kubernetes"] }),
			{ projectId: "project-example", organizationId: PROJECT_ORG },
		);
	});
});
