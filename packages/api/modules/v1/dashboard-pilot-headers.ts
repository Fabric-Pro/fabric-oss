import type { Hono } from "hono";
import type { ExternalApiVariables } from "../external-api/types";

export function registerDashboardPilotHeaders(
	app: Hono<{ Variables: ExternalApiVariables }>,
) {
	for (const path of [
		"/projects/:projectId/contexts/dashboard",
		"/projects/:projectId/contexts/dashboard/draft",
	]) {
		app.use(path, async (c, next) => {
			c.header("Cache-Control", "private, no-store");
			await next();
		});
	}
}
