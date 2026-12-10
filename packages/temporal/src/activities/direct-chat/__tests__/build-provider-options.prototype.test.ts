import type { AIProvider } from "@repo/database";
import { describe, expect, it } from "vitest";
import { buildPrototypePageProviderOptions } from "../build-provider-options";

describe("buildPrototypePageProviderOptions", () => {
	it.each([
		["ANTHROPIC_DIRECT", "claude-sonnet-5-5"],
		["VERCEL_GATEWAY", "anthropic/claude-sonnet-5.5"],
		["VERCEL_GATEWAY", "claude-sonnet-5-5"],
	] as [AIProvider, string][])(
		"turns thinking off for %s + %s, so it cannot spend the page's output budget",
		(provider, model) => {
			expect(buildPrototypePageProviderOptions(provider, model)).toEqual({
				anthropic: { thinking: { type: "disabled" } },
			});
		},
	);

	it.each([
		["VERCEL_GATEWAY", "openai/gpt-6-luna", "low"],
		["OPENAI_DIRECT", "gpt-5.5", "low"],
		["OPENAI_DIRECT", "gpt-5-mini", "minimal"],
	] as [AIProvider, string, string][])(
		"asks %s + %s for reasoning effort %s",
		(provider, model, effort) => {
			expect(buildPrototypePageProviderOptions(provider, model)).toEqual({
				openai: { reasoningEffort: effort },
			});
		},
	);

	it.each([
		["VERCEL_GATEWAY", "openai/gpt-4.1"],
		["AZURE_AI_FOUNDRY", "gpt-5-mini"],
		["AWS_BEDROCK", "anthropic.claude-sonnet-5-5"],
		["GROQ", "llama-4-maverick"],
	] as [AIProvider, string][])(
		"sets nothing for %s + %s",
		(provider, model) => {
			expect(
				buildPrototypePageProviderOptions(provider, model),
			).toBeUndefined();
		},
	);
});
