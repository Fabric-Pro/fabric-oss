import { getActiveOrganization, getSession } from "@saas/auth/lib/server";
import { TemplateEditor } from "@saas/automation-templates/components/TemplateEditor";
import { redirect } from "next/navigation";

export const metadata = {
	title: "New Automation Template - Fabric",
	description: "Create a reusable browser automation",
};

type Props = {
	params: Promise<{ organizationSlug: string }>;
};

export default async function OrganizationNewAutomationTemplatePage({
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
		<div className="mx-auto w-full min-w-0 max-w-5xl py-5 sm:py-8">
			<TemplateEditor organizationId={organization.id} />
		</div>
	);
}
