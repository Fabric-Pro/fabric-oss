/**
 * Unit tests for the Tier-1 admin step-up client helper
 * (`../admin-step-up.ts`). The component itself (`../UserList.tsx`) has
 * its own search/pagination suite; the dropdown-driven action flows are
 * heavy to mount, so the retry contract is pinned here at the seam the
 * component actually calls.
 */
import { describe, expect, it, vi } from "vitest";
import {
	type AdminStepUpDeps,
	getAdminStepUpErrorCode,
	withAdminStepUpRetry,
} from "../admin-step-up";

type Result = { error: { code?: string; message?: string } | null };

const okResult: Result = { error: null };
const stepUpResult: Result = {
	error: { code: "STEP_UP_REQUIRED", message: "verify again" },
};
const twoFactorRequiredResult: Result = {
	error: { code: "ADMIN_TWO_FACTOR_REQUIRED", message: "enrol first" },
};

function makeDeps(overrides?: Partial<AdminStepUpDeps>): AdminStepUpDeps & {
	promptForCode: ReturnType<typeof vi.fn>;
	verifyCode: ReturnType<typeof vi.fn>;
	onTwoFactorRequired: ReturnType<typeof vi.fn>;
} {
	return {
		promptForCode: vi.fn(() => "123456"),
		verifyCode: vi.fn(async () => ({ error: null })),
		onTwoFactorRequired: vi.fn(),
		...overrides,
	};
}

describe("getAdminStepUpErrorCode", () => {
	it("reads the code from either client error shape", () => {
		expect(getAdminStepUpErrorCode({ code: "STEP_UP_REQUIRED" })).toBe(
			"STEP_UP_REQUIRED",
		);
		expect(
			getAdminStepUpErrorCode({ body: { code: "STEP_UP_REQUIRED" } }),
		).toBe("STEP_UP_REQUIRED");
		expect(getAdminStepUpErrorCode(null)).toBeUndefined();
		expect(getAdminStepUpErrorCode({ message: "no code" })).toBeUndefined();
	});
});

describe("withAdminStepUpRetry", () => {
	it("passes a success through with a single attempt (observe mode)", async () => {
		const attempt = vi.fn(async () => okResult);
		const deps = makeDeps();

		await expect(withAdminStepUpRetry(attempt, deps)).resolves.toBe(
			okResult,
		);
		expect(attempt).toHaveBeenCalledTimes(1);
		expect(deps.promptForCode).not.toHaveBeenCalled();
		expect(deps.verifyCode).not.toHaveBeenCalled();
	});

	it("passes an unrelated error through untouched", async () => {
		const failure: Result = {
			error: { code: "USER_NOT_FOUND", message: "gone" },
		};
		const attempt = vi.fn(async () => failure);
		const deps = makeDeps();

		await expect(withAdminStepUpRetry(attempt, deps)).resolves.toBe(
			failure,
		);
		expect(attempt).toHaveBeenCalledTimes(1);
		expect(deps.promptForCode).not.toHaveBeenCalled();
	});

	it("verifies the entered code and retries once on STEP_UP_REQUIRED", async () => {
		const attempt = vi
			.fn<() => Promise<Result>>()
			.mockResolvedValueOnce(stepUpResult)
			.mockResolvedValueOnce(okResult);
		const deps = makeDeps();

		await expect(withAdminStepUpRetry(attempt, deps)).resolves.toBe(
			okResult,
		);
		expect(attempt).toHaveBeenCalledTimes(2);
		expect(deps.verifyCode).toHaveBeenCalledExactlyOnceWith("123456");
		expect(deps.onTwoFactorRequired).not.toHaveBeenCalled();
	});

	it("does not verify or retry when the prompt is cancelled or empty", async () => {
		for (const entered of [null, "  "]) {
			const attempt = vi.fn(async () => stepUpResult);
			const deps = makeDeps({ promptForCode: vi.fn(() => entered) });

			await expect(withAdminStepUpRetry(attempt, deps)).resolves.toBe(
				stepUpResult,
			);
			expect(attempt).toHaveBeenCalledTimes(1);
			expect(deps.verifyCode).not.toHaveBeenCalled();
		}
	});

	it("returns the verify error without retrying when verification fails", async () => {
		const verifyError = { code: "INVALID_CODE", message: "wrong code" };
		const attempt = vi.fn(async () => stepUpResult);
		const deps = makeDeps({
			verifyCode: vi.fn(async () => ({ error: verifyError })),
		});

		const result = await withAdminStepUpRetry(attempt, deps);
		expect(result.error).toBe(verifyError);
		expect(attempt).toHaveBeenCalledTimes(1);
	});

	it("routes ADMIN_TWO_FACTOR_REQUIRED to enrolment without prompting", async () => {
		const attempt = vi.fn(async () => twoFactorRequiredResult);
		const deps = makeDeps();

		await expect(withAdminStepUpRetry(attempt, deps)).resolves.toBe(
			twoFactorRequiredResult,
		);
		expect(deps.onTwoFactorRequired).toHaveBeenCalledTimes(1);
		expect(deps.promptForCode).not.toHaveBeenCalled();
		expect(attempt).toHaveBeenCalledTimes(1);
	});
});
