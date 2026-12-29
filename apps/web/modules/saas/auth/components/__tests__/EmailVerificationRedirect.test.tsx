/**
 * ConfirmEmailForm reports the outcome of a click. This page only passes on
 * the `error` a refused link carries: neither the session nor its verified
 * flag says what a click did.
 */

import { act, render, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EmailVerificationRedirect } from "../EmailVerificationRedirect";

vi.mock("next-intl", () => ({
	useTranslations: () => (key: string) => key,
}));

vi.mock("sonner", () => ({
	toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

const router = { replace: vi.fn() };
vi.mock("@shared/hooks/router", () => ({ useRouter: () => router }));

let searchParams = new URLSearchParams();
vi.mock("next/navigation", () => ({ useSearchParams: () => searchParams }));

let user: { emailVerified: boolean } | null = null;
const reloadSession = vi.fn();
vi.mock("@saas/auth/hooks/use-session", () => ({
	useSession: () => ({ loaded: true, user, reloadSession }),
}));

async function visit(query: string) {
	searchParams = new URLSearchParams(query);
	render(<EmailVerificationRedirect />);
	await waitFor(() => expect(router.replace).toHaveBeenCalledTimes(1));
	return (["success", "info", "error"] as const).flatMap((type) =>
		vi.mocked(toast[type]).mock.calls.map(([text]) => [type, text]),
	);
}

describe("EmailVerificationRedirect", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		user = null;
		reloadSession.mockResolvedValue(undefined);
	});

	it.each([
		["a signed-out visitor", null, false],
		["a signed-in verified user", { emailVerified: true }, false],
		["a signed-in unverified user", { emailVerified: false }, false],
		["a visitor whose session reload failed", null, true],
	])(
		"claims no outcome to %s and moves on",
		async (_name, visitor, reloadFails) => {
			user = visitor;
			if (reloadFails) {
				reloadSession.mockRejectedValue(new Error("offline"));
			}
			expect(await visit("redirectTo=%2Fapp%2Fexample-org")).toEqual([]);
			expect(router.replace).toHaveBeenCalledWith("/app/example-org");
		},
	);

	it.each([
		["TOKEN_EXPIRED", "auth.errors.verification.tokenExpired"],
		["token_expired", "auth.errors.verification.tokenExpired"],
		["INVALID_TOKEN", "auth.errors.verification.invalidToken"],
		["USER_NOT_FOUND", "auth.errors.verification.userNotFound"],
		["INVALID_USER", "auth.errors.verification.unauthorized"],
		["UNAUTHORIZED", "auth.errors.verification.unauthorized"],
		["constructor", "auth.errors.verification.genericError"],
	])("reports only the reason a link was refused: %s", async (code, text) => {
		user = { emailVerified: true };
		expect(await visit(`error=${code}`)).toEqual([["error", text]]);
	});

	it("waits for the session reload before moving on", async () => {
		let settle = () => {};
		reloadSession.mockReturnValue(
			new Promise<void>((resolve) => {
				settle = resolve;
			}),
		);
		searchParams = new URLSearchParams();
		render(<EmailVerificationRedirect />);
		expect(router.replace).not.toHaveBeenCalled();

		await act(async () => settle());
		expect(router.replace).toHaveBeenCalledTimes(1);
	});
});
