import {
	crossProjectDraftInputSchema,
	crossProjectDraftPageSchema,
} from "@repo/api/modules/agents/lib/cross-project-draft-contracts";
import type { FabricToolDefinition } from "@repo/temporal/fabric-tool-definition";
import { z } from "zod";
import { sessionMayReachProject } from "../project-binding";
import { errorResult, jsonResult } from "../tool-results";
import type { GatewaySession } from "../types";
import {
	crossProjectDraftGenerateTool as draftName,
	crossProjectDraftListTool as listName,
	crossProjectDraftScopeAllowed,
} from "./cross-project-draft-policy";
import { type PlatformToolHandler, toolFamily } from "./tool-family";

type ToolName = typeof listName | typeof draftName;

function definition(
	name: ToolName,
	schema: z.ZodType,
	description: string,
): FabricToolDefinition {
	const { $schema: _, ...inputSchema } = z.toJSONSchema(schema, {
		io: "input",
	});
	return {
		name,
		description,
		inputSchema,
		scope: "projects:read",
		annotations: {
			readOnlyHint: true,
			...(name === listName ? { idempotentHint: true } : {}),
		},
	};
}

function handle<Input>(
	name: ToolName,
	schema: z.ZodType<Input>,
	invoke: (
		actor: { userId: string; organizationId: string },
		input: Input,
	) => Promise<unknown>,
): PlatformToolHandler {
	return async (args, session) => {
		const { organizationId } = session;
		if (
			!organizationId ||
			session.credential === "service" ||
			!sessionMayReachProject(session, null)
		) {
			return errorResult(
				"Cross-project drafting requires an organization connection.",
				{ code: "FORBIDDEN" },
			);
		}
		if (!crossProjectDraftScopeAllowed(name, session)) {
			return errorResult(
				name === listName
					? "Listing draft sources requires projects:read."
					: "Drafting requires projects:read and workspaces:read.",
				{ code: "INSUFFICIENT_SCOPE" },
			);
		}
		const parsed = schema.safeParse(args);
		if (!parsed.success) {
			return errorResult("Invalid cross-project drafting input.", {
				code: "INVALID_INPUT",
			});
		}
		try {
			return jsonResult(
				await invoke(
					{ userId: session.userId, organizationId },
					parsed.data,
				),
			);
		} catch (error) {
			const { crossProjectDraftRefusal } = await import(
				"@repo/api/modules/agents/lib/cross-project-draft"
			);
			const { message, code } = crossProjectDraftRefusal(error);
			return errorResult(message, { code });
		}
	};
}

export const CROSS_PROJECT_DRAFT_TOOLS = toolFamily(
	[
		definition(
			listName,
			crossProjectDraftPageSchema,
			"List projects the caller can use for drafting in the enrolled organization. Requires projects:read.",
		),
		definition(
			draftName,
			crossProjectDraftInputSchema,
			"Produce a private, read-only draft from two to six eligible projects. Requires projects:read and workspaces:read. Uses no agent tools and saves no conversation.",
		),
	],
	new Map([
		[
			listName,
			handle(
				listName,
				crossProjectDraftPageSchema,
				async (actor, input) => {
					const { listCrossProjectDraftSources } = await import(
						"@repo/api/modules/agents/lib/cross-project-draft"
					);
					return listCrossProjectDraftSources(actor, input);
				},
			),
		],
		[
			draftName,
			handle(
				draftName,
				crossProjectDraftInputSchema,
				async (actor, input) => {
					const { generateCrossProjectDraftCommand } = await import(
						"@repo/api/modules/agents/lib/cross-project-draft"
					);
					return generateCrossProjectDraftCommand(actor, input);
				},
			),
		],
	]),
);
