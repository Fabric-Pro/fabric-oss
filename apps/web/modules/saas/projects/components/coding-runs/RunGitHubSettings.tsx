"use client";

import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { useSeededGuestFlag } from "@saas/organizations/lib/organization-guest-context";
import { ExternalLinkIcon } from "lucide-react";
import { useTranslations } from "next-intl";

// Comparison uses the viewer's own GitHub sign-in for this organization.
// Keep the exact run and selected file open while they connect in another tab.
export function RunGitHubSettings({
	organizationId,
}: {
	organizationId: string;
}) {
	const tenant = useOrganizationContext();
	const guest = useSeededGuestFlag();
	const t = useTranslations("workItemActions");
	if (
		guest !== false ||
		!tenant.isOrgContext ||
		tenant.organizationId !== organizationId
	) {
		return null;
	}
	return (
		<a
			className="inline-flex items-center gap-1 text-primary hover:underline"
			target="_blank"
			rel="noopener noreferrer"
			href={`${tenant.basePath}/settings/integrations/actions/GITHUB`}
		>
			{t("github")}
			<ExternalLinkIcon aria-hidden className="size-3" />
		</a>
	);
}
