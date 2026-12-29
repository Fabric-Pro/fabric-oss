import { getProjectRealtime } from "@repo/api/lib/realtime";
import { CapabilityGatesProvider } from "@saas/projects/components/capability-gates/useCapabilityGates";
import { ProjectRealtimeAvailability } from "@saas/projects/components/ProjectRealtimeAvailability";
import { ProjectReadinessPanelSlot } from "@saas/projects/components/readiness/ProjectReadinessPanel";
import { ProjectReadinessProvider } from "@saas/projects/components/readiness/ProjectReadinessProvider";
import type { ReactNode } from "react";

export default async function OrganizationProjectLayout({
	children,
	params,
}: {
	children: ReactNode;
	params: Promise<{ id: string }>;
}) {
	const { id } = await params;

	return (
		<ProjectRealtimeAvailability available={getProjectRealtime() !== null}>
			<ProjectReadinessProvider projectId={id}>
				{/*
				 * Capability gating resolves once here, for the whole project
				 * (Fizzy #1930). Every gated surface is a tab inside this route, so
				 * one provider covers all of them and the matrix is fetched once
				 * per project page rather than once per surface.
				 */}
				<CapabilityGatesProvider projectId={id}>
					<ProjectReadinessPanelSlot />
					{children}
				</CapabilityGatesProvider>
			</ProjectReadinessProvider>
		</ProjectRealtimeAvailability>
	);
}
