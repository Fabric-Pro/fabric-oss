import { beforeEach, expect, it, vi } from "vitest";
import {
	acceptLoopRelayPoll,
	answerLoopRelayRequest,
	claimLoopRelayRequests,
	enqueueLoopRelayRequest,
	getLoopRelayConnection,
	isLatestLoopRelayPoll,
	isLoopRelayOrigin,
	LOOP_RELAY_MAX_WAITING,
	LOOP_RELAY_ORIGIN,
	LoopRelayBusy,
	takeLoopRelayAnswer,
} from "../prisma/queries/projects/loop-relay";

const f = vi.hoisted(() => ({
	create: vi.fn(),
	findMany: vi.fn(),
	findUnique: vi.fn(),
	updateMany: vi.fn(),
	deleteMany: vi.fn(),
	count: vi.fn(),
	server: vi.fn(),
	serverUpdate: vi.fn(),
}));
vi.mock("../prisma/client", () => ({
	db: {
		projectLoopRelayRequest: f,
		projectRemoteAgentServer: {
			findUnique: f.server,
			updateMany: f.serverUpdate,
		},
	},
}));
beforeEach(() => {
	vi.clearAllMocks();
	f.count.mockResolvedValue(0);
	f.deleteMany.mockResolvedValue({ count: 0 });
});

const now = new Date("2026-12-11T09:00:00Z");
const connection = {
	connectionId: "example-connection",
	projectId: "example-project",
	userId: "example-user",
	scope: "TEAM" as const,
};

it("keeps a request for a minute, with its connection's owner and scope for row level security", async () => {
	f.create.mockResolvedValue({ id: "r1" });
	expect(await enqueueLoopRelayRequest(connection, "ciphertext", now)).toBe(
		"r1",
	);
	expect(f.create).toHaveBeenCalledWith({
		data: {
			...connection,
			request: "ciphertext",
			expiresAt: new Date("2026-12-11T09:01:00Z"),
		},
		select: { id: true },
	});
});

it("hands each waiting request to one poll only: a request another poll took first is left out", async () => {
	f.findMany.mockResolvedValue([
		{ id: "r1", request: "a" },
		{ id: "r2", request: "b" },
	]);
	f.updateMany
		.mockResolvedValueOnce({ count: 1 })
		.mockResolvedValueOnce({ count: 0 });
	expect(await claimLoopRelayRequests("example-connection", 8, now)).toEqual([
		{ id: "r1", request: "a" },
	]);
	expect(f.findMany).toHaveBeenCalledWith(
		expect.objectContaining({
			where: {
				connectionId: "example-connection",
				claimedAt: null,
				expiresAt: { gt: now },
			},
		}),
	);
	expect(f.updateMany).toHaveBeenCalledWith({
		where: {
			id: "r1",
			connectionId: "example-connection",
			claimedAt: null,
		},
		data: { claimedAt: now },
	});
});

it("keeps an answer once, only from the connection that took the request, while it is still waited for", async () => {
	f.updateMany.mockResolvedValueOnce({ count: 1 });
	expect(
		await answerLoopRelayRequest("example-connection", "r1", 200, "x", now),
	).toBe(true);
	expect(f.updateMany).toHaveBeenCalledWith({
		where: {
			id: "r1",
			connectionId: "example-connection",
			claimedAt: { not: null },
			respondedAt: null,
			expiresAt: { gt: now },
		},
		data: { status: 200, response: "x", respondedAt: now },
	});
	f.updateMany.mockResolvedValueOnce({ count: 0 });
	expect(
		await answerLoopRelayRequest("other-connection", "r1", 200, "x", now),
	).toBe(false);
});

it("reads an answer once and drops the row; nothing before there is one", async () => {
	f.findUnique.mockResolvedValueOnce({
		status: null,
		response: null,
		respondedAt: null,
	});
	expect(await takeLoopRelayAnswer("r1")).toBeNull();
	expect(f.deleteMany).not.toHaveBeenCalled();
	f.findUnique.mockResolvedValueOnce({
		status: 201,
		response: "y",
		respondedAt: now,
	});
	expect(await takeLoopRelayAnswer("r1")).toEqual({
		status: 201,
		response: "y",
	});
	expect(f.deleteMany).toHaveBeenCalledWith({ where: { id: "r1" } });
});

it("finds only an active Loop connection kept under the relay address, never a direct one or a bridge", async () => {
	const row = {
		id: "example-connection",
		kind: "FABRIC_LOOP",
		isActive: true,
		url: LOOP_RELAY_ORIGIN,
		projectId: "example-project",
		userId: "example-user",
		scope: "SOMETHING",
		encryptedNotifySecret: "enc",
	};
	f.server.mockResolvedValueOnce(row);
	expect(await getLoopRelayConnection("example-connection")).toEqual({
		connectionId: "example-connection",
		projectId: "example-project",
		userId: "example-user",
		scope: "PRIVATE",
		encryptedNotifySecret: "enc",
	});
	for (const other of [
		{ url: "https://loop.example.com" },
		{ kind: "SESSIONS_BRIDGE" },
		{ isActive: false },
		{ encryptedNotifySecret: null },
	]) {
		f.server.mockResolvedValueOnce({ ...row, ...other });
		expect(await getLoopRelayConnection("example-connection")).toBeNull();
	}
	expect(isLoopRelayOrigin("https://loop-relay.invalid/x")).toBe(true);
	expect(isLoopRelayOrigin("https://loop.example.com")).toBe(false);
	expect(isLoopRelayOrigin("not a url")).toBe(false);
});

it("sweeps every connection's expired rows on enqueue, and refuses a request when too many wait for that server (Gemini 4 Neon review, phase 3 round 1)", async () => {
	f.create.mockResolvedValue({ id: "r1" });
	await enqueueLoopRelayRequest(connection, "ciphertext", now);
	expect(f.deleteMany).toHaveBeenCalledWith({
		where: { expiresAt: { lte: now } },
	});
	f.count.mockResolvedValueOnce(LOOP_RELAY_MAX_WAITING);
	await expect(
		enqueueLoopRelayRequest(connection, "ciphertext", now),
	).rejects.toBeInstanceOf(LoopRelayBusy);
	expect(f.create).toHaveBeenCalledTimes(1);
});

it("takes a poll only when it is later than the connection's last, in one conditional write", async () => {
	f.serverUpdate.mockResolvedValueOnce({ count: 1 });
	expect(await acceptLoopRelayPoll("example-connection", now)).toBe(true);
	expect(f.serverUpdate).toHaveBeenCalledWith({
		where: {
			id: "example-connection",
			OR: [
				{ loopRelayPolledAt: null },
				{ loopRelayPolledAt: { lt: now } },
			],
		},
		data: { loopRelayPolledAt: now },
	});
	f.serverUpdate.mockResolvedValueOnce({ count: 0 });
	expect(await acceptLoopRelayPoll("example-connection", now)).toBe(false);
});

it("says whether a poll is still the connection's latest", async () => {
	f.server.mockResolvedValueOnce({ loopRelayPolledAt: new Date(now) });
	expect(await isLatestLoopRelayPoll("example-connection", now)).toBe(true);
	f.server.mockResolvedValueOnce({
		loopRelayPolledAt: new Date(now.getTime() + 1),
	});
	expect(await isLatestLoopRelayPoll("example-connection", now)).toBe(false);
	f.server.mockResolvedValueOnce(null);
	expect(await isLatestLoopRelayPoll("example-connection", now)).toBe(false);
});
