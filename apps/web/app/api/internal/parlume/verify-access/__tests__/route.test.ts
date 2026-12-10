import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	findFirst: vi.fn(),
	updateMany: vi.fn(),
	getProjectAccessContext: vi.fn(),
	isOrganizationLive: vi.fn(),
	requestLeave: vi.fn(),
	finalize: vi.fn(),
	withoutStanding: vi.fn(),
	exceptions: vi.fn(),
	departureNotice: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	db: {
		parlumeMeetingSession: {
			findFirst: mocks.findFirst,
			updateMany: (...args: unknown[]) => mocks.updateMany(...args),
		},
	},
	isOrganizationLive: mocks.isOrganizationLive,
	getProjectAccessContext: (...args: unknown[]) =>
		mocks.getProjectAccessContext(...args),
}));

vi.mock("@repo/api/modules/projects/lib/parlume-finalization", () => ({
	finalizeParlumeSession: (...args: unknown[]) => mocks.finalize(...args),
}));

vi.mock("@repo/api/modules/projects/lib/parlume-leave", () => ({
	requestParlumeLeave: (...args: unknown[]) => mocks.requestLeave(...args),
}));

vi.mock("@repo/api/modules/projects/lib/parlume-attendee-standing", () => ({
	findParlumeAttendeeWithoutStanding: (...args: unknown[]) =>
		mocks.withoutStanding(...args),
	parlumeStandingExceptions: (...args: unknown[]) =>
		mocks.exceptions(...args),
	parlumeDepartureNotice: (...args: unknown[]) =>
		mocks.departureNotice(...args),
}));

vi.mock("@repo/api/modules/projects/lib/parlume-log", () => ({
	parlumeLog: () => undefined,
}));

import { POST } from "../route";

function request(extra: Record<string, unknown> = {}) {
	return new NextRequest(
		"https://fabric.example/api/internal/parlume/verify-access",
		{
			method: "POST",
			headers: {
				"content-type": "application/json",
				"X-Agent-Service-Token": "service-secret",
			},
			body: JSON.stringify({
				sessionId: "session-1",
				botId: "bot-1",
				...extra,
			}),
		},
	);
}

const session = {
	id: "session-1",
	projectId: "project-1",
	organizationId: "org-1",
	userId: "user-1",
	providerBotId: "bot-1",
	status: "ACTIVE",
	streamGeneration: 2,
	endReason: null,
	captureStoppedAt: null,
	terminalCallbackAt: null,
	streamClosedAt: null,
	standingExceptions: {},
};

beforeEach(() => {
	vi.resetAllMocks();
	process.env.AGENT_SERVICE_SECRET = "service-secret";
	mocks.findFirst.mockResolvedValue(session);
	mocks.updateMany.mockResolvedValue({ count: 1 });
	mocks.getProjectAccessContext.mockResolvedValue({
		organizationId: "org-1",
	});
	mocks.isOrganizationLive.mockResolvedValue(true);
	mocks.requestLeave.mockResolvedValue({ kind: "LEAVE_REQUESTED" });
	mocks.finalize.mockResolvedValue(undefined);
	mocks.withoutStanding.mockResolvedValue(null);
	mocks.exceptions.mockImplementation(
		(value: Record<string, { key: string; name: string }>) =>
			Object.values(value),
	);
	mocks.departureNotice.mockReturnValue("I'm leaving: example.");
});

describe("Parlume active access verification", () => {
	it("keeps capturing while the inviter retains access", async () => {
		const response = await POST(request());

		expect(await response.json()).toEqual({
			accepted: true,
			captureStopped: false,
		});
		expect(mocks.requestLeave).not.toHaveBeenCalled();
	});

	it("rechecks every invitation and allowance exception and does nothing more while all still stand", async () => {
		mocks.findFirst.mockResolvedValue({
			...session,
			standingExceptions: {
				"participant-1": {
					key: "invitation:invitation-1",
					name: "Dev Invitee",
				},
				"participant-2": {
					key: "allowance:allowance-1",
					name: "Dev Guest",
				},
			},
		});

		const response = await POST(request());

		expect(await response.json()).toEqual({
			accepted: true,
			captureStopped: false,
		});
		expect(mocks.exceptions).toHaveBeenCalledWith({
			"participant-1": {
				key: "invitation:invitation-1",
				name: "Dev Invitee",
			},
			"participant-2": {
				key: "allowance:allowance-1",
				name: "Dev Guest",
			},
		});
		expect(mocks.withoutStanding).toHaveBeenCalledWith({
			session: expect.objectContaining({
				id: "session-1",
				projectId: "project-1",
			}),
			keys: ["invitation:invitation-1", "allowance:allowance-1"],
		});
		expect(mocks.departureNotice).not.toHaveBeenCalled();
		expect(mocks.requestLeave).not.toHaveBeenCalled();
	});

	it("stops capture and leaves with the attendee notice when an invitation or allowance exception lapses", async () => {
		mocks.findFirst.mockResolvedValue({
			...session,
			standingExceptions: {
				"participant-2": {
					key: "allowance:allowance-1",
					name: "Stored Guest",
				},
			},
		});
		mocks.withoutStanding.mockResolvedValue({
			key: "allowance:allowance-1",
			name: "Dev Guest",
		});

		const response = await POST(request());

		expect(await response.json()).toEqual({
			accepted: true,
			captureStopped: true,
		});
		expect(mocks.departureNotice).toHaveBeenCalledWith({
			kind: "attendee",
			name: "Dev Guest",
		});
		expect(mocks.requestLeave).toHaveBeenCalledWith({
			session: {
				id: "session-1",
				providerBotId: "bot-1",
				streamGeneration: 2,
			},
			reason: "ATTENDEE_NOT_AUTHORIZED",
			lastError: null,
			captureStopped: true,
			notice: "I'm leaving: example.",
		});
	});

	it("names the participant as stored at join when the recheck finds no name", async () => {
		mocks.findFirst.mockResolvedValue({
			...session,
			standingExceptions: {
				"participant-1": {
					key: "invitation:invitation-1",
					name: "Dev Invitee",
				},
				"participant-2": {
					key: "allowance:allowance-1",
					name: "Stored Guest",
				},
			},
		});
		mocks.withoutStanding.mockResolvedValue({
			key: "invitation:invitation-1",
			name: null,
		});

		await POST(request());

		expect(mocks.departureNotice).toHaveBeenCalledWith({
			kind: "attendee",
			name: "Dev Invitee",
		});
		expect(mocks.requestLeave).toHaveBeenCalledWith(
			expect.objectContaining({
				reason: "ATTENDEE_NOT_AUTHORIZED",
				lastError: null,
				notice: "I'm leaving: example.",
			}),
		);
	});

	it("asks the bridge to retry when leaving for a lapsed exception fails", async () => {
		mocks.withoutStanding.mockResolvedValue({
			key: "invitation:invitation-1",
			name: null,
		});
		mocks.requestLeave.mockRejectedValue(new Error("provider outage"));

		const response = await POST(request());

		expect(response.status).toBe(503);
	});

	it("does not recheck exceptions once the inviter has lost access", async () => {
		mocks.getProjectAccessContext.mockResolvedValue(null);

		await POST(request());

		expect(mocks.withoutStanding).not.toHaveBeenCalled();
		expect(mocks.requestLeave).toHaveBeenCalledWith(
			expect.objectContaining({ reason: "ACCESS_REVOKED" }),
		);
	});

	it("stops capture when the project's hosting organization is deleted", async () => {
		mocks.getProjectAccessContext.mockResolvedValue({
			organizationId: "example-host",
		});
		mocks.isOrganizationLive.mockResolvedValue(false);
		const response = await POST(request());
		expect(await response.json()).toEqual({
			accepted: true,
			captureStopped: true,
		});
		expect(mocks.isOrganizationLive).toHaveBeenCalledWith("example-host");
		expect(mocks.requestLeave).toHaveBeenCalledWith(
			expect.objectContaining({
				reason: "ACCESS_REVOKED",
				captureStopped: true,
			}),
		);
	});

	it("stops capture and requests provider leave after the inviter loses project access", async () => {
		mocks.getProjectAccessContext.mockResolvedValue(null);

		const response = await POST(request());

		expect(await response.json()).toEqual({
			accepted: true,
			captureStopped: true,
		});
		expect(mocks.getProjectAccessContext).toHaveBeenCalledWith(
			"project-1",
			"user-1",
		);
		expect(mocks.requestLeave).toHaveBeenCalledWith({
			session: {
				id: "session-1",
				providerBotId: "bot-1",
				streamGeneration: 2,
			},
			reason: "ACCESS_REVOKED",
			lastError: "The inviter no longer has access to this project.",
			captureStopped: true,
		});
	});

	it("retries an earlier stop with its own reason instead of relabelling it", async () => {
		mocks.findFirst.mockResolvedValue({
			...session,
			endReason: "IDLE",
			captureStoppedAt: new Date("2026-09-30T18:00:00Z"),
		});

		await POST(request());

		expect(mocks.requestLeave).toHaveBeenCalledWith(
			expect.objectContaining({ reason: "IDLE", lastError: null }),
		);
	});

	it("tells the bridge to stop once the provider reported the bot gone", async () => {
		mocks.findFirst.mockResolvedValue({
			...session,
			terminalCallbackAt: new Date("2026-09-30T18:00:00Z"),
		});

		const response = await POST(request());

		expect(await response.json()).toEqual({
			accepted: true,
			captureStopped: true,
		});
		expect(mocks.getProjectAccessContext).not.toHaveBeenCalled();
		expect(mocks.requestLeave).not.toHaveBeenCalled();
		expect(mocks.finalize).not.toHaveBeenCalled();
	});

	it("finalizes a departed bot's session when the bridge holds no stream to close", async () => {
		mocks.findFirst.mockResolvedValue({
			...session,
			status: "LEAVING",
			terminalCallbackAt: new Date("2026-09-30T18:00:00Z"),
		});

		const response = await POST(request({ openConnections: 0 }));

		expect(await response.json()).toEqual({
			accepted: true,
			captureStopped: true,
		});
		expect(mocks.updateMany).toHaveBeenCalledWith({
			where: {
				id: "session-1",
				status: { in: ["ACTIVE", "LEAVING"] },
				streamGeneration: 2,
				finalizedAt: null,
				streamClosedAt: null,
			},
			data: { streamClosedAt: expect.any(Date) },
		});
		expect(mocks.finalize).toHaveBeenCalledWith("session-1", {
			expectedStreamGeneration: 2,
		});
	});

	// The stream close and the terminal callback arrived together: each read
	// the other as not yet recorded, and the session stayed LEAVING.
	it("finalizes a departed bot's session whose stream close was recorded but did not finalize it", async () => {
		mocks.findFirst.mockResolvedValue({
			...session,
			status: "LEAVING",
			terminalCallbackAt: new Date("2026-09-30T18:00:00Z"),
			streamClosedAt: new Date("2026-09-30T18:00:00Z"),
		});

		await POST(request());

		expect(mocks.updateMany).not.toHaveBeenCalled();
		expect(mocks.finalize).toHaveBeenCalledWith("session-1", {
			expectedStreamGeneration: 2,
		});
	});

	it("leaves finalization to the stream close while a socket is still open", async () => {
		mocks.findFirst.mockResolvedValue({
			...session,
			status: "LEAVING",
			terminalCallbackAt: new Date("2026-09-30T18:00:00Z"),
		});

		await POST(request({ openConnections: 1 }));

		expect(mocks.updateMany).not.toHaveBeenCalled();
		expect(mocks.finalize).not.toHaveBeenCalled();
	});

	it("still reports capture stopped when finalization fails now", async () => {
		mocks.findFirst.mockResolvedValue({
			...session,
			status: "LEAVING",
			terminalCallbackAt: new Date("2026-09-30T18:00:00Z"),
		});
		mocks.finalize.mockRejectedValue(new Error("provider outage"));

		const response = await POST(request({ openConnections: 0 }));

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			accepted: true,
			captureStopped: true,
		});
	});

	it("asks the bridge to retry when the provider leave fails", async () => {
		mocks.getProjectAccessContext.mockResolvedValue(null);
		mocks.requestLeave.mockRejectedValue(new Error("provider outage"));

		const response = await POST(request());

		expect(response.status).toBe(503);
	});
});
