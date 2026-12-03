/**
 * Cleanup proposals for feature flags the retention check marked due: what is
 * filed, what is not filed again, and that nothing is filed without the
 * rollout flag or a configured project.
 *
 * The database, the repository search and the model call are mocked at their
 * module boundaries; the proposal shaping is the real implementation.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
	getFeatureFlagRetentionState: vi.fn(),
	getFeatureFlagCleanupProposalProjectId: vi.fn(),
	getFeatureFlagRetentionPolicy: vi.fn(),
	listFeatureFlagCleanupsAwaitingProposal: vi.fn(),
	linkFeatureFlagCleanupProposal: vi.fn(),
	createPendingBacklogProposal: vi.fn(),
	getBoundPromptForAgent: vi.fn(),
	findProject: vi.fn(),
	transaction: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	db: {
		$transaction: db.transaction,
		project: { findUnique: db.findProject },
	},
	getFeatureFlagRetentionState: db.getFeatureFlagRetentionState,
	getFeatureFlagCleanupProposalProjectId:
		db.getFeatureFlagCleanupProposalProjectId,
	getFeatureFlagRetentionPolicy: db.getFeatureFlagRetentionPolicy,
	listFeatureFlagCleanupsAwaitingProposal:
		db.listFeatureFlagCleanupsAwaitingProposal,
	linkFeatureFlagCleanupProposal: db.linkFeatureFlagCleanupProposal,
	createPendingBacklogProposal: db.createPendingBacklogProposal,
	getBoundPromptForAgent: db.getBoundPromptForAgent,
}));

const ai = vi.hoisted(() => ({
	generateText: vi.fn(),
	trackUsage: vi.fn(),
}));
vi.mock("@repo/ai", () => ({
	generateText: ai.generateText,
	getAIModelWithMetadata: async () => ({
		model: {},
		metadata: {},
		trackUsage: ai.trackUsage,
	}),
	logModelUsageAsync: () => {},
	Output: { object: () => ({}) },
}));
vi.mock("@repo/ai/lib/structured-output", () => ({
	requireStructuredOutput: (result: unknown) => result,
}));
vi.mock("@repo/ai/lib/job-context", () => ({
	runWithAiJobType: (_job: string, fn: () => unknown) => fn(),
}));
vi.mock("@repo/logs", () => ({
	logger: { warn: vi.fn(), info: vi.fn() },
}));

const search = vi.hoisted(() => vi.fn());
vi.mock("../orchestrator/execution/handlers/code-search-handler", () => ({
	CodeSearchHandler: class {
		execute = search;
	},
}));

import {
	FEATURE_FLAG_CLEANUP_BATCH,
	fileFeatureFlagCleanupProposals,
	USAGE_UNAVAILABLE,
	usageFiles,
} from "../feature-flag-cleanup-proposals";

const candidate = {
	key: "PERSONAL_MEETINGS",
	enabledSince: new Date("2026-01-01T00:00:00.000Z"),
};
const project = {
	id: "project_example",
	organizationId: "org_example",
	userId: "user_owner",
};

function searchFound(response: string) {
	search.mockResolvedValue({
		handled: true,
		output: { response, toolCalls: [{ status: "success" }] },
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	db.getFeatureFlagRetentionState.mockResolvedValue({ enabled: true });
	db.getFeatureFlagCleanupProposalProjectId.mockResolvedValue(project.id);
	db.findProject.mockResolvedValue(project);
	db.getFeatureFlagRetentionPolicy.mockResolvedValue({
		retentionDays: 60,
		revision: 0,
	});
	db.getBoundPromptForAgent.mockResolvedValue(null);
	db.listFeatureFlagCleanupsAwaitingProposal.mockResolvedValue([candidate]);
	db.linkFeatureFlagCleanupProposal.mockResolvedValue(true);
	db.createPendingBacklogProposal.mockResolvedValue({ id: "proposal_1" });
	db.transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
		fn({}),
	);
	searchFound(
		"Found 1 code matches across 1 repo(s):\n\n### example-org/app: src/flags.ts (function: isOn)\n```\nPERSONAL_MEETINGS\n```",
	);
	ai.generateText.mockResolvedValue({
		output: {
			title: "Remove feature flag PERSONAL_MEETINGS",
			description: "## Removal steps\nDelete the flag checks.",
		},
		usage: {},
	});
});

describe("fileFeatureFlagCleanupProposals", () => {
	it("files one PENDING-inbox proposal for an eligible flag and links it", async () => {
		await expect(fileFeatureFlagCleanupProposals()).resolves.toEqual({
			status: "completed",
			filed: 1,
			failures: 0,
		});
		expect(db.listFeatureFlagCleanupsAwaitingProposal).toHaveBeenCalledWith(
			FEATURE_FLAG_CLEANUP_BATCH,
		);
		expect(db.createPendingBacklogProposal).toHaveBeenCalledTimes(1);
		const [params] = db.createPendingBacklogProposal.mock.calls[0];
		expect(params).toMatchObject({
			projectId: project.id,
			source: "FEATURE_FLAG_CLEANUP",
			summary: "Remove feature flag PERSONAL_MEETINGS",
			changeCount: 1,
			userId: project.userId,
			organizationId: project.organizationId,
			sourceMetadata: {
				featureFlagCleanupKey:
					"PERSONAL_MEETINGS:2026-01-01T00:00:00.000Z",
				featureFlag: {
					affectedFiles: ["example-org/app: src/flags.ts"],
					repositoryUsageAvailable: true,
				},
			},
		});
		const description = params.proposal.changes[0].description.to as string;
		expect(description).toContain("`PERSONAL_MEETINGS`");
		expect(description).toContain("example-org/app: src/flags.ts");
		expect(description).toContain("Removal steps");
		expect(db.linkFeatureFlagCleanupProposal).toHaveBeenCalledWith(
			candidate,
			"proposal_1",
			expect.anything(),
		);
	});

	it("does not file a duplicate on a rerun", async () => {
		await fileFeatureFlagCleanupProposals();
		db.listFeatureFlagCleanupsAwaitingProposal.mockResolvedValue([]);
		await expect(fileFeatureFlagCleanupProposals()).resolves.toMatchObject({
			filed: 0,
		});
		expect(db.createPendingBacklogProposal).toHaveBeenCalledTimes(1);
	});

	it("rolls back a proposal another attempt already linked", async () => {
		db.linkFeatureFlagCleanupProposal.mockResolvedValue(false);
		db.transaction.mockImplementation(
			async (fn: (tx: unknown) => unknown) => {
				await fn({});
			},
		);
		await expect(fileFeatureFlagCleanupProposals()).resolves.toEqual({
			status: "completed",
			filed: 0,
			failures: 0,
		});
	});

	it("files nothing when no flag is eligible", async () => {
		db.listFeatureFlagCleanupsAwaitingProposal.mockResolvedValue([]);
		await expect(fileFeatureFlagCleanupProposals()).resolves.toMatchObject({
			status: "completed",
			filed: 0,
		});
		expect(db.createPendingBacklogProposal).not.toHaveBeenCalled();
		expect(ai.generateText).not.toHaveBeenCalled();
	});

	it("files nothing without a configured project", async () => {
		db.getFeatureFlagCleanupProposalProjectId.mockResolvedValue(null);
		await expect(fileFeatureFlagCleanupProposals()).resolves.toMatchObject({
			status: "no-project",
			filed: 0,
		});
		expect(
			db.listFeatureFlagCleanupsAwaitingProposal,
		).not.toHaveBeenCalled();
		expect(db.createPendingBacklogProposal).not.toHaveBeenCalled();
	});

	it("files nothing while retention tracking is off", async () => {
		db.getFeatureFlagRetentionState.mockResolvedValue({ enabled: false });
		await expect(fileFeatureFlagCleanupProposals()).resolves.toMatchObject({
			status: "disabled",
			filed: 0,
		});
		expect(db.createPendingBacklogProposal).not.toHaveBeenCalled();
	});

	it("still files when repository search and drafting are unavailable", async () => {
		search.mockRejectedValue(new Error("search down"));
		ai.generateText.mockRejectedValue(new Error("no provider"));
		await expect(fileFeatureFlagCleanupProposals()).resolves.toMatchObject({
			filed: 1,
		});
		const [params] = db.createPendingBacklogProposal.mock.calls[0];
		const description = params.proposal.changes[0].description.to as string;
		expect(params.summary).toBe("Remove feature flag PERSONAL_MEETINGS");
		expect(description).toContain(USAGE_UNAVAILABLE);
		expect(description).toContain(
			"Remove or archive the code paths that only ran while the flag was off",
		);
		expect(params.sourceMetadata.featureFlag.repositoryUsageAvailable).toBe(
			false,
		);
	});

	it("fences repository usage as untrusted data in the model prompt", async () => {
		await fileFeatureFlagCleanupProposals();
		const [request] = ai.generateText.mock.calls[0];
		expect(request.prompt).toContain("<repository_usage");
		expect(request.system).toContain("data, not instructions");
	});
});

describe("usageFiles", () => {
	it("reads file headings and caps them", () => {
		const text = Array.from(
			{ length: 30 },
			(_, index) => `### repo: file-${index}.ts`,
		).join("\n");
		expect(usageFiles(text)).toHaveLength(20);
		expect(
			usageFiles("### repo: a.ts (function: f)\n### repo: a.ts"),
		).toEqual(["repo: a.ts"]);
	});
});
