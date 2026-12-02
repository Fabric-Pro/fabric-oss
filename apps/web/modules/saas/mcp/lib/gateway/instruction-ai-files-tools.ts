/**
 * Moving or copying a code repository's AI files into a separate instructions
 * repository over MCP, and syncing a copy one way from its code repository
 * (specs/2026-10-21-ai-artifacts-hub §5.2; specs/2026-12-01-copy-ai-files).
 * The same command functions as the Portal and the v1 API
 * (`@repo/api` repository-sync `consolidate` and `consolidation-cleanup`),
 * so every transport runs the same checks and writes the same audit rows.
 *
 * Gates, per call: the declared scope, then the gateway's project gate with
 * the caller's LIVE permission, which answers an unreachable or
 * cross-organization project as not found; the commands then check the live
 * INSTRUCTION_CREATE and PROJECT_SETTINGS_EDIT themselves. Reads need
 * `instructions:read`; anything that creates a repository, changes where the
 * instructions come from, writes a commit or merges a pull request is
 * project configuration: `projects:write`.
 *
 * No tool takes a GitHub token: a token never travels through a model's
 * context. Creating the repository uses the caller's stored GitHub
 * credential, and a `TOKEN_REQUIRED` refusal sends the person to the Portal.
 */

import {
	defineFabricTools,
	TOOL_ANNOTATIONS,
} from "@repo/temporal/fabric-tool-definition";
import { parlumeAuditActor } from "./parlume-audit-actor";
import { errorResult, jsonResult } from "./tool-results";
import {
	type PlatformToolHandler,
	type ToolFamily,
	toolFamily,
} from "./tools/tool-family";
import type { GatewaySession, ToolCallResult } from "./types";

type ProjectAccess =
	| { status: "allowed"; organizationId: string | null }
	| { status: "not-found" }
	| { status: "forbidden" };

/** The gateway's project gate, as `platform-tools.ts` implements it. */
export interface InstructionAiFilesToolAccess {
	resolveGatewayProjectWriteAccessWithHost(
		projectId: string,
		session: GatewaySession,
		permission: "INSTRUCTION_READ" | "INSTRUCTION_CREATE",
	): Promise<ProjectAccess>;
}

const project = { projectId: { type: "string" } } as const;

const INSTRUCTION_AI_FILES_TOOL_DEFINITIONS = defineFabricTools([
	{
		name: "fabric_get_instruction_ai_files",
		description:
			"Newest move or copy of a code repository's AI files, and its last sync.",
		inputSchema: {
			type: "object",
			properties: project,
			required: ["projectId"],
		},
		annotations: TOOL_ANNOTATIONS.read,
		scope: "instructions:read",
	},
	{
		name: "fabric_preview_instruction_ai_files",
		description:
			"A code repository's AI files, as a move or copy takes them.",
		inputSchema: {
			type: "object",
			properties: {
				...project,
				repositoryIntegrationId: { type: "string" },
			},
			required: ["projectId", "repositoryIntegrationId"],
		},
		annotations: TOOL_ANNOTATIONS.read,
		scope: "projects:write",
	},
	{
		name: "fabric_start_instruction_ai_files",
		description:
			"New GitHub instructions repository with the chosen AI files: COPY leaves the code repository, MOVE opens a cleanup pull request. Ask first.",
		inputSchema: {
			type: "object",
			properties: {
				...project,
				repositoryIntegrationId: { type: "string" },
				mode: { type: "string", enum: ["COPY", "MOVE"] },
				repositoryName: { type: "string", maxLength: 100 },
				repositoryOwner: { type: "string", maxLength: 100 },
				private: { type: "boolean" },
				include: {
					type: "array",
					items: { type: "string" },
					maxItems: 5000,
				},
			},
			required: [
				"projectId",
				"repositoryIntegrationId",
				"mode",
				"repositoryName",
				"include",
			],
		},
		annotations: TOOL_ANNOTATIONS.write,
		scope: "projects:write",
	},
	{
		name: "fabric_sync_instruction_ai_files",
		description:
			"Sync a copy one way from its code repository (source wins).",
		inputSchema: {
			type: "object",
			properties: project,
			required: ["projectId"],
		},
		annotations: TOOL_ANNOTATIONS.write,
		scope: "projects:write",
	},
	{
		name: "fabric_retry_instruction_ai_files",
		description: "Retry a failed move or copy of AI files.",
		inputSchema: {
			type: "object",
			properties: project,
			required: ["projectId"],
		},
		annotations: TOOL_ANNOTATIONS.write,
		scope: "projects:write",
	},
	{
		name: "fabric_get_instruction_ai_files_cleanup_pr",
		description: "A move's cleanup pull request, read live.",
		inputSchema: {
			type: "object",
			properties: project,
			required: ["projectId"],
		},
		annotations: TOOL_ANNOTATIONS.read,
		scope: "instructions:read",
	},
	{
		name: "fabric_merge_instruction_ai_files_cleanup_pr",
		description:
			"Merge a move's cleanup pull request by its confirmed number. Ask first.",
		inputSchema: {
			type: "object",
			properties: {
				...project,
				pullRequestNumber: {
					type: "string",
					pattern: "^[1-9][0-9]{0,9}$",
				},
			},
			required: ["projectId", "pullRequestNumber"],
		},
		annotations: TOOL_ANNOTATIONS.rewrite,
		scope: "projects:write",
	},
]);

function text(args: Record<string, unknown>, key: string): string | undefined {
	const value = args[key];
	return typeof value === "string" && value !== "" ? value : undefined;
}

type Gate =
	| { ok: true; projectId: string }
	| { ok: false; result: ToolCallResult };

function gate(
	projectId: string,
	resolved: ProjectAccess,
	permission: "INSTRUCTION_READ" | "INSTRUCTION_CREATE",
): Gate {
	if (resolved.status === "allowed" && resolved.organizationId) {
		return { ok: true, projectId };
	}
	if (resolved.status === "forbidden") {
		return {
			ok: false,
			result: errorResult(
				permission === "INSTRUCTION_READ"
					? "No permission to read this project's Coding Instructions"
					: "No permission to change this project's Coding Instructions",
			),
		};
	}
	// Not found, and the fail-closed arm: Coding Instructions are an
	// organization surface (ADR-018).
	return {
		ok: false,
		result: errorResult("Project not found or access denied"),
	};
}

async function actorFor(session: GatewaySession) {
	const { db } = await import("@repo/database");
	const user = await db.user.findUnique({
		where: { id: session.userId },
		select: { name: true },
	});
	const parlume = parlumeAuditActor(session);
	return {
		userId: session.userId,
		userName: user?.name ?? "",
		type:
			parlume?.type === "agent" || session.credential === "oauth"
				? ("agent" as const)
				: session.credential === "session"
					? ("user" as const)
					: ("api_key" as const),
		via: "mcp" as const,
	};
}

/** A command's refusal as the tool's error, with its code as `reason`. */
async function refusal(error: unknown): Promise<ToolCallResult> {
	const { ORPCError } = await import("@orpc/client");
	if (error instanceof ORPCError) {
		const data = (error.data ?? {}) as Record<string, unknown>;
		return errorResult(
			error.message,
			typeof data.code === "string" ? { reason: data.code } : undefined,
		);
	}
	throw error;
}

const commands = () =>
	import(
		"@repo/api/modules/projects/procedures/instructions/repository-sync/consolidate"
	);
const cleanupCommands = () =>
	import(
		"@repo/api/modules/projects/procedures/instructions/repository-sync/consolidation-cleanup"
	);

async function handleGetInstructionAiFiles(
	access: InstructionAiFilesToolAccess,
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const projectId = text(args, "projectId");
	if (!projectId) {
		return errorResult("projectId is required");
	}
	const g = gate(
		projectId,
		await access.resolveGatewayProjectWriteAccessWithHost(
			projectId,
			session,
			"INSTRUCTION_READ",
		),
		"INSTRUCTION_READ",
	);
	if (!g.ok) {
		return g.result;
	}
	try {
		const { getConsolidationCommand } = await commands();
		return jsonResult(
			await getConsolidationCommand(
				{ projectId },
				await actorFor(session),
			),
		);
	} catch (error) {
		return refusal(error);
	}
}

async function handlePreviewInstructionAiFiles(
	access: InstructionAiFilesToolAccess,
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const projectId = text(args, "projectId");
	const repositoryIntegrationId = text(args, "repositoryIntegrationId");
	if (!projectId || !repositoryIntegrationId) {
		return errorResult(
			"projectId and repositoryIntegrationId are required",
		);
	}
	const g = gate(
		projectId,
		await access.resolveGatewayProjectWriteAccessWithHost(
			projectId,
			session,
			"INSTRUCTION_CREATE",
		),
		"INSTRUCTION_CREATE",
	);
	if (!g.ok) {
		return g.result;
	}
	try {
		const { previewConsolidationCommand } = await commands();
		return jsonResult(
			await previewConsolidationCommand(
				{ projectId, repositoryIntegrationId },
				await actorFor(session),
			),
		);
	} catch (error) {
		return refusal(error);
	}
}

async function handleStartInstructionAiFiles(
	access: InstructionAiFilesToolAccess,
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const projectId = text(args, "projectId");
	if (!projectId) {
		return errorResult("projectId is required");
	}
	const g = gate(
		projectId,
		await access.resolveGatewayProjectWriteAccessWithHost(
			projectId,
			session,
			"INSTRUCTION_CREATE",
		),
		"INSTRUCTION_CREATE",
	);
	if (!g.ok) {
		return g.result;
	}
	const { startConsolidationInput, startConsolidationCommand } =
		await commands();
	const parsed = startConsolidationInput.safeParse({
		repositoryIntegrationId: args.repositoryIntegrationId,
		mode: args.mode,
		repository: {
			owner: text(args, "repositoryOwner") ?? null,
			name: args.repositoryName,
			private: args.private ?? true,
		},
		include: args.include,
	});
	if (!parsed.success) {
		return errorResult(
			parsed.error.issues[0]?.message ?? "Invalid arguments",
			{ reason: "INVALID_ARGUMENTS" },
		);
	}
	try {
		return jsonResult(
			await startConsolidationCommand(
				{ ...parsed.data, projectId },
				await actorFor(session),
			),
		);
	} catch (error) {
		return refusal(error);
	}
}

async function handleSyncInstructionAiFiles(
	access: InstructionAiFilesToolAccess,
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const projectId = text(args, "projectId");
	if (!projectId) {
		return errorResult("projectId is required");
	}
	const g = gate(
		projectId,
		await access.resolveGatewayProjectWriteAccessWithHost(
			projectId,
			session,
			"INSTRUCTION_CREATE",
		),
		"INSTRUCTION_CREATE",
	);
	if (!g.ok) {
		return g.result;
	}
	try {
		const { syncConsolidationCommand } = await commands();
		return jsonResult(
			await syncConsolidationCommand(
				{ projectId },
				await actorFor(session),
			),
		);
	} catch (error) {
		return refusal(error);
	}
}

async function handleRetryInstructionAiFiles(
	access: InstructionAiFilesToolAccess,
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const projectId = text(args, "projectId");
	if (!projectId) {
		return errorResult("projectId is required");
	}
	const g = gate(
		projectId,
		await access.resolveGatewayProjectWriteAccessWithHost(
			projectId,
			session,
			"INSTRUCTION_CREATE",
		),
		"INSTRUCTION_CREATE",
	);
	if (!g.ok) {
		return g.result;
	}
	try {
		const { retryConsolidationCommand } = await commands();
		return jsonResult(
			await retryConsolidationCommand(
				{ projectId },
				await actorFor(session),
			),
		);
	} catch (error) {
		return refusal(error);
	}
}

async function handleGetInstructionAiFilesCleanupPr(
	access: InstructionAiFilesToolAccess,
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const projectId = text(args, "projectId");
	if (!projectId) {
		return errorResult("projectId is required");
	}
	const g = gate(
		projectId,
		await access.resolveGatewayProjectWriteAccessWithHost(
			projectId,
			session,
			"INSTRUCTION_READ",
		),
		"INSTRUCTION_READ",
	);
	if (!g.ok) {
		return g.result;
	}
	try {
		const { getConsolidationCleanupPullRequestCommand } =
			await cleanupCommands();
		return jsonResult(
			await getConsolidationCleanupPullRequestCommand(
				{ projectId },
				await actorFor(session),
			),
		);
	} catch (error) {
		return refusal(error);
	}
}

async function handleMergeInstructionAiFilesCleanupPr(
	access: InstructionAiFilesToolAccess,
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const projectId = text(args, "projectId");
	const pullRequestNumber = text(args, "pullRequestNumber");
	if (!projectId || !pullRequestNumber) {
		return errorResult("projectId and pullRequestNumber are required");
	}
	const g = gate(
		projectId,
		await access.resolveGatewayProjectWriteAccessWithHost(
			projectId,
			session,
			"INSTRUCTION_CREATE",
		),
		"INSTRUCTION_CREATE",
	);
	if (!g.ok) {
		return g.result;
	}
	const {
		mergeConsolidationCleanupPullRequestInput,
		mergeConsolidationCleanupPullRequestCommand,
	} = await cleanupCommands();
	if (
		!mergeConsolidationCleanupPullRequestInput.safeParse({
			pullRequestNumber,
		}).success
	) {
		return errorResult("pullRequestNumber is not a pull request number", {
			reason: "INVALID_ARGUMENTS",
		});
	}
	try {
		return jsonResult(
			await mergeConsolidationCleanupPullRequestCommand(
				{ projectId, pullRequestNumber },
				await actorFor(session),
			),
		);
	} catch (error) {
		return refusal(error);
	}
}

export function createInstructionAiFilesTools(
	access: InstructionAiFilesToolAccess,
): ToolFamily {
	return toolFamily(
		INSTRUCTION_AI_FILES_TOOL_DEFINITIONS,
		new Map<string, PlatformToolHandler>([
			[
				"fabric_get_instruction_ai_files",
				(a, s) => handleGetInstructionAiFiles(access, a, s),
			],
			[
				"fabric_preview_instruction_ai_files",
				(a, s) => handlePreviewInstructionAiFiles(access, a, s),
			],
			[
				"fabric_start_instruction_ai_files",
				(a, s) => handleStartInstructionAiFiles(access, a, s),
			],
			[
				"fabric_sync_instruction_ai_files",
				(a, s) => handleSyncInstructionAiFiles(access, a, s),
			],
			[
				"fabric_retry_instruction_ai_files",
				(a, s) => handleRetryInstructionAiFiles(access, a, s),
			],
			[
				"fabric_get_instruction_ai_files_cleanup_pr",
				(a, s) => handleGetInstructionAiFilesCleanupPr(access, a, s),
			],
			[
				"fabric_merge_instruction_ai_files_cleanup_pr",
				(a, s) => handleMergeInstructionAiFilesCleanupPr(access, a, s),
			],
		]),
	);
}
