import { orpcClient } from "@shared/lib/orpc-client";

export function chatSelectionOptions(
	viewerId?: string,
	organizationId?: string | null,
) {
	return {
		queryKey: ["chat-agent-selection", viewerId, organizationId ?? null],
		queryFn: () =>
			orpcClient.users.chatAgentSelection.get({
				organizationId: organizationId ?? undefined,
			}),
		staleTime: Number.POSITIVE_INFINITY,
		refetchOnMount: false,
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
		retry: 1,
	};
}

export function chatModelQueryOptions(organizationId?: string | null) {
	return {
		queryKey: ["ai-models-available", organizationId, "compose-picker"],
		queryFn: () =>
			orpcClient.aiConfig.models.listAvailable({
				organizationId: organizationId ?? null,
				taskType: "CHAT",
				// Advisor and Nexus run tool calling; use that task's plan model.
				planTaskType: "TOOL_CALLING",
			}),
		staleTime: 15_000,
		refetchOnWindowFocus: false,
	};
}
