"use client";

import { chatModelQueryOptions } from "@saas/agents/components/FabricChat/shared/use-provider-pick-status";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { getConfiguredProviderLabel } from "@saas/settings/lib/ai-providers";
import { orpcClient } from "@shared/lib/orpc-client";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { aiSetupPath } from "../lib/tour-steps";
import { SetupLink } from "./OnboardingConnections";

const ProviderSetup = dynamic(() =>
	import("@saas/settings/components/OrgAiProvidersSettingsForm").then(
		(m) => m.OrgAiProvidersSettingsForm,
	),
);
export function SetupModels({ organizationId }: { organizationId: string }) {
	const t = useTranslations("onboarding.setup");
	const { basePath, isOrganizationAdmin } = useOrganizationContext();
	const catalog = useQuery({
		...chatModelQueryOptions(organizationId),
		staleTime: 0,
		retry: false,
		refetchOnWindowFocus: "always",
	});
	const status = useQuery({
		queryKey: ["aiConfigStatus", organizationId],
		queryFn: () =>
			orpcClient.aiConfig.resolution.getStatus({ organizationId }),
		refetchOnWindowFocus: "always",
		retry: false,
	});
	const plan = catalog.data?.chatgptPlan;
	const [showTeamSetup, setShowTeamSetup] = useState(false);
	const personal = plan
		? plan.source === "own"
		: status.data?.resolvedProviderSource === "user";
	const provider = status.data?.resolvedProvider;
	const saved = catalog.data?.configuredProviders.find(
		(p) => p.provider === provider,
	);
	const local = catalog.data?.ollamaServers?.some(
		(s) => s.online && s.models.length,
	);
	const ready = status.data?.canResolveProvider;
	const failed = status.isError || catalog.isError;
	const label = plan
		? (plan.models.find((m) => m.isDefault)?.displayName ?? plan.model)
		: (saved?.fixedModelLabel ??
			(provider
				? getConfiguredProviderLabel(provider, saved?.displayName)
				: undefined));
	return (
		<div className="space-y-3">
			{failed ? (
				<div>
					<output>{t("unknown")}</output>{" "}
					<Button
						variant="ghost"
						onClick={() => {
							void catalog.refetch();
							void status.refetch();
						}}
					>
						{t("retry")}
					</Button>
				</div>
			) : status.isPending || catalog.isPending ? (
				<output>{t("checking")}</output>
			) : plan?.spent ? (
				<p>{t("limit")}</p>
			) : plan || ready ? (
				<div className="space-y-3">
					<p>
						{t(personal ? "personal" : "configured", {
							model: label || t("default"),
						})}
					</p>
					{personal &&
						isOrganizationAdmin &&
						!status.data.hasOrgConfig && (
							<div className="space-y-3">
								<Button
									variant="outline"
									aria-expanded={showTeamSetup}
									onClick={() =>
										setShowTeamSetup(!showTeamSetup)
									}
								>
									{t("teamSetup")}
								</Button>
								{showTeamSetup && <ProviderSetup quickSetup />}
							</div>
						)}
					{!plan &&
						isOrganizationAdmin &&
						provider &&
						status.data.resolvedProviderSource ===
							"organization" && (
							<CheckProvider
								key={saved?.id ?? provider}
								organizationId={organizationId}
								provider={provider}
							/>
						)}
				</div>
			) : (
				<>
					<p className="text-sm">
						{local
							? t("local")
							: isOrganizationAdmin
								? t("empty")
								: t("member")}
					</p>
					{isOrganizationAdmin && <ProviderSetup quickSetup />}
				</>
			)}
			<SetupLink
				name={t("settings")}
				href={aiSetupPath(basePath, { isOrganizationAdmin })}
			/>
		</div>
	);
}

function CheckProvider({
	provider,
	organizationId,
}: {
	provider: string;
	organizationId: string;
}) {
	const t = useTranslations("onboarding.setup");
	const test = useMutation({
		mutationFn: () =>
			orpcClient.aiConfig.providers.testSavedConnection({
				organizationId,
				provider: provider as never,
			}),
	});
	return (
		<div className="flex flex-wrap items-center gap-2 text-sm">
			<Button
				variant="outline"
				disabled={test.isPending}
				onClick={() => test.mutate()}
			>
				{test.isPending ? t("checking") : t("test")}
			</Button>
			{test.isSuccess || test.isError ? (
				<output>
					{test.data?.success ? t("verified") : t("failed")}
				</output>
			) : null}
		</div>
	);
}
