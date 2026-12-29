import { describe, expect, it } from "vitest";
import {
	answerModelInfo,
	answerModelInfoSchema,
	chatAnswerModelInfo,
} from "../lib/answer-model-info";

describe("public served-model identity", () => {
	it("serializes only public fields from a final API handoff snapshot", () => {
		const snapshot = {
			modelString: "example-served",
			canonicalName: "Example Served",
			provider: "OPENAI_DIRECT",
			configId: "private-config",
			routeHash: "private-route",
		};
		expect(answerModelInfo(snapshot)).toEqual({
			id: "example-served",
			canonicalName: "Example Served",
			provider: "OPENAI_DIRECT",
			viaPlan: false,
		});
	});

	it("does not credit the requested model or disclose a private override on a custom endpoint", () => {
		const model = answerModelInfo({
			provider: "CUSTOM",
			modelString: "example/requested",
			canonicalName: "Example Requested",
			deploymentName: "private-deployment",
		});
		expect(model).toEqual({
			id: "custom-endpoint",
			canonicalName: "Custom endpoint",
			provider: "CUSTOM",
			viaPlan: false,
		});
	});

	it.each([
		["CUSTOM", "requested"],
		["CUSTOM", " "],
		["OPENAI_DIRECT", "private-deployment"],
	])(
		"preserves a known served model on %s with %s",
		(provider, deploymentName) => {
			expect(
				answerModelInfo({
					provider,
					modelString: "example/requested",
					canonicalName: "Example Requested",
					deploymentName,
				}),
			).toMatchObject({
				id: "example/requested",
				canonicalName: "Example Requested",
			});
		},
	);

	it.each([
		undefined,
		{},
		{ id: "example" },
		{ id: "", viaPlan: false },
		{ id: "example", viaPlan: "false" },
	])("rejects unknown or malformed identity %j", (value) => {
		expect(answerModelInfoSchema.safeParse(value).success).toBe(false);
	});

	it("keeps explicit plan provenance without exposing the source", () => {
		expect(
			answerModelInfo({
				modelString: "example-plan",
				planSource: { accountId: "private-account" },
			}),
		).toEqual({ id: "example-plan", viaPlan: true });
	});
});

it("credits a public chat model tag without the requested catalog context window", () => {
	const model = {
		provider: "CUSTOM",
		modelString: "example-request",
		contextWindow: 1000000,
	};
	expect(
		chatAnswerModelInfo({ ...model, deploymentName: "qwen3:0.6b" }),
	).toEqual({
		id: "qwen3-0.6b",
		canonicalName: "Qwen3 0.6B",
		provider: "CUSTOM",
		viaPlan: false,
	});
	expect(
		chatAnswerModelInfo({ ...model, deploymentName: "qwen3.8:27b" }),
	).toEqual({
		id: "qwen3.8-27b",
		canonicalName: "Qwen3.8 27B",
		provider: "CUSTOM",
		viaPlan: false,
	});
	expect(
		chatAnswerModelInfo({ ...model, deploymentName: "gemma4:12b" }),
	).toEqual({
		id: "gemma-4-12b",
		canonicalName: "Gemma 4 12B",
		provider: "CUSTOM",
		viaPlan: false,
	});
	for (const deploymentName of [
		"private/gemma4:12b",
		"gemma4:12b-64k",
		"private/qwen3.8:27b",
		"qwen3.8:27b-thinking",
		"private-qwen3:4b",
		"private/qwen3:4b",
		"qwen3:4b-internal",
		"qwen3:4b-thinking",
	]) {
		expect(chatAnswerModelInfo({ ...model, deploymentName })).toEqual(
			answerModelInfo({ ...model, deploymentName }),
		);
	}
});
