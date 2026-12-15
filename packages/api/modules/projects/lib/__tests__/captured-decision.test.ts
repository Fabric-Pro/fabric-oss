import { expect, it, vi } from "vitest";
import { completeCapturedDecision } from "../captured-decision";

const mocks = vi.hoisted(() => ({
	update: vi.fn(),
	notify: vi.fn(),
	suggest: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	ensureDecisionType: async () => ({ id: "type" }),
	updateArchitectureDecision: mocks.update,
}));
vi.mock("../../../../lib/realtime", () => ({ emitActivity: vi.fn() }));
vi.mock("../architecture-decision-context", () => ({
	buildArchitectureDecisionContextContent: vi.fn(),
	syncArchitectureDecisionContext: vi.fn(),
}));
vi.mock("../decision-owner", () => ({
	isActiveProjectMember: async () => true,
	notifyDecisionOwner: mocks.notify,
}));
vi.mock("../suggest-decision-metadata", () => ({
	loadSuggestionContext: async () => ({
		existingTypes: [],
		ownerCandidates: [{ id: "example-owner" }],
	}),
	suggestDecisionMetadata: mocks.suggest,
}));
it("keeps a linked draft unassigned even when tagging returns a member", async () => {
	mocks.suggest.mockResolvedValue({
		decisionType: "Example",
		ownerUserId: "example-owner",
	});
	mocks.update.mockResolvedValue({ id: "decision" });
	await completeCapturedDecision(
		{
			id: "decision",
			title: "Invoice export",
			decision: "Exclude notes",
		} as Parameters<typeof completeCapturedDecision>[0],
		{
			manualOwner: true,
			user: { id: "example-actor" },
			projectId: "example-project",
			organizationId: "example-org",
		},
	);
	expect(mocks.suggest).toHaveBeenCalledWith(
		expect.objectContaining({ ownerCandidates: [] }),
	);
	expect(mocks.update).toHaveBeenCalledTimes(1);
	expect(mocks.update.mock.calls[0][0].data).not.toHaveProperty(
		"ownerUserId",
	);
	expect(mocks.notify).not.toHaveBeenCalled();
});
