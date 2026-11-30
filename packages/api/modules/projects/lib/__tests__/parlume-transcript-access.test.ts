import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	sessionFindFirst: vi.fn(),
	sessionFindMany: vi.fn(),
	hasPermission: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	db: {
		parlumeMeetingSession: {
			findFirst: (...args: unknown[]) => mocks.sessionFindFirst(...args),
			findMany: (...args: unknown[]) => mocks.sessionFindMany(...args),
		},
	},
}));

vi.mock("../../../../orpc/procedures", () => ({
	Permissions: {
		PROJECT_READ: "project:read",
		PROJECT_MEMBERS_MANAGE: "members:manage",
	},
	userHasProjectPermission: (...args: unknown[]) =>
		mocks.hasPermission(...args),
}));

const {
	canDeleteParlumeSession,
	canReadParlumeTranscript,
	PARLUME_TRANSCRIPT_WITHHELD,
	parlumeTranscriptNotice,
	resolveParlumeTranscriptAccess,
	withheldParlumeTranscriptIds,
	withoutWithheldParlumeTranscripts,
} = await import("../parlume-transcript-access");

/** The permissions this reader holds on the project. */
function holds(...permissions: string[]) {
	mocks.hasPermission.mockImplementation(
		async ({ permission }: { permission: string }) =>
			permissions.includes(permission),
	);
}

beforeEach(() => {
	vi.resetAllMocks();
	holds("project:read");
	mocks.sessionFindMany.mockResolvedValue([]);
});

describe("canReadParlumeTranscript", () => {
	const input = { projectId: "project-1", attendeeUserIds: ["attendee-1"] };

	it("lets a verified attendee who still reads the project read it", async () => {
		await expect(
			canReadParlumeTranscript({ ...input, userId: "attendee-1" }),
		).resolves.toBe(true);
		expect(mocks.hasPermission).toHaveBeenCalledWith({
			userId: "attendee-1",
			projectId: "project-1",
			permission: "project:read",
		});
	});

	it("keeps it from an attendee who no longer reads the project", async () => {
		holds();

		await expect(
			canReadParlumeTranscript({ ...input, userId: "attendee-1" }),
		).resolves.toBe(false);
	});

	it("keeps it from a project manager who was not in the meeting, without asking about their role", async () => {
		holds("project:read", "members:manage");

		await expect(
			canReadParlumeTranscript({ ...input, userId: "manager-1" }),
		).resolves.toBe(false);
		expect(mocks.hasPermission).not.toHaveBeenCalled();
	});

	it("keeps it from everyone when Fabric confirmed no attendee, as in a channel meeting", async () => {
		await expect(
			canReadParlumeTranscript({
				projectId: "project-1",
				attendeeUserIds: [],
				userId: "inviter-1",
			}),
		).resolves.toBe(false);
	});
});

describe("canDeleteParlumeSession", () => {
	it("lets the inviter and a manager delete, and no other attendee", async () => {
		const input = { projectId: "project-1", inviterId: "inviter-1" };

		await expect(
			canDeleteParlumeSession({ ...input, userId: "inviter-1" }),
		).resolves.toBe(true);
		await expect(
			canDeleteParlumeSession({ ...input, userId: "attendee-1" }),
		).resolves.toBe(false);
		holds("project:read", "members:manage");
		await expect(
			canDeleteParlumeSession({ ...input, userId: "manager-1" }),
		).resolves.toBe(true);
	});
});

describe("resolveParlumeTranscriptAccess", () => {
	const input = {
		projectId: "project-1",
		userId: "reader-1",
		contextId: "context-1",
	};

	it("is null for a context that is not a Parlume transcript", async () => {
		mocks.sessionFindFirst.mockResolvedValue(null);

		await expect(resolveParlumeTranscriptAccess(input)).resolves.toBeNull();
		expect(mocks.sessionFindFirst).toHaveBeenCalledWith({
			where: { projectId: "project-1", transcriptContextId: "context-1" },
			select: { transcriptDeletedAt: true, attendeeUserIds: true },
		});
	});

	it("shows an attendee the transcript", async () => {
		mocks.sessionFindFirst.mockResolvedValue({
			transcriptDeletedAt: null,
			attendeeUserIds: ["reader-1"],
		});

		await expect(resolveParlumeTranscriptAccess(input)).resolves.toBe(
			"readable",
		);
	});

	it("withholds it from a project reader who was not in the meeting", async () => {
		mocks.sessionFindFirst.mockResolvedValue({
			transcriptDeletedAt: null,
			attendeeUserIds: ["attendee-1"],
		});

		await expect(resolveParlumeTranscriptAccess(input)).resolves.toBe(
			"withheld",
		);
	});

	it("says a transcript was deleted, whoever asks", async () => {
		mocks.sessionFindFirst.mockResolvedValue({
			transcriptDeletedAt: new Date("2026-10-01T10:00:00Z"),
			attendeeUserIds: ["reader-1"],
		});

		await expect(resolveParlumeTranscriptAccess(input)).resolves.toBe(
			"deleted",
		);
	});
});

describe("parlumeTranscriptNotice", () => {
	it("says nothing when the transcript is shown", () => {
		expect(parlumeTranscriptNotice(null)).toBeNull();
		expect(parlumeTranscriptNotice("readable")).toBeNull();
	});

	it("says who may read a withheld transcript, and that a deleted one is gone", () => {
		expect(parlumeTranscriptNotice("withheld")).toBe(
			PARLUME_TRANSCRIPT_WITHHELD,
		);
		expect(PARLUME_TRANSCRIPT_WITHHELD).toContain(
			"Only the people who were in this meeting",
		);
		expect(parlumeTranscriptNotice("deleted")).toContain("was deleted");
	});
});

describe("withheldParlumeTranscriptIds", () => {
	it("names the transcript of every meeting the reader was not in, whatever their role", async () => {
		mocks.sessionFindMany.mockResolvedValue([
			{ transcriptContextId: "other-transcript" },
		]);
		holds("project:read", "members:manage");

		await expect(
			withheldParlumeTranscriptIds({
				projectId: "project-1",
				userId: "reader-1",
			}),
		).resolves.toEqual(new Set(["other-transcript"]));
		expect(mocks.sessionFindMany).toHaveBeenCalledWith({
			where: {
				projectId: "project-1",
				transcriptContextId: { not: null },
				NOT: { attendeeUserIds: { has: "reader-1" } },
			},
			select: { transcriptContextId: true },
		});
		expect(mocks.hasPermission).not.toHaveBeenCalled();
	});
});

describe("withoutWithheldParlumeTranscripts", () => {
	it("leaves out the transcripts of meetings the reader was not in", async () => {
		mocks.sessionFindMany.mockResolvedValue([
			{ transcriptContextId: "other-transcript" },
		]);

		await expect(
			withoutWithheldParlumeTranscripts(
				[
					{ id: "document-1" },
					{ id: "attended-transcript" },
					{ id: "other-transcript" },
				],
				{ projectId: "project-1", userId: "reader-1" },
			),
		).resolves.toEqual([
			{ id: "document-1" },
			{ id: "attended-transcript" },
		]);
	});
});
