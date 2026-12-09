/**
 * What a Fabric Loop run refuses or hides on the bridge's session paths:
 * no follow-up prompts, no live provider poll, no transcript, and nothing
 * of a colleague's PRIVATE Loop server.
 */
import { beforeEach, expect, it, vi } from "vitest";

const f = vi.hoisted(() => ({
	handlers: [] as Array<(request: unknown) => Promise<unknown>>,
	run: vi.fn(),
	projectAccess: vi.fn(),
	serverAccess: vi.fn(),
	provider: vi.fn(),
	addEvent: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	getCodingRun: f.run,
	hasProjectAccess: f.projectAccess,
	canEditProject: vi.fn(async () => true),
	isProjectReadOnly: vi.fn(async () => false),
	addCodingRunEvent: f.addEvent,
	db: {},
}));
vi.mock("@repo/temporal/coding-execution", () => ({
	getCodingExecutionProvider: f.provider,
}));
vi.mock("@repo/temporal/coding-execution-rollout", () => ({
	isFabricAgentsBridgeEnabled: () => true,
}));
vi.mock("../lib/remote-server-access", () => ({
	remoteServerConnectionId: (metadata: {
		executionTarget?: { connectionId?: string };
	}) => metadata?.executionTarget?.connectionId ?? null,
	requireRemoteServerAccess: f.serverAccess,
}));
vi.mock("../../../lib/audit", () => ({ recordAuditFromRequest: vi.fn() }));
vi.mock("../../../orpc/procedures", () => {
	const chain: Record<string, unknown> = {};
	Object.assign(chain, {
		use: () => chain,
		route: () => chain,
		input: () => chain,
		output: () => chain,
		handler: (fn: (request: unknown) => Promise<unknown>) => {
			f.handlers.push(fn);
			return {};
		},
	});
	return {
		tenantProtectedProcedure: chain,
		requireInputOrgPermission: vi.fn(),
		Permissions: {
			AGENT_READ: "agent:read",
			AGENT_EXECUTE: "agent:execute",
		},
		resolveOrganizationId: (id: string) => id,
	};
});

await import("../procedures/poll-live-status");
await import("../procedures/send-follow-up");
await import("../procedures/session-messages");
const [pollLiveStatus, sendFollowUp, sessionMessages] = f.handlers as [
	(request: unknown) => Promise<unknown>,
	(request: unknown) => Promise<unknown>,
	(request: unknown) => Promise<unknown>,
];

const request = (input: Record<string, unknown> = {}) => ({
	input: { id: "example-run", organizationId: "example-org", ...input },
	context: { user: { id: "example-colleague" }, session: {} },
});

beforeEach(() => {
	vi.clearAllMocks();
	f.projectAccess.mockResolvedValue(true);
	// A colleague's PRIVATE Loop server: the colleague may not use it.
	f.serverAccess.mockRejectedValue(
		Object.assign(new Error("Remote server not found"), {
			code: "NOT_FOUND",
		}),
	);
	f.run.mockResolvedValue({
		id: "example-run",
		projectId: "example-project",
		provider: "LOOP",
		status: "AWAITING_APPROVAL",
		providerSessionId: "example-item",
		providerMetadata: {
			executionRuntime: "fabric-loop",
			executionTarget: {
				kind: "FABRIC_LOOP",
				connectionId: "example-loop",
				url: "https://loop.example.com",
			},
			loop: { checkpoint: { id: "cp-1" }, fileScope: ["private.ts"] },
		},
	});
});

it("pollLiveStatus says a Loop run updates itself, revealing nothing of its server or item", async () => {
	const result = await pollLiveStatus(request());
	expect(result).toEqual({
		id: "example-run",
		provider: "LOOP",
		liveStatus: null,
		message: "Loop runs update by themselves",
	});
	expect(JSON.stringify(result)).not.toMatch(
		/loop\.example|example-item|private\.ts/,
	);
	expect(f.provider).not.toHaveBeenCalled();
});

it("sendFollowUp refuses a Loop run before reaching any server or writing", async () => {
	await expect(
		sendFollowUp(request({ message: "Also add a test" })),
	).rejects.toMatchObject({ code: "BAD_REQUEST" });
	expect(f.provider).not.toHaveBeenCalled();
	expect(f.addEvent).not.toHaveBeenCalled();
});

it("session messages are unavailable for a Loop run, with no server call", async () => {
	await expect(sessionMessages(request())).resolves.toEqual({
		available: false,
		messages: [],
		webUrl: null,
	});
	expect(f.provider).not.toHaveBeenCalled();
});

it("all three hide a run on a project the caller can't open", async () => {
	f.projectAccess.mockResolvedValue(false);
	await expect(pollLiveStatus(request())).rejects.toMatchObject({
		code: "FORBIDDEN",
	});
	await expect(sendFollowUp(request({ message: "x" }))).rejects.toMatchObject(
		{ code: "NOT_FOUND" },
	);
	await expect(sessionMessages(request())).rejects.toMatchObject({
		code: "NOT_FOUND",
	});
});
