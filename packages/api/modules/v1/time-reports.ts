import { ORPCError } from "@orpc/server";
import {
	db,
	hasProjectAccess,
	listPeerTimeAccess,
	listPeerTimeCandidates,
	mutatePeerTimeAccess,
} from "@repo/database";
import { Permissions } from "@repo/permissions";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { PROJECT_NOT_FOUND_MESSAGE } from "../../orpc/middleware/project-visibility";
import {
	assertProjectPermission,
	authorizeInputOrganization,
} from "../../orpc/middleware/require-permission";
import { requireScope } from "../external-api/middleware/api-key-auth";
import type { ExternalApiVariables } from "../external-api/types";
import {
	accessibleTimeReportInputSchema,
	exportAccessibleTimeReport,
	readAccessibleTimeReport,
} from "../time-tracking/lib/accessible-report";
import {
	favoriteQuery,
	favoriteQueryInput,
	listSavedQueries,
	listSavedQueriesInput,
	removeQuery,
	removeQueryInput,
	saveQuery,
	saveQueryInput,
} from "../time-tracking/lib/saved-queries";
import { badRequest, forbidden, ok } from "./helpers";

const id = z.string().min(1).max(255);
const peer = z.strictObject({ organizationId: id, projectId: id });
type Actor = { userId: string; type: "agent" };
type RequestContext = { headers: Headers };
type OperationScope =
	| "time:report:read"
	| "time:report:export"
	| "time:queries:write"
	| "time:access:request";

export function registerTimeReportRoutes(
	app: Hono<{ Variables: ExternalApiVariables }>,
) {
	function route<T>(
		path: string,
		scope: OperationScope,
		schema: z.ZodType<T>,
		run: (input: T, actor: Actor, req: RequestContext) => Promise<unknown>,
	) {
		app.post(
			`/time-tracking/${path}`,
			requireScope(scope),
			bodyLimit({ maxSize: 64 * 1024 }),
			async (c) => {
				c.header("Cache-Control", "private, no-store");
				const key = c.get("externalApiContext");
				// A key creator has not consented to a peer report by handing out a key.
				// Require the named OAuth grant for this one organization.
				if (
					key.keyType !== "oauth" ||
					key.boundProjectId ||
					!key.organizationId ||
					!key.scopes.includes(scope)
				) {
					return c.json(
						forbidden(
							`Sign in for one organization with ${scope}.`,
						),
						403,
					);
				}
				if (Object.keys(c.req.query()).some((k) => k !== "org")) {
					return c.json(
						badRequest("Only org is accepted in the query string."),
						400,
					);
				}
				const org = c.req.query("org");
				if (
					org !== undefined &&
					!(await db.organization.findFirst({
						where: {
							id: key.organizationId,
							slug: org,
							deletedAt: null,
						},
						select: { id: true },
					}))
				) {
					return c.json(
						forbidden("Organization does not match this sign-in."),
						403,
					);
				}
				const raw: unknown = await c.req.json().catch(() => null);
				if (
					!raw ||
					typeof raw !== "object" ||
					Array.isArray(raw) ||
					"organizationId" in raw
				) {
					return c.json(
						badRequest(
							"Send an object without an organization ID.",
						),
						400,
					);
				}
				const parsed = schema.safeParse({
					...raw,
					organizationId: key.organizationId,
				});
				if (!parsed.success) {
					return c.json(
						badRequest("Invalid time tracking parameters."),
						400,
					);
				}
				const user = await db.user.findUnique({
					where: { id: key.userId },
					select: {
						id: true,
						banned: true,
						banExpires: true,
						twoFactorEnabled: true,
					},
				});
				if (
					!user ||
					(user.banned &&
						(!user.banExpires || user.banExpires > new Date()))
				) {
					return c.json(forbidden(), 403);
				}
				try {
					await authorizeInputOrganization(
						Permissions.PROJECT_READ,
						key.organizationId,
						{
							user,
							session: {
								activeOrganizationId: key.organizationId,
							},
						},
						{ requireOrganization: true },
					);
					if (scope === "time:access:request") {
						const { projectId } = parsed.data as {
							projectId: string;
						};
						const [boundProject, visible] = await Promise.all([
							db.project.findFirst({
								where: {
									id: projectId,
									organizationId: key.organizationId,
									deletedAt: null,
								},
								select: { id: true },
							}),
							hasProjectAccess(projectId, user.id),
						]);
						if (!boundProject || !visible) {
							throw new ORPCError("NOT_FOUND", {
								message: PROJECT_NOT_FOUND_MESSAGE,
							});
						}
						await assertProjectPermission(
							projectId,
							user.id,
							Permissions.PROJECT_MEMBERS_READ,
							{ user },
						);
					}
					return c.json(
						ok(
							await run(
								parsed.data,
								{ type: "agent", userId: key.userId },
								{ headers: c.req.raw.headers },
							),
						),
					);
				} catch (error) {
					if (
						error instanceof ORPCError &&
						[400, 403, 404, 409, 413, 422, 429].includes(
							error.status,
						)
					) {
						return c.json(
							{
								error: {
									code: error.code,
									message: error.message,
								},
							},
							error.status as
								| 400
								| 403
								| 404
								| 409
								| 413
								| 422
								| 429,
						);
					}
					throw error;
				}
			},
		);
	}
	route(
		"reports/run",
		"time:report:read",
		accessibleTimeReportInputSchema,
		(i, a) => readAccessibleTimeReport(i, a.userId),
	);
	route(
		"reports/export",
		"time:report:export",
		accessibleTimeReportInputSchema,
		(i, a, r) => exportAccessibleTimeReport(i, a.userId, r, a),
	);
	route("queries/list", "time:report:read", listSavedQueriesInput, (i, a) =>
		listSavedQueries(a.userId, i),
	);
	route("queries/save", "time:queries:write", saveQueryInput, (i, a, r) =>
		saveQuery(a.userId, i, r, a),
	);
	route("queries/remove", "time:queries:write", removeQueryInput, (i, a, r) =>
		removeQuery(a.userId, i, r, a),
	);
	route(
		"queries/favorite",
		"time:queries:write",
		favoriteQueryInput,
		(i, a, r) => favoriteQuery(a.userId, i, r, a),
	);
	route(
		"access/people",
		"time:access:request",
		peer.extend({
			cursor: id.optional(),
			search: z.string().trim().max(100).optional(),
		}),
		(i, a) => listPeerTimeCandidates(i, a.userId),
	);
	route(
		"access/list",
		"time:access:request",
		peer.extend({ cursor: id.optional() }),
		(i, a) => listPeerTimeAccess(i, a.userId),
	);
	const changed = <T>(value: T | null) => {
		if (!value) {
			throw new ORPCError("NOT_FOUND", {
				message: "This access request is not available.",
			});
		}
		return value;
	};
	route(
		"access/request",
		"time:access:request",
		peer.extend({ ownerId: id }),
		async (i, a) =>
			changed(await mutatePeerTimeAccess({ ...i, op: "request" }, a)),
	);
	route(
		"access/revoke",
		"time:access:request",
		peer.extend({ id }),
		async (i, a) =>
			changed(await mutatePeerTimeAccess({ ...i, op: "revoke" }, a)),
	);
}
