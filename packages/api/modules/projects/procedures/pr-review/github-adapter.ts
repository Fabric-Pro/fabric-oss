/**
 * How a GitHub `pull_request` delivery authenticates and what it asks for.
 *
 * GitHub signs the raw body with the project's secret (HMAC-SHA256 in
 * `X-Hub-Signature-256`), so authentication is a signature check over the exact
 * bytes received.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import {
	REVIEWED_ACTIONS,
	repositoryUrlCandidates,
} from "./github-pull-request-webhook";
import type { PullRequestWebhookAdapter } from "./pull-request-webhook-core";

/**
 * Constant-time HMAC check against every secret currently valid for the project
 * — the live one, plus the previous one while its rotation window is open.
 */
function verifies(
	signatureHeader: string,
	rawBody: string,
	secrets: readonly string[],
): boolean {
	const normalized = signatureHeader.replace(/^sha256=/i, "").trim();
	if (!/^[a-f0-9]{64}$/i.test(normalized)) {
		return false;
	}
	const provided = Buffer.from(normalized, "hex");
	return secrets.some((secret) => {
		const expected = createHmac("sha256", secret).update(rawBody).digest();
		return timingSafeEqual(provided, expected);
	});
}

type PullRequestEvent = {
	action?: string;
	number?: number;
	pull_request?: {
		number?: number;
		draft?: boolean;
		head?: { sha?: string };
	};
	repository?: {
		clone_url?: string;
		html_url?: string;
		full_name?: string;
	};
};

function isPullRequestEvent(payload: unknown): payload is PullRequestEvent {
	return typeof payload === "object" && payload !== null;
}

export function githubPullRequestAdapter(params: {
	signatureHeader: string;
	eventName: string;
	deliveryId: string | null;
	rawBody: string;
	payload: unknown;
}): PullRequestWebhookAdapter {
	return {
		provider: "GITHUB",
		eventType: params.eventName || "unknown",
		deliveryId: params.deliveryId,
		authenticate: (secrets) =>
			verifies(params.signatureHeader, params.rawBody, secrets)
				? null
				: "invalid-signature",
		classify: () => {
			if (params.eventName !== "pull_request") {
				return {
					kind: "skip",
					status: 200,
					reason: "not-a-pull-request-event",
				};
			}
			const event: PullRequestEvent = isPullRequestEvent(params.payload)
				? params.payload
				: {};
			const prNumber = event.pull_request?.number ?? event.number ?? null;
			const headSha = event.pull_request?.head?.sha ?? null;
			const repoLabel = event.repository?.full_name ?? null;
			if (!event.action || !REVIEWED_ACTIONS.has(event.action)) {
				return {
					kind: "skip",
					status: 200,
					reason: "action-not-reviewed",
					prNumber,
					headSha,
					repoLabel,
				};
			}
			if (event.pull_request?.draft) {
				return {
					kind: "skip",
					status: 200,
					reason: "draft",
					prNumber,
					headSha,
					repoLabel,
				};
			}
			if (!prNumber) {
				return {
					kind: "skip",
					status: 400,
					reason: "no-pull-request-number",
				};
			}
			const repositoryUrls = repositoryUrlCandidates(event.repository);
			if (repositoryUrls.length === 0) {
				return {
					kind: "skip",
					status: 400,
					reason: "no-repository-url",
					prNumber,
				};
			}
			return {
				kind: "review",
				prNumber,
				headSha,
				repoLabel,
				repositoryUrls,
			};
		},
	};
}
