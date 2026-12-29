import { qwenChatName } from "@repo/ai/lib/answer-model-info";
import { asSchema, type Tool } from "ai";

export const DEFAULT_CONTEXT_WINDOW_TOKENS = 32_000;

// CUSTOM can inherit the catalog window of a completely different model.
// Ollama can also serve a smaller window than the model's advertised maximum.
// Use conservative planning limits without claiming to know the server setting.
export function planningWindow(
	provider: unknown,
	modelString: string | undefined,
	deployment: string | undefined,
	catalog?: number,
) {
	const limit =
		catalog && Number.isFinite(catalog) && catalog > 0
			? catalog
			: undefined;
	if (provider !== "CUSTOM") {
		return limit ?? DEFAULT_CONTEXT_WINDOW_TOKENS;
	}
	const local =
		modelString?.startsWith("ollama:") ||
		qwenChatName(deployment ?? modelString);
	return Math.min(
		limit ?? Number.POSITIVE_INFINITY,
		local ? 4096 : DEFAULT_CONTEXT_WINDOW_TOKENS,
	);
}

// Leave 30% for generation, framing and estimation error. No tokenizer or
// extra request on the hot path. UTF-8 bytes also budget for non-Latin text.
export function promptSpace(window: number) {
	return Math.floor(window * 0.7 * 3);
}

export function toolFootprint(
	tools: Record<string, unknown>,
	names = Object.keys(tools),
) {
	let size = 0;
	for (const name of names) {
		const def = tools[name] as Tool | undefined;
		try {
			const schema = def?.inputSchema
				? asSchema(def.inputSchema).jsonSchema
				: {};
			size +=
				Buffer.byteLength(
					JSON.stringify({
						name,
						description: def?.description,
						parameters: schema,
					}),
				) + 32;
		} catch {
			// Provider-defined or lazy schemas may not expose JSON synchronously.
			size += 1024;
		}
	}
	return size;
}

// Keep complete exchanges, including the current question. Complex tool and
// image histories have a separate retention policy with positional references.
export function fitPlainExchanges<T extends { role: string; content: unknown }>(
	messages: T[],
	budget: number,
	noteBytes = 0,
) {
	let space = budget;
	if (
		messages.length < 2 ||
		messages.at(-1)?.role !== "user" ||
		messages.some(
			(m) =>
				typeof m.content !== "string" ||
				(m.role !== "user" && m.role !== "assistant"),
		)
	) {
		return messages;
	}
	let fitsWithNote = messages.length - 1;
	for (let i = messages.length - 1; i >= 0; i--) {
		const row = messages[i];
		space -= Buffer.byteLength(row.content as string) + 32;
		if (space < 0) {
			break;
		}
		if (row.role === "user" && space >= noteBytes) {
			fitsWithNote = i;
		}
	}
	return space >= 0 ? messages : messages.slice(fitsWithNote);
}

// Divide only optional retrieval space, before adding trusted instructions
// and untrusted-data fences. Short sections donate their space to longer ones.
export function fitRetrievedText(
	blocks: (string | null | undefined)[],
	budget: number,
) {
	let space = budget;
	const result = blocks.map(() => "");
	const sizes = blocks
		.map((text, i) => ({
			text: text ?? "",
			i,
			size: Buffer.byteLength(text ?? ""),
		}))
		.sort((a, b) => a.size - b.size);
	const marker =
		"\n[Excerpt shortened to fit the model. Check the source for missing details.]";
	for (const [index, { text, i, size }] of sizes.entries()) {
		const share = Math.floor(space / (sizes.length - index));
		if (size <= share) {
			result[i] = text;
		} else if (share > Buffer.byteLength(marker) + 64) {
			result[i] =
				Buffer.from(text)
					.subarray(0, share - Buffer.byteLength(marker))
					.toString()
					.replace(/\uFFFD$/, "") + marker;
		}
		space -= Buffer.byteLength(result[i]);
	}
	return result;
}
