import { getActiveOrganization, getSession } from "@saas/auth/lib/server";
import { PromptsList } from "@saas/prompts/components/PromptsList";
import { redirect } from "next/navigation";

type Props = {
	params: Promise<{ organizationSlug: string }>;
};

export default async function OrganizationPromptsPage({ params }: Props) {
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
		<div className="mx-auto w-full min-w-0 max-w-[68.75rem] space-y-5 py-4 sm:py-6 lg:py-8">
			<PromptsList organizationId={organization.id} />
		</div>
	);
}
