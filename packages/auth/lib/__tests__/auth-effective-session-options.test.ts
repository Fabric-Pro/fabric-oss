import type { BetterAuthOptions } from "better-auth";
import { describe, expect, it } from "vitest";
import { authOptions } from "../../auth";

const effectiveOptions: BetterAuthOptions = authOptions;

describe("effective Fabric session options", () => {
	it("disables the signed session cookie cache", () => {
		expect(effectiveOptions.session?.cookieCache?.enabled).toBe(false);
	});

	it("pins session lifetime and refresh thresholds", () => {
		expect(effectiveOptions.session?.expiresIn).toBe(60 * 60 * 24 * 30);
		expect(effectiveOptions.session?.updateAge).toBe(60 * 60 * 24);
		expect(effectiveOptions.session?.freshAge).toBe(600);
	});

	it("keeps updateAge longer than a 1-hour impersonation session", () => {
		expect(effectiveOptions.session?.updateAge).toBeGreaterThan(60 * 60);
	});

	it("revokes existing sessions during password reset", () => {
		expect(
			effectiveOptions.emailAndPassword?.revokeSessionsOnPasswordReset,
		).toBe(true);
	});
});
