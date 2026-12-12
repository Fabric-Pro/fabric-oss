import { createHmac } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
	connection: vi.fn(),
	claim: vi.fn(),
	answer: vi.fn(),
	sweep: vi.fn(),
	accept: vi.fn(),
	latest: vi.fn(),
	rateLimit: vi.fn(),
	enabled: true,
}));

vi.mock("@repo/database", () => ({
	getLoopRelayConnection: m.connection,
	claimLoopRelayRequests: m.claim,
	answerLoopRelayRequest: m.answer,
	deleteExpiredLoopRelayRequests: m.sweep,
	acceptLoopRelayPoll: m.accept,
	isLatestLoopRelayPoll: m.latest,
}));
vi.mock("@repo/utils", () => ({
	encryptApiKey: (value: string) => `enc:${value}`,
	decryptApiKey: (value: string) => {
		if (!value.startsWith("enc:")) {
			throw new Error("bad ciphertext");
		}
		return value.replace("enc:", "");
	},
}));
vi.mock("@repo/api/lib/rate-limit", () => ({ checkRateLimit: m.rateLimit }));
vi.mock("@repo/temporal/coding-execution-rollout", () => ({
	isFabricLoopProviderEnabled: () => m.enabled,
}));

import { POST } from "../route";

const SECRET = "example-notify-secret";
const TOKEN = "fab_example_token_000000000000";

function sign(body: string, seconds = Math.floor(Date.now() / 1000)) {
	return `t=${seconds},v1=${createHmac("sha256", SECRET).update(`${seconds}.${body}`).digest("hex")}`;
}

function post(
	message: unknown,
	signature?: string | null,
	signal?: AbortSignal,
) {
	const body = JSON.stringify(message);
	const header = signature === undefined ? sign(body) : signature;
	return POST(
		new Request("https://app.example.com/api/loop/relay/example-loop", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				...(header ? { "x-fabric-loop-signature": header } : {}),
			},
			body,
			...(signal ? { signal } : {}),
		}),
		{ params: Promise.resolve({ connectionId: "example-loop" }) },
	);
}

const poll = {
	type: "loop.relay.poll",
	id: "p1",
	get at() {
		return Date.now();
	},
	waitMs: 0,
};

beforeEach(() => {
	vi.clearAllMocks();
	m.enabled = true;
	m.rateLimit.mockResolvedValue({ allowed: true });
	m.sweep.mockResolvedValue(0);
	m.accept.mockResolvedValue(true);
	m.latest.mockResolvedValue(true);
	m.claim.mockResolvedValue([]);
	m.connection.mockResolvedValue({
		connectionId: "example-loop",
		projectId: "example-project",
		userId: "example-user",
		scope: "PRIVATE",
		encryptedNotifySecret: `enc:${SECRET}`,
	});
});

it("hands a verified poll the requests waiting for its server, decrypted, token included, uncached", async () => {
	m.claim.mockResolvedValueOnce([
		{
			id: "r1",
			request: `enc:${JSON.stringify({
				method: "GET",
				path: "/api/fabric/v1/loop/items/item-1",
				headers: { authorization: `Bearer ${TOKEN}` },
			})}`,
		},
		{ id: "r2", request: "not encrypted" },
	]);
	const response = await post(poll);
	expect(response.status).toBe(200);
	expect(response.headers.get("cache-control")).toBe("no-store");
	expect(await response.json()).toEqual({
		requests: [
			{
				id: "r1",
				method: "GET",
				path: "/api/fabric/v1/loop/items/item-1",
				headers: { authorization: `Bearer ${TOKEN}` },
			},
		],
	});
	expect(m.claim).toHaveBeenCalledWith("example-loop");
	expect(m.sweep).toHaveBeenCalledWith();
	expect(m.accept).toHaveBeenCalledWith("example-loop", expect.any(Date));
});

it("takes each poll once: one no later than the last, or far from Fabric's clock, collects nothing (Gemini 4 Neon review, phase 3 round 1)", async () => {
	m.accept.mockResolvedValueOnce(false);
	expect((await post(poll)).status).toBe(401);
	expect((await post({ ...poll, at: Date.now() - 2 * 60_000 })).status).toBe(
		401,
	);
	expect((await post({ type: "loop.relay.poll", id: "p1" })).status).toBe(
		400,
	);
	expect(m.claim).not.toHaveBeenCalled();
});

it("takes nothing for a server that has hung up, and never lets a request's own id stand in for its row's", async () => {
	const gone = new AbortController();
	gone.abort();
	expect(await (await post(poll, undefined, gone.signal)).json()).toEqual({
		requests: [],
	});
	expect(m.claim).not.toHaveBeenCalled();
	m.claim.mockResolvedValueOnce([
		{
			id: "row-1",
			request: `enc:${JSON.stringify({ id: "forged", method: "GET", path: "/x", headers: {} })}`,
		},
	]);
	expect((await (await post(poll)).json()).requests[0].id).toBe("row-1");
});

it("waits for requests, then answers an empty list", async () => {
	vi.useFakeTimers();
	try {
		m.claim
			.mockResolvedValueOnce([])
			.mockResolvedValueOnce([])
			.mockResolvedValueOnce([
				{
					id: "r1",
					request: `enc:${JSON.stringify({ method: "GET", path: "/x", headers: {} })}`,
				},
			]);
		const pending = post({ ...poll, waitMs: 5000 });
		await vi.advanceTimersByTimeAsync(1200);
		const body = await (await pending).json();
		expect(body.requests).toHaveLength(1);
		const empty = post({ ...poll, waitMs: 1000 });
		await vi.advanceTimersByTimeAsync(1500);
		expect(await (await empty).json()).toEqual({ requests: [] });
	} finally {
		vi.useRealTimers();
	}
});

it("keeps a verified answer (encrypted) once; one nobody waits for is 410", async () => {
	m.answer.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
	const answer = {
		type: "loop.relay.answer",
		id: "a1",
		requestId: "r1",
		status: 200,
		contentType: "application/json",
		body: '{"id":"item-1"}',
	};
	expect((await post(answer)).status).toBe(202);
	expect(m.answer).toHaveBeenCalledWith(
		"example-loop",
		"r1",
		200,
		`enc:${JSON.stringify({ contentType: "application/json", body: '{"id":"item-1"}' })}`,
	);
	expect((await post(answer)).status).toBe(410);
});

it("refuses alike every message it can't verify: no, bad or old signature, another secret, an unknown or non-relay connection", async () => {
	const body = JSON.stringify(poll);
	for (const signature of [
		null,
		"t=1,v1=00",
		sign(body, Math.floor(Date.now() / 1000) - 600),
	]) {
		expect((await post(poll, signature)).status).toBe(401);
	}
	m.connection.mockResolvedValueOnce(null);
	expect((await post(poll)).status).toBe(401);
	m.connection.mockResolvedValueOnce({
		connectionId: "example-loop",
		encryptedNotifySecret: "enc:another-secret-entirely",
	});
	expect((await post(poll)).status).toBe(401);
	expect(m.claim).not.toHaveBeenCalled();
	expect(m.answer).not.toHaveBeenCalled();
});

it("refuses a notification replayed here, another shape, an answer status out of range, and a body past its limit", async () => {
	for (const message of [
		{ type: "loop.ping", id: "x" },
		{ type: "loop.item.changed", id: "x", item: { id: "i" } },
		{
			type: "loop.relay.answer",
			id: "a",
			requestId: "r",
			status: 101,
			body: "",
		},
	]) {
		expect((await post(message)).status).toBe(400);
	}
	const big = {
		type: "loop.relay.answer",
		id: "a",
		requestId: "r",
		status: 200,
		body: "x".repeat(1024 * 1024 + 20_000),
	};
	expect((await post(big)).status).toBe(413);
	expect(m.answer).not.toHaveBeenCalled();
});

it("is off while the Loop is, and rate limited per connection only once verified", async () => {
	m.enabled = false;
	expect((await post(poll)).status).toBe(404);
	m.enabled = true;
	// (unsigned messages never touch the connection's own limit: Gemini 4
	// Neon review, phase 3 round 1)
	expect((await post(poll, null)).status).toBe(401);
	expect(m.rateLimit).not.toHaveBeenCalled();
	m.rateLimit.mockResolvedValueOnce({
		allowed: false,
		statusCode: 429,
		resetInSeconds: 5,
	});
	expect((await post(poll)).status).toBe(429);
	expect(m.rateLimit).toHaveBeenLastCalledWith(
		"loop-relay:example-loop",
		600,
		60_000,
	);
});

it("limits by the client address the trusted proxy names, before anything is checked", async () => {
	vi.stubEnv("TRUSTED_PROXY_IP_HEADER", "x-real-ip");
	try {
		m.rateLimit.mockResolvedValueOnce({
			allowed: false,
			statusCode: 429,
			resetInSeconds: 5,
		});
		const response = await POST(
			new Request("https://app.example.com/api/loop/relay/example-loop", {
				method: "POST",
				headers: { "x-real-ip": "203.0.113.7" },
				body: JSON.stringify(poll),
			}),
			{ params: Promise.resolve({ connectionId: "example-loop" }) },
		);
		expect(response.status).toBe(429);
		expect(m.rateLimit.mock.calls[0]?.[0]).toMatch(/^loop-relay-client:/);
		expect(m.connection).not.toHaveBeenCalled();
	} finally {
		vi.unstubAllEnvs();
	}
});

it("reads no body without a signature header and a relay connection, and a poll a newer one replaced claims nothing (Gemini 4 Neon review, phase 3 round 2)", async () => {
	const unread = new ReadableStream({
		pull() {
			throw new Error("the body was read");
		},
	});
	const response = await POST(
		new Request("https://app.example.com/api/loop/relay/example-loop", {
			method: "POST",
			body: unread,
			duplex: "half",
		} as RequestInit),
		{ params: Promise.resolve({ connectionId: "example-loop" }) },
	);
	expect(response.status).toBe(401);
	m.latest.mockResolvedValueOnce(false);
	expect(await (await post(poll)).json()).toEqual({ requests: [] });
	expect(m.claim).not.toHaveBeenCalled();
});
