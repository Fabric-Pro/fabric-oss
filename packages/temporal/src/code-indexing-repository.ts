export const CODE_INDEX_REPOSITORY_NOT_AUTHORIZED =
	"CODE_INDEX_REPOSITORY_NOT_AUTHORIZED";
export const CODE_INDEX_REPOSITORY_TOKEN_MISSING =
	"CODE_INDEX_REPOSITORY_TOKEN_MISSING";
export const NO_CODE_INDEX_REPOSITORY_TOKEN = "No repository token available";

/** Reject URL components that can carry credentials before writing a payload. */
export function isCodeIndexRepositoryUrl(value: string): boolean {
	try {
		const url = new URL(value);
		return (
			url.protocol === "https:" &&
			!url.username &&
			!url.password &&
			!url.search &&
			!url.hash
		);
	} catch {
		return false;
	}
}
