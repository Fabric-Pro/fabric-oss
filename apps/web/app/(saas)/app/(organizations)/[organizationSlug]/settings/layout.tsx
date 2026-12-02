import { isFeatureEnabled } from "@repo/database";
import {
	getActiveOrganization,
	getSession,
	isGuestInOrg,
} from "@saas/auth/lib/server";
import { OrgSettingsLayoutClient } from "@saas/settings/components/OrgSettingsLayoutClient";
import { SettingsSidebarLayout } from "@saas/settings/components/SettingsSidebarLayout";
import { getWorkspaceSettingsMenu } from "@saas/settings/lib/workspace-settings-menu";
import { redirect } from "next/navigation";
import type { PropsWithChildren } from "react";

export default async function SettingsLayout({
	children,
	params,
}: PropsWithChildren<{
	params: Promise<{ organizationSlug: string }>;
}>) {
	const { organizationSlug } = await params;
	const [session, organization] = await Promise.all([
		getSession(),
		getActiveOrganization(organizationSlug),
	]);
	if (!organization) {
		redirect("/app");
	}
	if (
		session?.user &&
		(await isGuestInOrg(session.user.id, organization.id))
	) {
		redirect(`/app/${organizationSlug}`);
	}

	const [companyContextEnabled, parlumeEnabled] = await Promise.all([
		isFeatureEnabled("COMPANY_CONTEXT", organization.id),
		isFeatureEnabled("PARLUME_MEETINGS", organization.id),
	]);
	const menuItems = await getWorkspaceSettingsMenu({
		organization,
		user: session?.user,
		companyContextEnabled,
		parlumeEnabled,
	});

	return (
		<OrgSettingsLayoutClient
			organizationSlug={organizationSlug}
			organizationName={organization.name}
		>
			<SettingsSidebarLayout menuItems={menuItems}>
				{children}
			</SettingsSidebarLayout>
		</OrgSettingsLayoutClient>
	);
}
