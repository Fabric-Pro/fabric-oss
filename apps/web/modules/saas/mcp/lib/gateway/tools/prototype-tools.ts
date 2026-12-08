/**
 * `fabric_generate_prototype` and `fabric_get_prototype_run` (Fizzy #2611): a
 * clickable prototype page of one feature, generated in the background.
 *
 * The same operations as the app's procedures and the public API
 * (`@repo/api/modules/prototypes/lib/prototype-runs`): the PROTOTYPE_SANDBOX
 * flag, the placement and feature checks, the style disclosure (a required
 * boolean here) and the AI rate limit the app's procedure counts. The project
 * gate asks for the caller's live STORY_UPDATE to start a run and STORY_READ
 * to read one; the organization is the project's host, never an argument.
 */

import {
	defineFabricTools,
	TOOL_ANNOTATIONS,
} from "@repo/temporal/fabric-tool-definition";
import { errorResult, jsonResult } from "../tool-results";
import type { GatewaySession, ToolCallResult } from "../types";
import {
	type PlatformToolHandler,
	type ToolFamily,
	toolFamily,
} from "./tool-family";

type ProjectAccess =
	| { status: "allowed"; organizationId: string | null }
	| { status: "not-found" }
	| { status: "forbidden" };

/** The gateway's project gate, as `platform-tools.ts` implements it. */
export interface PrototypeToolAccess {
	resolveGatewayProjectWriteAccessWithHost(
		projectId: string,
		session: GatewaySession,
		permission: "STORY_UPDATE" | "STORY_READ",
	): Promise<ProjectAccess>;
}

/** The app procedure's rate-limit key, so every transport shares one budget. */
const GENERATE_RATE_LIMIT_PATH = ["prototypes", "generate"] as const;

const PROTOTYPE_TOOL_DEFINITIONS = defineFabricTools([
	{
		name: "fabric_generate_prototype",
		description:
			"Starts generating a clickable prototype page of a feature; poll fabric_get_prototype_run.",
		inputSchema: {
			type: "object",
			properties: {
				projectId: { type: "string" },
				featureId: { type: "string" },
				idea: { type: "string" },
				acknowledgeStyleDisclosure: {
					type: "boolean",
					description:
						"Allow the project's style material to be sent to the organization's AI model",
				},
			},
			required: ["projectId", "featureId", "acknowledgeStyleDisclosure"],
		},
		annotations: TOOL_ANNOTATIONS.write,
		scope: "frames:write",
		// Spends the requester's AI credits, as a report run does.
		confirm: "always",
	},
	{
		name: "fabric_get_prototype_run",
		description:
			"A prototype run's status, and its page once it succeeded.",
		inputSchema: {
			type: "object",
			properties: {
				projectId: { type: "string" },
				runId: { type: "string" },
			},
			required: ["projectId", "runId"],
		},
		annotations: TOOL_ANNOTATIONS.read,
		scope: "frames:read",
	},
]);

function nonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value !== "";
}

/** The project gate's answer, as the organization to act in or the tool's refusal. */
function gateOutcome(
	result: ProjectAccess,
	permission: "STORY_UPDATE" | "STORY_READ",
): { organizationId: string } | ToolCallResult {
	if (result.status === "not-found") {
		return errorResult("Project not found or access denied");
	}
	if (result.status === "forbidden") {
		return errorResult(
			permission === "STORY_UPDATE"
				? "No permission to add pages to this project's features"
				: "No permission to read this project's features",
		);
	}
	if (!result.organizationId) {
		return errorResult("Prototypes require an organization project");
	}
	return { organizationId: result.organizationId };
}

/** A shared rule's refusal, as the tool's error; anything else is rethrown. */
async function refusalOf(error: unknown): Promise<ToolCallResult> {
	const { ORPCError } = await import("@orpc/client");
	if (error instanceof ORPCError) {
		return errorResult(error.message);
	}
	throw error;
}

async function handleGeneratePrototype(
	access: PrototypeToolAccess,
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { projectId, featureId, idea, acknowledgeStyleDisclosure } = args;
	if (!nonEmptyString(projectId) || !nonEmptyString(featureId)) {
		return errorResult("projectId and featureId are required");
	}
	if (typeof acknowledgeStyleDisclosure !== "boolean") {
		return errorResult("acknowledgeStyleDisclosure must be true or false");
	}
	if (idea !== undefined && typeof idea !== "string") {
		return errorResult("idea must be text");
	}
	const allowed = gateOutcome(
		await access.resolveGatewayProjectWriteAccessWithHost(
			projectId,
			session,
			"STORY_UPDATE",
		),
		"STORY_UPDATE",
	);
	if (!("organizationId" in allowed)) {
		return allowed;
	}

	const [
		{ enforceAiRateLimit },
		{ MAX_PROTOTYPE_IDEA_CHARS },
		{ requestPrototype },
	] = await Promise.all([
		import("@repo/api/orpc/procedures"),
		import("@repo/api/modules/prototypes/lib/prototype-idea"),
		import("@repo/api/modules/prototypes/lib/prototype-runs"),
	]);
	const trimmedIdea = idea?.trim();
	if (trimmedIdea && trimmedIdea.length > MAX_PROTOTYPE_IDEA_CHARS) {
		return errorResult(
			`idea is limited to ${MAX_PROTOTYPE_IDEA_CHARS} characters`,
		);
	}
	try {
		await enforceAiRateLimit(session.userId, GENERATE_RATE_LIMIT_PATH);
		const started = await requestPrototype(
			{
				organizationId: allowed.organizationId,
				userId: session.userId,
				userEmail: session.email,
			},
			{
				projectId,
				storyId: featureId,
				...(trimmedIdea ? { idea: trimmedIdea } : {}),
				acknowledgeStyleDisclosure,
			},
		);
		return jsonResult({
			...started,
			message:
				"Generating in the background, usually a few minutes; poll fabric_get_prototype_run with this runId.",
		});
	} catch (error) {
		return await refusalOf(error);
	}
}

async function handleGetPrototypeRun(
	access: PrototypeToolAccess,
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { projectId, runId } = args;
	if (!nonEmptyString(projectId) || !nonEmptyString(runId)) {
		return errorResult("projectId and runId are required");
	}
	const allowed = gateOutcome(
		await access.resolveGatewayProjectWriteAccessWithHost(
			projectId,
			session,
			"STORY_READ",
		),
		"STORY_READ",
	);
	if (!("organizationId" in allowed)) {
		return allowed;
	}
	const { readPrototypeRun } = await import(
		"@repo/api/modules/prototypes/lib/prototype-runs"
	);
	try {
		const run = await readPrototypeRun(
			{
				organizationId: allowed.organizationId,
				userId: session.userId,
				userEmail: session.email,
			},
			{ projectId, runId },
		);
		// A project connection has no page tools, so it is not sent to one.
		return jsonResult({
			...run,
			...(run.frameId && !session.projectId
				? {
						message:
							"Open the page with fabric_get_frame and this frameId.",
					}
				: {}),
		});
	} catch (error) {
		return await refusalOf(error);
	}
}

export function createPrototypeTools(access: PrototypeToolAccess): ToolFamily {
	return toolFamily(
		PROTOTYPE_TOOL_DEFINITIONS,
		new Map<string, PlatformToolHandler>([
			[
				"fabric_generate_prototype",
				(a, s) => handleGeneratePrototype(access, a, s),
			],
			[
				"fabric_get_prototype_run",
				(a, s) => handleGetPrototypeRun(access, a, s),
			],
		]),
	);
}
