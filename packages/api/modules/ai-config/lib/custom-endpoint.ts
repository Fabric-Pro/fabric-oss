import { localChatName } from "@repo/ai/lib/answer-model-info";

/** Custom and Azure deployments can replace every catalog ID at dispatch. Never publish the deployment ID or URL. */
export function customModelPolicy(row: { provider: string; config: unknown }): {
	hasFixedModel?: boolean;
	fixedModelLabel?: string;
} {
	if (row.provider !== "CUSTOM" && row.provider !== "AZURE_AI_FOUNDRY") {
		return {};
	}
	const config = row.config;
	const tag =
		config &&
		typeof config === "object" &&
		"deploymentName" in config &&
		typeof config.deploymentName === "string"
			? config.deploymentName.trim()
			: "";
	const fixedModelLabel = row.provider === "CUSTOM" && localChatName(tag);
	return {
		hasFixedModel: Boolean(tag),
		...(fixedModelLabel ? { fixedModelLabel } : {}),
	};
}
