import {
	getAccessibleFrameById,
	getOrganizationBySlug,
	getPrototypeOriginForViewer,
} from "@repo/database";
import { isPrototypeFrame } from "@repo/utils/frame-surfaces";
import { getSession } from "@saas/auth/lib/server";
import { PageView } from "@saas/pages/components/PageView";
import { PageBreadcrumbs } from "@saas/shared/components/PageBreadcrumbs";
import { TopRightControls } from "@saas/shared/components/TopRightControls";
import { notFound, redirect } from "next/navigation";

interface OrganizationPageViewProps {
	params: Promise<{ organizationSlug: string; frameId: string }>;
	searchParams: Promise<{ from?: string }>;
}

const FROM_FEATURE = "feature";

/** Generated pages are separate from document Workspaces. */
export default async function OrganizationPageView({
	params,
	searchParams,
}: OrganizationPageViewProps) {
	const session = await getSession();

	if (!session) {
		redirect("/auth/login");
	}

	const { organizationSlug, frameId } = await params;

	const organization = await getOrganizationBySlug(organizationSlug);

	if (!organization) {
		redirect("/app");
	}

	const frame = await getAccessibleFrameById({
		id: frameId,
		userId: session.user.id,
		userEmail: session.user.email,
		organizationId: organization.id,
	});

	if (!frame) {
		notFound();
	}

	if (frame.surface !== "workspace") {
		redirect(`/app/${organizationSlug}/frames/${frameId}`);
	}

	// Opened from the feature it was generated for: the trail leads back to
	// that feature. A shared link or a guest keeps the plain Pages trail.
	const { from } = await searchParams;
	const origin =
		from === FROM_FEATURE && isPrototypeFrame(frame)
			? await getPrototypeOriginForViewer({
					frameId: frame.id,
					organizationId: organization.id,
					userId: session.user.id,
				})
			: null;
	const projectsHref = `/app/${organizationSlug}/projects`;
	const breadcrumbs = origin
		? [
				{ label: "Projects", href: projectsHref },
				{
					label: origin.project.name,
					href: `${projectsHref}/${origin.project.id}`,
				},
				{
					label: origin.story.title,
					href: `${projectsHref}/${origin.project.id}/stories/${origin.story.id}`,
				},
				{ label: frame.title },
			]
		: [
				{ label: "Pages", href: `/app/${organizationSlug}/pages` },
				{ label: frame.title },
			];

	return (
		<div className="w-full py-6 space-y-6">
			<TopRightControls />
			<PageBreadcrumbs items={breadcrumbs} />

			<PageView
				frameId={frame.id}
				organizationId={organization.id}
				organizationSlug={organizationSlug}
			/>
		</div>
	);
}
