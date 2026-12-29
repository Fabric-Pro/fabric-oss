"use client";

import { CHATGPT_PLAN_MODEL_OVERRIDE_PREFIX } from "@repo/agent-types/chatgpt-plan-fetch";
import { orpcClient } from "@shared/lib/orpc-client";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { createContext, useContext } from "react";

export const DocumentModelContext = createContext<{
	organizationId: string;
	sessionUserId: string;
	value: string;
	choose: (id: string) => void;
} | null>(null);

export function DocumentModel({ disabled }: { disabled: boolean }) {
	const scope = useContext(DocumentModelContext);
	return scope ? <ModelSelect {...scope} disabled={disabled} /> : null;
}

function ModelSelect({
	organizationId,
	sessionUserId,
	value,
	choose,
	disabled,
}: {
	organizationId: string;
	sessionUserId: string;
	value: string;
	choose: (id: string) => void;
	disabled: boolean;
}) {
	const t = useTranslations("projects.documentEditorRun");
	const { data, isError } = useQuery({
		queryKey: [
			"ai-models-available",
			organizationId,
			sessionUserId,
			"document-tools",
		],
		queryFn: () =>
			orpcClient.aiConfig.models.listAvailable({
				organizationId,
				taskType: "TOOL_CALLING",
			}),
		staleTime: 30000,
		retry: false,
	});
	const plan = data?.chatgptPlan;
	const fixed = data?.configuredProviders.find(
		(p) => p.provider === data.defaultProvider && p.hasFixedModel,
	);
	const label = data?.usingPersonalFallback
		? t("personalModel")
		: plan?.spent
			? t("modelUnavailable")
			: plan
				? (plan.models.find((m) => m.isDefault)?.displayName ??
					plan.model)
				: fixed
					? (fixed.fixedModelLabel ?? t("workspaceModel"))
					: (data?.taskModelLabel ?? t("automaticModel"));
	const choices = data?.usingPersonalFallback
		? []
		: plan
			? plan.spent
				? []
				: plan.models
						.filter((m) => !m.isDefault)
						.map((m) => ({
							id:
								CHATGPT_PLAN_MODEL_OVERRIDE_PREFIX +
								m.canonicalName,
							label: m.displayName,
						}))
			: [
					...(data?.ollamaServers ?? [])
						.filter((s) => s.online)
						.flatMap((s) =>
							s.models.map((m) => ({
								id: m.id,
								label: `${s.name} · ${m.tag}`,
							})),
						),
					...(fixed ? [] : (data?.models ?? [])).map((m) => ({
						id: m.canonicalName,
						label: m.displayName,
					})),
				];
	const missing = !!value && !choices.some((c) => c.id === value);
	const interactive = choices.length > 0 || !!value;
	return (
		<div className="relative flex min-w-0 items-center text-xs text-muted-foreground">
			<select
				aria-label={t("documentModel")}
				disabled={disabled || !interactive}
				className="h-7 max-w-[min(42vw,12rem)] cursor-pointer appearance-none truncate rounded-md bg-transparent pl-2 pr-5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
				value={value}
				onChange={(e) => choose(e.currentTarget.value)}
			>
				<option value="">
					{!data
						? isError
							? t("modelUnavailable")
							: t("loadingModel")
						: interactive
							? t("defaultModel", { name: label })
							: label}
				</option>
				{missing && (
					<option value={value} disabled>
						{data || isError
							? t("modelUnavailable")
							: t("loadingModel")}
					</option>
				)}
				{choices.map((c) => (
					<option key={c.id} value={c.id}>
						{c.label}
					</option>
				))}
			</select>
			{interactive && (
				<ChevronDown
					aria-hidden="true"
					className="pointer-events-none absolute right-1 size-3"
				/>
			)}
		</div>
	);
}
