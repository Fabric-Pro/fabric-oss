import { expect, it, vi } from "vitest";

const loaded = vi.hoisted(() => vi.fn());
vi.mock("@mastra/core/evals", () => {
	loaded("scoring");
	return {
		createScorer: () => {
			throw new Error("scorer requested");
		},
	};
});
vi.mock("playwright", () => {
	loaded("browser");
	return { chromium: {} };
});

it("registers document activities without loading scoring or browser runtimes", async () => {
	const { runNLPMetrics } = await import(
		"../src/activities/document-eval/mastra-nlp-metrics"
	);
	await import("../src/activities/frame-export/generate-pdf");
	await import("../src/lib/proposal-export/browser");
	expect(loaded).not.toHaveBeenCalled();
	await expect(
		runNLPMetrics({ documentType: "example", documentContent: "Example" }),
	).rejects.toThrow("scorer requested");
	expect(loaded.mock.calls).toEqual([["scoring"]]);
});
