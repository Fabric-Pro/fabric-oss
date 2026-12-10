import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	integration: vi.fn(),
	ownIntegration: vi.fn(),
	connection: vi.fn(),
	participants: vi.fn(),
	userEmails: vi.fn(),
	userFindFirst: vi.fn(),
	mayRead: vi.fn(),
	pendingInvitation: vi.fn(),
	log: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	db: {
		user: {
			findFirst: (...args: unknown[]) => mocks.userFindFirst(...args),
		},
		workflowIntegration: {
			findUnique: (...args: unknown[]) => mocks.connection(...args),
		},
	},
	resolveWorkflowIntegrationForProvider: (...args: unknown[]) =>
		mocks.integration(...args),
	resolveOwnWorkflowIntegrationForProvider: (...args: unknown[]) =>
		mocks.ownIntegration(...args),
}));

// Only the pure helpers are real; loading the whole Microsoft module would
// pull in AI and payments setup that this test does not need.
vi.mock("@repo/integrations/microsoft", async () => ({
	...(await (async () => {
		const channel = await import(
			"../../../../../integrations/src/microsoft/parlume-channel"
		);
		return {
			isShortTeamsMeetingUrl: channel.isShortTeamsMeetingUrl,
			MAX_MEETING_PARTICIPANTS: channel.MAX_MEETING_PARTICIPANTS,
			parlumeMeetingParticipantSchema:
				channel.parlumeMeetingParticipantSchema,
		};
	})()),
	extractChannelThreadId: (
		await import(
			"../../../../../integrations/src/microsoft/stream-transcript"
		)
	).extractChannelThreadId,
	executeMicrosoftTeamsTool: (
		_method: string,
		args: { kind: string; userId?: string },
	) =>
		args.kind === "participants"
			? mocks.participants(args)
			: mocks.userEmails(args.userId),
}));

vi.mock("../parlume-attendee-standing", () => ({
	mayReadParlumeProject: (...args: unknown[]) => mocks.mayRead(...args),
	findPendingParlumeInvitation: (...args: unknown[]) =>
		mocks.pendingInvitation(...args),
}));

vi.mock("../parlume-log", () => ({
	parlumeLog: (...args: unknown[]) => mocks.log(...args),
}));

const { assessParlumeAudience } = await import("../parlume-audience");

const meetingUrl =
	"https://teams.microsoft.com/l/meetup-join/19%3ameeting_example%40thread.v2/0";
const channelUrl = `https://teams.microsoft.com/l/meetup-join/${encodeURIComponent("19:example@thread.tacv2")}/1700000000000`;
const input = {
	projectId: "project-1",
	organizationId: "org-1",
	userId: "inviter-1",
	meetingUrl,
};
const inviterObjectId = "00000000-0000-4000-8000-0000000000aa";
const readerObjectId = "00000000-0000-4000-8000-000000000001";
const invitedObjectId = "00000000-0000-4000-8000-000000000002";
const outsiderObjectId = "00000000-0000-4000-8000-000000000003";

function person(
	objectId: string | null,
	name: string | null,
	options: { tenantId?: string; organizer?: boolean; upn?: string } = {},
) {
	return {
		objectId,
		tenantId: options.tenantId ?? "example-tenant",
		upn: options.upn ?? null,
		name,
		organizer: options.organizer ?? false,
	};
}

function meeting(participants: ReturnType<typeof person>[]) {
	return { found: true, joinUrl: meetingUrl, participants };
}

const emailsByObjectId: Record<string, string[]> = {
	[readerObjectId]: ["reader@example.com"],
	[invitedObjectId]: ["invited@example.com"],
	[outsiderObjectId]: ["outsider@example.com"],
};
const userByEmail: Record<string, string> = {
	"reader@example.com": "user-reader",
	"outsider@example.com": "user-outsider",
};

beforeEach(() => {
	vi.resetAllMocks();
	mocks.integration.mockResolvedValue({ id: "integration-1" });
	mocks.ownIntegration.mockResolvedValue({ id: "integration-1" });
	mocks.connection.mockResolvedValue({
		settings: { oderId: inviterObjectId },
	});
	mocks.userEmails.mockImplementation(async (objectId: string) => ({
		emails: emailsByObjectId[objectId] ?? [],
	}));
	mocks.userFindFirst.mockImplementation(
		async (query: { where: { OR: { email: { equals: string } }[] } }) => {
			const id = userByEmail[query.where.OR[0].email.equals];
			return id ? { id } : null;
		},
	);
	mocks.mayRead.mockImplementation(
		async ({ userId }: { userId: string }) =>
			userId === "inviter-1" || userId === "user-reader",
	);
	mocks.pendingInvitation.mockImplementation(
		async ({ emails }: { emails: string[] }) =>
			emails.includes("invited@example.com") ? "invitation-1" : null,
	);
});

describe("assessParlumeAudience", () => {
	it("lists only the invited people Parlume would leave for, by the live check's own rules", async () => {
		mocks.participants.mockResolvedValue(
			meeting([
				person(inviterObjectId, "Dev One", { organizer: true }),
				person(readerObjectId, "Dev Two"),
				person(invitedObjectId, "Dev Three"),
				person(outsiderObjectId, "Dev Four"),
			]),
		);

		await expect(assessParlumeAudience(input)).resolves.toEqual({
			complete: true,
			incompleteReason: null,
			restricted: [{ name: "Dev Four", reason: "no_access" }],
			checked: 4,
		});
		expect(mocks.participants).toHaveBeenCalledWith({
			kind: "participants",
			meetingUrl,
		});
		// The inviter is known by their own connection, with no lookup.
		expect(mocks.userEmails).not.toHaveBeenCalledWith(inviterObjectId);
	});

	it("does not list someone whose invitation to the project is pending", async () => {
		mocks.participants.mockResolvedValue(
			meeting([person(invitedObjectId, "Dev Three")]),
		);

		const result = await assessParlumeAudience(input);

		expect(result.restricted).toEqual([]);
		expect(result.complete).toBe(true);
		expect(mocks.pendingInvitation).toHaveBeenCalledWith({
			projectId: "project-1",
			emails: ["invited@example.com"],
		});
	});

	it("lists someone whose invitation was withdrawn", async () => {
		// A withdrawn invitation is deleted, so none is found.
		mocks.pendingInvitation.mockResolvedValue(null);
		mocks.participants.mockResolvedValue(
			meeting([person(invitedObjectId, "Dev Three")]),
		);

		await expect(assessParlumeAudience(input)).resolves.toMatchObject({
			complete: true,
			restricted: [{ name: "Dev Three", reason: "no_access" }],
		});
	});

	it("lists people outside the inviter's Microsoft organization, or invited by address alone, as outside it", async () => {
		mocks.participants.mockResolvedValue(
			meeting([
				person(inviterObjectId, "Dev One", { organizer: true }),
				person(outsiderObjectId, "Dev Four", {
					tenantId: "other-tenant",
				}),
				person(null, null, { upn: "guest@example.org" }),
			]),
		);

		await expect(assessParlumeAudience(input)).resolves.toEqual({
			complete: true,
			incompleteReason: null,
			restricted: [
				{ name: "Dev Four", reason: "external" },
				{ name: "guest@example.org", reason: "external" },
			],
			checked: 3,
		});
		expect(mocks.userEmails).not.toHaveBeenCalled();
	});

	it("lists the inviter when they cannot read the project", async () => {
		mocks.mayRead.mockResolvedValue(false);
		mocks.participants.mockResolvedValue(
			meeting([person(inviterObjectId, "Dev One", { organizer: true })]),
		);

		await expect(assessParlumeAudience(input)).resolves.toMatchObject({
			restricted: [{ name: "Dev One", reason: "no_access" }],
		});
	});

	it("is incomplete for a channel meeting, without reading it", async () => {
		await expect(
			assessParlumeAudience({ ...input, meetingUrl: channelUrl }),
		).resolves.toEqual({
			complete: false,
			incompleteReason: "channel",
			restricted: [],
			checked: 0,
		});
		expect(mocks.participants).not.toHaveBeenCalled();
	});

	it("is incomplete for a short link that resolves to a channel meeting", async () => {
		mocks.participants.mockResolvedValue({
			found: true,
			joinUrl: channelUrl,
			participants: [person(readerObjectId, "Dev Two")],
		});

		await expect(
			assessParlumeAudience({
				...input,
				meetingUrl: "https://teams.microsoft.com/meet/1234567890123",
			}),
		).resolves.toMatchObject({
			complete: false,
			incompleteReason: "channel",
		});
	});

	it("is incomplete when Microsoft does not know the meeting", async () => {
		mocks.participants.mockResolvedValue({
			found: false,
			joinUrl: meetingUrl,
			participants: [],
		});

		await expect(assessParlumeAudience(input)).resolves.toEqual({
			complete: false,
			incompleteReason: "not_found",
			restricted: [],
			checked: 0,
		});
	});

	it("is incomplete, never verified, when the lookup fails or no connection exists", async () => {
		mocks.participants.mockRejectedValue(new Error("HTTP 403"));

		await expect(assessParlumeAudience(input)).resolves.toMatchObject({
			complete: false,
			incompleteReason: "lookup_failed",
		});
		expect(mocks.log).toHaveBeenCalledWith(
			"warn",
			"audience.lookup_failed",
			{ error: "HTTP 403" },
		);

		mocks.integration.mockResolvedValue(null);
		await expect(assessParlumeAudience(input)).resolves.toMatchObject({
			complete: false,
			incompleteReason: "lookup_failed",
		});
	});

	it("is incomplete when one person cannot be looked up, and still lists the others", async () => {
		mocks.participants.mockResolvedValue(
			meeting([
				person(readerObjectId, "Dev Two"),
				person(outsiderObjectId, "Dev Four"),
			]),
		);
		mocks.userEmails.mockImplementation(async (objectId: string) => {
			if (objectId === readerObjectId) {
				throw new Error("HTTP 404");
			}
			return { emails: emailsByObjectId[objectId] ?? [] };
		});

		await expect(assessParlumeAudience(input)).resolves.toEqual({
			complete: false,
			incompleteReason: "lookup_failed",
			restricted: [{ name: "Dev Four", reason: "no_access" }],
			checked: 2,
		});
	});

	it("is incomplete for a meeting that invites more people than it checks", async () => {
		mocks.participants.mockResolvedValue(
			meeting(
				Array.from({ length: 201 }, (_, index) =>
					person(
						`00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
						`Person ${index}`,
					),
				),
			),
		);

		await expect(assessParlumeAudience(input)).resolves.toMatchObject({
			complete: false,
			incompleteReason: "too_many",
		});
		expect(mocks.userEmails).not.toHaveBeenCalled();
	});

	it("counts a list the lookup cut short as too many, even when duplicates would bring it under the cap", async () => {
		const organizer = person(
			"00000000-0000-4000-8000-0000000000aa",
			"Organizer",
		);
		mocks.participants.mockResolvedValue(
			meeting([
				{ ...organizer, organizer: true },
				organizer,
				...Array.from({ length: 199 }, (_, index) =>
					person(
						`00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
						`Person ${index}`,
					),
				),
			]),
		);

		await expect(assessParlumeAudience(input)).resolves.toMatchObject({
			complete: false,
			incompleteReason: "too_many",
		});
		expect(mocks.userEmails).not.toHaveBeenCalled();
	});
});
