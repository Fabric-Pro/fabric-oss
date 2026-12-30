import { config } from "@repo/config";
import { getActiveOrganization, getSession } from "@saas/auth/lib/server";
import { ConnectionsTabs } from "@saas/data-connections/components/ConnectionsTabs";
import { redirect } from "next/navigation";

type Props = {
	params: Promise<{ organizationSlug: string }>;
};

export const metadata = {
	title: "Connections",
	description:
		"The integrations and MCP servers your organization's agents can search, cite and call",
};

/**
 * Connections is a destination in its own right, like Workflows or
 * Workspaces, not a settings panel: it gets the same shell as its siblings
 * and no second menu. Provider and action detail pages keep their homes
 * under Settings, and the old /settings/integrations index redirects here.
 */
export default async function ConnectionsPage({ params }: Props) {
	const session = await getSession();
	const { organizationSlug } = await params;

	if (!session) {
		redirect("/auth/login");
	}

	const organization = await getActiveOrganization(organizationSlug);

	if (!organization) {
		redirect("/app");
	}

	return (
		<div className="mx-auto w-full min-w-0 max-w-5xl py-5 sm:py-8">
			<ConnectionsTabs
				organizationId={organization.id}
				settingsBasePath={`/app/${organizationSlug}/settings/integrations`}
				apiKeysHref={`/app/${organizationSlug}/settings/api-keys`}
				requestConnectionEnabled={Boolean(config.support.email)}
			/>
		</div>
	);
}
