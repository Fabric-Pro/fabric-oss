/**
 * The AI files tools (move or copy a code repository's AI files, sync a copy,
 * a move's cleanup pull request): the scope each declares, the live
 * permission each asks the project gate for, that they call the same
 * commands as the Portal and the API as an MCP actor, that no tool takes a
 * GitHub token, and that a command's refusal keeps its code.
 */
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
		getConsolidationCommand: vi.fn(),
		previewConsolidationCommand: vi.fn(),
		startConsolidationCommand: vi.fn(),
		syncConsolidationCommand: vi.fn(),
		retryConsolidationCommand: vi.fn(),
		getConsolidationCleanupPullRequestCommand: vi.fn(),
		mergeConsolidationCleanupPullRequestCommand: vi.fn(),
		findUnique: vi.fn(async () => ({ name: "Example Dev" })),
	};
});

vi.mock("@orpc/client", () => ({ ORPCError: m.ORPCError }));
vi.mock("@repo/database", () => ({
	db: { user: { findUnique: m.findUnique } },
}));
vi.mock(
	"@repo/api/modules/projects/procedures/instructions/repository-sync/consolidate",
	async () => {
		const { z } = await import("zod");
		return {
			getConsolidationCommand: m.getConsolidationCommand,
			previewConsolidationCommand: m.previewConsolidationCommand,
			startConsolidationCommand: m.startConsolidationCommand,
			syncConsolidationCommand: m.syncConsolidationCommand,
			retryConsolidationCommand: m.retryConsolidationCommand,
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
	"@repo/api/modules/projects/procedures/instructions/repository-sync/consolidation-cleanup",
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

import { createInstructionAiFilesTools } from "../instruction-ai-files-tools";
import type { GatewaySession } from "../types";

const session = { userId: "user-1", credential: "oauth" } as GatewaySession;

function family(status: "allowed" | "not-found" | "forbidden" = "allowed") {
	const gate = vi.fn(async () =>
		status === "allowed" ? { status, organizationId: "org-1" } : { status },
	);
	return {
		gate,
		tools: createInstructionAiFilesTools({
			resolveGatewayProjectWriteAccessWithHost: gate,
		}),
	};
}

async function call(
	tools: ReturnType<typeof family>["tools"],
	name: string,
	args: Record<string, unknown>,
) {
	const handler = tools.handlers.get(name);
	if (!handler) {
		throw new Error(`${name} not registered`);
	}
	const result = await handler(args, session);
	const text = (result.content[0] as { text: string }).text;
	return { isError: result.isError === true, body: JSON.parse(text) };
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("AI files tools", () => {
	it("reads under instructions:read and changes under projects:write only", () => {
		const { tools } = family();
		const scopes = Object.fromEntries(
			Object.entries(tools.scopes).map(([name, value]) => [
				name,
				(value as { scope: string }).scope,
			]),
		);
		expect(scopes).toEqual({
			fabric_get_instruction_ai_files: "instructions:read",
			fabric_get_instruction_ai_files_cleanup_pr: "instructions:read",
			fabric_preview_instruction_ai_files: "projects:write",
			fabric_start_instruction_ai_files: "projects:write",
			fabric_sync_instruction_ai_files: "projects:write",
			fabric_retry_instruction_ai_files: "projects:write",
			fabric_merge_instruction_ai_files_cleanup_pr: "projects:write",
		});
	});

	it("takes no GitHub token", () => {
		const { tools } = family();
		const start = tools.definitions.find(
			(d) => d.name === "fabric_start_instruction_ai_files",
		);
		expect(Object.keys(start?.inputSchema.properties ?? {})).not.toContain(
			"token",
		);
	});

	it("starts a copy through the shared command as an MCP agent", async () => {
		const { tools, gate } = family();
		m.startConsolidationCommand.mockResolvedValue({ run: { id: "run-1" } });
		const result = await call(tools, "fabric_start_instruction_ai_files", {
			projectId: "proj-1",
			repositoryIntegrationId: "int-1",
			mode: "COPY",
			repositoryName: "example-ai-instructions",
			include: ["CLAUDE.md"],
			token: "ignored",
		});
		expect(result).toEqual({
			isError: false,
			body: { run: { id: "run-1" } },
		});
		expect(gate).toHaveBeenCalledWith(
			"proj-1",
			session,
			"INSTRUCTION_CREATE",
		);
		const [input, actor] = m.startConsolidationCommand.mock.calls[0] ?? [];
		expect(input).toMatchObject({
			projectId: "proj-1",
			mode: "COPY",
			repository: {
				owner: null,
				name: "example-ai-instructions",
				private: true,
			},
			include: ["CLAUDE.md"],
		});
		expect(input).not.toHaveProperty("token");
		expect(actor).toEqual({
			userId: "user-1",
			userName: "Example Dev",
			type: "agent",
			via: "mcp",
		});
	});

	it("syncs and retries under INSTRUCTION_CREATE", async () => {
		const { tools, gate } = family();
		m.syncConsolidationCommand.mockResolvedValue({ run: null });
		m.retryConsolidationCommand.mockResolvedValue({ run: null });
		await call(tools, "fabric_sync_instruction_ai_files", {
			projectId: "proj-1",
		});
		await call(tools, "fabric_retry_instruction_ai_files", {
			projectId: "proj-1",
		});
		expect(gate.mock.calls.map((c) => c[2])).toEqual([
			"INSTRUCTION_CREATE",
			"INSTRUCTION_CREATE",
		]);
		expect(m.syncConsolidationCommand).toHaveBeenCalledOnce();
		expect(m.retryConsolidationCommand).toHaveBeenCalledOnce();
	});

	it("reads under INSTRUCTION_READ", async () => {
		const { tools, gate } = family();
		m.getConsolidationCommand.mockResolvedValue({ run: null });
		m.getConsolidationCleanupPullRequestCommand.mockResolvedValue({
			pullRequest: null,
		});
		await call(tools, "fabric_get_instruction_ai_files", {
			projectId: "proj-1",
		});
		await call(tools, "fabric_get_instruction_ai_files_cleanup_pr", {
			projectId: "proj-1",
		});
		expect(gate.mock.calls.map((c) => c[2])).toEqual([
			"INSTRUCTION_READ",
			"INSTRUCTION_READ",
		]);
	});

	it("keeps a refusal's code", async () => {
		const { tools } = family();
		m.syncConsolidationCommand.mockRejectedValue(
			new m.ORPCError("CONFLICT", {
				message: "A sync of this copy is already running.",
				data: { code: "SYNC_RUNNING" },
			}),
		);
		const result = await call(tools, "fabric_sync_instruction_ai_files", {
			projectId: "proj-1",
		});
		expect(result).toEqual({
			isError: true,
			body: {
				error: "A sync of this copy is already running.",
				reason: "SYNC_RUNNING",
			},
		});
	});

	it("answers an unreachable project as not found and calls nothing", async () => {
		const { tools } = family("not-found");
		const result = await call(tools, "fabric_sync_instruction_ai_files", {
			projectId: "proj-other",
		});
		expect(result.isError).toBe(true);
		expect(result.body.error).toBe("Project not found or access denied");
		expect(m.syncConsolidationCommand).not.toHaveBeenCalled();
	});

	it("refuses a merge without a pull request number", async () => {
		const { tools } = family();
		const result = await call(
			tools,
			"fabric_merge_instruction_ai_files_cleanup_pr",
			{ projectId: "proj-1", pullRequestNumber: "0" },
		);
		expect(result.body.reason).toBe("INVALID_ARGUMENTS");
		expect(
			m.mergeConsolidationCleanupPullRequestCommand,
		).not.toHaveBeenCalled();
	});
});
