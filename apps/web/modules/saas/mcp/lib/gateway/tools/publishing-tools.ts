import { ORPCError } from "@orpc/client";
import {
	publishingReadAction,
	PUBLISHING_TRANSPORT_ID_MAX,
	publishingTransportIds,
	publishingWriteAction,
} from "@repo/api/modules/projects/lib/publishing-transport-contracts";
import type { FabricToolDefinition } from "@repo/temporal/fabric-tool-definition";
import { z } from "zod";
import { errorResult, jsonResult } from "../tool-results";
import type { GatewaySession } from "../types";
import { type PlatformToolHandler, toolFamily } from "./tool-family";

type ProjectPermission = "PUBLISHING_TOPIC_READ" | "PUBLISHING_TOPIC_UPDATE";
type Authorize = (
	projectId: string,
	session: GatewaySession,
	permission: ProjectPermission,
) => Promise<
	| { status: "allowed"; organizationId: string | null }
	| { status: "not-found" | "forbidden" }
>;

const input = publishingTransportIds.strict().extend({
	input: z.record(z.string(), z.unknown()).optional(),
});
const readInput = input.extend({ action: publishingReadAction });
const writeInput = input.extend({ action: publishingWriteAction });

const READ_TOOL = "fabric_read_publishing_topic";
const WRITE_TOOL = "fabric_update_publishing_topic";

function schemaForTool(actions: readonly string[]) {
	const id = {
		type: "string",
		minLength: 1,
		maxLength: PUBLISHING_TRANSPORT_ID_MAX,
	};
	return {
		type: "object",
		properties: {
			projectId: id,
			topicId: id,
			action: { type: "string", enum: actions },
			input: { type: "object", additionalProperties: true },
		},
		required: ["projectId", "topicId", "action"],
		additionalProperties: false,
	};
}

const definitions: FabricToolDefinition[] = [
	{
		name: READ_TOOL,
		description:
			"Read a walkthrough script status and versions, list authorized supporting assets, or open an asset using input.assetId. Use input.purpose export-image for confirmed raster bytes.",
		inputSchema: schemaForTool(publishingReadAction.options),
		annotations: { readOnlyHint: true },
		scope: "projects:read",
	},
	{
		name: WRITE_TOOL,
		description:
			"Update a Publishing Suite topic. Generate takes optional guidance. Adopt uses draftId and expectedUpdatedAt, and save uses body and expectedUpdatedAt. Discover needs no input. Attach uses label, notes and source. Review uses assetId, label, notes, status and expectedReviewedAt. Reference uses assetId. Capture uses sourceAssetId and optional opportunity and guidance.",
		inputSchema: schemaForTool(publishingWriteAction.options),
		annotations: { readOnlyHint: false, idempotentHint: false },
		scope: "projects:write",
		confirm: "always",
	},
];

export function createPublishingTools(authorize: Authorize) {
	function handler(write: boolean): PlatformToolHandler {
		return async (args, session) => {
			const readAction = write ? null : readInput.safeParse(args);
			const writeAction = write ? writeInput.safeParse(args) : null;
			const parsed = readAction ?? writeAction;
			if (!parsed?.success) {
				return errorResult("Invalid Publishing Suite arguments.", {
					code: "BAD_REQUEST",
				});
			}
			const { projectId, topicId } = parsed.data;
			const access = await authorize(
				projectId,
				session,
				write ? "PUBLISHING_TOPIC_UPDATE" : "PUBLISHING_TOPIC_READ",
			);
			if (access.status !== "allowed" || !access.organizationId) {
				return errorResult("Publishing Suite project is unavailable.", {
					code:
						access.status === "forbidden"
							? "FORBIDDEN"
							: "NOT_FOUND",
				});
			}
			const scope = {
				projectId,
				topicId,
				organizationId: access.organizationId,
			};
			const interactive = session.credential === "session";
			const actor = {
				userId: session.userId,
				type: interactive
					? "user"
					: session.credential === "organization-key" ||
							session.credential === "personal-key"
						? "api_key"
						: "agent",
				via: "mcp",
				interactive,
				request: {
					user: {
						id: session.userId,
						email: session.email,
						name: session.userName,
					},
					session: { id: session.sessionId },
				},
			} as const;
			try {
				const { readPublishingAction, writePublishingAction } =
					await import(
						"@repo/api/modules/projects/lib/publishing-transport"
					);
				if (readAction?.success) {
					return jsonResult(
						await readPublishingAction(
							readAction.data.action,
							scope,
							readAction.data.input ?? {},
							actor,
						),
					);
				}
				if (writeAction?.success) {
					return jsonResult(
						await writePublishingAction(
							writeAction.data.action,
							scope,
							writeAction.data.input ?? {},
							actor,
						),
					);
				}
			} catch (error) {
				if (error instanceof ORPCError && error.status < 500) {
					return errorResult(error.message, { code: error.code });
				}
			}
			return errorResult(
				"The Publishing Suite action could not be completed.",
			);
		};
	}
	return toolFamily(
		definitions,
		new Map([
			[READ_TOOL, handler(false)],
			[WRITE_TOOL, handler(true)],
		]),
	);
}
