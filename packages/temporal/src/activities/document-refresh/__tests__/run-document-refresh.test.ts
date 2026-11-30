/**
 * One document's refresh cycle.
 *
 * The engine underneath is the same one behind the editor's "Update using
 * context" button — and that button is a PROPOSAL: a human reads the diff before
 * anything is saved. Every safety property it has is "a person looks at the
 * diff". This activity deletes the person, so the suite is organized around what
 * replaced them:
 *
 *   - it PROPOSES by default, and only writes when `autoApply` was opted into;
 *   - a quiet fortnight leaves no version behind (the no-op gate);
 *   - the model's own ambiguity flag, and a rewrite that would delete most of the
 *     document, are REFUSED rather than applied;
 *   - a human who saved during generation wins (compare-and-set);
 *   - the kill switch is re-read immediately before the write;
 *   - a retrieval OUTAGE fails loudly instead of being recorded as "nothing
 *     changed" — which would advance the cadence clock and silence the document
 *     for a fortnight;
 *   - a committed version is attributed to the agent, not to a person.
 *
 * Both tenant contexts are exercised: a refresh resolves an AI provider and logs
 * usage against the actor, so getting the tenant wrong bills the wrong party.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

// Partial mock: the activity imports the real ApplicationFailure for the
// non-retryable truncation throw, so only heartbeat is stubbed.
vi.mock("@temporalio/activity", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@temporalio/activity")>();
	return { ...actual, heartbeat: vi.fn() };
});

const {
	getDocumentMock,
	updateDocumentMock,
	markAttemptMock,
	completeCycleMock,
	recordOutcomeMock,
	storeProposalMock,
	getSettingsMock,
	notifyMock,
	fetchSourcesMock,
	runContextUpdateMock,
	sideEffectsMock,
	flagMock,
	generateTextMock,
	getModelMock,
	proposalClientMock,
	turnOffAutoApplyMock,
} = vi.hoisted(() => ({
	getDocumentMock: vi.fn(),
	updateDocumentMock: vi.fn(),
	markAttemptMock: vi.fn(),
	completeCycleMock: vi.fn(),
	recordOutcomeMock: vi.fn(),
	storeProposalMock: vi.fn(),
	getSettingsMock: vi.fn(),
	notifyMock: vi.fn(),
	fetchSourcesMock: vi.fn(),
	runContextUpdateMock: vi.fn(),
	sideEffectsMock: vi.fn(),
	flagMock: vi.fn(),
	generateTextMock: vi.fn(),
	getModelMock: vi.fn(),
	proposalClientMock: vi.fn(),
	turnOffAutoApplyMock: vi.fn(),
}));

vi.mock("@repo/database", async () => {
	const actual =
		await vi.importActual<typeof import("@repo/database")>(
			"@repo/database",
		);
	return {
		...actual,
		getDocumentById: getDocumentMock,
		updateDocument: updateDocumentMock,
		markRefreshAttempt: markAttemptMock,
		completeRefreshCycle: completeCycleMock,
		recordRefreshOutcome: recordOutcomeMock,
		storeRefreshProposal: storeProposalMock,
		getAutoRefreshSettings: getSettingsMock,
		createDocumentRefreshNotifications: notifyMock,
		isFeatureEnabled: flagMock,
		// The sweep gate reads fail-closed through this one. Same resolver
		// here, so a suite that stubs the flag on still exercises the sweep;
		// the degraded-read case is covered separately.
		isKillSwitchArmed: flagMock,
		isProposalClientDocument: proposalClientMock,
		turnOffRefreshAutoApply: turnOffAutoApplyMock,
	};
});

vi.mock("../../../lib/update-with-context-core", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("../../../lib/update-with-context-core")
		>();
	return {
		// Real ContextUpdateTruncatedError so the activity's instanceof check
		// matches what the (mocked) runContextUpdate rejects with.
		ContextUpdateTruncatedError: actual.ContextUpdateTruncatedError,
		fetchProjectContextSources: fetchSourcesMock,
		runContextUpdate: runContextUpdateMock,
	};
});

// The re-embed dispatch reaches for a real Temporal client otherwise.
vi.mock("../lib/side-effects", () => ({
	applyDocumentRefreshSideEffects: sideEffectsMock,
}));

vi.mock("@repo/logs", () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// The visual-slots cases run the REAL `runContextUpdate`, so the model call
// beneath it is stubbed here. Every other case replaces `runContextUpdate`
// wholesale and never reaches these.
vi.mock("@repo/ai", async (importOriginal) => ({
	...(await importOriginal<typeof import("@repo/ai")>()),
	generateText: generateTextMock,
	getAIModelWithMetadata: getModelMock,
	logModelUsageAsync: vi.fn(),
}));
vi.mock("@repo/ai/lib/function-tag-context", () => ({
	getProjectFunctionTagClause: vi.fn(async () => ""),
}));

import {
	DocumentGenerationInProgressError,
	DocumentVersionConflictError,
} from "@repo/database";
import { contentIdentity } from "@repo/utils/content-identity";
import { AI_REFRESH_AUTHOR_ID } from "@repo/utils/document-version-author";
import {
	type FeatureFlagKey,
	resolveFlag,
} from "@repo/utils/feature-flag-registry";
import { runDocumentRefreshActivity } from "../run-document-refresh";

const DUE = {
	documentId: "doc_1",
	projectId: "proj_1",
	documentTitle: "PRD",
	organizationId: null,
	userId: "user_1",
	triggeredByUserId: "user_1",
	workflowId: "document-refresh-doc_1-1342",
};

/** The same document in an organization tenant. */
const DUE_IN_ORG = {
	...DUE,
	organizationId: "org_1",
	// An org-context row has no personal userId — the actor is the enroller.
	userId: null,
};

const DOCUMENT = {
	id: "doc_1",
	title: "PRD",
	content: "# PRD\n\nOriginal body.",
	version: 3,
	createdAt: new Date("2026-06-01T00:00:00Z"),
	// When the document last absorbed anything. The baseline never moves past
	// this, so a real row always carries it.
	updatedAt: new Date("2026-08-20T00:00:00Z"),
	status: "COMPLETE",
};

/** A document long enough for the shrink guard's ratio to be meaningful. */
const LONG_CONTENT = `# PRD\n\n${"The rollout plan is documented in detail here. ".repeat(
	14,
)}`;

const UPDATE = {
	hasRelevantContext: true,
	updatedDocument: "# PRD\n\nSSO is out of scope.",
	needsHumanResolution: false,
	summary: "Removed SSO from scope per the July 9 standup.",
};

/** Retrieval succeeded and returned one source. */
const SOURCES = {
	contextItems: [{ sourceLabel: "Standup", content: "We cut SSO." }],
	transcriptCount: 1,
	teamsCount: 0,
	slackCount: 0,
	huddleNotesCount: 0,
	retrievalFailed: false,
};

/** Enrolled, and opted in to unattended writes. */
const autoApplyOn = () => {
	getSettingsMock.mockResolvedValue({
		documentId: "doc_1",
		enabled: true,
		autoApply: true,
	});
};

/**
 * The two lower-precedence inputs the registry resolves the flag from. An
 * `undefined` override means "no admin row"; an explicit `false` is an admin
 * turning it off, and beats a truthy env var.
 */
let flagOverride: boolean | undefined;
let flagEnvValue: string | undefined;

beforeEach(() => {
	vi.clearAllMocks();
	flagOverride = undefined;
	// On by env var, no override row — the posture every non-kill-switch test
	// here assumes. `packages/temporal/vitest.config.ts` sets no flag env, so
	// it is supplied here rather than read from the process.
	flagEnvValue = "true";
	// The gate is the registry's `LIVING_DOCS_REFRESH`, read via
	// `isFeatureEnabled` from `@repo/database` (Fizzy #2210). Mocking the
	// retired `@repo/utils/feature-flag` helper here would intercept nothing
	// and leave the kill-switch tests below asserting nothing while passing.
	// The real `resolveFlag` runs, so precedence is the shipped one.
	flagMock.mockImplementation(
		async (key: FeatureFlagKey) =>
			resolveFlag(key, { global: flagOverride }, {
				// Both gates. The sweep requires the rollout as well as its own
				// kill switch, so an environment that only arms the brakes must
				// NOT be able to run it — that combination would rewrite enrolled
				// documents while their owners could not see the control.
				FABRIC_FEATURE_LIVING_DOCS_REFRESH: flagEnvValue,
				FABRIC_FEATURE_LIVING_DOCS_REFRESH_ROLLOUT: flagEnvValue,
			} as NodeJS.ProcessEnv).enabled,
	);
	getDocumentMock.mockResolvedValue(DOCUMENT);
	fetchSourcesMock.mockResolvedValue(SOURCES);
	markAttemptMock.mockResolvedValue(undefined);
	completeCycleMock.mockResolvedValue(undefined);
	recordOutcomeMock.mockResolvedValue(undefined);
	storeProposalMock.mockResolvedValue(undefined);
	notifyMock.mockResolvedValue(undefined);
	sideEffectsMock.mockResolvedValue(undefined);
	updateDocumentMock.mockResolvedValue({ ...DOCUMENT, version: 4 });
	// The DEFAULT posture: enrolled, but proposing rather than writing.
	getSettingsMock.mockResolvedValue({
		documentId: "doc_1",
		enabled: true,
		autoApply: false,
	});
	runContextUpdateMock.mockResolvedValue(UPDATE);
	turnOffAutoApplyMock.mockResolvedValue(undefined);
	proposalClientMock.mockImplementation(
		async (args: { organizationId: string | null; documentType: string }) =>
			args.documentType === "PROPOSAL" && args.organizationId === "org_1",
	);
});

describe("proposal mode (the default)", () => {
	it("stores the candidate and does NOT touch the document", async () => {
		// The contract the interactive button has always had: the model's output is
		// a proposal until a human accepts it. Enrolling a document in auto-refresh
		// does not, on its own, hand the AI write access to it.
		const outcome = await runDocumentRefreshActivity(DUE);

		expect(outcome).toEqual({
			status: "PROPOSED",
			summary: UPDATE.summary,
		});
		expect(updateDocumentMock).not.toHaveBeenCalled();
		expect(storeProposalMock).toHaveBeenCalledWith("doc_1", {
			when: expect.any(Date),
			content: UPDATE.updatedDocument,
			summary: UPDATE.summary,
			// The version the candidate was generated FROM — what lets the accepting
			// human be told the document has moved on under it.
			baselineVersion: 3,
			// And the body it was generated from: the version alone does not
			// name it.
			baselineContentHash: contentIdentity(DOCUMENT.content),
		});
	});

	it("records the identity of the body the model read, not of its own output", async () => {
		// A Proposal run's final save writes its body at the old version, so
		// the accept needs the body's identity to see that save. It must be the
		// body as stored when the model read it: the accept compares it with
		// the stored body, which the proposal's content never is.
		getDocumentMock.mockResolvedValue({
			...DOCUMENT,
			content: "# PRD\n\nThe body as stored when the refresh read it.",
		});

		await runDocumentRefreshActivity(DUE);

		const stored = storeProposalMock.mock.calls[0]?.[1] as {
			baselineContentHash: string;
		};
		expect(stored.baselineContentHash).toBe(
			contentIdentity(
				"# PRD\n\nThe body as stored when the refresh read it.",
			),
		);
		expect(stored.baselineContentHash).not.toBe(
			contentIdentity(UPDATE.updatedDocument),
		);
	});

	it("tells the document's watchers it is a proposal, not an edit", async () => {
		await runDocumentRefreshActivity(DUE);

		expect(notifyMock).toHaveBeenCalledWith(
			expect.objectContaining({
				documentId: "doc_1",
				kind: "proposed",
				summary: UPDATE.summary,
			}),
		);
	});

	it("does not re-embed — nothing was written to embed", async () => {
		await runDocumentRefreshActivity(DUE);

		expect(sideEffectsMock).not.toHaveBeenCalled();
	});

	it("commits instead when the owner opted in to auto-apply", async () => {
		autoApplyOn();

		const outcome = await runDocumentRefreshActivity(DUE);

		expect(outcome).toEqual({
			status: "COMMITTED",
			summary: UPDATE.summary,
		});
		expect(updateDocumentMock).toHaveBeenCalledTimes(1);
		expect(storeProposalMock).not.toHaveBeenCalled();
	});
});

describe("retrieval scope", () => {
	it("asks for slots to be reserved for context the document has never read", async () => {
		// The baseline deliberately stays at the document's creation date, so
		// nothing is ever filtered out for being old. The cost of that is a
		// ranking contest the newest material always loses: the document was
		// written FROM its older sources, so it resembles them far more closely
		// than it resembles anything said since, and a repeating cycle would read
		// only what it already contains and correctly report no changes forever.
		// The quota is what stops that, so the sweep has to ask for it.
		await runDocumentRefreshActivity(DUE);

		expect(fetchSourcesMock).toHaveBeenCalledWith(
			expect.objectContaining({
				baselineDate: DOCUMENT.createdAt,
				unseenSince: DOCUMENT.updatedAt,
			}),
		);
	});

	it("falls back to the creation date when a document has no recorded edit", async () => {
		getDocumentMock.mockResolvedValue({ ...DOCUMENT, updatedAt: null });

		await runDocumentRefreshActivity(DUE);

		expect(fetchSourcesMock).toHaveBeenCalledWith(
			expect.objectContaining({ unseenSince: DOCUMENT.createdAt }),
		);
	});
});

describe("kill switch", () => {
	it("abandons without writing when the feature flag went off mid-generation", async () => {
		// The sweep decided to run this document up to an hour ago and the model call
		// takes minutes. Without a re-read, flipping the flag off would still let
		// every in-flight refresh land.
		autoApplyOn();
		flagEnvValue = "false";

		const outcome = await runDocumentRefreshActivity(DUE);

		expect(outcome).toEqual({ status: "SKIPPED_DISABLED" });
		expect(updateDocumentMock).not.toHaveBeenCalled();
		expect(storeProposalMock).not.toHaveBeenCalled();
		expect(completeCycleMock).not.toHaveBeenCalled();
		expect(notifyMock).not.toHaveBeenCalled();
	});

	it("abandons an in-flight refresh when an ADMIN OVERRIDE lands between the sweep and the write", async () => {
		// The scenario the registry exists for, and the one the env var could
		// never serve: the flag was on when this document was picked up and the
		// admin turns it off — with no redeploy — while the model is still
		// generating. The env var stays "true" throughout, so this can only pass
		// if the pre-write re-read goes through the override row.
		//
		// The flip happens INSIDE the generation call, which is where the real
		// window is: the sweep is up to an hour behind and the model call takes
		// minutes.
		autoApplyOn();
		flagEnvValue = "true";
		runContextUpdateMock.mockImplementation(async () => {
			flagOverride = false;
			return UPDATE;
		});

		const outcome = await runDocumentRefreshActivity(DUE);

		expect(outcome).toEqual({ status: "SKIPPED_DISABLED" });
		expect(updateDocumentMock).not.toHaveBeenCalled();
		expect(storeProposalMock).not.toHaveBeenCalled();
		expect(completeCycleMock).not.toHaveBeenCalled();
		expect(notifyMock).not.toHaveBeenCalled();
		// The generation actually ran — this is an abandon at the write, not a
		// document that was never picked up.
		expect(runContextUpdateMock).toHaveBeenCalledTimes(1);
	});

	it("re-reads the gate from the shared registry, by key", async () => {
		autoApplyOn();

		await runDocumentRefreshActivity(DUE);

		expect(flagMock).toHaveBeenCalledWith("LIVING_DOCS_REFRESH_SWEEP");
	});

	it("abandons without writing when the document was un-enrolled mid-generation", async () => {
		getSettingsMock.mockResolvedValue({
			documentId: "doc_1",
			enabled: false,
			autoApply: true,
		});

		const outcome = await runDocumentRefreshActivity(DUE);

		expect(outcome).toEqual({ status: "SKIPPED_DISABLED" });
		expect(updateDocumentMock).not.toHaveBeenCalled();
		expect(storeProposalMock).not.toHaveBeenCalled();
	});

	it("abandons when the settings row disappeared entirely", async () => {
		getSettingsMock.mockResolvedValue(null);

		const outcome = await runDocumentRefreshActivity(DUE);

		expect(outcome).toEqual({ status: "SKIPPED_DISABLED" });
		expect(updateDocumentMock).not.toHaveBeenCalled();
	});

	it("re-reads the switches AFTER generating, not before", async () => {
		// A check that ran before the model call would leave the whole generation
		// window unguarded — which is the entire window that matters.
		autoApplyOn();

		await runDocumentRefreshActivity(DUE);

		expect(runContextUpdateMock.mock.invocationCallOrder[0]).toBeLessThan(
			getSettingsMock.mock.invocationCallOrder[0],
		);
	});
});

describe("refusals", () => {
	it("refuses the model's own ambiguity flag and writes nothing", async () => {
		// A successful prompt injection — a forged high-precedence "source"
		// contradicting the document — looks exactly like this. The interactive path
		// surfaces it to the person reading the diff; nobody is reading this one.
		autoApplyOn();
		runContextUpdateMock.mockResolvedValue({
			...UPDATE,
			needsHumanResolution: true,
		});

		const outcome = await runDocumentRefreshActivity(DUE);

		expect(outcome).toMatchObject({ status: "REFUSED" });
		expect(updateDocumentMock).not.toHaveBeenCalled();
		expect(storeProposalMock).not.toHaveBeenCalled();
	});

	it("refuses a rewrite that would delete most of a substantial document", async () => {
		// Far more likely to be a truncated generation, a refusal, or a successful
		// injection than a real edit. A human would see it in the diff and reject it.
		autoApplyOn();
		getDocumentMock.mockResolvedValue({
			...DOCUMENT,
			content: LONG_CONTENT,
		});
		runContextUpdateMock.mockResolvedValue({
			...UPDATE,
			updatedDocument: "# PRD\n\nTBD.",
		});

		const outcome = await runDocumentRefreshActivity(DUE);

		expect(outcome).toMatchObject({ status: "REFUSED" });
		expect(updateDocumentMock).not.toHaveBeenCalled();
	});

	it("ADVANCES the cadence clock on a refusal — the cycle did run", async () => {
		// A refusal is a COMPLETED cycle: the model looked and answered, and we threw
		// the answer away. Recording it as a failure would leave the document
		// permanently due and re-generate it, at the owner's expense, every six hours
		// until a human intervened.
		autoApplyOn();
		runContextUpdateMock.mockResolvedValue({
			...UPDATE,
			needsHumanResolution: true,
		});

		await runDocumentRefreshActivity(DUE);

		expect(completeCycleMock).toHaveBeenCalledWith(
			"doc_1",
			expect.objectContaining({ status: "REFUSED" }),
		);
		expect(recordOutcomeMock).not.toHaveBeenCalled();
	});

	it("lets an ordinary large edit through — the guard is a floor, not a bound", async () => {
		// Documents genuinely do get descoped. The guard catches the catastrophic
		// case; it must not block normal editing.
		autoApplyOn();
		getDocumentMock.mockResolvedValue({
			...DOCUMENT,
			content: LONG_CONTENT,
		});
		runContextUpdateMock.mockResolvedValue({
			...UPDATE,
			// Shorter, but still well over half the original.
			updatedDocument: LONG_CONTENT.slice(0, LONG_CONTENT.length - 100),
		});

		const outcome = await runDocumentRefreshActivity(DUE);

		expect(outcome).toMatchObject({ status: "COMMITTED" });
		expect(updateDocumentMock).toHaveBeenCalledTimes(1);
	});

	it("does not apply the shrink guard to a short document", async () => {
		// A 20-character stub legitimately becomes a 10-character stub; the ratio
		// means nothing at that size.
		autoApplyOn();
		runContextUpdateMock.mockResolvedValue({
			...UPDATE,
			updatedDocument: "# PRD",
		});

		const outcome = await runDocumentRefreshActivity(DUE);

		expect(outcome).toMatchObject({ status: "COMMITTED" });
	});
});

describe("retrieval outage", () => {
	it("records FAILED and THROWS — an outage is never 'nothing changed'", async () => {
		// The most expensive bug this feature could have. Retrieval resolves EMPTY
		// when the embedding provider is down — it does not throw — so without the
		// explicit `retrievalFailed` flag an outage is indistinguishable from "this
		// project has no context", gets recorded as NO_CHANGES, ADVANCES the cadence
		// clock, and silences the document for a fortnight. Across every tenant, in
		// one sweep.
		autoApplyOn();
		fetchSourcesMock.mockResolvedValue({
			...SOURCES,
			contextItems: [],
			retrievalFailed: true,
		});

		await expect(runDocumentRefreshActivity(DUE)).rejects.toThrow();

		expect(recordOutcomeMock).toHaveBeenCalledWith(
			"doc_1",
			"FAILED",
			expect.any(String),
		);
		// The clock must NOT advance — the document stays due and the next sweep
		// retries it.
		expect(completeCycleMock).not.toHaveBeenCalled();
		expect(updateDocumentMock).not.toHaveBeenCalled();
		expect(storeProposalMock).not.toHaveBeenCalled();
	});

	it("never records a retrieval outage as NO_CHANGES", async () => {
		autoApplyOn();
		fetchSourcesMock.mockResolvedValue({
			...SOURCES,
			contextItems: [],
			retrievalFailed: true,
		});

		await expect(runDocumentRefreshActivity(DUE)).rejects.toThrow();

		for (const call of completeCycleMock.mock.calls) {
			expect(call[1].status).not.toBe("NO_CHANGES");
		}
		expect(recordOutcomeMock).not.toHaveBeenCalledWith(
			"doc_1",
			"NO_CHANGES",
			expect.anything(),
		);
	});

	it("asks retrieval to fail loudly rather than degrade to empty", async () => {
		await runDocumentRefreshActivity(DUE);

		expect(fetchSourcesMock).toHaveBeenCalledWith(
			expect.objectContaining({ failOnRetrievalError: true }),
		);
	});

	it("keeps repository code out of an unattended refresh", async () => {
		await runDocumentRefreshActivity(DUE);

		expect(fetchSourcesMock).toHaveBeenCalledWith(
			expect.objectContaining({ includeRepositoryCode: false }),
		);
	});
});

describe("empty document", () => {
	it("refreshes nothing and calls no model — a refresh updates, it does not invent", async () => {
		// With nothing to update, the model would be handed an empty spec plus the
		// last 60 chat messages and told to return "the COMPLETE specification
		// document" — and it would invent one, out of standup chatter, with no prior
		// version to restore to.
		getDocumentMock.mockResolvedValue({ ...DOCUMENT, content: "" });

		const outcome = await runDocumentRefreshActivity(DUE);

		expect(outcome).toMatchObject({ status: "NO_CHANGES" });
		expect(runContextUpdateMock).not.toHaveBeenCalled();
		expect(fetchSourcesMock).not.toHaveBeenCalled();
		expect(updateDocumentMock).not.toHaveBeenCalled();
		expect(storeProposalMock).not.toHaveBeenCalled();
	});

	it("treats a whitespace-only document as empty", async () => {
		getDocumentMock.mockResolvedValue({
			...DOCUMENT,
			content: "   \n\n\t  ",
		});

		const outcome = await runDocumentRefreshActivity(DUE);

		expect(outcome).toMatchObject({ status: "NO_CHANGES" });
		expect(runContextUpdateMock).not.toHaveBeenCalled();
	});

	it("still completes the cycle so it does not retry every hour", async () => {
		getDocumentMock.mockResolvedValue({ ...DOCUMENT, content: "" });

		await runDocumentRefreshActivity(DUE);

		expect(completeCycleMock).toHaveBeenCalledWith(
			"doc_1",
			expect.objectContaining({ status: "NO_CHANGES" }),
		);
	});

	it("skips a document that was deleted between dispatch and run", async () => {
		getDocumentMock.mockResolvedValue(null);

		const outcome = await runDocumentRefreshActivity(DUE);

		expect(outcome).toEqual({ status: "SKIPPED_DELETED" });
		expect(updateDocumentMock).not.toHaveBeenCalled();
	});
});

describe("no-op cycle", () => {
	it("commits nothing when the model finds no relevant context", async () => {
		autoApplyOn();
		runContextUpdateMock.mockResolvedValue({
			hasRelevantContext: false,
			updatedDocument: DOCUMENT.content,
			needsHumanResolution: false,
			summary: "No updates found.",
		});

		const outcome = await runDocumentRefreshActivity(DUE);

		expect(outcome).toEqual({
			status: "NO_CHANGES",
			summary: "No updates found.",
		});
		// The whole point: version history must not accumulate a fortnightly entry
		// that says nothing changed.
		expect(updateDocumentMock).not.toHaveBeenCalled();
		expect(notifyMock).not.toHaveBeenCalled();
	});

	it("does not propose a no-op either", async () => {
		runContextUpdateMock.mockResolvedValue({
			hasRelevantContext: false,
			updatedDocument: DOCUMENT.content,
			needsHumanResolution: false,
			summary: "No updates found.",
		});

		await runDocumentRefreshActivity(DUE);

		expect(storeProposalMock).not.toHaveBeenCalled();
		expect(notifyMock).not.toHaveBeenCalled();
	});

	it("still advances the cycle so it does not re-run every hour", async () => {
		runContextUpdateMock.mockResolvedValue({
			hasRelevantContext: false,
			updatedDocument: DOCUMENT.content,
			needsHumanResolution: false,
			summary: "No updates found.",
		});

		await runDocumentRefreshActivity(DUE);

		expect(completeCycleMock).toHaveBeenCalledWith(
			"doc_1",
			expect.objectContaining({ status: "NO_CHANGES" }),
		);
	});
});

describe("committed cycle", () => {
	beforeEach(() => {
		autoApplyOn();
	});

	it("commits the new content with the model's summary as the change description", async () => {
		const outcome = await runDocumentRefreshActivity(DUE);

		expect(outcome).toEqual({
			status: "COMMITTED",
			summary: UPDATE.summary,
		});
		expect(updateDocumentMock).toHaveBeenCalledWith(
			"doc_1",
			expect.objectContaining({
				content: UPDATE.updatedDocument,
				changeDescription: UPDATE.summary,
			}),
		);
	});

	it("attributes the version to the refresh agent, not to a person", async () => {
		await runDocumentRefreshActivity(DUE);

		expect(updateDocumentMock).toHaveBeenCalledWith(
			"doc_1",
			expect.objectContaining({ lastEditedBy: AI_REFRESH_AUTHOR_ID }),
		);
	});

	it("guards the write with the version it read before generating", async () => {
		await runDocumentRefreshActivity(DUE);

		expect(updateDocumentMock).toHaveBeenCalledWith(
			"doc_1",
			expect.objectContaining({ expectedVersion: 3 }),
		);
	});

	it("reads source-only context and passes the document as the baseline", async () => {
		await runDocumentRefreshActivity(DUE);

		expect(fetchSourcesMock).toHaveBeenCalledWith(
			expect.objectContaining({
				// Never a document a previous refresh generated — an unattended cycle
				// must not read its own output.
				excludeDocumentChunks: true,
				specMarkdown: DOCUMENT.content,
			}),
		);
	});

	it("re-embeds the document so the rest of the system stops serving the old one", async () => {
		// Without this, Qdrant keeps serving the PRE-refresh document forever, while
		// chat, Atlas, the knowledge API all keep answering from a
		// document that no longer exists.
		await runDocumentRefreshActivity(DUE);

		expect(sideEffectsMock).toHaveBeenCalledWith(
			expect.objectContaining({
				documentId: "doc_1",
				projectId: "proj_1",
			}),
		);
	});

	it("notifies the document's subscribers that it was updated", async () => {
		await runDocumentRefreshActivity(DUE);

		expect(notifyMock).toHaveBeenCalledWith(
			expect.objectContaining({
				documentId: "doc_1",
				link: "projects/proj_1/documents/doc_1",
				kind: "committed",
			}),
		);
	});

	/**
	 * AE10 — an SRS-typed document enrolled in auto-refresh produces a committed
	 * version carrying a change summary.
	 */
	it("AE10: an enrolled SRS produces a committed version with a change summary", async () => {
		getDocumentMock.mockResolvedValue({
			...DOCUMENT,
			title: "Software Requirements Specification",
			type: "SRS",
			content: LONG_CONTENT,
		});
		runContextUpdateMock.mockResolvedValue({
			...UPDATE,
			updatedDocument: `${LONG_CONTENT}\n\nSSO is out of scope.`,
			summary:
				"Removed SSO from the scope section per the July 9 standup.",
		});

		const outcome = await runDocumentRefreshActivity(DUE);

		expect(outcome).toEqual({
			status: "COMMITTED",
			summary:
				"Removed SSO from the scope section per the July 9 standup.",
		});
		// The version row itself carries the summary — that is what the version
		// history renders beside the agent's name.
		expect(updateDocumentMock).toHaveBeenCalledWith(
			"doc_1",
			expect.objectContaining({
				changeDescription:
					"Removed SSO from the scope section per the July 9 standup.",
				lastEditedBy: AI_REFRESH_AUTHOR_ID,
				expectedVersion: 3,
			}),
		);
		expect(completeCycleMock).toHaveBeenCalledWith(
			"doc_1",
			expect.objectContaining({
				status: "COMMITTED",
				summary:
					"Removed SSO from the scope section per the July 9 standup.",
			}),
		);
	});
});

/**
 * AGENTS.md: every feature must work in BOTH tenant contexts, and this one
 * resolves an AI provider and logs usage against the actor — so a tenant mix-up
 * here bills the wrong party and can resolve the wrong model config.
 */
describe("tenant contexts", () => {
	beforeEach(() => {
		autoApplyOn();
	});

	it("commits a personal-context document under the enroller's own identity", async () => {
		await runDocumentRefreshActivity(DUE);

		expect(updateDocumentMock).toHaveBeenCalledWith(
			"doc_1",
			expect.objectContaining({
				userId: "user_1",
				organizationId: undefined,
			}),
		);
		expect(fetchSourcesMock).toHaveBeenCalledWith(
			expect.objectContaining({
				userId: "user_1",
				organizationId: undefined,
			}),
		);
	});

	it("commits an organization document in the ORG tenant", async () => {
		const outcome = await runDocumentRefreshActivity(DUE_IN_ORG);

		expect(outcome).toMatchObject({ status: "COMMITTED" });
		expect(updateDocumentMock).toHaveBeenCalledWith(
			"doc_1",
			expect.objectContaining({ organizationId: "org_1" }),
		);
	});

	it("resolves the model and logs usage against the enroller, in the org tenant", async () => {
		await runDocumentRefreshActivity(DUE_IN_ORG);

		expect(fetchSourcesMock).toHaveBeenCalledWith(
			expect.objectContaining({
				userId: "user_1",
				organizationId: "org_1",
			}),
		);
		expect(runContextUpdateMock).toHaveBeenCalledWith(
			expect.objectContaining({
				userId: "user_1",
				organizationId: "org_1",
				projectId: "proj_1",
			}),
		);
	});

	it("carries the org tenant onto the notification and the re-embed", async () => {
		await runDocumentRefreshActivity(DUE_IN_ORG);

		expect(notifyMock).toHaveBeenCalledWith(
			expect.objectContaining({ organizationId: "org_1" }),
		);
		expect(sideEffectsMock).toHaveBeenCalledWith(
			expect.objectContaining({ organizationId: "org_1" }),
		);
	});

	it("proposes in the org tenant too", async () => {
		getSettingsMock.mockResolvedValue({
			documentId: "doc_1",
			enabled: true,
			autoApply: false,
		});

		const outcome = await runDocumentRefreshActivity(DUE_IN_ORG);

		expect(outcome).toMatchObject({ status: "PROPOSED" });
		expect(updateDocumentMock).not.toHaveBeenCalled();
		expect(notifyMock).toHaveBeenCalledWith(
			expect.objectContaining({
				organizationId: "org_1",
				kind: "proposed",
			}),
		);
	});
});

describe("lost race", () => {
	it("abandons without overwriting when a human saved during generation", async () => {
		autoApplyOn();
		updateDocumentMock.mockRejectedValue(
			new DocumentVersionConflictError("doc_1", 3, 4),
		);

		const outcome = await runDocumentRefreshActivity(DUE);

		expect(outcome).toEqual({ status: "SKIPPED_COLLISION" });
		// Crucially: the cycle is NOT completed, so the document stays due and the
		// next sweep retries it rather than silently losing a fortnight.
		expect(completeCycleMock).not.toHaveBeenCalled();
		expect(recordOutcomeMock).toHaveBeenCalledWith(
			"doc_1",
			"SKIPPED_COLLISION",
			expect.any(String),
		);
		expect(notifyMock).not.toHaveBeenCalled();
		expect(sideEffectsMock).not.toHaveBeenCalled();
	});
});

describe("Proposal under a generation run (Fizzy #2946)", () => {
	// A Proposal run saves its new body at the OLD version and only moves the
	// version at its next step, so the version guard alone cannot see it.
	const PROPOSAL_DOCUMENT = {
		...DOCUMENT,
		type: "PROPOSAL",
		project: { id: "proj_1", organizationId: "org_1" },
	};

	// With the Proposal gate on, the refresh skips the document before the
	// model is called (see the client-document describe below). The run
	// guard still holds a Proposal whose gate was turned off: a run already
	// in progress keeps writing after that.
	beforeEach(() => {
		autoApplyOn();
		proposalClientMock.mockResolvedValue(false);
	});

	it.each([["QUEUED"], ["GENERATING"]])(
		"keeps the output as a proposal while the run is %s (Proposal gate off)",
		async (status) => {
			getDocumentMock.mockResolvedValue({ ...PROPOSAL_DOCUMENT, status });

			const outcome = await runDocumentRefreshActivity(DUE_IN_ORG);

			expect(outcome).toEqual({
				status: "PROPOSED",
				summary: UPDATE.summary,
			});
			expect(updateDocumentMock).not.toHaveBeenCalled();
			expect(storeProposalMock).toHaveBeenCalledWith("doc_1", {
				when: expect.any(Date),
				content: UPDATE.updatedDocument,
				summary: UPDATE.summary,
				baselineVersion: 3,
				baselineContentHash: contentIdentity(PROPOSAL_DOCUMENT.content),
			});
			expect(completeCycleMock).not.toHaveBeenCalled();
			expect(sideEffectsMock).not.toHaveBeenCalled();
		},
	);

	// The write refuses a run queued after this read on its own: the
	// query's default for a Proposal's content write, which the refresh
	// never opts out of.
	it("conditions the write on the body the model read, never exempt from the run refusal", async () => {
		getDocumentMock.mockResolvedValue(PROPOSAL_DOCUMENT);

		const outcome = await runDocumentRefreshActivity(DUE_IN_ORG);

		expect(outcome.status).toBe("COMMITTED");
		expect(updateDocumentMock).toHaveBeenCalledWith(
			"doc_1",
			expect.objectContaining({
				expectedVersion: 3,
				expectedContentHash: contentIdentity(DOCUMENT.content),
			}),
		);
		expect(updateDocumentMock.mock.calls[0][1]).not.toHaveProperty(
			"allowDuringLiveRun",
		);
	});

	it("does not overwrite a body the run saved at the same version during generation", async () => {
		getDocumentMock.mockResolvedValue(PROPOSAL_DOCUMENT);
		// The run's final save lands while the model is thinking: the body
		// changes, the version does not. The baseline hash is the one read
		// BEFORE the model call, so the guarded write loses.
		let storedBody = DOCUMENT.content;
		runContextUpdateMock.mockImplementation(async () => {
			storedBody = "# PRD\n\nThe run's generated body.";
			return UPDATE;
		});
		updateDocumentMock.mockImplementation(
			async (_id: string, data: { expectedContentHash?: string }) => {
				if (
					data.expectedContentHash !== undefined &&
					data.expectedContentHash !== contentIdentity(storedBody)
				) {
					throw new DocumentVersionConflictError(
						"doc_1",
						3,
						3,
						"content",
					);
				}
				storedBody = "overwritten";
				return { ...DOCUMENT, version: 4 };
			},
		);

		const outcome = await runDocumentRefreshActivity(DUE_IN_ORG);

		expect(outcome).toEqual({ status: "SKIPPED_COLLISION" });
		expect(storedBody).toBe("# PRD\n\nThe run's generated body.");
		expect(completeCycleMock).not.toHaveBeenCalled();
		expect(sideEffectsMock).not.toHaveBeenCalled();
		expect(notifyMock).not.toHaveBeenCalled();
		expect(recordOutcomeMock).toHaveBeenCalledWith(
			"doc_1",
			"SKIPPED_COLLISION",
			expect.any(String),
		);
	});

	it("keeps the output as a proposal when a run is queued between the read and the write", async () => {
		getDocumentMock.mockResolvedValue(PROPOSAL_DOCUMENT);
		updateDocumentMock.mockRejectedValue(
			new DocumentGenerationInProgressError("doc_1"),
		);

		const outcome = await runDocumentRefreshActivity(DUE_IN_ORG);

		// Returned, not thrown: a Temporal retry would only regenerate and hit
		// the same run.
		expect(outcome).toEqual({
			status: "PROPOSED",
			summary: UPDATE.summary,
		});
		expect(updateDocumentMock).toHaveBeenCalledTimes(1);
		expect(storeProposalMock).toHaveBeenCalledWith(
			"doc_1",
			expect.objectContaining({
				content: UPDATE.updatedDocument,
				baselineVersion: 3,
				baselineContentHash: contentIdentity(PROPOSAL_DOCUMENT.content),
			}),
		);
		expect(notifyMock).toHaveBeenCalledWith(
			expect.objectContaining({ kind: "proposed" }),
		);
		expect(completeCycleMock).not.toHaveBeenCalled();
		expect(sideEffectsMock).not.toHaveBeenCalled();
	});

	it("writes a finished Proposal on its base after the Proposal gate is turned off", async () => {
		getDocumentMock.mockResolvedValue(PROPOSAL_DOCUMENT);

		const outcome = await runDocumentRefreshActivity(DUE_IN_ORG);

		expect(outcome.status).toBe("COMMITTED");
		expect(updateDocumentMock).toHaveBeenCalledWith(
			"doc_1",
			expect.objectContaining({
				expectedVersion: 3,
				expectedContentHash: contentIdentity(DOCUMENT.content),
			}),
		);
		expect(updateDocumentMock.mock.calls[0][1]).not.toHaveProperty(
			"allowDuringLiveRun",
		);
	});

	it("applies every other document type on the body it read, even mid-generation", async () => {
		getDocumentMock.mockResolvedValue({
			...DOCUMENT,
			type: "PRD",
			status: "GENERATING",
			project: { id: "proj_1", organizationId: "org_1" },
		});

		const outcome = await runDocumentRefreshActivity(DUE_IN_ORG);

		expect(outcome.status).toBe("COMMITTED");
		const [, data] = updateDocumentMock.mock.calls[0];
		expect(data).toMatchObject({
			expectedVersion: 3,
			expectedContentHash: contentIdentity(DOCUMENT.content),
		});
	});
});

describe("a client-document Proposal is not refreshed (Fizzy #2946)", () => {
	const CLIENT_PROPOSAL = {
		...DOCUMENT,
		type: "PROPOSAL",
		project: { id: "proj_1", organizationId: "org_1" },
	};

	beforeEach(() => {
		autoApplyOn();
		getDocumentMock.mockResolvedValue(CLIENT_PROPOSAL);
	});

	it("skips it before any model call, writing nothing to the document", async () => {
		const outcome = await runDocumentRefreshActivity(DUE_IN_ORG);

		expect(outcome).toEqual({
			status: "REFUSED",
			summary: expect.any(String),
		});
		expect(fetchSourcesMock).not.toHaveBeenCalled();
		expect(runContextUpdateMock).not.toHaveBeenCalled();
		expect(updateDocumentMock).not.toHaveBeenCalled();
		expect(storeProposalMock).not.toHaveBeenCalled();
		expect(sideEffectsMock).not.toHaveBeenCalled();
		expect(notifyMock).not.toHaveBeenCalled();
	});

	it("switches the enrolment to proposing, so a later gate change cannot auto-commit", async () => {
		await runDocumentRefreshActivity(DUE_IN_ORG);

		expect(turnOffAutoApplyMock).toHaveBeenCalledWith("doc_1");
	});

	it("records an existing completed status, so the sweep does not come back every few hours", async () => {
		await runDocumentRefreshActivity(DUE_IN_ORG);

		expect(completeCycleMock).toHaveBeenCalledWith("doc_1", {
			when: expect.any(Date),
			status: "REFUSED",
			summary: expect.any(String),
		});
		expect(recordOutcomeMock).not.toHaveBeenCalled();
	});

	it("judges it by the project's owning organization, not the settings row's", async () => {
		// The settings row says another organization; the project decides.
		const outcome = await runDocumentRefreshActivity({
			...DUE_IN_ORG,
			organizationId: "org_other",
		});

		expect(outcome.status).toBe("REFUSED");
		expect(proposalClientMock).toHaveBeenCalledWith({
			organizationId: "org_1",
			documentType: "PROPOSAL",
		});
		expect(proposalClientMock).not.toHaveBeenCalledWith(
			expect.objectContaining({ organizationId: "org_other" }),
		);
	});

	it("skips it when the gate turns on while the model runs, writing nothing", async () => {
		proposalClientMock
			.mockResolvedValueOnce(false)
			.mockResolvedValueOnce(true);

		const outcome = await runDocumentRefreshActivity(DUE_IN_ORG);

		expect(outcome.status).toBe("REFUSED");
		expect(runContextUpdateMock).toHaveBeenCalledTimes(1);
		expect(updateDocumentMock).not.toHaveBeenCalled();
		expect(storeProposalMock).not.toHaveBeenCalled();
		expect(turnOffAutoApplyMock).toHaveBeenCalledWith("doc_1");
	});

	it("still refreshes a Proposal with the gate off", async () => {
		proposalClientMock.mockResolvedValue(false);

		const outcome = await runDocumentRefreshActivity(DUE_IN_ORG);

		expect(outcome.status).toBe("COMMITTED");
		expect(turnOffAutoApplyMock).not.toHaveBeenCalled();
	});

	it("still refreshes a Technical Spec in an organization with the gate on", async () => {
		getDocumentMock.mockResolvedValue({
			...CLIENT_PROPOSAL,
			type: "TECHNICAL_SPEC",
		});

		const outcome = await runDocumentRefreshActivity(DUE_IN_ORG);

		expect(outcome.status).toBe("COMMITTED");
		expect(turnOffAutoApplyMock).not.toHaveBeenCalled();
	});
});

describe("unattended write is conditioned on the body the model read", () => {
	beforeEach(() => {
		autoApplyOn();
	});

	it("abandons a PRD refresh when its body changed at the same version during generation", async () => {
		// A save that keeps the version (a no-bump write) lands while the
		// model is thinking: the version guard alone would let the refresh
		// overwrite it.
		let storedBody = DOCUMENT.content;
		runContextUpdateMock.mockImplementation(async () => {
			storedBody = "# PRD\n\nA body saved at the same version.";
			return UPDATE;
		});
		updateDocumentMock.mockImplementation(
			async (_id: string, data: { expectedContentHash?: string }) => {
				if (
					data.expectedContentHash !== undefined &&
					data.expectedContentHash !== contentIdentity(storedBody)
				) {
					throw new DocumentVersionConflictError(
						"doc_1",
						3,
						3,
						"content",
					);
				}
				storedBody = "overwritten";
				return { ...DOCUMENT, version: 4 };
			},
		);

		const outcome = await runDocumentRefreshActivity(DUE);

		expect(outcome).toEqual({ status: "SKIPPED_COLLISION" });
		expect(storedBody).toBe("# PRD\n\nA body saved at the same version.");
		expect(completeCycleMock).not.toHaveBeenCalled();
		expect(sideEffectsMock).not.toHaveBeenCalled();
		expect(recordOutcomeMock).toHaveBeenCalledWith(
			"doc_1",
			"SKIPPED_COLLISION",
			expect.any(String),
		);
	});
});

describe("visual slots (Fizzy #2589)", () => {
	// The refresh has no splice of its own: it inherits the one inside
	// `runContextUpdate`. So these cases run the real engine over a stubbed model
	// and look at what is PERSISTED — the stored proposal and the committed body.
	const SLOT =
		'<visual-slot data-slot-id="slot-a" data-kind="timeline"></visual-slot>';
	const WITH_SLOT = `# PRD\n\n## Rollout\n\nPhase one covers discovery.\n\n${SLOT}\n\nPhase two covers delivery.\n`;
	/** The model's rewrite: new prose, same heading, the slot dropped. */
	const REWRITE =
		"# PRD\n\n## Rollout\n\nPhase one covers discovery and design.\n\nPhase two covers delivery.\n";
	const REWRITE_WITH_SLOT = `# PRD\n\n## Rollout\n\nPhase one covers discovery and design.\n\n${SLOT}\n\nPhase two covers delivery.\n`;

	const modelReturns = (updatedDocument: string) => {
		generateTextMock.mockResolvedValue({
			output: {
				hasRelevantContext: true,
				updatedDocument,
				needsHumanResolution: false,
				summary: "Folded design into discovery.",
			},
			usage: {},
		});
	};

	beforeEach(async () => {
		const actual = await vi.importActual<
			typeof import("../../../lib/update-with-context-core")
		>("../../../lib/update-with-context-core");
		runContextUpdateMock.mockImplementation(actual.runContextUpdate);
		getModelMock.mockResolvedValue({
			model: {},
			metadata: {},
			trackUsage: vi.fn(),
		});
		getDocumentMock.mockResolvedValue({ ...DOCUMENT, content: WITH_SLOT });
		// The real engine formats every field of a context item into the prompt.
		fetchSourcesMock.mockResolvedValue({
			...SOURCES,
			contextItems: [
				{
					sourceLabel: "Standup",
					sourceType: "transcript",
					sourceDate: "2026-08-21",
					sourceLinkOrId: "ctx_1",
					content: "Discovery now includes design.",
				},
			],
		});
	});

	it("stores the proposal with the slot the model dropped still under its heading", async () => {
		modelReturns(REWRITE);

		const outcome = await runDocumentRefreshActivity(DUE);

		expect(outcome).toEqual({
			status: "PROPOSED",
			summary: "Folded design into discovery.",
		});
		expect(storeProposalMock).toHaveBeenCalledWith(
			"doc_1",
			expect.objectContaining({ content: REWRITE_WITH_SLOT }),
		);
	});

	it("commits the body with the slot when auto-apply is on", async () => {
		autoApplyOn();
		modelReturns(REWRITE);

		const outcome = await runDocumentRefreshActivity(DUE);

		expect(outcome.status).toBe("COMMITTED");
		expect(updateDocumentMock).toHaveBeenCalledWith(
			"doc_1",
			expect.objectContaining({ content: REWRITE_WITH_SLOT }),
		);
	});

	it("records NO_CHANGES when the model's only difference is the dropped slot", async () => {
		autoApplyOn();
		modelReturns(WITH_SLOT.replace(`${SLOT}\n\n`, ""));

		const outcome = await runDocumentRefreshActivity(DUE);

		expect(outcome.status).toBe("NO_CHANGES");
		expect(updateDocumentMock).not.toHaveBeenCalled();
		expect(storeProposalMock).not.toHaveBeenCalled();
	});

	it("persists a document without slots exactly as the model wrote it", async () => {
		autoApplyOn();
		getDocumentMock.mockResolvedValue(DOCUMENT);
		const proposed = "# PRD\r\n\r\nSSO is out of scope.  \n\n\n";
		modelReturns(proposed);

		await runDocumentRefreshActivity(DUE);

		expect(updateDocumentMock).toHaveBeenCalledWith(
			"doc_1",
			expect.objectContaining({ content: proposed }),
		);
	});
});

describe("failure", () => {
	it("stamps the attempt before the model call so a failing document backs off", async () => {
		runContextUpdateMock.mockRejectedValue(new Error("provider exploded"));

		await expect(runDocumentRefreshActivity(DUE)).rejects.toThrow(
			"provider exploded",
		);

		expect(markAttemptMock).toHaveBeenCalledWith("doc_1", expect.any(Date));
		expect(recordOutcomeMock).toHaveBeenCalledWith(
			"doc_1",
			"FAILED",
			"provider exploded",
		);
		// A failed cycle must never advance lastRefreshedAt.
		expect(completeCycleMock).not.toHaveBeenCalled();
	});

	it("fails non-retryably when the model output was truncated, recording the outcome", async () => {
		const { ContextUpdateTruncatedError } = await vi.importActual<
			typeof import("../../../lib/update-with-context-core")
		>("../../../lib/update-with-context-core");
		runContextUpdateMock.mockRejectedValue(
			new ContextUpdateTruncatedError(
				"The AI response was truncated at the model's output-token limit before the full updated document could be generated.",
			),
		);

		await expect(runDocumentRefreshActivity(DUE)).rejects.toMatchObject({
			nonRetryable: true,
			type: "CONTEXT_UPDATE_TRUNCATED",
		});

		expect(recordOutcomeMock).toHaveBeenCalledWith(
			"doc_1",
			"FAILED",
			expect.stringContaining("too large"),
		);
		// A truncated cycle must never advance lastRefreshedAt.
		expect(completeCycleMock).not.toHaveBeenCalled();
	});

	it("records a spent ChatGPT plan as a skip, not a failure, and still throws it for the workflow's wait", async () => {
		// Fizzy #2770: nothing is wrong with the document, so it must not read
		// as a failed refresh nor earn the post-failure backoff.
		const { SubscriptionPlanExhaustedError } = await import(
			"@repo/agent-types/chatgpt-plan-fetch"
		);
		const spent = new SubscriptionPlanExhaustedError(
			"Every ChatGPT plan is spent.",
			null,
		);
		runContextUpdateMock.mockRejectedValue(spent);

		await expect(runDocumentRefreshActivity(DUE)).rejects.toBe(spent);

		expect(recordOutcomeMock).toHaveBeenCalledWith(
			"doc_1",
			"SKIPPED_PLAN_SPENT",
			expect.stringContaining("next sweep"),
		);
		expect(recordOutcomeMock).not.toHaveBeenCalledWith(
			"doc_1",
			"FAILED",
			expect.anything(),
		);
		expect(completeCycleMock).not.toHaveBeenCalled();
	});

	it("throws when the AI provider is missing, so Temporal retries it", async () => {
		// Returning here would mark the activity a success and a transient provider
		// blip would never be retried.
		runContextUpdateMock.mockResolvedValue(null);

		await expect(runDocumentRefreshActivity(DUE)).rejects.toThrow();

		expect(recordOutcomeMock).toHaveBeenCalledWith(
			"doc_1",
			"FAILED",
			expect.any(String),
		);
		expect(updateDocumentMock).not.toHaveBeenCalled();
		expect(completeCycleMock).not.toHaveBeenCalled();
	});
});
