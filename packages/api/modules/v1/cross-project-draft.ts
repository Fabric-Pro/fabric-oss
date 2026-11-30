import { db } from "@repo/database";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { CrossProjectActor } from "../agents/lib/cross-project-draft";
import { requireScope } from "../external-api/middleware/api-key-auth";
import {
	type ExternalApiVariables,
	isOrganizationBoundKey,
} from "../external-api/types";
import { ok, resolveV1Context } from "./helpers";

const path = "/contexts/cross-project-draft";
type DraftCommands = typeof import("../agents/lib/cross-project-draft");

function draftError(
	c: Context<{ Variables: ExternalApiVariables }>,
	error: unknown,
	commands?: DraftCommands,
) {
	if (!commands) {
		return c.json(
			{
				error: {
					code: "UNAVAILABLE",
					message:
						"Project context could not be confirmed. Please try again.",
				},
			},
			503,
		);
	}
	const refusal = commands.crossProjectDraftRefusal(error);
	return c.json(
		{ error: { code: refusal.code, message: refusal.message } },
		refusal.status,
	);
}

async function resolveActor(
	c: Context<{ Variables: ExternalApiVariables }>,
): Promise<CrossProjectActor | Response> {
	const credential = c.get("externalApiContext");
	if (c.req.query("personal") !== undefined) {
		return c.json(
			{
				error: {
					code: "INVALID_INPUT",
					message: "Choose an organization for cross-project drafts.",
				},
			},
			400,
		);
	}
	const requestedOrg = c.req.query("org");
	const resolved = await resolveV1Context(credential, requestedOrg);
	if ("error" in resolved) {
		return c.json(
			{ error: { code: "TENANT_REFUSED", message: resolved.error } },
			resolved.status,
		);
	}
	if (!resolved.organizationId) {
		return c.json(
			{
				error: {
					code: "FORBIDDEN",
					message: "An organization is required.",
				},
			},
			403,
		);
	}
	if (requestedOrg && isOrganizationBoundKey(credential)) {
		const matching = await db.organization.findFirst({
			where: {
				id: resolved.organizationId,
				slug: requestedOrg,
				deletedAt: null,
			},
			select: { id: true },
		});
		if (!matching) {
			return c.json(
				{
					error: {
						code: "TENANT_MISMATCH",
						message:
							"This credential is bound to a different organization.",
					},
				},
				403,
			);
		}
	}
	return {
		userId: credential.userId,
		organizationId: resolved.organizationId,
	};
}

export function registerCrossProjectDraftRoutes(
	app: Hono<{ Variables: ExternalApiVariables }>,
) {
	app.use(`${path}*`, async (c, next) => {
		c.header("Cache-Control", "private, no-store");
		await next();
	});
	app.get(`${path}/sources`, requireScope("projects:read"), async (c) => {
		let commands: DraftCommands | undefined;
		try {
			const actor = await resolveActor(c);
			if (actor instanceof Response) {
				return actor;
			}
			const { org: _org, ...page } = c.req.query();
			commands = await import("../agents/lib/cross-project-draft");
			return c.json(
				ok(await commands.listCrossProjectDraftSources(actor, page)),
			);
		} catch (error) {
			return draftError(c, error, commands);
		}
	});
	app.post(
		path,
		requireScope("projects:read"),
		requireScope("workspaces:read"),
		bodyLimit({
			maxSize: 40 * 1024,
			onError: (c) =>
				c.json(
					{
						error: {
							code: "TOO_LARGE",
							message:
								"Cross-project draft requests must fit within 40 KiB.",
						},
					},
					413,
				),
		}),
		async (c) => {
			let commands: DraftCommands | undefined;
			try {
				const actor = await resolveActor(c);
				if (actor instanceof Response) {
					return actor;
				}
				const contentType = c.req
					.header("content-type")
					?.split(";")[0]
					?.trim()
					.toLowerCase();
				if (contentType !== "application/json") {
					return c.json(
						{
							error: {
								code: "INVALID_CONTENT_TYPE",
								message:
									"Send the request as application/json.",
							},
						},
						415,
					);
				}
				const input: unknown = await c.req.json().catch(() => null);
				commands = await import("../agents/lib/cross-project-draft");
				return c.json(
					ok(
						await commands.generateCrossProjectDraftCommand(
							actor,
							input,
							{
								abortSignal: c.req.raw.signal,
							},
						),
					),
				);
			} catch (error) {
				return draftError(c, error, commands);
			}
		},
	);
}
