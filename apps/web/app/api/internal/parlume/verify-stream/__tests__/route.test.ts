import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	findUnique: vi.fn(),
	updateManyAndReturn: vi.fn(),
	pageUrl: vi.fn(),
	allowances: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	db: {
		parlumeMeetingSession: {
			findUnique: (...args: unknown[]) => mocks.findUnique(...args),
			updateManyAndReturn: (...args: unknown[]) =>
				mocks.updateManyAndReturn(...args),
		},
		parlumeAttendeeAllowance: {
			findMany: (...args: unknown[]) => mocks.allowances(...args),
		},
	},
	buildParlumePageUrl: mocks.pageUrl,
}));

vi.mock("@repo/api/modules/projects/lib/parlume-attendee", () => ({
	deleteParlumeMeetingBotData: vi.fn(),
	getParlumeBridgeSettings: vi.fn(),
}));

import { POST } from "../route";

function request(body: object, token?: string) {
	return new NextRequest(
		"https://fabric.example/api/internal/parlume/verify-stream",
		{
			method: "POST",
			headers: {
				"content-type": "application/json",
				...(token ? { "X-Agent-Service-Token": token } : {}),
			},
			body: JSON.stringify(body),
		},
	);
}

beforeEach(() => {
	vi.resetAllMocks();
	process.env.AGENT_SERVICE_SECRET = "service-secret";
	mocks.updateManyAndReturn.mockResolvedValue([{ streamGeneration: 2 }]);
	mocks.allowances.mockResolvedValue([]);
	mocks.pageUrl.mockResolvedValue(
		"https://fabric.example/app/example-org/projects/p1/parlume",
	);
});

describe("Parlume stream verification", () => {
	it("fails closed without the Fabric service credential", async () => {
		const response = await POST(
			request({
				sessionId: "s1",
				streamToken: "a".repeat(32),
				botId: "b1",
			}),
		);
		expect(response.status).toBe(401);
		expect(mocks.findUnique).not.toHaveBeenCalled();
	});

	it("returns pending without accepting stream data before the start write binds the bot", async () => {
		mocks.findUnique.mockResolvedValue({
			id: "s1",
			providerBotId: null,
			streamTokenDigest: createHash("sha256")
				.update("a".repeat(32))
				.digest("hex"),
			status: "PENDING",
			hardStopAt: new Date("2030-01-01T00:00:00.000Z"),
		});

		const response = await POST(
			request(
				{ sessionId: "s1", streamToken: "a".repeat(32), botId: "b1" },
				"service-secret",
			),
		);

		expect(response.status).toBe(202);
		expect(mocks.updateManyAndReturn).not.toHaveBeenCalled();
	});

	it("rejects a bot id from another session", async () => {
		mocks.findUnique.mockResolvedValue({
			id: "s1",
			providerBotId: "b1",
			streamTokenDigest: createHash("sha256")
				.update("a".repeat(32))
				.digest("hex"),
			status: "JOINING",
			hardStopAt: new Date("2030-01-01T00:00:00.000Z"),
		});

		const response = await POST(
			request(
				{
					sessionId: "s1",
					streamToken: "a".repeat(32),
					botId: "other",
				},
				"service-secret",
			),
		);

		expect(response.status).toBe(401);
		expect(mocks.updateManyAndReturn).not.toHaveBeenCalled();
	});

	it("advances the durable generation and clears a stale close when a newer stream verifies", async () => {
		mocks.findUnique.mockResolvedValue({
			id: "s1",
			providerBotId: "b1",
			streamTokenDigest: createHash("sha256")
				.update("a".repeat(32))
				.digest("hex"),
			status: "ACTIVE",
			hardStopAt: new Date("2030-01-01T00:00:00.000Z"),
		});

		const response = await POST(
			request(
				{ sessionId: "s1", streamToken: "a".repeat(32), botId: "b1" },
				"service-secret",
			),
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ streamGeneration: 2 });
		expect(mocks.updateManyAndReturn).toHaveBeenCalledWith({
			where: {
				id: "s1",
				providerBotId: "b1",
				status: "ACTIVE",
			},
			data: {
				streamClosedAt: null,
				streamGeneration: { increment: 1 },
			},
			select: { streamGeneration: true },
		});
	});

	// The bridge gates every suggestion pass on this audience, so it must
	// arrive with the stream rather than be learned from later passes.
	it("tells the bridge who the session's suggestions are for", async () => {
		mocks.findUnique.mockResolvedValue({
			id: "s1",
			providerBotId: "b1",
			streamTokenDigest: createHash("sha256")
				.update("a".repeat(32))
				.digest("hex"),
			status: "ACTIVE",
			hardStopAt: new Date("2030-01-01T00:00:00.000Z"),
			mode: "LISTEN",
			suggestionsEnabled: true,
			suggestionAudience: "TEAM",
		});

		const response = await POST(
			request(
				{ sessionId: "s1", streamToken: "a".repeat(32), botId: "b1" },
				"service-secret",
			),
		);

		expect(await response.json()).toMatchObject({
			valid: true,
			mode: "LISTEN",
			suggestionsEnabled: true,
			suggestionAudience: "TEAM",
		});
		expect(mocks.findUnique).toHaveBeenCalledWith(
			expect.objectContaining({
				select: expect.objectContaining({ suggestionAudience: true }),
			}),
		);
	});

	// A bridge that predates modes still stops its suggestion timer.
	it("tells the bridge a session that only keeps notes has its mode and no suggestions", async () => {
		mocks.findUnique.mockResolvedValue({
			id: "s1",
			providerBotId: "b1",
			streamTokenDigest: createHash("sha256")
				.update("a".repeat(32))
				.digest("hex"),
			status: "ACTIVE",
			hardStopAt: new Date("2030-01-01T00:00:00.000Z"),
			mode: "NOTES",
			suggestionsEnabled: true,
			suggestionAudience: "TEAM",
		});

		const response = await POST(
			request(
				{ sessionId: "s1", streamToken: "a".repeat(32), botId: "b1" },
				"service-secret",
			),
		);

		expect(await response.json()).toMatchObject({
			valid: true,
			mode: "NOTES",
			suggestionsEnabled: false,
		});
		expect(mocks.findUnique).toHaveBeenCalledWith(
			expect.objectContaining({
				select: expect.objectContaining({ mode: true }),
			}),
		);
	});

	it("hands the bridge the join notice with the session's Parlume page, and whether a guest was invited", async () => {
		mocks.findUnique.mockResolvedValue({
			id: "s1",
			providerBotId: "b1",
			streamTokenDigest: createHash("sha256")
				.update("a".repeat(32))
				.digest("hex"),
			status: "ACTIVE",
			hardStopAt: new Date("2030-01-01T00:00:00.000Z"),
			projectId: "p1",
			organizationId: "o1",
			externalInvitees: true,
		});

		const response = await POST(
			request(
				{ sessionId: "s1", streamToken: "a".repeat(32), botId: "b1" },
				"service-secret",
			),
		);

		const body = await response.json();
		expect(body.joinNotice.text).toBe(
			[
				"**Fabric Parlume (AI assistant) is in this meeting**",
				"I transcribe the meeting and write notes. I keep transcripts for up to 90 days, and notes until someone deletes them.",
				'To pause me, say or type "Parlume, pause". [Parlume page](https://fabric.example/app/example-org/projects/p1/parlume)',
			].join("\n"),
		);
		expect(body.joinNotice.spoken).toMatch(
			/^Fabric Parlume, an AI assistant/,
		);
		expect(body).toMatchObject({
			externalInvitees: true,
			checksAttendees: true,
			pageUrl:
				"https://fabric.example/app/example-org/projects/p1/parlume",
		});
		expect(mocks.pageUrl).toHaveBeenCalledWith(
			expect.objectContaining({ projectId: "p1", organizationId: "o1" }),
		);
	});

	it("names in the join notice who allowed each participant for this session only", async () => {
		mocks.findUnique.mockResolvedValue({
			id: "s2",
			providerBotId: "b1",
			streamTokenDigest: createHash("sha256")
				.update("a".repeat(32))
				.digest("hex"),
			status: "ACTIVE",
			hardStopAt: new Date("2030-01-01T00:00:00.000Z"),
			mode: "NOTES",
			projectId: "p1",
			organizationId: "o1",
		});
		mocks.allowances.mockResolvedValue([
			{ participantName: "Guest One", grantedByName: "Dev One" },
			{ participantName: "Notetaker", grantedByName: null },
		]);

		const response = await POST(
			request(
				{ sessionId: "s2", streamToken: "a".repeat(32), botId: "b1" },
				"service-secret",
			),
		);

		const body = await response.json();
		const lines = body.joinNotice.text.split("\n");
		expect(lines.slice(-2)).toEqual([
			"Dev One allowed Guest One for this meeting.",
			"A project Editor allowed Notetaker for this meeting.",
		]);
		expect(mocks.allowances).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { sessionId: "s2", grantedAt: { not: null } },
			}),
		);
	});
});
