import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
	consume: vi.fn(),
	project: vi.fn(),
	lookup: vi.fn(),
	write: vi.fn(),
	permission: vi.fn(),
	user: vi.fn(),
	member: vi.fn(),
	connect: vi.fn(),
	rateLimit: vi.fn(),
	enabled: true,
}));

vi.mock("@repo/database", () => ({
	LOOP_RELAY_ORIGIN: "https://loop-relay.invalid",
	consumeLoopPairing: m.consume,
	db: {
		user: { findUnique: m.user },
		project: { findUnique: m.project },
		projectLoopPairing: { findUnique: m.lookup, updateMany: m.write },
	},
}));
vi.mock("@repo/api/lib/rate-limit", () => ({
	checkRateLimit: m.rateLimit,
	RATE_LIMIT_PRESETS: { auth: { limit: 5, windowMs: 60_000 } },
}));
vi.mock("@repo/api/modules/organizations/lib/membership", () => ({
	requireOrgMembership: m.member,
}));
vi.mock("@repo/api/orpc/middleware/require-permission", () => ({
	assertProjectPermission: m.permission,
}));
vi.mock("@repo/temporal/coding-execution-rollout", () => ({
	isFabricLoopProviderEnabled: () => m.enabled,
}));
vi.mock("@repo/api/modules/coding-runs/lib/loop-connect", async () => ({
	...(await vi.importActual<
		typeof import("@repo/api/modules/coding-runs/lib/loop-connect")
	>("@repo/api/modules/coding-runs/lib/loop-connect")),
	connectLoopServerAs: m.connect,
}));

import { ORPCError } from "@orpc/client";
import { loopPairingCodeHash } from "@repo/api/modules/coding-runs/lib/loop-connect";
import { POST } from "../route";

const TOKEN = `fab_abcdefghijkl_${"x".repeat(43)}`;
const pairing = {
	id: "example-pairing",
	projectId: "example-project",
	userId: "example-user",
	name: "Build server",
	scope: "PRIVATE" as const,
	expiresAt: new Date(Date.now() + 60_000),
};

function post(body: unknown) {
	return POST(
		new Request("https://app.example.com/api/loop/pair", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		}),
	);
}
const good = {
	code: "abcd 2345",
	server: { url: "https://loop.example.com", token: TOKEN, name: "loop" },
};

beforeEach(() => {
	vi.clearAllMocks();
	m.enabled = true;
	m.rateLimit.mockResolvedValue({ allowed: true });
	m.consume.mockResolvedValue(pairing);
	m.permission.mockResolvedValue({
		projectId: "example-project",
		organizationId: "example-org",
	});
	m.user.mockResolvedValue({
		id: "example-user",
		email: "person@example.com",
		name: "Person",
		banned: false,
		banExpires: null,
	});
	m.member.mockResolvedValue({ role: "member" });
	m.connect.mockResolvedValue({
		id: "example-loop",
		name: "Build server",
		notify: {
			url: "https://app.example.com/api/loop/events/example-loop",
			secret: "s".repeat(43),
			files: {},
		},
	});
});

it("spends the code and connects the server as the code's maker, answering with the notification target", async () => {
	const response = await post(good);
	expect(response.status).toBe(201);
	expect(response.headers.get("cache-control")).toBe("no-store");
	expect(await response.json()).toEqual({
		connection: { id: "example-loop", name: "Build server" },
		notify: {
			url: "https://app.example.com/api/loop/events/example-loop",
			secret: "s".repeat(43),
		},
	});
	expect(m.consume).toHaveBeenCalledWith(loopPairingCodeHash("ABCD-2345"));
	expect(m.permission).toHaveBeenCalledWith(
		"example-project",
		"example-user",
		"agent:execute",
	);
	expect(m.member).not.toHaveBeenCalled();
	expect(m.connect).toHaveBeenCalledWith(
		expect.objectContaining({
			organizationId: "example-org",
			projectId: "example-project",
			actor: {
				id: "example-user",
				email: "person@example.com",
				name: "Person",
			},
			name: "Build server",
			scope: "PRIVATE",
			origin: "https://loop.example.com",
			token: TOKEN,
			pairingId: "example-pairing",
		}),
	);
});

it("answers every unusable code alike, and never connects", async () => {
	m.consume.mockResolvedValue(null);
	const spent = await post(good);
	expect(spent.status).toBe(404);
	const malformed = await post({ ...good, code: "ABC" });
	expect(malformed.status).toBe(404);
	expect(await malformed.json()).toEqual(await spent.json());
	expect(m.consume).toHaveBeenCalledTimes(1);
	expect(m.connect).not.toHaveBeenCalled();
});

it("refuses when the maker may no longer connect: no longer able to run agents on the project (or its organization deleted), banned, or not an admin for a team server", async () => {
	m.permission.mockRejectedValueOnce(
		new ORPCError("FORBIDDEN", { message: "deleted organization" }),
	);
	expect((await post(good)).status).toBe(403);
	m.permission.mockResolvedValueOnce({
		projectId: "example-project",
		organizationId: null,
	});
	expect((await post(good)).status).toBe(403);
	m.user.mockResolvedValueOnce({
		id: "example-user",
		email: "person@example.com",
		name: "Person",
		banned: true,
		banExpires: null,
	});
	expect((await post(good)).status).toBe(403);
	m.consume.mockResolvedValue({ ...pairing, scope: "TEAM" });
	m.member.mockResolvedValue(null);
	expect((await post(good)).status).toBe(403);
	expect(m.member).toHaveBeenLastCalledWith("example-user", "example-org", [
		"owner",
		"admin",
	]);
	expect(m.connect).not.toHaveBeenCalled();
	// (a ban that ran out no longer counts)
	m.consume.mockResolvedValue(pairing);
	m.user.mockResolvedValueOnce({
		id: "example-user",
		email: "person@example.com",
		name: "Person",
		banned: true,
		banExpires: new Date(Date.now() - 1000),
	});
	expect((await post(good)).status).toBe(201);
});

it("refuses a bad body, a token of another shape and an untrusted address, without echoing the token", async () => {
	expect((await post({ code: "ABCD-2345" })).status).toBe(400);
	expect(
		(await post({ ...good, server: { ...good.server, token: "nope" } }))
			.status,
	).toBe(400);
	for (const url of [
		"http://loop.example.com",
		"https://loop.example.com/path",
		"https://user:pass@loop.example.com",
		"https://10.0.0.5",
		"https://169.254.169.254",
		"not a url",
	]) {
		const refused = await post({
			...good,
			server: { ...good.server, url },
		});
		expect(refused.status).toBe(400);
		expect(JSON.stringify(await refused.json())).not.toContain(TOKEN);
	}
	expect(m.connect).not.toHaveBeenCalled();
});

it("answers a failure to check the maker as a server error, never as their refusal", async () => {
	m.permission.mockRejectedValueOnce(new Error("database unavailable"));
	const response = await post(good);
	expect(response.status).toBe(500);
	expect(m.connect).not.toHaveBeenCalled();
});

it("says why the server was refused, and that it could not be reached", async () => {
	m.connect.mockRejectedValueOnce(
		new ORPCError("PRECONDITION_FAILED", { message: "The Loop is off." }),
	);
	const refused = await post(good);
	expect(refused.status).toBe(409);
	expect(await refused.json()).toEqual({ message: "The Loop is off." });
	m.connect.mockRejectedValueOnce(
		new ORPCError("SERVICE_UNAVAILABLE", {
			message: "Could not reach it.",
		}),
	);
	expect((await post(good)).status).toBe(502);
	m.connect.mockRejectedValueOnce(new Error(`boom ${TOKEN}`));
	const failed = await post(good);
	expect(failed.status).toBe(500);
	expect(JSON.stringify(await failed.json())).not.toContain(TOKEN);
});

it("answers 404 while the Loop is off, and honours the rate limit", async () => {
	m.enabled = false;
	expect((await post(good)).status).toBe(404);
	m.enabled = true;
	m.rateLimit.mockResolvedValue({
		allowed: false,
		statusCode: 429,
		resetInSeconds: 30,
	});
	const limited = await post(good);
	expect(limited.status).toBe(429);
	expect(limited.headers.get("retry-after")).toBe("30");
	expect(m.consume).not.toHaveBeenCalled();
});

it("refuses a body past its limit even when it is sent without a length", async () => {
	const big = new TextEncoder().encode(`{"code":"${"A".repeat(40_000)}"}`);
	const stream = new ReadableStream({
		start(controller) {
			controller.enqueue(big.slice(0, 20_000));
			controller.enqueue(big.slice(20_000));
			controller.close();
		},
	});
	const response = await POST(
		new Request("https://app.example.com/api/loop/pair", {
			method: "POST",
			body: stream,
			// @ts-expect-error: Node's Request needs this for a streamed body
			duplex: "half",
		}),
	);
	expect(response.status).toBe(413);
	expect(m.consume).not.toHaveBeenCalled();
});

it("counts attempts with no trusted proxy in one shared bucket, never one per user agent, and deployment-wide", async () => {
	await post(good);
	const keys = m.rateLimit.mock.calls.map((call) => call[0]);
	expect(keys).toEqual(["loop-pair:unknown", "loop-pair:deployment"]);
	m.rateLimit.mockReset();
	m.rateLimit.mockResolvedValueOnce({ allowed: true }).mockResolvedValueOnce({
		allowed: false,
		statusCode: 429,
		resetInSeconds: 10,
	});
	expect((await post(good)).status).toBe(429);
});

it("pairs a server without a public address: no URL, its own status, kept under the relay address, answered with its relay URL", async () => {
	const status = { capabilities: { api: 1, github: "app" } };
	m.connect.mockResolvedValueOnce({
		id: "example-loop",
		name: "Build server",
		notify: {
			url: "https://app.example.com/api/loop/events/example-loop",
			secret: "s".repeat(43),
			files: {},
		},
		relay: { url: "https://app.example.com/api/loop/relay/example-loop" },
	});
	const response = await post({
		code: "ABCD-2345",
		server: { relay: true, status, token: TOKEN },
	});
	expect(response.status).toBe(201);
	expect((await response.json()).relay).toEqual({
		url: "https://app.example.com/api/loop/relay/example-loop",
	});
	expect(m.connect).toHaveBeenCalledWith(
		expect.objectContaining({
			origin: "https://loop-relay.invalid",
			reportedStatus: status,
			token: TOKEN,
		}),
	);
});

it("refuses a body that is neither a server with an address nor a relay one, and the relay's own address typed in", async () => {
	for (const server of [
		{ relay: false, status: {}, token: TOKEN },
		{ token: TOKEN },
		// (both an address and the relay: refused, never read as either)
		{ url: "https://loop.example.com", relay: true, token: TOKEN },
		{
			url: "https://loop.example.com",
			relay: true,
			status: {},
			token: TOKEN,
		},
	]) {
		expect((await post({ code: "ABCD-2345", server })).status).toBe(400);
	}
	expect(
		(
			await post({
				code: "ABCD-2345",
				server: { url: "https://loop-relay.invalid", token: TOKEN },
			})
		).status,
	).toBe(400);
	expect(m.connect).not.toHaveBeenCalled();
});

it("only redeems the approved outbound device and validates access again before receipt recovery", async () => {
	const { deviceGrant, newDeviceHash } = await import(
		"@repo/api/modules/coding-runs/lib/loop-device"
	);
	m.project.mockResolvedValue({
		name: "Pickup",
		organizationId: "example-org",
		organization: { name: "Sample" },
		repositoryOwner: "example",
		repositoryName: "repo",
	});
	const bound = await deviceGrant(
		pairing.projectId,
		pairing.userId,
		pairing.scope,
	);
	if (!bound) {
		throw new Error("Missing grant");
	}
	const row = {
		...pairing,
		codeHash: newDeviceHash(bound.digest),
		connectionId: null,
		consumedAt: null,
	};
	m.lookup.mockResolvedValue(row);
	m.write.mockImplementation(async ({ data }) => {
		Object.assign(row, data);
		return { count: 1 };
	});
	const device = { requestId: row.id, verifier: "a".repeat(64) };
	const body = {
		device,
		repo: "example/repo",
		server: { token: TOKEN, relay: true, status: { ready: true } },
	};
	expect(await (await post({ probe: device })).json()).toEqual({
		pending: true,
	});
	expect((await post(body)).status).toBe(404);
	row.codeHash += ":approved";
	expect(await (await post({ probe: device })).json()).toEqual({
		grant: bound.grant,
	});
	expect((await post({ ...body, repo: "example/other" })).status).toBe(404);
	const response = await post(body);
	expect(response.status).toBe(201);
	expect(m.consume).not.toHaveBeenCalled();
	const claim = m.connect.mock.calls[0][0].deviceClaim;
	expect(claim.codeHash).toBe(row.codeHash);
	Object.assign(row, {
		codeHash: claim.receipt,
		consumedAt: new Date(),
		connectionId: "example-loop",
	});
	expect((await post(body)).status).toBe(201);
	expect(m.connect.mock.calls[1][0].deviceClaim).toMatchObject({
		connectionId: "example-loop",
		secret: claim.secret,
	});
	m.permission.mockRejectedValueOnce(new ORPCError("FORBIDDEN"));
	expect((await post(body)).status).toBe(403);
	expect(m.connect).toHaveBeenCalledTimes(2);
});

it("keeps guided probes out of the code bucket and preserves the deployment cap", async () => {
	const proof = { requestId: "example-request", verifier: "b".repeat(64) };
	m.rateLimit.mockResolvedValueOnce({
		allowed: false,
		statusCode: 429,
		resetInSeconds: 5,
	});
	await post({ probe: proof });
	expect(m.rateLimit.mock.calls[0]).toEqual([
		"device-loop-pair:unknown",
		30,
		60000,
	]);
	await post({ ...good, device: proof });
	expect(m.rateLimit.mock.calls[1]).toEqual(["loop-pair:unknown", 5, 60000]);
	expect(m.rateLimit.mock.calls[2]?.[0]).toBe("loop-pair:deployment");
});
