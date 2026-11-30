import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { oauthUpgradeAudiences } from "../../scripts/backfill-better-auth-1-7";

it("passes staging audiences in the order required by the installed OAuth verifier", () => {
	const migration = readFileSync(
		new URL(
			"../../prisma/migrations/20261129195500_enable_staging_dashboard_oauth_scope_correction/migration.sql",
			import.meta.url,
		),
		"utf8",
	);
	const readinessAudiences = migration.match(
		/fabric_oauth_1_7_ready\(ARRAY\[([\s\S]*?)\]\)/,
	)?.[1];
	const audiences = Array.from(
		readinessAudiences?.matchAll(/'([^']+)'/g) ?? [],
		([, identifier]) => identifier,
	);
	expect(audiences).toEqual(
		oauthUpgradeAudiences("https://staging.fabric.pro"),
	);
});
