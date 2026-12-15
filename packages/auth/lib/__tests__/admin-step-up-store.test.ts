/**
 * Query-shape tests for the PEEK half of `createPrismaStepUpGrantStore()`
 * (../two-factor-management-step-up.ts), which the Tier-1 admin gate
 * (../admin-step-up.ts) depends on. Peek carries the same predicates as
 * consume — live session row, owning user, exact grant match — minus the
 * clearing write, so a grant admits repeated admin actions inside its
 * TTL without being spent.
 *
 * Run with: pnpm --filter @repo/auth test lib/__tests__/admin-step-up-store.test.ts
 */

import { describe, expect, it, vi } from "vitest";
import {
	createPrismaStepUpGrantStore,
	type StepUpGrantPrismaClient,
} from "../two-factor-management-step-up";

const NOW = new Date("2026-08-16T12:00:00.000Z");
const GRANTED_AT = new Date("2026-08-16T11:58:00.000Z");
const LIVE_ROW = {
	userId: "user-1",
	expiresAt: new Date("2026-09-16T12:00:00.000Z"),
	twoFactorStepUpGrantedAt: GRANTED_AT,
};

function createClient(row: unknown) {
	const findUnique = vi.fn(async () => row);
	const client = {
		user: { findUnique: vi.fn(async () => ({ twoFactorEnabled: false })) },
		twoFactor: { findFirst: vi.fn(async () => null) },
		session: { findUnique, updateMany: vi.fn(async () => ({ count: 1 })) },
	} as unknown as StepUpGrantPrismaClient;
	return { client, findUnique };
}

describe("createPrismaStepUpGrantStore().peek()", () => {
	it("reads the session row by id, selecting exactly the peek predicates", async () => {
		const { client, findUnique } = createClient(LIVE_ROW);

		await createPrismaStepUpGrantStore(client).peek(
			"sess-1",
			"user-1",
			GRANTED_AT,
			NOW,
		);

		expect(findUnique).toHaveBeenCalledWith({
			where: { id: "sess-1" },
			select: {
				userId: true,
				expiresAt: true,
				twoFactorStepUpGrantedAt: true,
			},
		});
	});

	it("admits a live row carrying the exact grant", async () => {
		const { client } = createClient(LIVE_ROW);
		await expect(
			createPrismaStepUpGrantStore(client).peek(
				"sess-1",
				"user-1",
				GRANTED_AT,
				NOW,
			),
		).resolves.toBe(true);
	});

	it.each([
		["a missing session row", null],
		["a session owned by another user", { ...LIVE_ROW, userId: "user-2" }],
		[
			"an expired session",
			{ ...LIVE_ROW, expiresAt: new Date("2026-08-16T11:00:00.000Z") },
		],
		[
			"a session with no grant",
			{ ...LIVE_ROW, twoFactorStepUpGrantedAt: null },
		],
		[
			"a session carrying a different grant",
			{
				...LIVE_ROW,
				twoFactorStepUpGrantedAt: new Date("2026-08-16T11:59:00.000Z"),
			},
		],
	])("refuses %s", async (_label, row) => {
		const { client } = createClient(row);
		await expect(
			createPrismaStepUpGrantStore(client).peek(
				"sess-1",
				"user-1",
				GRANTED_AT,
				NOW,
			),
		).resolves.toBe(false);
	});
});
