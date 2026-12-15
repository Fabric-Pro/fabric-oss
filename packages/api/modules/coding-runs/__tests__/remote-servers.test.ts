import { beforeEach, describe, expect, it, vi } from "vitest";

const f = vi.hoisted(() => ({
	handlers: {} as Record<string, (args: any) => Promise<any>>,
	project: vi.fn(),
	findPair: vi.fn(),
	writePair: vi.fn(),
	member: vi.fn(),
	list: vi.fn(),
	readPreference: vi.fn(),
	writePreference: vi.fn(),
	create: vi.fn(),
	actor: vi.fn(),
	disable: vi.fn(),
	ready: vi.fn(),
	audit: vi.fn(),
	enabled: true,
	loop: false,
	defaultConfigured: true,
	createCredential: vi.fn(),
	createLoopServer: vi.fn(),
	rotate: vi.fn(),
	auditTx: vi.fn(),
	loopStatus: vi.fn(),
	loopRefusal: vi.fn(),
	loopClients: [] as Array<{ origin: string; token: string }>,
	createPairing: vi.fn(),
	sweepPairings: vi.fn(),
	completePairing: vi.fn(),
	retirePairings: vi.fn(),
	dropRelay: vi.fn(),
	loopReadiness: vi.fn(),
	forTarget: vi.fn(),
	rateLimit: vi.fn(),
	integrations: vi.fn(),
	tasks: vi.fn(),
}));
vi.mock("../../../lib/rate-limit", () => ({ checkRateLimit: f.rateLimit }));
vi.mock("@repo/database", () => ({
	LOOP_RELAY_ORIGIN: "https://loop-relay.invalid",
	db: {
		project: { findUnique: f.project },
		projectUserPreference: {
			findFirst: f.readPreference,
			upsert: f.writePreference,
		},
		projectLoopPairing: {
			findFirst: f.findPair,
			findUnique: f.findPair,
			updateMany: f.writePair,
		},
		projectRepositoryIntegration: { findMany: f.integrations },
		storyTask: { findMany: f.tasks },
		$transaction: (fn: (tx: unknown) => unknown) => fn({ tx: true }),
	},
	createCredential: f.createCredential,
	createLoopServer: f.createLoopServer,
	rotateLoopNotifySecret: f.rotate,
	recordAuditTx: f.auditTx,
	listRemoteAgentServers: f.list,
	createRemoteAgentServer: f.create,
	disableRemoteAgentServer: f.disable,
	dropLoopRelayRequestsOf: f.dropRelay,
	getRemoteAgentServerForActor: f.actor,
	createLoopPairing: f.createPairing,
	deleteExpiredLoopPairings: f.sweepPairings,
	completeLoopPairing: f.completePairing,
	retireOpenLoopPairings: f.retirePairings,
}));
vi.mock("../../organizations/lib/membership", () => ({
	requireOrgMembership: f.member,
}));
vi.mock("@repo/temporal/coding-execution-rollout", () => ({
	isFabricAgentsBridgeEnabled: () => f.enabled,
	isFabricLoopProviderEnabled: () => f.loop,
}));
vi.mock("@repo/utils/base-url", () => ({
	toAbsoluteUrl: (path: string) => `https://app.example.com${path}`,
}));
vi.mock("../../credential-manager/lib/context", () => ({
	credentialAuditMetadata: () => ({ provider: "CUSTOM" }),
}));
vi.mock("@repo/temporal/coding-execution", () => ({
	getBackgroundAgentsUrl: () => {
		if (!f.defaultConfigured) {
			throw new Error("Missing config");
		}
		return "https://deployment.example.com";
	},
	getBackgroundAgentsSecret: () => "example-secret",
	FabricBackgroundAdapter: class {
		executionReadiness = f.ready;
	},
	LoopClient: class {
		constructor(origin: string, token: string) {
			f.loopClients.push({ origin, token });
		}
		status = f.loopStatus;
		readiness = f.loopReadiness;
		static forTarget = f.forTarget;
	},
	loopSubmissionRefusal: f.loopRefusal,
	parseLoopStatus: (raw: unknown) =>
		raw && typeof raw === "object" && "capabilities" in raw ? raw : null,
}));
vi.mock("../../../lib/audit", () => ({ recordAuditFromRequest: f.audit }));
vi.mock("../../../orpc/procedures", () => {
	const root: any = {
		use: () => root,
		route: ({ path, method }: any) => {
			const chain: any = {
				input: () => chain,
				handler: (handler: any) => {
					f.handlers[`${method} ${path}`] = handler;
					return {};
				},
			};
			return chain;
		},
	};
	return {
		tenantProtectedProcedure: root,
		requireProjectPermission: vi.fn(),
		Permissions: { AGENT_EXECUTE: "agent:execute" },
	};
});
import "../procedures/remote-servers";
import { requireRemoteServerAccess } from "../lib/remote-server-access";

const context = { user: { id: "example-user" } };
const input = {
	projectId: "example-project",
	name: "Example server",
	url: "https://agents.example.com",
	scope: "PRIVATE",
	secret: "example-service-secret-with-32-characters",
};
beforeEach(() => {
	vi.clearAllMocks();
	f.enabled = true;
	f.loop = false;
	f.loopClients.length = 0;
	f.loopStatus.mockResolvedValue({ capabilities: { api: 1 } });
	f.loopRefusal.mockReturnValue(null);
	f.loopReadiness.mockResolvedValue(null);
	f.rateLimit.mockResolvedValue({
		allowed: true,
		remaining: 19,
		resetInSeconds: 60,
	});
	f.createCredential.mockResolvedValue({
		id: "example-credential",
		label: "Fabric Loop: Example server",
	});
	f.createLoopServer.mockImplementation(async (data) => ({
		id: "example-loop",
		name: data.name,
		scope: data.scope,
		url: data.url,
		kind: "FABRIC_LOOP",
		userId: data.userId,
	}));
	f.rotate.mockResolvedValue(true);
	f.project.mockResolvedValue({ organizationId: "example-org" });
	f.member.mockResolvedValue(null);
	f.ready.mockResolvedValue({ profileId: "example-profile" });
	f.list.mockResolvedValue([
		{ id: "example-server", userId: "example-user", scope: "PRIVATE" },
	]);
	f.create.mockImplementation(async ({ secret, ...data }) => ({
		id: "example-server",
		...data,
	}));
});
it("does not expose the connection owner ID or credentials in list responses", async () => {
	const result = await f.handlers["GET /coding-runs/remote-servers"]({
		input,
		context,
	});
	expect(result.servers[0]).toEqual({
		id: "example-server",
		scope: "PRIVATE",
		ownedByCaller: true,
	});
});
it("requires administrator consent before creating a team connection", async () => {
	await expect(
		f.handlers["POST /coding-runs/remote-servers"]({
			input: { ...input, scope: "TEAM" },
			context,
		}),
	).rejects.toMatchObject({ code: "FORBIDDEN" });
	expect(f.ready).not.toHaveBeenCalled();
	expect(f.create).not.toHaveBeenCalled();
});
it.each([
	"http://169.254.169.254",
	"https://user:password@agents.example.com",
	"https://agents.example.com/?token=secret",
	"https://agents.example.com/path",
	"http://agents.example.com",
])(
	"refuses unsafe server URL %s before probing or storing secrets",
	async (url) => {
		await expect(
			f.handlers["POST /coding-runs/remote-servers"]({
				input: { ...input, url },
				context,
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(f.ready).not.toHaveBeenCalled();
		expect(f.create).not.toHaveBeenCalled();
	},
);
it("verifies server identity then stores the connection without echoing its secret", async () => {
	const result = await f.handlers["POST /coding-runs/remote-servers"]({
		input,
		context,
	});
	expect(f.create).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: "example-user",
			profileId: "example-profile",
			secret: input.secret,
		}),
	);
	expect(JSON.stringify(result)).not.toContain(input.secret);
	expect(JSON.stringify(f.audit.mock.calls)).not.toContain(input.secret);
});
it("rejects a private or cross-project connection not visible to the caller", async () => {
	f.actor.mockResolvedValue(null);
	await expect(
		requireRemoteServerAccess({
			id: "other-server",
			projectId: "example-project",
			userId: "example-user",
		}),
	).rejects.toMatchObject({ code: "FORBIDDEN" });
});
it("keeps disabled rollout compatible without requiring the new table", async () => {
	f.enabled = false;
	expect(
		await f.handlers["GET /coding-runs/remote-servers"]({ input, context }),
	).toEqual({
		enabled: false,
		bridgeEnabled: false,
		loopEnabled: false,
		hasDefaultServer: false,
		canShare: false,
		servers: [],
	});
	expect(f.list).not.toHaveBeenCalled();
});

it("reports deployment server availability without returning its URL", async () => {
	f.defaultConfigured = true;
	const result = await f.handlers["GET /coding-runs/remote-servers"]({
		input,
		context,
	});
	expect(result.hasDefaultServer).toBe(true);
	expect(JSON.stringify(result)).not.toContain("deployment.example.com");
	f.defaultConfigured = false;
	const absent = await f.handlers["GET /coding-runs/remote-servers"]({
		input,
		context,
	});
	expect(absent.hasDefaultServer).toBe(false);
});

it("surfaces actionable workspace creation guidance when a fresh server reports workspace: false", async () => {
	f.ready.mockRejectedValueOnce(
		Object.assign(
			new Error("Execution readiness checks failed: workspace"),
			{
				code: "SESSION_VALIDATION_ERROR",
			},
		),
	);
	await expect(
		f.handlers["POST /coding-runs/remote-servers"]({ input, context }),
	).rejects.toMatchObject({
		code: "SERVICE_UNAVAILABLE",
		message:
			"This Fabric Agents server is reachable, but it has no workspace yet. Open the server Web UI or Fabric Agents Desktop, create a workspace, and verify again.",
	});
	expect(f.create).not.toHaveBeenCalled();
});

it("lists only allowlisted failed readiness checks and strips untrusted server tokens", async () => {
	f.ready.mockRejectedValueOnce(
		Object.assign(
			new Error(
				`Execution readiness checks failed: workspace, permissionPolicy, ${input.secret}, untrusted_key`,
			),
			{ code: "SESSION_VALIDATION_ERROR" },
		),
	);
	let thrown: unknown;
	try {
		await f.handlers["POST /coding-runs/remote-servers"]({
			input,
			context,
		});
	} catch (err) {
		thrown = err;
	}
	expect(thrown).toMatchObject({
		code: "SERVICE_UNAVAILABLE",
		message:
			"This Fabric Agents server is reachable, but it has no workspace yet and failed readiness checks (permissionPolicy). Create a workspace on the server, check its configuration, and verify again.",
	});
	expect(JSON.stringify(thrown)).not.toContain(input.secret);
	expect(JSON.stringify(thrown)).not.toContain("untrusted_key");
});

it("distinguishes execution secret auth rejection from generic reachability errors without echoing secrets", async () => {
	f.ready.mockRejectedValueOnce(
		Object.assign(new Error("Execution readiness authorization failed"), {
			code: "AUTH_ERROR",
		}),
	);
	let thrown: unknown;
	try {
		await f.handlers["POST /coding-runs/remote-servers"]({
			input,
			context,
		});
	} catch (err) {
		thrown = err;
	}
	expect(thrown).toMatchObject({
		code: "SERVICE_UNAVAILABLE",
		message:
			"The server rejected the execution service secret. Confirm that BACKGROUND_AGENTS_INTERNAL_SECRET on the server matches this secret (the Web UI token FABRIC_SERVER_TOKEN is separate) and try again.",
	});
	expect(JSON.stringify(thrown)).not.toContain(input.secret);
	expect(f.create).not.toHaveBeenCalled();
});

it("preserves the generic fallback message on unexpected network or protocol errors", async () => {
	f.ready.mockRejectedValueOnce(
		new Error(`connect ECONNREFUSED ${input.secret}`),
	);
	let thrown: unknown;
	try {
		await f.handlers["POST /coding-runs/remote-servers"]({
			input,
			context,
		});
	} catch (err) {
		thrown = err;
	}
	expect(thrown).toMatchObject({
		code: "SERVICE_UNAVAILABLE",
		message:
			"Could not verify this server. Check its URL, service secret, protocol version, and network access.",
	});
	expect(JSON.stringify(thrown)).not.toContain(input.secret);
});

const loopToken = `fab_${"a".repeat(40)}`;
const loopInput = {
	projectId: "example-project",
	name: "Example server",
	url: "https://loop.example.com",
	scope: "PRIVATE",
	kind: "FABRIC_LOOP",
	token: loopToken,
};

it("lists only Loop servers, with no default server, when only the Loop is on", async () => {
	f.enabled = false;
	f.loop = true;
	const result = await f.handlers["GET /coding-runs/remote-servers"]({
		input,
		context,
	});
	expect(result).toMatchObject({
		enabled: true,
		bridgeEnabled: false,
		loopEnabled: true,
		hasDefaultServer: false,
	});
	expect(f.list).toHaveBeenCalledWith("example-project", "example-user", [
		"FABRIC_LOOP",
	]);
});

it("connects a Loop server: the token becomes a Credential and the notify secret is shown once", async () => {
	f.loop = true;
	const result = await f.handlers["POST /coding-runs/remote-servers"]({
		input: loopInput,
		context,
	});
	expect(f.loopClients).toEqual([
		{ origin: "https://loop.example.com", token: loopToken },
	]);
	expect(f.createCredential).toHaveBeenCalledWith(
		expect.objectContaining({
			provider: "CUSTOM",
			kind: "API_KEY",
			origin: "https://loop.example.com",
			userId: "example-user",
			sharing: "PRIVATE",
			secret: { token: loopToken },
		}),
		{ tx: true },
	);
	const server = f.createLoopServer.mock.calls[0]?.[0];
	expect(server).toMatchObject({
		credentialId: "example-credential",
		url: "https://loop.example.com",
	});
	expect(server.notifySecret).toMatch(/^[A-Za-z0-9_-]{43}$/);
	expect(f.auditTx).toHaveBeenCalledTimes(2);
	expect(result.notify).toEqual({
		url: "https://app.example.com/api/loop/events/example-loop",
		secret: server.notifySecret,
		files: { config: "notify.json", secret: "notify-secret" },
	});
	expect(result).not.toHaveProperty("userId");
	expect(JSON.stringify(result)).not.toContain(loopToken);
	expect(JSON.stringify(f.auditTx.mock.calls)).not.toContain(loopToken);
	expect(JSON.stringify(f.auditTx.mock.calls)).not.toContain(
		server.notifySecret,
	);
});

it("refuses a Loop server while the Loop is off, before reaching it", async () => {
	await expect(
		f.handlers["POST /coding-runs/remote-servers"]({
			input: loopInput,
			context,
		}),
	).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
	expect(f.loopClients).toEqual([]);
	expect(f.createCredential).not.toHaveBeenCalled();
});

it("stores nothing when the Loop server's status refuses the connection", async () => {
	f.loop = true;
	f.loopRefusal.mockReturnValue("The Loop server is too old.");
	await expect(
		f.handlers["POST /coding-runs/remote-servers"]({
			input: loopInput,
			context,
		}),
	).rejects.toMatchObject({
		code: "PRECONDITION_FAILED",
		message: "The Loop server is too old.",
	});
	expect(f.createCredential).not.toHaveBeenCalled();
	expect(f.createLoopServer).not.toHaveBeenCalled();
});

it("stores nothing and never echoes the token when the Loop server can't be verified", async () => {
	f.loop = true;
	f.loopStatus.mockRejectedValue(
		Object.assign(new Error(`refused ${loopToken}`), { name: "AuthError" }),
	);
	let thrown: unknown;
	try {
		await f.handlers["POST /coding-runs/remote-servers"]({
			input: loopInput,
			context,
		});
	} catch (error) {
		thrown = error;
	}
	expect(thrown).toMatchObject({ code: "SERVICE_UNAVAILABLE" });
	expect(JSON.stringify(thrown)).not.toContain(loopToken);
	expect((thrown as Error).message).not.toContain(loopToken);
	expect(f.createCredential).not.toHaveBeenCalled();
});

it.each([
	"http://169.254.169.254",
	"https://loop.example.com/path",
	"https://user:password@loop.example.com",
])("refuses the unsafe Loop server URL %s before reaching it", async (url) => {
	f.loop = true;
	await expect(
		f.handlers["POST /coding-runs/remote-servers"]({
			input: { ...loopInput, url },
			context,
		}),
	).rejects.toMatchObject({ code: "BAD_REQUEST" });
	expect(f.loopClients).toEqual([]);
});

it("needs an administrator for a team Loop server, before reaching it", async () => {
	f.loop = true;
	await expect(
		f.handlers["POST /coding-runs/remote-servers"]({
			input: { ...loopInput, scope: "TEAM" },
			context,
		}),
	).rejects.toMatchObject({ code: "FORBIDDEN" });
	expect(f.loopClients).toEqual([]);
});

it("rotates no relay server's secret (it signs its polls with the one it paired with), and a relay server's disconnect drops what waited for it (Gemini 4 Neon review, phase 3 round 1)", async () => {
	f.loop = true;
	const relayServer = {
		id: "example-loop",
		kind: "FABRIC_LOOP",
		scope: "PRIVATE",
		userId: "example-user",
		isActive: true,
		url: "https://loop-relay.invalid",
	};
	f.actor.mockResolvedValue(relayServer);
	const rotate = f.handlers[
		"POST /coding-runs/remote-servers/{id}/rotate-notify-secret"
	] as (args: unknown) => Promise<unknown>;
	await expect(
		rotate({
			input: { projectId: "example-project", id: "example-loop" },
			context,
		}),
	).rejects.toMatchObject({ code: "BAD_REQUEST" });
	expect(f.rotate).not.toHaveBeenCalled();
	f.dropRelay.mockResolvedValue(undefined);
	const disconnect = f.handlers[
		"POST /coding-runs/remote-servers/{id}/disconnect"
	] as (args: unknown) => Promise<unknown>;
	await disconnect({
		input: { projectId: "example-project", id: "example-loop" },
		context,
	});
	expect(f.dropRelay).toHaveBeenCalledWith("example-loop");
	f.dropRelay.mockClear();
	f.actor.mockResolvedValue({
		...relayServer,
		url: "https://loop.example.com",
	});
	await disconnect({
		input: { projectId: "example-project", id: "example-loop" },
		context,
	});
	expect(f.dropRelay).not.toHaveBeenCalled();
});

it("rotates only a Loop server's notification secret, for its owner", async () => {
	f.loop = true;
	const rotate = f.handlers[
		"POST /coding-runs/remote-servers/{id}/rotate-notify-secret"
	] as (args: unknown) => Promise<{ notify: { secret: string } }>;
	f.actor.mockResolvedValue({
		id: "example-loop",
		kind: "SESSIONS_BRIDGE",
		scope: "PRIVATE",
		userId: "example-user",
		isActive: true,
	});
	await expect(
		rotate({
			input: { projectId: "example-project", id: "example-loop" },
			context,
		}),
	).rejects.toMatchObject({ code: "BAD_REQUEST" });

	f.actor.mockResolvedValue({
		id: "example-loop",
		kind: "FABRIC_LOOP",
		scope: "PRIVATE",
		userId: "other-user",
		isActive: true,
	});
	await expect(
		rotate({
			input: { projectId: "example-project", id: "example-loop" },
			context,
		}),
	).rejects.toMatchObject({ code: "FORBIDDEN" });
	expect(f.rotate).not.toHaveBeenCalled();

	f.actor.mockResolvedValue({
		id: "example-loop",
		kind: "FABRIC_LOOP",
		scope: "PRIVATE",
		userId: "example-user",
		isActive: true,
	});
	const result = await rotate({
		input: { projectId: "example-project", id: "example-loop" },
		context,
	});
	expect(f.rotate).toHaveBeenCalledWith(
		"example-loop",
		"example-project",
		result.notify.secret,
	);
	expect(JSON.stringify(f.audit.mock.calls)).not.toContain(
		result.notify.secret,
	);
});

it("makes a one-use pairing code: only its hash is kept, valid ten minutes, with the command to run", async () => {
	f.loop = true;
	f.sweepPairings.mockResolvedValue(0);
	f.createPairing.mockImplementation(async (data) => ({
		id: "example-pairing",
		expiresAt: data.expiresAt,
	}));
	const before = Date.now();
	const result = await f.handlers[
		"POST /coding-runs/remote-servers/pairings"
	]({
		input: {
			projectId: "example-project",
			name: "Build",
			scope: "PRIVATE",
		},
		context,
	});
	expect(result.code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
	expect(result.portal).toBe("https://app.example.com");
	expect(result.command).toBe(
		`fabric-cli loop pair https://app.example.com ${result.code} --server-url https://<this server>`,
	);
	const stored = f.createPairing.mock.calls[0]?.[0];
	expect(stored).toMatchObject({
		projectId: "example-project",
		userId: "example-user",
		name: "Build",
		scope: "PRIVATE",
	});
	expect(stored.codeHash).toMatch(/^[0-9a-f]{64}$/);
	expect(JSON.stringify(stored)).not.toContain(result.code);
	const minutes = (stored.expiresAt.getTime() - before) / 60_000;
	expect(minutes).toBeGreaterThan(9.9);
	expect(minutes).toBeLessThanOrEqual(10.01);
	expect(JSON.stringify(f.audit.mock.calls)).not.toContain(result.code);
	// (the maker's earlier codes for this project are retired first)
	expect(f.retirePairings).toHaveBeenCalledWith(
		"example-project",
		"example-user",
	);
	expect(f.retirePairings.mock.invocationCallOrder[0]).toBeLessThan(
		f.createPairing.mock.invocationCallOrder[0] ?? 0,
	);
});

it("makes a team pairing code only for an administrator, and none while the Loop is off", async () => {
	f.loop = true;
	await expect(
		f.handlers["POST /coding-runs/remote-servers/pairings"]({
			input: {
				projectId: "example-project",
				name: "Build",
				scope: "TEAM",
			},
			context,
		}),
	).rejects.toMatchObject({ code: "FORBIDDEN" });
	f.loop = false;
	await expect(
		f.handlers["POST /coding-runs/remote-servers/pairings"]({
			input: {
				projectId: "example-project",
				name: "Build",
				scope: "PRIVATE",
			},
			context,
		}),
	).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
	expect(f.createPairing).not.toHaveBeenCalled();
});

it("says whether the Loop is off in the token's workspace or not set up at all, asking its readiness", async () => {
	f.loop = true;
	const unavailable = Object.assign(new Error("404"), {
		name: "LoopItemUnavailable",
	});
	f.loopStatus.mockRejectedValue(unavailable);
	f.loopReadiness.mockResolvedValueOnce({
		ready: false,
		checks: [
			{ id: "enabled", status: "error", title: "Loop", detail: "Off" },
		],
	});
	await expect(
		f.handlers["POST /coding-runs/remote-servers"]({
			input: loopInput,
			context,
		}),
	).rejects.toMatchObject({
		message: expect.stringContaining("off in this token's workspace"),
	});
	f.loopReadiness.mockResolvedValueOnce(null);
	await expect(
		f.handlers["POST /coding-runs/remote-servers"]({
			input: loopInput,
			context,
		}),
	).rejects.toMatchObject({
		message: expect.stringContaining("isn't set up on that server"),
	});
	expect(f.createCredential).not.toHaveBeenCalled();
});

describe("a Loop server's readiness (Check)", () => {
	const check = (extra: Record<string, unknown> = {}) =>
		f.handlers["GET /coding-runs/remote-servers/{id}/readiness"]({
			input: {
				projectId: "example-project",
				id: "example-loop",
				...extra,
			},
			context,
		});
	const loopServer = {
		id: "example-loop",
		kind: "FABRIC_LOOP",
		name: "Example Loop",
		url: "https://loop.example.com",
		scope: "PRIVATE",
		userId: "example-user",
		isActive: true,
	};
	beforeEach(() => {
		f.loop = true;
		f.actor.mockResolvedValue(loopServer);
		f.loopStatus.mockResolvedValue({
			capabilities: { api: 1, criterionChecks: 1 },
		});
		f.forTarget.mockResolvedValue({
			status: f.loopStatus,
			readiness: f.loopReadiness,
		});
		f.project.mockResolvedValue({
			organizationId: "example-org",
			repositoryOwner: "acme",
			repositoryName: "app",
		});
		f.integrations.mockResolvedValue([
			{ repositoryOwner: "acme", repositoryName: "web" },
		]);
		f.tasks.mockResolvedValue([
			{ repositoryOwner: "Acme", repositoryName: "Worker" },
		]);
	});

	it("reads only this project's repositories: another is refused before the server is asked", async () => {
		await expect(check({ repo: "acme/secret-core" })).rejects.toMatchObject(
			{
				code: "FORBIDDEN",
			},
		);
		expect(f.forTarget).not.toHaveBeenCalled();
		expect(f.loopReadiness).not.toHaveBeenCalled();
		// its own, a connected one and an open task's (any case) are its
		f.loopReadiness.mockResolvedValue({ ready: true, checks: [] });
		for (const repo of ["acme/app", "ACME/web", "acme/worker"]) {
			await expect(check({ repo })).resolves.toMatchObject({
				available: true,
			});
		}
		expect(f.loopReadiness.mock.calls.map((call) => call[0])).toEqual([
			"acme/app",
			"ACME/web",
			"acme/worker",
		]);
		expect(f.integrations.mock.calls[0]?.[0]).toMatchObject({
			where: {
				projectId: "example-project",
				status: { not: "DISCONNECTED" },
			},
		});
		expect(f.tasks.mock.calls[0]?.[0]).toMatchObject({
			where: {
				story: { projectId: "example-project" },
				isCompleted: false,
			},
		});
	});

	it("with no repository, checks the project's own, and never passes on another repository's checks", async () => {
		f.loopReadiness.mockResolvedValue({
			ready: false,
			checks: [
				{ id: "enabled", status: "ok", title: "Loop", detail: "On" },
				{
					id: "approved:acme/app",
					status: "ok",
					title: "acme/app",
					detail: "Approved",
				},
				{
					id: "approved:acme/secret-core",
					status: "error",
					code: "not-approved",
					title: "acme/secret-core",
					detail: "Not approved",
				},
				{
					id: "agents:builder",
					status: "ok",
					title: "Builder",
					detail: "Builder: its agent can run",
				},
			],
		});
		const answer = await check();
		expect(f.loopReadiness).toHaveBeenCalledWith("acme/app");
		expect(answer.checks.map((entry: { id: string }) => entry.id)).toEqual([
			"enabled",
			"approved:acme/app",
			"agents:builder",
		]);
		// ready is worked out again from what is shown
		expect(answer.ready).toBe(true);
		expect(answer.canDispatch).toBe(false);
		// a project with no repository of its own: the server-wide checks only
		f.project.mockResolvedValue({
			organizationId: "example-org",
			repositoryOwner: null,
			repositoryName: null,
		});
		const wide = await check();
		expect(f.loopReadiness).toHaveBeenLastCalledWith(undefined);
		expect(wide.checks.map((entry: { id: string }) => entry.id)).toEqual([
			"enabled",
			"agents:builder",
		]);
	});

	it("says the rate limiter's own outage as one, never as checking too often", async () => {
		f.rateLimit.mockResolvedValueOnce({
			allowed: false,
			statusCode: 503,
			reason: "ratelimit-unavailable",
			remaining: 0,
			resetInSeconds: 60,
		});
		await expect(check()).rejects.toMatchObject({
			code: "SERVICE_UNAVAILABLE",
		});
		expect(f.loopReadiness).not.toHaveBeenCalled();
	});

	it("checks only a server the caller may use (another's private one, or another project's)", async () => {
		f.actor.mockResolvedValueOnce(null);
		await expect(check()).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(f.actor).toHaveBeenCalledWith(
			"example-loop",
			"example-project",
			"example-user",
		);
		expect(f.loopReadiness).not.toHaveBeenCalled();
	});

	it("refuses a server missing criterion checks before asking for repository readiness", async () => {
		f.loopStatus.mockResolvedValueOnce({ capabilities: { api: 1 } });
		await expect(check({ repo: "acme/app" })).rejects.toMatchObject({
			code: "PRECONDITION_FAILED",
		});
		expect(f.loopReadiness).not.toHaveBeenCalled();
	});

	it("reads the server's checks for the repository asked, as the caller", async () => {
		f.loopReadiness.mockResolvedValueOnce({
			ready: true,
			checks: [
				{ id: "enabled", status: "ok", title: "Loop", detail: "On" },
			],
		});
		await expect(check({ repo: "acme/app" })).resolves.toEqual({
			available: true,
			canDispatch: false,
			ready: true,
			checks: [
				{ id: "enabled", status: "ok", title: "Loop", detail: "On" },
			],
		});
		expect(f.loopReadiness).toHaveBeenCalledWith("acme/app");
		expect(f.forTarget.mock.calls[0]?.[0]).toMatchObject({
			kind: "FABRIC_LOOP",
			connectionId: "example-loop",
			userId: "example-user",
			organizationId: "example-org",
		});
		// an older server: not available, never an error
		f.loopReadiness.mockResolvedValueOnce(null);
		await expect(check()).resolves.toEqual({ available: false });
	});

	it("is only for a Loop server, only while the Loop is on, and limited per person and server", async () => {
		f.actor.mockResolvedValueOnce({
			...loopServer,
			kind: "SESSIONS_BRIDGE",
		});
		await expect(check()).rejects.toMatchObject({ code: "BAD_REQUEST" });
		f.loop = false;
		await expect(check()).rejects.toMatchObject({
			code: "PRECONDITION_FAILED",
		});
		f.loop = true;
		f.rateLimit.mockResolvedValueOnce({
			allowed: false,
			remaining: 0,
			resetInSeconds: 30,
		});
		await expect(check()).rejects.toMatchObject({
			code: "TOO_MANY_REQUESTS",
		});
		expect(f.rateLimit).toHaveBeenCalledWith(
			"loop-readiness:example-user:example-loop",
			20,
			60_000,
		);
		expect(f.loopReadiness).not.toHaveBeenCalled();
	});

	it("maps failures: a refusal a person must act on is PRECONDITION_FAILED, the network SERVICE_UNAVAILABLE, never a 500", async () => {
		const named = (name: string, extra: Record<string, unknown> = {}) =>
			Object.assign(new Error("x"), { name, ...extra });
		f.loopReadiness.mockRejectedValueOnce(
			named("AuthError", { problemCode: "REPO_DENIED" }),
		);
		await expect(check({ repo: "acme/app" })).rejects.toMatchObject({
			code: "PRECONDITION_FAILED",
			message: expect.stringContaining("may not use acme/app"),
		});
		f.forTarget.mockRejectedValueOnce(named("LoopCredentialUnavailable"));
		await expect(check()).rejects.toMatchObject({
			code: "PRECONDITION_FAILED",
			message: expect.stringContaining("disconnected"),
		});
		f.loopReadiness.mockRejectedValueOnce(named("NetworkError"));
		await expect(check()).rejects.toMatchObject({
			code: "SERVICE_UNAVAILABLE",
		});
		f.loopReadiness.mockRejectedValueOnce(new TypeError("boom"));
		await expect(check()).rejects.toMatchObject({
			code: "SERVICE_UNAVAILABLE",
		});
		// a refusal of the token itself, not of the repository: reconnect
		f.loopReadiness.mockRejectedValueOnce(named("AuthError"));
		await expect(check({ repo: "acme/app" })).rejects.toMatchObject({
			code: "PRECONDITION_FAILED",
			message: expect.stringContaining("reconnect the server"),
		});
	});
});

describe("a Loop server without a public address (the relay)", () => {
	it("is checked by the status it reported, never asked, and kept under the relay address with its relay URL returned", async () => {
		const { connectLoopServerAs } = await import("../lib/loop-connect");
		const status = { capabilities: { api: 1 } };
		const result = await connectLoopServerAs({
			organizationId: "example-org",
			projectId: "example-project",
			actor: {
				id: "example-user",
				email: "person@example.com",
				name: "P",
			},
			name: "Laptop",
			scope: "PRIVATE",
			origin: "https://loop-relay.invalid",
			reportedStatus: status,
			token: loopToken,
		});
		expect(f.loopClients).toEqual([]);
		expect(f.loopRefusal).toHaveBeenCalledWith(status);
		expect(f.createLoopServer.mock.calls[0]?.[0]).toMatchObject({
			url: "https://loop-relay.invalid",
		});
		expect(f.createCredential).toHaveBeenCalledWith(
			expect.objectContaining({ origin: "https://loop-relay.invalid" }),
			{ tx: true },
		);
		expect(result.relay).toEqual({
			url: "https://app.example.com/api/loop/relay/example-loop",
		});
	});

	it("refuses a relay server whose report isn't a status, or whose status the check refuses, storing nothing", async () => {
		const { connectLoopServerAs } = await import("../lib/loop-connect");
		const input = {
			organizationId: "example-org",
			projectId: "example-project",
			actor: {
				id: "example-user",
				email: "person@example.com",
				name: "P",
			},
			name: "Laptop",
			scope: "PRIVATE" as const,
			origin: "https://loop-relay.invalid",
			token: loopToken,
		};
		await expect(
			connectLoopServerAs({ ...input, reportedStatus: "fine, honestly" }),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		f.loopRefusal.mockReturnValueOnce(
			"This Loop server has no GitHub connection.",
		);
		await expect(
			connectLoopServerAs({
				...input,
				reportedStatus: { capabilities: { github: null } },
			}),
		).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
		expect(f.createLoopServer).not.toHaveBeenCalled();
	});

	it("is never a server address anyone may type: connecting it by hand is refused", async () => {
		const { trustedServerOrigin } = await import("../lib/loop-connect");
		expect(() =>
			trustedServerOrigin("https://loop-relay.invalid"),
		).toThrow();
	});
});

describe("Guided connection requests", () => {
	const requestId = "example-request";
	const proof = { requestId, verifier: "c".repeat(64) };
	const status = (action: string, fingerprint?: string) =>
		f.handlers["POST /coding-runs/remote-servers/pairings/status"]({
			input: {
				projectId: input.projectId,
				requestId,
				action,
				fingerprint,
			},
			context,
		});
	beforeEach(() => {
		f.loop = true;
		f.project.mockResolvedValue({
			name: "Project",
			organizationId: "example-org",
			organization: { name: "Organization" },
			repositoryOwner: "Example",
			repositoryName: "Repo",
		});
		f.createPairing.mockImplementation(async (data) => ({
			id: requestId,
			expiresAt: data.expiresAt,
		}));
		f.writePair.mockResolvedValue({ count: 1 });
	});
	it("binds one fingerprint to the project and repository, with separate owner consent", async () => {
		const { inspectDevice, hashProof } = await import("../lib/loop-device");
		const opened = await f.handlers[
			"POST /coding-runs/remote-servers/pairings"
		]({ input: { ...input, guidedRepo: "example/repo" }, context });
		expect(opened).toMatchObject({ requestId, code: "", command: "" });
		const row = { ...f.createPairing.mock.calls[0][0], id: requestId };
		f.findPair.mockResolvedValue(row);
		f.writePair.mockImplementation(async ({ where, data }) => {
			if (where.codeHash !== row.codeHash || row.consumedAt) {
				return { count: 0 };
			}
			Object.assign(row, data);
			return { count: 1 };
		});
		expect(await inspectDevice(proof)).toEqual({ pending: true });
		expect(row.codeHash).not.toContain(proof.verifier);
		expect(
			await inspectDevice({ ...proof, verifier: "b".repeat(64) }),
		).toBeNull();
		const fingerprint = hashProof(proof.verifier).slice(0, 12);
		expect(await status("status")).toMatchObject({
			state: "confirm",
			fingerprint,
		});
		expect(f.findPair).toHaveBeenLastCalledWith({
			where: {
				userId: context.user.id,
				projectId: input.projectId,
				id: requestId,
			},
		});
		expect(await inspectDevice(proof, "example/repo")).toBeNull();
		await expect(status("approve", "a".repeat(12))).rejects.toMatchObject({
			code: "CONFLICT",
		});
		expect(await status("approve", fingerprint)).toMatchObject({
			state: "approved",
		});
		expect(await inspectDevice(proof, "example/other")).toBeNull();
		expect(await inspectDevice(proof, "example/repo")).toMatchObject({
			grant: { scope: "PRIVATE", repo: "example/repo" },
		});
		f.project.mockResolvedValueOnce({
			organizationId: "example-org",
			repositoryOwner: "Example",
			repositoryName: "Other",
		});
		expect(await inspectDevice(proof)).toBeNull();
		await expect(status("approve", fingerprint)).rejects.toMatchObject({
			code: "CONFLICT",
		});
		const grant = await inspectDevice(proof, "example/repo", "original");
		if (!grant || grant.pending || !grant.claim) {
			throw new Error("No approved claim");
		}
		Object.assign(row, {
			consumedAt: new Date(),
			connectionId: "first",
			codeHash: grant.claim.receipt,
		});
		expect(await inspectDevice(proof)).toBeNull();
		expect(await inspectDevice(proof, "example/repo", "other")).toBeNull();
		expect(
			await inspectDevice(proof, "example/repo", "original"),
		).toMatchObject({
			claim: { connectionId: "first", secret: grant.claim.secret },
		});
		Object.assign(row, {
			consumedAt: null,
			connectionId: null,
			codeHash: grant.claim.codeHash,
		});
		await status("cancel");
		expect(await inspectDevice(proof)).toBeNull();
	});
	it("checks expiry, team administration and losing a concurrent transition", async () => {
		const row = {
			id: requestId,
			scope: "PRIVATE",
			codeHash: "d".repeat(64),
			expiresAt: new Date(0),
		};
		f.findPair.mockResolvedValue(row);
		expect(await status("approve")).toEqual({ state: "expired" });
		f.findPair.mockResolvedValue({
			...row,
			scope: "TEAM",
			expiresAt: new Date(Date.now() + 10000),
		});
		await expect(status("approve")).rejects.toMatchObject({
			code: "FORBIDDEN",
		});
		f.findPair.mockResolvedValue({
			...row,
			expiresAt: new Date(Date.now() + 10000),
		});
		f.writePair.mockResolvedValueOnce({ count: 0 });
		await expect(status("cancel")).rejects.toMatchObject({
			code: "CONFLICT",
		});
	});
});

describe("personal machine selection", () => {
	const save = (serverId: string | null, organizationId = "example-org") =>
		f.handlers["PUT /coding-runs/remote-servers/preference"]({
			context,
			input: { ...input, organizationId, serverId },
		});
	it("only changes the requesting person's preference and supports explicit clearing", async () => {
		await save("example-server");
		expect(f.writePreference).toHaveBeenCalledWith(
			expect.objectContaining({
				where: {
					projectId_userId: {
						projectId: input.projectId,
						userId: context.user.id,
					},
				},
				update: {
					organizationId: "example-org",
					preferredRemoteServerId: "example-server",
				},
			}),
		);
		await save(null);
		expect(f.writePreference.mock.calls[1][0].update).toEqual({
			organizationId: "example-org",
			preferredRemoteServerId: "",
		});
		expect(f.audit).toHaveBeenCalledTimes(2);
	});
	it("declines missing, dormant or cross-organization selections", async () => {
		await expect(save("other")).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		await expect(save("example-server", "other")).rejects.toMatchObject({
			code: "BAD_REQUEST",
		});
		f.list.mockResolvedValueOnce([{ id: "example-server", dormant: true }]);
		await expect(save("example-server")).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		expect(f.writePreference).not.toHaveBeenCalled();
	});
	it("distinguishes unset, cleared and inaccessible selections", async () => {
		const list = () =>
			f.handlers["GET /coding-runs/remote-servers"]({ input, context });
		for (const preferredRemoteServerId of [null, "", "example-server"]) {
			f.readPreference.mockResolvedValueOnce({ preferredRemoteServerId });
			expect(await list()).toMatchObject({
				preferredServerId: preferredRemoteServerId,
				preferredServerUnavailable: false,
			});
		}
		f.readPreference.mockResolvedValueOnce({
			preferredRemoteServerId: "example-server",
		});
		f.list.mockResolvedValueOnce([{ id: "example-server", dormant: true }]);
		expect(await list()).toMatchObject({
			preferredServerId: "",
			preferredServerUnavailable: true,
		});
		f.readPreference.mockResolvedValueOnce({
			preferredRemoteServerId: "removed-id",
		});
		expect(await list()).toMatchObject({
			preferredServerId: "",
			preferredServerUnavailable: true,
		});
	});
});
