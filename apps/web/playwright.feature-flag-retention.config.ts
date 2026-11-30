import { defineConfig, devices } from "@playwright/test";

const databaseUrl =
	"postgresql://postgres:postgres@127.0.0.1:5432/example_feature_flag_acceptance";
const baseURL = "http://127.0.0.1:3001";

if (
	process.env.CI !== "true" ||
	process.env.DATABASE_URL !== databaseUrl ||
	process.env.DIRECT_URL !== databaseUrl ||
	process.env.NEXT_PUBLIC_SITE_URL !== baseURL ||
	process.env.FABRIC_FEATURE_FLAG_RETENTION !== "true"
) {
	throw new Error(
		"Feature flag acceptance needs its disposable CI database and web server.",
	);
}

export default defineConfig({
	testDir: "./tests/e2e/admin-feature-flags",
	testMatch: "**/retention.acceptance.ts",
	workers: 1,
	timeout: 300_000,
	expect: { timeout: 15_000 },
	forbidOnly: true,
	reporter: "list",
	outputDir: "./test-results/feature-flag-retention",
	use: {
		...devices["Desktop Chrome"],
		baseURL,
		deviceScaleFactor: 2,
		permissions: ["clipboard-read", "clipboard-write"],
		screenshot: "only-on-failure",
		viewport: { width: 1440, height: 1080 },
	},
	webServer: {
		command: "pnpm exec next dev --hostname 127.0.0.1 --port 3001",
		url: `${baseURL}/api/version`,
		reuseExistingServer: false,
		stdout: "pipe",
		timeout: 300_000,
	},
});
