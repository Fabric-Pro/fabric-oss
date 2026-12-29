import {
	CreateBucketCommand,
	HeadBucketCommand,
	S3Client,
} from "@aws-sdk/client-s3";
import { __resetBreakersForTests } from "@repo/observability/breakers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@repo/logs", () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}));

import { ensureBuckets } from "../index";

describe("ensureBuckets", () => {
	beforeEach(() => {
		vi.stubEnv("S3_ENDPOINT", "http://localhost:9000");
		vi.stubEnv("S3_ACCESS_KEY_ID", "test");
		vi.stubEnv("S3_SECRET_ACCESS_KEY", "test");
	});

	afterEach(() => {
		__resetBreakersForTests();
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	it("creates every bucket on a fresh install without tripping the shared breaker", async () => {
		const buckets = Array.from({ length: 7 }, (_, i) => `documents-${i}`);
		const send = vi.spyOn(S3Client.prototype, "send");
		for (let i = 0; i < buckets.length; i++) {
			send.mockRejectedValueOnce({
				name: "UnknownError",
				$metadata: { httpStatusCode: 404 },
			} as never);
		}
		send.mockResolvedValue({} as never);
		await ensureBuckets(buckets);
		expect(
			send.mock.calls.filter(
				([command]) => command instanceof CreateBucketCommand,
			),
		).toHaveLength(buckets.length);
	});
	it.each([403, 503])(
		"does not attempt to create a bucket on HTTP %i",
		async (status) => {
			const send = vi
				.spyOn(S3Client.prototype, "send")
				.mockRejectedValueOnce({
					name: "UnknownError",
					$metadata: { httpStatusCode: status },
				} as never);
			await ensureBuckets(["documents"]);
			expect(send).toHaveBeenCalledExactlyOnceWith(
				expect.any(HeadBucketCommand),
			);
		},
	);
	it("starts every bucket check before the first pending check resolves", async () => {
		// Arrange
		let resolveFirstCheck: (() => void) | undefined;
		const firstCheck = new Promise<void>((resolve) => {
			resolveFirstCheck = resolve;
		});
		const sendSpy = vi
			.spyOn(S3Client.prototype, "send")
			.mockImplementationOnce(() => firstCheck as never)
			.mockResolvedValue({} as never);

		// Act
		const bucketCheck = ensureBuckets(["avatars", "chat-documents"]);

		// Assert
		expect(sendSpy).toHaveBeenCalledTimes(2);
		expect(sendSpy.mock.calls).toEqual([
			[expect.any(HeadBucketCommand)],
			[expect.any(HeadBucketCommand)],
		]);

		if (!resolveFirstCheck) {
			throw new Error("The first S3 check was not started");
		}
		resolveFirstCheck();
		await bucketCheck;
	});
});
