/**
 * Get Coding Run Procedure
 *
 * AUTHORIZATION: Project visibility plus private/team runtime projection
 */

import { ORPCError } from "@orpc/client";
import { getCodingRun } from "@repo/database";
import { isFabricAgentsBridgeEnabled } from "@repo/temporal/coding-execution-rollout";
import { z } from "zod";
import {
	assertProjectPermission,
	Permissions,
	requireInputOrgPermission,
	resolveOrganizationId,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";
import { resolveProjectOrganizationId } from "../../projects/lib/project-organization";
import { buildRef, loadComparison, matchesBuild } from "../lib/loop-comparison";
import { publicCodingRuns, withLoopDecisionNotesFor } from "../lib/public-run";
import {
	checkLoopRequirements,
	requirementScope,
} from "../lib/requirement-check";

export const getCodingRunProcedure = tenantProtectedProcedure
	.use(requireInputOrgPermission(Permissions.AGENT_READ))
	.route({
		method: "GET",
		path: "/coding-runs/{id}",
		tags: ["CodingRuns"],
		summary: "Get a coding run by ID",
	})
	.input(
		z.object({
			id: z.string(),
			comparison: z
				.strictObject({
					projectId: z.string().min(1),
					storyId: z.string().min(1),
					build: buildRef,
					headOnly: z.boolean().optional(),
				})
				.optional(),
			organizationId: z.string().nullable().optional(),
			requirementCheck: requirementScope.optional(),
		}),
	)
	.handler(async ({ input, context }) => {
		const { user } = context;
		const organizationId = resolveOrganizationId(
			input.organizationId,
			context.session,
		);

		const readVisible = async () => {
			const run = await getCodingRun(input.id, user.id, organizationId);
			if (!run) {
				throw new ORPCError("NOT_FOUND", {
					message: "Coding run not found",
				});
			}
			const projected = (await publicCodingRuns([run], user.id))[0];
			if (!projected) {
				throw new ORPCError("NOT_FOUND");
			}
			return { run, projected };
		};
		let { run, projected } = await readVisible();
		let loopComparison:
			| Awaited<ReturnType<typeof loadComparison>>
			| undefined;
		if (input.comparison) {
			const { projectId, storyId, build } = input.comparison;
			const verify = async () => {
				if (
					!organizationId ||
					projected.projectId !== projectId ||
					projected.storyId !== storyId ||
					projected.organizationId !== organizationId ||
					!matchesBuild(projected, build)
				) {
					throw new ORPCError("NOT_FOUND");
				}
				await assertProjectPermission(
					projectId,
					user.id,
					Permissions.AGENT_READ,
					context,
				);
				await assertProjectPermission(
					projectId,
					user.id,
					Permissions.REPOSITORY_READ,
					context,
				);
				return resolveProjectOrganizationId(organizationId, projectId);
			};
			loopComparison = await loadComparison(
				build,
				user.id,
				await verify(),
				input.comparison.headOnly,
			);
			// Check the current projection after the network round trip. Never return
			// patch data if the server became private or the revision was replaced.
			({ run, projected } = await readVisible());
			await verify();
		}
		const visibleRun = {
			...(loopComparison ? { loopComparison } : {}),
			...withLoopDecisionNotesFor(projected, user.id),
			...(run.provider === "LOOP" && run.promptText === null
				? { legacyLoopPlan: true }
				: {}),
			...(input.requirementCheck
				? {
						loopRequirements: await checkLoopRequirements(
							{
								...run,
								providerSessionId: projected.providerSessionId,
							},
							input.requirementCheck,
							organizationId,
							user.id,
							context,
						),
					}
				: {}),
		};

		// Only the disabled legacy profile may supply the old explicitly configured
		// HTTP route. Native headless sessions never gain guessed executor links.
		const metadata = run.providerMetadata;
		const legacy =
			metadata === null ||
			(typeof metadata === "object" &&
				!Array.isArray(metadata) &&
				metadata?.executionRuntime === "legacy-background-agents");
		const legacyBase = process.env.NEXT_PUBLIC_BACKGROUND_AGENTS_URL;
		if (
			!run.externalUrl &&
			run.provider === "BACKGROUND_AGENTS" &&
			run.providerSessionId &&
			!isFabricAgentsBridgeEnabled() &&
			legacy &&
			legacyBase
		) {
			try {
				const base = new URL(legacyBase);
				if (base.protocol === "https:" || base.protocol === "http:") {
					return {
						...visibleRun,
						externalUrl: `${legacyBase.replace(/\/$/, "")}/session/${encodeURIComponent(run.providerSessionId)}`,
					};
				}
			} catch {
				/* Invalid configuration does not create a link. */
			}
		}
		return visibleRun;
	});
