const MAX_LOG_VALUE_LENGTH = 256;

export interface LogConnection {
	configId: string;
	userId: string;
	organizationId?: string | null;
}

/** Write a single JSON record after the event prefix. */
export function formatLogEvent(
	prefix: string,
	fields: Record<string, string | number | null | undefined>,
): string {
	const json = JSON.stringify(fields, (_key, value: unknown) =>
		typeof value === "string"
			? value.slice(0, MAX_LOG_VALUE_LENGTH)
			: (value ?? null),
	);
	// JSON escapes C0 controls. Escape the remaining controls and line separators.
	return `${prefix} ${json.replace(
		/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
		(character) =>
			character
				.split("")
				.map(
					(unit) =>
						`\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`,
				)
				.join(""),
	)}`;
}
