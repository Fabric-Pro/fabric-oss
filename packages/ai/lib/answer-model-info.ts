import { z } from "zod";

/** Public identity of the model that served an answer. */
export const answerModelInfoSchema = z.object({
	id: z.string().min(1),
	canonicalName: z.string().optional(),
	provider: z.string().optional(),
	viaPlan: z.boolean(),
	contextWindow: z.number().positive().optional(),
});

export interface AnswerModelInfo {
	id: string;
	canonicalName?: string;
	provider?: string;
	viaPlan?: boolean;
	contextWindow?: number;
}

export function answerModelInfo(model: {
	modelString: string;
	canonicalName?: string;
	provider?: unknown;
	planSource?: unknown;
	deploymentName?: string | null;
	contextWindow?: number;
}): AnswerModelInfo {
	// The custom provider can replace the requested catalog model with a
	// private deployment. Neither its name nor the requested model is a
	// public identity for the model that actually answered.
	const deployment =
		model.provider === "CUSTOM" && model.deploymentName?.trim();
	// Named local servers explicitly publish a label and tag to the workspace.
	const overridden =
		deployment &&
		!/^ollama:[a-f0-9]{64}$/.test(model.modelString) &&
		deployment !== model.modelString &&
		deployment !== model.modelString.split("/")[1];
	return {
		id: overridden ? "custom-endpoint" : model.modelString,
		canonicalName: overridden ? "Custom endpoint" : model.canonicalName,
		provider: model.provider == null ? undefined : String(model.provider),
		viaPlan: model.provider === "OPENAI_CHATGPT_PLAN" || !!model.planSource,
		contextWindow: model.contextWindow,
	};
}

// Only exact public hybrid tags are safe to name. A custom alias, path or
// thinking-only variant must never be inferred from a substring.
export function qwenChatName(tag?: string | null): string | undefined {
	if (tag === "qwen3.8:27b") {
		return "Qwen3.8 27B";
	}
	const match = /^qwen3:(0\.6|1\.7|4|8|14|32)b$/.exec(tag ?? "");
	return match ? `Qwen3 ${match[1]}B` : undefined;
}

export function localChatName(tag?: string | null): string | undefined {
	return tag === "gemma4:12b" ? "Gemma 4 12B" : qwenChatName(tag);
}

export function chatAnswerModelInfo(
	model: Parameters<typeof answerModelInfo>[0],
): AnswerModelInfo {
	const identity = answerModelInfo(model);
	const tag = model.deploymentName;
	const name = localChatName(tag);
	if (
		model.provider !== "CUSTOM" ||
		!name ||
		!tag ||
		identity.viaPlan ||
		identity.id.startsWith("ollama:")
	) {
		return identity;
	}
	// The requested catalog model's context window does not describe this server.
	return {
		id: name.toLowerCase().replaceAll(" ", "-"),
		canonicalName: name,
		provider: "CUSTOM",
		viaPlan: false,
	};
}
