/**
 * Transcribing a meeting recording's audio piece with an organization's own
 * OpenAI or Groq key, keeping Whisper's timed segments (Fizzy #3634).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { logAiUsageAsync, getRAGProviderConfig, createGroq, createOpenAI } =
	vi.hoisted(() => {
		const transcriptionModel = (provider: string) =>
			vi.fn((modelId: string) => ({ provider, modelId }));
		return {
			logAiUsageAsync: vi.fn(),
			getRAGProviderConfig: vi.fn(),
			createGroq: vi.fn(() => ({
				transcription: transcriptionModel("groq"),
			})),
			createOpenAI: vi.fn(() => ({
				transcription: transcriptionModel("openai"),
			})),
		};
	});

vi.mock("@repo/database", () => ({ logAiUsageAsync }));
vi.mock("@repo/ai", async () => {
	const { AUDIO_PROVIDER_REQUIRED } = await vi.importActual<
		typeof import("@repo/ai/lib/openai-provider-key")
	>("@repo/ai/lib/openai-provider-key");
	class AIProviderNotConfiguredError extends Error {}
	return {
		AIProviderNotConfiguredError,
		AUDIO_PROVIDER_REQUIRED,
		getRAGProviderConfig,
	};
});
vi.mock("@repo/observability", () => ({
	withProviderBreaker: (
		_provider: string,
		_surface: string,
		fn: () => Promise<unknown>,
	) => fn(),
}));
vi.mock("@ai-sdk/groq", () => ({ createGroq }));
vi.mock("@ai-sdk/openai", () => ({ createOpenAI }));
vi.mock("ai", () => ({ transcribe: vi.fn() }));
vi.mock("../executor", () => ({
	getFabricAIMode: () => "hybrid",
	executeFabricPattern: vi.fn(),
}));

import { transcribe } from "ai";
import { transcribeAudio, transcribeAudioWithProvider } from "../transcription";

const AUDIO = new Uint8Array([1, 2, 3]);
const USER = { userId: "user-1", organizationId: "org-1", projectId: "p-1" };
const SEGMENTS = [
	{ text: " Hello there.", startSecond: 0.5, endSecond: 2 },
	{ text: " Next point.", startSecond: 2.5, endSecond: 4 },
];

function sdkResult(overrides: Record<string, unknown> = {}) {
	return {
		text: "Hello there. Next point.",
		segments: SEGMENTS,
		language: "en",
		durationInSeconds: 4,
		warnings: [],
		responses: [],
		providerMetadata: {},
		...overrides,
	} as unknown as Awaited<ReturnType<typeof transcribe>>;
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("transcribeAudioWithProvider", () => {
	it("transcribes with whisper-1 on the organization's OpenAI key and keeps the segments", async () => {
		vi.mocked(transcribe).mockResolvedValue(sdkResult());

		const result = await transcribeAudioWithProvider(AUDIO, {
			provider: "openai",
			apiKey: "sk-org",
			baseUrl: "https://proxy.example.test/v1",
			userContext: USER,
		});

		expect(createOpenAI).toHaveBeenCalledWith({
			apiKey: "sk-org",
			baseURL: "https://proxy.example.test/v1",
		});
		const call = vi.mocked(transcribe).mock.calls[0]?.[0];
		expect(call?.model).toEqual({
			provider: "openai",
			modelId: "whisper-1",
		});
		expect(call?.providerOptions).toBeUndefined();
		expect(result).toMatchObject({
			success: true,
			transcript: "Hello there. Next point.",
			segments: SEGMENTS,
			metadata: { model: "openai/whisper-1", language: "en" },
		});
	});

	it("asks Groq for verbose JSON, so its answer has segments too", async () => {
		vi.mocked(transcribe).mockResolvedValue(sdkResult());

		await transcribeAudioWithProvider(AUDIO, {
			provider: "groq",
			apiKey: "gsk-org",
			userContext: USER,
		});

		expect(createGroq).toHaveBeenCalledWith({ apiKey: "gsk-org" });
		const call = vi.mocked(transcribe).mock.calls[0]?.[0];
		expect(call?.model).toEqual({
			provider: "groq",
			modelId: "whisper-large-v3-turbo",
		});
		expect(call?.providerOptions).toEqual({
			groq: { responseFormat: "verbose_json" },
		});
	});

	it("hands the caller's cancellation to the request", async () => {
		vi.mocked(transcribe).mockResolvedValue(sdkResult());
		const cancel = new AbortController();

		await transcribeAudioWithProvider(AUDIO, {
			provider: "openai",
			apiKey: "sk-org",
			userContext: USER,
			abortSignal: cancel.signal,
		});

		expect(vi.mocked(transcribe).mock.calls[0]?.[0].abortSignal).toBe(
			cancel.signal,
		);
	});

	it("logs one usage row against the organization", async () => {
		vi.mocked(transcribe).mockResolvedValue(sdkResult());

		await transcribeAudioWithProvider(AUDIO, {
			provider: "groq",
			apiKey: "gsk-org",
			userContext: USER,
		});

		expect(logAiUsageAsync).toHaveBeenCalledTimes(1);
		expect(logAiUsageAsync.mock.calls[0]?.[0]).toMatchObject({
			userId: "user-1",
			organizationId: "org-1",
			projectId: "p-1",
			provider: "GROQ",
			providerModelId: "groq/whisper-large-v3-turbo",
			success: true,
		});
	});

	it("throws the provider's own error, after logging the failed call", async () => {
		const refused = Object.assign(new Error("Incorrect API key provided"), {
			statusCode: 401,
		});
		vi.mocked(transcribe).mockRejectedValue(refused);

		await expect(
			transcribeAudioWithProvider(AUDIO, {
				provider: "openai",
				apiKey: "sk-bad",
				userContext: USER,
			}),
		).rejects.toBe(refused);
		expect(logAiUsageAsync.mock.calls[0]?.[0]).toMatchObject({
			success: false,
			errorMessage: "Incorrect API key provided",
		});
	});

	it("never looks up the organization's default provider", async () => {
		vi.mocked(transcribe).mockResolvedValue(sdkResult());

		await transcribeAudioWithProvider(AUDIO, {
			provider: "openai",
			apiKey: "sk-org",
			userContext: USER,
		});

		expect(getRAGProviderConfig).not.toHaveBeenCalled();
	});
});

describe("transcribeAudio returns segments too", () => {
	it("passes the SDK's segments through", async () => {
		getRAGProviderConfig.mockResolvedValue({
			apiKey: "sk",
			provider: "OPENAI_DIRECT",
			baseUrl: null,
			enabledProviders: [],
		});
		vi.mocked(transcribe).mockResolvedValue(sdkResult());

		const result = await transcribeAudio(Buffer.from("audio"), "a.mp3", {
			model: "openai/whisper-1",
			userContext: USER,
		});

		expect(result.segments).toEqual(SEGMENTS);
	});
});
