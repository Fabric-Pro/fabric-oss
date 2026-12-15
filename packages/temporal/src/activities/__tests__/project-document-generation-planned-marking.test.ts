/**
 * Document generation reads accepted To Be Overview entries as planned
 * (Fizzy #2188).
 *
 * `generateDocumentWithAgent` marks the project's goals, tech stack,
 * features and project types once, right after it reads the project row,
 * with the organization that owns the row. Every prompt it builds then reads
 * the marked values: the built-in instructions, the user message's project
 * summary, the agent's `projectContext` and the prompt activities' project
 * block. The rule that drops the wizard features when the project has
 * context of its own still applies.
 *
 * The echo check of an artifact run allows the project information the
 * prompt carried, marked and stored alike. The marker is prompt-only: a
 * reply that copies it is saved without it, in the final Main and in the
 * live preview.
 *
 * With the flag off the loader hands back the same fields, and every prompt
 * and allowlist below is what it was before marking existed.
 */

import { OVERVIEW_PLANNED_MARKER } from "@repo/database/src/project-overview-prompt-marking";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	runsStream: vi.fn(),
	hasProjectAccess: vi.fn(),
	projectFindUnique: vi.fn(),
	markPlanned: vi.fn(),
	getBoundPromptForAgent: vi.fn(),
	getPromptById: vi.fn(),
	activityContext: vi.fn(),
	buildSettledDecisionsBlock: vi.fn(),
	claimLiveAttempt: vi.fn(),
	writeLiveSections: vi.fn(),
	clearLiveContent: vi.fn(),
	markLivePreviewStopped: vi.fn(),
	projectDocument: {
		findUnique: vi.fn(),
		findFirst: vi.fn(),
		update: vi.fn(),
		updateMany: vi.fn(),
	},
	documentVersion: {
		findFirst: vi.fn(),
		create: vi.fn(),
	},
}));

vi.mock("@langchain/langgraph-sdk", () => ({
	Client: class {
		assistants = { getSchemas: vi.fn().mockResolvedValue({}) };
		runs = {
			stream: (...args: unknown[]) => mocks.runsStream(...args),
		};
	},
}));

vi.mock("@repo/database", () => ({
	db: {
		project: {
			findUnique: (...args: unknown[]) =>
				mocks.projectFindUnique(...args),
		},
		projectDocument: mocks.projectDocument,
		documentVersion: mocks.documentVersion,
	},
	hasProjectAccess: (...args: unknown[]) => mocks.hasProjectAccess(...args),
	recordAuditDurable: vi.fn(),
	listEmbeddedDocumentsForSweep: vi.fn().mockResolvedValue([]),
	claimLiveAttempt: (...args: unknown[]) => mocks.claimLiveAttempt(...args),
	writeLiveSections: (...args: unknown[]) => mocks.writeLiveSections(...args),
	clearLiveContent: (...args: unknown[]) => mocks.clearLiveContent(...args),
	markLivePreviewStopped: (...args: unknown[]) =>
		mocks.markLivePreviewStopped(...args),
	markPlannedOverviewFieldsForPrompt: (...args: unknown[]) =>
		mocks.markPlanned(...args),
}));

// The prompt activities run for real, so their project block is the one the
// activity hands them; only their database reads are stubbed.
vi.mock("@repo/database/prisma/queries/prompts", () => ({
	getBoundPromptForAgent: (...args: unknown[]) =>
		mocks.getBoundPromptForAgent(...args),
	getPromptById: (...args: unknown[]) => mocks.getPromptById(...args),
	incrementPromptUsage: vi.fn(async () => undefined),
}));

// The settled-decisions builder is stubbed; the echo guard and check stay
// real, with the guard counted so a test reads what it was built from.
vi.mock(
	"../../lib/proposal-artifact/settled-decisions",
	async (importOriginal) => {
		const actual =
			await importOriginal<
				typeof import("../../lib/proposal-artifact/settled-decisions")
			>();
		return {
			...actual,
			buildSettledDecisionsBlock: (...args: unknown[]) =>
				mocks.buildSettledDecisionsBlock(...args),
			buildEchoGuard: vi.fn(actual.buildEchoGuard),
		};
	},
);

vi.mock("@repo/rag", () => ({}));

vi.mock("@repo/ai", () => ({
	DEFAULT_BASE_URLS: {},
	getAIModelWithMetadata: vi.fn().mockResolvedValue({
		model: {},
		metadata: { modelString: "example-model", provider: "openai" },
		trackUsage: vi.fn(),
	}),
	logModelUsageAsync: vi.fn(),
	streamText: vi.fn(),
}));

vi.mock("@repo/ai/skills", () => ({
	isTextContentType: vi.fn(),
	loadSkillBundle: vi.fn(),
	readSkillFile: vi.fn(),
}));

vi.mock("@repo/utils/realtime-emit", () => ({
	emitDocumentChange: vi.fn(async () => undefined),
}));

vi.mock("@temporalio/activity", async () => {
	const temporalCommon = await import("@temporalio/common");
	return {
		Context: { current: () => mocks.activityContext() },
		heartbeat: vi.fn(),
		ApplicationFailure: temporalCommon.ApplicationFailure,
	};
});

vi.mock("../lib/activity-logger", () => ({
	activityLogger: {
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		debug: vi.fn(),
	},
}));

import { ApplicationFailure } from "@temporalio/common";
import {
	buildEchoGuard,
	SETTLED_DECISIONS_CLOSE,
	SETTLED_DECISIONS_OPEN,
	type SettledDecisionsBlock,
} from "../../lib/proposal-artifact/settled-decisions";
import { RESPONSE_ECHOED } from "../../lib/proposal-artifact/types";
import {
	generateDocumentWithAgent,
	saveProjectDocument,
} from "../project-document-generation";

const OWNING_ORG = "example-owner-org";
const SESSION_ORG = "example-session-org";
const PROJECT_ENTRY = "The shop sells example goods to returning customers.";

const PROJECT_ROW = {
	name: "Example storefront",
	description: "An online shop for example goods.",
	goals: "Ship a mobile checkout.",
	techStack: ["React", "Kubernetes", "Postgres"],
	features: ["Checkout", "Wishlists"],
	projectTypes: ["WEB_APP"],
	qaStrategyLevel: null,
	organizationId: OWNING_ORG,
};

const PLANNED_KUBERNETES = `Kubernetes ${OVERVIEW_PLANNED_MARKER}`;
const PLANNED_WISHLISTS = `Wishlists ${OVERVIEW_PLANNED_MARKER}`;

type Fields = {
	goals?: string | null;
	techStack?: readonly string[] | null;
	features?: readonly string[] | null;
};

function planned(entry: string): string {
	return `${entry} ${OVERVIEW_PLANNED_MARKER}`;
}

/** The loader with the flag off: the same fields, untouched. */
async function flagOff<T>(fields: T): Promise<T> {
	return fields;
}

/**
 * The loader with the flag on: Kubernetes and Wishlists accepted as To Be,
 * and with `goals: true` the first goal too (goals are paragraphs).
 */
function flagOn(options: { goals?: boolean } = {}) {
	return async <T extends Fields>(fields: T): Promise<T> => ({
		...fields,
		...(options.goals && fields.goals
			? {
					goals: fields.goals
						.split("\n\n")
						.map((goal, index) =>
							index === 0 ? planned(goal) : goal,
						)
						.join("\n\n"),
				}
			: {}),
		techStack: fields.techStack?.map((entry) =>
			entry === "Kubernetes" ? planned(entry) : entry,
		),
		features: fields.features?.map((entry) =>
			entry === "Wishlists" ? planned(entry) : entry,
		),
	});
}

/** The project-information lines of a prompt, in order. */
function projectLines(text: string): string[] {
	return text
		.split("\n")
		.filter((line) =>
			/^(- )?(Goals|Tech Stack|Features|Features to cover|Project Types):/.test(
				line,
			),
		);
}

function countOf(text: string, part: string): number {
	return text.split(part).length - 1;
}

/** The agent input of stream call `index`. */
function agentInput(index = 0): {
	message: string;
	systemPrompt?: string;
	projectContext: Record<string, unknown>;
} {
	const input = mocks.runsStream.mock.calls[index]?.[2]?.input;
	if (!input) {
		throw new Error("the agent was never called");
	}
	return {
		message: input.messages[0].content,
		systemPrompt: input.systemPrompt,
		projectContext: input.projectContext,
	};
}

function agentStreams(document: string) {
	mocks.runsStream.mockImplementation(() =>
		(async function* () {
			yield { event: "values", data: { document } };
		})(),
	);
}

function generate(
	options: {
		documentType?: string;
		contexts?: string[];
		hasRagContexts?: boolean;
		promptId?: string;
	} = {},
) {
	return generateDocumentWithAgent({
		projectId: "project-1",
		documentId: "doc-1",
		documentType: options.documentType ?? "PRD",
		prompt: "",
		contexts: options.contexts ?? [],
		userId: "user-1",
		organizationId: SESSION_ORG,
		aiToken: "token-1",
		hasRagContexts: options.hasRagContexts,
		promptId: options.promptId,
	});
}

const STORED_PROMPT = {
	id: "prompt-1",
	name: "Example prompt",
	format: "MARKDOWN",
	scope: "ORG",
	version: { id: "prompt-1-v3", content: "Write the document." },
	versions: [
		{ id: "prompt-1-v3", version: 3, content: "Write the document." },
	],
};

beforeEach(() => {
	vi.clearAllMocks();
	mocks.hasProjectAccess.mockResolvedValue(true);
	mocks.projectFindUnique.mockResolvedValue(PROJECT_ROW);
	mocks.markPlanned.mockImplementation(flagOff);
	mocks.getBoundPromptForAgent.mockResolvedValue(null);
	mocks.getPromptById.mockResolvedValue(STORED_PROMPT);
	mocks.activityContext.mockReturnValue({
		info: { attempt: 1 },
		cancellationSignal: new AbortController().signal,
	});
	mocks.buildSettledDecisionsBlock.mockResolvedValue(null);
	mocks.claimLiveAttempt.mockResolvedValue("written");
	mocks.writeLiveSections.mockResolvedValue("written");
	mocks.clearLiveContent.mockResolvedValue("written");
	mocks.markLivePreviewStopped.mockResolvedValue("written");
	mocks.projectDocument.update.mockResolvedValue({});
	mocks.documentVersion.findFirst.mockResolvedValue(null);
	agentStreams("## Overview\n\nBody.");
});

describe("the loader (Fizzy #2188)", () => {
	it("is asked once, with the organization that owns the project row", async () => {
		await generate();

		expect(mocks.markPlanned).toHaveBeenCalledTimes(1);
		expect(mocks.markPlanned).toHaveBeenCalledWith(
			expect.objectContaining({
				goals: PROJECT_ROW.goals,
				techStack: PROJECT_ROW.techStack,
				features: PROJECT_ROW.features,
				projectTypes: PROJECT_ROW.projectTypes,
			}),
			{ projectId: "project-1", organizationId: OWNING_ORG },
		);
	});
});

describe("built-in instructions (Fizzy #2188)", () => {
	it("are today's with the flag off", async () => {
		await generate();

		const { message, projectContext } = agentInput();
		expect(projectLines(message)).toEqual([
			"Features to cover: Checkout, Wishlists",
			"Tech Stack: React, Kubernetes, Postgres",
			"- Goals: Ship a mobile checkout.",
			"- Tech Stack: React, Kubernetes, Postgres",
			"- Features: Checkout, Wishlists",
			"- Project Types: WEB_APP",
		]);
		expect(message).not.toContain(OVERVIEW_PLANNED_MARKER);
		expect(projectContext).toEqual({
			name: "Example storefront",
			description: "An online shop for example goods.",
			goals: "Ship a mobile checkout.",
			techStack: ["React", "Kubernetes", "Postgres"],
			features: ["Checkout", "Wishlists"],
			projectTypes: ["WEB_APP"],
		});
	});

	it("mark each To Be entry once per line with the flag on and no project context", async () => {
		mocks.markPlanned.mockImplementation(flagOn());

		await generate();

		const { message, projectContext } = agentInput();
		expect(projectLines(message)).toEqual([
			`Features to cover: Checkout, ${PLANNED_WISHLISTS}`,
			`Tech Stack: React, ${PLANNED_KUBERNETES}, Postgres`,
			"- Goals: Ship a mobile checkout.",
			`- Tech Stack: React, ${PLANNED_KUBERNETES}, Postgres`,
			`- Features: Checkout, ${PLANNED_WISHLISTS}`,
			"- Project Types: WEB_APP",
		]);
		for (const line of projectLines(message)) {
			expect(countOf(line, OVERVIEW_PLANNED_MARKER)).toBeLessThanOrEqual(
				1,
			);
		}
		expect(projectContext).toMatchObject({
			techStack: ["React", PLANNED_KUBERNETES, "Postgres"],
			features: ["Checkout", PLANNED_WISHLISTS],
		});
	});

	it("still drop the features when the project has context of its own", async () => {
		mocks.markPlanned.mockImplementation(flagOn());

		await generate({ contexts: [PROJECT_ENTRY], hasRagContexts: true });

		const { message, projectContext } = agentInput();
		expect(projectLines(message)).toEqual([
			`Tech Stack: React, ${PLANNED_KUBERNETES}, Postgres`,
			"- Goals: Ship a mobile checkout.",
			`- Tech Stack: React, ${PLANNED_KUBERNETES}, Postgres`,
			"- Project Types: WEB_APP",
		]);
		expect(message).not.toContain("Wishlists");
		expect(projectContext.features).toEqual([]);
	});

	it("mark the feature-list prompt's features", async () => {
		mocks.markPlanned.mockImplementation(flagOn());

		await generate({ documentType: "USER_STORY" });

		expect(agentInput().message).toContain(
			`Generate 15-30 feature items for Example storefront covering: Checkout, ${PLANNED_WISHLISTS}`,
		);
	});
});

describe("a bound or custom prompt (Fizzy #2188)", () => {
	const PROMPT_BLOCK_FLAG_OFF = [
		"Project Context:",
		"- Name: Example storefront",
		"- Description: An online shop for example goods.",
		"- Goals: Ship a mobile checkout.",
		"- Tech Stack: React, Kubernetes, Postgres",
		"- Features: Checkout, Wishlists",
		"- Project Types: WEB_APP",
	].join("\n");

	it("renders today's project block and summary with the flag off", async () => {
		mocks.getBoundPromptForAgent.mockResolvedValue(STORED_PROMPT);

		await generate();

		const { message, systemPrompt } = agentInput();
		expect(systemPrompt).toContain(PROMPT_BLOCK_FLAG_OFF);
		expect(message).toContain(
			"\nProject: Example storefront\nDescription: An online shop for example goods.\nGoals: Ship a mobile checkout.\nTech Stack: React, Kubernetes, Postgres",
		);
	});

	it.each([
		["bound to the agent", {}],
		["named by the request", { promptId: "prompt-1" }],
	])(
		"renders the marked values when %s, with the flag on",
		async (_label, options) => {
			mocks.getBoundPromptForAgent.mockResolvedValue(STORED_PROMPT);
			mocks.markPlanned.mockImplementation(flagOn());

			await generate(options);

			const { message, systemPrompt } = agentInput();
			expect(systemPrompt).toContain(
				`- Tech Stack: React, ${PLANNED_KUBERNETES}, Postgres`,
			);
			expect(systemPrompt).toContain(
				`- Features: Checkout, ${PLANNED_WISHLISTS}`,
			);
			expect(message).toContain(
				`\nTech Stack: React, ${PLANNED_KUBERNETES}, Postgres`,
			);
		},
	);
});

// -----------------------------------------------------------------------------
// Artifact mode: the echo check and the saved output
// -----------------------------------------------------------------------------

const ARTIFACT = {
	liveRunId: "run-1",
	promptId: "prompt-1",
	promptVersionNumber: 3,
};

/** Thirteen words once normalised, long enough for the echo check. */
const LONG_STACK = [
	"React Native",
	"Kubernetes",
	"Google Cloud Run",
	"Terraform Cloud",
	"Postgres",
	"Redis Streams",
	"Apache Kafka",
];
const LONG_STACK_TEXT = LONG_STACK.join(", ");
/** Two goals; with the flag on the first is To Be. */
const LONG_GOALS = [
	"Launch the mobile checkout for returning customers before the spring sale",
	"Cut abandoned carts by a third across every supported region next year",
].join("\n\n");
/**
 * Thirteen words across the two goals: in the stored goals as one run, in
 * the marked goals only with the marker between them.
 */
const GOALS_ANSWER =
	"Returning customers before the spring sale. Cut abandoned carts by a third across";

function settledBlock(answer: string): SettledDecisionsBlock {
	return {
		block: [
			SETTLED_DECISIONS_OPEN,
			"## Settled decisions",
			"",
			`- "Which stack" — answered: "${answer}"`,
			SETTLED_DECISIONS_CLOSE,
		].join("\n"),
		analysisBlock: "Not used by a generation.",
		carried: {
			responseTexts: [answer],
			findingTitles: ["Which stack"],
			responseKeys: ["k1:0123456789abcdef0123456789abcdef"],
			titleKeys: ["k1:0123456789abcdef0123456789abcdef"],
		},
		itemCount: 1,
	};
}

function generateArtifact() {
	return generateDocumentWithAgent({
		projectId: "project-1",
		documentId: "doc-1",
		documentType: "PROPOSAL",
		prompt: "",
		contexts: [PROJECT_ENTRY],
		userId: "user-1",
		organizationId: SESSION_ORG,
		aiToken: "token-1",
		hasRagContexts: true,
		artifact: ARTIFACT,
	});
}

/** The texts the echo guard may let Main repeat, from its one build. */
function allowlist(): readonly string[] {
	const calls = vi.mocked(buildEchoGuard).mock.calls;
	expect(calls.length).toBeGreaterThan(0);
	return calls[0][0].sourceContext as readonly string[];
}

async function failureOf(work: Promise<unknown>): Promise<unknown> {
	try {
		await work;
	} catch (error) {
		return error;
	}
	throw new Error("expected the run to fail");
}

describe("the echo check's allowlist (Fizzy #2188)", () => {
	it("is today's with the flag off", async () => {
		mocks.buildSettledDecisionsBlock.mockResolvedValue(
			settledBlock(LONG_STACK_TEXT),
		);

		await generateArtifact();

		expect(allowlist()).toEqual([
			PROJECT_ENTRY,
			"Example storefront",
			"An online shop for example goods.",
			"Ship a mobile checkout.",
			"React, Kubernetes, Postgres",
			"WEB_APP",
		]);
	});

	it("holds the stored values in today's order, then the marked ones, with the flag on", async () => {
		mocks.markPlanned.mockImplementation(flagOn({ goals: true }));
		mocks.buildSettledDecisionsBlock.mockResolvedValue(
			settledBlock(LONG_STACK_TEXT),
		);

		await generateArtifact();

		expect(allowlist()).toEqual([
			PROJECT_ENTRY,
			"Example storefront",
			"An online shop for example goods.",
			"Ship a mobile checkout.",
			"React, Kubernetes, Postgres",
			"WEB_APP",
			planned("Ship a mobile checkout."),
			`React, ${PLANNED_KUBERNETES}, Postgres`,
		]);
	});

	it("lets Main repeat the unmarked tech stack an answer also holds", async () => {
		mocks.projectFindUnique.mockResolvedValue({
			...PROJECT_ROW,
			techStack: LONG_STACK,
		});
		mocks.markPlanned.mockImplementation(flagOn());
		mocks.buildSettledDecisionsBlock.mockResolvedValue(
			settledBlock(LONG_STACK_TEXT),
		);
		const document = `## Stack\n\nThe platform runs on ${LONG_STACK_TEXT}.\n`;
		agentStreams(document);

		const result = await generateArtifact();

		expect(result.content).toBe(document);
	});

	it("lets Main repeat the unmarked goals an answer also holds", async () => {
		mocks.projectFindUnique.mockResolvedValue({
			...PROJECT_ROW,
			goals: LONG_GOALS,
		});
		mocks.markPlanned.mockImplementation(flagOn({ goals: true }));
		mocks.buildSettledDecisionsBlock.mockResolvedValue(
			settledBlock(GOALS_ANSWER),
		);
		const document = `## Goals\n\n${GOALS_ANSWER} every supported region.\n`;
		agentStreams(document);

		const result = await generateArtifact();

		expect(result.content).toBe(document);
	});

	// Main is stripped of the marker before the check, so this pins the
	// saved text; the exact allowlist above pins the marked entries.
	it("saves a Main that repeats the marked tech stack without the marker, and does not refuse it", async () => {
		mocks.projectFindUnique.mockResolvedValue({
			...PROJECT_ROW,
			techStack: LONG_STACK,
		});
		mocks.markPlanned.mockImplementation(flagOn());
		const markedStack = LONG_STACK.map((entry) =>
			entry === "Kubernetes" ? planned(entry) : entry,
		).join(", ");
		mocks.buildSettledDecisionsBlock.mockResolvedValue(
			settledBlock(markedStack),
		);
		agentStreams(`## Stack\n\nThe platform runs on ${markedStack}.\n`);

		const result = await generateArtifact();

		expect(result.content).toBe(
			`## Stack\n\nThe platform runs on ${LONG_STACK_TEXT}.\n`,
		);
	});

	it("still refuses wording only the answer holds", async () => {
		mocks.markPlanned.mockImplementation(flagOn({ goals: true }));
		const answer =
			"Handheld scanners stay with the client and are never part of the fixed fee for either phase";
		mocks.buildSettledDecisionsBlock.mockResolvedValue(
			settledBlock(answer),
		);
		agentStreams(`## Scope\n\n${answer}.\n`);

		const failure = await failureOf(generateArtifact());

		expect(failure).toBeInstanceOf(ApplicationFailure);
		expect((failure as ApplicationFailure).type).toBe(RESPONSE_ECHOED);
	});
});

describe("saved output never carries the marker (Fizzy #2188)", () => {
	const REPLY = `## Stack\n\nThe platform adds ${PLANNED_KUBERNETES} next year.\n`;
	const SAVED = "## Stack\n\nThe platform adds Kubernetes next year.\n";

	it("strips a copied marker from the generated document", async () => {
		mocks.markPlanned.mockImplementation(flagOn());
		agentStreams(REPLY);

		const result = await generate();

		expect(result.content).toBe(SAVED);
	});

	it("strips it from the live preview of an artifact run", async () => {
		mocks.markPlanned.mockImplementation(flagOn());
		agentStreams(REPLY);

		const result = await generateArtifact();

		expect(result.content).toBe(SAVED);
		expect(mocks.writeLiveSections).toHaveBeenCalled();
		for (const [write] of mocks.writeLiveSections.mock.calls) {
			expect(write.content).not.toContain(OVERVIEW_PLANNED_MARKER);
		}
	});

	it("strips it at the document save", async () => {
		mocks.projectDocument.findUnique.mockResolvedValue({
			status: "GENERATING",
			content: "",
			version: 1,
		});

		await saveProjectDocument("doc-1", REPLY, "user-1");

		expect(mocks.projectDocument.update).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ content: SAVED }),
			}),
		);
	});

	it("leaves a document without the marker unchanged", async () => {
		agentStreams("## Overview\n\nKubernetes (planned) is a word here.\n");

		const result = await generate();

		expect(result.content).toBe(
			"## Overview\n\nKubernetes (planned) is a word here.\n",
		);
	});
});
