import { beforeEach, expect, it, vi } from "vitest";
import {
	captureMeetingDecision,
	dismissMeetingDecision,
} from "./architecture-decisions";

const tx = vi.hoisted(() => ({
	$queryRaw: vi.fn(),
	projectMeetingTranscript: { findFirst: vi.fn(), update: vi.fn() },
	architectureDecision: {
		findMany: vi.fn(),
		findFirst: vi.fn(),
		create: vi.fn(),
	},
	architectureDecisionVersion: { create: vi.fn() },
	userStory: { findFirst: vi.fn() },
}));
vi.mock("../../client", () => ({
	db: { $transaction: (work: (value: typeof tx) => unknown) => work(tx) },
}));

const source = {
	projectId: "example-project",
	organizationId: "example-org",
	transcriptId: "example-transcript",
	decisionIndex: 0,
	storyId: "example-feature",
	text: "Omit internal notes",
	sourceRevision: "a".repeat(64),
	title: "CSV export",
	userId: "example-user",
	editedByName: "Example",
};
const row = {
	extractedDecisions: [{ text: source.text }],
	dismissedDecisionIndexes: [],
	meetingSubject: "Planning",
	meetingDate: new Date("2026-01-15"),
	transcriptId: "external-ref",
	meetingId: "example-meeting",
};
const target = { id: source.storyId, identifier: "EX-1" };
beforeEach(() => {
	vi.resetAllMocks();
	tx.$queryRaw.mockResolvedValue([{ id: source.transcriptId }]);
	tx.projectMeetingTranscript.findFirst.mockResolvedValue(row);
	tx.architectureDecision.findMany.mockResolvedValue([]);
	tx.userStory.findFirst.mockResolvedValue(target);
	tx.architectureDecision.create.mockImplementation(async ({ data }) => ({
		...data,
		id: "example-draft",
	}));
});

it("uses the server's work item and writes the proposed version without an owner", async () => {
	const result = await captureMeetingDecision(source);
	expect(tx.userStory.findFirst).toHaveBeenCalledWith(
		expect.objectContaining({
			where: {
				id: source.storyId,
				projectId: source.projectId,
				project: { organizationId: source.organizationId },
			},
		}),
	);
	expect(result).toMatchObject({
		identifier: "ADR-001",
		status: "PROPOSED",
		ownerUserId: null,
		sourceMetadata: {
			workItem: target,
			originalText: source.text,
			sourceRevision: source.sourceRevision,
			transcriptRef: row.transcriptId,
		},
	});
	expect(tx.architectureDecisionVersion.create).toHaveBeenCalledWith({
		data: expect.objectContaining({
			version: 1,
			architectureDecisionId: result?.id,
			decision: source.text,
			status: "PROPOSED",
			organizationId: source.organizationId,
		}),
	});
});
it("rechecks the excerpt after an identifier race before attempting another insert", async () => {
	tx.architectureDecision.create.mockRejectedValueOnce({ code: "P2002" });
	tx.projectMeetingTranscript.findFirst
		.mockResolvedValueOnce(row)
		.mockResolvedValueOnce({
			...row,
			extractedDecisions: [{ text: "Replacement" }],
		});
	expect(await captureMeetingDecision(source)).toBeNull();
	expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
	expect(tx.architectureDecision.create).toHaveBeenCalledTimes(1);
	expect(tx.architectureDecisionVersion.create).not.toHaveBeenCalled();
});
it("refuses both writes when the tenant-scoped source lock no longer matches", async () => {
	tx.$queryRaw.mockResolvedValue([]);
	expect(await captureMeetingDecision(source)).toBeNull();
	expect(await dismissMeetingDecision(source)).toBe(false);
	expect(tx.projectMeetingTranscript.findFirst).not.toHaveBeenCalled();
});
it("keeps older conversions without an excerpt and recognizes moved captures by their text", async () => {
	for (const metadata of [
		{ decisionIndex: 0 },
		{ decisionIndex: 1, originalText: source.text },
	]) {
		tx.architectureDecision.findMany.mockResolvedValue([
			{
				sourceMetadata: {
					transcriptId: source.transcriptId,
					...metadata,
				},
			},
		]);
		expect(await captureMeetingDecision(source)).toBeNull();
		expect(await dismissMeetingDecision(source)).toBe(false);
	}
	expect(tx.architectureDecision.create).not.toHaveBeenCalled();
	expect(tx.projectMeetingTranscript.update).not.toHaveBeenCalled();
});
it("only appends a new dismissal once and rejects a later conversion", async () => {
	expect(await dismissMeetingDecision(source)).toBe(true);
	expect(tx.projectMeetingTranscript.update).toHaveBeenCalledWith({
		where: {
			id: source.transcriptId,
			projectId: source.projectId,
			organizationId: source.organizationId,
		},
		data: { dismissedDecisionIndexes: { push: 0 } },
	});
	tx.projectMeetingTranscript.findFirst.mockResolvedValue({
		...row,
		dismissedDecisionIndexes: [0],
	});
	expect(await dismissMeetingDecision(source)).toBe(true);
	expect(tx.projectMeetingTranscript.update).toHaveBeenCalledTimes(1);
	expect(await captureMeetingDecision(source)).toBeNull();
});
