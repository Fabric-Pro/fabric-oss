/**
 * Review a pull request for ONE named project, authenticated by that project's
 * own secret.
 *
 * This exists because the shared endpoint cannot answer the question it needs to
 * answer. `POST /api/webhooks/github/pull-request` verifies one deployment-wide
 * `GITHUB_WEBHOOK_SECRET`, and the setup instructions give that secret to every
 * customer admin who connects a repository. A signed delivery therefore proves
 * only that SOMEBODY with the deployment secret sent it — not which tenant it
 * belongs to — while the repository URL it names is attacker-chosen. The shared
 * handler resolved that URL to every project that had ever connected it, in any
 * tenant, and started a run in each.
 *
 * Addressing the delivery to a project removes the question rather than
 * answering it:
 *
 *  - **The project is in the URL**, so nothing is resolved from attacker-chosen
 *    content. A delivery cannot reach a project it was not sent to.
 *  - **The secret is the project's own**, from `ProjectQaWebhook` — the same
 *    per-project secret, rotation window and expiry the CI-results webhook
 *    already uses, rather than a second mechanism to keep in step.
 *  - **The repository still has to match.** A valid secret for project A cannot
 *    review a repository A never connected.
 *
 * Everything else matches the shared endpoint deliberately: the same actions,
 * the same draft rule, always 200 to the sender unless the signature itself is
 * wrong, and the work scheduled after the response.
 *
 * The steps are shared with Azure DevOps in `pull-request-webhook-core.ts`;
 * what is GitHub's own — the signature and the `pull_request` payload — is in
 * `github-adapter.ts`.
 */

import { githubPullRequestAdapter } from "./github-adapter";
import type { PullRequestWebhookResult } from "./github-pull-request-webhook";
import { handlePullRequestWebhook } from "./pull-request-webhook-core";

export function handleProjectPullRequestWebhook(params: {
	projectId: string;
	signatureHeader: string;
	eventName: string;
	rawBody: string;
	payload: unknown;
	/** GitHub's `X-GitHub-Delivery`, for the delivery log. */
	deliveryId?: string | null;
}): Promise<PullRequestWebhookResult> {
	return handlePullRequestWebhook(
		params.projectId,
		githubPullRequestAdapter({
			signatureHeader: params.signatureHeader,
			eventName: params.eventName,
			deliveryId: params.deliveryId ?? null,
			rawBody: params.rawBody,
			payload: params.payload,
		}),
	);
}
