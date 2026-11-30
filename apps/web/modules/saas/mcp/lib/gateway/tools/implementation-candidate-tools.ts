import type { dismissImplementationCandidate } from "@repo/api/modules/projects/lib/implementation-candidates";
import { defineFabricTools } from "@repo/temporal/fabric-tool-definition";
import { z } from "zod";
import { errorResult, jsonResult } from "../tool-results";
import type { GatewaySession } from "../types";
import { type PlatformToolHandler, toolFamily } from "./tool-family";

const definitions = defineFabricTools([
	{
		name: "fabric_list_implementation_candidates",
		description:
			"Lists current work-item implementation flags with exact linked GitHub merge evidence for human review.",
		inputSchema: {
			type: "object",
			properties: { projectId: { type: "string" } },
			required: ["projectId"],
			additionalProperties: false,
		},
		scope: "features:read",
		annotations: { readOnlyHint: true },
	},
	{
		name: "fabric_dismiss_implementation_candidate",
		description:
			"Dismisses exact reviewed evidence. Copy candidateId, mergeCommitSha and mergedAt from the list. Leaves work-item content and status intact.",
		inputSchema: {
			type: "object",
			properties: {
				projectId: { type: "string" },
				candidateId: { type: "string" },
				mergeCommitSha: {
					type: "string",
					pattern: "^[a-fA-F0-9]{40,64}$",
				},
				mergedAt: { type: "string", format: "date-time" },
			},
			required: [
				"projectId",
				"candidateId",
				"mergeCommitSha",
				"mergedAt",
			],
			additionalProperties: false,
		},
		scope: "features:write",
		annotations: {
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: true,
		},
	},
]);

const projectInput = z.object({ projectId: z.string().min(1) });
const dismissInput = projectInput.extend({
	candidateId: z.string().min(1),
	mergeCommitSha: z.string().regex(/^[a-f0-9]{40,64}$/i),
	mergedAt: z.iso
		.datetime({ offset: true })
		.transform((value) => new Date(value)),
});

export function createImplementationCandidateTools(
	authorize: (
		projectId: string,
		session: GatewaySession,
	) => Promise<{ organizationId: string | null } | null>,
	audit: (
		session: GatewaySession,
	) => Parameters<typeof dismissImplementationCandidate>[2],
) {
	const handlers = new Map<string, PlatformToolHandler>();
	handlers.set(
		"fabric_list_implementation_candidates",
		async (args, session) => {
			const parsed = projectInput.safeParse(args);
			if (!parsed.success) {
				return errorResult("projectId is required");
			}
			const project = await authorize(parsed.data.projectId, session);
			if (!project?.organizationId) {
				return errorResult("Project not found or access denied");
			}
			const { listImplementationCandidates } = await import(
				"@repo/api/modules/projects/lib/implementation-candidates"
			);
			return jsonResult(
				await listImplementationCandidates(
					{ ...parsed.data, organizationId: project.organizationId },
					session.userId,
				),
			);
		},
	);
	handlers.set(
		"fabric_dismiss_implementation_candidate",
		async (args, session) => {
			const parsed = dismissInput.safeParse(args);
			if (!parsed.success) {
				return errorResult(
					"Provide projectId and the exact candidateId, mergeCommitSha and ISO mergedAt from the list",
				);
			}
			const project = await authorize(parsed.data.projectId, session);
			if (!project?.organizationId) {
				return errorResult("Project not found or access denied");
			}
			const { dismissImplementationCandidate } = await import(
				"@repo/api/modules/projects/lib/implementation-candidates"
			);
			return jsonResult(
				await dismissImplementationCandidate(
					{ ...parsed.data, organizationId: project.organizationId },
					session.userId,
					audit(session),
				),
			);
		},
	);
	return toolFamily(definitions, handlers);
}
