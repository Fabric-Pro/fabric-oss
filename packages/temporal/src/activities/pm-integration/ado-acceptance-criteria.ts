/**
 * Whether an Azure DevOps work item type carries the Acceptance Criteria field.
 *
 * Agile "User Story" and Scrum "Product Backlog Item" have
 * `Microsoft.VSTS.Common.AcceptanceCriteria`; other types (for example the
 * Basic process "Issue") may not. The push writes acceptance criteria to that
 * field only when the type's field list confirms it, and otherwise keeps them
 * inside `System.Description`, so they are never written where the form does
 * not show them.
 */
import { logger } from "@repo/logs";
import { resolveAdoTool } from "./ado-tool-surface";

export const ADO_ACCEPTANCE_CRITERIA_FIELD =
	"Microsoft.VSTS.Common.AcceptanceCriteria";

type RunAdoTool = (
	toolName: string,
	args: Record<string, unknown>,
) => Promise<{ success: boolean; output?: unknown }>;

/** Unwrap an MCP text-content payload into a plain object. */
function unwrapMcpObject(output: unknown): Record<string, unknown> | null {
	let data: unknown = output;
	if (data && typeof data === "object") {
		const obj = data as Record<string, unknown>;
		if (Array.isArray(obj.content)) {
			const textItem = (
				obj.content as Array<{ type?: string; text?: string }>
			).find((c) => c.type === "text");
			if (textItem?.text) {
				try {
					data = JSON.parse(textItem.text);
				} catch {
					return null;
				}
			}
		}
	}
	return data && typeof data === "object"
		? (data as Record<string, unknown>)
		: null;
}

async function readWorkItemType(
	availableTools: readonly string[],
	project: string,
	workItemId: string,
	runTool: RunAdoTool,
): Promise<string | null> {
	const numericId = Number.parseInt(workItemId, 10);
	const getCall = resolveAdoTool(availableTools, "get", {
		id: Number.isFinite(numericId) ? numericId : workItemId,
		project,
	});
	if (!getCall) {
		return null;
	}
	const result = await runTool(getCall.toolName, getCall.args);
	if (!result.success) {
		return null;
	}
	const fields = unwrapMcpObject(result.output)?.fields;
	const type =
		fields && typeof fields === "object"
			? (fields as Record<string, unknown>)["System.WorkItemType"]
			: undefined;
	return typeof type === "string" && type.length > 0 ? type : null;
}

const fieldSupportCache = new Map<string, boolean>();

/**
 * Resolve the type (from `workItemType`, else by reading `workItemId`) and
 * check its field list. Returns `false` when anything cannot be confirmed, so
 * the caller falls back to folding the acceptance criteria into the body.
 * A confirmed answer is cached per server config, project and type.
 */
export async function adoTypeHasAcceptanceCriteria(params: {
	availableTools: readonly string[];
	project: string;
	cacheKey: string;
	workItemType?: string | null;
	workItemId?: string | null;
	runTool: RunAdoTool;
}): Promise<boolean> {
	const { availableTools, project, runTool } = params;
	try {
		const workItemType =
			params.workItemType ??
			(params.workItemId
				? await readWorkItemType(
						availableTools,
						project,
						params.workItemId,
						runTool,
					)
				: null);
		if (!workItemType) {
			return false;
		}
		const key = `${params.cacheKey}\u0000${project}\u0000${workItemType}`;
		const cached = fieldSupportCache.get(key);
		if (cached !== undefined) {
			return cached;
		}
		const typeCall = resolveAdoTool(availableTools, "get_type", {
			project,
			workItemType,
		});
		if (!typeCall) {
			return false;
		}
		const result = await runTool(typeCall.toolName, typeCall.args);
		if (!result.success) {
			return false;
		}
		const fields = unwrapMcpObject(result.output)?.fields;
		if (!Array.isArray(fields)) {
			return false;
		}
		const supported = fields.some(
			(f) =>
				!!f &&
				typeof f === "object" &&
				(f as Record<string, unknown>).referenceName ===
					ADO_ACCEPTANCE_CRITERIA_FIELD,
		);
		fieldSupportCache.set(key, supported);
		return supported;
	} catch (error) {
		logger.warn(
			"[Story Sync] Could not read the ADO work item type's fields; keeping acceptance criteria in the description",
			{ error: error instanceof Error ? error.message : String(error) },
		);
		return false;
	}
}

/** Test hook: forget cached type lookups. */
export function clearAdoAcceptanceCriteriaCache(): void {
	fieldSupportCache.clear();
}
