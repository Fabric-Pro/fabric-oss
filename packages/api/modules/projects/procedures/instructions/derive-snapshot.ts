import { ORPCError } from "@orpc/client";
import {
	createDerivedInstructionSnapshot,
	getInstructionSnapshot,
	getPublishedInstructionSnapshot,
} from "@repo/database";
import { SNAPSHOT_LIMITS, snapshotPrefix } from "@repo/instructions";
import { z } from "zod";
import { recordAuditFromRequest } from "../../../../lib/audit";
import { projectNotFoundUnlessVisible } from "../../../../orpc/middleware/project-visibility";
import {
	assertProjectPermission,
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import {
	derivedSnapshotRefusal,
	MAX_CHANGES,
	validateInstructionChanges,
} from "./change-set";
import { requireHostingOrganizationId } from "./hosting-organization";
import {
	admitInstructionProposal,
	repositoryDestination,
	uploadStartedAuditTemplate,
} from "./proposal-admission";
import { assertInstructionDeriveAccess } from "./proposal-authorization";
import { startAdmittedProposalPullRequest } from "./proposal-pull-request";
import { versionContentionAsConflict } from "./version-contention";

/**
 * AUTHORIZATION: tenantProtectedProcedure plus a dynamic project permission:
 * INSTRUCTION_READ for a proposal, INSTRUCTION_CREATE for a direct version.
 *
 * Registers a snapshot DERIVED from a READY one: a small set of per-path
 * changes (`put` / `delete`) against a base whose every other file is
 * inherited without the client uploading anything. The `put` rows come back as
 * staged files the client PUTs through the ordinary `createUploadUrls` →
 * `finalize` path, so an edit runs the SAME verify → scan → finalize → publish
 * workflow an upload does: the secret gate decides every file (an inherited one
 * is read again only when its source was not cleared by the scan rule set now
 * in force), the digest is recomputed, history and retention behave
 * identically.
 *
 * Storage keys are ALWAYS server-generated, exactly as in `begin-snapshot.ts`:
 * each `put` gets the provisional `stagingKey(projectId, "pending", <index>)`
 * that `createUploadUrls` rewrites to the real key. An inherited row's key is
 * the base's immutable object and the client never sees it — `createUploadUrls`
 * refuses to sign a PUT for a non-staging key, so a client that tried to
 * upload over an inherited row is refused by that procedure rather than
 * trusted by this one.
 *
 * The refusals split in two, deliberately:
 *
 *  - Payload-shaped ones are in `change-set.ts`, because they need
 *    `@repo/instructions` and none of them needs the base's rows: an invalid
 *    relative path, a path the base's FROZEN ignore rules exclude, a
 *    secret-shaped filename, a file over the per-file cap, a change touching
 *    `.fabricignore`, a path named twice. They are shared verbatim with
 *    `submit-change.ts`, the inline-content entry point the REST route, the
 *    CLI and the MCP proposal tool go through.
 *  - Base-shaped ones are in `createDerivedInstructionSnapshot`, inside the
 *    transaction that writes the snapshot, because a read taken out here would
 *    answer about a moment that has already passed.
 *
 * `.fabricignore` cannot be edited or deleted through this path AT ALL. The
 * validation gate binds the stored file to the snapshot's `settingsFrozen`
 * (`ignoreProvenanceRejection`), and a derived snapshot copies
 * `settingsFrozen` from its base verbatim — so changing the file would produce
 * a snapshot the gate is right to reject. Changing the exclusion rules is a
 * settings change plus a folder re-upload, which is the operation that
 * re-freezes them.
 *
 * A repository-backed project (Fizzy #2563) accepts a PROPOSAL, which opens
 * a pull request once validation passes: `admitInstructionProposal` freezes
 * its destination, the create transaction writes it with its
 * `upload_started` row, and the operation's workflow starts after commit.
 * A direct save there is still refused with `REPOSITORY_SOURCE_OF_TRUTH`.
 *
 * `publishBeforeScan` (Fizzy #2737) is the member's acknowledged choice to
 * have the edit published as soon as its integrity checks pass, with the
 * content secret scan running afterwards. A direct, publishing save only:
 * it requires `publishOnReady`, refuses `proposal` (a proposal publishes
 * through review, never by itself), and needs the publish permission
 * (INSTRUCTION_UPDATE) on top of the direct derive's INSTRUCTION_CREATE. A
 * repository-backed project never reaches it, because its only admissible
 * derive is a proposal.
 */
export const deriveSnapshotProcedure = tenantProtectedProcedure
	.use(projectNotFoundUnlessVisible)
	// Every proposal author needs READ. Direct derives retain CREATE through
	// the dynamic check in the handler below.
	.use(requireProjectPermission(Permissions.INSTRUCTION_READ))
	.route({
		method: "POST",
		path: "/projects/:projectId/instructions/snapshots/:baseSnapshotId/derive",
		tags: ["Projects", "Instructions"],
		summary: "Start a new version from an existing one",
	})
	.input(
		z.object({
			projectId: z.string(),
			// Accepted for shape parity with the sibling procedures and
			// ignored: the handler derives the organization from the project.
			organizationId: z.string().nullable().optional(),
			baseSnapshotId: z.string(),
			publishOnReady: z.boolean().default(true),
			proposal: z.boolean().default(false),
			publishBeforeScan: z.boolean().default(false),
			/**
			 * A proposal's title and description (spec §5.1 step 6). Shape
			 * only here: the limits are `proposalNoteSchema`'s, applied by
			 * admission so a violation is `NOTE_REJECTED` naming its field.
			 */
			note: z
				.object({
					title: z.string().optional(),
					body: z.string().optional(),
				})
				.optional(),
			changes: z
				.array(
					z.discriminatedUnion("op", [
						z.object({
							op: z.literal("put"),
							path: z.string().max(4096),
							size: z.number().int().min(0),
							sha256: z.string().regex(/^[0-9a-f]{64}$/),
						}),
						z.object({
							op: z.literal("delete"),
							path: z.string().max(4096),
						}),
					]),
				)
				.min(1)
				.max(MAX_CHANGES),
		}),
	)
	.handler(async ({ input, context }) => {
		// Payload refusals before any permission is resolved, so a caller is
		// told the combination is invalid rather than that it lacks a grant.
		if (
			input.publishBeforeScan &&
			(input.proposal || !input.publishOnReady)
		) {
			throw new ORPCError("BAD_REQUEST", {
				message: input.proposal
					? "A proposal cannot be published before its secret scan; it publishes only when it is approved."
					: "Publishing before the secret scan also requires publishing when the change passes its checks.",
			});
		}
		await assertInstructionDeriveAccess({
			projectId: input.projectId,
			userId: context.user.id,
			proposal: input.proposal,
		});
		if (input.publishBeforeScan) {
			// On top of the direct derive's CREATE, answered as `publish`
			// answers it. The workflow re-checks it before the version moves.
			await assertProjectPermission(
				input.projectId,
				context.user.id,
				Permissions.INSTRUCTION_UPDATE,
				{ user: context.user, session: context.session },
			);
		}
		const organizationId = await requireHostingOrganizationId(
			input.projectId,
			context.user.id,
		);

		// Spec §6.12: one source of truth per project. A repository-backed
		// project's instructions are changed in git and refreshed by sync, so
		// a direct save there would fork Fabric away from the repository; a
		// proposal is admitted as a pull request into it instead (Fizzy
		// #2563 spec §5.1), which is the one change git can receive from here.
		const admission = await admitInstructionProposal({
			projectId: input.projectId,
			organizationId,
			userId: context.user.id,
			mode: input.proposal ? "proposal" : "direct",
			note: input.note,
			proposerName: context.user.name,
			fileCount: input.changes.length,
		});

		const base = await getInstructionSnapshot(
			input.baseSnapshotId,
			input.projectId,
			organizationId,
		);
		if (!base) {
			throw new ORPCError("NOT_FOUND", {
				message: "That version is not available to edit",
			});
		}

		// Non-fast-forward semantics (spec §6.12). An editor who opened the
		// tab on version 7 and saves while a teammate has published version 8
		// would otherwise publish a version 9 built from 7 — silently
		// reverting everything 8 changed. Only enforced when this save
		// intends to publish: "Save as a new version" is explicitly not a
		// claim on the pointer.
		//
		// The check is exact-id, and stays right for a ROLLBACK too: after a
		// rollback from v9 to v7 an editor still based on v9 is refused,
		// because v9 is no longer what the project publishes. The message is
		// therefore direction-neutral — the replacement is not necessarily
		// newer, and History's rollback makes "someone published a newer
		// version" a plain falsehood.
		if (input.publishOnReady || input.proposal) {
			const published = await getPublishedInstructionSnapshot(
				input.projectId,
			);
			if (published?.id !== base.id) {
				throw new ORPCError("CONFLICT", {
					message:
						"The published version changed while you were editing. Reload the tab and make the change again.",
					data: { reason: "BASE_NOT_PUBLISHED" },
				});
			}
		}

		// The base's OWN rules, not the project's live ones: the inherited
		// files were admitted under these, `settingsFrozen` is copied from the
		// base verbatim, and the gate checks the stored `.fabricignore` still
		// parses to exactly them. Re-resolving here would let a new file in
		// that the snapshot's own frozen rules exclude.
		const { changes, putCount, deleteCount } = validateInstructionChanges({
			projectId: input.projectId,
			changes: input.changes,
			settingsFrozen: base.settingsFrozen,
		});

		const created = await createDerivedInstructionSnapshot({
			projectId: input.projectId,
			organizationId,
			userId: context.user.id,
			baseSnapshotId: base.id,
			publishOnReady: input.proposal ? false : input.publishOnReady,
			proposal: input.proposal,
			...(input.publishBeforeScan ? { publishBeforeScan: true } : {}),
			changes,
			limits: {
				maxFiles: SNAPSHOT_LIMITS.maxFiles,
				maxTotalBytes: SNAPSHOT_LIMITS.maxTotalBytes,
			},
			baseKeyPrefix: snapshotPrefix(input.projectId, base.id),
			note: admission.note,
			// A REPOSITORY proposal's `upload_started` row is written INSIDE
			// the create transaction, which alone knows the id and version it
			// allocates (plan Decision 11); the outer audit below is skipped.
			...(admission.destination === "REPOSITORY"
				? {
						destination: repositoryDestination(
							admission,
							uploadStartedAuditTemplate(context, {
								organizationId,
								projectId: input.projectId,
								baseSnapshotId: base.id,
								baseVersion: base.version,
								putCount,
								deleteCount,
							}),
						),
					}
				: {}),
		}).catch(versionContentionAsConflict);
		if (!created.ok) {
			// The tab REFUSES an identical pending proposal rather than
			// resuming it (Fizzy #2605).
			//
			// The inline entry point can resume one, because it is holding
			// the bytes and finishes the upload in the same call. This flow
			// is three round trips and the BROWSER owns the middle one, so
			// handing this request the other snapshot's staged file ids would
			// point one tab's `createUploadUrls` at a snapshot another tab
			// created and may still be uploading into. There is nothing to
			// recover here anyway: the proposal is in the proposer's own
			// list, where it can be reviewed or cancelled.
			//
			// Not routed through `derivedSnapshotRefusal`: this is the only
			// caller that refuses it, the message names the existing version,
			// and the payload carries the row so the tab can link to it.
			if (created.reason === "duplicate_proposal") {
				throw new ORPCError("CONFLICT", {
					message: `You already have an identical pending proposal (version ${created.existing.version}). Review or cancel it before proposing it again.`,
					data: {
						reason: "PROPOSAL_DUPLICATE",
						snapshotId: created.existing.id,
						version: created.existing.version,
					},
				});
			}
			throw derivedSnapshotRefusal(created.reason, created.detail);
		}

		if (admission.destination === "REPOSITORY") {
			// After commit (spec §5.1 step 9), and never for a row admitted
			// BLOCKED: nothing is pushed for one. A failed start is logged,
			// not thrown; the sweeper restarts a queued row with no workflow.
			if (!admission.blocked) {
				await startAdmittedProposalPullRequest({
					snapshotId: created.id,
					projectId: input.projectId,
					organizationId,
					operationId: admission.operationId,
				});
			}
			return {
				...derivedResult(created, base.version, input.proposal),
				pullRequest: {
					operationId: admission.operationId,
					state: admission.blocked
						? ("BLOCKED" as const)
						: ("QUEUED" as const),
					url: null,
					externalId: null,
					failure: admission.blocked ?? null,
					lastCheckedAt: null,
				},
			};
		}

		// The same action an upload records — this IS an upload, of a smaller
		// set of files — with the provenance and the shape of the change in
		// metadata. Counts and the base id only: a path is user content and
		// has no business in the audit log.
		recordAuditFromRequest(context, {
			action: "project.instructions.upload_started",
			category: "project",
			organizationId,
			projectId: input.projectId,
			resource: {
				type: "project_instruction_snapshot",
				id: created.id,
				name: `v${created.version}`,
			},
			metadata: {
				mode: input.proposal ? "proposal" : "derived",
				baseSnapshotId: base.id,
				baseVersion: base.version,
				putCount,
				deleteCount,
				inheritedCount: created.inheritedCount,
				keptCount: created.fileCount,
				...(input.publishBeforeScan ? { publishBeforeScan: true } : {}),
			},
		});

		return {
			...derivedResult(created, base.version, input.proposal),
			pullRequest: null,
		};
	});

/** The response both destinations share. */
function derivedResult(
	row: {
		id: string;
		version: number;
		fileCount: number;
		inheritedCount: number;
		staged: ReadonlyArray<{ id: string; path: string }>;
	},
	baseVersion: number,
	proposal: boolean,
) {
	return {
		snapshotId: row.id,
		version: row.version,
		baseVersion,
		fileCount: row.fileCount,
		inheritedCount: row.inheritedCount,
		proposalStatus: proposal ? ("PENDING" as const) : null,
		// Exactly the rows the client has to PUT. It must not ask
		// `listFiles` instead: that returns the inherited rows too, and
		// `createUploadUrls` refuses every one of them.
		staged: row.staged.map((f) => ({ fileId: f.id, path: f.path })),
	};
}
