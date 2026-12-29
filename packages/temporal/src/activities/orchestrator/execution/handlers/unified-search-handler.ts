import { ragToolResultText } from "../../../../lib/rag-tool-result";
import {
	canUseProjectSources,
	checkProjectSources,
} from "../../../shared/stella-context";
/**
 * Unified Search Handler
 *
 * Handles knowledge search steps by querying all project-attached sources
 * in parallel via the unified search function.
 *
 * Replaces separate project-rag and workspace-rag calls with a single
 * search that fans out to: project contexts, workspace docs,
 * connector-backed docs, and optionally web search.
 *
 * The handler responds to both explicit "unified_search" tool calls
 * and the existing "project_rag_query" / "workspace_rag_query" tool names
 * for backward compatibility.
 */

import { findAiUsageLimitError } from "@repo/ai/lib/find-usage-limit-error";
import type {
	ConnectorProvider,
	FederatedSearchConfig,
} from "@repo/connectors";
// Static, not `await import(...)`: under the worker's tsx runtime a dynamic
// import of this ES-module package fails to link its named imports from
// @repo/database. See src/__tests__/worker-dynamic-imports.test.ts.
import { getOwnGitHubSearchToken } from "@repo/integrations/github";
import { getOwnSlackSearchSignIn } from "@repo/integrations/slack";
import { rethrowIfDispatchStopped } from "@repo/utils/dispatch-guard";
import {
	attachedWorkspaces,
	canReadChatProject,
} from "../../../shared/chat-project-access";
import type { ExecuteStepInput, ExecuteStepOutput } from "../../types";
import type {
	HandlerContext,
	HandlerResult,
	StepHandler,
	ToolCallRecord,
} from "./types";

export class UnifiedSearchHandler implements StepHandler {
	readonly name = "unified-search";
	readonly capabilities = ["unified_search", "project_knowledge_search"];

	canHandle(input: ExecuteStepInput): boolean {
		const app = input.step.app;
		const executor = input.step.executor;

		return Boolean(
			app === "unified_search" ||
				app === "project_rag_query" ||
				app === "workspace_rag_query" ||
				app === "workspace_rag_summarize" ||
				app === "project_knowledge_search" ||
				executor === "unified_search" ||
				executor === "project_rag_query" ||
				executor === "workspace_rag_query" ||
				executor === "workspace_rag_summarize" ||
				executor === "project_knowledge_search" ||
				app?.startsWith("unified_search") ||
				app?.startsWith("project_rag") ||
				app?.startsWith("workspace_rag") ||
				executor?.startsWith("unified_search") ||
				executor?.startsWith("project_rag") ||
				executor?.startsWith("workspace_rag"),
		);
	}

	async execute(context: HandlerContext): Promise<HandlerResult> {
		const { input } = context;
		const toolName =
			input.step.app || input.step.executor || "unified_search";

		console.log(
			`[UnifiedSearchHandler] Executing unified search: ${toolName}`,
		);

		try {
			const output = await this.executeUnifiedSearch(input, toolName);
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

			console.error(
				"[UnifiedSearchHandler] Unified search failed:",
				error,
			);
			return {
				handled: false,
				error: "This knowledge source is unavailable. Check access or try again.",
				shouldFallback: false,
			};
		}
	}

	private async executeUnifiedSearch(
		input: ExecuteStepInput,
		toolName: string,
	): Promise<ExecuteStepOutput> {
		const startTime = Date.now();
		const stepInputs = input.step.inputs as
			| Record<string, unknown>
			| undefined;

		const query =
			(stepInputs?.query as string) || input.step.description || "";
		const projectId = input.projectId;
		const workspaceIds = attachedWorkspaces(
			input.workspaceIds,
			stepInputs?.workspaceIds,
		);
		if (
			!input.organizationId ||
			!input.userId ||
			(projectId &&
				!(await canReadChatProject(
					projectId,
					input.userId,
					input.organizationId,
				)))
		) {
			throw new Error(
				"This knowledge source is unavailable to the current user.",
			);
		}

		if (!query) {
			throw new Error("Query is required for unified search");
		}

		const toolCalls: ToolCallRecord[] = [];
		let result: string;

		if (
			!projectId &&
			(toolName.startsWith("workspace_rag") ||
				toolName === "unified_search") &&
			workspaceIds.length > 0
		) {
			const { retrieveWorkspaceDocumentsActivity } = await import(
				"../../../direct-chat/rag-retrieval"
			);
			const ragResult = await retrieveWorkspaceDocumentsActivity(
				query,
				input.userId,
				input.organizationId,
				workspaceIds,
				undefined,
				10,
				0.3,
				{ usageConversationId: input.conversationId },
			);
			result = ragResult.unavailable
				? ragToolResultText("workspace", query, ragResult)
				: ragResult.context ||
					ragToolResultText("workspace", query, ragResult);
			toolCalls.push({
				id: `unified-search-${Date.now()}`,
				name: toolName,
				args: { query, workspaceIds },
				result: {
					chunkCount: ragResult.chunkCount,
					sources: ragResult.sources,
					...(ragResult.unavailable ? { message: result } : {}),
				},
				status: ragResult.unavailable ? "error" : "success",
				durationMs: Date.now() - startTime,
			});
		} else if (!projectId) {
			result =
				"No project is attached to this conversation. " +
				"Please attach a project to enable knowledge search.";
			toolCalls.push({
				id: `unified-search-${Date.now()}`,
				name: toolName,
				args: { query },
				result: { message: "No project attached" },
				status: "success",
				durationMs: Date.now() - startTime,
			});
		} else {
			console.log(
				"[UnifiedSearchHandler] Searching authorized project sources",
			);

			const { projectSearch, formatUnifiedResultsForPrompt } =
				await import("@repo/rag");
			const { searchAllFederated } = await import("@repo/connectors");
			const {
				canUseWorkflowIntegrations,
				getFederatedSearchConnections,
				getFederatedGitHubSearchScope,
			} = await import("@repo/database");

			const explicitSources = stepInputs?.sources as
				| Array<
						| "project-context"
						| "workspace"
						| "connector"
						| "artifact"
						| "web"
				  >
				| undefined;
			const requestedSources =
				explicitSources ??
				(toolName.startsWith("project_rag")
					? (["project-context"] as const)
					: toolName.startsWith("workspace_rag")
						? (["workspace", "connector"] as const)
						: ([
								"project-context",
								...(workspaceIds.length > 0
									? (["workspace", "connector"] as const)
									: []),
							] as const));

			const { userId, organizationId } = input;
			const federatedConfigMap = new Map<
				ConnectorProvider,
				FederatedSearchConfig
			>();
			if (
				organizationId &&
				requestedSources.includes("connector") &&
				(await canUseWorkflowIntegrations(userId, organizationId))
			) {
				const connections =
					await getFederatedSearchConnections(organizationId);
				for (const connection of connections) {
					if (connection.provider === "SLACK") {
						const signIn = await getOwnSlackSearchSignIn(
							userId,
							organizationId,
						);
						if (!signIn) {
							console.warn(
								"[UnifiedSearchHandler] Slack search skipped because the searcher has no usable Slack sign-in.",
							);
							continue;
						}
						// The OAuth callback stores the connecting person's Slack user
						// ID (U…/W…) here, not the team ID (Fizzy #3704), so this check
						// applies only to rows that carry a team ID; a user ID leaves
						// the connection's workspace unknown and the search proceeds
						// with the searcher's own token.
						const workspaceId = connection.externalWorkspaceId;
						if (
							workspaceId &&
							!/^[UW][A-Z0-9]+$/.test(workspaceId) &&
							signIn.teamId &&
							workspaceId !== signIn.teamId
						) {
							console.warn(
								"[UnifiedSearchHandler] Slack search skipped because the sign-in belongs to a different workspace.",
							);
							continue;
						}
						federatedConfigMap.set("SLACK", {
							credentials: { userAccessToken: signIn.token },
							providerConfig: {},
						});
					} else if (connection.provider === "GITHUB") {
						const token = await getOwnGitHubSearchToken(
							userId,
							organizationId,
						);
						if (!token) {
							console.warn(
								"[UnifiedSearchHandler] GitHub search skipped because the searcher has no usable GitHub sign-in.",
							);
							continue;
						}
						const scope = await getFederatedGitHubSearchScope(
							connection.id,
							organizationId,
						);
						if (!scope) {
							continue;
						}
						federatedConfigMap.set("GITHUB", {
							credentials: { accessToken: token },
							providerConfig: { owner: scope.owner ?? undefined },
						});
					}
				}
			}

			let liveUnavailable = false;
			const actor = { projectId, userId, organizationId };
			const readsContext = requestedSources.includes("project-context");
			if (readsContext && !(await canUseProjectSources(actor))) {
				throw new Error(
					"Project context is unavailable to the current user.",
				);
			}
			const searchResponse = await projectSearch({
				checkChatSources: (rows) => checkProjectSources(actor, rows),
				conversationId: input.conversationId,
				projectId,
				query,
				userId: input.userId,
				organizationId: input.organizationId,
				workspaceIds,
				sources: [...requestedSources],
				perSourceLimit: 5,
				totalLimit: 10,
				federatedSearchFn:
					federatedConfigMap.size > 0
						? async (searchQuery, maxResults) => {
								const results = await searchAllFederated(
									searchQuery,
									federatedConfigMap,
									maxResults,
									() => {
										liveUnavailable = true;
									},
								);
								return results.map((result) => ({
									id: result.id,
									content: result.content,
									source: {
										type: "connector" as const,
										name: result.sourceName,
										badge: `${result.provider} Live`,
										url: result.url,
										freshness: "live",
										filename: result.title,
									},
									relevance: 0.82,
									metadata: {
										...result.metadata,
										title: result.title,
										author: result.author,
										provider: result.provider,
										externalTimestamp:
											result.externalTimestamp?.toISOString(),
										live: true,
									},
								}));
							}
						: undefined,
			});

			if (liveUnavailable) {
				searchResponse.sourceErrors = {
					...searchResponse.sourceErrors,
					connector: "Live search unavailable",
				};
			}
			const unavailableSources = Object.keys(
				searchResponse.sourceErrors ?? {},
			);
			if (searchResponse.results.length > 0) {
				if (readsContext && !(await canUseProjectSources(actor))) {
					throw new Error("Project access changed.");
				}
				if (
					federatedConfigMap.size &&
					!(await canUseWorkflowIntegrations(userId, organizationId))
				) {
					throw new Error("Live search access has changed.");
				}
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
				result = formatUnifiedResultsForPrompt(searchResponse);

				toolCalls.push({
					id: `unified-search-${Date.now()}`,
					name: toolName,
					args: {
						query,
						projectId,
						workspaceIds,
						sources: requestedSources,
					},
					result: {
						totalResults: searchResponse.results.length,
						...(unavailableSources.length
							? { unavailableSources }
							: {}),
						sourceCounts: searchResponse.sourceCounts,
						searchTimeMs: searchResponse.searchTimeMs,
						sources: searchResponse.results.map((r, index) => ({
							reference: index + 1,
							title: r.source.filename ?? r.source.name,
							name: r.source.name,
							type: r.source.type,
							badge: r.source.badge,
							relevance: Math.round(r.relevance * 100) / 100,
						})),
					},
					status: "success",
					durationMs: searchResponse.searchTimeMs,
				});

				console.log(
					`[UnifiedSearchHandler] Found ${searchResponse.results.length} results across ${searchResponse.sourcesSearched.join(", ")} in ${searchResponse.searchTimeMs}ms`,
				);
			} else {
				result = unavailableSources.length
					? "Some sources were unavailable. No matches were found in the sources that responded."
					: "No matches were found in the accessible sources.";

				toolCalls.push({
					id: `unified-search-${Date.now()}`,
					name: toolName,
					args: {
						query,
						projectId,
						workspaceIds,
						sources: requestedSources,
					},
					result: {
						totalResults: 0,
						sourcesSearched: searchResponse.sourcesSearched,
						unavailableSources,
					},
					status: "success",
					durationMs: searchResponse.searchTimeMs,
				});
			}
		}

		const _durationMs = Date.now() - startTime;

		return {
			outputs: {
				response: result,
				toolResults: toolCalls,
			},
			variables: {},
			toolCalls,
			response: result,
		};
	}
}
