/**
 * Moving or copying a code repository's AI files into a separate
 * instructions repository (specs/2026-10-21-ai-artifacts-hub §5.2, P4;
 * copy and its one-way sync: specs/2026-12-01-copy-ai-files). One row per run;
 * the newest row is the project's current state. USER_OWNED and
 * project-scoped: writes copy the parent project's tenancy, reads filter by
 * projectId, and callers resolve project access before calling in.
 */

import {
	db,
	type InstructionConsolidation,
	type InstructionConsolidationMode,
	type InstructionConsolidationStatus,
	type Prisma,
} from "../client";

export type InstructionConsolidationStep =
	| "CREATED"
	| "COPYING"
	| "CONFIGURING"
	| "CLEANUP"
	| "DONE";

/** One confirmed file: `to` null removes an identical duplicate only. */
export type InstructionConsolidationFile = {
	from: string;
	to: string | null;
	transform?: "scope-header";
};

export async function createInstructionConsolidation(input: {
	projectId: string;
	userId: string;
	organizationId: string | null;
	sourceIntegrationId: string;
	targetIntegrationId: string;
	targetRepositoryUrl: string;
	files: InstructionConsolidationFile[];
	/** Plan files the person kept in the code repository. */
	keptPaths?: string[];
	/** MOVE (the default) removes the files from the code repository; COPY never touches it. */
	mode?: InstructionConsolidationMode;
}): Promise<InstructionConsolidation> {
	return db.instructionConsolidation.create({
		data: {
			projectId: input.projectId,
			userId: input.userId,
			organizationId: input.organizationId,
			sourceIntegrationId: input.sourceIntegrationId,
			targetIntegrationId: input.targetIntegrationId,
			targetRepositoryUrl: input.targetRepositoryUrl,
			files: input.files as unknown as Prisma.InputJsonArray,
			fileCount: input.files.length,
			keptPaths: input.keptPaths ?? [],
			mode: input.mode ?? "MOVE",
		},
	});
}

export async function getInstructionConsolidation(
	id: string,
	projectId: string,
): Promise<InstructionConsolidation | null> {
	return db.instructionConsolidation.findFirst({ where: { id, projectId } });
}

export async function getLatestInstructionConsolidation(
	projectId: string,
): Promise<InstructionConsolidation | null> {
	return db.instructionConsolidation.findFirst({
		where: { projectId },
		orderBy: { createdAt: "desc" },
	});
}

/**
 * Every path a person kept in the code repository on an earlier move of this
 * project, so the next review does not offer it for moving again.
 */
export async function getKeptInstructionConsolidationPaths(
	projectId: string,
): Promise<string[]> {
	const rows = await db.instructionConsolidation.findMany({
		where: { projectId },
		select: { keptPaths: true },
	});
	return [...new Set(rows.flatMap((row) => row.keptPaths))].sort();
}

/** A run still in progress blocks a second one for the same project. */
export async function getRunningInstructionConsolidation(
	projectId: string,
): Promise<InstructionConsolidation | null> {
	return db.instructionConsolidation.findFirst({
		where: { projectId, status: "RUNNING" },
		orderBy: { createdAt: "desc" },
	});
}

export async function updateInstructionConsolidation(
	id: string,
	projectId: string,
	data: {
		status?: InstructionConsolidationStatus;
		step?: InstructionConsolidationStep;
		sourceCommitSha?: string;
		copiedCommitSha?: string;
		cleanupPullRequestUrl?: string;
		cleanupPullRequestId?: string;
		cleanupHeadSha?: string;
		error?: string | null;
	},
): Promise<void> {
	await db.instructionConsolidation.updateMany({
		where: { id, projectId },
		data,
	});
}

/** Records the cleanup pull request as merged, once: a later sighting keeps the first time. */
export async function markInstructionConsolidationCleanupMerged(
	id: string,
	projectId: string,
	mergedAt: Date,
): Promise<void> {
	await db.instructionConsolidation.updateMany({
		where: { id, projectId, cleanupMergedAt: null },
		data: { cleanupMergedAt: mergedAt },
	});
}

/**
 * Claims the next one-way sync of a completed COPY run: one sync at a time.
 * Returns the sync's number (it names the sync's workflow), or null when the
 * run is not a completed copy or a sync is already running.
 */
export async function claimInstructionConsolidationSync(
	id: string,
	projectId: string,
): Promise<number | null> {
	const claimed = await db.instructionConsolidation.updateMany({
		where: {
			id,
			projectId,
			mode: "COPY",
			status: "COMPLETED",
			OR: [{ syncStatus: null }, { syncStatus: { not: "RUNNING" } }],
		},
		data: {
			syncStatus: "RUNNING",
			syncCount: { increment: 1 },
			syncError: null,
		},
	});
	if (claimed.count === 0) {
		return null;
	}
	// No other claim can land while this one holds RUNNING.
	const row = await db.instructionConsolidation.findFirst({
		where: { id, projectId },
		select: { syncCount: true },
	});
	return row?.syncCount ?? null;
}

/** Releases a claimed sync whose workflow could not be started. */
export async function releaseInstructionConsolidationSync(
	id: string,
	projectId: string,
	error: string,
): Promise<void> {
	await db.instructionConsolidation.updateMany({
		where: { id, projectId, syncStatus: "RUNNING" },
		data: { syncStatus: "FAILED", syncError: error },
	});
}

/** Records how the running sync ended. */
export async function finishInstructionConsolidationSync(
	id: string,
	projectId: string,
	result:
		| {
				status: "COMPLETED";
				sourceSha: string;
				commitSha: string | null;
				changed: number;
				deleted: number;
				at: Date;
		  }
		| { status: "FAILED"; error: string },
): Promise<void> {
	await db.instructionConsolidation.updateMany({
		where: { id, projectId, syncStatus: "RUNNING" },
		data:
			result.status === "COMPLETED"
				? {
						syncStatus: "COMPLETED",
						syncError: null,
						lastSyncedSourceSha: result.sourceSha,
						lastSyncedCommitSha: result.commitSha,
						lastSyncChanged: result.changed,
						lastSyncDeleted: result.deleted,
						lastSyncedAt: result.at,
					}
				: { syncStatus: "FAILED", syncError: result.error },
	});
}
