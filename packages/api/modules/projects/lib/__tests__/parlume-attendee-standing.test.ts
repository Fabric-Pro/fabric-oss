import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	hasPermission: vi.fn(),
	userFindUnique: vi.fn(),
	userFindFirst: vi.fn(),
	invitationFindFirst: vi.fn(),
	allowanceFindFirst: vi.fn(),
	executeRaw: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	db: {
		user: {
			findUnique: (...args: unknown[]) => mocks.userFindUnique(...args),
			findFirst: (...args: unknown[]) => mocks.userFindFirst(...args),
		},
		projectInvitation: {
			findFirst: (...args: unknown[]) =>
				mocks.invitationFindFirst(...args),
		},
		parlumeAttendeeAllowance: {
			findFirst: (...args: unknown[]) =>
				mocks.allowanceFindFirst(...args),
		},
		$executeRaw: (...args: unknown[]) => mocks.executeRaw(...args),
	},
}));

vi.mock("../../../../orpc/middleware/require-permission", () => ({
	userHasProjectPermission: (...args: unknown[]) =>
		mocks.hasPermission(...args),
}));

const {
	activeParlumeAllowanceWhere,
	clearParlumeStandingException,
	findParlumeAttendeeWithoutStanding,
	findPendingParlumeInvitation,
	mayReadParlumeProject,
	PARLUME_PARTICIPANT_FALLBACK_NAME,
	parlumeDepartureNotice,
	parlumeStandingExceptions,
	parlumeStandingKey,
	parseParlumeStandingKey,
	pendingParlumeInvitationWhere,
	printableName,
	recordParlumeStandingException,
} = await import("../parlume-attendee-standing");

const session = { id: "session-1", projectId: "project-1" };

beforeEach(() => {
	vi.resetAllMocks();
	mocks.hasPermission.mockResolvedValue(true);
	mocks.userFindUnique.mockResolvedValue({ name: "Dana Member" });
	mocks.userFindFirst.mockResolvedValue(null);
	mocks.invitationFindFirst.mockResolvedValue(null);
	mocks.allowanceFindFirst.mockResolvedValue(null);
	mocks.executeRaw.mockResolvedValue(1);
});

describe("mayReadParlumeProject", () => {
	it("asks for project read", async () => {
		await expect(
			mayReadParlumeProject({ userId: "user-1", projectId: "project-1" }),
		).resolves.toBe(true);
		expect(mocks.hasPermission).toHaveBeenCalledWith({
			userId: "user-1",
			projectId: "project-1",
			permission: "project:read",
		});
	});
});

describe("parlumeStandingKey and parseParlumeStandingKey", () => {
	it.each([
		[{ kind: "reader", userId: "user-1" }, "user-1"],
		[
			{ kind: "invitation", invitationId: "invitation-1", userId: null },
			"invitation:invitation-1",
		],
		[
			{
				kind: "invitation",
				invitationId: "invitation-1",
				userId: "user-2",
			},
			"invitation:invitation-1:user-2",
		],
		[
			{ kind: "allowance", allowanceId: "allowance-1" },
			"allowance:allowance-1",
		],
	] as const)("keys %o as %s and reads it back", (standing, key) => {
		expect(parlumeStandingKey(standing)).toBe(key);
		expect(parseParlumeStandingKey(key)).toEqual(standing);
	});

	it.each([
		"",
		"invitation:",
		"invitation:invitation-1:",
		"invitation:invitation-1:user-2:extra",
		"allowance:",
		"other:thing-1",
		"8:orgid:00000000-0000-4000-8000-000000000001",
	])("reads %j as no standing Fabric issued", (key) => {
		expect(parseParlumeStandingKey(key)).toBeNull();
	});
});

describe("validity predicates", () => {
	it("holds an allowance only while granted and unexpired at the given time", () => {
		const now = new Date("2026-01-01T00:00:00Z");

		expect(activeParlumeAllowanceWhere(now)).toEqual({
			grantedAt: { not: null },
			expiresAt: { gt: now },
		});
	});

	it("qualifies an invitation only while pending and unexpired at the given time", () => {
		const now = new Date("2026-01-01T00:00:00Z");

		expect(pendingParlumeInvitationWhere(now)).toEqual({
			status: "PENDING",
			expiresAt: { gt: now },
		});
	});
});

describe("findPendingParlumeInvitation", () => {
	it("finds a pending, unexpired invitation to this project only, by the lower-cased addresses", async () => {
		mocks.invitationFindFirst.mockResolvedValue({ id: "invitation-1" });

		await expect(
			findPendingParlumeInvitation({
				projectId: "project-1",
				emails: [" Dev@Example.com ", "dev@example.com", ""],
			}),
		).resolves.toBe("invitation-1");
		expect(mocks.invitationFindFirst).toHaveBeenCalledWith({
			where: {
				projectId: "project-1",
				email: { in: ["dev@example.com"] },
				status: "PENDING",
				expiresAt: { gt: expect.any(Date) },
			},
			select: { id: true },
		});
	});

	it("does not qualify through an invitation to a different project", async () => {
		await expect(
			findPendingParlumeInvitation({
				projectId: "project-2",
				emails: ["dev@example.com"],
			}),
		).resolves.toBeNull();
		expect(mocks.invitationFindFirst).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({ projectId: "project-2" }),
			}),
		);
	});

	it("looks nothing up without an address", async () => {
		await expect(
			findPendingParlumeInvitation({
				projectId: "project-1",
				emails: [],
			}),
		).resolves.toBeNull();
		expect(mocks.invitationFindFirst).not.toHaveBeenCalled();
	});
});

describe("findParlumeAttendeeWithoutStanding", () => {
	it("checks each confirmed attendee once and finds no one while all still read the project", async () => {
		await expect(
			findParlumeAttendeeWithoutStanding({
				session,
				keys: ["user-1", "user-2", "user-1"],
			}),
		).resolves.toBeNull();
		expect(mocks.hasPermission).toHaveBeenCalledTimes(2);
		expect(mocks.userFindUnique).not.toHaveBeenCalled();
	});

	it("names the attendee who lost project read", async () => {
		mocks.hasPermission.mockImplementation(
			async ({ userId }: { userId: string }) => userId !== "user-2",
		);

		await expect(
			findParlumeAttendeeWithoutStanding({
				session,
				keys: ["user-1", "user-2"],
			}),
		).resolves.toEqual({ key: "user-2", name: "Dana Member" });
		expect(mocks.userFindUnique).toHaveBeenCalledWith({
			where: { id: "user-2" },
			select: { name: true },
		});
	});

	it("checks no one when no attendee is confirmed", async () => {
		await expect(
			findParlumeAttendeeWithoutStanding({ session, keys: [] }),
		).resolves.toBeNull();
		expect(mocks.hasPermission).not.toHaveBeenCalled();
	});

	it("keeps a pending, unexpired invitation to this project standing", async () => {
		mocks.invitationFindFirst.mockResolvedValue({
			email: "dev@example.com",
			status: "PENDING",
		});

		await expect(
			findParlumeAttendeeWithoutStanding({
				session,
				keys: ["invitation:invitation-1"],
			}),
		).resolves.toBeNull();
		// Scoped to this project, and only pending-and-unexpired or accepted:
		// an expired, declined or other project's invitation is not found.
		expect(mocks.invitationFindFirst).toHaveBeenCalledWith({
			where: {
				id: "invitation-1",
				projectId: "project-1",
				OR: [
					{ status: "PENDING", expiresAt: { gt: expect.any(Date) } },
					{ status: "ACCEPTED" },
				],
			},
			select: { email: true, status: true },
		});
		expect(mocks.hasPermission).not.toHaveBeenCalled();
	});

	it("loses a withdrawn, expired or declined invitation, which the query does not find", async () => {
		await expect(
			findParlumeAttendeeWithoutStanding({
				session,
				keys: ["invitation:invitation-1"],
			}),
		).resolves.toEqual({ key: "invitation:invitation-1", name: null });
		expect(mocks.userFindFirst).not.toHaveBeenCalled();
	});

	it("tests a pending invitation's expiry against the time of the recheck", async () => {
		const before = Date.now();
		await findParlumeAttendeeWithoutStanding({
			session,
			keys: ["invitation:invitation-1"],
		});

		const [{ where }] = mocks.invitationFindFirst.mock.calls[0] ?? [];
		const pending = where.OR[0];
		expect(pending.status).toBe("PENDING");
		expect(pending.expiresAt.gt.getTime()).toBeGreaterThanOrEqual(before);
		expect(pending.expiresAt.gt.getTime()).toBeLessThanOrEqual(Date.now());
	});

	it("keeps an accepted invitation standing only while its verified account now reads the project", async () => {
		mocks.invitationFindFirst.mockResolvedValue({
			email: "dev@example.com",
			status: "ACCEPTED",
		});
		mocks.userFindFirst.mockResolvedValue({ id: "user-3" });

		await expect(
			findParlumeAttendeeWithoutStanding({
				session,
				keys: ["invitation:invitation-1"],
			}),
		).resolves.toBeNull();
		expect(mocks.userFindFirst).toHaveBeenCalledWith({
			where: {
				emailVerified: true,
				email: { equals: "dev@example.com", mode: "insensitive" },
			},
			select: { id: true },
		});
		expect(mocks.hasPermission).toHaveBeenCalledWith({
			userId: "user-3",
			projectId: "project-1",
			permission: "project:read",
		});

		mocks.hasPermission.mockResolvedValue(false);
		await expect(
			findParlumeAttendeeWithoutStanding({
				session,
				keys: ["invitation:invitation-1"],
			}),
		).resolves.toEqual({ key: "invitation:invitation-1", name: null });

		mocks.userFindFirst.mockResolvedValue(null);
		await expect(
			findParlumeAttendeeWithoutStanding({
				session,
				keys: ["invitation:invitation-1"],
			}),
		).resolves.toEqual({ key: "invitation:invitation-1", name: null });
	});

	it("keeps a reader standing on their own access when an invitation beside them is withdrawn", async () => {
		const lost = await findParlumeAttendeeWithoutStanding({
			session,
			keys: ["user-1", "invitation:invitation-1"],
		});

		expect(lost).toEqual({ key: "invitation:invitation-1", name: null });
		expect(mocks.userFindUnique).not.toHaveBeenCalled();
		expect(mocks.hasPermission).toHaveBeenCalledWith({
			userId: "user-1",
			projectId: "project-1",
			permission: "project:read",
		});
		// The reader alone still stands.
		await expect(
			findParlumeAttendeeWithoutStanding({ session, keys: ["user-1"] }),
		).resolves.toBeNull();
	});

	it("keeps someone whose invitation is withdrawn standing on the access their own account now has", async () => {
		await expect(
			findParlumeAttendeeWithoutStanding({
				session,
				keys: ["invitation:invitation-1:user-2"],
			}),
		).resolves.toBeNull();
		expect(mocks.hasPermission).toHaveBeenCalledWith({
			userId: "user-2",
			projectId: "project-1",
			permission: "project:read",
		});

		mocks.hasPermission.mockResolvedValue(false);
		await expect(
			findParlumeAttendeeWithoutStanding({
				session,
				keys: ["invitation:invitation-1:user-2"],
			}),
		).resolves.toEqual({
			key: "invitation:invitation-1:user-2",
			name: null,
		});
	});

	it("loses someone with no Fabric account once their invitation is withdrawn", async () => {
		await expect(
			findParlumeAttendeeWithoutStanding({
				session,
				keys: ["invitation:invitation-1"],
			}),
		).resolves.toEqual({ key: "invitation:invitation-1", name: null });
		expect(mocks.hasPermission).not.toHaveBeenCalled();
	});

	it.each([
		"other:thing-1",
		"invitation:",
		"invitation:invitation-1:",
		"invitation:invitation-1:user-2:extra",
		"8:orgid:00000000-0000-4000-8000-000000000001",
		"",
	])("loses an unknown or garbled key %j without a lookup", async (key) => {
		await expect(
			findParlumeAttendeeWithoutStanding({ session, keys: [key] }),
		).resolves.toEqual({ key, name: null });
		expect(mocks.hasPermission).not.toHaveBeenCalled();
		expect(mocks.invitationFindFirst).not.toHaveBeenCalled();
		expect(mocks.allowanceFindFirst).not.toHaveBeenCalled();
	});

	it("keeps a granted, unexpired allowance standing for its own session and project", async () => {
		mocks.allowanceFindFirst.mockResolvedValueOnce({ id: "allowance-1" });

		await expect(
			findParlumeAttendeeWithoutStanding({
				session,
				keys: ["allowance:allowance-1"],
			}),
		).resolves.toBeNull();
		expect(mocks.allowanceFindFirst).toHaveBeenCalledTimes(1);
		expect(mocks.allowanceFindFirst).toHaveBeenCalledWith({
			where: {
				id: "allowance-1",
				sessionId: "session-1",
				projectId: "project-1",
				grantedAt: { not: null },
				expiresAt: { gt: expect.any(Date) },
			},
			select: { id: true },
		});
	});

	it("loses an allowance given for another session, which the session-scoped query does not find", async () => {
		await expect(
			findParlumeAttendeeWithoutStanding({
				session: { id: "session-2", projectId: "project-1" },
				keys: ["allowance:allowance-1"],
			}),
		).resolves.toEqual({ key: "allowance:allowance-1", name: null });
		expect(mocks.allowanceFindFirst).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({
					id: "allowance-1",
					sessionId: "session-2",
					projectId: "project-1",
				}),
			}),
		);
	});

	it("loses an expired or ungranted allowance, naming the participant from its own row", async () => {
		mocks.allowanceFindFirst
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce({ participantName: "Visitor (Guest)" });

		await expect(
			findParlumeAttendeeWithoutStanding({
				session,
				keys: ["allowance:allowance-1"],
			}),
		).resolves.toEqual({
			key: "allowance:allowance-1",
			name: "Visitor (Guest)",
		});
		expect(mocks.allowanceFindFirst).toHaveBeenLastCalledWith({
			where: {
				id: "allowance-1",
				sessionId: "session-1",
				projectId: "project-1",
			},
			select: { participantName: true },
		});
	});
});

describe("standing exceptions on the session", () => {
	it("adds one participant's key and printable name in SQL, scoped to the session", async () => {
		await recordParlumeStandingException({
			sessionId: "session-1",
			participantId: "participant-1",
			key: "invitation:invitation-1",
			name: "Sam Lee sam@example.com",
		});

		const [strings, ...values] = mocks.executeRaw.mock.calls[0] ?? [];
		expect(strings.join("?")).toContain(
			"\"standingExceptions\" = \"standingExceptions\" || jsonb_build_object(?::text, jsonb_build_object('key', ?::text, 'name', ?::text))",
		);
		expect(values).toEqual([
			"participant-1",
			"invitation:invitation-1",
			"Sam Lee",
			"session-1",
		]);
	});

	it("stores the fallback name when nothing in the display name is printable", async () => {
		await recordParlumeStandingException({
			sessionId: "session-1",
			participantId: "participant-1",
			key: "allowance:allowance-1",
			name: null,
		});

		const [, ...values] = mocks.executeRaw.mock.calls[0] ?? [];
		expect(values[2]).toBe(PARLUME_PARTICIPANT_FALLBACK_NAME);
	});

	it("removes one participant's key in SQL, scoped to the session", async () => {
		await clearParlumeStandingException({
			sessionId: "session-1",
			participantId: "participant-1",
		});

		const [strings, ...values] = mocks.executeRaw.mock.calls[0] ?? [];
		expect(strings.join("?")).toContain(
			'"standingExceptions" = "standingExceptions" - ',
		);
		expect(values).toEqual(["participant-1", "session-1"]);
	});

	it.each([
		[
			{
				"participant-1": {
					key: "invitation:invitation-1",
					name: "Sam Lee",
				},
				"participant-2": 7,
				"participant-3": "allowance:allowance-1",
				"participant-4": { key: "", name: "Blank Key" },
				"participant-5": { key: "allowance:allowance-2" },
				"participant-6": { key: "allowance:allowance-3", name: null },
			},
			[{ key: "invitation:invitation-1", name: "Sam Lee" }],
		],
		[null, []],
		[[{ key: "invitation:invitation-1", name: "Sam Lee" }], []],
		["invitation:invitation-1", []],
	])(
		"reads the exceptions of %j as %j, skipping malformed entries",
		(value, exceptions) => {
			expect(parlumeStandingExceptions(value)).toEqual(exceptions);
		},
	);
});

describe("parlumeDepartureNotice", () => {
	it("names the person by display name, in one plain paragraph", () => {
		expect(
			parlumeDepartureNotice({ kind: "attendee", name: " Sam Lee " }),
		).toBe(
			"I'm leaving to protect this project's information: I could not confirm that Sam Lee can see this project in Fabric. I answer only when everyone in the meeting can.",
		);
	});

	it.each([
		["Sam Lee sam@example.com", "Sam Lee"],
		["Sam https://example.com/x Lee", "Sam Lee"],
		["Visit example.com now", "Visit now"],
		["www.example.com", "a participant"],
		["EXAMPLE.COM", "a participant"],
		["sam@example.com", "a participant"],
		["Sam example.com.", "Sam"],
		["Sam example.com,", "Sam"],
		["Sam (example.com)", "Sam"],
		["Sam [x](example.com)", "Sam"],
		["Sam example。com", "Sam"],
		["Sam example．com", "Sam"],
		["Dr.Smith Lee", "Dr.Smith Lee"],
		["", "a participant"],
		[null, "a participant"],
	])("prints %s as %s, without a link or an address", (name, shown) => {
		const notice = parlumeDepartureNotice({ kind: "attendee", name });

		expect(notice).toContain(`that ${shown} can see`);
		expect(notice).not.toMatch(/@|https?:|www\.|example\.com/);
	});

	it("says why a channel meeting cannot be answered in", () => {
		expect(parlumeDepartureNotice({ kind: "channel" })).toBe(
			"I'm leaving to protect this project's information: this meeting's chat belongs to a Teams channel, and I cannot check that everyone who reads it can see this project in Fabric.",
		);
	});

	it("ends with a link an editor in the meeting can use to allow the participant, still one paragraph", () => {
		const allowUrl =
			"https://fabric.example/app/example-org/projects/p1/parlume/allow/token-1";

		const notice = parlumeDepartureNotice({
			kind: "allowable",
			name: "Sam Lee sam@example.com",
			allowUrl,
		});

		expect(notice).toBe(
			`I'm leaving to protect this project's information: I could not confirm that Sam Lee can see this project in Fabric. I answer only when everyone in the meeting can. A Fabric Editor or Admin of this project who is in this meeting can allow Sam Lee for this meeting only: [Allow Sam Lee](${allowUrl})`,
		);
		expect(notice).not.toContain("\n");
		expect(notice).not.toContain("@");
	});

	it("keeps a name's brackets out of the link's label", () => {
		const notice = parlumeDepartureNotice({
			kind: "allowable",
			name: "Notetaker [bot]",
			allowUrl: "https://fabric.example/allow/token-1",
		});

		expect(notice).toContain(
			"[Allow Notetaker bot](https://fabric.example/allow/token-1)",
		);
	});
});

describe("printableName", () => {
	it("falls back to the name it is given when nothing printable is left", () => {
		expect(printableName("dev@example.com", "A project Editor")).toBe(
			"A project Editor",
		);
		expect(printableName("Dev One", "A project Editor")).toBe("Dev One");
		expect(printableName(null)).toBe(PARLUME_PARTICIPANT_FALLBACK_NAME);
		expect(PARLUME_PARTICIPANT_FALLBACK_NAME).toBe("a participant");
	});
});
