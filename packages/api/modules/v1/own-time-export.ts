import { ORPCError } from "@orpc/server";
import { db } from "@repo/database";
import { Permissions } from "@repo/permissions";
import type { Hono } from "hono";
import { authorizeInputOrganization } from "../../orpc/middleware/require-permission";
import { requireScope } from "../external-api/middleware/api-key-auth";
import type { ExternalApiVariables } from "../external-api/types";
import { exportOwnTimeCsv } from "../time-tracking/lib/own-time-export";
import { listTimeEntriesInputSchema } from "../time-tracking/lib/own-time-range";
import { badRequest, forbidden, ok, resolveV1Context } from "./helpers";

export function registerOwnTimeExportRoute(
	app: Hono<{ Variables: ExternalApiVariables }>,
) {
	app.get(
		"/time-tracking/entries/csv",
		requireScope("time:export:self"),
		async (c) => {
			c.header("Cache-Control", "private, no-store");
			const key = c.get("externalApiContext");
			// Organization credentials identify the creator, not the person using them.
			if (
				key.keyType === "organization" ||
				key.boundProjectId !== undefined
			) {
				return c.json(
					forbidden("Use an individual credential for this export."),
					403,
				);
			}
			if (
				key.keyType === "oauth" &&
				(!key.organizationId ||
					!key.scopes.includes("time:export:self"))
			) {
				return c.json(
					forbidden(
						"Sign in for one organization with time:export:self.",
					),
					403,
				);
			}
			const query = c.req.query();
			if (
				Object.keys(query).some(
					(k) => !["org", "from", "to"].includes(k),
				)
			) {
				return c.json(
					badRequest("Supported parameters are org, from and to."),
					400,
				);
			}
			const tenant = await resolveV1Context(key, query.org);
			if ("error" in tenant) {
				return c.json(
					{ error: { message: tenant.error } },
					tenant.status,
				);
			}
			if (key.keyType === "oauth" && query.org !== undefined) {
				const match = await db.organization.findFirst({
					where: {
						id: tenant.organizationId ?? "",
						slug: query.org,
						deletedAt: null,
					},
					select: { id: true },
				});
				if (!match) {
					return c.json(
						forbidden(
							"The selected organization does not match this sign-in.",
						),
						403,
					);
				}
			}
			const parsed = listTimeEntriesInputSchema.safeParse({
				organizationId: tenant.organizationId,
				from: query.from,
				to: query.to,
			});
			if (!parsed.success) {
				return c.json(
					badRequest(
						"Provide a range of 1–31 work dates (YYYY-MM-DD).",
					),
					400,
				);
			}
			const actor = await db.user.findUnique({
				where: { id: tenant.userId },
				select: {
					id: true,
					twoFactorEnabled: true,
					banned: true,
					banExpires: true,
				},
			});
			if (
				!actor ||
				(actor.banned &&
					(!actor.banExpires || actor.banExpires > new Date()))
			) {
				return c.json(forbidden(), 403);
			}
			try {
				await authorizeInputOrganization(
					Permissions.PROJECT_READ,
					parsed.data.organizationId,
					{
						user: actor,
						session: {
							activeOrganizationId: tenant.organizationId,
						},
					},
					{ requireOrganization: true },
				);
				const result = await exportOwnTimeCsv(
					parsed.data,
					actor.id,
					{ headers: c.req.raw.headers },
					{
						userId: actor.id,
						type: key.keyType === "oauth" ? "agent" : "api_key",
					},
				);
				return c.json(ok(result));
			} catch (error) {
				if (
					error instanceof ORPCError &&
					(error.code === "FORBIDDEN" || error.code === "BAD_REQUEST")
				) {
					return c.json(
						{ error: { code: error.code, message: error.message } },
						error.code === "FORBIDDEN" ? 403 : 400,
					);
				}
				throw error;
			}
		},
	);
}
