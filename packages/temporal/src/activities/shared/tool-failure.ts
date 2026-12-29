// Inspect only the tool envelope. A nested document can describe an error
// or have partial coverage while the tool itself succeeded.
export function toolFailure(output: unknown): string | undefined {
	if (!output || typeof output !== "object") {
		return;
	}
	const result = output as Record<string, unknown>;
	if (typeof result.error === "string" && result.error.trim()) {
		return result.error;
	}
	if (result.authorityRequired === true) {
		return "Approval is required.";
	}
	if (
		result.isError === true ||
		result.success === false ||
		result.unavailable === true ||
		(result.error && typeof result.error === "object")
	) {
		return "The tool could not complete this request.";
	}
}
