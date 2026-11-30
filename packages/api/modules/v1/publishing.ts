import { ORPCError } from "@orpc/client";
import { Permissions } from "@repo/permissions";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { requireScope } from "../external-api/middleware/api-key-auth";
import type { ExternalApiVariables } from "../external-api/types";
import type { PublishingCommandActor } from "../projects/lib/publishing-command-actor";
import {
	publishingReadAction,
	publishingTransportIds,
	publishingWriteAction,
} from "../projects/lib/publishing-transport-contracts";
import { resolveContextProject } from "./contexts";
import { badRequest, ok } from "./helpers";

type Env = { Variables: ExternalApiVariables };
const path =
	"/projects/:projectId/publishing-topics/:topicId/operations/:action";
const record = z.record(z.string(), z.unknown());

async function handle(c: Context<Env, typeof path>) {
	c.header("Cache-Control", "private, no-store");
	const ids = publishingTransportIds.safeParse(c.req.param());
	const isRead = c.req.method === "GET";
	const read = isRead
		? publishingReadAction.safeParse(c.req.param("action"))
		: null;
	const write = isRead
		? null
		: publishingWriteAction.safeParse(c.req.param("action"));
	if (!ids.success || (!read?.success && !write?.success)) {
		return c.json(
			badRequest("Invalid Publishing Suite action or topic."),
			400,
		);
	}
	const credential = c.get("externalApiContext");
	const authorized = await resolveContextProject(
		ids.data.projectId,
		credential,
		{ org: c.req.query("org"), personal: c.req.query("personal") === "1" },
		{
			permission: isRead
				? Permissions.PUBLISHING_TOPIC_READ
				: Permissions.PUBLISHING_TOPIC_UPDATE,
			refusal: "Publishing Suite access was denied.",
			organizationRefusal:
				"Publishing Suite requires an organization project.",
			personalRefusal:
				"Publishing Suite requires an organization project.",
		},
	);
	if ("error" in authorized) {
		return c.json({ error: authorized.error }, authorized.status);
	}
	const scope = { ...ids.data, organizationId: authorized.organizationId };
	const actor: PublishingCommandActor = {
		userId: authorized.userId,
		type: credential.keyType === "oauth" ? "agent" : "api_key",
		via: "api",
		interactive: false,
		keyPrefix: credential.keyPrefix,
		request: { headers: c.req.raw.headers },
	};
	const purpose = c.req.query("purpose");
	const data = record.safeParse(
		isRead
			? {
					assetId: c.req.query("assetId"),
					...(purpose === undefined ? {} : { purpose }),
				}
			: await c.req.json().catch(() => null),
	);
	if (!data.success) {
		return c.json(
			badRequest("Provide a JSON object for this action."),
			400,
		);
	}
	try {
		const { readPublishingAction, writePublishingAction } = await import(
			"../projects/lib/publishing-transport"
		);
		if (read?.success) {
			return c.json(
				ok(
					await readPublishingAction(
						read.data,
						scope,
						data.data,
						actor,
					),
				),
			);
		}
		if (write?.success) {
			return c.json(
				ok(
					await writePublishingAction(
						write.data,
						scope,
						data.data,
						actor,
					),
				),
			);
		}
	} catch (error) {
		if (error instanceof ORPCError) {
			const body = {
				error: { code: error.code, message: error.message },
			};
			switch (error.code) {
				case "BAD_REQUEST":
					return c.json(body, 400);
				case "UNAUTHORIZED":
					return c.json(body, 401);
				case "FORBIDDEN":
					return c.json(body, 403);
				case "NOT_FOUND":
					return c.json(body, 404);
				case "CONFLICT":
					return c.json(body, 409);
				case "TOO_MANY_REQUESTS":
					return c.json(body, 429);
			}
		}
		return c.json(
			{
				error: {
					message:
						"The Publishing Suite action could not be completed.",
				},
			},
			503,
		);
	}
	return c.json(badRequest("Invalid Publishing Suite action."), 400);
}

export function registerPublishingRoutes(app: Hono<Env>) {
	app.get(path, requireScope("projects:read"), handle);
	app.post(
		path,
		requireScope("projects:write"),
		bodyLimit({
			maxSize: 256 * 1024,
			onError: (c) =>
				c.json(
					badRequest("The Publishing Suite request is too large."),
					413,
				),
		}),
		handle,
	);
}
