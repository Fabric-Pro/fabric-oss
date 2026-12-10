import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	integration: vi.fn(),
	ownIntegration: vi.fn(),
	connection: vi.fn(),
	graph: vi.fn(),
	userFindFirst: vi.fn(),
	mayRead: vi.fn(),
	pendingInvitation: vi.fn(),
	allowanceFindFirst: vi.fn(),
	log: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	db: {
		user: {
			findFirst: (...args: unknown[]) => mocks.userFindFirst(...args),
		},
		parlumeAttendeeAllowance: {
			findFirst: (...args: unknown[]) =>
				mocks.allowanceFindFirst(...args),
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

// Only the two pure helpers are real; loading the whole Microsoft module
// would pull in AI and payments setup that this test does not need.
vi.mock("@repo/integrations/microsoft", async () => ({
	isShortTeamsMeetingUrl: (
		await import(
			"../../../../../integrations/src/microsoft/parlume-channel"
		)
	).isShortTeamsMeetingUrl,
	extractChannelThreadId: (
		await import(
			"../../../../../integrations/src/microsoft/stream-transcript"
		)
	).extractChannelThreadId,
	executeMicrosoftTeamsTool: (...args: unknown[]) => mocks.graph(...args),
}));

vi.mock("../parlume-attendee-standing", () => ({
	activeParlumeAllowanceWhere: (now: Date) => ({
		grantedAt: { not: null },
		expiresAt: { gt: now },
	}),
	mayReadParlumeProject: (...args: unknown[]) => mocks.mayRead(...args),
	findPendingParlumeInvitation: (...args: unknown[]) =>
		mocks.pendingInvitation(...args),
}));

vi.mock("../parlume-log", () => ({
	parlumeLog: (...args: unknown[]) => mocks.log(...args),
}));

const { confirmParlumeAttendee, isParlumeChannelMeeting } = await import(
	"../parlume-attendee-access"
);

const session = {
	id: "session-1",
	projectId: "project-1",
	organizationId: "org-1",
	userId: "inviter-1",
};
const objectId = "00000000-0000-4000-8000-000000000001";
const inviterObjectId = "00000000-0000-4000-8000-0000000000aa";
const signedIn = {
	id: `8:orgid:${objectId}`,
	userId: null,
	name: "Dev One",
};

beforeEach(() => {
	vi.resetAllMocks();
	mocks.integration.mockResolvedValue({ id: "integration-1" });
	mocks.ownIntegration.mockResolvedValue({ id: "integration-1" });
	mocks.connection.mockResolvedValue({
		settings: { oderId: inviterObjectId, login: "dev@example.com" },
	});
	mocks.graph.mockResolvedValue({ emails: ["dev@example.com"] });
	mocks.userFindFirst.mockResolvedValue({ id: "user-2" });
	mocks.mayRead.mockResolvedValue(true);
	mocks.pendingInvitation.mockResolvedValue(null);
	mocks.allowanceFindFirst.mockResolvedValue(null);
});

describe("confirmParlumeAttendee", () => {
	it("confirms a signed-in participant through the inviter's Teams connection and project read", async () => {
		await expect(
			confirmParlumeAttendee({ session, participant: signedIn }),
		).resolves.toEqual({ kind: "reader", userId: "user-2" });
		expect(mocks.integration).toHaveBeenCalledWith(
			"MICROSOFT_GRAPH",
			"inviter-1",
			"org-1",
		);
		expect(mocks.graph).toHaveBeenCalledWith(
			"parlume_channel",
			{ kind: "user", userId: objectId },
			"inviter-1",
			"org-1",
			"integration-1",
		);
		expect(mocks.userFindFirst).toHaveBeenCalledWith({
			where: {
				emailVerified: true,
				OR: [
					{
						email: {
							equals: "dev@example.com",
							mode: "insensitive",
						},
					},
				],
			},
			select: { id: true },
		});
		expect(mocks.mayRead).toHaveBeenCalledWith({
			userId: "user-2",
			projectId: "project-1",
		});
	});

	it("reads the object id from Attendee's user id when the participant id is not one", async () => {
		await confirmParlumeAttendee({
			session,
			participant: {
				id: "participant-7",
				userId: `8:orgid:${objectId}`,
				name: "Dev One",
			},
		});

		expect(mocks.graph).toHaveBeenCalledWith(
			"parlume_channel",
			{ kind: "user", userId: objectId },
			"inviter-1",
			"org-1",
			"integration-1",
		);
	});

	// An expired Teams token must not make Parlume refuse its own inviter.
	it("knows the inviter by their own Teams connection, without a Graph call, and still checks project read", async () => {
		mocks.graph.mockRejectedValue(new Error("token expired"));

		await expect(
			confirmParlumeAttendee({
				session,
				participant: {
					id: `8:orgid:${inviterObjectId.toUpperCase()}`,
					userId: null,
					name: "Dev One",
				},
			}),
		).resolves.toEqual({ kind: "reader", userId: "inviter-1" });
		expect(mocks.ownIntegration).toHaveBeenCalledWith(
			"MICROSOFT_GRAPH",
			"inviter-1",
			"org-1",
		);
		expect(mocks.connection).toHaveBeenCalledWith({
			where: { id: "integration-1" },
			select: { settings: true },
		});
		expect(mocks.graph).not.toHaveBeenCalled();
		expect(mocks.mayRead).toHaveBeenCalledWith({
			userId: "inviter-1",
			projectId: "project-1",
		});
	});

	it("looks the participant up when the inviter has no own connection on record", async () => {
		mocks.ownIntegration.mockResolvedValue(null);

		await expect(
			confirmParlumeAttendee({ session, participant: signedIn }),
		).resolves.toEqual({ kind: "reader", userId: "user-2" });
		expect(mocks.connection).not.toHaveBeenCalled();
		expect(mocks.graph).toHaveBeenCalled();
	});

	it("refuses a Fabric user without project read", async () => {
		mocks.mayRead.mockResolvedValue(false);

		await expect(
			confirmParlumeAttendee({ session, participant: signedIn }),
		).resolves.toBeNull();
	});

	it.each([
		[
			"an anonymous participant",
			{ id: "8:teamsvisitor:guest-1", userId: null, name: "Visitor" },
		],
		[
			"a participant Teams labels as a guest",
			{ id: `8:orgid:${objectId}`, userId: null, name: "Sam (Guest)" },
		],
		[
			"a participant without an object id",
			{ id: "participant-7", userId: null, name: "Dev One" },
		],
	])("refuses %s without a lookup", async (_, participant) => {
		await expect(
			confirmParlumeAttendee({ session, participant }),
		).resolves.toBeNull();
		expect(mocks.allowanceFindFirst).toHaveBeenCalledWith({
			where: {
				sessionId: "session-1",
				participantId: participant.id,
				grantedAt: { not: null },
				expiresAt: { gt: expect.any(Date) },
			},
			select: { id: true },
		});
		expect(mocks.graph).not.toHaveBeenCalled();
		expect(mocks.pendingInvitation).not.toHaveBeenCalled();
	});

	it("admits an external guest through an allowance for this exact participant in this session, before any guest refusal", async () => {
		mocks.allowanceFindFirst.mockResolvedValue({ id: "allowance-1" });
		const visitor = {
			id: "8:teamsvisitor:guest-1",
			userId: null,
			name: "Visitor (Guest)",
		};

		await expect(
			confirmParlumeAttendee({ session, participant: visitor }),
		).resolves.toEqual({ kind: "allowance", allowanceId: "allowance-1" });
		expect(mocks.allowanceFindFirst).toHaveBeenCalledWith({
			where: {
				sessionId: "session-1",
				participantId: "8:teamsvisitor:guest-1",
				grantedAt: { not: null },
				expiresAt: { gt: expect.any(Date) },
			},
			select: { id: true },
		});
		expect(mocks.graph).not.toHaveBeenCalled();
		expect(mocks.mayRead).not.toHaveBeenCalled();
	});

	it("does not carry an allowance from another session: it looks up only this session's", async () => {
		await confirmParlumeAttendee({
			session: { ...session, id: "session-2" },
			participant: signedIn,
		});

		expect(mocks.allowanceFindFirst).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({
					sessionId: "session-2",
					participantId: signedIn.id,
				}),
			}),
		);
	});

	it("after a rejoin, admits only the one of two refused participants who was allowed", async () => {
		const allowed = {
			id: "8:teamsvisitor:guest-1",
			userId: null,
			name: "Visitor One (Guest)",
		};
		const stillRefused = {
			id: "8:teamsvisitor:guest-2",
			userId: null,
			name: "Visitor Two (Guest)",
		};
		mocks.allowanceFindFirst.mockImplementation(
			async ({
				where,
			}: {
				where: { sessionId: string; participantId: string };
			}) =>
				where.sessionId === "session-2" &&
				where.participantId === allowed.id
					? { id: "allowance-1" }
					: null,
		);
		const rejoined = { ...session, id: "session-2" };

		await expect(
			confirmParlumeAttendee({ session: rejoined, participant: allowed }),
		).resolves.toEqual({ kind: "allowance", allowanceId: "allowance-1" });
		await expect(
			confirmParlumeAttendee({
				session: rejoined,
				participant: stillRefused,
			}),
		).resolves.toBeNull();
		expect(mocks.graph).not.toHaveBeenCalled();
	});

	it("qualifies a participant with no Fabric account through a pending invitation to this project, without acceptance", async () => {
		mocks.userFindFirst.mockResolvedValue(null);
		mocks.pendingInvitation.mockResolvedValue("invitation-1");

		await expect(
			confirmParlumeAttendee({ session, participant: signedIn }),
		).resolves.toEqual({
			kind: "invitation",
			invitationId: "invitation-1",
			userId: null,
		});
		expect(mocks.pendingInvitation).toHaveBeenCalledWith({
			projectId: "project-1",
			emails: ["dev@example.com"],
		});
		expect(mocks.mayRead).not.toHaveBeenCalled();
	});

	it("qualifies a Fabric user without project read through a pending invitation to this project", async () => {
		mocks.mayRead.mockResolvedValue(false);
		mocks.pendingInvitation.mockResolvedValue("invitation-1");

		await expect(
			confirmParlumeAttendee({ session, participant: signedIn }),
		).resolves.toEqual({
			kind: "invitation",
			invitationId: "invitation-1",
			// Kept so the access this account gains outlasts the invitation.
			userId: "user-2",
		});
		expect(mocks.mayRead).toHaveBeenCalledWith({
			userId: "user-2",
			projectId: "project-1",
		});
	});

	it("matches an invitation only by the addresses Microsoft holds for that participant's own object id", async () => {
		mocks.userFindFirst.mockResolvedValue(null);
		mocks.graph.mockResolvedValue({ emails: ["dev.one@example.com"] });

		await confirmParlumeAttendee({
			session,
			participant: {
				id: `8:orgid:${objectId}`,
				userId: null,
				name: "Dev Two dev.two@example.com",
			},
		});

		expect(mocks.graph).toHaveBeenCalledWith(
			"parlume_channel",
			{ kind: "user", userId: objectId },
			"inviter-1",
			"org-1",
			"integration-1",
		);
		// Never the display name, nor another person's address.
		expect(mocks.pendingInvitation).toHaveBeenCalledTimes(1);
		expect(mocks.pendingInvitation).toHaveBeenCalledWith({
			projectId: "project-1",
			emails: ["dev.one@example.com"],
		});
	});

	it("does not look for an invitation once the participant reads the project", async () => {
		mocks.pendingInvitation.mockResolvedValue("invitation-1");

		await expect(
			confirmParlumeAttendee({ session, participant: signedIn }),
		).resolves.toEqual({ kind: "reader", userId: "user-2" });
		expect(mocks.pendingInvitation).not.toHaveBeenCalled();
	});

	it("refuses when the inviter has no Teams connection", async () => {
		mocks.integration.mockResolvedValue(null);

		await expect(
			confirmParlumeAttendee({ session, participant: signedIn }),
		).resolves.toBeNull();
		expect(mocks.graph).not.toHaveBeenCalled();
	});

	it("refuses someone who is no Fabric user with a verified address and holds no pending invitation", async () => {
		mocks.userFindFirst.mockResolvedValue(null);

		await expect(
			confirmParlumeAttendee({ session, participant: signedIn }),
		).resolves.toBeNull();

		mocks.graph.mockResolvedValue({ emails: [] });
		await expect(
			confirmParlumeAttendee({ session, participant: signedIn }),
		).resolves.toBeNull();
		expect(mocks.mayRead).not.toHaveBeenCalled();
	});

	it("fails closed when the lookup fails, and logs no address", async () => {
		mocks.graph.mockRejectedValue(
			new Error("Microsoft user lookup failed (HTTP 404)."),
		);

		await expect(
			confirmParlumeAttendee({ session, participant: signedIn }),
		).resolves.toBeNull();
		expect(mocks.log).toHaveBeenCalledWith(
			"warn",
			"attendee.lookup_failed",
			{ error: "Microsoft user lookup failed (HTTP 404)." },
		);
	});
});

describe("isParlumeChannelMeeting", () => {
	const ordinary = {
		meetingUrl:
			"https://teams.microsoft.com/l/meetup-join/19%3Ameeting_example%40thread.v2/0",
		channelId: null,
		channelRootMessageId: null,
		channelChatStatus: "ATTENDEE",
	};

	it("counts a channel thread, a bound channel and an unresolved short link", () => {
		expect(isParlumeChannelMeeting(ordinary)).toBe(false);
		expect(
			isParlumeChannelMeeting({
				...ordinary,
				meetingUrl:
					"https://teams.microsoft.com/l/meetup-join/19%3Aexample%40thread.tacv2/1700000000000",
				channelChatStatus: "PENDING",
			}),
		).toBe(true);
		expect(
			isParlumeChannelMeeting({
				...ordinary,
				channelId: "19:example@thread.tacv2",
			}),
		).toBe(true);
		expect(
			isParlumeChannelMeeting({
				...ordinary,
				meetingUrl: "https://teams.microsoft.com/meet/1234567890123",
				channelChatStatus: "UNRESOLVED",
			}),
		).toBe(true);
		expect(
			isParlumeChannelMeeting({
				...ordinary,
				meetingUrl: "https://teams.microsoft.com/meet/1234567890123",
			}),
		).toBe(false);
	});
});
