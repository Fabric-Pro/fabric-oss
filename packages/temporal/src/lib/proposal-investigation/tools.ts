/**
 * Read-only tools for the proposal investigation agent.
 *
 * Every tool reuses an existing read: the orchestrator's repository handler
 * (`code_search`, `code_tree`, `code_file_get`), its decisions handler, and
 * the chat's Living Memory, work item and document reads. Nothing here
 * writes. The caller checks the user's project access before building them.
 */

import { jsonSchema, tool } from "@repo/ai";
import { createFabricTool } from "../../activities/direct-chat/built-in-tools";
import type { StepHandler } from "../../activities/orchestrator/execution/handlers/types";
import {
	CODE_FILE_GET_DESCRIPTION,
	CODE_FILE_GET_INPUT_SCHEMA,
	CODE_SEARCH_DESCRIPTION,
	CODE_SEARCH_INPUT_SCHEMA,
	CODE_TREE_DESCRIPTION,
	CODE_TREE_INPUT_SCHEMA,
} from "../../workflows/orchestrator/project-repository-tool-schemas";

export interface InvestigationToolContext {
	projectId: string;
	userId: string;
	organizationId?: string;
}

/** A tool result is cut here so one big file cannot fill the context. */
const TOOL_RESULT_CHAR_CAP = 16_000;

function cap(text: string): string {
	return text.length > TOOL_RESULT_CHAR_CAP
		? `${text.slice(0, TOOL_RESULT_CHAR_CAP)}\n[… cut; read a narrower line range …]`
		: text;
}

/** Run one orchestrator step handler as a single read and return its text. */
async function runStep(
	handler: StepHandler,
	executor: string,
	inputs: Record<string, unknown>,
	context: InvestigationToolContext,
): Promise<string> {
	const result = await handler.execute({
		input: {
			step: {
				id: `investigation-${executor}`,
				description: `Run ${executor}`,
				type: "api",
				status: "in_progress",
				order: 1,
				app: executor,
				executor,
				inputs,
			},
			message: "",
			systemPrompt: "",
			variables: {},
			userId: context.userId,
			organizationId: context.organizationId,
			projectId: context.projectId,
			executionMode: "iterative",
			totalSteps: 1,
			stepIndex: 1,
			previousStepResults: [],
		},
		variables: {},
		toolCalls: [],
		startTime: Date.now(),
	});
	if (!result.handled || !result.output) {
		return result.error ?? `${executor} failed; try another source.`;
	}
	return cap(result.output.response ?? "");
}

const DECISIONS_INPUT_SCHEMA: Record<string, unknown> = {
	type: "object",
	properties: {
		status: {
			type: "string",
			description:
				"Optional status filter: PROPOSED, ACCEPTED, SUPERSEDED, DEPRECATED or REJECTED",
		},
		domain: {
			type: "string",
			description:
				"Optional domain filter: infra, data, ai, security, frontend or platform",
		},
	},
	required: [],
};

export async function buildInvestigationTools(
	context: InvestigationToolContext,
): Promise<Record<string, unknown>> {
	const [{ CodeSearchHandler }, { ArchitectureDecisionsHandler }] =
		await Promise.all([
			import(
				"../../activities/orchestrator/execution/handlers/code-search-handler"
			),
			import(
				"../../activities/orchestrator/execution/handlers/architecture-decisions-handler"
			),
		]);
	const code = new CodeSearchHandler();
	const decisions = new ArchitectureDecisionsHandler();
	const codeTool = (
		executor: string,
		description: string,
		schema: Record<string, unknown>,
	) =>
		tool({
			description,
			inputSchema: jsonSchema(schema as Parameters<typeof jsonSchema>[0]),
			execute: async (args: Record<string, unknown>) =>
				runStep(code, executor, args, context),
		} as unknown as Parameters<typeof tool>[0]);

	const tools: Record<string, unknown> = {
		code_search: codeTool(
			"code_search",
			CODE_SEARCH_DESCRIPTION,
			CODE_SEARCH_INPUT_SCHEMA,
		),
		code_tree: codeTool(
			"code_tree",
			CODE_TREE_DESCRIPTION,
			CODE_TREE_INPUT_SCHEMA,
		),
		code_file_get: codeTool(
			"code_file_get",
			`${CODE_FILE_GET_DESCRIPTION} Always pass startLine (1 for the top) so the lines come back numbered and can be cited.`,
			CODE_FILE_GET_INPUT_SCHEMA,
		),
		fabric_list_architecture_decisions: tool({
			description:
				"List the project's logged architecture decisions with their status (ACCEPTED decisions are binding rules, REJECTED ones are ruled out).",
			inputSchema: jsonSchema(
				DECISIONS_INPUT_SCHEMA as Parameters<typeof jsonSchema>[0],
			),
			execute: async (args: Record<string, unknown>) =>
				runStep(
					decisions,
					"fabric_list_architecture_decisions",
					args,
					context,
				),
		} as unknown as Parameters<typeof tool>[0]),
	};

	const shared = {
		userId: context.userId,
		organizationId: context.organizationId,
		projectId: context.projectId,
	};
	for (const toolId of [
		"project_rag_query",
		"fabric_list_project_features",
		"fabric_get_project_feature",
		"fabric_list_project_documents",
		"fabric_get_project_document",
	]) {
		Object.assign(tools, await createFabricTool(toolId, shared));
	}
	return tools;
}
