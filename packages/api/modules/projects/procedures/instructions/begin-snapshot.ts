import { ORPCError } from "@orpc/client";
import {
	createInstructionSnapshot,
	getProjectInstructionSettings,
} from "@repo/database";
import {
	describePortableNameRefusal,
	excludedPathSchema,
	formatByteSize,
	formatByteSizeOver,
	MAX_EXCLUDED_PATHS,
	mergeExcludedPaths,
	type PlanRefusal,
	planSnapshotFiles,
	resolveIgnoreGlobs,
	SNAPSHOT_LIMITS,
	stagingKey,
} from "@repo/instructions";
import { z } from "zod";
import { recordAuditFromRequest } from "../../../../lib/audit";
import { projectNotFoundUnlessVisible } from "../../../../orpc/middleware/project-visibility";
import {
	assertProjectPermission,
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import { requireHostingOrganizationId } from "./hosting-organization";
import { migrationOpenError } from "./migration-freeze";
import { versionContentionAsConflict } from "./version-contention";

/** The sentence a person reads for each planner refusal. Unchanged from the inline loop it replaced. */
function describePlanRefusal(refusal: PlanRefusal): string {
	switch (refusal.code) {
		case "invalid_path":
			return `Path rejected (${refusal.reason}): ${refusal.path}`;
		case "duplicate_path":
			return `Duplicate path (same file on a case-insensitive filesystem): ${refusal.path}`;
		case "file_directory_conflict":
			return `A name cannot be both a file and a folder: ${refusal.conflictsWith} and ${refusal.path}`;
		case "non_portable_name":
			return describePortableNameRefusal(refusal.path, refusal.refusal);
		case "file_too_large":
			return `${refusal.path} is ${formatByteSizeOver(refusal.size, SNAPSHOT_LIMITS.maxFileBytes)}; each file can be at most ${formatByteSize(SNAPSHOT_LIMITS.maxFileBytes)}.`;
		case "nothing_kept":
			return "Every file was excluded; nothing to upload";
		case "too_many_files":
			return `Too many files (${refusal.count} > ${refusal.max})`;
		case "total_too_large":
			return `Upload too large (${refusal.totalBytes} bytes > ${refusal.max})`;
	}
}

/**
 * AUTHORIZATION: tenantProtectedProcedure + projectNotFoundUnlessVisible + requireProjectPermission(INSTRUCTION_CREATE).
 *
 * Registers a coding-instructions upload: validates every relative path,
 * applies the project's (or the upload's own `.fabricignore`) ignore rules
 * server-side, enforces `@repo/instructions`' `SNAPSHOT_LIMITS` caps, and
 * creates the RECEIVING snapshot with its file rows. Storage keys are
 * ALWAYS server-generated — the client never supplies one — using a
 * provisional `stagingKey(projectId, "pending", <index>)` because the real
 * snapshot id does not exist until `createInstructionSnapshot` returns.
 * `create-upload-urls.ts` rewrites each file's key to the real
 * `(projectId, snapshotId, fileId)` form before minting its signed URL.
 *
 * `publishBeforeScan` (Fizzy #2737) is the member's acknowledged choice to
 * have this upload published as soon as its integrity checks pass, with the
 * content secret scan running afterwards. It is a way of publishing, so it
 * requires `publishOnReady` and the publish permission (INSTRUCTION_UPDATE)
 * on top of INSTRUCTION_CREATE, and it is frozen onto the row: `finalize`
 * starts the workflow from the row, never from a later request.
 */
export const beginSnapshotProcedure = tenantProtectedProcedure
	.use(projectNotFoundUnlessVisible)
	.use(requireProjectPermission(Permissions.INSTRUCTION_CREATE))
	.route({
		method: "POST",
		path: "/projects/:projectId/instructions/snapshots",
		tags: ["Projects", "Instructions"],
		summary: "Begin a coding-instructions upload",
	})
	.input(
		z.object({
			projectId: z.string(),
			// Accepted for shape parity with the other project procedures and
			// ignored: the handler derives the organization from the project
			// itself (see below). It is deliberately NOT removed, so a client
			// that sends it keeps working rather than failing validation.
			organizationId: z.string().nullable().optional(),
			publishOnReady: z.boolean().default(true),
			publishBeforeScan: z.boolean().default(false),
			fabricIgnoreText: z
				.string()
				.max(64 * 1024)
				.nullable()
				.optional(),
			files: z
				.array(
					z.object({
						path: z.string().max(4096),
						size: z.number().int().min(0),
						sha256: z.string().regex(/^[0-9a-f]{64}$/),
					}),
				)
				.min(1)
				.max(SNAPSHOT_LIMITS.maxFiles * 4),
			// The number of entries the client left out under the same rules
			// and therefore never sent. Informational only: it is folded into
			// the snapshot's `excludedCount` so the published view's "N files
			// left out" still describes the whole pick, not just what reached
			// the server. Nothing is enforced from it — the server still
			// applies its own rules to everything it receives, so a client
			// that omits this field, or sends excluded paths anyway, keeps
			// working.
			clientExcludedCount: z
				.number()
				.int()
				.min(0)
				.max(1_000_000)
				.optional(),
			// The first of those entries, with the rule that left each one out,
			// so the published view can list what "N files left out" means.
			// Names only: nothing is enforced from them and the count above
			// stays the authoritative number. Optional, so a client from before
			// this field keeps working and its version shows the count alone.
			clientExcluded: z
				.array(excludedPathSchema)
				.max(MAX_EXCLUDED_PATHS)
				.optional(),
		}),
	)
	.handler(async ({ input, context }) => {
		// Checked before anything is read or written, as a payload refusal
		// first and then the extra permission, answered as `publish` answers
		// it. The acknowledgement is the member's own, so it is THEIR publish
		// permission — and the workflow re-checks it before the version moves.
		if (input.publishBeforeScan) {
			if (!input.publishOnReady) {
				throw new ORPCError("BAD_REQUEST", {
					message:
						"Publishing before the secret scan also requires publishing when the upload passes its checks.",
				});
			}
			await assertProjectPermission(
				input.projectId,
				context.user.id,
				Permissions.INSTRUCTION_UPDATE,
				{ user: context.user, session: context.session },
			);
		}
		// The organization these rows are TAGGED with is the project's own
		// hosting organization, re-derived here rather than taken from the
		// request — a REST/API-key caller could otherwise name any
		// organization and every snapshot and file row this call writes would
		// carry it. Shared with every sibling procedure; see
		// `hosting-organization.ts` for why `resolveOrganizationId` is the
		// wrong answer for a project-scoped operation.
		const organizationId = await requireHostingOrganizationId(
			input.projectId,
			context.user.id,
		);

		const settings = await getProjectInstructionSettings(
			input.projectId,
			organizationId,
		);
		// A move into the repository is open (Fizzy #2878 §9): the uploads are
		// what its pull request carries, so nothing is uploaded until it ends.
		if (settings.migration) {
			throw await migrationOpenError(settings.migration, {
				projectId: input.projectId,
				organizationId,
			});
		}
		// Spec §4: one source of truth per project. While a repository is
		// the source, an upload would publish files the repository never
		// had and nothing would reconcile them until the next sync — the
		// same refusal `derive-snapshot.ts` and `submit-change.ts` give.
		if (settings.sourceOfTruth === "REPOSITORY") {
			throw new ORPCError("PRECONDITION_FAILED", {
				message:
					"This project's coding instructions come from its repository. Change the files there and sync the project.",
			});
		}
		const resolved = resolveIgnoreGlobs({
			fabricIgnoreText: input.fabricIgnoreText ?? null,
			projectGlobs: settings.ignoreGlobs,
		});
		// Which files this upload keeps is judged by the same planner a
		// repository sync uses (`planSnapshotFiles`): path validation, then
		// ignore matching, then collisions/portability/size on the KEPT
		// paths only, so both paths judge a tree identically.
		const plan = planSnapshotFiles({
			files: input.files,
			ignore: resolved,
		});
		if (!plan.ok) {
			throw new ORPCError("BAD_REQUEST", {
				message: describePlanRefusal(plan.refusal),
			});
		}
		const excluded = plan.excluded;
		const kept = plan.kept.map((file, index) => ({
			path: file.path,
			size: file.source.size,
			sha256: file.source.sha256,
			mimeType: file.mimeType,
			isText: file.isText,
			kind: file.kind,
			storageKey: stagingKey(input.projectId, "pending", String(index)),
		}));

		const excludedCount =
			excluded.length + (input.clientExcludedCount ?? 0);

		const snapshot = await createInstructionSnapshot({
			projectId: input.projectId,
			organizationId,
			userId: context.user.id,
			source: "UPLOAD",
			settingsFrozen: {
				ignoreGlobs: resolved.globs,
				layer: resolved.layer,
				limits: SNAPSHOT_LIMITS,
			},
			publishOnReady: input.publishOnReady,
			...(input.publishBeforeScan ? { publishBeforeScan: true } : {}),
			excludedCount,
			// What this server left out comes first, then what the client
			// reported, one entry per path and no more than the cap.
			excludedPaths: mergeExcludedPaths(excluded, input.clientExcluded),
			files: kept,
		}).catch(versionContentionAsConflict);

		recordAuditFromRequest(context, {
			action: "project.instructions.upload_started",
			category: "project",
			organizationId,
			projectId: input.projectId,
			resource: {
				type: "project_instruction_snapshot",
				id: snapshot.id,
				name: `v${snapshot.version}`,
			},
			metadata: {
				keptCount: kept.length,
				excludedCount,
				// Kept apart from the total so an audit reader can tell rules
				// the server applied from a count the client reported.
				serverExcludedCount: excluded.length,
				layer: resolved.layer,
				...(input.publishBeforeScan ? { publishBeforeScan: true } : {}),
			},
		});

		return {
			snapshotId: snapshot.id,
			version: snapshot.version,
			keptCount: kept.length,
			excludedCount,
			excluded,
		};
	});
