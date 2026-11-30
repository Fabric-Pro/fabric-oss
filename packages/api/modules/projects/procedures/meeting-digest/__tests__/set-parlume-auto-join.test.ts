import { beforeEach, describe, expect, it, vi } from "vitest";

const { captured, mocks } = vi.hoisted(() => ({
	captured: {
		handler: null as null | ((...args: never[]) => Promise<unknown>),
		permissions: [] as string[],
	},
	mocks: {
		requireParlumeProject: vi.fn(),
		isFeatureEnabled: vi.fn(),
		findFirst: vi.fn(),
		update: vi.fn(),
		sessionUpdateMany: vi.fn(),
		transaction: vi.fn(),
		connection: vi.fn(),
		readiness: vi.fn(),
		isReady: vi.fn(
			(readiness: { ready: boolean }, _mode: string) => readiness.ready,
		),
		refusal: vi.fn(
			(_readiness: unknown, _mode: string) =>
				"Parlume has no meeting bot configured. Add an Attendee API key in Settings → Meeting assistant.",
		),
		recordAudit: vi.fn(),
	},
}));

vi.mock("@repo/database", () => ({
	db: {
		$transaction: mocks.transaction,
		projectLinkedMeeting: {
			findFirst: mocks.findFirst,
			update: mocks.update,
		},
		parlumeMeetingSession: { updateMany: mocks.sessionUpdateMany },
	},
	isFeatureEnabled: mocks.isFeatureEnabled,
	resolveWorkflowIntegrationForProvider: mocks.connection,
}));

vi.mock("../../../../../lib/audit", () => ({
	recordAuditFromRequest: mocks.recordAudit,
}));

vi.mock("../../../../../orpc/procedures", () => {
	const chainable: Record<string, unknown> = {};
	Object.assign(chainable, {
		use: () => chainable,
		route: () => chainable,
		input: () => chainable,
		handler: (handler: (...args: never[]) => Promise<unknown>) => {
			captured.handler = handler;
			return { _handler: handler };
		},
	});
	return {
		tenantProtectedProcedure: chainable,
		Permissions: { PROJECT_MEMBERS_MANAGE: "project:members:manage" },
		requireProjectPermission: (permission: string) => {
			captured.permissions.push(permission);
			return chainable;
		},
		resolveOrganizationId: (input: string | null | undefined) =>
			input ?? undefined,
	};
});

vi.mock("../../parlume/sessions", () => ({
	requireParlumeProject: mocks.requireParlumeProject,
}));

vi.mock("../../../lib/parlume-readiness", () => ({
	getParlumeReadiness: mocks.readiness,
	isParlumeReady: mocks.isReady,
}));

vi.mock("../../../lib/parlume-auto-join", () => ({
	parlumeReadinessRefusal: mocks.refusal,
}));

const { PARLUME_AUTO_JOIN_MICROSOFT_REQUIRED, PARLUME_AUTO_JOIN_SYNC_STOPPED } =
	await import("../set-parlume-auto-join");

const context = {
	user: { id: "user-1", email: "dev@example.com", name: "Dev" },
	session: { activeOrganizationId: "org-1" },
};
const input = {
	projectId: "project-1",
	organizationId: "org-1",
	linkedMeetingId: "lm-1",
	enabled: true,
	toolsReadOnly: false,
	suggestionsEnabled: false,
	// Not the default, so a dropped field shows.
	suggestionAudience: "TEAM" as "MEETING" | "TEAM",
	mode: undefined as "NOTES" | "LISTEN" | "VOICE" | undefined,
};

function run(overrides: Partial<typeof input> = {}) {
	const handler = captured.handler as unknown as (args: {
		input: typeof input;
		context: typeof context;
	}) => Promise<unknown>;
	return handler({ input: { ...input, ...overrides }, context });
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.requireParlumeProject.mockResolvedValue({
		id: "project-1",
		organizationId: "org-1",
	});
	mocks.isFeatureEnabled.mockResolvedValue(true);
	mocks.findFirst.mockResolvedValue({
		id: "lm-1",
		subject: "Weekly sync",
		deactivatedAt: null,
		parlumeAutoJoin: false,
	});
	mocks.connection.mockResolvedValue({ id: "conn-1", credentials: "sealed" });
	mocks.readiness.mockResolvedValue({ ready: true });
	mocks.transaction.mockImplementation(
		async (work: (tx: unknown) => Promise<unknown>) =>
			work({
				projectLinkedMeeting: { update: mocks.update },
				parlumeMeetingSession: { updateMany: mocks.sessionUpdateMany },
			}),
	);
	mocks.sessionUpdateMany.mockResolvedValue({ count: 0 });
	mocks.update.mockImplementation(async ({ data }) => ({
		parlumeAutoJoin: data.parlumeAutoJoin,
		parlumeAutoJoinMode: data.parlumeAutoJoinMode ?? "VOICE",
		parlumeAutoJoinToolsReadOnly: data.parlumeAutoJoinToolsReadOnly ?? true,
		parlumeAutoJoinSuggestions: data.parlumeAutoJoinSuggestions ?? true,
		parlumeAutoJoinSuggestionAudience:
			data.parlumeAutoJoinSuggestionAudience ?? "MEETING",
	}));
});

describe("setParlumeAutoJoin", () => {
	it("needs the permission inviting Parlume needs", () => {
		expect(captured.permissions).toEqual(["project:members:manage"]);
	});

	it("records the caller as the enabler and when, with the chosen mode and suggestions, and clears the last error", async () => {
		await expect(run({ mode: "LISTEN" })).resolves.toEqual({
			linkedMeetingId: "lm-1",
			enabled: true,
			mode: "LISTEN",
			toolsReadOnly: false,
			suggestionsEnabled: false,
			suggestionAudience: "TEAM",
		});
		expect(mocks.update).toHaveBeenCalledWith({
			where: { id: "lm-1" },
			data: {
				parlumeAutoJoin: true,
				parlumeAutoJoinUserId: "user-1",
				parlumeAutoJoinEnabledAt: expect.any(Date),
				parlumeAutoJoinToolsReadOnly: false,
				parlumeAutoJoinSuggestions: false,
				parlumeAutoJoinSuggestionAudience: "TEAM",
				parlumeAutoJoinMode: "LISTEN",
				parlumeAutoJoinError: null,
				parlumeAutoJoinErrorAt: null,
			},
			select: expect.any(Object),
		});
		// Turning a series on withdraws nothing.
		expect(mocks.sessionUpdateMany).not.toHaveBeenCalled();
	});

	it("takes notes only when a series is turned on without a mode", async () => {
		await run();

		expect(mocks.update.mock.calls[0]?.[0].data).toMatchObject({
			parlumeAutoJoin: true,
			parlumeAutoJoinMode: "NOTES",
		});
	});

	// A client that does not know about modes must not change a series that
	// is already on.
	it("leaves the mode of a series already on as it is when the caller does not send one", async () => {
		mocks.findFirst.mockResolvedValue({
			id: "lm-1",
			subject: "Weekly sync",
			deactivatedAt: null,
			parlumeAutoJoin: true,
		});

		await run();

		expect(mocks.update.mock.calls[0]?.[0].data).not.toHaveProperty(
			"parlumeAutoJoinMode",
		);
	});

	// A stale client that does not know about audiences must not turn a
	// team-only series back to the meeting chat.
	it("leaves the series' audience as it is when the caller does not send one", async () => {
		await run({ suggestionAudience: undefined });

		expect(mocks.update.mock.calls[0]?.[0].data).not.toHaveProperty(
			"parlumeAutoJoinSuggestionAudience",
		);
		expect(mocks.update.mock.calls[0]?.[0].data).toMatchObject({
			parlumeAutoJoin: true,
			parlumeAutoJoinSuggestions: false,
		});
	});

	it("checks the Microsoft connection the scheduler will read with", async () => {
		await run();

		expect(mocks.connection).toHaveBeenCalledWith(
			"MICROSOFT_GRAPH",
			"user-1",
			"org-1",
		);
	});

	it("uses the project's organization, never the one the caller names", async () => {
		await run({ organizationId: "org-other" });

		expect(mocks.connection).toHaveBeenCalledWith(
			"MICROSOFT_GRAPH",
			"user-1",
			"org-1",
		);
		expect(mocks.recordAudit).toHaveBeenCalledWith(
			context,
			expect.objectContaining({ organizationId: "org-1" }),
		);
	});

	it("refuses to turn on without a Microsoft connection", async () => {
		mocks.connection.mockResolvedValue(null);

		await expect(run()).rejects.toMatchObject({
			code: "PRECONDITION_FAILED",
			message: PARLUME_AUTO_JOIN_MICROSOFT_REQUIRED,
		});
		expect(mocks.update).not.toHaveBeenCalled();
		expect(mocks.recordAudit).not.toHaveBeenCalled();
	});

	it("refuses to turn on while Parlume is not ready, naming the setting", async () => {
		mocks.readiness.mockResolvedValue({ ready: false });

		await expect(run()).rejects.toMatchObject({
			code: "CONFLICT",
			message: expect.stringContaining("Settings → Meeting assistant"),
		});
		expect(mocks.readiness).toHaveBeenCalledWith({
			userId: "user-1",
			organizationId: "org-1",
		});
		expect(mocks.update).not.toHaveBeenCalled();
	});

	// Only a mode that speaks needs a voice provider, so readiness is checked
	// for the mode the series' joins will use.
	it.each([
		["notes when turning on without a mode", false, undefined, "NOTES"],
		["the stored mode when already on", true, undefined, "LISTEN"],
		["the mode the caller sends", true, "VOICE", "VOICE"],
	] as const)(
		"checks readiness for %s",
		async (_label, alreadyOn, mode, checked) => {
			mocks.findFirst.mockResolvedValue({
				id: "lm-1",
				subject: "Weekly sync",
				deactivatedAt: null,
				parlumeAutoJoin: alreadyOn,
				parlumeAutoJoinMode: "LISTEN",
			});
			mocks.readiness.mockResolvedValue({ ready: false });

			await expect(run({ mode })).rejects.toMatchObject({
				code: "CONFLICT",
			});
			expect(mocks.isReady).toHaveBeenCalledWith(
				{ ready: false },
				checked,
			);
			expect(mocks.refusal).toHaveBeenCalledWith(
				{ ready: false },
				checked,
			);
		},
	);

	it("turns off without needing a connection or readiness", async () => {
		mocks.connection.mockResolvedValue(null);
		mocks.readiness.mockResolvedValue({ ready: false });

		await run({ enabled: false });

		expect(mocks.update).toHaveBeenCalledWith(
			expect.objectContaining({
				data: {
					parlumeAutoJoin: false,
					parlumeAutoJoinUserId: null,
					parlumeAutoJoinEnabledAt: null,
					parlumeAutoJoinError: null,
					parlumeAutoJoinErrorAt: null,
				},
			}),
		);
	});

	it("withdraws the series: its automatic joins that have not asked for a bot yet end, in the same transaction", async () => {
		const order: string[] = [];
		mocks.update.mockImplementation(async ({ data }) => {
			order.push("series");
			return {
				parlumeAutoJoin: data.parlumeAutoJoin,
				parlumeAutoJoinMode: "VOICE",
				parlumeAutoJoinToolsReadOnly: true,
				parlumeAutoJoinSuggestions: true,
				parlumeAutoJoinSuggestionAudience: "TEAM",
			};
		});
		mocks.sessionUpdateMany.mockImplementation(async () => {
			order.push("sessions");
			return { count: 1 };
		});

		await run({ enabled: false });

		expect(mocks.transaction).toHaveBeenCalledOnce();
		// The series row is locked first, as an automatic join's start locks it.
		expect(order).toEqual(["series", "sessions"]);
		expect(mocks.sessionUpdateMany).toHaveBeenCalledWith({
			where: {
				linkedMeetingId: "lm-1",
				trigger: "AUTO",
				status: "PENDING",
			},
			data: {
				status: "ENDED",
				endReason: "SELECTION_WITHDRAWN",
				endedAt: expect.any(Date),
			},
		});
		expect(mocks.recordAudit).toHaveBeenCalledWith(
			context,
			expect.objectContaining({
				metadata: expect.objectContaining({
					enabled: false,
					withdrawnSessions: 1,
				}),
			}),
		);
	});

	it("audits the change on the series", async () => {
		await run({ mode: "VOICE" });

		expect(mocks.recordAudit).toHaveBeenCalledWith(context, {
			action: "project.parlume.auto_join_changed",
			category: "project",
			organizationId: "org-1",
			projectId: "project-1",
			resource: {
				type: "linked_meeting",
				id: "lm-1",
				name: "Weekly sync",
			},
			metadata: {
				enabled: true,
				mode: "VOICE",
				toolsReadOnly: false,
				suggestionsEnabled: false,
				suggestionAudience: "TEAM",
			},
		});
	});

	it("does not reach a series of another project", async () => {
		mocks.findFirst.mockResolvedValue(null);

		await expect(run()).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(mocks.findFirst).toHaveBeenCalledWith({
			where: { id: "lm-1", projectId: "project-1" },
			select: {
				id: true,
				subject: true,
				deactivatedAt: true,
				parlumeAutoJoin: true,
				parlumeAutoJoinMode: true,
			},
		});
	});

	it("refuses to turn on for a series whose syncing is stopped, which the scheduler skips", async () => {
		mocks.findFirst.mockResolvedValue({
			id: "lm-1",
			subject: "Weekly sync",
			deactivatedAt: new Date("2026-10-01T00:00:00Z"),
		});

		await expect(run()).rejects.toMatchObject({
			code: "CONFLICT",
			message: PARLUME_AUTO_JOIN_SYNC_STOPPED,
		});
		expect(mocks.update).not.toHaveBeenCalled();
	});

	it("turns off a series whose syncing is stopped", async () => {
		mocks.findFirst.mockResolvedValue({
			id: "lm-1",
			subject: "Weekly sync",
			deactivatedAt: new Date("2026-10-01T00:00:00Z"),
		});

		await run({ enabled: false });

		expect(mocks.update).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ parlumeAutoJoin: false }),
			}),
		);
	});

	it("is unavailable while meeting agendas are off", async () => {
		mocks.isFeatureEnabled.mockResolvedValue(false);

		await expect(run()).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(mocks.update).not.toHaveBeenCalled();
	});
});
