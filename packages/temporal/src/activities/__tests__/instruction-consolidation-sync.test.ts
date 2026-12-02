/**
 * `syncConsolidationCopyActivity` (specs/2026-12-01-copy-ai-files): syncs only
 * a COPY run, records the outcome on the run, and leaves a failure for the
 * workflow to record. The copy itself carries its mode into the commit.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
	getInstructionConsolidation: vi.fn(),
	updateInstructionConsolidation: vi.fn(),
	finishInstructionConsolidationSync: vi.fn(),
	runConsolidationSync: vi.fn(),
	runConsolidationCopy: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	getInstructionConsolidation: m.getInstructionConsolidation,
	updateInstructionConsolidation: m.updateInstructionConsolidation,
	finishInstructionConsolidationSync: m.finishInstructionConsolidationSync,
	getProjectRepoIntegration: vi.fn(),
	upsertInstructionRepositorySync: vi.fn(),
	InstructionMigrationOpenError: class extends Error {},
}));
vi.mock("@repo/logs", () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));
vi.mock("@temporalio/activity", () => ({
	ApplicationFailure: {
		nonRetryable: (message: string, type: string) =>
			Object.assign(new Error(message), { type }),
		retryable: (message: string) => new Error(message),
	},
	Context: {
		current: () => ({
			cancellationSignal: new AbortController().signal,
			info: { attempt: 1 },
		}),
	},
}));
vi.mock("../lib/instruction-consolidation-git", () => ({
	ConsolidationStepError: class extends Error {},
	runConsolidationCleanup: vi.fn(),
	runConsolidationCopy: m.runConsolidationCopy,
	runConsolidationSync: m.runConsolidationSync,
}));

import {
	copyConsolidationFilesActivity,
	failConsolidationSyncActivity,
	syncConsolidationCopyActivity,
} from "../instruction-consolidation";

const INPUT = {
	consolidationId: "run-1",
	projectId: "proj-1",
	organizationId: "org-1",
	userId: "user-1",
	syncNumber: 3,
	author: { name: "Example", email: "dev@example.com" },
	committer: { name: "Example", email: "dev@example.com" },
	date: "2026-12-01T10:00:00Z",
};

function run(over: Record<string, unknown> = {}) {
	return {
		id: "run-1",
		mode: "COPY",
		sourceIntegrationId: "int-code",
		targetIntegrationId: "int-target",
		targetRepositoryUrl: "https://github.com/example-org/example-app-ai",
		files: [{ from: "CLAUDE.md", to: "CLAUDE.md" }],
		...over,
	};
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("syncConsolidationCopyActivity", () => {
	it("syncs a copy's recorded files and records the outcome", async () => {
		m.getInstructionConsolidation.mockResolvedValue(run());
		m.runConsolidationSync.mockResolvedValue({
			sourceCommitSha: "a".repeat(40),
			syncedCommitSha: "b".repeat(40),
			changed: 2,
			deleted: 1,
		});
		await expect(syncConsolidationCopyActivity(INPUT)).resolves.toEqual({
			syncedCommitSha: "b".repeat(40),
			changed: 2,
			deleted: 1,
		});
		expect(m.runConsolidationSync).toHaveBeenCalledWith(
			expect.objectContaining({
				sourceIntegrationId: "int-code",
				targetIntegrationId: "int-target",
				files: [{ from: "CLAUDE.md", to: "CLAUDE.md" }],
				date: INPUT.date,
			}),
		);
		expect(m.finishInstructionConsolidationSync).toHaveBeenCalledWith(
			"run-1",
			"proj-1",
			expect.objectContaining({
				status: "COMPLETED",
				sourceSha: "a".repeat(40),
				commitSha: "b".repeat(40),
				changed: 2,
				deleted: 1,
			}),
		);
	});

	it("refuses a move and syncs nothing", async () => {
		m.getInstructionConsolidation.mockResolvedValue(run({ mode: "MOVE" }));
		await expect(
			syncConsolidationCopyActivity(INPUT),
		).rejects.toMatchObject({
			type: "NOT_A_COPY",
		});
		expect(m.runConsolidationSync).not.toHaveBeenCalled();
		expect(m.finishInstructionConsolidationSync).not.toHaveBeenCalled();
	});

	it("records a failure with the workflow's message", async () => {
		await failConsolidationSyncActivity({
			consolidationId: "run-1",
			projectId: "proj-1",
			error: "The sync stopped.",
		});
		expect(m.finishInstructionConsolidationSync).toHaveBeenCalledWith(
			"run-1",
			"proj-1",
			{ status: "FAILED", error: "The sync stopped." },
		);
	});
});

describe("copyConsolidationFilesActivity", () => {
	it("passes the run's mode to the copy", async () => {
		m.getInstructionConsolidation.mockResolvedValue(run());
		m.runConsolidationCopy.mockResolvedValue({
			sourceCommitSha: "a".repeat(40),
			copiedCommitSha: "c".repeat(40),
		});
		await copyConsolidationFilesActivity(INPUT);
		expect(m.runConsolidationCopy).toHaveBeenCalledWith(
			expect.objectContaining({ mode: "COPY" }),
		);
	});
});
