import { getAIModelWithMetadata } from "@repo/ai";
import { findAiUsageLimitError } from "@repo/ai/lib/find-usage-limit-error";
import { generateCrossProjectDraft } from "@repo/ai/lib/prompts/cross-project-draft";
import {
	getOrganizationFlagOverrideUncached,
	hasOrganizationTie,
} from "@repo/database";
import { checkRateLimit, RATE_LIMIT_PRESETS } from "../../../lib/rate-limit";
import {
	CrossProjectAccessError,
	type CrossProjectActor,
	listCrossProjectProjects,
	prepareCrossProjectContext,
} from "./cross-project-context";
import {
	crossProjectDraftActorSchema,
	crossProjectDraftInputSchema,
	crossProjectDraftPageSchema,
} from "./cross-project-draft-contracts";

export type { CrossProjectActor } from "./cross-project-context";
export {
	crossProjectDraftInputSchema,
	crossProjectDraftPageSchema,
} from "./cross-project-draft-contracts";

type DraftRefusalCode =
	| "INVALID_INPUT"
	| "FORBIDDEN"
	| "FEATURE_DISABLED"
	| "RATE_LIMITED";

class CrossProjectDraftError extends Error {
	constructor(readonly code: DraftRefusalCode) {
		super(code);
		this.name = "CrossProjectDraftError";
	}
}

export function crossProjectDraftRefusal(error: unknown): {
	status: 400 | 403 | 404 | 429 | 503;
	code: string;
	message: string;
} {
	if (error instanceof CrossProjectAccessError) {
		return {
			status: 403,
			code: "CONTEXT_ACCESS_CHANGED",
			message: error.message,
		};
	}
	if (error instanceof CrossProjectDraftError) {
		switch (error.code) {
			case "INVALID_INPUT":
				return {
					status: 400,
					code: error.code,
					message:
						"Select two to six distinct projects in one organization and enter a prompt of up to 8000 characters.",
				};
			case "FORBIDDEN":
				return {
					status: 403,
					code: error.code,
					message: "You do not have access to this organization.",
				};
			case "FEATURE_DISABLED":
				return { status: 404, code: error.code, message: "Not found" };
			case "RATE_LIMITED":
				return {
					status: 429,
					code: error.code,
					message: "Too many requests. Please try again shortly.",
				};
			default: {
				const exhaustive: never = error.code;
				return exhaustive;
			}
		}
	}
	const limit = findAiUsageLimitError(error);
	if (limit) {
		return {
			status: 429,
			code: "AI_USAGE_LIMIT_EXCEEDED",
			message: limit.message,
		};
	}
	return {
		status: 503,
		code: "UNAVAILABLE",
		message: "Project context could not be confirmed. Please try again.",
	};
}

async function admitDraftRequest(
	actor: CrossProjectActor,
	operation: "list" | "generate",
) {
	if (!crossProjectDraftActorSchema.safeParse(actor).success) {
		throw new CrossProjectDraftError("INVALID_INPUT");
	}
	const preset =
		operation === "list"
			? RATE_LIMIT_PRESETS.standard
			: RATE_LIMIT_PRESETS.ai;
	const prefix =
		operation === "list" ? "cross-project-picker" : "cross-project-context";
	const rate = await checkRateLimit(
		`${prefix}:${actor.userId}`,
		preset.limit,
		preset.windowMs,
	);
	if (!rate.allowed) {
		throw new CrossProjectDraftError("RATE_LIMITED");
	}
	if (!(await hasOrganizationTie(actor.userId, actor.organizationId))) {
		throw new CrossProjectDraftError("FORBIDDEN");
	}
	const enrolled = await getOrganizationFlagOverrideUncached(
		"CROSS_PROJECT_AI_CONTEXT",
		actor.organizationId,
	);
	if (enrolled !== true) {
		throw new CrossProjectDraftError("FEATURE_DISABLED");
	}
}

export async function listCrossProjectDraftSources(
	actor: CrossProjectActor,
	raw: unknown = {},
) {
	const parsed = crossProjectDraftPageSchema.safeParse(raw);
	if (!parsed.success) {
		throw new CrossProjectDraftError("INVALID_INPUT");
	}
	await admitDraftRequest(actor, "list");
	return {
		...(await listCrossProjectProjects(actor, parsed.data)),
		maxProjects: 6,
	};
}

export async function generateCrossProjectDraftCommand(
	actor: CrossProjectActor,
	raw: unknown,
	options: { browserRequest?: boolean; abortSignal?: AbortSignal } = {},
) {
	const parsed = crossProjectDraftInputSchema.safeParse(raw);
	if (!parsed.success) {
		throw new CrossProjectDraftError("INVALID_INPUT");
	}
	await admitDraftRequest(actor, "generate");
	const { projectIds, prompt } = parsed.data;
	const prepared = await prepareCrossProjectContext(
		actor,
		projectIds,
		prompt,
	);
	const { model, metadata, trackUsage } = await getAIModelWithMetadata(
		{ taskType: "CHAT" },
		options.browserRequest
			? actor
			: { ...actor, planEligible: false, jobType: "public-api" },
	);
	await prepared.assertCurrentAccess();
	const result = await generateCrossProjectDraft({
		model,
		metadata,
		prompt,
		context: prepared.context,
		abortSignal: options.abortSignal,
	});
	trackUsage();
	await prepared.assertCurrentAccess();
	return { text: result.text, sources: prepared.sources };
}
