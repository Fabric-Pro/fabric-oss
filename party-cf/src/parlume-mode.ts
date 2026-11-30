// What Parlume may do in a meeting in each operating mode, fixed when it
// joined. This mirrors packages/utils/lib/parlume-mode.ts, which the bridge
// cannot import: change the two together. Fabric's routes refuse whatever a
// mode leaves out; the bridge checks the same table before it starts any of
// that work. Joining, the join notice, the chat controls, transcription,
// pause, the idle leave and the cap warnings are in every mode.

export type ParlumeOperatingMode = "NOTES" | "LISTEN" | "VOICE";

export type ParlumeCapability =
	/** Answer a request: said after the wake phrase or typed in the meeting chat. */
	| "answers"
	/** Speak in the meeting: a spoken answer, the realtime voice, or a post read aloud. */
	| "speech"
	/** Unprompted suggestions, while the session's own switch allows them. */
	| "suggestions";

const ALLOWED: Record<ParlumeCapability, ReadonlySet<ParlumeOperatingMode>> = {
	answers: new Set(["LISTEN", "VOICE"]),
	speech: new Set(["VOICE"]),
	suggestions: new Set(["LISTEN", "VOICE"]),
};

/** Whether a session in `mode` may use `capability`. */
export function parlumeModeAllows(
	mode: ParlumeOperatingMode,
	capability: ParlumeCapability,
): boolean {
	return ALLOWED[capability].has(mode);
}

/**
 * The mode Fabric's `verify-stream` names. A Fabric that predates modes sends
 * none, and its sessions keep what they always did: VOICE.
 */
export function parseParlumeMode(value: unknown): ParlumeOperatingMode {
	return value === "NOTES" || value === "LISTEN" ? value : "VOICE";
}

/** The reply to a request typed in the chat of a meeting Parlume only takes notes in. */
export const PARLUME_NOTES_ONLY_LINE =
	"**Notes only** · I'm only taking notes in this meeting, so I don't answer requests.";
