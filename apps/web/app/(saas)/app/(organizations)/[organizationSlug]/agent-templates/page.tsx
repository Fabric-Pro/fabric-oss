import { AgentTemplatesPageTabs } from "@saas/agent-templates/components/AgentTemplatesPageTabs";
import { getActiveOrganization, getSession } from "@saas/auth/lib/server";
import { redirect } from "next/navigation";

export const metadata = {
	title: "Agent Templates - Fabric",
	description: "Pre-built AI agents for every department",
};

type Props = {
	params: Promise<{ organizationSlug: string }>;
};

export default async function OrganizationAgentTemplatesPage({
	params,
}: Props) {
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
		<div className="mx-auto min-w-0 w-full max-w-5xl py-5 sm:py-8">
			<AgentTemplatesPageTabs
				key={organization.id}
				organizationId={organization.id}
				basePath={`/app/${organizationSlug}/agent-templates`}
			/>
		</div>
	);
}
