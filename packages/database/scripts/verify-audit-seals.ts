/**
 * Audit-log seal-chain verification.
 *
 * Re-derives every seal in `audit_log_seal` from the current `audit_log`
 * contents and checks the chain, the covered content, the seal headers, and the
 * HMAC signatures. This is the on-demand tool an auditor (or an operator, or
 * CI) runs to PROVE the audit trail has not been tampered with since it was
 * sealed.
 *
 * Exit contract:
 *   0 — the whole chain verifies (at least one seal, every seal valid), or no
 *       seals exist while sealing is not expected (warn only);
 *   1 — verification fails (broken chain, tampered content, forged seal, or no
 *       signing key configured), or no seals exist while sealing IS expected.
 *       "Expected" means `FABRIC_AUDIT_LOG_SEALING_ENABLED === "true"` — the
 *       exact gate that registers the hourly `audit-log-seal` schedule (see
 *       `packages/temporal/src/schedules.ts`) — so a silent absence of seals
 *       can never pass an auditor/CI probe once sealing has been opted into;
 *   2 — an unexpected error prevented verification from completing.
 *
 * Run with:
 *   pnpm --filter @repo/database verify:audit-seals            # local
 *   pnpm --filter @repo/database verify:audit-seals:staging    # staging
 *   pnpm --filter @repo/database verify:audit-seals:prod       # production
 *
 * Requires the same signing key material the sealing job used:
 * `AUDIT_LOG_SIGNING_KEY` (preferred) or `BETTER_AUTH_SECRET`.
 */

import { isDirectRun } from "../prisma/lib/is-direct-run";
import {
	type VerifyReport,
	verifyAllAuditSeals,
} from "../prisma/queries/audit-log-seal-store";

/**
 * Is audit-log sealing expected in this environment?
 *
 * The exact opt-in gate the Temporal worker uses to register the hourly
 * `audit-log-seal` schedule (`packages/temporal/src/schedules.ts`): only the
 * literal `"true"` counts — unset, `"false"`, `"1"`, `"TRUE"`, etc. all mean
 * sealing was never opted into. No shared constant exists for the env var
 * name, so this mirrors the schedule's inline check verbatim.
 */
export function isAuditLogSealingExpected(
	env: Record<string, string | undefined> = process.env,
): boolean {
	return env.FABRIC_AUDIT_LOG_SEALING_ENABLED === "true";
}

export type AuditSealVerificationOutcome =
	| "pass"
	| "no-seals-not-expected"
	| "no-seals-expected"
	| "fail";

export interface AuditSealVerificationDecision {
	exitCode: 0 | 1;
	outcome: AuditSealVerificationOutcome;
}

/**
 * Map a verification report to the process exit decision.
 *
 * Pure (no I/O, no `process.exit`) so the exit contract is unit-testable
 * without a database. Zero seals is checked first, matching the report
 * `verifyAllAuditSeals` returns for an empty chain (`ok: true` over nothing):
 * absence of seals only passes when sealing was never expected.
 */
export function decideAuditSealVerification(
	report: Pick<VerifyReport, "ok" | "totalSeals">,
	sealingExpected: boolean,
): AuditSealVerificationDecision {
	if (report.totalSeals === 0) {
		return sealingExpected
			? { exitCode: 1, outcome: "no-seals-expected" }
			: { exitCode: 0, outcome: "no-seals-not-expected" };
	}
	return report.ok
		? { exitCode: 0, outcome: "pass" }
		: { exitCode: 1, outcome: "fail" };
}

async function main(): Promise<void> {
	console.log("[verify-audit-seals] Verifying audit_log seal chain...\n");

	const report = await verifyAllAuditSeals();

	console.log(`  seals checked : ${report.totalSeals}`);
	console.log(`  rows covered  : ${report.rowsCovered}`);
	console.log(
		`  coverage      : ${report.coverageStart ?? "—"} → ${report.coverageEnd ?? "—"}`,
	);

	const decision = decideAuditSealVerification(
		report,
		isAuditLogSealingExpected(),
	);

	if (decision.outcome === "no-seals-expected") {
		console.error(
			"\n✗ FAIL — No seals found, but sealing is expected " +
				"(FABRIC_AUDIT_LOG_SEALING_ENABLED=true). The hourly " +
				"`audit-log-seal` schedule should have sealed the audit_log by now;\n" +
				"  zero seals means sealing never ran or its output is missing — " +
				"there is no tamper-evident trail to verify. Investigate before\n" +
				"  relying on the audit trail.",
		);
		process.exit(decision.exitCode);
	}

	if (decision.outcome === "no-seals-not-expected") {
		console.log(
			"\n⚠ No seals found. Sealing is opt-in: set FABRIC_AUDIT_LOG_SEALING_ENABLED=true\n" +
				"  and let the hourly `audit-log-seal` schedule run at least once.",
		);
		// Sealing was never opted into, so nothing to verify is not a failure.
		process.exit(decision.exitCode);
	}

	if (decision.outcome === "pass") {
		console.log(
			`\n✓ PASS — the seal chain is intact. All ${report.totalSeals} seals verify against the current audit_log.`,
		);
		process.exit(decision.exitCode);
	}

	console.error(
		`\n✗ FAIL — verification failed at seal #${report.failedSequence}: ${report.reason}` +
			(report.detail ? `\n  ${report.detail}` : ""),
	);
	console.error(
		"\n  This means the audit_log or the seal chain was altered after sealing,\n" +
			"  the signing key does not match, or a seal is missing. Investigate before\n" +
			"  relying on the audit trail.",
	);
	process.exit(decision.exitCode);
}

if (isDirectRun(import.meta.url)) {
	main().catch((err) => {
		console.error("[verify-audit-seals] Unexpected error:", err);
		process.exit(2);
	});
}
