/**
 * The result of Parlume's setup check of who a Teams meeting invites, shared
 * by the server that makes it and the browser that shows it. No server
 * imports.
 */

export type ParlumeAudienceIncompleteReason =
	| "channel"
	| "not_found"
	| "lookup_failed"
	| "too_many";

export type ParlumeAudienceRestriction = {
	name: string;
	reason: "no_access" | "external";
};

export type ParlumeAudienceAssessment = {
	/** False when someone who may read the meeting chat could not be checked. */
	complete: boolean;
	incompleteReason: ParlumeAudienceIncompleteReason | null;
	/** Invited people Parlume would leave the meeting for. */
	restricted: ParlumeAudienceRestriction[];
	/** How many invited people were checked. */
	checked: number;
};

export function incompleteParlumeAudience(
	incompleteReason: ParlumeAudienceIncompleteReason,
): ParlumeAudienceAssessment {
	return { complete: false, incompleteReason, restricted: [], checked: 0 };
}
