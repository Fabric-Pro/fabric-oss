import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	listCleanups: vi.fn(),
	drain: vi.fn(),
	purgeBridge: vi.fn(),
	cleanupProvider: vi.fn(),
	log: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	listPendingVectorCleanupsForProject: (...args: unknown[]) =>
		mocks.listCleanups(...args),
}));

vi.mock("../delete-synced-context", () => ({
	drainSyncedContextCleanupOnce: (...args: unknown[]) => mocks.drain(...args),
}));

vi.mock("../parlume-bridge-purge", () => ({
	requestParlumeBridgePurge: (...args: unknown[]) =>
		mocks.purgeBridge(...args),
}));

vi.mock("../parlume-finalization", () => ({
	cleanupParlumeProviderData: (...args: unknown[]) =>
		mocks.cleanupProvider(...args),
}));

vi.mock("../parlume-log", () => ({
	parlumeLog: (...args: unknown[]) => mocks.log(...args),
}));

import { purgeParlumeSessionCopies } from "../parlume-session-deletion";

const session = {
	id: "session-1",
	projectId: "project-1",
	organizationId: "org-1",
	userId: "inviter-1",
	transcriptContextId: "context-1",
};
const transcriptCleanup = {
	id: "cleanup-1",
	projectId: "project-1",
	contextIds: ["context-1"],
	userId: null,
	organizationId: "org-1",
};
const otherCleanup = {
	id: "cleanup-2",
	projectId: "project-1",
	contextIds: ["context-9"],
	userId: null,
	organizationId: "org-1",
};

beforeEach(() => {
	vi.resetAllMocks();
	mocks.purgeBridge.mockResolvedValue(true);
	mocks.cleanupProvider.mockResolvedValue(undefined);
	mocks.listCleanups.mockResolvedValue([transcriptCleanup, otherCleanup]);
	mocks.drain.mockResolvedValue(true);
});

describe("purgeParlumeSessionCopies", () => {
	it("purges the bridge, deletes the provider's bot data and drains the transcript's vectors", async () => {
		await expect(purgeParlumeSessionCopies(session)).resolves.toEqual([]);

		expect(mocks.purgeBridge).toHaveBeenCalledWith("session-1", "deleted");
		expect(mocks.cleanupProvider).toHaveBeenCalledWith("session-1");
		expect(mocks.listCleanups).toHaveBeenCalledWith({
			projectId: "project-1",
			tenant: { userId: "inviter-1", organizationId: "org-1" },
		});
		// Only the transcript's records, an earlier delete's included.
		expect(mocks.drain).toHaveBeenCalledExactlyOnceWith(transcriptCleanup);
	});

	it("names each copy it could not confirm removed, and still tries the others", async () => {
		mocks.purgeBridge.mockResolvedValue(false);
		mocks.cleanupProvider.mockRejectedValue(new Error("provider 503"));
		mocks.drain.mockResolvedValue(false);

		await expect(purgeParlumeSessionCopies(session)).resolves.toEqual([
			"bridge",
			"meeting_bot",
			"search_index",
		]);
		expect(mocks.log).toHaveBeenCalledWith(
			"warn",
			"session.provider_delete_failed",
			{ sessionId: "session-1", error: "provider 503" },
		);
	});

	it("counts the vectors as not removed when reading their cleanup queue throws, and still purges the rest", async () => {
		mocks.listCleanups.mockRejectedValue(new Error("connection reset"));

		await expect(purgeParlumeSessionCopies(session)).resolves.toEqual([
			"search_index",
		]);
		expect(mocks.purgeBridge).toHaveBeenCalledWith("session-1", "deleted");
		expect(mocks.cleanupProvider).toHaveBeenCalledWith("session-1");
		expect(mocks.log).toHaveBeenCalledWith(
			"warn",
			"session.vector_drain_failed",
			{ contextId: "context-1", error: "connection reset" },
		);
	});

	it("has no vectors to drain for a session without a transcript", async () => {
		await expect(
			purgeParlumeSessionCopies({
				...session,
				transcriptContextId: null,
			}),
		).resolves.toEqual([]);
		expect(mocks.listCleanups).not.toHaveBeenCalled();
	});
});
