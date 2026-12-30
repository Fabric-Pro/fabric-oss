import {
	chatModelQueryOptions,
	chatSelectionOptions,
} from "@saas/agents/components/FabricChat/shared/chat-model-options";
import { useQuery } from "@tanstack/react-query";

// Leave room for the conversation, tools and answer. The counter measures
// excerpts alone, not total prompt cost. Unknown windows keep the prior cap.
export function excerptLimit(window: number | undefined, fallback = 4096) {
	return window && Number.isSafeInteger(window) && window > 0
		? Math.min(8192, Math.max(256, Math.floor(window / 16)))
		: fallback;
}

export function useProjectExcerptBudget(
	viewerId: string | undefined,
	organizationId: string | null,
	active: boolean,
	fallback = 4096,
) {
	const enabled = Boolean(active && viewerId && organizationId);
	const selection = useQuery({
		...chatSelectionOptions(viewerId, organizationId),
		enabled,
		staleTime: 15000,
		refetchOnMount: true,
		retry: false,
	});
	const pick =
		selection.data?.selectedAgents?.[0] ?? selection.data?.defaultAgent;
	const model = pick?.modelOverride;
	const lookup =
		enabled &&
		!selection.isError &&
		!!model &&
		!pick?.agentId?.startsWith("ollama:");
	const catalog = useQuery({
		...chatModelQueryOptions(organizationId),
		enabled: lookup,
		retry: false,
	});
	const data = catalog.data;
	const fixed =
		data?.defaultProvider === "CUSTOM" &&
		data.configuredProviders?.some(
			(p) => p.provider === "CUSTOM" && p.hasFixedModel,
		);
	const window =
		lookup && !catalog.isError && !fixed && !data?.chatgptPlan && model
			? data?.models?.find((m) => m.canonicalName === model)
					?.contextWindow
			: undefined;
	return {
		limit: excerptLimit(window, fallback),
		loading:
			enabled && (selection.isFetching || (lookup && catalog.isFetching)),
	};
}
