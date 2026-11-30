import { describe, expect, it } from "vitest";
import {
	PARLUME_MODE_REFUSALS,
	PARLUME_OPERATING_MODES,
	type ParlumeCapability,
	type ParlumeOperatingMode,
	parlumeModeAllows,
	parlumeReadyFor,
} from "./parlume-mode";

describe("parlumeModeAllows", () => {
	it.each<[ParlumeOperatingMode, ParlumeCapability, boolean]>([
		["NOTES", "answers", false],
		["NOTES", "speech", false],
		["NOTES", "suggestions", false],
		["NOTES", "warmup", false],
		["LISTEN", "answers", true],
		["LISTEN", "speech", false],
		["LISTEN", "suggestions", true],
		["LISTEN", "warmup", true],
		["VOICE", "answers", true],
		["VOICE", "speech", true],
		["VOICE", "suggestions", true],
		["VOICE", "warmup", true],
	])("%s allows %s: %s", (mode, capability, allowed) => {
		expect(parlumeModeAllows(mode, capability)).toBe(allowed);
	});

	it("lists the modes cheapest first, each allowing what the one before it does", () => {
		expect(PARLUME_OPERATING_MODES).toEqual(["NOTES", "LISTEN", "VOICE"]);
		const capabilities: ParlumeCapability[] = [
			"answers",
			"speech",
			"suggestions",
			"warmup",
		];
		expect(Object.keys(PARLUME_MODE_REFUSALS).sort()).toEqual(
			[...capabilities].sort(),
		);
		for (const [index, mode] of PARLUME_OPERATING_MODES.entries()) {
			const previous = PARLUME_OPERATING_MODES[index - 1];
			if (!previous) {
				continue;
			}
			for (const capability of capabilities) {
				if (parlumeModeAllows(previous, capability)) {
					expect(parlumeModeAllows(mode, capability)).toBe(true);
				}
			}
		}
	});
});

describe("parlumeReadyFor", () => {
	function readiness(
		overrides: Partial<{
			meetingBot: boolean;
			voice: boolean;
			platform: boolean;
		}> = {},
	) {
		const ready = {
			meetingBot: true,
			voice: true,
			platform: true,
			...overrides,
		};
		return {
			meetingBot: { ready: ready.meetingBot },
			voice: { ready: ready.voice },
			platform: { ready: ready.platform },
		};
	}

	it.each<[ParlumeOperatingMode, boolean]>([
		["NOTES", true],
		["LISTEN", true],
		["VOICE", false],
	])("%s without a voice provider is ready: %s", (mode, ready) => {
		expect(parlumeReadyFor(readiness({ voice: false }), mode)).toBe(ready);
	});

	it.each(PARLUME_OPERATING_MODES)(
		"%s needs the meeting bot and the media bridge",
		(mode) => {
			expect(parlumeReadyFor(readiness(), mode)).toBe(true);
			expect(
				parlumeReadyFor(readiness({ meetingBot: false }), mode),
			).toBe(false);
			expect(parlumeReadyFor(readiness({ platform: false }), mode)).toBe(
				false,
			);
		},
	);
});
