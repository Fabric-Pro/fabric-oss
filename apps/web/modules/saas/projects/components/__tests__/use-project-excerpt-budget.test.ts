import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
	excerptLimit,
	useProjectExcerptBudget,
} from "../use-project-excerpt-budget";

vi.mock("@shared/lib/orpc-client", () => ({ orpcClient: {} }));
it.each([
	[2048, 256],
	[32768, 2048],
	[65536, 4096],
	[1_000_000, 8192],
	[Number.NaN, 4096],
	[undefined, 4096],
	[-10, 4096],
])("bounds the excerpt allowance for %s tokens", (window, limit) => {
	expect(excerptLimit(window)).toBe(limit);
});

const query = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-query", () => ({ useQuery: query }));
it.each([
	{ chatgptPlan: { source: "own" } },
	{
		defaultProvider: "CUSTOM",
		configuredProviders: [{ provider: "CUSTOM", hasFixedModel: true }],
	},
	{ models: [] },
])(
	"uses the fallback when the saved window cannot describe the serving model %o",
	(catalog) => {
		query.mockImplementation(({ queryKey }) => ({
			isFetching: false,
			data:
				queryKey[0] === "chat-agent-selection"
					? {
							selectedAgents: [],
							defaultAgent: { modelOverride: "sample" },
						}
					: {
							models: [
								{
									canonicalName: "sample",
									contextWindow: 32768,
								},
							],
							...catalog,
						},
		}));
		const { result } = renderHook(() =>
			useProjectExcerptBudget("viewer", "org", true),
		);
		expect(result.current).toEqual({ limit: 4096, loading: false });
	},
);
it("does not fetch a catalog for a local pick or reuse an inactive selection", () => {
	query.mockClear().mockImplementation(({ queryKey }) => ({
		isFetching: false,
		data:
			queryKey[0] === "chat-agent-selection"
				? {
						selectedAgents: [
							{
								agentId: "ollama:local",
								modelOverride: "sample",
							},
						],
					}
				: {
						models: [
							{
								canonicalName: "sample",
								contextWindow: 32768,
							},
						],
					},
	}));
	const { result, rerender } = renderHook(
		(active) => useProjectExcerptBudget("viewer", "org", active),
		{ initialProps: true },
	);
	expect(result.current.limit).toBe(4096);
	rerender(false);
	expect(query.mock.calls.map(([options]) => options.enabled)).toEqual([
		true,
		false,
		false,
		false,
	]);
});
