"use client";

import { AgentInboxView } from "@saas/agents/components/AgentInboxView";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";

import { TopRightControls } from "@saas/shared/components/TopRightControls";

export default function OrganizationAgentInboxPage() {
	const { organizationId, basePath } = useOrganizationContext();

	return (
		<div className="w-full py-8 space-y-6">
			<TopRightControls />
			<AgentInboxView
				initialStatus="attention"
				organizationId={organizationId}
				basePath={basePath}
			/>
		</div>
	);
}
