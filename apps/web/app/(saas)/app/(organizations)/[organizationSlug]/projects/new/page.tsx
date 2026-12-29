import { getProjectSummaryById, isFeatureEnabled } from "@repo/database";
import { getActiveOrganization, getSession } from "@saas/auth/lib/server";
import { NewProjectStart } from "@saas/projects/components/NewProjectStart";
import { ProjectCreationWizard } from "@saas/projects/components/ProjectCreationWizard";
import { SimplifiedProjectForm } from "@saas/projects/components/SimplifiedProjectForm";
import { PageBreadcrumbs } from "@saas/shared/components/PageBreadcrumbs";
import { TopRightControls } from "@saas/shared/components/TopRightControls";
import { redirect } from "next/navigation";

export default async function NewProjectPage({
	params,
	searchParams,
}: {
	params: Promise<{ organizationSlug: string }>;
	searchParams: Promise<{ step?: string; projectId?: string }>;
}) {
	const session = await getSession();
	const { organizationSlug } = await params;
	const { step, projectId } = await searchParams;

	if (!session) {
		redirect("/auth/login");
	}

	const organization = await getActiveOrganization(organizationSlug);

	if (!organization) {
		redirect("/app");
	}

	const project = projectId
		? await getProjectSummaryById(
				projectId,
				session.user.id,
				organization.id,
			)
		: null;
	const projectName = project?.name ?? null;

	// The old flag only controls how already-created projects are edited.
	// Fresh projects and resumed drafts always share the same context-first form.
	const liveProject = project && project.status !== "DRAFT" ? project : null;
	if (
		liveProject &&
		(await isFeatureEnabled("SIMPLIFIED_PROJECT_CREATION", organization.id))
	) {
		redirect(`/app/${organizationSlug}/projects/${liveProject.id}/edit`);
	}
	const isEditMode = !!project;
	const isFreshStart = !project;
	const creationForm = liveProject ? (
		<ProjectCreationWizard
			organizationId={organization.id}
			initialStep={step ? Number.parseInt(step, 10) : undefined}
			projectId={liveProject.id}
			freshStart={false}
		/>
	) : (
		<SimplifiedProjectForm
			key={project?.id ?? "new"}
			organizationId={organization.id}
			projectId={project?.id}
			hideHeading={isFreshStart}
		/>
	);

	return (
		<div className="w-full py-6">
			<TopRightControls />
			<PageBreadcrumbs
				items={[
					{
						label: organization.name,
						href: `/app/${organizationSlug}`,
					},
					{
						label: "Projects",
						href: `/app/${organizationSlug}/projects`,
					},
					isEditMode
						? {
								label: projectName as string,
								href: `/app/${organizationSlug}/projects/${projectId}`,
							}
						: { label: "New Project" },
				]}
				className="mb-6"
			/>
			{isFreshStart ? (
				// A fresh visit chooses first: this form, or an import from a
				// repository (repository-import spec §6a). Resume and edit go
				// straight to the form they continue.
				<NewProjectStart
					organizationId={organization.id}
					projectsBasePath={`/app/${organizationSlug}/projects`}
				>
					{creationForm}
				</NewProjectStart>
			) : (
				creationForm
			)}
		</div>
	);
}
