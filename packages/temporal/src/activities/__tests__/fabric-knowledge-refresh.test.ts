import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import { ApplicationFailure } from "@temporalio/common";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	flag: vi.fn(),
	open: vi.fn(),
	load: vi.fn(),
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@repo/database", () => ({
	isFeatureEnabledOrDefault: mocks.flag,
	fabricKnowledgeStore: {},
}));
vi.mock("@repo/logs", () => ({ logger: mocks.logger }));
vi.mock("../lib/fabric-knowledge/sources", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("../lib/fabric-knowledge/sources")
	>()),
	openFabricKnowledge: mocks.open,
}));
vi.mock("../lib/fabric-knowledge/loader", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("../lib/fabric-knowledge/loader")
	>()),
	loadFabricKnowledge: mocks.load,
}));

import { loadFabricKnowledgeActivity } from "../fabric-knowledge-refresh";
import { FabricKnowledgeLoadError } from "../lib/fabric-knowledge/loader";

describe("loadFabricKnowledgeActivity", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.unstubAllEnvs();
		mocks.flag.mockResolvedValue(true);
		mocks.open.mockResolvedValue(Readable.from([]));
	});

	it("does nothing, and reads no source, when FABRIC_SELF_KNOWLEDGE is off", async () => {
		mocks.flag.mockResolvedValue(false);

		expect(await loadFabricKnowledgeActivity()).toEqual({
			status: "disabled",
		});
		expect(mocks.flag).toHaveBeenCalledWith("FABRIC_SELF_KNOWLEDGE");
		expect(mocks.open).not.toHaveBeenCalled();
	});

	it("reads the bundled file unless the deployment chose the release", async () => {
		mocks.load.mockResolvedValue({
			status: "unchanged",
			tag: "v1.0.0",
			commit: "c",
		});

		await loadFabricKnowledgeActivity();
		vi.stubEnv("FABRIC_KNOWLEDGE_SOURCE", "release");
		await loadFabricKnowledgeActivity();

		expect(mocks.open.mock.calls.map(([source]) => source)).toEqual([
			"bundled",
			"release",
		]);
	});

	it("alerts, without loading, when the latest release has no index", async () => {
		vi.stubEnv("FABRIC_KNOWLEDGE_SOURCE", "release");
		mocks.open.mockResolvedValue(null);

		expect(await loadFabricKnowledgeActivity()).toEqual({
			status: "unavailable",
			source: "release",
		});
		expect(mocks.load).not.toHaveBeenCalled();
		expect(mocks.logger.error).toHaveBeenCalledTimes(1);
		expect(mocks.logger.error).toHaveBeenCalledWith(
			"[fabric-knowledge] refresh failed",
			expect.objectContaining({ source: "release", tag: null }),
		);
	});

	it("reports an image without a bundled index, without an error", async () => {
		mocks.open.mockResolvedValue(null);

		expect(await loadFabricKnowledgeActivity()).toEqual({
			status: "unavailable",
			source: "bundled",
		});
		expect(mocks.load).not.toHaveBeenCalled();
		expect(mocks.logger.error).not.toHaveBeenCalled();
	});

	it("fails an unusable file as non-retryable, after one matchable error line", async () => {
		const realLoader = await vi.importActual<
			typeof import("../lib/fabric-knowledge/loader")
		>("../lib/fabric-knowledge/loader");
		mocks.load.mockImplementation(realLoader.loadFabricKnowledge);
		mocks.open.mockResolvedValue(
			Readable.from([
				gzipSync(
					`${JSON.stringify({ type: "manifest", schemaVersion: 1, repository: "example-org/fabric-oss", tag: "v2.0.0", commit: "c", chunkCount: 1 })}\n`,
				),
			]),
		);

		const error = await loadFabricKnowledgeActivity().catch(
			(caught: unknown) => caught,
		);

		expect(error).toBeInstanceOf(ApplicationFailure);
		expect(error).toMatchObject({
			nonRetryable: true,
			type: "FabricKnowledgeInvalidFile",
			message: "the manifest is invalid: repository",
		});
		expect(mocks.logger.error).toHaveBeenCalledOnce();
		expect(mocks.logger.error).toHaveBeenCalledWith(
			"[fabric-knowledge] refresh failed",
			{
				source: "bundled",
				tag: null,
				reason: "the manifest is invalid: repository",
			},
		);
	});

	it("rethrows a database error as it is, so it retries", async () => {
		const failure = new FabricKnowledgeLoadError(
			"v2.0.0",
			new Error("connection terminated"),
		);
		mocks.load.mockRejectedValue(failure);

		await expect(loadFabricKnowledgeActivity()).rejects.toBe(failure);
		expect(failure.retryable).toBe(true);
		expect(mocks.logger.error).toHaveBeenCalledOnce();
		expect(mocks.logger.error).toHaveBeenCalledWith(
			"[fabric-knowledge] refresh failed",
			{
				source: "bundled",
				tag: "v2.0.0",
				reason: "connection terminated",
			},
		);
	});

	it("rethrows a download failure as it is, with no tag", async () => {
		vi.stubEnv("FABRIC_KNOWLEDGE_SOURCE", "release");
		const failure = new Error("download failed: HTTP 503");
		mocks.open.mockRejectedValue(failure);

		await expect(loadFabricKnowledgeActivity()).rejects.toBe(failure);
		expect(mocks.logger.error).toHaveBeenCalledWith(
			"[fabric-knowledge] refresh failed",
			{
				source: "release",
				tag: null,
				reason: "download failed: HTTP 503",
			},
		);
	});
});
