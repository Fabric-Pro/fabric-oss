import { ORPCError } from "@orpc/client";
import {
	DocumentGenerationInProgressError,
	DocumentVersionConflictError,
	getDocumentById,
	hasProjectAccess,
	isProposalClientDocument,
	updateDocument,
} from "@repo/database";
import { logger } from "@repo/logs";
import {
	ContextUpdateFailedError,
	ContextUpdateTruncatedError,
	fetchProjectContextSources,
	runContextUpdate,
} from "@repo/temporal";
import { DOCUMENT_VERSION_CHANGE_DESCRIPTIONS } from "@repo/utils/document-version-change";
import { preserveVisualSlots } from "@repo/utils/glossy/visual-slots";
import { preserveVisualMarkers } from "@repo/utils/proposal-artifact/visual-identity";
import { PROPOSAL_USE_CHAT_OR_REGENERATE } from "@repo/utils/proposal-artifact/whole-body-writers";
import {
	findProviderCredentialRejection,
	ProviderCredentialRejectedError,
} from "@repo/utils/provider-credential-error";
import { normalizeQuoteArtifacts } from "@repo/utils/quote-artifacts";
import { z } from "zod";
import { applyDocumentUpdateSideEffects } from "../../../../lib/document-side-effects";
import {
	Permissions,
	requireProjectPermission,
	resolveOrganizationId,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";

/**
 * `data.code` of the preview failures (Fizzy #2946), so the editor says them
 * in the reader's language rather than showing this procedure's English: no
 * AI provider, a response cut off at the model's output limit, and a model
 * call that failed. The provider one is the code background jobs already
 * record for the same condition. The web keeps its own copies of the
 * strings, since its bundle takes no runtime values from this package.
 */
const AI_PROVIDER_NOT_CONFIGURED = "AI_PROVIDER_NOT_CONFIGURED";
const CONTEXT_UPDATE_TRUNCATED = "CONTEXT_UPDATE_TRUNCATED";
const CONTEXT_UPDATE_FAILED = "CONTEXT_UPDATE_FAILED";

/**
 * AUTHORIZATION: Uses hasProjectAccess() — matches the existing update-document
 * procedure.
 *
 * Fetches recent meeting transcripts and Teams/Slack messages for the project
 * (since the document was created), runs the spec-editor AI pass, and returns
 * a preview for the user to accept or reject in the editor.
 *
 * Two-phase flow:
 *  Phase 1 (preview=true):  returns proposed content WITHOUT saving.
 *  Phase 2 (preview=false): applies the pre-computed content and saves it,
 *                           mirroring the realtime + embedding side effects
 *                           of the regular `update-document` procedure so the
 *                           accept path behaves like a normal save.
 */
export const updateDocumentWithContextProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.DOCUMENT_UPDATE))
	.route({
		method: "POST",
		path: "/projects/{projectId}/documents/{id}/update-with-context",
		tags: ["Projects", "Documents"],
		summary: "Update document with latest context",
		description:
			"Reviews recent meeting transcripts and team messages to update the document with new information",
	})
	.input(
		z.object({
			projectId: z.string(),
			id: z.string(),
			organizationId: z.string().nullable().optional(),
			/**
			 * When true (default), returns the proposed content without saving.
			 * When false, applies the provided pre-computed content.
			 */
			preview: z.boolean().default(true),
			/**
			 * Current editor content sent by the client during preview so the AI
			 * works against what the user sees, not the last-saved DB state.
			 */
			currentContent: z.string().optional(),
			/**
			 * Pre-computed content to apply (only used when preview=false).
			 * This avoids re-running the expensive AI call on confirm.
			 */
			confirmedContent: z.string().optional(),
			/**
			 * Document version at the time the preview was generated. Advisory
			 * only; the base below is what guards the confirm.
			 */
			documentVersion: z.number().optional(),
			/**
			 * The base of the body the preview was drafted from (Fizzy #2946),
			 * sent with the confirm: the version and `contentHash` of the saved
			 * body the editor's content descended from when the preview
			 * started, both or neither. A confirm that names it is refused with
			 * CONFLICT, and writes nothing, when the document no longer holds
			 * that body, so an edit or a generated body saved between preview
			 * and confirm is never overwritten. Without it the confirm is
			 * guarded by the version it reads itself.
			 */
			expectedVersion: z.number().int().nonnegative().optional(),
			expectedContentHash: z.string().min(1).max(128).optional(),
		}),
	)
	.handler(async ({ input, context }) => {
		const user = context.user;
		const organizationId = resolveOrganizationId(
			input.organizationId,
			context.session,
		);

		const hasAccess = await hasProjectAccess(
			input.projectId,
			user.id,
			organizationId,
		);
		if (!hasAccess) {
			throw new ORPCError("FORBIDDEN", {
				message: "You don't have access to this project",
			});
		}

		const document = await getDocumentById(input.id);
		if (!document || document.projectId !== input.projectId) {
			throw new ORPCError("NOT_FOUND", {
				message: "Document not found",
			});
		}

		// A client-document Proposal is never rewritten whole (Fizzy #2946):
		// the model would hand back every section, the ones a person edited
		// and the diagrams included. It is changed from chat, which touches
		// only what it targets, or regenerated. Both phases refuse, so a
		// preview drafted before the gate turned on cannot be confirmed
		// after. Judged by the project's OWNING organization, never the
		// caller's: a guest working from their own organization would
		// otherwise be judged by the wrong gate.
		const owningOrganizationId = document.project?.organizationId ?? null;
		// Everything below acts in that organization too: the version row the
		// confirm writes, the re-embed it starts, the project context the
		// preview retrieves, and the model that drafts it. Inside a router
		// call this is the organization `resolveOrganizationId` returned (the
		// project permission check binds the request to the project's
		// organization and refuses another), so this only keeps a caller's
		// organization from ever mixing in.
		const documentOrganizationId = owningOrganizationId ?? undefined;
		if (
			await isProposalClientDocument({
				organizationId: owningOrganizationId,
				documentType: document.type,
			})
		) {
			throw new ORPCError("PRECONDITION_FAILED", {
				message:
					"This Proposal is not updated from context as a whole. Ask for the change in chat, or regenerate it.",
				data: { code: PROPOSAL_USE_CHAT_OR_REGENERATE },
			});
		}

		// ── Phase 2: Apply pre-confirmed content ────────────────────────────────
		if (!input.preview) {
			if (input.confirmedContent === undefined) {
				throw new ORPCError("BAD_REQUEST", {
					message: "confirmedContent is required when preview=false",
				});
			}
			const confirmedContent = input.confirmedContent;

			// Half a base cannot name a body: a version alone misses a body
			// saved at the same version.
			if (
				(input.expectedVersion === undefined) !==
				(input.expectedContentHash === undefined)
			) {
				throw new ORPCError("BAD_REQUEST", {
					message:
						"Send both expectedVersion and expectedContentHash, or neither",
				});
			}
			const hasBase =
				input.expectedVersion !== undefined &&
				input.expectedContentHash !== undefined;

			// A Proposal's body is written by generation runs as well as by
			// people (Fizzy #2946). Any Proposal's confirm is refused while a
			// run is queued or writing, by `updateDocument` itself (its default
			// for a Proposal's content writes), decided by type, not by the
			// rollout gate: a run keeps writing when the gate is turned off
			// mid-run.

			// Visual slots (KTD17) come from the CURRENT stored body, not from the
			// confirmed text: the preview was drafted minutes earlier, so a slot a
			// person deleted in between must not come back, and one the confirmed
			// text lost must. With no slot on either side the confirmed text is
			// saved unchanged.
			// Guard the write with the caller's base, or else with the version
			// just read: the slots were lifted from that body, so a slot saved
			// between this read and the write would otherwise be lost. With a
			// base, the read body is the base's body or the write is refused. A
			// conflict writes nothing.
			let updated: Awaited<ReturnType<typeof updateDocument>>;
			try {
				updated = await updateDocument(input.id, {
					content: normalizeQuoteArtifacts(
						preserveVisualMarkers(
							document.content,
							preserveVisualSlots(
								document.content,
								confirmedContent,
							),
						),
					),
					lastEditedBy: user.id,
					changeDescription:
						DOCUMENT_VERSION_CHANGE_DESCRIPTIONS.UPDATED_FROM_CONTEXT,
					userId: user.id,
					organizationId: documentOrganizationId,
					...(hasBase
						? {
								expectedVersion: input.expectedVersion,
								expectedContentHash: input.expectedContentHash,
							}
						: { expectedVersion: document.version }),
				});
			} catch (error) {
				if (error instanceof DocumentGenerationInProgressError) {
					throw new ORPCError("CONFLICT", {
						message:
							"A generation run is writing this document; try again when it finishes.",
						data: { code: "DOCUMENT_GENERATION_IN_PROGRESS" },
					});
				}
				if (error instanceof DocumentVersionConflictError) {
					throw new ORPCError("CONFLICT", {
						message:
							"The document changed while the update was being applied. Try again.",
					});
				}
				throw error;
			}

			await applyDocumentUpdateSideEffects({
				projectId: input.projectId,
				document: updated,
				user,
				organizationId: documentOrganizationId,
				logScope: "UpdateDocumentWithContext",
			});

			// Backstop: `updateDocument` skips the content write and version bump
			// when the confirmed content is normalized-identical to the current
			// document. Surface that as `applied: false` with an informative
			// summary so the client shows "no changes" instead of a phantom
			// success. Defensive — unreachable once the upstream no-op gates hold.
			const contentUnchanged = updated.version === document.version;
			if (contentUnchanged) {
				logger.info(
					{
						documentId: input.id,
						projectId: input.projectId,
						confirmedContentLength: confirmedContent.length,
						currentContentLength: (document.content ?? "").length,
					},
					"[UpdateDocumentWithContext] Confirm produced no version bump — confirmed content matches current document",
				);
			}

			return {
				applied: !contentUnchanged,
				document: updated,
				hasRelevantContext: true,
				summary: contentUnchanged
					? "No changes were applied — the confirmed content matches the current document."
					: "Context update applied successfully.",
				needsHumanResolution: false,
				proposedContent: null,
				documentVersion: updated.version,
				contextSourcesUsed: {
					transcriptCount: 0,
					teamsCount: 0,
					slackCount: 0,
					huddleNotesCount: 0,
				},
			};
		}

		// ── Phase 1: Fetch context and run AI preview ────────────────────────────

		const documentMarkdown = input.currentContent ?? document.content ?? "";

		let providerMissing = false;
		const sources = await fetchProjectContextSources({
			projectId: input.projectId,
			userId: user.id,
			organizationId: documentOrganizationId,
			baselineDate: document.createdAt,
			specMarkdown: documentMarkdown,
			// The baseline stays at `createdAt` here on purpose — a person pressing
			// this button wants everything considered, and narrowing it would make
			// the button quietly find nothing right after any manual edit. What it
			// could not do before is SEE anything new: ranking is similarity-only,
			// and on a project with months of meetings the ones the document was
			// written from out-rank the ones it has never read. This reserves slots
			// for the latter without taking the wide net away.
			unseenSince: document.updatedAt ?? document.createdAt,
			failOnRetrievalError: true,
			onRetrievalError(error) {
				const refusal = findProviderCredentialRejection(error);
				if (refusal) {
					throw new ProviderCredentialRejectedError(refusal);
				}
				providerMissing =
					error instanceof Error &&
					"providerConfiguration" in error &&
					error.providerConfiguration === true;
			},
		});

		const partialSearch =
			sources.retrievalFailed &&
			sources.contextItems.some(
				(item) => !item.overview && !item.unavailable,
			);
		if (sources.retrievalFailed && !partialSearch) {
			if (providerMissing) {
				throw new ORPCError("PRECONDITION_FAILED", {
					message:
						"Configure a document search provider in AI settings, then try again.",
					data: { code: "CONTEXT_SEARCH_NOT_CONFIGURED" },
				});
			}
			throw new ORPCError("SERVICE_UNAVAILABLE", {
				message:
					"Project context could not be searched. Try again before reviewing changes.",
				data: { code: "CONTEXT_SEARCH_UNAVAILABLE" },
			});
		}

		let aiResult: Awaited<ReturnType<typeof runContextUpdate>>;
		try {
			aiResult = await runContextUpdate({
				title: document.title,
				baselineDate: document.createdAt,
				documentMarkdown,
				contextItems: sources.contextItems,
				userId: user.id,
				// The model is the project's owning organization's, as for the
				// Proposal gate above, never the caller's: a guest working from
				// their own organization would otherwise draft with its provider
				// and be billed to it.
				organizationId: documentOrganizationId,
				projectId: input.projectId,
			});
		} catch (error) {
			if (error instanceof ContextUpdateTruncatedError) {
				throw new ORPCError("INTERNAL_SERVER_ERROR", {
					message:
						"The document is too large for the configured AI model's output limit — the update was truncated before completion. Try a model with a larger output limit or split the document.",
					data: { code: CONTEXT_UPDATE_TRUNCATED },
				});
			}
			if (error instanceof ContextUpdateFailedError) {
				// The model call failed. Deliberately NOT the settings message
				// below — sending someone to a settings page that is already
				// correct is how a transient provider blip becomes an afternoon.
				// Coded apart from it, so the editor can say so too.
				throw new ORPCError("INTERNAL_SERVER_ERROR", {
					message: error.message,
					data: { code: CONTEXT_UPDATE_FAILED },
				});
			}
			throw error;
		}

		if (!aiResult) {
			throw new ORPCError("INTERNAL_SERVER_ERROR", {
				message:
					"No AI provider is configured for this organization. Add one in AI settings, then try again.",
				data: { code: AI_PROVIDER_NOT_CONFIGURED },
			});
		}

		// Describe only evidence supplied to this preview. A retrieved source
		// isn't necessarily cited by the model. Keep contents and internal IDs out.
		const evidence = new Map<
			string,
			{ label: string; date: string | null }
		>();
		for (const item of sources.contextItems) {
			if (
				item.overview ||
				item.unavailable ||
				typeof item.sourceLabel !== "string"
			) {
				continue;
			}
			const label = item.sourceLabel.trim().slice(0, 160);
			if (!label) {
				continue;
			}
			const date =
				typeof item.sourceDate === "string" &&
				/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(item.sourceDate)
					? item.sourceDate.slice(0, 10)
					: null;
			evidence.set(JSON.stringify([label, date]), { label, date });
		}

		return {
			applied: false,
			document: null,
			previewSources: [...evidence.values()],
			documentVersion: document.version,
			hasRelevantContext: aiResult.hasRelevantContext,
			summary: partialSearch
				? `Document search was unavailable. Only the remaining sources were checked. ${aiResult.summary}`
				: aiResult.summary,
			needsHumanResolution: aiResult.needsHumanResolution,
			proposedContent: aiResult.hasRelevantContext
				? aiResult.updatedDocument
				: null,
			contextSourcesUsed: {
				transcriptCount: sources.transcriptCount,
				teamsCount: sources.teamsCount,
				slackCount: sources.slackCount,
				huddleNotesCount: sources.huddleNotesCount,
			},
		};
	});
