import { ORPCError } from "@orpc/client";
import {
	canEditProject,
	countProjectInitiatives,
	getProjectById,
	getProjectRole,
	hasProjectAccess,
	isFeatureEnabled,
	resolveAttachmentRetentionOverrides,
} from "@repo/database";
import { logger } from "@repo/logs";
import { hasPermission, Permissions as ProjectPerms } from "@repo/permissions";
import {
	DEFAULT_ATTACHMENT_RETENTION_DAYS,
	sanitizeRetentionDays,
} from "@repo/utils/attachment";
import { z } from "zod";
import { resolveEffectiveProjectPermissions } from "../../../lib/effective-project-permissions";
import {
	Permissions,
	requireProjectPermission,
	resolveOrganizationId,
	tenantProtectedProcedure,
	userHasProjectPermission,
} from "../../../orpc/procedures";
import { userHasProjectPermissionStrict } from "../lib/governance";
import { isOverviewRefreshEnabledForOrganization } from "../lib/overview/feature";
import { findActivePmStorySync } from "../lib/pm-story-sync-job";
import { isRoadmapRecommendationProviderAvailable } from "../lib/roadmap-recommendations/availability";

/**
 * The running bulk PM sync only drives the Roadmap's progress banner, so a
 * failed read degrades to "no sync" instead of failing the whole project load.
 */
async function findActivePmStorySyncOrNull(projectId: string) {
	try {
		return await findActivePmStorySync(projectId);
	} catch (error) {
		logger.warn("[getProject] Active PM sync read failed", {
			projectId,
			error: error instanceof Error ? error.message : String(error),
		});
		return null;
	}
}

export const getProjectProcedure = tenantProtectedProcedure
	.use(
		requireProjectPermission(Permissions.PROJECT_READ, {
			projectIdKey: "id",
		}),
	)
	.route({
		method: "GET",
		path: "/projects/:id",
		tags: ["Projects"],
		summary: "Get project",
		description: "Get a project by ID with user's role",
	})
	.input(
		z.object({
			id: z.string(),
			// organizationId: null = explicit personal context, undefined = use session fallback
			organizationId: z.string().nullable().optional(),
		}),
	)
	.handler(async ({ input, context }) => {
		const user = context.user;
		// Resolve organizationId from input or session's activeOrganizationId
		const organizationId = resolveOrganizationId(
			input.organizationId,
			context.session,
		);

		// Get project with authorization check
		const project = await getProjectById(input.id, user.id, organizationId);

		if (!project) {
			throw new ORPCError("NOT_FOUND", {
				message: "Project not found or you don't have access",
			});
		}

		// Get user's role in the project for authorization checks
		const userRole = await getProjectRole(input.id, user.id);

		// Match the project settings mutation gate when showing edit controls.
		const canEditSettings = await userHasProjectPermission({
			projectId: input.id,
			userId: user.id,
			permission: Permissions.PROJECT_SETTINGS_EDIT,
		});

		// Publishing Suite & Update capabilities use the authoritative project resolver.
		// `hasProjectAccess` (used by canManageMembers below) is independent of
		// the permission resolver, so run both in parallel — getProject is a hot
		// read path hit on every project load.
		// The Roadmap inputs ride along: flags are always resolved with the
		// PROJECT's organization, never the caller's session.
		const projectOrganizationId = project.organizationId ?? null;
		const [
			effective,
			hasAccess,
			canEditDocuments,
			recommendationsEnabled,
			aiRecommendedLifecycleEnabled,
			providerAvailable,
			activePmSyncRow,
			initiativeCount,
			overviewRefreshEnabled,
		] = await Promise.all([
			resolveEffectiveProjectPermissions(input.id, user.id),
			hasProjectAccess(input.id, user.id),
			// Whether the caller may change the project's documents: the very
			// check the document save (`requireProjectPermission(PROJECT_UPDATE)`)
			// and the collaboration server's room writes (`/api/collab/verify`)
			// make, so the editor freezes exactly when a write would be
			// refused — for a project role, and for an organization role with
			// no project role.
			canEditProject(input.id, user.id),
			isFeatureEnabled(
				"ROADMAP_RECOMMENDATIONS",
				projectOrganizationId ?? undefined,
			),
			isFeatureEnabled(
				"AI_RECOMMENDED_LIFECYCLE",
				projectOrganizationId ?? undefined,
			),
			isRoadmapRecommendationProviderAvailable({
				projectId: project.id,
				organizationId: projectOrganizationId,
			}),
			findActivePmStorySyncOrNull(project.id),
			project.initiativesEnabled
				? countProjectInitiatives(project.id)
				: 0,
			// The stateful Overview (Fizzy #2188), resolved for the project's
			// owning organization and off for a project with none, so the page
			// knows which Overview to render without a second request.
			isOverviewRefreshEnabledForOrganization(projectOrganizationId),
		]);
		// Route existing team-report readers through their original report.
		// The report procedure rechecks access when it runs.
		const canViewTimeReport =
			projectOrganizationId !== null &&
			project.deletedAt === null &&
			hasAccess &&
			effective?.isVisible === true &&
			!effective.organizationDeleted &&
			hasPermission(effective.permissions, ProjectPerms.TIME_REPORT_VIEW);
		const canPublish = hasPermission(
			effective?.permissions ?? [],
			ProjectPerms.PUBLISHING_TOPIC_CREATE,
		);
		const canUpdateProject = hasPermission(
			effective?.permissions ?? [],
			Permissions.PROJECT_UPDATE,
		);
		const canUpdateStories = hasPermission(
			effective?.permissions ?? [],
			ProjectPerms.STORY_UPDATE,
		);
		const canCreateStories = hasPermission(
			effective?.permissions ?? [],
			ProjectPerms.STORY_CREATE,
		);
		const canEditInstructions = hasPermission(
			effective?.permissions ?? [],
			ProjectPerms.INSTRUCTION_CREATE,
		);
		const canReviewInstructions = hasPermission(
			effective?.permissions ?? [],
			ProjectPerms.INSTRUCTION_UPDATE,
		);
		// Removing every coding-instructions version at once
		// (`projects.instructions.removeAll`), which requires it.
		const canDeleteInstructions = hasPermission(
			effective?.permissions ?? [],
			ProjectPerms.INSTRUCTION_DELETE,
		);
		const canExecuteAgents = hasPermission(
			effective?.permissions ?? [],
			ProjectPerms.AGENT_EXECUTE,
		);
		// Deleting any member's context source, and with it the Living Memory
		// reset (`projects.contexts.resetLivingMemory`), which requires it.
		const canDeleteContexts = hasPermission(
			effective?.permissions ?? [],
			Permissions.CONTEXT_DELETE,
		);

		// Member-management capability: definitionally identical to the write
		// gate in `setForProjectMember` — actual project access (ownership or
		// an active membership, not just an org-role grant) AND the
		// PROJECT_MEMBERS_MANAGE permission from the SAME authoritative
		// resolver used for `canPublish`. Computed explicitly (not assumed from
		// this handler's own `getProjectById` load) so it stays drift-proof if
		// either query changes later.
		const canManageMembers =
			hasAccess &&
			hasPermission(
				effective?.permissions ?? [],
				Permissions.PROJECT_MEMBERS_MANAGE,
			);

		// The attachment retention window the purge would actually apply to this
		// project right now, resolved through the same cascade the sweep uses
		// (project -> organization -> server default). Returned so the settings
		// form can show what it inherits without the browser holding its own copy
		// of the default — and so an unusable stored value is displayed the way
		// the purge would treat it, as the default, rather than at face value.
		const windows = await resolveAttachmentRetentionOverrides([project.id]);
		const effectiveAttachmentRetentionDays =
			sanitizeRetentionDays(windows.get(project.id)?.days) ??
			DEFAULT_ATTACHMENT_RETENTION_DAYS;

		// Governance (engagement profile, enforcement flags, approvers) uses
		// the strict middleware-order check so the UI gate matches what
		// `projects.update` and `governance.setStageApprovers` enforce.
		const canManageGovernance = await userHasProjectPermissionStrict(
			input.id,
			user.id,
			Permissions.PROJECT_GOVERNANCE_MANAGE,
		);

		return {
			project: {
				...project,
				initiativeCount,
				userRole,
				canEditSettings,
				canViewTimeReport,
				canRequestPeerTime:
					project.deletedAt === null &&
					hasAccess &&
					effective?.source === "project-member" &&
					!effective.organizationDeleted &&
					hasPermission(
						effective.permissions,
						Permissions.PROJECT_MEMBERS_READ,
					),
				canUpdateProject,
				canEditDocuments,
				canPublish,
				canEditInstructions,
				canReviewInstructions,
				canDeleteInstructions,
				canExecuteAgents,
				canDeleteContexts,
				canManageMembers,
				effectiveAttachmentRetentionDays,
				canManageGovernance,
				overviewRefreshEnabled,
				roadmap: {
					canUpdateStories,
					canCreateStories,
					recommendationsEnabled,
					providerAvailable,
					// Seeds the Roadmap's sync polling after a reload. Only for a
					// viewer who could poll it: progress needs STORY_UPDATE.
					activePmSync: canUpdateStories ? activePmSyncRow : null,
					aiRecommendedLifecycleEnabled,
				},
			},
		};
	});
