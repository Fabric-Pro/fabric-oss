import { tool } from "ai";
import { z } from "zod";
import { toolFootprint } from "../lib/chat-context-budget";

const discoveryName = "load_chat_tools";
const optional = new Set([
	"fabric_generate_image",
	"fabric_scrape_url",
	"fabric_search_and_analyze",
	"fabric_scrape_and_analyze",
	"list_recent_sessions",
	"get_session",
	"list_agents",
	"list_connections",
]);

function words(text: string) {
	return new Set(
		text
			.replace(/([a-z])([A-Z])/g, "$1 $2")
			.toLowerCase()
			.split(/[^a-z0-9]+/)
			.filter((word) => word.length >= 3)
			.map((word) => word.replace(/([^s])s$/, "$1")),
	);
}

// A shared provider prefix or a verb like "list" is a poor match on its own.
// Prefer terms specific to fewer tools. Keep the rest available through the loader.
function shortlist(
	names: string[],
	intent: string,
	writes: ReadonlySet<string>,
) {
	const terms = words(intent);
	const frequency = new Map<string, number>();
	const candidates = names.map((name) => {
		const matches = [...words(name)].filter((term) => terms.has(term));
		for (const term of matches) {
			frequency.set(term, (frequency.get(term) ?? 0) + 1);
		}
		return { name, matches };
	});
	const asksForChange =
		/\b(create|make|add|post|send|assign|update|edit|change|remove|delete|close|merge|run|start|trigger|deploy|submit|write|publish|comment|delegate)\b/i.test(
			intent,
		);
	return new Set(
		candidates
			.filter(
				({ name, matches }) =>
					matches.length &&
					(!writes.has(name) ||
						asksForChange ||
						intent.includes(name)),
			)
			.map(({ name, matches }) => ({
				name,
				score: matches.reduce(
					(total, term) =>
						total +
						Math.log(1 + names.length / (frequency.get(term) ?? 1)),
					0,
				),
			}))
			.sort((a, b) => b.score - a.score || a.name.length - b.name.length)
			.slice(0, 4)
			.map(({ name }) => name),
	);
}

// The registry stays intact, including validation, permissions, approval,
// cancellation and repeated-call checks. Only the schemas sent to the model
// change. This object belongs to one turn and never spans users or requests.
export function planToolDiscovery(
	tools: Record<string, unknown>,
	mcpNames: string[],
	compact: boolean,
	message: string,
	writes: ReadonlySet<string> = new Set(),
	unavailable: ReadonlySet<string> = new Set(),
) {
	if (discoveryName in tools) {
		return;
	}
	const names = Object.keys(tools);
	const external = new Set(mcpNames);
	const largeCatalog =
		mcpNames.length > 12 || toolFootprint(tools, mcpNames) > 12_000;
	// Avoid indexing an entire pasted document or transcript as tool intent.
	const intent = message.slice(0, 1000);
	const preferred = largeCatalog
		? shortlist(mcpNames, intent, writes)
		: undefined;
	const deferred = names.filter((name) => {
		if (compact && optional.has(name)) {
			if (name === "fabric_generate_image") {
				return !/\b(image|picture|illustrat\w*|photo|draw|poster|logo|artwork)s?\b/i.test(
					intent,
				);
			}
			if (name.startsWith("fabric_")) {
				return !/https?:|\b(web|online|site|url|scrape|browse|lookup|search|latest)\b/i.test(
					intent,
				);
			}
			if (name === "list_agents") {
				return !/\b(agents?|configuration|usage)\b/i.test(intent);
			}
			if (name === "list_connections") {
				return !/\b(connections?|configuration|usage)\b/i.test(intent);
			}
			return !/\b(sessions?|history|configuration|usage)\b/i.test(intent);
		}
		return preferred && external.has(name) && !preferred.has(name);
	});
	if (!deferred.length) {
		return;
	}
	const pending = new Set(deferred);

	const enabled = new Set<string>();
	const loader = tool({
		description:
			"Load definitions for up to three listed tools before calling them. This does not run the tools.",
		inputSchema: z.object({
			names: z.array(z.enum(deferred)).min(1).max(3),
		}),
		execute: async ({ names }) => {
			const available = names.filter(
				(name) =>
					pending.has(name) &&
					!unavailable.has(name) &&
					Object.hasOwn(tools, name),
			);
			for (const name of available) {
				enabled.add(name);
			}
			return { available };
		},
	});
	Object.assign(tools, { [discoveryName]: loader });
	return {
		name: discoveryName,
		loader,
		// A runtime can add its own tools or remove non-executable ones.
		activeTools: () =>
			Object.keys(tools).filter(
				(name) => !pending.has(name) || enabled.has(name),
			),
	};
}
