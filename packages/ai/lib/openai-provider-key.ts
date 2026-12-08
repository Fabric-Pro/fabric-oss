/**
 * Plaintext OpenAI API key resolution for call sites that hit OpenAI's REST
 * API directly or build an OpenAI image client with a tenant key, bypassing
 * the general provider resolver — including text-to-speech and direct image
 * generation.
 *
 * Two things distinguish this from a plain `resolveModelWithCredentials`
 * call:
 *
 *  - It looks up the tenant's OPENAI_DIRECT provider config specifically, via
 *    `getAiProviderApiKeyByProvider`. `resolveModelWithCredentials` resolves
 *    whatever provider the tenant's default model selection picked — which
 *    could be Databricks, Groq, or anything else — and that credential is
 *    never valid for an OpenAI-only endpoint even once decrypted.
 *  - It decrypts the stored key via `resolveProviderApiKey` before returning
 *    it. A provider config's `apiKey` field is the ENCRYPTED value; sending
 *    it straight to OpenAI as a bearer token fails authentication.
 */

import { getAiProviderApiKeyByProvider } from "@repo/database";
import { normalizeAzureEndpoint } from "./azure-foundry-url";
import {
	hasProviderCredentials,
	resolveProviderApiKey,
} from "./databricks-oauth";

/**
 * What a person is told when audio is refused because their organization has no
 * provider key that can serve it. Audio never runs on Fabric's own key, so each
 * surface names the keys that would make it work.
 */
export const AUDIO_PROVIDER_REQUIRED = {
	/** The `fabric_text_to_speech` tool, which calls OpenAI directly. */
	textToSpeech:
		"Voice needs an AI provider for your organization. Add an OpenAI API key in Settings → AI Providers. ChatGPT plans serve text only.",
	/** Parlume speaks through the organization's AI Gateway or OpenAI key. */
	parlumeVoice:
		"Parlume voice needs an AI provider for your organization. Add an OpenAI or Vercel AI Gateway API key in Settings → AI Providers. ChatGPT plans serve text only.",
	/** Transcription runs on the organization's OpenAI or Groq key. */
	transcription:
		"Transcription needs an AI provider for your organization. Add an OpenAI or Groq API key in Settings → AI Providers. ChatGPT plans serve text only.",
} as const;

/**
 * Resolve the plaintext OpenAI API key to use for a direct OpenAI REST call.
 *
 * Only the tenant's own OPENAI_DIRECT provider config counts: there is no
 * fallback to Fabric's platform `OPENAI_API_KEY`. Returns `""` when the
 * tenant has no usable OpenAI credential; each caller provides its own refusal.
 */
export async function resolveOpenAiApiKey({
	userId,
	organizationId,
}: {
	userId: string;
	organizationId?: string | null;
}): Promise<string> {
	const providerConfig = await getAiProviderApiKeyByProvider({
		userId,
		organizationId,
		provider: "OPENAI_DIRECT",
	});

	if (hasProviderCredentials(providerConfig)) {
		// `lenientDecrypt` because `getAiProviderApiKeyByProvider` still
		// returns legacy plaintext keys for rows without `encryptedApiKey`;
		// strict decryption would reject a key the old passthrough sent as-is.
		return await resolveProviderApiKey(providerConfig, {
			lenientDecrypt: true,
		});
	}

	return "";
}

/**
 * Why a meeting recording in a connected folder was not transcribed when the
 * organization has no key that can do it (Fizzy #3634).
 */
export const RECORDING_TRANSCRIPTION_KEY_REQUIRED =
	"Transcribing recordings needs an OpenAI or Groq key in the organization's AI settings.";

/** The provider and plaintext key a meeting recording is transcribed with. */
export interface RecordingTranscriptionProvider {
	provider: "openai" | "groq";
	apiKey: string;
	/** An OpenAI-compatible endpoint the organization configured, if any. */
	baseUrl: string | null;
}

/**
 * The key a connected folder's meeting recordings are transcribed with
 * (Fizzy #3634): the organization's own OpenAI key, otherwise its own Groq key.
 *
 * Looked up by provider name, unlike `transcribeAudio`'s resolver, which takes
 * whatever provider the organization's default is and would send a key of
 * another vendor to OpenAI. Never a person's own key, so a folder's backfill
 * is not charged to whoever connected it, and never Fabric's. Null when the
 * organization has neither, or there is no organization.
 */
export async function resolveRecordingTranscriptionProvider({
	userId,
	organizationId,
}: {
	userId: string;
	organizationId?: string | null;
}): Promise<RecordingTranscriptionProvider | null> {
	if (!organizationId) {
		return null;
	}
	for (const [stored, provider] of [
		["OPENAI_DIRECT", "openai"],
		["GROQ", "groq"],
	] as const) {
		const config = await getAiProviderApiKeyByProvider({
			userId,
			organizationId,
			provider: stored,
		});
		if (
			config.source !== "organization" ||
			!hasProviderCredentials(config)
		) {
			continue;
		}
		const apiKey = await resolveProviderApiKey(config, {
			lenientDecrypt: true,
		});
		if (apiKey) {
			return { provider, apiKey, baseUrl: config.baseUrl || null };
		}
	}
	return null;
}

/**
 * The tenant's Azure AI Foundry resource and its plaintext key, for a direct
 * call to the resource's OpenAI v1 API (Parlume's realtime voice). Only an
 * API key counts: Azure has no service-principal sign-in here. Null when the
 * tenant has no Azure AI Foundry provider with an endpoint and a key.
 */
export async function resolveAzureOpenAiResource({
	userId,
	organizationId,
}: {
	userId: string;
	organizationId?: string | null;
}): Promise<{ origin: string; apiKey: string } | null> {
	const providerConfig = await getAiProviderApiKeyByProvider({
		userId,
		organizationId,
		provider: "AZURE_AI_FOUNDRY",
	});
	if (!providerConfig.apiKey || !providerConfig.baseUrl) {
		return null;
	}
	return {
		origin: normalizeAzureEndpoint(providerConfig.baseUrl).origin,
		apiKey: await resolveProviderApiKey(providerConfig, {
			lenientDecrypt: true,
		}),
	};
}
