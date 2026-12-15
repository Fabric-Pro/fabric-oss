import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	generateText: vi.fn(),
	getAIModelWithMetadata: vi.fn(),
	listStoryCategories: vi.fn(),
	setStoryCategoryValues: vi.fn(),
	findStories: vi.fn(),
	retrieveRankedPassages: vi.fn(),
	findProject: vi.fn(),
	markPlanned: vi.fn(),
}));

vi.mock("@repo/ai", () => ({
	generateText: mocks.generateText,
	getAIModelWithMetadata: mocks.getAIModelWithMetadata,
	Output: { object: (o: unknown) => o },
}));
vi.mock("@repo/ai/lib/structured-output", () => ({
	requireStructuredOutput: (p: unknown) => p,
}));
vi.mock("@repo/database", () => ({
	db: {
		project: { findUnique: mocks.findProject },
		userStory: { findMany: mocks.findStories },
		user: { findUnique: vi.fn(async () => ({ name: "Dev" })) },
	},
	listStoryCategories: mocks.listStoryCategories,
	setStoryCategoryValues: mocks.setStoryCategoryValues,
	markPlannedOverviewFieldsForPrompt: mocks.markPlanned,
}));
vi.mock("@repo/rag", () => ({
	retrieveRankedPassages: mocks.retrieveRankedPassages,
}));
vi.mock("@repo/logs", () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const { OVERVIEW_PLANNED_MARKER } = await import(
	"@repo/database/src/project-overview-prompt-marking"
);
const { fillStoryCategories, suggestCategoryInstruction } = await import(
	"../story-category-classifier"
);

const value = (name: string, slug = name.toLowerCase()) => ({
	id: `v-${slug}`,
	slug,
	name,
	aliases: [],
	description: null,
	categoryId: "c-area",
	createdAt: new Date(),
	usageCount: 0,
	aiUsageCount: 0,
});

const area = {
	id: "c-area",
	key: "area",
	name: "Area",
	isSystem: true,
	instruction: "Pick the product area the item changes.",
	autoFill: true,
	allowNewValues: false,
	values: [value("Payments"), value("Roadmap")],
};

const tenant = { projectId: "p1", organizationId: "o1", userId: "u1" };

beforeEach(() => {
	vi.clearAllMocks();
	mocks.findProject.mockResolvedValue({
		name: "Example Project",
		description: null,
		techStack: [],
	});
	// Planned marking off (Fizzy #2188): the fields come back untouched.
	mocks.markPlanned.mockImplementation(async (fields: unknown) => fields);
	mocks.getAIModelWithMetadata.mockResolvedValue({
		model: {},
		trackUsage: vi.fn(),
	});
	mocks.listStoryCategories.mockResolvedValue([area]);
	mocks.setStoryCategoryValues.mockImplementation(async (p) => ({
		categoryKey: p.categoryKey,
		values: p.values.map((v: { name: string }) => ({ name: v.name })),
		skipped: false,
	}));
	mocks.retrieveRankedPassages.mockResolvedValue("");
});

describe("fillStoryCategories", () => {
	it("keeps catalog values only and saves them as the classifier's", async () => {
		mocks.findStories.mockResolvedValue([
			{
				id: "s1",
				title: "Refund a card payment",
				description: null,
				acceptanceCriteria: null,
				tags: [],
			},
		]);
		mocks.generateText.mockResolvedValue({
			output: {
				items: [
					{
						n: 1,
						categories: [
							{ key: "area", values: ["payment", "Invented"] },
						],
					},
				],
			},
		});

		const results = await fillStoryCategories({
			...tenant,
			storyIds: ["s1"],
		});

		expect(mocks.setStoryCategoryValues).toHaveBeenCalledWith(
			expect.objectContaining({
				storyId: "s1",
				categoryKey: "area",
				values: [{ name: "Payments" }],
				allowCreate: false,
				source: "ai",
			}),
		);
		expect(results).toEqual([
			{
				storyId: "s1",
				categoryKey: "area",
				values: ["Payments"],
				skipped: false,
			},
		]);
	});

	it("skips an item a person already categorized, without a model call", async () => {
		mocks.findStories.mockResolvedValue([
			{
				id: "s1",
				title: "Refund",
				description: null,
				acceptanceCriteria: null,
				tags: [{ value: "area:payments", assignedByAi: false }],
			},
		]);

		const results = await fillStoryCategories({
			...tenant,
			storyIds: ["s1"],
		});

		expect(mocks.generateText).not.toHaveBeenCalled();
		expect(mocks.setStoryCategoryValues).not.toHaveBeenCalled();
		expect(results).toEqual([
			{ storyId: "s1", categoryKey: "area", values: [], skipped: true },
		]);
	});

	it("does nothing for unattended callers when no category has auto-fill on", async () => {
		mocks.listStoryCategories.mockResolvedValue([
			{ ...area, autoFill: false },
		]);

		const results = await fillStoryCategories({
			...tenant,
			storyIds: ["s1"],
			autoFillOnly: true,
		});

		expect(results).toEqual([]);
		expect(mocks.findStories).not.toHaveBeenCalled();
		expect(mocks.generateText).not.toHaveBeenCalled();
	});

	it("reads project context per item when asked", async () => {
		mocks.findStories.mockResolvedValue([
			{
				id: "s1",
				title: "Refund",
				description: "Card refunds",
				acceptanceCriteria: null,
				tags: [],
			},
		]);
		mocks.retrieveRankedPassages.mockResolvedValue(
			"The billing module handles refunds.",
		);
		mocks.generateText.mockResolvedValue({ output: { items: [] } });

		await fillStoryCategories({
			...tenant,
			storyIds: ["s1"],
			withProjectContext: true,
		});

		expect(mocks.retrieveRankedPassages).toHaveBeenCalledWith(
			expect.objectContaining({ projectId: "p1", organizationId: "o1" }),
		);
		expect(mocks.generateText.mock.calls[0]?.[0].prompt).toContain(
			"The billing module handles refunds.",
		);
	});
});

describe("suggestCategoryInstruction", () => {
	it("returns catalog spellings for known values and flags new ones", async () => {
		mocks.findStories.mockResolvedValue([{ title: "Refund a payment" }]);
		mocks.generateText.mockResolvedValue({
			output: {
				instruction: "Choose the product area.",
				values: [
					{ name: "payments", description: "Billing and refunds" },
					{ name: "Reporting", description: "Dashboards" },
				],
			},
		});

		const suggestion = await suggestCategoryInstruction({
			...tenant,
			categoryKey: "area",
			goal: "Plan the backlog by product area",
		});

		expect(suggestion).toEqual({
			instruction: "Choose the product area.",
			values: [
				{
					name: "Payments",
					description: "Billing and refunds",
					isNew: false,
				},
				{ name: "Reporting", description: "Dashboards", isNew: true },
			],
		});
	});
});

describe("project summary planned marking (Fizzy #2188)", () => {
	beforeEach(() => {
		mocks.findStories.mockResolvedValue([
			{
				id: "s1",
				title: "Refund a card payment",
				description: null,
				acceptanceCriteria: null,
				tags: [],
			},
		]);
		mocks.generateText.mockResolvedValue({ output: { items: [] } });
		mocks.findProject.mockResolvedValue({
			name: "Example Project",
			description: null,
			techStack: ["React", "Kubernetes"],
			organizationId: "row-org",
		});
	});

	it("keeps today's project summary with planned marking off", async () => {
		await fillStoryCategories({ ...tenant, storyIds: ["s1"] });
		expect(mocks.generateText.mock.calls[0]?.[0].prompt).toContain(
			"\n\nProject: Example Project\nTech stack: React, Kubernetes\n\n",
		);
	});

	it("marks only the To Be tech, with the project row's organization", async () => {
		mocks.markPlanned.mockImplementation(
			async (fields: { techStack: string[] }) => ({
				...fields,
				techStack: fields.techStack.map((tech) =>
					tech === "Kubernetes"
						? `${tech} ${OVERVIEW_PLANNED_MARKER}`
						: tech,
				),
			}),
		);
		await fillStoryCategories({ ...tenant, storyIds: ["s1"] });
		const prompt: string = mocks.generateText.mock.calls[0]?.[0].prompt;
		expect(prompt).toContain(
			`Tech stack: React, Kubernetes ${OVERVIEW_PLANNED_MARKER}\n`,
		);
		expect(prompt.split(OVERVIEW_PLANNED_MARKER)).toHaveLength(2);
		expect(mocks.markPlanned).toHaveBeenCalledWith(
			expect.objectContaining({ techStack: ["React", "Kubernetes"] }),
			{ projectId: "p1", organizationId: "row-org" },
		);
	});
});
