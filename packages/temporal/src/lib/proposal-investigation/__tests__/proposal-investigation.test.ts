/**
 * Proposal investigation: triage merge, the stored shape, the drafting
 * context and the degradation boundary. The model and the tools are mocked;
 * the real triage → investigate → structure pipeline runs.
 *
 * Run: pnpm --filter @repo/temporal test src/lib/proposal-investigation
 */

import {
	extractProposalInvestigation,
	type ProposalInvestigation,
} from "@repo/agent-types";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockGenerateText, mockGetAIModelWithMetadata, mockLoadSnapshots } =
	vi.hoisted(() => ({
		mockGenerateText: vi.fn(),
		mockGetAIModelWithMetadata: vi.fn(),
		mockLoadSnapshots: vi.fn(),
	}));

vi.mock("@repo/ai", () => ({
	Output: { object: (spec: unknown) => spec },
	generateText: mockGenerateText,
	getAIModelWithMetadata: mockGetAIModelWithMetadata,
	isStepCount: (n: number) => n,
	NoObjectGeneratedError: {
		isInstance: (error: unknown) =>
			(error as { name?: string })?.name === "AI_NoObjectGeneratedError",
	},
}));

vi.mock("@repo/ai/lib/structured-output", () => ({
	requireStructuredOutput: (promise: Promise<unknown>) => promise,
}));

vi.mock("@repo/logs", () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("../snapshot", () => ({ loadCodeSnapshots: mockLoadSnapshots }));

vi.mock("../tools", () => ({
	buildInvestigationTools: vi.fn().mockResolvedValue({}),
}));

import {
	formatInvestigationForDrafting,
	investigationDraftingContext,
	investigationForItem,
} from "../format";
import {
	describePreviousFindings,
	type InvestigationChangeInput,
	MAX_INVESTIGATED_CHANGES,
	readAssessments,
	runProposalInvestigation,
	selectForInvestigation,
} from "../index";

const feature = (
	index: number,
	title = `Feature ${index}`,
): InvestigationChangeInput => ({
	index,
	type: "feature",
	action: "create",
	title,
});
const bug = (index: number): InvestigationChangeInput => ({
	index,
	type: "bug",
	action: "create",
	title: `Bug ${index}`,
});

const SNAPSHOT = {
	repository: "example-org/app",
	branch: "main",
	commitSha: "0123456789abcdef0123",
};

beforeEach(() => {
	vi.clearAllMocks();
	mockGetAIModelWithMetadata.mockResolvedValue({
		model: "model",
		metadata: {
			provider: "ANTHROPIC_DIRECT",
			modelString: "claude-sonnet-5",
		},
		trackUsage: vi.fn(),
	});
	mockLoadSnapshots.mockResolvedValue([SNAPSHOT]);
});

describe("readAssessments", () => {
	it("keeps one clamped score per known item, questions only from 30", () => {
		const assessments = readAssessments(
			[feature(0), feature(1), feature(2)],
			{
				changes: [
					{
						changeIndex: 0,
						score: 140,
						reason: "Asks to find the prompts.",
						questions: ["Which prompts?"],
					},
					{
						changeIndex: "1",
						score: "12",
						reason: "A new build.",
						questions: ["ignored"],
					},
					{ changeIndex: 0, score: 5, questions: [] },
					{ changeIndex: 9, score: 90, questions: ["unknown item"] },
					{ changeIndex: 2, score: "n/a", questions: [] },
				],
			},
		);

		expect(assessments).toEqual([
			{
				ref: { index: 0, title: "Feature 0" },
				score: 100,
				reason: "Asks to find the prompts.",
				questions: ["Which prompts?"],
			},
			{
				ref: { index: 1, title: "Feature 1" },
				score: 12,
				reason: "A new build.",
				questions: [],
			},
		]);
	});
});

describe("selectForInvestigation", () => {
	const changes = Array.from({ length: 8 }, (_, i) => feature(i));
	const assessed = (score: number, index: number) => ({
		ref: { index },
		score,
		reason: "",
		questions: score >= 30 ? [`q${index}`] : [],
	});

	it("takes the items at or above the threshold, highest first, within the limit", () => {
		const selected = selectForInvestigation(
			changes,
			[
				assessed(80, 0),
				assessed(79, 1),
				assessed(95, 2),
				...[3, 4, 5, 6, 7].map((i) => assessed(90, i)),
			],
			{ threshold: 80 },
		);

		expect(selected).toHaveLength(MAX_INVESTIGATED_CHANGES);
		expect(selected[0].change.index).toBe(2);
		expect(selected.map((s) => s.change.index)).not.toContain(1);
	});

	it("investigates nothing automatically at 101 and exactly the asked items on request", () => {
		const assessments = changes.map((c) => assessed(100, c.index));
		expect(
			selectForInvestigation(changes, assessments, { threshold: 101 }),
		).toEqual([]);

		const asked = selectForInvestigation(changes, [assessed(10, 3)], {
			threshold: 80,
			only: [3],
		});
		expect(asked.map((s) => s.change.index)).toEqual([3]);
		// A low score has no questions: the agent gets the general one.
		expect(asked[0].questions[0]).toMatch(
			/settled from the project's sources/,
		);
	});
});

describe("describePreviousFindings", () => {
	const previous = {
		status: "done" as const,
		checkedAt: "2026-12-01T10:00:00.000Z",
		snapshots: [SNAPSHOT],
		changes: [
			{
				ref: { index: 0, title: "Feature 0" },
				summary: "Two prompts cite files.",
				answers: [],
				affected: [
					{
						ref: "prompts/a.sql",
						lines: "4",
						problem: "Cites lines.",
					},
				],
				conflicts: [],
				blockers: ["Product wording"],
				openQuestions: [],
			},
		],
	};

	it("gives the agent the earlier findings of the same item", () => {
		const text = describePreviousFindings(previous, feature(0));

		expect(text).toContain("ALREADY KNOWN");
		expect(text).toContain("example-org/app@0123456789ab");
		expect(text).toContain("prompts/a.sql:4: Cites lines.");
		expect(text).toContain("Blocker: Product wording");
	});

	it("gives nothing for another item or a renamed one", () => {
		expect(describePreviousFindings(previous, feature(1))).toBe("");
		expect(describePreviousFindings(previous, feature(0, "Renamed"))).toBe(
			"",
		);
		expect(describePreviousFindings(null, feature(0))).toBe("");
	});
});

describe("runProposalInvestigation", () => {
	it("stores the structured findings with the code snapshot", async () => {
		mockGenerateText
			// triage
			.mockResolvedValueOnce({
				output: {
					changes: [
						{
							changeIndex: 0,
							score: 95,
							questions: ["Which prompts?"],
						},
					],
				},
			})
			// agent
			.mockResolvedValueOnce({ text: "Found two prompts." })
			// structure
			.mockResolvedValueOnce({
				output: {
					summary: "Two prompts ask for file references.",
					answers: [
						{
							question: "Which prompts?",
							answer: "The feature and bug prompts.",
							evidence: [
								{ ref: "prompts/feature.sql", lines: 40 },
							],
						},
					],
					affected: [
						{
							ref: "prompts/feature.sql",
							lines: "40-42",
							problem: "Asks for file and line references.",
							current: "Cite files and lines.",
							proposed: "Describe the behavior in words.",
						},
					],
					conflicts: [],
					blockers: ["Product must confirm the wording."],
					openQuestions: [
						{ question: "Keep references?", askWhom: "product" },
					],
					proposedAction: "Replace the two prompt lines.",
				},
			});

		const result = await runProposalInvestigation({
			projectId: "p1",
			userId: "u1",
			organizationId: "o1",
			changes: [feature(0, "Prompts give file references")],
			sourceText: "We should find the prompts.",
		});

		expect(result.status).toBe("done");
		expect(result.snapshots).toEqual([SNAPSHOT]);
		expect(result.changes).toHaveLength(1);
		const change = result.changes[0];
		expect(change.ref).toEqual({
			index: 0,
			title: "Prompts give file references",
		});
		expect(change.answers[0].evidence[0]).toEqual({
			source: "code",
			ref: "prompts/feature.sql",
			lines: "40",
		});
		expect(change.affected[0].proposed).toBe(
			"Describe the behavior in words.",
		);
		// The stored shape survives the reader's narrower unchanged.
		expect(
			extractProposalInvestigation(JSON.parse(JSON.stringify(result))),
		).toEqual(result);
	});

	it("asks for the report once when the agent ends without one", async () => {
		mockGenerateText
			.mockResolvedValueOnce({
				output: {
					changes: [
						{
							changeIndex: 0,
							score: 95,
							questions: ["Where?"],
						},
					],
				},
			})
			.mockResolvedValueOnce({ text: "", response: { messages: [] } })
			.mockResolvedValueOnce({ text: "Found it in src/a.ts:3." })
			.mockResolvedValueOnce({
				output: {
					summary: "It is in src/a.ts.",
					answers: [],
					affected: [],
					conflicts: [],
					blockers: [],
					openQuestions: [],
				},
			});

		const result = await runProposalInvestigation({
			projectId: "p1",
			userId: "u1",
			changes: [feature(0)],
		});

		expect(result.status).toBe("done");
		expect(result.changes[0].summary).toBe("It is in src/a.ts.");
		const followUp = mockGenerateText.mock.calls[2][0];
		expect(followUp.tools).toBeUndefined();
		expect(followUp.messages.at(-1).content).toMatch(/Stop using tools/);
	});

	it("keeps the report as text when its structured copy does not parse", async () => {
		mockGenerateText
			.mockResolvedValueOnce({
				output: {
					changes: [
						{
							changeIndex: 0,
							score: 95,
							questions: ["Where?"],
						},
					],
				},
			})
			.mockResolvedValueOnce({
				text: "The prompts live in prompts/feature.md, lines 10-20.",
				response: { messages: [] },
			})
			.mockRejectedValueOnce(
				Object.assign(
					new Error(
						"No object generated: response did not match schema.",
					),
					{
						name: "AI_NoObjectGeneratedError",
						finishReason: "length",
					},
				),
			);

		const result = await runProposalInvestigation({
			projectId: "p1",
			userId: "u1",
			changes: [feature(0)],
		});

		expect(result.status).toBe("done");
		expect(result.changes[0]).toMatchObject({
			ref: { index: 0 },
			summary: "The prompts live in prompts/feature.md, lines 10-20.",
			answers: [],
		});
	});

	it("leaves out a change that still has no report", async () => {
		mockGenerateText
			.mockResolvedValueOnce({
				output: {
					changes: [
						{
							changeIndex: 0,
							score: 95,
							questions: ["Where?"],
						},
					],
				},
			})
			.mockResolvedValueOnce({ text: "", response: { messages: [] } })
			.mockResolvedValueOnce({ text: "" });

		const result = await runProposalInvestigation({
			projectId: "p1",
			userId: "u1",
			changes: [feature(0)],
		});

		expect(result.status).toBe("failed");
		expect(result.changes).toEqual([]);
		expect(result.error).toBe(
			"No item could be investigated. The investigation produced no report.",
		);
	});

	it("names the item by its title, not its index, to the agent", async () => {
		mockGenerateText
			.mockResolvedValueOnce({
				output: {
					changes: [
						{
							changeIndex: 3,
							score: 95,
							questions: ["Where?"],
						},
					],
				},
			})
			.mockResolvedValueOnce({ text: "Report." })
			.mockResolvedValueOnce({
				output: {
					summary: "ok",
					answers: [],
					affected: [],
					conflicts: [],
					blockers: [],
					openQuestions: [],
				},
			});

		await runProposalInvestigation({
			projectId: "p1",
			userId: "u1",
			changes: [feature(3, "Export")],
		});

		const agentPrompt = mockGenerateText.mock.calls[1][0].prompt as string;
		expect(agentPrompt).toContain("Item (create feature): Export");
		expect(agentPrompt).not.toContain("Change 3");
	});

	it("returns done with no changes when nothing needs investigation", async () => {
		mockGenerateText.mockResolvedValueOnce({ output: { changes: [] } });

		const result = await runProposalInvestigation({
			projectId: "p1",
			userId: "u1",
			changes: [feature(0)],
		});

		expect(result.status).toBe("done");
		expect(result.changes).toEqual([]);
		expect(mockGenerateText).toHaveBeenCalledTimes(1);
	});

	it("never throws: a model failure is stored as failed", async () => {
		mockGenerateText.mockRejectedValue(new Error("provider down"));

		const result = await runProposalInvestigation({
			projectId: "p1",
			userId: "u1",
			changes: [bug(0)],
		});

		expect(result.status).toBe("failed");
		expect(result.error).toBeTruthy();
	});
});

describe("prompt caching of the agent steps", () => {
	const oneItem = () =>
		mockGenerateText
			.mockResolvedValueOnce({
				output: {
					changes: [
						{ changeIndex: 0, score: 95, questions: ["Where?"] },
					],
				},
			})
			.mockResolvedValueOnce({ text: "Report." })
			.mockResolvedValueOnce({
				output: {
					summary: "ok",
					answers: [],
					affected: [],
					conflicts: [],
					blockers: [],
					openQuestions: [],
				},
			});

	it("marks each agent step for the cache on a provider that takes it", async () => {
		oneItem();

		await runProposalInvestigation({
			projectId: "p1",
			userId: "u1",
			changes: [feature(0)],
		});

		const agentCall = mockGenerateText.mock.calls[1][0];
		expect(agentCall.prepareStep).toBeTypeOf("function");
		const prepared = agentCall.prepareStep({
			messages: [
				{ role: "user", content: "a" },
				{ role: "assistant", content: "b" },
			],
		});
		expect(JSON.stringify(prepared.messages.at(-1))).toContain(
			"cacheControl",
		);
		expect(JSON.stringify(prepared.messages[0])).not.toContain(
			"cacheControl",
		);
	});

	it("sends no cache marker to a provider that does not take it", async () => {
		mockGetAIModelWithMetadata.mockResolvedValue({
			model: "model",
			metadata: { provider: "AZURE_AI_FOUNDRY", modelString: "gpt-5" },
			trackUsage: vi.fn(),
		});
		oneItem();

		await runProposalInvestigation({
			projectId: "p1",
			userId: "u1",
			changes: [feature(0)],
		});

		expect(mockGenerateText.mock.calls[1][0].prepareStep).toBeUndefined();
	});
});

describe("runProposalInvestigation with an earlier result", () => {
	const earlier = {
		status: "done" as const,
		checkedAt: "2026-12-01T10:00:00.000Z",
		snapshots: [SNAPSHOT],
		changes: [
			{
				ref: { index: 1, title: "Feature 1" },
				summary: "Kept.",
				answers: [],
				affected: [],
				conflicts: [],
				blockers: [],
				openQuestions: [],
			},
			{
				ref: { index: 2, title: "Old title" },
				summary: "Renamed since.",
				answers: [],
				affected: [],
				conflicts: [],
				blockers: [],
				openQuestions: [],
			},
		],
	};

	it("investigates only the asked item and keeps the others findings", async () => {
		mockGenerateText
			.mockResolvedValueOnce({
				output: {
					changes: [{ changeIndex: 0, score: 10, reason: "low" }],
				},
			})
			.mockResolvedValueOnce({ text: "Report." })
			.mockResolvedValueOnce({
				output: {
					summary: "New.",
					answers: [],
					affected: [],
					conflicts: [],
					blockers: [],
					openQuestions: [],
				},
			});

		const result = await runProposalInvestigation({
			projectId: "p1",
			userId: "u1",
			changes: [feature(0), feature(1), feature(2)],
			only: [0],
			previous: earlier,
		});

		expect(result.status).toBe("done");
		expect(result.changes.map((c) => c.summary)).toEqual(["New.", "Kept."]);
		expect(result.assessments?.[0]).toMatchObject({ score: 10 });
		expect(result.threshold).toBe(80);
	});

	it("investigates nothing below the threshold but stores the scores", async () => {
		mockGenerateText.mockResolvedValueOnce({
			output: {
				changes: [
					{
						changeIndex: 0,
						score: 60,
						reason: "maybe",
						questions: ["Where?"],
					},
				],
			},
		});

		const result = await runProposalInvestigation({
			projectId: "p1",
			userId: "u1",
			changes: [feature(0)],
			threshold: 80,
		});

		expect(mockGenerateText).toHaveBeenCalledTimes(1);
		expect(result).toMatchObject({
			status: "done",
			changes: [],
			threshold: 80,
		});
		expect(result.assessments).toEqual([
			{
				ref: { index: 0, title: "Feature 0" },
				score: 60,
				reason: "maybe",
				questions: ["Where?"],
			},
		]);
	});
});

describe("investigationForItem", () => {
	const investigation = {
		status: "done" as const,
		checkedAt: "2026-12-04T10:00:00.000Z",
		snapshots: [SNAPSHOT],
		changes: [
			{
				ref: { index: 3, title: "T" },
				summary: "Found.",
				answers: [],
				affected: [],
				conflicts: [],
				blockers: [],
				openQuestions: [],
			},
		],
		assessments: [
			{
				ref: { index: 3, title: "T" },
				score: 90,
				reason: "r",
				questions: [],
			},
		],
		threshold: 80,
	};

	it("gives the work item its proposal item at index 0", () => {
		const carried = investigationForItem(investigation, 3);

		expect(carried?.changes[0].ref.index).toBe(0);
		expect(carried?.assessments?.[0]).toMatchObject({
			ref: { index: 0 },
			score: 90,
		});
		expect(carried?.threshold).toBe(80);
	});

	it("gives nothing for another item or a running run", () => {
		expect(investigationForItem(investigation, 1)).toBeNull();
		expect(
			investigationForItem({ ...investigation, status: "running" }, 3),
		).toBeNull();
		expect(investigationForItem(null, 3)).toBeNull();
	});
});

describe("drafting context", () => {
	const investigation: ProposalInvestigation = {
		status: "done",
		checkedAt: "2026-12-04T10:00:00.000Z",
		snapshots: [SNAPSHOT],
		changes: [
			{
				ref: { index: 2, title: "Bug 2" },
				summary: "The code follows the read-only rule.",
				verdict: "works_as_designed",
				answers: [],
				affected: [
					{
						ref: "src/a.ts",
						lines: "1-3",
						describes: "guard",
						problem: "Hidden for readers.",
					},
				],
				conflicts: [],
				blockers: [],
				openQuestions: [
					{ question: "Allow readers?", askWhom: "product" },
				],
				proposedAction: "Decide whether readers may export.",
			},
		],
	};

	it("states the findings, the commit and the verdict", () => {
		const text = formatInvestigationForDrafting(
			investigation,
			investigation.changes[0],
		);

		expect(text).toContain("example-org/app@0123456789ab");
		expect(text).toContain("must not ask to investigate them again");
		expect(text).toContain("Verdict: works as designed.");
		expect(text).toContain("src/a.ts:1-3 (guard): Hidden for readers.");
		expect(text).toContain("Allow readers? (ask: product)");
	});

	it("maps by change index and ignores runs that are not done", () => {
		expect([...investigationDraftingContext(investigation).keys()]).toEqual(
			[2],
		);
		expect(
			investigationDraftingContext({
				...investigation,
				status: "running",
			}).size,
		).toBe(0);
		expect(investigationDraftingContext(null).size).toBe(0);
	});
});

describe("extractProposalInvestigation", () => {
	it("rejects values that are not an investigation", () => {
		expect(extractProposalInvestigation(null)).toBeNull();
		expect(
			extractProposalInvestigation({ status: "odd", checkedAt: "x" }),
		).toBeNull();
		expect(extractProposalInvestigation({ status: "done" })).toBeNull();
	});

	it("drops malformed entries and unknown verdicts", () => {
		const result = extractProposalInvestigation({
			status: "done",
			checkedAt: "2026-12-04T10:00:00.000Z",
			snapshots: [{ repository: "r" }, SNAPSHOT],
			changes: [
				{ ref: { index: -1 }, summary: "bad index" },
				{
					ref: { index: 0 },
					summary: "ok",
					verdict: "maybe",
					affected: [{ ref: "a.ts" }, { ref: "b.ts", problem: "p" }],
				},
			],
		});

		expect(result?.snapshots).toEqual([SNAPSHOT]);
		expect(result?.changes).toHaveLength(1);
		expect(result?.changes[0].verdict).toBeUndefined();
		expect(result?.changes[0].affected).toEqual([
			{ ref: "b.ts", problem: "p" },
		]);
	});
});
