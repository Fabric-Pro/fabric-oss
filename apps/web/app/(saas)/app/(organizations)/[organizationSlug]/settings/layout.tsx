import {
	getActiveOrganization,
	getSession,
	isGuestInOrg,
} from "@saas/auth/lib/server";
import { SettingsReturnBanner } from "@saas/settings/components/SettingsReturnBanner";
import { SettingsSidebarLayout } from "@saas/settings/components/SettingsSidebarLayout";
import { getWorkspaceSettingsMenu } from "@saas/settings/lib/workspace-settings-menu";
import { getOrganizationFeatureFlags } from "@saas/shared/lib/organization-feature-flags";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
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

	const [flags, t] = await Promise.all([
		getOrganizationFeatureFlags(organization.id),
		getTranslations("settings.menu"),
	]);
	const menuItems = await getWorkspaceSettingsMenu({
		organization,
		user: session?.user,
		companyContextEnabled: flags.COMPANY_CONTEXT,
		parlumeEnabled: flags.PARLUME_MEETINGS,
		chatgptPlanEnabled: flags.CHATGPT_PLAN,
	});

	return (
		<SettingsSidebarLayout
			menuItems={menuItems}
			labels={{
				settings: t("settings"),
				search: t("search"),
				more: t("advanced"),
				empty: t("empty"),
			}}
		>
			<SettingsReturnBanner />
			{children}
		</SettingsSidebarLayout>
	);
}
