import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const heartbeat = vi.hoisted(() => vi.fn());
const streamText = vi.hoisted(() => vi.fn());
const getAIModelWithMetadata = vi.hoisted(() => vi.fn());
const computeMaxOutputTokenBudget = vi.hoisted(() =>
	vi.fn((..._args: unknown[]): number | undefined => undefined),
);

vi.mock("@temporalio/activity", async (importOriginal) => ({
	ApplicationFailure: (
		await importOriginal<typeof import("@temporalio/activity")>()
	).ApplicationFailure,
	heartbeat,
	Context: {
		current: () => {
			throw new Error("outside an activity");
		},
	},
}));
vi.mock("@repo/ai", () => ({ getAIModelWithMetadata }));
vi.mock("@repo/ai/lib/output-token-budget", () => ({
	computeMaxOutputTokenBudget,
}));
vi.mock("@repo/ai/lib/find-usage-limit-error", () => ({
	findAiUsageLimitError: () => undefined,
}));
vi.mock("@repo/logs", () => ({ logger: { error: vi.fn() } }));
vi.mock("ai", () => ({ streamText }));

import {
	generatePrototypeHtml,
	generatePrototypeSpec,
} from "../frame-generation";

const CALL = {
	userId: "user-1",
	organizationId: "org-a",
	projectId: "project-1",
	systemPrompt: "system",
	userPrompt: "user",
	promptVersionId: "version-1",
};

function waitingBeats(): number {
	return heartbeat.mock.calls.filter(
		([details]) => details?.phase === "prototype.html.waiting",
	).length;
}

describe("generatePrototypeHtml", () => {
	let releaseFirstToken: () => void = () => {};

	beforeEach(() => {
		vi.useFakeTimers();
		heartbeat.mockReset();
		getAIModelWithMetadata.mockResolvedValue({ model: {}, metadata: {} });
		const firstToken = new Promise<void>((resolve) => {
			releaseFirstToken = resolve;
		});
		streamText.mockReturnValue({
			textStream: (async function* () {
				await firstToken;
				yield "```html\n<html>ok</html>\n```";
			})(),
			finishReason: Promise.resolve("stop"),
		});
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("keeps heartbeating while the model sends nothing, and stops once it is done", async () => {
		const pending = generatePrototypeHtml(CALL);

		await vi.advanceTimersByTimeAsync(61_000);
		expect(waitingBeats()).toBe(4);

		releaseFirstToken();
		await expect(pending).resolves.toEqual({
			text: "<html>ok</html>",
			truncated: false,
		});

		await vi.advanceTimersByTimeAsync(60_000);
		expect(waitingBeats()).toBe(4);
	});

	it("tags the call as the prototype feature with the run's project and prompt version", async () => {
		releaseFirstToken();
		await generatePrototypeHtml(CALL);
		expect(getAIModelWithMetadata).toHaveBeenCalledWith(
			{ taskType: "COMPLEX" },
			{
				userId: "user-1",
				organizationId: "org-a",
				featureKey: "prototype",
				projectId: "project-1",
				promptVersionId: "version-1",
			},
		);
	});
});

describe("strict prototype completions", () => {
	function streamOf(input: {
		chunks: string[];
		finishReason?: Promise<string>;
		reportError?: unknown;
		throwAfter?: Error;
	}) {
		streamText.mockImplementation(
			(options: { onError: (event: { error: unknown }) => void }) => ({
				textStream: (async function* () {
					for (const chunk of input.chunks) {
						yield chunk;
					}
					if (input.reportError) {
						options.onError({ error: input.reportError });
					}
					if (input.throwAfter) {
						throw input.throwAfter;
					}
				})(),
				finishReason: input.finishReason ?? Promise.resolve("stop"),
			}),
		);
	}

	beforeEach(() => {
		getAIModelWithMetadata.mockResolvedValue({ model: {}, metadata: {} });
	});

	it("reports a reply cut off at the output limit instead of passing it as whole", async () => {
		streamOf({
			chunks: ["<html><body>"],
			finishReason: Promise.resolve("length"),
		});
		await expect(generatePrototypeHtml(CALL)).resolves.toEqual({
			text: "<html><body>",
			truncated: true,
		});
	});

	it("fails non-retryably when the stream reported an error, even with partial text", async () => {
		streamOf({
			chunks: ["<html>"],
			reportError: new Error("provider 500"),
			finishReason: Promise.reject(new Error("no finish")),
		});
		await expect(generatePrototypeHtml(CALL)).rejects.toMatchObject({
			type: "PrototypeGenerationFailedError",
			nonRetryable: true,
		});
	});

	it("fails non-retryably when the provider finishes with an error", async () => {
		streamOf({ chunks: ["plan"], finishReason: Promise.resolve("error") });
		await expect(generatePrototypeSpec(CALL)).rejects.toMatchObject({
			type: "PrototypeGenerationFailedError",
		});
	});

	it("fails non-retryably when the stream throws, as an abort does", async () => {
		streamOf({
			chunks: [],
			throwAfter: new Error("The operation was aborted"),
		});
		await expect(generatePrototypeHtml(CALL)).rejects.toMatchObject({
			type: "PrototypeGenerationFailedError",
			nonRetryable: true,
		});
	});

	it("fails as empty, not as a page to repair, when nothing came back", async () => {
		streamOf({ chunks: ["  ", "\n"] });
		await expect(generatePrototypeHtml(CALL)).rejects.toMatchObject({
			type: "PrototypeGenerationEmptyError",
			nonRetryable: true,
		});
	});
});

describe("the prototype page call's output budget", () => {
	beforeEach(() => {
		streamText.mockReset();
		computeMaxOutputTokenBudget.mockClear();
		getAIModelWithMetadata.mockResolvedValue({
			model: {},
			metadata: {
				provider: "VERCEL_GATEWAY",
				modelString: "anthropic/claude-sonnet-5.5",
			},
		});
		streamText.mockReturnValue({
			textStream: (async function* () {
				yield "<html>ok</html>";
			})(),
			finishReason: Promise.resolve("stop"),
		});
	});

	it("turns thinking off and raises the ceiling for the page", async () => {
		await generatePrototypeHtml(CALL);

		expect(streamText).toHaveBeenCalledWith(
			expect.objectContaining({
				providerOptions: {
					anthropic: { thinking: { type: "disabled" } },
				},
			}),
		);
		expect(computeMaxOutputTokenBudget).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ ceilingTokens: 48_000 }),
		);
	});

	it("leaves the plan call on the provider defaults", async () => {
		await generatePrototypeSpec(CALL);

		expect(streamText.mock.calls[0]?.[0]).not.toHaveProperty(
			"providerOptions",
		);
		expect(
			computeMaxOutputTokenBudget.mock.calls[0]?.[1],
		).not.toHaveProperty("ceilingTokens");
	});
});
