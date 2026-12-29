import { createHash } from "node:crypto";
import { findAiUsageLimitError } from "@repo/ai/lib/find-usage-limit-error";
import {
	dispatchDeadlineIn,
	runWithDispatchDeadline,
} from "@repo/utils/dispatch-deadline";
import type { ModelMessage } from "ai";
import { canonicalToolCallKey } from "../../workflows/orchestrator/tool-result-progression";
import { DEFAULT_MCP_TOOL_TIMEOUT_MS } from "../orchestrator/execution/mcp-call-timeout";
import { toolFailure } from "../shared/tool-failure";
import { throwIfTurnCancelled } from "./turn-cancellation";

type Options = { abortSignal?: AbortSignal };
type Execute = (
	args: Record<string, unknown>,
	options: Options,
	onTimeout: () => void,
) => Promise<unknown>;

// One activity attempt. A retried activity cannot know what the previous
// attempt committed at the remote service, even if its last heartbeat was lost.
export function createTurnToolPolicy(
	retried: boolean,
	onFailure?: (name: string) => void,
) {
	let previous: string[] | undefined;
	const unavailable = new Set<string>();
	const writes = new Set<string>();
	const requested = new Set<string>();
	const uncertain =
		"The change could not be confirmed. Check the destination before trying again.";
	return {
		unavailable,
		writes,
		protectMcp(name: string, access: "READ" | "WRITE", execute: Execute) {
			const write = access === "WRITE";
			if (write) {
				writes.add(name);
			}
			return async (
				args: Record<string, unknown>,
				options: Options = {},
			) => {
				throwIfTurnCancelled(options.abortSignal);
				if (unavailable.has(name) || (write && retried)) {
					unavailable.add(name);
					return {
						error: write
							? uncertain
							: "This tool is unavailable for this request.",
					};
				}
				if (write) {
					// Claim the operation before the first await, including parallel calls.
					const key = createHash("sha256")
						.update(canonicalToolCallKey(name, args))
						.digest("hex");
					if (requested.has(key)) {
						return {
							error: "Duplicate skipped. Check the original result before reporting success.",
						};
					}
					requested.add(key);
				}
				const deadline = new AbortController();
				const abortSignal = options.abortSignal
					? AbortSignal.any([options.abortSignal, deadline.signal])
					: deadline.signal;
				try {
					// A stalled event loop may delay the abort timer. Transports also
					// check this monotonic deadline immediately before each send.
					const output = await runWithDispatchDeadline(
						dispatchDeadlineIn(DEFAULT_MCP_TOOL_TIMEOUT_MS),
						() =>
							execute(args, { ...options, abortSignal }, () =>
								deadline.abort(),
							),
					);
					throwIfTurnCancelled(options.abortSignal);
					if (toolFailure(output)) {
						unavailable.add(name);
					}
					return output;
				} catch (error) {
					throwIfTurnCancelled(options.abortSignal);
					unavailable.add(name);
					if (findAiUsageLimitError(error)) {
						throw error;
					}
					onFailure?.(name);
					return {
						error: write
							? uncertain
							: "The connected service did not return a result. Check the connection.",
					};
				}
			};
		},
		step(
			stepNumber: number,
			maxSteps: number,
			tools: Record<string, unknown>,
			active?: string[],
			anthropicMessages?: ModelMessage[],
		) {
			const names = unavailable.size
				? (active ?? Object.keys(tools)).filter(
						(name) => !unavailable.has(name),
					)
				: active;
			if (
				stepNumber > 0 &&
				(stepNumber >= maxSteps - 1 || names?.length === 0)
			) {
				// Keep the previous schemas for providers that require them alongside
				// historical calls. Remove execution from this turn's registry even
				// if a provider ignores tool_choice. Anthropic drops tools for "none".
				for (const [name, definition] of Object.entries(tools)) {
					if (
						definition &&
						typeof definition === "object" &&
						"execute" in definition
					) {
						tools[name] = { ...definition, execute: undefined };
					}
				}
				return {
					activeTools: previous,
					...(anthropicMessages
						? {
								toolChoice: "auto" as const,
								messages: [
									...anthropicMessages,
									{
										role: "user" as const,
										content:
											"No further tools can run. Give the final answer now using the results so far. Identify any gaps.",
									},
								],
							}
						: { toolChoice: "none" as const }),
				};
			}
			previous = names;
			return {
				...(names ? { activeTools: names } : {}),
				// A forced frame is only the opening action. Allow the next round to answer.
				...(stepNumber > 0 ? { toolChoice: "auto" as const } : {}),
			};
		},
	};
}
