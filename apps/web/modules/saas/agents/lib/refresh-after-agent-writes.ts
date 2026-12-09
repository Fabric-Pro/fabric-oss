/**
 * After a Fabric Agent turn whose tools changed project data, refresh what
 * the page underneath shows: the agent floats over any page, so a category
 * it saved must appear in the settings card without a reload.
 *
 * The client does not get the tools' read-only annotations, so a tool is
 * taken to write when its name carries a writing verb
 * (`fabric_update_category`, `fabric_create_story`, ...). A turn with only
 * reads refreshes nothing.
 */

import { orpc } from "@shared/lib/orpc-query-utils";
import type { QueryClient } from "@tanstack/react-query";

const WRITING_VERB =
	/(^|_)(create|update|set|add|delete|remove|move|assign|unassign|fill|refill|save|apply|approve|reject|archive|restore|rename|link|unlink|push|sync|start|run|investigate|import|attach|detach|merge|close|reopen|mark|edit|change|reorder|generate|refresh|configure|connect|disconnect|enable|disable|upsert|publish|cancel|retry|resolve|answer|lock|unlock)(_|$)/;

const NOT_DONE = new Set(["pending", "running", "error", "failed"]);

export function isWritingToolName(name: string): boolean {
	return WRITING_VERB.test(name.toLowerCase());
}

/** Whether any finished tool call of the turn may have changed data. */
function turnWroteData(
	toolCalls: ReadonlyArray<{ name?: string; status?: string }> | undefined,
): boolean {
	return (toolCalls ?? []).some(
		({ name, status }) =>
			Boolean(name) &&
			!NOT_DONE.has(status ?? "") &&
			isWritingToolName(name as string),
	);
}

export function refreshAfterAgentWrites(
	queryClient: QueryClient,
	toolCalls: ReadonlyArray<{ name?: string; status?: string }> | undefined,
): boolean {
	if (!turnWroteData(toolCalls)) {
		return false;
	}
	void queryClient.invalidateQueries({ queryKey: orpc.projects.key() });
	return true;
}
