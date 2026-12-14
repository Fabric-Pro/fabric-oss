/**
 * Unit tests for the seal-verifier exit contract (`scripts/verify-audit-seals`).
 *
 * The verifier is the on-demand tool an auditor/CI runs to prove the audit
 * trail is intact, so its exit code IS the control: sealing opted in
 * (`FABRIC_AUDIT_LOG_SEALING_ENABLED === "true"`, the same gate that registers
 * the hourly `audit-log-seal` schedule) plus zero seals must FAIL, never pass
 * silently. When sealing was never opted into, zero seals stays a warning.
 *
 * The decision is exercised through the pure helpers the script's `main` uses;
 * the DB-backed store is mocked out so importing the script touches no
 * database, and the script's direct-run guard keeps `main` from firing.
 *
 * Run with: pnpm --filter @repo/database test __tests__/verify-audit-seals.test.ts
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../prisma/queries/audit-log-seal-store", () => ({
	verifyAllAuditSeals: vi.fn(),
}));

import {
	decideAuditSealVerification,
	isAuditLogSealingExpected,
} from "../scripts/verify-audit-seals";

let savedSealingEnabled: string | undefined;

beforeEach(() => {
	savedSealingEnabled = process.env.FABRIC_AUDIT_LOG_SEALING_ENABLED;
	delete process.env.FABRIC_AUDIT_LOG_SEALING_ENABLED;
});

afterEach(() => {
	if (savedSealingEnabled === undefined) {
		delete process.env.FABRIC_AUDIT_LOG_SEALING_ENABLED;
	} else {
		process.env.FABRIC_AUDIT_LOG_SEALING_ENABLED = savedSealingEnabled;
	}
});

describe("isAuditLogSealingExpected", () => {
	it('is true only for the literal "true" (the schedule opt-in gate)', () => {
		expect(
			isAuditLogSealingExpected({
				FABRIC_AUDIT_LOG_SEALING_ENABLED: "true",
			}),
		).toBe(true);
	});

	it("is false for every other value, including unset", () => {
		for (const value of [undefined, "false", "1", "TRUE", "yes", ""]) {
			expect(
				isAuditLogSealingExpected({
					FABRIC_AUDIT_LOG_SEALING_ENABLED: value,
				}),
			).toBe(false);
		}
		expect(isAuditLogSealingExpected({})).toBe(false);
	});

	it("reads process.env by default", () => {
		expect(isAuditLogSealingExpected()).toBe(false);
		process.env.FABRIC_AUDIT_LOG_SEALING_ENABLED = "true";
		expect(isAuditLogSealingExpected()).toBe(true);
	});
});

describe("decideAuditSealVerification — exit contract", () => {
	it("FAILS (exit 1) when no seals exist but sealing is expected", () => {
		// verifyAllAuditSeals reports ok:true over an empty chain, so the
		// zero-seals arm — not the ok flag — must drive the failure.
		expect(
			decideAuditSealVerification({ ok: true, totalSeals: 0 }, true),
		).toEqual({ exitCode: 1, outcome: "no-seals-expected" });
	});

	it("passes (exit 0, warn only) when no seals exist and sealing is not expected", () => {
		expect(
			decideAuditSealVerification({ ok: true, totalSeals: 0 }, false),
		).toEqual({ exitCode: 0, outcome: "no-seals-not-expected" });
	});

	it("passes (exit 0) for a healthy chain, whether or not sealing is expected", () => {
		for (const sealingExpected of [true, false]) {
			expect(
				decideAuditSealVerification(
					{ ok: true, totalSeals: 3 },
					sealingExpected,
				),
			).toEqual({ exitCode: 0, outcome: "pass" });
		}
	});

	it("FAILS (exit 1) for a broken chain, whether or not sealing is expected", () => {
		for (const sealingExpected of [true, false]) {
			expect(
				decideAuditSealVerification(
					{ ok: false, totalSeals: 3 },
					sealingExpected,
				),
			).toEqual({ exitCode: 1, outcome: "fail" });
		}
	});

	it("composes env gate + report into the fail-closed empty-chain verdict", () => {
		// The exact wiring main() uses: env opt-in decides whether an empty
		// chain is a silent pass or a failure.
		process.env.FABRIC_AUDIT_LOG_SEALING_ENABLED = "true";
		expect(
			decideAuditSealVerification(
				{ ok: true, totalSeals: 0 },
				isAuditLogSealingExpected(),
			).exitCode,
		).toBe(1);

		delete process.env.FABRIC_AUDIT_LOG_SEALING_ENABLED;
		expect(
			decideAuditSealVerification(
				{ ok: true, totalSeals: 0 },
				isAuditLogSealingExpected(),
			).exitCode,
		).toBe(0);
	});
});
