import { createHash } from "node:crypto";
import { ORPCError } from "@orpc/client";
import {
	canEditProject,
	captureMeetingDecision,
	dismissMeetingDecision,
	getMeetingTranscriptForDecision,
	hasProjectAccess,
	listMeetingDecisionCandidates,
} from "@repo/database";
import { z } from "zod";
import {
	assertProjectPermission,
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import {
	completeCapturedDecision,
	deriveCapturedDecisionTitle,
} from "../../lib/captured-decision";

import { resolveProjectOrganizationId } from "../../lib/project-organization";

function revision(id: string, index: number, text: string) {
	return createHash("sha256")
		.update(JSON.stringify([id, index, text.trim()]))
		.digest("hex");
}

const sourceInput = z.object({
	projectId: z.string().min(1),
	organizationId: z.string().nullable().optional(),
	transcriptId: z.string().min(1),
	decisionIndex: z.number().int().min(0),
	// Older callers can still create an unlinked draft.
	sourceRevision: z
		.string()
		.regex(/^[0-9a-f]{64}$/)
		.optional(),
});

function stale() {
	return new ORPCError("CONFLICT", {
		message:
			"The suggestion changed, was already handled or the feature is unavailable. Refresh the suggestions.",
	});
}

async function reviewedSource(
	input: z.infer<typeof sourceInput> & { organizationId: string },
	userId: string,
) {
	const org = input.organizationId;
	if (
		!(await hasProjectAccess(input.projectId, userId, org)) ||
		!(await canEditProject(input.projectId, userId))
	) {
		throw new ORPCError("FORBIDDEN");
	}
	const row = await getMeetingTranscriptForDecision({
		...input,
		organizationId: org,
	});
	if (!row) {
		throw new ORPCError("NOT_FOUND", { message: "Meeting not found" });
	}
	const raw = Array.isArray(row.extractedDecisions)
		? (row.extractedDecisions[input.decisionIndex] as {
				text?: unknown;
			} | null)
		: null;
	const text = typeof raw?.text === "string" ? raw.text.trim() : "";
	if (!text) {
		throw stale();
	}
	const sourceRevision = revision(
		input.transcriptId,
		input.decisionIndex,
		text,
	);
	if (input.sourceRevision && input.sourceRevision !== sourceRevision) {
		throw stale();
	}
	return {
		organizationId: org,
		projectId: input.projectId,
		transcriptId: input.transcriptId,
		decisionIndex: input.decisionIndex,
		text,
		sourceRevision,
	};
}

export const listMeetingDecisionCandidatesProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.ARCHITECTURE_DECISION_READ))
	.route({
		method: "GET",
		path: "/projects/{projectId}/meeting-decision-candidates",
		tags: ["Projects", "Architecture Decisions"],
		summary: "List extracted meeting decisions as candidate ADL entries",
	})
	.input(
		z.object({
			projectId: z.string(),
			organizationId: z.string().nullable().optional(),
		}),
	)
	.handler(async ({ input, context }) => {
		const organizationId = await resolveProjectOrganizationId(
			input.organizationId,
			input.projectId,
		);
		const canAccess = await hasProjectAccess(
			input.projectId,
			context.user.id,
			organizationId,
		);
		if (!organizationId || !canAccess) {
			throw new ORPCError("FORBIDDEN", {
				message: "You don't have access to this project",
			});
		}

		const candidates = await listMeetingDecisionCandidates({
			projectId: input.projectId,
			organizationId,
		});
		return {
			candidates: candidates.map((c) => ({
				...c,
				sourceRevision: revision(
					c.transcriptId,
					c.decisionIndex,
					c.text,
				),
			})),
		};
	});

export const createDecisionFromMeetingProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.ARCHITECTURE_DECISION_CREATE))
	.route({
		method: "POST",
		path: "/projects/{projectId}/architecture-decisions/from-meeting",
		tags: ["Projects", "Architecture Decisions"],
		summary: "Create a draft ADL entry from an extracted meeting decision",
	})
	.input(
		sourceInput
			.extend({
				title: z.string().max(255).optional(),
				storyId: z.string().min(1).optional(),
			})
			.refine((data) => !data.storyId || !!data.sourceRevision, {
				message: "Review the suggestion before linking a feature.",
			}),
	)
	.handler(async ({ input, context }) => {
		const user = context.user;
		if (input.storyId) {
			await assertProjectPermission(
				input.projectId,
				user.id,
				Permissions.STORY_READ,
				context,
			);
		}
		const organizationId = await resolveProjectOrganizationId(
			input.organizationId,
			input.projectId,
		);
		const source = await reviewedSource(
			{ ...input, organizationId },
			user.id,
		);
		const decision = await captureMeetingDecision({
			...source,
			storyId: input.storyId,
			userId: user.id,
			editedByName: user.name || user.email || "Unknown",
			title:
				input.title?.trim() || deriveCapturedDecisionTitle(source.text),
		});
		if (!decision) {
			throw stale();
		}
		return {
			decision: await completeCapturedDecision(decision, {
				projectId: input.projectId,
				user,
				organizationId: source.organizationId,
				manualOwner: !!input.storyId,
			}),
		};
	});

export const dismissMeetingDecisionProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.ARCHITECTURE_DECISION_CREATE))
	.route({
		method: "POST",
		path: "/projects/{projectId}/meeting-decision-candidates/dismiss",
		tags: ["Projects", "Architecture Decisions"],
		summary:
			"Dismiss an extracted meeting decision so it isn't re-suggested",
	})
	.input(sourceInput)
	.handler(async ({ input, context }) => {
		const organizationId = await resolveProjectOrganizationId(
			input.organizationId,
			input.projectId,
		);
		const source = await reviewedSource(
			{ ...input, organizationId },
			context.user.id,
		);
		if (!(await dismissMeetingDecision(source))) {
			throw stale();
		}
		return { success: true };
	});
