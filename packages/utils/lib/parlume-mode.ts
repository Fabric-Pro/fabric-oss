/**
 * What Parlume may do in a meeting in each operating mode. The mode is fixed
 * when Parlume joins. Fabric's web routes refuse whatever a session's mode
 * leaves out before any of its processing starts, so this table is the one
 * rule every path asks; the media bridge keeps its own copy of it.
 */

/** Cheapest first: each mode adds to the one before it. */
export const PARLUME_OPERATING_MODES = ["NOTES", "LISTEN", "VOICE"] as const;

export type ParlumeOperatingMode = (typeof PARLUME_OPERATING_MODES)[number];

/**
 * What a mode can leave out. Joining, the join notice, the chat controls
 * (pause, resume, confidential, stop), transcription and the notes after the
 * meeting are in every mode, so they are not capabilities here.
 */
export type ParlumeCapability =
	/** Answer a request: said after the wake phrase, typed in the meeting chat, or asked on the Parlume page. */
	| "answers"
	/** Speak in the meeting: a spoken answer, the realtime voice, or a post or suggestion read aloud. */
	| "speech"
	/** Unprompted suggestions and the "Since last time" recap, while the session's own switch allows them. */
	| "suggestions"
	/** Warm the runtime and the project's context ahead of the first answer. */
	| "warmup";

const ALLOWED: Record<ParlumeCapability, ReadonlySet<ParlumeOperatingMode>> = {
	answers: new Set(["LISTEN", "VOICE"]),
	speech: new Set(["VOICE"]),
	suggestions: new Set(["LISTEN", "VOICE"]),
	warmup: new Set(["LISTEN", "VOICE"]),
};

/** Whether a session in `mode` may use `capability`. */
export function parlumeModeAllows(
	mode: ParlumeOperatingMode,
	capability: ParlumeCapability,
): boolean {
	return ALLOWED[capability].has(mode);
}

/**
 * Whether Parlume can join a meeting in `mode`. Every mode needs the meeting
 * bot and the media bridge; only a mode that speaks needs an AI provider for
 * the voice. Transcription is the bridge's own, so it needs no provider.
 */
export function parlumeReadyFor(
	readiness: {
		meetingBot: { ready: boolean };
		voice: { ready: boolean };
		platform: { ready: boolean };
	},
	mode: ParlumeOperatingMode,
): boolean {
	return (
		readiness.meetingBot.ready &&
		readiness.platform.ready &&
		(readiness.voice.ready || !parlumeModeAllows(mode, "speech"))
	);
}

/** Why a request for a capability the session's mode leaves out is refused. */
export const PARLUME_MODE_REFUSALS: Record<ParlumeCapability, string> = {
	answers:
		"Parlume is only taking notes in this meeting, so it does not answer requests.",
	speech: "Parlume does not speak in this meeting: it was invited to take notes or to answer in text only.",
	suggestions:
		"Parlume is only taking notes in this meeting, so it makes no suggestions.",
	warmup: "Parlume is only taking notes in this meeting.",
};
