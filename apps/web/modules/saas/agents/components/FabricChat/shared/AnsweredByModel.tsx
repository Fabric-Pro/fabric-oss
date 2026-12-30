"use client";

import type { StreamModelInfo } from "@saas/agents/hooks/useDirectStream";
import { useOrganizationId } from "@saas/organizations/hooks/use-organization-context";
import {
	formatUsageModel,
	formatUsageProvider,
	readableModelName,
} from "@saas/payments/lib/ai-usage-labels";
import { getModelDisplayNameFromCatalog } from "@shared/hooks/use-available-models";
import { useQuery } from "@tanstack/react-query";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@ui/components/tooltip";
import { useTranslations } from "next-intl";
import { chatModelQueryOptions } from "./use-provider-pick-status";

export function AnsweredByModel({
	model,
	assistantName,
	compact = false,
}: {
	model?: StreamModelInfo;
	assistantName?: string;
	compact?: boolean;
}) {
	const servedName =
		model?.provider === "CUSTOM" &&
		model.viaPlan === false &&
		(model.id.startsWith("qwen3-") ||
			model.id === "qwen3.8-27b" ||
			model.id === "gemma-4-12b") &&
		model.canonicalName;
	if (servedName) {
		return <AssistantCredit name={servedName} />;
	}
	if (model?.id === "custom-endpoint" && typeof model.viaPlan === "boolean") {
		return <AssistantCredit name={assistantName} />;
	}
	return model && typeof model.viaPlan === "boolean" ? (
		<AnsweredByModelLabel model={model} compact={compact} />
	) : null;
}

// Private deployments have no public model identity. Avoid a catalog
// request and a tooltip with no useful model details.
function AssistantCredit({ name }: { name?: string }) {
	const t = useTranslations("tooltips.agents");
	return (
		<p className="mt-2 text-muted-foreground text-xs">
			{name
				? t("answeredByModel", { model: name })
				: t("answeredByAssistant")}
		</p>
	);
}

function AnsweredByModelLabel({
	model,
	compact,
}: {
	model: StreamModelInfo;
	compact: boolean;
}) {
	const t = useTranslations("tooltips.agents");
	const organizationId = useOrganizationId();
	const { data } = useQuery({
		...chatModelQueryOptions(organizationId),
		staleTime: 5 * 60 * 1000,
	});
	const identifier = model.canonicalName || model.id;
	const catalog = [
		...(data?.models ?? []),
		...(data?.chatgptPlan?.models ?? []),
	];
	let catalogName = getModelDisplayNameFromCatalog(catalog, identifier);
	if (catalogName === identifier && identifier !== model.id) {
		const byId = getModelDisplayNameFromCatalog(catalog, model.id);
		if (byId !== model.id) {
			catalogName = byId;
		}
	}
	// The catalog has no entry for the model, or has not loaded yet: name it
	// from what the turn stored, readably, never as its raw id.
	const name =
		catalogName !== identifier
			? catalogName
			: readableModelName(
					formatUsageModel({
						modelCanonicalName: model.canonicalName ?? null,
						providerModelId: model.id,
					}),
				);
	const provider =
		model.viaPlan || model.provider
			? formatUsageProvider({
					provider: model.viaPlan
						? "OPENAI_CHATGPT_PLAN"
						: (model.provider ?? ""),
					providerModelId: model.id,
				})
			: undefined;
	return (
		<p className="mt-2 text-muted-foreground text-xs">
			<Tooltip>
				<TooltipTrigger asChild>
					<button
						type="button"
						aria-label={t("answeredByModel", { model: name })}
						className="rounded-sm text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
					>
						{compact ? name : t("answeredByModel", { model: name })}
					</button>
				</TooltipTrigger>
				<TooltipContent>
					{[name, provider].filter(Boolean).join(" · ")}
				</TooltipContent>
			</Tooltip>
		</p>
	);
}
