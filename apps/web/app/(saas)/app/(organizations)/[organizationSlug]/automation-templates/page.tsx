import { getActiveOrganization, getSession } from "@saas/auth/lib/server";
import { TemplatesList } from "@saas/automation-templates/components/TemplatesList";
import { redirect } from "next/navigation";

export const metadata = {
	title: "Automation Templates - Fabric",
	description: "Reusable browser automations you can replay with inputs",
};

type Props = {
	params: Promise<{ organizationSlug: string }>;
};

export default async function OrganizationAutomationTemplatesPage({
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
			<TemplatesList
				key={organization.id}
				organizationId={organization.id}
			/>
		</div>
	);
}
