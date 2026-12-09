import { unwrapPmSyncError } from "./pm-sync-error-unwrap";

/**
 * What a failed prototype run stores, as opposed to what it logs (Fizzy #2611).
 *
 * The stored message is shown to the person who asked for the prototype, so
 * it is always authored here and chosen by the failure's type, never the
 * provider's or driver's own words; those go to the operator log. Same rule
 * and the same fail-closed fallback as `publishingFailureDetail`.
 */

export const PROTOTYPE_FAILURE_TYPES = {
	notPlaceable: "PROTOTYPE_NOT_PLACEABLE",
	storyUnavailable: "PROTOTYPE_STORY_UNAVAILABLE",
	basePageUnavailable: "PROTOTYPE_BASE_PAGE_UNAVAILABLE",
	emptyPage: "PrototypeGenerationEmptyError",
	streamFailed: "PrototypeGenerationFailedError",
} as const;

export const PROTOTYPE_VALIDATION_FAILED_MESSAGE =
	"The generated prototype did not pass the page checks, even after one repair. Generate again, or describe the idea in more detail.";

const AUTHORED_MESSAGE: ReadonlyMap<string, string> = new Map([
	[
		"AiUsageLimitExceededError",
		"Your organization's AI usage limit is reached. Generate again once it resets.",
	],
	[
		"AIProviderNotConfiguredError",
		"No AI provider is configured for your organization.",
	],
	[
		"SubscriptionPlanExhaustedError",
		"Your ChatGPT plan has no usage left in this window. Generate again once it resets.",
	],
	[
		"ChatGptPlanAuthError",
		"Your ChatGPT plan sign-in needs to be renewed before Fabric can generate with it.",
	],
	[
		"ChatGptPlanModelNotServedError",
		"Your ChatGPT plan does not serve the model this generation needs. Ask an admin to choose another model.",
	],
	[
		PROTOTYPE_FAILURE_TYPES.notPlaceable,
		"You can no longer add pages to this project.",
	],
	[
		PROTOTYPE_FAILURE_TYPES.storyUnavailable,
		"The feature this prototype was for is no longer in the project.",
	],
	[
		PROTOTYPE_FAILURE_TYPES.basePageUnavailable,
		"The page this version was for was deleted, or it is no longer yours to change.",
	],
	[
		PROTOTYPE_FAILURE_TYPES.emptyPage,
		"The AI model returned nothing; try again.",
	],
	[
		PROTOTYPE_FAILURE_TYPES.streamFailed,
		"The AI model stopped before finishing. Try again.",
	],
]);

const NEUTRAL =
	"Prototype generation failed. The reason is recorded in the run log.";

export interface PrototypeFailureDetail {
	/** Authored here. Safe to store on the run and show. */
	message: string;
	errorClass: string;
	/** The unwrapped reason, for the operator log only. */
	detail: string;
}

export function prototypeFailureDetail(error: unknown): PrototypeFailureDetail {
	const { message: detail, errorClass } = unwrapPmSyncError(error);
	return {
		message: AUTHORED_MESSAGE.get(errorClass) ?? NEUTRAL,
		errorClass,
		detail,
	};
}
