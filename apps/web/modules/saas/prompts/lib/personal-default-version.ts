import { orpcClient } from "@shared/lib/orpc-client";

/**
 * Which version a personal default should point at.
 *
 * A personal default carries no organization and applies in every context the
 * user works in, so organization content cannot back one directly, and the
 * bind procedure refuses it. Choosing an organization prompt "just for me"
 * copies that exact version into the user's own prompts first, and the copy is
 * what gets bound. A system or personal prompt is bound as it is.
 */

type PromptScope = "SYSTEM" | "ORG" | "USER";

/** Whether a personal default for a prompt of this tier binds a copy. */
export function personalDefaultCopiesPrompt(
	promptScope: PromptScope | undefined,
): boolean {
	return promptScope === "ORG";
}

export async function resolvePersonalDefaultVersion({
	promptId,
	promptVersionId,
	promptScope,
	organizationId,
}: {
	promptId: string;
	promptVersionId: string;
	promptScope: PromptScope | undefined;
	/** The organization that owns the prompt. The copy itself is personal;
	 *  this only lets the server confirm the user may read the source. */
	organizationId: string | null;
}): Promise<string> {
	if (!personalDefaultCopiesPrompt(promptScope)) {
		return promptVersionId;
	}

	const copy = await orpcClient.prompts.fork.fork({
		sourcePromptId: promptId,
		sourceVersionId: promptVersionId,
		targetScope: "USER",
		organizationId,
	});
	if (typeof copy?.versionId !== "string") {
		throw new Error(
			"The organization prompt has no content to copy to My prompts",
		);
	}
	return copy.versionId;
}
