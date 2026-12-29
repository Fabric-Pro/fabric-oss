/** Importing the real auth module must not start the provider's database work. */
import { beforeEach, expect, it, vi } from "vitest";

const observed = vi.hoisted(() => ({
	factory: vi.fn(),
	seedRead: vi.fn(),
	clientCreate: vi.fn(),
	schemaFailure: undefined as Error | undefined,
	failure: new Error("Example OAuth resource store unavailable"),
}));

vi.mock("better-auth", async (importOriginal) => {
	const actual = await importOriginal<typeof import("better-auth")>();
	return {
		...actual,
		betterAuth: (...args: Parameters<typeof actual.betterAuth>) => {
			observed.factory();
			return actual.betterAuth(...args);
		},
	};
});

vi.mock("@repo/database", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@repo/database")>();
	return {
		...actual,
		db: new Proxy(actual.db, {
			get(target, property, receiver) {
				if (property === "oauthResource") {
					return {
						findFirst: observed.seedRead.mockRejectedValue(
							observed.failure,
						),
					};
				}
				if (property === "oauthClient") {
					return { create: observed.clientCreate };
				}
				if (
					property === "_runtimeDataModel" &&
					observed.schemaFailure
				) {
					throw observed.schemaFailure;
				}
				return Reflect.get(target, property, receiver);
			},
		}),
	};
});

beforeEach(() => {
	vi.resetModules();
	observed.factory.mockClear();
	observed.seedRead.mockClear();
	observed.clientCreate.mockClear();
	observed.schemaFailure = undefined;
});

it("defers native initialization until auth use and keeps a failed initialization closed", async () => {
	observed.schemaFailure = observed.failure;
	const { auth } = await import("../../auth");
	const factoriesAtImport = observed.factory.mock.calls.length;
	const readsAtImport = observed.seedRead.mock.calls.length;
	// Attach consumers before making the red assertions: a regression must not
	// leave the eagerly started context rejection unhandled in the test runner.
	const calls = await Promise.allSettled([
		auth.api.getSession({ headers: new Headers() }),
		auth.handler(new Request("http://localhost:3000/api/auth/get-session")),
	]);
	expect(factoriesAtImport).toBe(0);
	expect(readsAtImport).toBe(0);
	expect(observed.factory).toHaveBeenCalledTimes(1);
	expect(calls).toEqual([
		{ status: "rejected", reason: observed.failure },
		{ status: "rejected", reason: observed.failure },
	]);
	await expect(auth.api.getSession({ headers: new Headers() })).rejects.toBe(
		observed.failure,
	);
	await expect(auth.$context).rejects.toBe(observed.failure);
	expect(observed.factory).toHaveBeenCalledTimes(1);
});

// Since better-auth 1.7.8 a failed resource seed no longer takes sign-in down
// with it. OAuth has to stay closed on its own until the resources exist.
it("keeps sign-in up but refuses OAuth resources while their seed is failing", async () => {
	const { auth } = await import("../../auth");
	expect(observed.seedRead).not.toHaveBeenCalled();

	await expect(
		auth.api.getSession({ headers: new Headers() }),
	).resolves.toBeNull();
	expect(observed.seedRead).toHaveBeenCalledTimes(1);

	const baseURL = String(auth.options.baseURL);
	const register = () =>
		auth.handler(
			new Request(`${baseURL}/api/auth/oauth2/register`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					redirect_uris: ["https://agent.example/callback"],
					token_endpoint_auth_method: "none",
					resources: [`${baseURL}/api/v1`],
				}),
			}),
		);
	expect((await register()).status).toBe(500);
	expect(observed.seedRead).toHaveBeenCalledTimes(2);
	expect(observed.clientCreate).not.toHaveBeenCalled();
	expect(observed.factory).toHaveBeenCalledTimes(1);
});
