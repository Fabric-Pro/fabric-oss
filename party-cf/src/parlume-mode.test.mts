import assert from "node:assert/strict";
import test from "node:test";
import {
	connectedMeeting,
	control,
	flush,
	plain,
	say,
	sleep,
} from "./parlume-meeting-harness.mts";
import { loadParlumeModule } from "./parlume-test-runtime.mts";

// What Parlume does in a meeting in each operating mode: NOTES only keeps the
// transcript, LISTEN also answers in the chat, VOICE also speaks.

type Mode = "NOTES" | "LISTEN" | "VOICE";
type Harness = Awaited<ReturnType<typeof connectedMeeting>>;

const { parlumeModeAllows, parseParlumeMode } = loadParlumeModule(
	"./parlume-mode.ts",
	async () => Response.json({}),
) as {
	parlumeModeAllows(mode: Mode, capability: string): boolean;
	parseParlumeMode(value: unknown): Mode;
};

const { parseParlumeVerifiedStream } = loadParlumeModule(
	"./parlume-bridge-state.ts",
	async () => Response.json({}),
) as {
	parseParlumeVerifiedStream(
		data: unknown,
		stream: { sessionId: string; botId: string },
	): { bridge: { mode?: Mode } } | null;
};

const verifiedWith = (extra: Record<string, unknown>) =>
	parseParlumeVerifiedStream(
		{
			valid: true,
			hardStopAt: new Date(Date.now() + 3_600_000).toISOString(),
			streamGeneration: 1,
			...extra,
		},
		{ sessionId: "session-1", botId: "bot-1" },
	);

const turns = (harness: Harness) =>
	harness.requests.filter((r) => r.path.endsWith("/turns"));

const chatPosts = (harness: Harness) =>
	harness.requests
		.filter((r) => r.path.endsWith("/chat"))
		.map((r) => String(r.body.message));

async function until(condition: () => boolean, ms = 2_000) {
	for (let waited = 0; waited < ms && !condition(); waited += 20) {
		await sleep(20);
	}
}

function hearSpoken(harness: Harness, transcript: string) {
	harness.flux.turn({
		event: "EndOfTurn",
		turn_index: 0,
		audio_window_start: 0.01,
		audio_window_end: 0.05,
		transcript,
	});
}

function typed(harness: Harness, id: string, text: string) {
	return harness.bridge.onRequest(
		control("chat-message", {
			id,
			text,
			senderName: "Dev One",
			senderId: "participant-1",
			toBot: false,
			timestampMs: Date.now(),
		}),
	);
}

test("the bridge's mode table matches Fabric's: notes only allows none, listen all but speech, voice all", () => {
	const table = Object.fromEntries(
		(["NOTES", "LISTEN", "VOICE"] as const).map((mode) => [
			mode,
			["answers", "speech", "suggestions"].filter((capability) =>
				parlumeModeAllows(mode, capability),
			),
		]),
	);
	assert.deepEqual(plain(table), {
		NOTES: [],
		LISTEN: ["answers", "suggestions"],
		VOICE: ["answers", "speech", "suggestions"],
	});
});

test("a verified stream keeps the mode Fabric names, and one Fabric names none of, or one it does not know, is VOICE", () => {
	assert.equal(verifiedWith({ mode: "NOTES" })?.bridge.mode, "NOTES");
	assert.equal(verifiedWith({ mode: "LISTEN" })?.bridge.mode, "LISTEN");
	assert.equal(verifiedWith({ mode: "VOICE" })?.bridge.mode, "VOICE");
	assert.equal(verifiedWith({})?.bridge.mode, "VOICE");
	assert.equal(verifiedWith({ mode: "SHOUT" })?.bridge.mode, "VOICE");
	assert.equal(parseParlumeMode(undefined), "VOICE");
});

test("a stream verified in notes-only mode keeps it in the bridge's storage", async () => {
	const harness = await connectedMeeting({ mode: "NOTES" });
	assert.equal((harness.data.get("bridge") as { mode?: Mode }).mode, "NOTES");
	await harness.bridge.onClose(harness.bot, 1000, "done");
});

for (const [mode, asks] of [
	["NOTES", false],
	["LISTEN", false],
	["VOICE", true],
] as const) {
	test(`a ${mode} meeting ${asks ? "asks" : "never asks"} Fabric for a realtime voice`, async () => {
		const harness = await connectedMeeting({ realtime: true, mode });
		await sleep(50);
		await flush();

		assert.equal(
			harness.requests.some((r) => r.path.endsWith("/realtime-session")),
			asks,
		);
		await harness.bridge.onClose(harness.bot, 1000, "done");
	});
}

test("in notes-only mode a spoken request is kept in the transcript and starts no turn", async () => {
	const harness = await connectedMeeting({ mode: "NOTES" });

	hearSpoken(harness, "Hey Fabric, what is the plan?");
	await sleep(700);
	await flush();

	const segment = harness.requests.find((r) => r.path.endsWith("/segments"));
	assert.equal(segment?.body.text, "Hey Fabric, what is the plan?");
	assert.equal(turns(harness).length, 0);
	assert.equal(harness.auraCalls.length, 0);
	await harness.bridge.onClose(harness.bot, 1000, "done");
});

test("in notes-only mode a bare wake phrase arms nothing for the request after it", async () => {
	const harness = await connectedMeeting({ mode: "NOTES" });

	hearSpoken(harness, "Hey Fabric.");
	await sleep(50);
	await flush();

	assert.equal(harness.data.has("wakeArm"), false);
	hearSpoken(harness, "What is the plan?");
	await sleep(700);
	assert.equal(turns(harness).length, 0);
	await harness.bridge.onClose(harness.bot, 1000, "done");
});

test("in listen mode a spoken request is answered in the chat, on the current voice generation, and nothing is said", async () => {
	const harness = await connectedMeeting({ mode: "LISTEN" });

	hearSpoken(harness, "Hey Fabric, what is the plan?");
	await until(() => turns(harness).length > 0);

	const turn = turns(harness)[0]?.body;
	assert.equal(turn?.text, "what is the plan?");
	assert.equal(turn?.replyChannel, "CHAT");
	assert.equal(turn?.voiceGeneration, 0);
	assert.equal(harness.auraCalls.length, 0);
	await harness.bridge.onClose(harness.bot, 1000, "done");
});

test("in voice mode, and with no mode from Fabric, a spoken request is answered aloud", async () => {
	for (const mode of ["VOICE", undefined] as const) {
		const harness = await connectedMeeting({ mode });

		hearSpoken(harness, "Hey Fabric, what is the plan?");
		await until(() => turns(harness).length > 0);

		assert.equal(turns(harness)[0]?.body.replyChannel, "VOICE");
		await harness.bridge.onClose(harness.bot, 1000, "done");
	}
});

test("in notes-only mode a typed request is kept as a chat line, starts no turn and gets the notes-only line", async () => {
	const harness = await connectedMeeting({ mode: "NOTES" });

	await typed(harness, "msg_1", "@Fabric Parlume what changed?");
	await flush();
	await flush();
	await sleep(20);

	const kept = harness.requests.find(
		(r) => r.path.endsWith("/segments") && r.body.chatMessageId === "msg_1",
	);
	assert.equal(kept?.body.source, "CHAT");
	assert.equal(turns(harness).length, 0);
	assert.ok(
		chatPosts(harness).some((message) =>
			message.includes("I'm only taking notes in this meeting"),
		),
	);
	await harness.bridge.onClose(harness.bot, 1000, "done");
});

test("in notes-only mode a typed pause still pauses Parlume", async () => {
	const harness = await connectedMeeting({ mode: "NOTES" });

	await typed(harness, "msg_pause", "@Fabric Parlume pause");
	await until(() =>
		chatPosts(harness).some((message) =>
			message.includes("Listening paused"),
		),
	);

	assert.ok(
		chatPosts(harness).some((message) =>
			message.includes("Listening paused"),
		),
	);
	assert.equal(turns(harness).length, 0);
	await harness.bridge.onClose(harness.bot, 1000, "done");
});

test("in listen mode a typed request that asks to be said aloud is answered in the chat", async () => {
	const harness = await connectedMeeting({ mode: "LISTEN" });

	await typed(harness, "msg_1", "@Fabric Parlume tell everyone what changed");
	await until(() => turns(harness).length > 0);

	const turn = turns(harness)[0]?.body;
	assert.equal(turn?.replyChannel, "CHAT");
	assert.equal(turn?.chatMessageId, "msg_1");
	assert.equal(turn?.voiceGeneration, 0);
	await harness.bridge.onClose(harness.bot, 1000, "done");
});

for (const mode of ["NOTES", "LISTEN"] as const) {
	test(`in ${mode} mode a reply sent to be said is refused before Aura is asked`, async () => {
		const harness = await connectedMeeting({ mode });

		const response = await harness.bridge.onRequest(
			say(["The plan is ready."]),
		);

		assert.deepEqual(plain(await response.json()), {
			played: false,
			interrupted: true,
			heard: 0,
			stopped: "mode",
		});
		assert.equal(harness.auraCalls.length, 0);
		await harness.bridge.onClose(harness.bot, 1000, "done");
	});
}

for (const [mode, moves] of [
	["NOTES", false],
	["LISTEN", true],
] as const) {
	test(`in ${mode} mode speech ${moves ? "brings" : "never brings"} a suggestion pass forward, even when the session's switch is on`, async () => {
		const harness = await connectedMeeting({
			mode,
			suggestionsEnabled: true,
		});
		const accessCheck = harness.alarms.at(-1);

		hearSpoken(harness, "We still need an export.");
		await sleep(20);
		await flush();
		hearSpoken(harness, "Nobody owns it yet.");
		await sleep(20);
		await flush();

		assert.equal(harness.alarms.at(-1) !== accessCheck, moves);
		await harness.bridge.onClose(harness.bot, 1000, "done");
	});
}
