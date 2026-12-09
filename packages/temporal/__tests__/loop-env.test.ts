import { afterEach, expect, it, vi } from "vitest";
import { CodingExecutionEnvSchema } from "../src/lib/coding-execution/env";

afterEach(() => vi.unstubAllEnvs());

const parse = (env: Record<string, string>) =>
	CodingExecutionEnvSchema.safeParse(env);

it("defaults the Loop off, token mode off and runs to 14 days", () => {
	const result = parse({});
	expect(result.success && result.data).toMatchObject({
		FABRIC_LOOP_PROVIDER_ENABLED: "false",
		FABRIC_LOOP_ALLOW_TOKEN_MODE: false,
		FABRIC_LOOP_RUN_MAX_DAYS: 14,
	});
});

it("refuses token mode in production, and allows it in development", () => {
	vi.stubEnv("NODE_ENV", "production");
	expect(parse({ FABRIC_LOOP_ALLOW_TOKEN_MODE: "true" }).success).toBe(false);
	vi.stubEnv("NODE_ENV", "development");
	const result = parse({ FABRIC_LOOP_ALLOW_TOKEN_MODE: "true" });
	expect(result.success && result.data.FABRIC_LOOP_ALLOW_TOKEN_MODE).toBe(
		true,
	);
});

it.each(["0", "61", "1.5", "two"])("refuses a run limit of %s days", (days) => {
	expect(parse({ FABRIC_LOOP_RUN_MAX_DAYS: days }).success).toBe(false);
});

it("refuses a flag that isn't true or false", () => {
	expect(parse({ FABRIC_LOOP_PROVIDER_ENABLED: "yes" }).success).toBe(false);
});
