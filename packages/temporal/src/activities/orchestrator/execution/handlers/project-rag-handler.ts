import { canReadChatProject } from "../../../shared/chat-project-access";
import {
	canUseProjectSources,
	checkProjectSources,
} from "../../../shared/stella-context";
/**
 * Project RAG Handler
 *
 * Handles dynamic project document retrieval during step execution.
 * Uses the project's RAG pipeline (Qdrant vector search + reranking)
 * to find relevant project contexts on-demand.
 *
 * Benefits:
 * - Only retrieves project documents when actually needed
 * - Can use refined queries from planning (better retrieval quality)
 * - Leverages project-specific RAG settings (topK, reranking, etc.)
 * - Reduces latency for queries that don't need project context
 */

import { findAiUsageLimitError } from "@repo/ai/lib/find-usage-limit-error";
import { rethrowIfDispatchStopped } from "@repo/utils/dispatch-guard";
import type { ExecuteStepInput, ExecuteStepOutput } from "../../types";
import type {
	HandlerContext,
	HandlerResult,
	StepHandler,
	ToolCallRecord,
} from "./types";

export class ProjectRagHandler implements StepHandler {
	readonly name = "project-rag";
	readonly capabilities = ["project_rag"];

	canHandle(input: ExecuteStepInput): boolean {
		const app = input.step.app;
		const executor = input.step.executor;

		// Check if this is a project RAG tool
		return Boolean(
			app === "project_rag_query" ||
				executor === "project_rag_query" ||
				app?.startsWith("project_rag") ||
				executor?.startsWith("project_rag"),
		);
	}

	async execute(context: HandlerContext): Promise<HandlerResult> {
		const { input } = context;
		const toolName =
			input.step.app || input.step.executor || "project_rag_query";

		console.log(`[ProjectRagHandler] Executing project RAG: ${toolName}`);

		try {
			const output = await this.executeProjectRag(input, toolName);
			return {
				handled: true,
				output,
			};
		} catch (error) {
			// Inside a chat turn's dispatch guard a stop is not a step failure
			// to report or fall back from; a no-op outside one.
			rethrowIfDispatchStopped(error);
			const usageLimitError = findAiUsageLimitError(error);
			if (usageLimitError) {
				throw usageLimitError;
			}
			const errorMessage =
				error instanceof Error ? error.message : String(error);
			console.error("[ProjectRagHandler] Project RAG failed:", error);
			return {
				handled: false,
				error: `Project RAG ${toolName} failed: ${errorMessage}`,
				shouldFallback: false,
			};
		}
	}

	private async executeProjectRag(
		input: ExecuteStepInput,
		toolName: string,
	): Promise<ExecuteStepOutput> {
		const startTime = Date.now();
		const stepInputs = input.step.inputs as
			| Record<string, unknown>
			| undefined;

		const toolCalls: ToolCallRecord[] = [];
		let result: string;

		// Extract query parameter
		const query =
			(stepInputs?.query as string) || input.step.description || "";
		const projectId = input.projectId;

		if (!query) {
			throw new Error("Query is required for project RAG");
		}

		if (!projectId) {
			// No project attached - return helpful message
			result =
				"No project is attached to this conversation. Please attach a project to enable project-specific context search. " +
				"You can attach a project using the project picker in the chat interface.";
			toolCalls.push({
				id: `project-rag-${Date.now()}`,
				name: toolName,
				args: { query },
				result: { message: "No project attached" },
				status: "success",
				durationMs: Date.now() - startTime,
			});
		} else {
			if (
				!input.organizationId ||
				!input.userId ||
				!(await canReadChatProject(
					projectId,
					input.userId,
					input.organizationId,
				))
			) {
				throw new Error(
					"Project context is unavailable to the current user.",
				);
			}
			const actor = {
				projectId,
				userId: input.userId,
				organizationId: input.organizationId,
			};
			if (!(await canUseProjectSources(actor))) {
				throw new Error(
					"Project context is unavailable to the current user.",
				);
			}
			const { retrieveProjectContexts, packContextPassagesForPrompt } =
				await import("@repo/rag");

			const ragStartTime = Date.now();
			const hits = await retrieveProjectContexts({
				chatSources: true,
				includeMatchedPassages: true,
				scopeHydratedContext: true,
				projectId,
				query,
				userId: input.userId,
				organizationId: input.organizationId,
			});

			const {
				results: contexts,
				notes,
				denied,
			} = await checkProjectSources(actor, hits);
			if (denied) {
				throw new Error(
					"Project context is unavailable to the current user.",
				);
			}
			const ragDurationMs = Date.now() - ragStartTime;

			if (contexts.length > 0) {
				if (
					!input.organizationId ||
					!input.userId ||
					!(await canReadChatProject(
						projectId,
						input.userId,
						input.organizationId,
					))
				) {
					throw new Error(
						"Project context is unavailable to the current user.",
					);
				}
				// Reserve the source labels and freshness checks before spending
				// the tool budget on verified passages.
				const packed = packContextPassagesForPrompt(contexts, {
					maxChars: 10_000,
					sourceNotes: notes,
				});
				result = packed.context;
				const shown = contexts.slice(0, packed.chunkCount);
				console.log(
					`[ProjectRagHandler] Found ${contexts.length} relevant contexts in ${ragDurationMs}ms`,
				);

				toolCalls.push({
					id: `project-rag-${Date.now()}`,
					name: toolName,
					args: { query, projectId },
					result: {
						contextCount: shown.length,
						contentLength: result.length,
						sources: shown.map((ctx) => ({
							name:
								ctx.sourcePath ||
								ctx.filename ||
								ctx.sourceTitle ||
								`Context ${ctx.id.slice(0, 8)}`,
							type: ctx.type,
							relevance: Math.round(ctx.score * 100) / 100,
						})),
					},
					status: "success",
					durationMs: ragDurationMs,
				});
			} else {
				result = `No relevant content found in project documents for query: "${query}". The project may not contain information related to this query, or you may need to adjust the search terms.`;
				console.log(
					`[ProjectRagHandler] No relevant contexts found in ${ragDurationMs}ms`,
				);

				toolCalls.push({
					id: `project-rag-${Date.now()}`,
					name: toolName,
					args: { query, projectId },
					result: {
						contextCount: 0,
						message: "No relevant content found",
					},
					status: "success",
					durationMs: ragDurationMs,
				});
			}
		}

		const durationMs = Date.now() - startTime;
		console.log(
			`[ProjectRagHandler] Project RAG completed in ${durationMs}ms`,
		);

		return {
			outputs: {
				response: result,
				toolResults: toolCalls,
				projectRagTool: toolName,
			},
			variables: {},
			toolCalls,
			response: result,
		};
	}
}
