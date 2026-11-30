import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { ExternalApiVariables } from "../../external-api/types";
import { registerDashboardPilotHeaders } from "../dashboard-pilot-headers";

describe("dashboard response privacy headers", () => {
	it("mounts exact privacy paths before authentication and rate limiting", () => {
		const source = readFileSync(
			resolve(process.cwd(), "modules/v1/routes.ts"),
			"utf8",
		);
		const mount = source.indexOf("registerDashboardPilotHeaders(app)");
		expect(mount).toBeGreaterThan(-1);
		expect(mount).toBeLessThan(
			source.indexOf('app.use("*", requireApiKey())'),
		);
		expect(mount).toBeLessThan(
			source.indexOf('app.use("*", externalApiRateLimit("agent"))'),
		);
	});
	it.each([401, 403, 429] as const)(
		"retains no-store when an earlier gate returns %s",
		async (status) => {
			const app = new Hono<{ Variables: ExternalApiVariables }>();
			registerDashboardPilotHeaders(app);
			app.use("*", (c) => c.json({ error: "Access refused" }, status));
			for (const suffix of ["", "/draft"]) {
				const response = await app.request(
					`/projects/example-project/contexts/dashboard${suffix}`,
				);
				expect(response.status).toBe(status);
				expect(response.headers.get("cache-control")).toBe(
					"private, no-store",
				);
			}
			const unrelated = await app.request(
				"/projects/example-project/contexts",
			);
			expect(unrelated.headers.get("cache-control")).toBeNull();
		},
	);
});
