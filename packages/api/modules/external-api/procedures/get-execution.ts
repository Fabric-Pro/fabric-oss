/**
 * Get Execution Status
 *
 * Polls the status and result of an agent execution.
 * Tenant-isolated: execution must belong to the same tenant as the API key.
 */

import { config } from "@repo/config";
import {
	db,
	getAgentTemplateInstanceForRead,
	getProjectAccessContext,
	isProjectSoftDeleted,
	type Prisma,
	readAgentExecutionAdmission,
	resolveExecutionChatMediaAccess,
} from "@repo/database";
import { getSignedUrl } from "@repo/storage";
import { readNativeExecutionState } from "../lib/native-execution-state";
import type { ExternalApiContext } from "../types";

export type AgentExecutionReadActor = Pick<
	ExternalApiContext,
	"userId" | "organizationId" | "boundProjectId"
> & { scopes: readonly string[] };

/**
 * Validate that a storage path belongs to the caller's tenant.
 * Prevents cross-tenant artifact access via forged storagePath values.
 */
function isOwnedByTenant(
	storagePath: string,
	ctx: AgentExecutionReadActor,
): boolean {
	const expectedPrefix = ctx.organizationId || ctx.userId;
	return storagePath.startsWith(`${expectedPrefix}/`);
}

const executionScope = {
	id: true,
	metadata: true,
	deployment: {
		select: { instanceId: true, userId: true, organizationId: true },
	},
} as const;
type ExecutionScope = Prisma.AgentDeploymentExecutionGetPayload<{
	select: typeof executionScope;
}>;
type ExecutionViewer = Pick<
	AgentExecutionReadActor,
	"userId" | "organizationId" | "boundProjectId"
>;

// Share checks only within a single page for one actor. Stream revalidation
// and individual run reads always create a fresh checker.
function executionScopeChecker(
	ctx: ExecutionViewer,
	destination: "inspector" | "api",
) {
	const instances = new Map<
		string,
		ReturnType<typeof getAgentTemplateInstanceForRead>
	>();
	const projects = new Map<string, Promise<boolean>>();
	async function projectAllowed(id: string) {
		const access = await getProjectAccessContext(id, ctx.userId);
		return (
			access?.organizationId === ctx.organizationId &&
			!(await isProjectSoftDeleted(id))
		);
	}
	return async (row: ExecutionScope) => {
		if (
			!ctx.organizationId ||
			row.deployment.userId !== ctx.userId ||
			row.deployment.organizationId !== ctx.organizationId
		) {
			return false;
		}
		const { instanceId } = row.deployment;
		let instance = instances.get(instanceId);
		if (!instance) {
			instance = getAgentTemplateInstanceForRead({
				instanceId,
				userId: ctx.userId,
				organizationId: ctx.organizationId,
			});
			instances.set(instanceId, instance);
		}
		const scoped = await instance;
		if (
			!scoped ||
			// The drawer only exposes Runs to the agent owner. Execution reads
			// and streams have a separate contract for shared agents.
			(destination === "inspector" &&
				scoped.instance.userId !== ctx.userId) ||
			(ctx.boundProjectId && scoped.projectId !== ctx.boundProjectId)
		) {
			return false;
		}
		const projectId = readAgentExecutionAdmission(row)?.dispatch.projectId;
		if (!projectId) {
			return true;
		}
		if (ctx.boundProjectId && ctx.boundProjectId !== projectId) {
			return false;
		}
		let allowed = projects.get(projectId);
		if (!allowed) {
			allowed = projectAllowed(projectId);
			projects.set(projectId, allowed);
		}
		return allowed;
	};
}

export async function canReadAgentExecution(
	executionId: string,
	ctx: AgentExecutionReadActor,
) {
	if (!ctx.organizationId) {
		return false;
	}
	const row = await db.agentDeploymentExecution.findFirst({
		where: {
			id: executionId,
			userId: ctx.userId,
			organizationId: ctx.organizationId,
		},
		select: executionScope,
	});
	return row ? executionScopeChecker(ctx, "api")(row) : false;
}

/** Resolve optional inspector links for one inbox page, never workflow IDs. */
export async function readableRunInstances(
	ids: string[],
	ctx: ExecutionViewer,
) {
	const result = new Map<string, string>();
	if (!ctx.organizationId || !ids.length) {
		return result;
	}
	const rows = await db.agentDeploymentExecution.findMany({
		where: {
			id: { in: ids },
			userId: ctx.userId,
			organizationId: ctx.organizationId,
		},
		select: executionScope,
	});
	const canRead = executionScopeChecker(ctx, "inspector");
	const batchSize = 5;
	for (let start = 0; start < rows.length; start += batchSize) {
		await Promise.all(
			rows.slice(start, start + batchSize).map(async (row) => {
				if (await canRead(row).catch(() => false)) {
					result.set(row.id, row.deployment.instanceId);
				}
			}),
		);
	}
	return result;
}

/** Revalidate before every emitted chunk; cancelling the transform cancels its source. */
export function authorizeAgentExecutionStream(
	stream: ReadableStream<Uint8Array>,
	executionId: string,
	ctx: AgentExecutionReadActor,
) {
	return stream.pipeThrough(
		new TransformStream<Uint8Array, Uint8Array>({
			async transform(chunk, controller) {
				if (!(await canReadAgentExecution(executionId, ctx))) {
					throw new Error("Execution access revoked");
				}
				controller.enqueue(chunk);
			},
		}),
	);
}

export async function getExecution(
	executionId: string,
	ctx: AgentExecutionReadActor,
) {
	if (!ctx.scopes.includes("agents:read") && !ctx.scopes.includes("*")) {
		return null;
	}
	if (!(await canReadAgentExecution(executionId, ctx))) {
		return null;
	}
	const tenantFilter = {
		organizationId: ctx.organizationId,
		userId: ctx.userId,
	};

	const execution = await db.agentDeploymentExecution.findFirst({
		where: {
			id: executionId,
			...tenantFilter,
		},
		select: {
			id: true,
			userId: true,
			organizationId: true,
			executionId: true,
			deploymentId: true,
			metadata: true,
			workflowId: true,
			runId: true,
			status: true,
			triggerType: true,
			priority: true,
			input: true,
			output: true,
			error: true,
			queuedAt: true,
			startedAt: true,
			completedAt: true,
			duration: true,
			inputTokens: true,
			outputTokens: true,
			totalCost: true,
			steps: {
				select: {
					stepNumber: true,
					stepType: true,
					name: true,
					status: true,
					startedAt: true,
					completedAt: true,
					duration: true,
				},
				orderBy: { stepNumber: "asc" },
			},
		},
	});

	if (!execution) {
		return null;
	}
	const native = await readNativeExecutionState(execution);
	// A role, project grant or binding may change while Temporal is being read.
	if (!(await canReadAgentExecution(executionId, ctx))) {
		return null;
	}
	const nativeStateAvailable = native.status !== undefined;
	const archived = ["COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"].includes(
		execution.status,
	);
	const status = native.status ?? (archived ? execution.status : "UNKNOWN");
	const output = nativeStateAvailable
		? (native.output ?? null)
		: execution.output;

	// Generate signed URLs for any artifacts in the output
	let artifacts:
		| Array<{
				id: string;
				name: string;
				mimeType: string;
				url: string;
		  }>
		| undefined;

	// Retain archived artifacts even when the authoritative result is newer than
	// the row projection. Every storage path is still checked before signing.
	const rawArtifacts = [execution.output, native.output].flatMap((value) => {
		const items = (value as Record<string, unknown> | null)?.artifacts;
		if (!Array.isArray(items)) {
			return [];
		}
		return items.filter(
			(
				artifact,
			): artifact is {
				id: string;
				name: string;
				mimeType: string;
				storagePath: string;
			} =>
				artifact !== null &&
				typeof artifact === "object" &&
				typeof artifact.id === "string" &&
				typeof artifact.name === "string" &&
				typeof artifact.mimeType === "string" &&
				typeof artifact.storagePath === "string",
		);
	});

	if (rawArtifacts && rawArtifacts.length > 0) {
		const bucket = config.storage.bucketNames.chatDocuments;
		const uniqueArtifacts = rawArtifacts.filter(
			(artifact, index, all) =>
				all.findIndex(
					(item) => item.storagePath === artifact.storagePath,
				) === index,
		);
		artifacts = [];
		for (const artifact of uniqueArtifacts) {
			if (!isOwnedByTenant(artifact.storagePath, ctx)) {
				continue;
			}
			const access = await resolveExecutionChatMediaAccess({
				storageKey: artifact.storagePath,
				userId: ctx.userId,
				organizationId: ctx.organizationId ?? null,
				execution: {
					userId: execution.userId,
					organizationId: execution.organizationId,
					startedAt: execution.startedAt,
					completedAt: execution.completedAt,
				},
			});
			if (access === "deny") {
				continue;
			}
			const url = await getSignedUrl(artifact.storagePath, {
				bucket,
				expiresIn: 3600,
			});
			artifacts.push({
				id: artifact.id,
				name: artifact.name,
				mimeType: artifact.mimeType,
				url,
			});
		}
	}

	if (!(await canReadAgentExecution(executionId, ctx))) {
		return null;
	}

	return {
		executionId: execution.id,
		projectId:
			readAgentExecutionAdmission(execution)?.dispatch.projectId ?? null,
		deploymentId: execution.deploymentId,
		workflowId: execution.workflowId,
		runId: native.runId ?? execution.runId,
		admissionStatus:
			native.runId || execution.runId || archived
				? "CONFIRMED"
				: "UNRESOLVED",
		status,
		executionStateSource: nativeStateAvailable ? "temporal" : "database",
		nativeStateAvailable,
		nativeReadStatus: native.nativeReadStatus,
		lastRecordedStatus: execution.status,
		progress: native.progress,
		result: native.result,
		priority: execution.priority,
		input: execution.input,
		output,
		error: nativeStateAvailable ? (native.error ?? null) : execution.error,
		queuedAt: execution.queuedAt,
		startedAt: native.startedAt ?? execution.startedAt,
		completedAt: nativeStateAvailable
			? (native.completedAt ?? null)
			: execution.completedAt,
		durationMs: nativeStateAvailable
			? (native.durationMs ?? null)
			: execution.duration,
		tokenUsage: {
			inputTokens: execution.inputTokens,
			outputTokens: execution.outputTokens,
			totalCost: execution.totalCost ? Number(execution.totalCost) : null,
		},
		steps: execution.steps,
		artifacts,
	};
}
