import { getOrganizationMembership } from "@repo/database";
import { getActiveOrganization, getSession } from "@saas/auth/lib/server";
import { PageBreadcrumbs } from "@saas/shared/components/PageBreadcrumbs";
import { TopRightControls } from "@saas/shared/components/TopRightControls";
import { TimeReport } from "@saas/time-tracking/components/TimeReport";
import { orpcClient } from "@shared/lib/orpc-client";
import { notFound, redirect } from "next/navigation";

export const metadata = {
	title: "Time report",
};

/**
 * A project's time report, opened from Project settings → Time tracking.
 * Row visibility is decided on the server, including for saved queries.
 */
export default async function ProjectTimeReportPage({
	params,
}: {
	params: Promise<{ organizationSlug: string; id: string }>;
}) {
	const session = await getSession();
	const { organizationSlug, id } = await params;

	if (!session) {
		redirect("/auth/login");
	}

	const organization = await getActiveOrganization(organizationSlug);

	if (!organization) {
		redirect("/app");
	}

	const result = await orpcClient.projects
		.get({ id, organizationId: organization.id })
		.catch(() => null);

	const project = result?.project;

	if (
		!project ||
		project.deletedAt != null ||
		project.organizationId !== organization.id
	) {
		notFound();
	}

	const membership = await getOrganizationMembership(
		organization.id,
		session.user.id,
	);
	if (!membership && !project.canViewTimeReport) {
		notFound();
	}
	return (
		<div className="w-full space-y-6 py-6">
			<TopRightControls />
			<PageBreadcrumbs
				items={[
					{
						label: "Projects",
						href: `/app/${organizationSlug}/projects`,
					},
					{
						label: project.name,
						href: `/app/${organizationSlug}/projects/${id}?tab=settings&settingsTab=time-tracking`,
					},
					{ label: "Time report" },
				]}
			/>
			<TimeReport
				scope={{
					kind: "project",
					projectId: id,
					actorId: session.user.id,
					member: Boolean(membership),
					teamReport: project.canViewTimeReport,
					peerSharing: project.canRequestPeerTime,
					organizationId: organization.id,
				}}
			/>
		</div>
	);
}
