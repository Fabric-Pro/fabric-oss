import { createHash } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { handlers, permissions, mocks, store } = vi.hoisted(() => {
	const handlers: Record<string, (...args: never[]) => Promise<unknown>> = {};
	const permissions: string[] = [];
	const store: { allowance: Record<string, unknown> | null } = {
		allowance: null,
	};
	const mocks = {
		requireProject: vi.fn(),
		canEdit: vi.fn(),
		mayInvite: vi.fn(),
		start: vi.fn(),
		recordAudit: vi.fn(),
		providerSettings: vi.fn(),
		botMeetingUrl: vi.fn(),
	};
	return { handlers, permissions, mocks, store };
});

function matches(
	row: Record<string, unknown>,
	where: Record<string, unknown>,
): boolean {
	return Object.entries(where).every(([key, expected]) => {
		const actual = row[key];
		if (
			typeof expected === "object" &&
			expected !== null &&
			!(expected instanceof Date)
		) {
			if ("gt" in expected && expected.gt instanceof Date) {
				return actual instanceof Date && actual > expected.gt;
			}
			return false;
		}
		return actual === expected;
	});
}

vi.mock("@repo/database", () => ({
	db: {
		parlumeAttendeeAllowance: {
			findFirst: vi.fn(
				async ({ where }: { where: Record<string, unknown> }) =>
					store.allowance && matches(store.allowance, where)
						? structuredClone(store.allowance)
						: null,
			),
			findUniqueOrThrow: vi.fn(async () =>
				structuredClone(store.allowance),
			),
			updateMany: vi.fn(
				async ({
					where,
					data,
				}: {
					where: Record<string, unknown>;
					data: Record<string, unknown>;
				}) => {
					if (!store.allowance || !matches(store.allowance, where)) {
						return { count: 0 };
					}
					Object.assign(store.allowance, data);
					return { count: 1 };
				},
			),
		},
	},
	canEditProject: mocks.canEdit,
	buildParlumeAllowanceUrl: vi.fn(),
}));
vi.mock("../../../../../orpc/middleware/require-permission", () => ({
	userHasProjectPermission: mocks.mayInvite,
}));
vi.mock("../../../lib/parlume-start", () => ({
	startParlumeMeetingSession: mocks.start,
}));
vi.mock("../../../../../lib/audit", () => ({
	recordAuditFromRequest: mocks.recordAudit,
}));
vi.mock("../../../lib/parlume-log", () => ({ parlumeLog: vi.fn() }));
vi.mock("../../../lib/parlume-attendee", () => ({
	readParlumeBotMeetingUrl: mocks.botMeetingUrl,
}));
vi.mock("../../../lib/parlume-provider-settings", () => ({
	resolveParlumeAttendeeSettingsForSession: mocks.providerSettings,
}));
vi.mock("../sessions", () => ({
	requireParlumeProject: mocks.requireProject,
}));
vi.mock("../../../../../orpc/procedures", () => {
	const keys = ["get", "grant"];
	let index = 0;
	const chainable: Record<string, unknown> = {};
	Object.assign(chainable, {
		use: () => chainable,
		route: () => chainable,
		input: () => chainable,
		handler: (handler: (...args: never[]) => Promise<unknown>) => {
			handlers[keys[index++]] = handler;
			return { _handler: handler };
		},
	});
	return {
		tenantProtectedProcedure: chainable,
		Permissions: {
			PROJECT_READ: "read",
			PROJECT_UPDATE: "update",
			PROJECT_MEMBERS_MANAGE: "members:manage",
		},
		requireProjectPermission: (permission: string) => {
			permissions.push(permission);
			return chainable;
		},
	};
});

const { PARLUME_ALLOWANCE_FORBIDDEN, PARLUME_REJOIN_LINK_UNAVAILABLE } =
	await import("../allowances");

const TOKEN = "example-allowance-token";
const ATTENDEE = { baseUrl: "https://attendee.example.com", apiKey: "key" };
const BOT_MEETING_URL =
	"https://teams.microsoft.com/l/meetup-join/example/0?context=example";

type Handler = (input: {
	input: { projectId: string; token: string };
	context: { user: { id: string; name: string | null } };
}) => Promise<Record<string, unknown>>;
const call = (
	name: string,
	{
		userId = "editor-1",
		userName = "Dev One",
		token = TOKEN,
	}: { userId?: string; userName?: string | null; token?: string } = {},
) =>
	(handlers[name] as unknown as Handler)({
		input: { projectId: "project", token },
		context: { user: { id: userId, name: userName } },
	});

const linkExpiresAt = () => new Date(Date.now() + 20 * 60 * 1000);

function allowance(overrides: Record<string, unknown> = {}) {
	return {
		id: "allowance-1",
		projectId: "project",
		organizationId: "org",
		tokenDigest: createHash("sha256").update(TOKEN).digest("hex"),
		blockedSessionId: "blocked-session",
		sessionId: null,
		participantName: "Guest One",
		expiresAt: linkExpiresAt(),
		grantedAt: null,
		grantedByUserId: null,
		grantedByName: null,
		blockedSession: {
			userId: "inviter",
			attendeeUserIds: ["editor-1", "viewer-1"],
			id: "blocked-session",
			providerBotId: "bot-1",
			mode: "LISTEN",
			toolsReadOnly: true,
			suggestionsEnabled: false,
			suggestionAudience: "TEAM",
			agentKind: "FABRIC_AGENT",
			agentInstanceSId: null,
			trigger: "MANUAL",
			linkedMeeting: null,
		},
		...overrides,
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	store.allowance = allowance();
	mocks.requireProject.mockResolvedValue({
		id: "project",
		organizationId: "org",
	});
	mocks.canEdit.mockImplementation(
		async (_projectId: string, userId: string) => userId !== "viewer-1",
	);
	mocks.mayInvite.mockResolvedValue(true);
	mocks.providerSettings.mockResolvedValue(ATTENDEE);
	mocks.botMeetingUrl.mockResolvedValue(BOT_MEETING_URL);
	mocks.start.mockResolvedValue({
		session: { id: "rejoined-session" },
		alreadyInMeeting: false,
	});
});

describe("Parlume allowance procedures", () => {
	it("read with project read access and grant only with edit rights", () => {
		expect(permissions).toEqual(["read", "update"]);
	});

	it("show the participant to a project editor who was in the meeting", async () => {
		await expect(call("get")).resolves.toEqual({
			participantName: "Guest One",
			status: "pending",
			grantedByName: null,
			expiresAt: expect.any(Date),
		});
	});

	it("refuse a viewer or commenter who was in the meeting, naming no participant", async () => {
		for (const name of ["get", "grant"]) {
			await expect(
				call(name, { userId: "viewer-1" }),
			).rejects.toMatchObject({
				code: "FORBIDDEN",
				message: PARLUME_ALLOWANCE_FORBIDDEN,
			});
		}
		expect(PARLUME_ALLOWANCE_FORBIDDEN).not.toContain("Guest One");
		expect(store.allowance?.grantedAt).toBeNull();
		expect(mocks.start).not.toHaveBeenCalled();
	});

	it("refuse a project editor who was not in the meeting", async () => {
		await expect(
			call("grant", { userId: "absent-editor" }),
		).rejects.toMatchObject({
			code: "FORBIDDEN",
			message: PARLUME_ALLOWANCE_FORBIDDEN,
		});
		expect(mocks.start).not.toHaveBeenCalled();
	});

	it("do not find a link of another project or organization, or an unknown one", async () => {
		store.allowance = allowance({ projectId: "other-project" });
		await expect(call("get")).rejects.toMatchObject({ code: "NOT_FOUND" });
		store.allowance = allowance({ organizationId: "other-org" });
		await expect(call("grant")).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		store.allowance = allowance();
		await expect(
			call("get", { token: "another-token" }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(mocks.canEdit).not.toHaveBeenCalled();
		expect(mocks.start).not.toHaveBeenCalled();
	});

	it("grant once, and have Parlume rejoin as its inviter with the left session's settings", async () => {
		await expect(call("grant")).resolves.toEqual({
			status: "granted",
			sessionId: "rejoined-session",
		});

		expect(store.allowance).toMatchObject({
			grantedAt: expect.any(Date),
			grantedByUserId: "editor-1",
			grantedByName: "Dev One",
		});
		expect(mocks.mayInvite).toHaveBeenCalledWith({
			userId: "inviter",
			projectId: "project",
			permission: "members:manage",
		});
		expect(mocks.start).toHaveBeenCalledWith(
			{
				projectId: "project",
				organizationId: "org",
				userId: "inviter",
				meetingUrl: BOT_MEETING_URL,
				agentKind: "FABRIC_AGENT",
				agentInstanceSId: undefined,
				mode: "LISTEN",
				toolsReadOnly: true,
				suggestionsEnabled: false,
				suggestionAudience: "TEAM",
				trigger: "MANUAL",
				attendeeAllowances: {
					grantedId: "allowance-1",
					carryFromSessionId: "blocked-session",
				},
			},
			expect.anything(),
		);
		expect(mocks.start.mock.calls[0]?.[0]).not.toHaveProperty(
			"occurrenceStart",
		);
		expect(mocks.recordAudit).toHaveBeenCalledWith(expect.anything(), {
			action: "project.parlume.attendee_allowed",
			category: "project",
			organizationId: "org",
			projectId: "project",
			resource: {
				type: "parlume_attendee_allowance",
				id: "allowance-1",
				name: "Guest One",
			},
			metadata: {
				blockedSessionId: "blocked-session",
				sessionId: "rejoined-session",
			},
		});
		const audited = JSON.stringify(mocks.recordAudit.mock.calls[0]?.[1]);
		expect(audited).not.toContain(TOKEN);
		expect(audited).not.toContain(String(store.allowance?.tokenDigest));

		await expect(call("get")).resolves.toMatchObject({
			status: "granted",
			grantedByName: "Dev One",
		});
	});

	it("refuse a second use of the link", async () => {
		await call("grant");
		mocks.start.mockClear();

		await expect(
			call("grant", { userId: "editor-1" }),
		).rejects.toMatchObject({ code: "CONFLICT" });
		expect(mocks.start).not.toHaveBeenCalled();
	});

	it("refuse an expired link and show it as expired", async () => {
		store.allowance = allowance({ expiresAt: new Date(Date.now() - 1000) });

		await expect(call("get")).resolves.toMatchObject({ status: "expired" });
		await expect(call("grant")).rejects.toMatchObject({
			code: "CONFLICT",
			message: expect.stringMatching(/expired/),
		});
		expect(store.allowance?.grantedAt).toBeNull();
		expect(mocks.start).not.toHaveBeenCalled();
	});

	it("release the claim when the rejoin fails, so the link stays usable", async () => {
		const expiresAt = store.allowance?.expiresAt;
		mocks.start.mockRejectedValueOnce(
			new ORPCError("CONFLICT", {
				message:
					"Parlume is already in this meeting. Its session is leaving; invite Parlume again once it has left.",
			}),
		);

		await expect(call("grant")).rejects.toMatchObject({
			code: "CONFLICT",
			message: expect.stringMatching(/leaving/),
		});
		expect(store.allowance).toMatchObject({
			grantedAt: null,
			grantedByUserId: null,
			grantedByName: null,
			sessionId: null,
			expiresAt,
		});
		expect(mocks.recordAudit).not.toHaveBeenCalled();

		await expect(call("grant")).resolves.toMatchObject({
			status: "granted",
		});
	});

	it("release the claim when Parlume is already back in the meeting", async () => {
		mocks.start.mockResolvedValueOnce({
			session: { id: "live-session" },
			alreadyInMeeting: true,
		});

		await expect(call("grant")).rejects.toMatchObject({ code: "CONFLICT" });
		expect(store.allowance?.grantedAt).toBeNull();
		expect(mocks.recordAudit).not.toHaveBeenCalled();
	});

	it("refuse, without claiming the link, when the inviter can no longer invite Parlume", async () => {
		mocks.mayInvite.mockResolvedValue(false);

		await expect(call("grant")).rejects.toMatchObject({ code: "CONFLICT" });
		expect(store.allowance?.grantedAt).toBeNull();
		expect(mocks.start).not.toHaveBeenCalled();
	});

	it("rejoin by the link the departed bot joined by, read from its own organization's provider", async () => {
		await call("grant");

		expect(mocks.providerSettings).toHaveBeenCalledWith("blocked-session");
		expect(mocks.botMeetingUrl).toHaveBeenCalledWith({
			attendee: ATTENDEE,
			providerBotId: "bot-1",
		});
	});

	it.each([
		[
			"the session has no bot",
			() => {
				store.allowance = allowance({
					blockedSession: {
						...allowance().blockedSession,
						providerBotId: null,
					},
				});
			},
		],
		[
			"the organization has no provider settings",
			() => {
				mocks.providerSettings.mockResolvedValue(null);
			},
		],
		[
			"the provider has no link for the bot",
			() => {
				mocks.botMeetingUrl.mockResolvedValue(null);
			},
		],
		[
			"the provider cannot be reached",
			() => {
				mocks.botMeetingUrl.mockRejectedValue(new Error("timeout"));
			},
		],
	])("refuse, without claiming the link, when %s", async (_case, arrange) => {
		arrange();

		await expect(call("grant")).rejects.toMatchObject({
			code: "PRECONDITION_FAILED",
			message: PARLUME_REJOIN_LINK_UNAVAILABLE,
		});
		expect(store.allowance?.grantedAt).toBeNull();
		expect(mocks.start).not.toHaveBeenCalled();
	});

	describe("after an automatic join", () => {
		const series = {
			parlumeAutoJoin: true,
			parlumeAutoJoinUserId: "inviter",
			deactivatedAt: null,
		};
		const autoJoined = (linkedMeeting: Record<string, unknown> | null) =>
			allowance({
				blockedSession: {
					...allowance().blockedSession,
					trigger: "AUTO",
					linkedMeeting,
				},
			});

		it("rejoins while the series is still selected by the person it ran as", async () => {
			store.allowance = autoJoined(series);

			await expect(call("grant")).resolves.toMatchObject({
				status: "granted",
			});
			expect(mocks.start).toHaveBeenCalledWith(
				expect.objectContaining({
					userId: "inviter",
					trigger: "MANUAL",
				}),
				expect.anything(),
			);
		});

		it.each([
			["turned off", { ...series, parlumeAutoJoin: false }],
			[
				"passed to someone else",
				{ ...series, parlumeAutoJoinUserId: "someone-else" },
			],
			[
				"no longer syncing",
				{ ...series, deactivatedAt: new Date("2026-01-01T00:00:00Z") },
			],
		])(
			"refuses, without claiming the link, when the series was %s",
			async (_, linkedMeeting) => {
				store.allowance = autoJoined(linkedMeeting);

				await expect(call("grant")).rejects.toMatchObject({
					code: "CONFLICT",
					message:
						"Parlume did not join because this series is no longer selected for it.",
				});
				expect(store.allowance?.grantedAt).toBeNull();
				expect(mocks.start).not.toHaveBeenCalled();
				expect(mocks.recordAudit).not.toHaveBeenCalled();
			},
		);

		it("refuses when the automatic join's series is gone", async () => {
			store.allowance = autoJoined(null);

			await expect(call("grant")).rejects.toMatchObject({
				code: "CONFLICT",
			});
			expect(store.allowance?.grantedAt).toBeNull();
			expect(mocks.start).not.toHaveBeenCalled();
		});
	});

	it("record an approver without a printable name as a project Editor", async () => {
		await call("grant", { userName: "dev@example.com" });

		expect(store.allowance?.grantedByName).toBe("A project Editor");
	});
});
