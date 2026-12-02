/**
 * The v1 routes that move or copy a code repository's AI files and sync a
 * copy (specs/2026-12-01-copy-ai-files): which scope each needs, that the
 * gate is asked before any command runs, that the commands get an API actor
 * named by the key, and that a command's refusal keeps its status and code.
 * The commands themselves are covered beside them in `repository-sync`.
 */
import { Permissions } from "@repo/permissions";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
	class ORPCError extends Error {
		constructor(
			readonly code: string,
			readonly options: {
				message: string;
				data?: Record<string, unknown>;
			},
		) {
			super(options.message);
		}
		get data() {
			return this.options.data;
		}
	}
	return {
		ORPCError,
		scopes: [] as string[],
		resolveInstructionProject: vi.fn(),
		getConsolidationCommand: vi.fn(),
		previewConsolidationCommand: vi.fn(),
		startConsolidationCommand: vi.fn(),
		retryConsolidationCommand: vi.fn(),
		syncConsolidationCommand: vi.fn(),
		getConsolidationCleanupPullRequestCommand: vi.fn(),
		mergeConsolidationCleanupPullRequestCommand: vi.fn(),
	};
});

vi.mock("@orpc/client", () => ({ ORPCError: m.ORPCError }));
vi.mock("@repo/database", () => ({
	db: { user: { findUnique: async () => ({ name: "Example Dev" }) } },
}));
vi.mock("../instruction-project-gate", () => ({
	resolveInstructionProject: m.resolveInstructionProject,
}));
vi.mock(
	"../../projects/procedures/instructions/repository-sync/consolidate",
	async () => {
		const { z } = await import("zod");
		return {
			getConsolidationCommand: m.getConsolidationCommand,
			previewConsolidationCommand: m.previewConsolidationCommand,
			startConsolidationCommand: m.startConsolidationCommand,
			retryConsolidationCommand: m.retryConsolidationCommand,
			syncConsolidationCommand: m.syncConsolidationCommand,
			startConsolidationInput: z.object({
				repositoryIntegrationId: z.string().min(1),
				mode: z.enum(["MOVE", "COPY"]).default("MOVE"),
				repository: z.object({
					owner: z.string().nullable(),
					name: z.string().min(1),
					private: z.boolean().default(true),
				}),
				token: z.string().optional(),
				include: z.array(z.string()).min(1),
			}),
		};
	},
);
vi.mock(
	"../../projects/procedures/instructions/repository-sync/consolidation-cleanup",
	async () => {
		const { z } = await import("zod");
		return {
			getConsolidationCleanupPullRequestCommand:
				m.getConsolidationCleanupPullRequestCommand,
			mergeConsolidationCleanupPullRequestCommand:
				m.mergeConsolidationCleanupPullRequestCommand,
			mergeConsolidationCleanupPullRequestInput: z.object({
				pullRequestNumber: z.string().regex(/^[1-9][0-9]{0,9}$/),
			}),
		};
	},
);
vi.mock("../../external-api/middleware/api-key-auth", () => ({
	requireScope:
		(scope: string) =>
		async (
			c: { json: (body: unknown, status: number) => Response },
			next: () => Promise<void>,
		) => {
			if (!m.scopes.includes(scope)) {
				return c.json(
					{ error: `Missing required scope: ${scope}` },
					403,
				);
			}
			return next();
		},
}));

const { registerInstructionConsolidationRoutes } = await import(
	"../instruction-consolidation-routes"
);

const BASE = "/projects/project-example/instructions/consolidation";

function send(method: string, path: string, body?: unknown) {
	const app = new Hono();
	app.use("*", async (c, next) => {
		c.set("externalApiContext", {
			keyType: "organization",
			keyPrefix: "fab_exam",
			userId: "user-example",
			organizationId: "org-example",
			scopes: m.scopes,
		} as never);
		await next();
	});
	registerInstructionConsolidationRoutes(app as never);
	return app.request(path, {
		method,
		headers: { "content-type": "application/json" },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	m.scopes = ["instructions:read", "projects:write"];
	m.resolveInstructionProject.mockResolvedValue({
		userId: "user-example",
		organizationId: "org-example",
	});
	for (const command of [
		m.getConsolidationCommand,
		m.retryConsolidationCommand,
		m.syncConsolidationCommand,
	]) {
		command.mockResolvedValue({ run: null });
	}
});

const START = {
	repositoryIntegrationId: "integration-code",
	mode: "COPY",
	repository: { owner: "example-org", name: "example-ai-instructions" },
	include: ["CLAUDE.md"],
};

describe("v1 AI files routes", () => {
	it.each([
		["GET", "", "instructions:read"],
		["GET", "/cleanup-pull-request", "instructions:read"],
		["POST", "/preview", "projects:write"],
		["POST", "", "projects:write"],
		["POST", "/retry", "projects:write"],
		["POST", "/sync", "projects:write"],
		["POST", "/cleanup-pull-request/merge", "projects:write"],
	])("%s %s needs %s", async (method, suffix, scope) => {
		m.scopes = m.scopes.filter((s) => s !== scope);
		const response = await send(
			method,
			`${BASE}${suffix}`,
			method === "GET" ? undefined : {},
		);
		expect(response.status).toBe(403);
		expect(m.resolveInstructionProject).not.toHaveBeenCalled();
	});

	it("starts a copy as the key's owner, gated on INSTRUCTION_CREATE", async () => {
		m.startConsolidationCommand.mockResolvedValue({ run: { id: "run-1" } });
		const response = await send("POST", BASE, START);
		expect(response.status).toBe(202);
		expect(await response.json()).toEqual({
			data: { run: { id: "run-1" } },
		});
		expect(m.resolveInstructionProject.mock.calls[0]?.[2]).toMatchObject({
			requiredPermission: Permissions.INSTRUCTION_CREATE,
		});
		const [input, actor] = m.startConsolidationCommand.mock.calls[0] ?? [];
		expect(input).toMatchObject({
			projectId: "project-example",
			mode: "COPY",
			include: ["CLAUDE.md"],
		});
		expect(actor).toMatchObject({
			userId: "user-example",
			userName: "Example Dev",
			type: "api_key",
			via: "api",
			keyPrefix: "fab_exam",
		});
	});

	it("syncs a copy", async () => {
		const response = await send("POST", `${BASE}/sync`);
		expect(response.status).toBe(202);
		expect(m.syncConsolidationCommand).toHaveBeenCalledWith(
			{ projectId: "project-example" },
			expect.objectContaining({ via: "api" }),
		);
	});

	it("answers as the gate answers and runs nothing", async () => {
		m.resolveInstructionProject.mockResolvedValue({
			error: { message: "Project not found" },
			status: 404,
		});
		const response = await send("POST", `${BASE}/sync`);
		expect(response.status).toBe(404);
		expect(m.syncConsolidationCommand).not.toHaveBeenCalled();
	});

	it("keeps a refusal's status and code", async () => {
		m.syncConsolidationCommand.mockRejectedValue(
			new m.ORPCError("CONFLICT", {
				message: "A sync of this copy is already running.",
				data: { code: "SYNC_RUNNING" },
			}),
		);
		const response = await send("POST", `${BASE}/sync`);
		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({
			error: {
				message: "A sync of this copy is already running.",
				code: "SYNC_RUNNING",
			},
		});
	});

	it("refuses a body that is not a start, before the gate", async () => {
		const response = await send("POST", BASE, { mode: "COPY" });
		expect(response.status).toBe(400);
		expect(m.resolveInstructionProject).not.toHaveBeenCalled();
	});

	it("merges only a pull request number", async () => {
		const bad = await send("POST", `${BASE}/cleanup-pull-request/merge`, {
			pullRequestNumber: "seven",
		});
		expect(bad.status).toBe(400);
		m.mergeConsolidationCleanupPullRequestCommand.mockResolvedValue({
			pullRequest: { state: "MERGED" },
		});
		const ok = await send("POST", `${BASE}/cleanup-pull-request/merge`, {
			pullRequestNumber: "7",
		});
		expect(ok.status).toBe(200);
		expect(
			m.mergeConsolidationCleanupPullRequestCommand.mock.calls[0]?.[0],
		).toEqual({ projectId: "project-example", pullRequestNumber: "7" });
	});

	it("reads the newest run under INSTRUCTION_READ", async () => {
		const response = await send("GET", BASE);
		expect(response.status).toBe(200);
		expect(
			m.resolveInstructionProject.mock.calls[0]?.[2],
		).not.toHaveProperty("requiredPermission");
	});
});
