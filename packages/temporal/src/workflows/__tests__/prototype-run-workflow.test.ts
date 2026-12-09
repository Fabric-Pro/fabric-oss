/**
 * `prototypeRunWorkflow` with its activities stubbed (Fizzy #2611): the happy
 * path, one repair after failed checks, a failed repair, and a usage-limit
 * refusal that must neither retry nor save. Same harness as the other light
 * workflow tests: `proxyActivities` returns plain `vi.fn()` stubs.
 */

import {
	ApplicationFailure,
	ChildWorkflowFailure,
	RetryState,
} from "@temporalio/common";
import { beforeEach, describe, expect, it, vi } from "vitest";

const activityStubs = vi.hoisted(() => ({
	beginPrototypeRun: vi.fn(),
	resolvePrototypeStyle: vi.fn(),
	assemblePrototypeContext: vi.fn(),
	draftPrototypeSpec: vi.fn(),
	generatePrototype: vi.fn(),
	savePrototypeFrame: vi.fn(),
	finalizePrototypeRun: vi.fn(),
	cancelPrototypeRun: vi.fn(),
	preparePrototypeDesignDocument: vi.fn(),
	issueGenerationToken: vi.fn(),
	updateProjectDocumentStatus: vi.fn(),
}));
const executeChild = vi.hoisted(() => vi.fn());

class FakeCancelledFailure extends Error {
	constructor() {
		super("cancelled");
		this.name = "CancelledFailure";
	}
}

const proxyActivities = vi.hoisted(() => vi.fn());
const nonCancellableCalls = vi.hoisted(() => ({ count: 0 }));

vi.mock("../document-generation-child", () => ({
	documentGenerationChildWorkflow: "documentGenerationChildWorkflow",
}));

vi.mock("@temporalio/workflow", () => ({
	proxyActivities: proxyActivities.mockImplementation(() => activityStubs),
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
	isCancellation: (error: unknown) => error instanceof FakeCancelledFailure,
	executeChild,
	ApplicationFailure,
	ChildWorkflowFailure,
	patched: () => true,
	workflowInfo: () => ({ workflowId: "prototype-run-run-1" }),
	CancellationScope: {
		nonCancellable: (fn: () => Promise<unknown>) => {
			nonCancellableCalls.count += 1;
			return fn();
		},
	},
}));

import { prototypeRunWorkflow } from "../prototype-run-workflow";

const STYLE = {
	source: "fabric-kit",
	reason: "The project is built on the Fabric UI kit",
	tokens: null,
	defaultedFields: [],
	designDocumentNeeded: false,
};

const NEEDS_DOCUMENT = {
	source: "default",
	reason: "Design document not generated yet",
	tokens: {},
	defaultedFields: [],
	designDocumentNeeded: true,
};

function primeHappyPath(): void {
	activityStubs.beginPrototypeRun.mockResolvedValue(true);
	activityStubs.resolvePrototypeStyle.mockResolvedValue(STYLE);
	activityStubs.assemblePrototypeContext.mockResolvedValue("<context>");
	activityStubs.draftPrototypeSpec.mockResolvedValue("two screens");
	activityStubs.generatePrototype.mockResolvedValue({
		html: "<html>ok</html>",
		problems: [],
	});
	activityStubs.savePrototypeFrame.mockResolvedValue({ frameId: "frame-1" });
	activityStubs.finalizePrototypeRun.mockResolvedValue(true);
}

function llmProxyOptions() {
	const call = proxyActivities.mock.calls.find(
		([options]) => options?.retry?.maximumAttempts === 1,
	);
	return call?.[0];
}

describe("prototypeRunWorkflow", () => {
	beforeEach(() => {
		for (const stub of Object.values(activityStubs)) {
			stub.mockReset();
		}
		primeHappyPath();
	});

	it("generates, saves and finalizes a run that passes its checks", async () => {
		const outcome = await prototypeRunWorkflow({ runId: "run-1" });

		expect(outcome).toEqual({ status: "SUCCEEDED", frameId: "frame-1" });
		expect(activityStubs.generatePrototype).toHaveBeenCalledTimes(1);
		expect(activityStubs.generatePrototype).toHaveBeenCalledWith({
			runId: "run-1",
			context: "<context>",
			spec: "two screens",
			style: STYLE,
		});
		expect(activityStubs.savePrototypeFrame).toHaveBeenCalledWith({
			runId: "run-1",
			html: "<html>ok</html>",
			style: STYLE,
		});
		expect(activityStubs.finalizePrototypeRun).toHaveBeenCalledWith({
			runId: "run-1",
			status: "SUCCEEDED",
		});
	});

	it("passes nothing but the run id to every activity", async () => {
		await prototypeRunWorkflow({ runId: "run-1" });
		for (const stub of [
			activityStubs.beginPrototypeRun,
			activityStubs.resolvePrototypeStyle,
			activityStubs.assemblePrototypeContext,
		]) {
			expect(stub).toHaveBeenCalledWith({ runId: "run-1" });
		}
	});

	it("repairs once when the first page fails its checks", async () => {
		activityStubs.generatePrototype
			.mockResolvedValueOnce({
				html: "<html>bad</html>",
				problems: ["Remove every password input."],
			})
			.mockResolvedValueOnce({
				html: "<html>fixed</html>",
				problems: [],
			});

		const outcome = await prototypeRunWorkflow({ runId: "run-1" });

		expect(outcome).toEqual({ status: "SUCCEEDED", frameId: "frame-1" });
		expect(activityStubs.generatePrototype).toHaveBeenCalledTimes(2);
		expect(activityStubs.generatePrototype).toHaveBeenLastCalledWith({
			runId: "run-1",
			context: "<context>",
			spec: "two screens",
			style: STYLE,
			repair: {
				problems: ["Remove every password input."],
				previousHtml: "<html>bad</html>",
			},
		});
		expect(activityStubs.savePrototypeFrame).toHaveBeenCalledWith(
			expect.objectContaining({ html: "<html>fixed</html>" }),
		);
	});

	it("fails the run without saving when the repair fails its checks too", async () => {
		activityStubs.generatePrototype.mockResolvedValue({
			html: "<html>bad</html>",
			problems: ["The page is empty."],
		});

		const outcome = await prototypeRunWorkflow({ runId: "run-1" });

		expect(outcome.status).toBe("FAILED");
		expect(activityStubs.generatePrototype).toHaveBeenCalledTimes(2);
		expect(activityStubs.savePrototypeFrame).not.toHaveBeenCalled();
		expect(activityStubs.finalizePrototypeRun).toHaveBeenCalledWith({
			runId: "run-1",
			status: "FAILED",
			error: expect.stringMatching(/did not pass the page checks/),
		});
	});

	it("does not retry a usage-limit refusal and stores the authored message", async () => {
		const options = llmProxyOptions();
		expect(options).toMatchObject({
			startToCloseTimeout: "10 minutes",
			heartbeatTimeout: "60 seconds",
		});
		expect(options.retry.nonRetryableErrorTypes).toContain(
			"AiUsageLimitExceededError",
		);

		const refusal = new Error("limit hit: provider detail");
		refusal.name = "AiUsageLimitExceededError";
		activityStubs.generatePrototype.mockRejectedValue(refusal);

		const outcome = await prototypeRunWorkflow({ runId: "run-1" });

		expect(activityStubs.generatePrototype).toHaveBeenCalledTimes(1);
		expect(activityStubs.savePrototypeFrame).not.toHaveBeenCalled();
		expect(activityStubs.finalizePrototypeRun).toHaveBeenCalledWith({
			runId: "run-1",
			status: "FAILED",
			error: "Your organization's AI usage limit is reached. Generate again once it resets.",
		});
		expect(outcome).toEqual({
			status: "FAILED",
			message:
				"Your organization's AI usage limit is reached. Generate again once it resets.",
		});
	});

	it("skips the repair and says the model returned nothing for an empty page", async () => {
		activityStubs.generatePrototype.mockRejectedValue(
			Object.assign(new Error("The model returned an empty page"), {
				type: "PrototypeGenerationEmptyError",
			}),
		);

		const outcome = await prototypeRunWorkflow({ runId: "run-1" });

		expect(activityStubs.generatePrototype).toHaveBeenCalledTimes(1);
		expect(activityStubs.savePrototypeFrame).not.toHaveBeenCalled();
		expect(outcome).toEqual({
			status: "FAILED",
			message: "The AI model returned nothing; try again.",
		});
	});

	it("stores a neutral message, never the raw text, for an unknown failure", async () => {
		activityStubs.draftPrototypeSpec.mockRejectedValue(
			new Error("connect ECONNREFUSED internal-host:5432"),
		);

		const outcome = await prototypeRunWorkflow({ runId: "run-1" });

		expect(outcome.status).toBe("FAILED");
		const [{ error }] = activityStubs.finalizePrototypeRun.mock.calls[0];
		expect(error).not.toContain("ECONNREFUSED");
		expect(error).toMatch(/recorded in the run log/);
	});

	it("maps a lost placement to its authored message", async () => {
		const refusal = Object.assign(new Error("not_editable"), {
			type: "PROTOTYPE_NOT_PLACEABLE",
		});
		activityStubs.resolvePrototypeStyle.mockRejectedValue(refusal);

		await prototypeRunWorkflow({ runId: "run-1" });

		expect(activityStubs.finalizePrototypeRun).toHaveBeenCalledWith({
			runId: "run-1",
			status: "FAILED",
			error: "You can no longer add pages to this project.",
		});
		expect(activityStubs.draftPrototypeSpec).not.toHaveBeenCalled();
	});

	it("spends nothing when the run was cancelled before it started", async () => {
		activityStubs.beginPrototypeRun.mockResolvedValue(false);

		expect(await prototypeRunWorkflow({ runId: "run-1" })).toEqual({
			status: "CANCELLED",
		});
		expect(activityStubs.resolvePrototypeStyle).not.toHaveBeenCalled();
		expect(activityStubs.finalizePrototypeRun).not.toHaveBeenCalled();
	});

	it("stops without finalizing when an activity finds the run cancelled", async () => {
		activityStubs.generatePrototype.mockResolvedValue(null);

		expect(await prototypeRunWorkflow({ runId: "run-1" })).toEqual({
			status: "CANCELLED",
		});
		expect(activityStubs.savePrototypeFrame).not.toHaveBeenCalled();
		expect(activityStubs.finalizePrototypeRun).not.toHaveBeenCalled();
	});

	it("lands CANCELLED outside the cancelled scope, then rethrows instead of recording a failure", async () => {
		activityStubs.generatePrototype.mockRejectedValue(
			new FakeCancelledFailure(),
		);
		nonCancellableCalls.count = 0;

		await expect(prototypeRunWorkflow({ runId: "run-1" })).rejects.toThrow(
			"cancelled",
		);
		expect(activityStubs.cancelPrototypeRun).toHaveBeenCalledWith({
			runId: "run-1",
		});
		expect(nonCancellableCalls.count).toBe(1);
		expect(activityStubs.finalizePrototypeRun).not.toHaveBeenCalled();
	});

	it("gives the save step a longer timeout than the other bookends", () => {
		const timeouts = proxyActivities.mock.calls.map(
			([options]) => options.startToCloseTimeout,
		);
		expect(timeouts).toEqual([
			"10 minutes",
			"1 minute",
			"3 minutes",
			"1 minute",
		]);
	});

	it("runs a new version that edits a page through the same steps, never generating a design document", async () => {
		executeChild.mockReset();
		const KEPT = {
			source: "design-system",
			reason: "Kept from the current version of the page",
			tokens: {},
			defaultedFields: [],
			designDocumentNeeded: false,
		};
		activityStubs.resolvePrototypeStyle.mockResolvedValue(KEPT);
		activityStubs.draftPrototypeSpec.mockResolvedValue("keep the page");
		activityStubs.savePrototypeFrame.mockResolvedValue({
			frameId: "frame-base",
		});

		const outcome = await prototypeRunWorkflow({ runId: "run-1" });

		expect(outcome).toEqual({ status: "SUCCEEDED", frameId: "frame-base" });
		expect(activityStubs.resolvePrototypeStyle).toHaveBeenCalledTimes(1);
		expect(
			activityStubs.preparePrototypeDesignDocument,
		).not.toHaveBeenCalled();
		expect(executeChild).not.toHaveBeenCalled();
		expect(activityStubs.generatePrototype).toHaveBeenCalledWith({
			runId: "run-1",
			context: "<context>",
			spec: "keep the page",
			style: KEPT,
		});
		expect(activityStubs.savePrototypeFrame).toHaveBeenCalledWith({
			runId: "run-1",
			html: "<html>ok</html>",
			style: KEPT,
		});
	});

	describe("design document chain", () => {
		const DESIGN_SYSTEM_STYLE = {
			source: "design-system",
			reason: "Style taken from the project's design system document",
			tokens: {},
			defaultedFields: [],
			designDocumentNeeded: false,
		};

		beforeEach(() => {
			executeChild.mockReset();
			activityStubs.resolvePrototypeStyle.mockResolvedValueOnce(
				NEEDS_DOCUMENT,
			);
			activityStubs.preparePrototypeDesignDocument.mockResolvedValue({
				documentId: "doc-1",
				projectId: "project-1",
				userId: "user-1",
				organizationId: "org-a",
			});
			activityStubs.issueGenerationToken.mockResolvedValue({
				aiToken: "token",
			});
			activityStubs.updateProjectDocumentStatus.mockResolvedValue({});
			executeChild.mockResolvedValue({
				success: true,
				documentId: "doc-1",
				metrics: {},
			});
		});

		it("generates the document as a child, marks it COMPLETE and builds the page in the design system's style", async () => {
			activityStubs.resolvePrototypeStyle.mockResolvedValueOnce(
				DESIGN_SYSTEM_STYLE,
			);

			const outcome = await prototypeRunWorkflow({ runId: "run-1" });

			expect(outcome).toEqual({
				status: "SUCCEEDED",
				frameId: "frame-1",
			});
			expect(
				activityStubs.preparePrototypeDesignDocument,
			).toHaveBeenCalledWith({
				runId: "run-1",
				workflowId: "prototype-run-run-1",
			});
			expect(executeChild).toHaveBeenCalledWith(
				"documentGenerationChildWorkflow",
				{
					workflowId: "prototype-run-run-1-design-doc",
					taskQueue: "project-documents",
					workflowExecutionTimeout: 20 * 60_000,
					args: [
						{
							projectId: "project-1",
							documentId: "doc-1",
							documentType: "DESIGN_SYSTEM",
							userId: "user-1",
							organizationId: "org-a",
							aiToken: "token",
						},
					],
				},
			);
			expect(
				activityStubs.updateProjectDocumentStatus,
			).toHaveBeenCalledWith({
				documentId: "doc-1",
				status: "COMPLETE",
				progress: 100,
			});
			expect(
				activityStubs.resolvePrototypeStyle,
			).toHaveBeenLastCalledWith({
				runId: "run-1",
			});
			expect(activityStubs.generatePrototype).toHaveBeenCalledWith(
				expect.objectContaining({ style: DESIGN_SYSTEM_STYLE }),
			);
		});

		it("uses the default style when the generated document is still not usable, without chaining again", async () => {
			const unusable = {
				...NEEDS_DOCUMENT,
				reason: "The design system document has no concrete primary colour and font family yet",
			};
			activityStubs.resolvePrototypeStyle.mockResolvedValueOnce(unusable);

			const outcome = await prototypeRunWorkflow({ runId: "run-1" });

			expect(outcome.status).toBe("SUCCEEDED");
			expect(executeChild).toHaveBeenCalledTimes(1);
			expect(activityStubs.resolvePrototypeStyle).toHaveBeenCalledTimes(
				2,
			);
			expect(activityStubs.generatePrototype).toHaveBeenCalledWith(
				expect.objectContaining({ style: unusable }),
			);
		});

		it("marks the document FAILED and carries on in the default style when the child fails", async () => {
			executeChild.mockRejectedValue(new Error("child failed"));
			const fallback = {
				...NEEDS_DOCUMENT,
				reason: "The design document could not be generated, so the default style is used",
				designDocumentNeeded: false,
			};
			activityStubs.resolvePrototypeStyle.mockResolvedValueOnce(fallback);

			const outcome = await prototypeRunWorkflow({ runId: "run-1" });

			expect(outcome).toEqual({
				status: "SUCCEEDED",
				frameId: "frame-1",
			});
			expect(
				activityStubs.updateProjectDocumentStatus,
			).toHaveBeenCalledWith(
				expect.objectContaining({
					documentId: "doc-1",
					status: "FAILED",
				}),
			);
			expect(
				activityStubs.resolvePrototypeStyle,
			).toHaveBeenLastCalledWith({
				runId: "run-1",
				designDocumentFailed: true,
			});
			expect(activityStubs.generatePrototype).toHaveBeenCalledWith(
				expect.objectContaining({ style: fallback }),
			);
		});

		it("hands the child the token the API minted, without minting one on the worker", async () => {
			activityStubs.resolvePrototypeStyle.mockResolvedValueOnce(
				DESIGN_SYSTEM_STYLE,
			);

			await prototypeRunWorkflow({
				runId: "run-1",
				designDocumentAiToken: "api-token",
			});

			expect(activityStubs.issueGenerationToken).not.toHaveBeenCalled();
			expect(executeChild).toHaveBeenCalledWith(
				"documentGenerationChildWorkflow",
				expect.objectContaining({
					args: [expect.objectContaining({ aiToken: "api-token" })],
				}),
			);
		});

		it("keeps the cause the child recorded on the document when the child fails on its own", async () => {
			executeChild.mockRejectedValue(
				new ChildWorkflowFailure(
					"default",
					{
						workflowId: "prototype-run-run-1-design-doc",
						runId: "r",
					},
					"documentGenerationChildWorkflow",
					RetryState.NON_RETRYABLE_FAILURE,
					ApplicationFailure.nonRetryable(
						"No AI provider configured.",
						"DOCUMENT_GENERATION_CHILD_FAILED",
					),
				),
			);
			activityStubs.resolvePrototypeStyle.mockResolvedValueOnce({
				...NEEDS_DOCUMENT,
				designDocumentNeeded: false,
			});

			const outcome = await prototypeRunWorkflow({ runId: "run-1" });

			expect(outcome.status).toBe("SUCCEEDED");
			expect(
				activityStubs.updateProjectDocumentStatus,
			).not.toHaveBeenCalledWith(
				expect.objectContaining({ status: "FAILED" }),
			);
			expect(
				activityStubs.resolvePrototypeStyle,
			).toHaveBeenLastCalledWith({
				runId: "run-1",
				designDocumentFailed: true,
			});
		});

		it("still ends the run when the requester lost the project", async () => {
			activityStubs.preparePrototypeDesignDocument.mockRejectedValue(
				Object.assign(new Error("not_editable"), {
					type: "PROTOTYPE_NOT_PLACEABLE",
				}),
			);

			const outcome = await prototypeRunWorkflow({ runId: "run-1" });

			expect(outcome).toEqual({
				status: "FAILED",
				message: "You can no longer add pages to this project.",
			});
			expect(executeChild).not.toHaveBeenCalled();
			expect(activityStubs.generatePrototype).not.toHaveBeenCalled();
		});

		it("never chains for a Fabric kit project", async () => {
			activityStubs.resolvePrototypeStyle.mockReset();
			activityStubs.resolvePrototypeStyle.mockResolvedValue(STYLE);

			await prototypeRunWorkflow({ runId: "run-1" });

			expect(
				activityStubs.preparePrototypeDesignDocument,
			).not.toHaveBeenCalled();
			expect(executeChild).not.toHaveBeenCalled();
			expect(activityStubs.resolvePrototypeStyle).toHaveBeenCalledTimes(
				1,
			);
		});
	});
});
