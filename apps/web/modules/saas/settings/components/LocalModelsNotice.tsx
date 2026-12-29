"use client";

import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { aiConfigStatusQueryKey } from "@saas/shared/components/AiGatewayWarningBanner";
import { orpcClient } from "@shared/lib/orpc-client";
import { useQuery } from "@tanstack/react-query";
import { CpuIcon } from "lucide-react";

export type LocalModel = { model: string; provider: string };
export type LocalModels = {
	embedding: LocalModel | null;
	decision: LocalModel | null;
	image: LocalModel | null;
};

/** The task types a local model can serve, with their labels. */
const LOCAL_TASKS = [
	["embedding", "Document search"],
	["decision", "Decisions"],
	["image", "Image generation"],
] as const;

/**
 * The local-development models (packages/ai/lib/local-models.ts): per task,
 * the model a local server serves it with, or null. Every task is null outside
 * NODE_ENV=development. Shares the AI-config status cache.
 */
export function useLocalModels(): LocalModels | null {
	const { organizationId, isOrgContext } = useOrganizationContext();
	const { data } = useQuery({
		queryKey: aiConfigStatusQueryKey(organizationId ?? null),
		queryFn: () =>
			orpcClient.aiConfig.resolution.getStatus({ organizationId }),
		enabled: Boolean(isOrgContext),
	});
	return data?.localModels ?? null;
}

/** States which tasks run on local servers while the overrides are on. */
export function LocalModelsNotice({ models }: { models: LocalModels }) {
	const active = LOCAL_TASKS.flatMap(([task, label]) => {
		const local = models[task];
		return local ? [{ label, ...local }] : [];
	});
	if (active.length === 0) {
		return null;
	}
	return (
		<div
			className="flex items-start gap-2 text-sm text-muted-foreground"
			data-testid="local-models-notice"
		>
			<CpuIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
			<div className="min-w-0 space-y-1">
				<p className="font-medium text-foreground">
					Local development overrides
				</p>
				<ul>
					{active.map(({ label, model, provider }) => (
						<li key={label} className="break-words">
							{label} · {provider} ·{" "}
							<code className="font-mono text-xs">{model}</code>
						</li>
					))}
				</ul>
				<p className="text-xs">
					These settings apply only to the tasks above. Chat uses its
					own model.
				</p>
			</div>
		</div>
	);
}

export function LocalTaskModel({
	model,
	task,
}: {
	model: LocalModel;
	task: string;
}) {
	return (
		<p data-testid={`local-model-${task}`} className="text-sm break-words">
			{model.model}{" "}
			<span className="text-xs text-muted-foreground">
				via local {model.provider} (dev)
			</span>
		</p>
	);
}
