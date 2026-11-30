import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	crossProjectDraftRefusal,
	generateCrossProjectDraftCommand,
	listCrossProjectDraftSources,
} from "../cross-project-draft";

const mocks = vi.hoisted(() => ({
	tie: vi.fn(),
	flag: vi.fn(),
	rate: vi.fn(),
	list: vi.fn(),
	prepare: vi.fn(),
	assertCurrentAccess: vi.fn(),
	model: vi.fn(),
	generate: vi.fn(),
	trackUsage: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	hasOrganizationTie: mocks.tie,
	getOrganizationFlagOverrideUncached: mocks.flag,
}));
vi.mock("../../../../lib/rate-limit", () => ({
	checkRateLimit: mocks.rate,
	RATE_LIMIT_PRESETS: {
		standard: { limit: 100, windowMs: 60_000 },
		ai: { limit: 20, windowMs: 60_000 },
	},
}));
vi.mock("../cross-project-context", () => ({
	CrossProjectAccessError: class extends Error {},
	listCrossProjectProjects: mocks.list,
	prepareCrossProjectContext: mocks.prepare,
}));
vi.mock("@repo/ai", () => ({ getAIModelWithMetadata: mocks.model }));
vi.mock("@repo/ai/lib/prompts/cross-project-draft", () => ({
	generateCrossProjectDraft: mocks.generate,
}));
vi.mock("@repo/ai/lib/find-usage-limit-error", () => ({
	findAiUsageLimitError: () => undefined,
}));

const actor = { userId: "example-user", organizationId: "example-org" };
const input = {
	projectIds: ["example-a", "example-b"],
	prompt: "Draft an announcement.",
};

beforeEach(() => {
	vi.resetAllMocks();
	mocks.tie.mockResolvedValue(true);
	mocks.flag.mockResolvedValue(true);
	mocks.rate.mockResolvedValue({ allowed: true });
	mocks.list.mockResolvedValue({ projects: [], nextOffset: null });
	mocks.prepare.mockResolvedValue({
		context: "[]",
		sources: [],
		assertCurrentAccess: mocks.assertCurrentAccess,
	});
	mocks.model.mockResolvedValue({
		model: {},
		metadata: {},
		trackUsage: mocks.trackUsage,
	});
	mocks.generate.mockResolvedValue({ text: "Example draft" });
});

describe("shared cross-project draft commands", () => {
	it("gates catalog and generation on the requested organization's live preview flag", async () => {
		mocks.flag.mockResolvedValue(false);
		for (const execute of [
			() => listCrossProjectDraftSources(actor),
			() => generateCrossProjectDraftCommand(actor, input),
		]) {
			await expect(execute()).rejects.toMatchObject({
				code: "FEATURE_DISABLED",
			});
		}
		expect(mocks.flag).toHaveBeenCalledWith(
			"CROSS_PROJECT_AI_CONTEXT",
			"example-org",
		);
		expect(mocks.list).not.toHaveBeenCalled();
		expect(mocks.prepare).not.toHaveBeenCalled();
	});

	it("refuses an actor whose organization tie ended before either operation", async () => {
		mocks.tie.mockResolvedValue(false);
		await expect(
			generateCrossProjectDraftCommand(actor, input),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(mocks.flag).not.toHaveBeenCalled();
		expect(mocks.prepare).not.toHaveBeenCalled();
	});

	it("rejects client actor, tool and history fields before retrieval", async () => {
		await expect(
			generateCrossProjectDraftCommand(actor, {
				...input,
				organizationId: "another-org",
			}),
		).rejects.toMatchObject({ code: "INVALID_INPUT" });
		expect(mocks.prepare).not.toHaveBeenCalled();
	});

	it("shares the existing per-user generation budget across transports", async () => {
		mocks.rate.mockResolvedValue({ allowed: false });
		await expect(
			generateCrossProjectDraftCommand(actor, input),
		).rejects.toMatchObject({ code: "RATE_LIMITED" });
		expect(mocks.rate).toHaveBeenCalledWith(
			"cross-project-context:example-user",
			20,
			60_000,
		);
		expect(mocks.tie).not.toHaveBeenCalled();
		expect(mocks.flag).not.toHaveBeenCalled();
		expect(mocks.model).not.toHaveBeenCalled();
	});

	it("routes external calls through the organization and repeats access checks around generation", async () => {
		await expect(
			generateCrossProjectDraftCommand(actor, input),
		).resolves.toEqual({ text: "Example draft", sources: [] });
		expect(mocks.prepare).toHaveBeenCalledWith(
			actor,
			input.projectIds,
			input.prompt,
		);
		expect(mocks.model).toHaveBeenCalledWith(
			{ taskType: "CHAT" },
			{ ...actor, planEligible: false, jobType: "public-api" },
		);
		expect(mocks.assertCurrentAccess).toHaveBeenCalledTimes(2);
		expect(
			mocks.assertCurrentAccess.mock.invocationCallOrder[0],
		).toBeLessThan(mocks.generate.mock.invocationCallOrder[0]);
		expect(
			mocks.assertCurrentAccess.mock.invocationCallOrder[1],
		).toBeGreaterThan(mocks.generate.mock.invocationCallOrder[0]);
	});

	it("withholds the generated response when the final authorization check fails", async () => {
		mocks.assertCurrentAccess
			.mockResolvedValueOnce(undefined)
			.mockRejectedValueOnce(new Error("Access removed"));
		await expect(
			generateCrossProjectDraftCommand(actor, input),
		).rejects.toThrow("Access removed");
	});

	it("maps unexpected storage or provider errors without exposing details", () => {
		expect(
			crossProjectDraftRefusal(new Error("private connection detail")),
		).toEqual({
			status: 503,
			code: "UNAVAILABLE",
			message:
				"Project context could not be confirmed. Please try again.",
		});
	});
});
