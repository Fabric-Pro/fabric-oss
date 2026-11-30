import { z } from "zod";

const REPOSITORY_DESCRIPTION_MAX = 200;

// One line of plain text: no line breaks, control, or invisible formatting characters.
export const repositoryDescriptionSchema = z
	.string()
	.trim()
	.max(REPOSITORY_DESCRIPTION_MAX)
	.regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u, {
		message: "Description must be a single line of text",
	});

export function normalizeRepositoryDescription(
	value: string | null | undefined,
): string | null {
	return value?.trim() || null;
}
