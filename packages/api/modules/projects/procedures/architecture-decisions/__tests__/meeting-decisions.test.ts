import { beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";

const db = vi.hoisted(() => ({
	project: { findUnique: vi.fn() },
	listMeetingDecisionCandidates: vi.fn(),
	hasProjectAccess: vi.fn(),
	canEditProject: vi.fn(),
	getMeetingTranscriptForDecision: vi.fn(),
	captureMeetingDecision: vi.fn(),
	dismissMeetingDecision: vi.fn(),
}));
const hooks = vi.hoisted(() => ({
	assertProjectPermission: vi.fn(),
	completeCapturedDecision: vi.fn(),
}));
vi.mock("@repo/database", () => ({ ...db, db }));
vi.mock("../../../lib/captured-decision", () => ({
	completeCapturedDecision: hooks.completeCapturedDecision,
	deriveCapturedDecisionTitle: (text: string) => text,
}));
vi.mock("../../../../../orpc/procedures", () => ({
	Permissions: {
		ARCHITECTURE_DECISION_READ: "read",
		ARCHITECTURE_DECISION_CREATE: "create",
		STORY_READ: "story",
	},
	assertProjectPermission: hooks.assertProjectPermission,

	requireProjectPermission: vi.fn(),

	tenantProtectedProcedure: {
		use() {
			return this;
		},
		route() {
			return this;
		},
		input(schema: z.ZodType) {
			return {
				handler(fn: (params: unknown) => Promise<unknown>) {
					return (input: unknown) =>
						fn({
							input: schema.parse(input),
							context: {
								session: {},
								user: { id: "example-user", name: "Example" },
							},
						});
				},
			};
		},
	},
}));

import {
	createDecisionFromMeetingProcedure,
	dismissMeetingDecisionProcedure,
	listMeetingDecisionCandidatesProcedure,
} from "../meeting-decisions";

const source = {
	projectId: "example-project",
	transcriptId: "example-transcript",
	decisionIndex: 0,
};
const text = "Exclude internal notes";
const list = listMeetingDecisionCandidatesProcedure as unknown as (
	input: unknown,
) => Promise<{ candidates: { sourceRevision: string }[] }>;
const create = createDecisionFromMeetingProcedure as unknown as (
	input: unknown,
) => Promise<unknown>;
const dismiss = dismissMeetingDecisionProcedure as unknown as typeof create;
async function reviewed() {
	const { candidates } = await list({ projectId: source.projectId });
	return {
		...source,
		storyId: "example-story",
		sourceRevision: candidates[0].sourceRevision,
	};
}
beforeEach(() => {
	vi.resetAllMocks();
	db.project.findUnique.mockResolvedValue({ organizationId: "example-org" });
	db.listMeetingDecisionCandidates.mockResolvedValue([{ ...source, text }]);
	db.hasProjectAccess.mockResolvedValue(true);
	db.canEditProject.mockResolvedValue(true);
	db.getMeetingTranscriptForDecision.mockResolvedValue({
		extractedDecisions: [{ text }],
	});
	db.captureMeetingDecision.mockResolvedValue({ id: "example-decision" });
});
it("binds the reviewed excerpt and a readable target, leaving the owner for a person", async () => {
	const input = await reviewed();
	await create(input);
	expect(hooks.assertProjectPermission).toHaveBeenCalledWith(
		source.projectId,
		"example-user",
		"story",
		expect.anything(),
	);
	expect(db.captureMeetingDecision).toHaveBeenCalledWith(
		expect.objectContaining({
			...input,
			text,
			organizationId: "example-org",
		}),
	);
	expect(hooks.completeCapturedDecision).toHaveBeenCalledWith(
		{ id: "example-decision" },
		expect.objectContaining({ manualOwner: true }),
	);
});
it("only accepts a legacy request without a revision for unlinked drafts", async () => {
	expect(() => create({ ...source, storyId: "example-story" })).toThrow(
		z.ZodError,
	);
	await create(source);
	expect(db.captureMeetingDecision).toHaveBeenCalledTimes(1);
});
it("rejects changed suggestions for draft and dismissal", async () => {
	const input = await reviewed();
	db.getMeetingTranscriptForDecision.mockResolvedValue({
		extractedDecisions: [{ text: "New content" }],
	});
	for (const action of [create, dismiss]) {
		await expect(action(input)).rejects.toMatchObject({ code: "CONFLICT" });
	}
	expect(db.captureMeetingDecision).not.toHaveBeenCalled();
	expect(db.dismissMeetingDecision).not.toHaveBeenCalled();
});
it("stops before capture when the user cannot read the target or edit the project", async () => {
	const input = await reviewed();
	hooks.assertProjectPermission.mockRejectedValueOnce(new Error("Denied"));
	await expect(create(input)).rejects.toThrow("Denied");
	db.canEditProject.mockResolvedValue(false);
	await expect(create(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
	expect(db.captureMeetingDecision).not.toHaveBeenCalled();
});
it("does not trigger activity or tagging after losing a concurrent claim", async () => {
	db.captureMeetingDecision.mockResolvedValue(null);
	await expect(create(await reviewed())).rejects.toMatchObject({
		code: "CONFLICT",
	});
	expect(hooks.completeCapturedDecision).not.toHaveBeenCalled();
});

it("uses the authorized project tenant even without an active organization, and refuses a mismatched input", async () => {
	await reviewed();
	expect(db.listMeetingDecisionCandidates).toHaveBeenCalledWith({
		projectId: source.projectId,
		organizationId: "example-org",
	});
	await expect(
		create({ ...source, organizationId: "other-org" }),
	).rejects.toMatchObject({ code: "BAD_REQUEST" });
	expect(db.captureMeetingDecision).not.toHaveBeenCalled();
});
