import { beforeEach, expect, it, vi } from "vitest";

const f = vi.hoisted(() => ({
	handlers: {} as Record<string, (args: any) => Promise<any>>,
	project: vi.fn(),
	member: vi.fn(),
	list: vi.fn(),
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
}));
vi.mock("@repo/database", () => ({
	db: {
		project: { findUnique: f.project },
		$transaction: (fn: (tx: unknown) => unknown) => fn({ tx: true }),
	},
	createCredential: f.createCredential,
	createLoopServer: f.createLoopServer,
	rotateLoopNotifySecret: f.rotate,
	recordAuditTx: f.auditTx,
	listRemoteAgentServers: f.list,
	createRemoteAgentServer: f.create,
	disableRemoteAgentServer: f.disable,
	getRemoteAgentServerForActor: f.actor,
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
	},
	loopStatusRefusal: f.loopRefusal,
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
