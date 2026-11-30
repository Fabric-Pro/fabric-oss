/**
 * LinkedIn Post — start one generation run, and save the chosen option
 * (Fizzy #1851).
 *
 * Both writes; the read side is `listTopicDrafts`, polled while a run is in
 * flight. Scoped exactly like `generateShortPost`: neither procedure trusts a
 * topic id alone. The DB helpers re-scope to `{ topicId, projectId }` inside the
 * Project-row lock, so a real topic id belonging to another project produces the
 * answer a missing one produces and cannot be used to probe for topics in
 * projects the caller cannot see (DV16).
 *
 * Deliberately a sibling of `short-post.ts` rather than a shared implementation
 * parameterised by post type. The two are the same shape today, but they are the
 * same shape by coincidence of both being candidate-based, not by contract: the
 * option-text bound already differs (LinkedIn's ceiling is around 3,000
 * characters, X's is 280), and the family has form for the two halves of a
 * "shared" generator diverging — blog post seeds a working draft on its first
 * run where this one deliberately does not. A parameterised pair would make the
 * next such difference a flag deciding which product it is.
 */

import { ORPCError } from "@orpc/client";
import {
	failTopicDraft,
	listTopicDrafts,
	logDraftRefusal,
	saveWorkingDraft,
	startTopicDraftAttempt,
} from "@repo/database";
import { WORKING_DRAFT_BODY_MAX } from "@repo/utils/publishing-working-draft-limits";
import { z } from "zod";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import {
	recordEditedWorkingDraft,
	recordPublishingOutcome,
	recordSupersededDraft,
} from "../../lib/publishing-outcome";
import { readRefinementSource } from "../../lib/publishing-refine-source";
import { assertPublishingSuiteFeatureEnabled } from "../../lib/publishing-suite-feature";
import { requireEligibleProjectForTopic } from "../../lib/publishing-topic-project";
import { saveWorkingDraftWithSupportingAssetReferences } from "../../lib/publishing-supporting-asset-access";

/**
 * Bound on the per-run guidance.
 *
 * Enforced here AND again where it is composed into the prompt. Both, because a
 * bound that exists only at the edge stops guarding the moment a second caller
 * appears — and because these two protect different things: this one protects
 * the column and the audit trail, the other protects the model's context window
 * from a value written before the bound existed.
 */
const GUIDANCE_MAX = 2000;

export const generateLinkedInPostProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PUBLISHING_TOPIC_UPDATE))
	.route({
		method: "POST",
		path: "/projects/{projectId}/publishing-topics/{topicId}/linkedin-post",
		tags: ["Projects", "Publishing Suite"],
		summary: "Generate LinkedIn post options for a topic",
	})
	.input(
		z.object({
			projectId: z.string(),
			topicId: z.string(),
			organizationId: z.string().nullable().optional(),
			guidance: z.string().max(GUIDANCE_MAX).nullable().optional(),
			/**
			 * Revise the saved working LinkedIn post rather than draft a new one
			 * from the planning analysis (Fizzy #1851, A7).
			 *
			 * A FLAG, not a body. The server reads the text it revises out of
			 * its own store — see `readRefinementSource` for why a client-
			 * supplied body would be a different and much worse endpoint.
			 * `guidance` carries the edit instruction on this path, which is
			 * what puts it on the attempt row and in the audit trail.
			 */
			refineFromWorkingDraft: z.boolean().optional(),
			seedWorkingDraft: z.boolean().optional(),
		}),
	)
	.handler(async ({ input, context }) => {
		await assertPublishingSuiteFeatureEnabled(input.projectId);

		// Security ratchet: the permission middleware proved the caller is
		// authorized for THIS project, but it never inspects the org. The tenant
		// is derived from the loaded Project row, and `input.organizationId` is a
		// guard only — never a scoping key.
		const project = await requireEligibleProjectForTopic({
			projectId: input.projectId,
			clientOrganizationId: input.organizationId,
		});

		// Temporal is checked BEFORE the row is created. Creating it first and
		// discovering the outage second would leave a GENERATING row holding the
		// partial unique index, so the button would go on refusing for ten
		// minutes over an outage that may already be over.
		const { isTemporalAvailable } = await import("@repo/temporal");
		if (!(await isTemporalAvailable())) {
			return { started: false as const, reason: "unavailable" as const };
		}

		// Empty guidance is stored as null, not "". The column's meaning is "what
		// the user asked for on this run", and an empty string would render as a
		// guidance section containing nothing — which reads to the model as an
		// instruction it failed to understand rather than as no instruction.
		const guidance = input.guidance?.trim() ? input.guidance.trim() : null;

		// BEFORE the attempt row, for the reason the Temporal check above is
		// before it: a refine against a topic with nothing saved must fail
		// having created nothing. Creating the row first and discovering the
		// missing draft second would leave a GENERATING row holding the partial
		// unique index, so the button would refuse for ten minutes over a
		// mistake that cost nothing to detect.
		const currentDraft = input.refineFromWorkingDraft
			? await readRefinementSource({
					topicId: input.topicId,
					projectId: project.id,
					postType: "LINKEDIN_POST",
					label: "LinkedIn post",
				})
			: null;

		const attempt = await startTopicDraftAttempt({
			topicId: input.topicId,
			projectId: project.id,
			postType: "LINKEDIN_POST",
			requestedById: context.user.id,
			guidance,
		});
		// Two causes, two messages. The helper re-checks the project under its own
		// lock, so it can find the project archived between the ratchet above and
		// the transaction — reporting that as "Topic not found" would send a
		// reader looking for a topic that is perfectly fine.
		if (attempt.status === "project_ineligible") {
			throw new ORPCError("NOT_FOUND", { message: "Project not found" });
		}
		if (attempt.status === "not_found") {
			throw new ORPCError("NOT_FOUND", { message: "Topic not found" });
		}
		if (attempt.status === "in_flight") {
			// A double-click, or a poll that raced the first click. The row the UI
			// is about to poll already exists and a run is filling it.
			return { started: false as const, reason: "in-progress" as const };
		}

		const { getTemporalClient } = await import("@repo/temporal");
		const client = await getTemporalClient();

		try {
			await client.workflow.start(
				"generatePublishingLinkedInPostWorkflow",
				{
					taskQueue: "fabric-worker",
					// Keyed on the ATTEMPT, not the topic: each attempt is a
					// distinct row with its own terminal state, and reusing a
					// topic-keyed id would make a second run collide with a
					// finished one's history.
					workflowId: `publishing-topic-li:${attempt.draftId}`,
					workflowIdReusePolicy: "ALLOW_DUPLICATE",
					workflowIdConflictPolicy: "FAIL",
					// Backstop for a run that never finds a worker at all:
					// without it the row would sit GENERATING until the deadline
					// sweep, which is the same ten minutes but with nothing
					// recorded about why.
					workflowExecutionTimeout: "10m",
					args: [
						{
							draftId: attempt.draftId,
							topicId: input.topicId,
							projectId: project.id,
							organizationId: project.organizationId ?? null,
							actorUserId: context.user.id,
							// A person clicked and waits for this draft, so it may run on their
							// own ChatGPT plan (Fizzy #2770). The input names them `actorUserId`;
							// `planUserId` tells the plan header who that is.
							planEligible: true,
							planUserId: context.user.id,
							guidance,
							currentDraft,
							...(input.seedWorkingDraft
								? { seedWorkingDraft: true }
								: {}),
						},
					],
				},
			);
		} catch (error) {
			if (
				error instanceof Error &&
				error.name === "WorkflowExecutionAlreadyStartedError"
			) {
				return {
					started: false as const,
					reason: "in-progress" as const,
				};
			}

			// Roll the row back, or the UI polls a GENERATING row no workflow will
			// ever complete — and the partial unique index refuses every retry
			// until the deadline sweep clears it.
			// The rollback can itself be refused, and silently dropping that is
			// how a row ends up GENERATING with nothing recorded about why: the
			// caller gets a 500, the panel keeps polling, and the deadline sweep
			// is the only thing that ever clears it. Reported, not retried —
			// every refusal reason means this attempt is no longer ours to write.
			const rollback = await failTopicDraft({
				id: attempt.draftId,
				projectId: project.id,
				error:
					error instanceof Error
						? `Could not start generation: ${error.message}`
						: "Could not start generation",
			});
			if (!rollback.persisted) {
				logDraftRefusal(
					"[publishing-linkedin-post] start rollback skipped",
					rollback.reason,
					{ draftId: attempt.draftId, projectId: project.id },
				);
			}
			throw new ORPCError("INTERNAL_SERVER_ERROR", {
				message: "Could not start the LinkedIn post",
			});
		}

		// Measurement only, after the run is safely started (Fizzy #1851 A9).
		// A regeneration that passes over a candidate already on screen is a
		// rejection of it; the helper swallows its own failures, so nothing
		// here can turn a started run into an error.
		await recordSupersededDraft({
			topicId: input.topicId,
			projectId: project.id,
			organizationId: project.organizationId,
			postType: "LINKEDIN_POST",
			userId: context.user.id,
		});

		return {
			started: true as const,
			draftId: attempt.draftId,
			version: attempt.version,
		};
	});

/**
 * Adopt one generated option as the topic's working LinkedIn post.
 *
 * The option's TEXT is not taken from the request. The client sends which
 * candidate and which label; the server reads the option out of that draft's own
 * stored `content` and saves what it finds. Accepting the body from the client
 * would make this endpoint a way to write arbitrary text into a project's
 * published-content pipeline under the guise of "selecting" a generated option —
 * and the stored draft would then no longer be evidence of what the model
 * actually produced.
 */
export const selectLinkedInPostOptionProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PUBLISHING_TOPIC_UPDATE))
	.route({
		method: "POST",
		path: "/projects/{projectId}/publishing-topics/{topicId}/linkedin-post/select",
		tags: ["Projects", "Publishing Suite"],
		summary: "Save a generated LinkedIn post option as the working draft",
	})
	.input(
		z.object({
			projectId: z.string(),
			topicId: z.string(),
			organizationId: z.string().nullable().optional(),
			draftId: z.string(),
			optionLabel: z.string().min(1).max(80),
			/**
			 * The working draft's `updatedAt` as the client last saw it, or null
			 * for "nothing is saved". Optimistic concurrency: without it, two
			 * people choosing different options seconds apart both succeed, with
			 * the second silently erasing the first.
			 *
			 * `updatedAt` rather than `sourceDraftId`: an edit that changes the
			 * BODY leaves the source id alone, so a source-based check would pass
			 * while the row had changed.
			 *
			 * Optional on the wire so an older client still works; absent means
			 * "do not check". The clients in this repo always send it.
			 */
			expectedUpdatedAt: z.coerce.date().nullable().optional(),
		}),
	)
	.handler(async ({ input, context }) => {
		await assertPublishingSuiteFeatureEnabled(input.projectId);

		const project = await requireEligibleProjectForTopic({
			projectId: input.projectId,
			clientOrganizationId: input.organizationId,
		});

		// Read the candidate through the SAME scoped helper the page reads, so
		// this endpoint cannot see a draft the page could not.
		const { drafts, workingDrafts } = await listTopicDrafts({
			topicId: input.topicId,
			projectId: project.id,
		});
		const linkedIn = drafts.find((d) => d.postType === "LINKEDIN_POST");
		// ANY ready version, not only the newest.
		//
		// Restoring an older draft is adopting it, and this is the only
		// endpoint that adopts — so narrowing to `latestReady` here was
		// what made version 1 unreachable rather than merely unlisted.
		// `versions` is the same scoped read, so this still cannot see a
		// draft the page could not.
		const candidate =
			linkedIn?.versions.find((v) => v.id === input.draftId) ?? null;
		if (!candidate) {
			// Deliberately the same answer for "no such draft" and "that draft is
			// not the current one": a caller who guessed an id learns nothing
			// about whether it exists, and a stale tab learns it needs to refresh
			// either way.
			throw new ORPCError("NOT_FOUND", {
				message: "Draft option not found",
			});
		}

		const lookup = findOption(candidate.content, input.optionLabel);
		if (lookup.status === "ambiguous") {
			// Not CONFLICT: the client treats that as "someone else saved first,
			// refresh and retry", and retrying this resolves to the same
			// unanswerable document every time.
			throw new ORPCError("INTERNAL_SERVER_ERROR", {
				message:
					"This draft has more than one option under that label, so the selection is ambiguous. Regenerate the LinkedIn post.",
			});
		}
		if (lookup.status === "missing") {
			throw new ORPCError("NOT_FOUND", {
				message: "Draft option not found",
			});
		}
		const option = lookup.option;

		const saved = await saveWorkingDraft({
			topicId: input.topicId,
			projectId: project.id,
			postType: "LINKEDIN_POST",
			sourceDraftId: input.draftId,
			sourceOptionLabel: option.label,
			body: option.text,
			updatedById: context.user.id,
			// `undefined` means the caller did not express an expectation, so
			// the helper is handed what is already there and the check passes.
			// Reading the CURRENT value for that is not a race: the helper does
			// its own read inside the project lock, and this one only decides
			// whether to opt in at all.
			expectedUpdatedAt:
				input.expectedUpdatedAt === undefined
					? (workingDrafts.find((w) => w.postType === "LINKEDIN_POST")
							?.updatedAt ?? null)
					: input.expectedUpdatedAt,
		});

		if (saved.status === "project_ineligible") {
			throw new ORPCError("NOT_FOUND", { message: "Project not found" });
		}
		if (saved.status === "stale") {
			// Someone else selected a different option while this caller was
			// deciding. A conflict rather than a failure: nothing is wrong, the
			// caller is simply acting on a view that has moved.
			throw new ORPCError("CONFLICT", {
				message:
					"The saved LinkedIn post changed while you were choosing. Refresh and try again.",
			});
		}
		if (saved.status === "source_not_found") {
			// The draft was read a moment ago, so reaching here means it was
			// superseded or deleted in between. A conflict, not a 500.
			throw new ORPCError("CONFLICT", {
				message:
					"That draft is no longer available. Refresh and try again.",
			});
		}

		// Measurement only (Fizzy #1851 A9). Adopting an option verbatim is the
		// cleanest acceptance signal the Suite produces — the text saved IS the
		// text the model wrote, since this endpoint refuses to take a body.
		await recordPublishingOutcome({
			outcome: "ACCEPTED_AS_IS",
			subjectType: "publishing-linkedin-post",
			subjectId: candidate.id,
			userId: context.user.id,
			organizationId: project.organizationId,
			projectId: project.id,
			model: candidate.model,
			promptId: candidate.promptId,
			promptVersion: candidate.promptVersion,
		});

		return { saved: true as const, updatedAt: saved.updatedAt };
	});

/**
 * The result of resolving a label against a stored LinkedIn post document.
 *
 * `ambiguous` is separated from `missing` because the two need opposite
 * answers. A missing option is a stale tab and refreshing fixes it; an ambiguous
 * one means the stored document cannot answer the question at all, and the ONE
 * thing that must not happen is quietly picking a winner — that publishes text
 * the reader did not choose.
 */
type OptionLookup =
	| { status: "ok"; option: { label: string; text: string } }
	| { status: "missing" }
	| { status: "ambiguous" };

/**
 * Find one option inside a stored LinkedIn post document.
 *
 * Defensive about the shape rather than trusting it: `content` is `Json?` in the
 * schema, so a row written by an older code path — or by a future one — is not
 * guaranteed to match today's document. Returning a status makes that an error
 * the client can act on instead of a `TypeError` in a handler.
 *
 * The duplicate-label check is belt-and-braces rather than a live path:
 * `PublishingLinkedInPostSchema` refuses to persist a run whose labels collide,
 * so nothing this code writes can reach it. It is here because `content` is a
 * JSON column and this function already declines to trust any other part of its
 * shape — and because the failure it prevents, adopting a different option's
 * text than the one the reader picked, is silent everywhere else.
 */
function findOption(content: unknown, label: string): OptionLookup {
	if (content == null || typeof content !== "object") {
		return { status: "missing" };
	}
	const options = (content as { options?: unknown }).options;
	if (!Array.isArray(options)) {
		return { status: "missing" };
	}
	let found: { label: string; text: string } | null = null;
	for (const raw of options) {
		if (raw == null || typeof raw !== "object") {
			continue;
		}
		const candidate = raw as { label?: unknown; text?: unknown };
		if (
			typeof candidate.label === "string" &&
			typeof candidate.text === "string" &&
			candidate.label === label &&
			candidate.text.trim().length > 0
		) {
			if (found) {
				return { status: "ambiguous" };
			}
			found = { label: candidate.label, text: candidate.text };
		}
	}
	return found ? { status: "ok", option: found } : { status: "missing" };
}

/**
 * How long a saved LinkedIn post may be.
 *
 * Generous relative to the platform's own cap: this is the draft a person is
 * working ON, and clamping it to the publish limit would refuse an edit that
 * is one word over on its way to being two words under.
 */
// Read from the shared map rather than written here, so the editor's bound and
// the refinement schema's cannot drift. A refinement that could commit a body
// this procedure would refuse to save is a proposal the author can accept and
// then not edit — see `publishing-working-draft-limits.ts`.
const LINKEDIN_BODY_MAX = WORKING_DRAFT_BODY_MAX.LINKEDIN_POST;

/**
 * `publishingSuite.saveLinkedinPostBody` — save a hand edit to the adopted
 * LinkedIn post.
 *
 * The five long-form panels have had this since 2B-3; TWEET and LINKEDIN_POST
 * were deferred there ("nothing edits a body until 2B-3") and never picked up,
 * so the two panels whose output is pasted straight into a feed were the two
 * you could not correct a typo in. The column is the same
 * `PublishingTopicWorkingDraft.body`, so nothing about the schema changes.
 *
 * `expectedUpdatedAt` is a compare-and-set, as on every other panel. The
 * working draft is SHARED per topic rather than per author, so two people
 * editing is a real collision and the loser must be told rather than silently
 * overwritten.
 */
export const saveLinkedinPostBodyProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PUBLISHING_TOPIC_UPDATE))
	.route({
		method: "POST",
		path: "/projects/{projectId}/publishing-topics/{topicId}/linkedin-post/body",
		tags: ["Projects", "Publishing Suite"],
		summary: "Save an edit to the working LinkedIn post draft",
	})
	.input(
		z.object({
			projectId: z.string(),
			topicId: z.string(),
			organizationId: z.string().nullable().optional(),
			body: z.string().min(1).max(LINKEDIN_BODY_MAX),
			expectedUpdatedAt: z.coerce.date(),
		}),
	)
	.handler(async ({ input, context }) => {
		await assertPublishingSuiteFeatureEnabled(input.projectId);

		const project = await requireEligibleProjectForTopic({
			projectId: input.projectId,
			clientOrganizationId: input.organizationId,
		});

		const saved = await saveWorkingDraftWithSupportingAssetReferences({
			topicId: input.topicId,
			projectId: project.id,
			organizationId: project.organizationId,
			postType: "LINKEDIN_POST",
			body: input.body,
			updatedById: context.user.id,
			expectedUpdatedAt: input.expectedUpdatedAt,
		});

		if (saved.status === "project_ineligible") {
			throw new ORPCError("NOT_FOUND", { message: "Project not found" });
		}
		if (saved.status === "not_found") {
			throw new ORPCError("NOT_FOUND", {
				message: "No saved LinkedIn post to edit",
			});
		}
		if (saved.status === "stale") {
			throw new ORPCError("CONFLICT", {
				message:
					"The saved LinkedIn post changed while you were editing. Refresh and try again.",
			});
		}

		// Measurement only (Fizzy #1851 A9): an edit over an adopted candidate
		// is that candidate's verdict downgraded from "as is" to "with edits".
		await recordEditedWorkingDraft({
			topicId: input.topicId,
			projectId: project.id,
			organizationId: project.organizationId,
			postType: "LINKEDIN_POST",
			userId: context.user.id,
		});

		return { saved: true as const, updatedAt: saved.updatedAt };
	});
