/**
 * A request to allow one meeting participant Parlume could not confirm, for
 * that meeting only (organization context). Parlume's departure notice links
 * here. Only a signed-in project editor who was in the meeting can allow.
 *
 * Same gates as the Parlume page: session (back to this page after sign-in),
 * then the active organization, then `PARLUME_MEETINGS`, then project access.
 * The procedures check the rest; the page only decides what to show. Opening
 * it changes nothing, so a chat client's link preview cannot allow anyone.
 */

import { isFeatureEnabled } from "@repo/database";
import { loginPathReturningTo } from "@saas/auth/lib/login-redirect";
import { getActiveOrganization, getSession } from "@saas/auth/lib/server";
import { ParlumeAllowancePage } from "@saas/parlume/components/ParlumeAllowancePage";
import { PageBreadcrumbs } from "@saas/shared/components/PageBreadcrumbs";
import { orpcClient } from "@shared/lib/orpc-client";
import { notFound, redirect } from "next/navigation";

type Props = {
	params: Promise<{
		id: string;
		organizationSlug: string;
		token: string;
	}>;
};

export default async function OrganizationParlumeAllowancePage({
	params,
}: Props) {
	const { id, organizationSlug, token } = await params;
	const projectBasePath = `/app/${organizationSlug}/projects/${id}`;

	const session = await getSession();
	if (!session) {
		redirect(
			loginPathReturningTo(
				`${projectBasePath}/parlume/allow/${encodeURIComponent(token)}`,
			),
		);
	}

	const organization = await getActiveOrganization(organizationSlug);
	if (!organization) {
		notFound();
	}

	if (!(await isFeatureEnabled("PARLUME_MEETINGS", organization.id))) {
		notFound();
	}

	let projectResult: Awaited<ReturnType<typeof orpcClient.projects.get>>;
	try {
		projectResult = await orpcClient.projects.get({
			id,
			organizationId: organization.id,
		});
	} catch {
		notFound();
	}

	return (
		<div className="space-y-6">
			<PageBreadcrumbs
				items={[
					{
						label: "Projects",
						href: `/app/${organizationSlug}/projects`,
					},
					{
						label: projectResult.project.name,
						href: projectBasePath,
					},
					{ label: "Parlume", href: `${projectBasePath}/parlume` },
					{ label: "Allow a participant" },
				]}
			/>
			<ParlumeAllowancePage
				projectId={id}
				token={token}
				projectBasePath={projectBasePath}
			/>
		</div>
	);
}
