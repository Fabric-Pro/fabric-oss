/**
 * The steps every pull-request webhook shares, whichever host sent it.
 *
 * A host differs in two places only: how a delivery proves it holds the
 * project's secret, and how its payload says which pull request changed and
 * whether that change is worth a review. Those are the adapter. Everything
 * else is here and identical for GitHub and Azure DevOps:
 *
 *  - **The project is in the URL and the secret is the project's own**
 *    (`ProjectQaWebhook`), so a delivery cannot reach a project it was not sent
 *    to. See `project-pull-request-webhook.ts` for why.
 *  - **The repository must be one the project connected.** A valid secret is
 *    permission to review this project's pull requests, not any repository.
 *  - **A delivery that changes no code costs nothing.** When the payload names
 *    a head commit whose comment was already posted, and on which the QA lens
 *    (when on) already ran or was already tried, nothing is read from the host
 *    and no model is called. The architecture lens does not hold this back; see
 *    `headAlreadyReviewed` for why.
 *  - **Always 200 unless authentication failed**, and the work runs after the
 *    response.
 *  - **Every delivery to a configured project is logged** with its outcome, so a
 *    team can see why a pull request got no review.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { runWithAiJobType } from "@repo/ai/lib/job-context";
import {
	findActiveProjectRepoIntegrationsByProvider,
	findAllByRepoUrl,
	findReviewedHead,
	getProjectQaSettings,
	getProjectQaWebhookConfiguration,
	type ProjectQaWebhookConfiguration,
} from "@repo/database";
import type { RepositoryProvider } from "@repo/database/prisma/zod";
import { logger } from "@repo/logs";
import { decryptApiKey } from "@repo/utils";
import { runInBackground } from "../../../weave/lib/run-in-background";
import { runAutomaticPrReview } from "../../lib/pr-review-run";
import type { PullRequestWebhookResult } from "./github-pull-request-webhook";
import {
	type DeliveryRecord,
	recordDelivery,
	recordQueuedDelivery,
	recordReviewCompletion,
} from "./pull-request-webhook-deliveries";

/** A connected repository, as the lookup returns it. */
export type ConnectedRepository = Awaited<
	ReturnType<typeof findAllByRepoUrl>
>[number];

/** What an adapter makes of a delivery once it is authenticated. */
export type PullRequestWebhookClassification =
	| {
			kind: "review";
			prNumber: number;
			/** The pull request's head commit, when the payload names it. */
			headSha: string | null;
			repoLabel: string | null;
			/** Exact URL spellings to look the repository up by. */
			repositoryUrls: string[];
			/**
			 * Compares parsed names when no URL spelling matched, for hosts whose
			 * remote URL has several valid forms.
			 */
			fallback?: {
				provider: RepositoryProvider;
				matches: (integration: ConnectedRepository) => boolean;
			};
	  }
	| {
			kind: "skip";
			status: number;
			reason: string;
			prNumber?: number | null;
			headSha?: string | null;
			repoLabel?: string | null;
	  };

export interface PullRequestWebhookAdapter {
	provider: "GITHUB" | "AZURE_DEVOPS";
	/** The sender's event name, for the delivery log. */
	eventType: string;
	/** The sender's own id for this delivery, when it sends one. */
	deliveryId: string | null;
	/** Null when the delivery proves it holds one of `secrets`; else why not. */
	authenticate(secrets: readonly string[]): string | null;
	classify(): PullRequestWebhookClassification;
}

/**
 * Constant-time comparison of a presented secret with each valid one. Both
 * sides are hashed first so the comparison never depends on their lengths.
 */
export function matchesAnySecret(
	presented: string,
	secrets: readonly string[],
): boolean {
	const digest = (value: string) =>
		createHash("sha256").update(value, "utf8").digest();
	const provided = digest(presented);
	let matched = false;
	for (const secret of secrets) {
		// No early return: every secret is compared, so timing does not reveal
		// which one matched.
		if (timingSafeEqual(provided, digest(secret))) {
			matched = true;
		}
	}
	return matched;
}

/** The secrets valid now: the live one, and the previous one inside its window. */
function validSecrets(
	config: ProjectQaWebhookConfiguration,
	now: Date,
): string[] {
	const secrets = [decryptApiKey(config.encryptedSecret)];
	if (
		config.previousEncryptedSecret &&
		config.previousSecretRetiresAt &&
		config.previousSecretRetiresAt > now
	) {
		secrets.push(decryptApiKey(config.previousEncryptedSecret));
	}
	return secrets;
}

export async function handlePullRequestWebhook(
	projectId: string,
	adapter: PullRequestWebhookAdapter,
): Promise<PullRequestWebhookResult> {
	const config = await getProjectQaWebhookConfiguration(projectId);
	if (!config) {
		// No secret configured for this project. Answering 401 rather than 200:
		// somebody chose this URL deliberately and it will never work until they
		// finish the setup, so silence would hide a misconfiguration. Not logged:
		// with no webhook there is nobody to show the log to.
		return {
			status: 401,
			handled: false,
			reason: "webhook-not-configured",
		};
	}

	const base: DeliveryRecord = {
		projectId,
		organizationId: config.organizationId ?? null,
		userId: config.userId ?? null,
		provider: adapter.provider,
		eventType: adapter.eventType,
		deliveryId: adapter.deliveryId,
	};

	const now = new Date();
	// Decryption can throw — an encryption key rotated without its predecessor
	// kept has broken a stored credential in this codebase once. Letting it
	// escape turns every delivery into a 500, which a sender retries, then
	// throttles, then disables.
	let secrets: string[];
	try {
		secrets = validSecrets(config, now);
	} catch (error) {
		logger.error(
			"[pr-review-webhook] could not decrypt the project's webhook secret",
			{
				projectId,
				error: error instanceof Error ? error.message : String(error),
			},
		);
		return recordDelivery(base, {
			status: 401,
			handled: false,
			reason: "secret-undecryptable",
		});
	}
	const refusal = adapter.authenticate(secrets);
	if (refusal) {
		return recordDelivery(base, {
			status: 401,
			handled: false,
			reason: refusal,
		});
	}
	if (config.expiresAt && config.expiresAt <= now) {
		return recordDelivery(base, {
			status: 401,
			handled: false,
			reason: "secret-expired",
		});
	}

	const classified = adapter.classify();
	if (classified.kind === "skip") {
		return recordDelivery(
			{
				...base,
				prNumber: classified.prNumber ?? null,
				headSha: classified.headSha ?? null,
				repoLabel: classified.repoLabel ?? null,
			},
			{
				status: classified.status,
				handled: false,
				reason: classified.reason,
			},
		);
	}

	const { prNumber, headSha } = classified;
	const known: DeliveryRecord = {
		...base,
		prNumber,
		headSha,
		repoLabel: classified.repoLabel,
	};

	// The repository must be one THIS project connected.
	let integration: ConnectedRepository | undefined;
	try {
		integration = await findConnectedRepository(projectId, classified);
	} catch (error) {
		logger.error("[pr-review-webhook] could not resolve the delivery", {
			projectId,
			prNumber,
			error: error instanceof Error ? error.message : String(error),
		});
		return recordDelivery(known, {
			status: 200,
			handled: false,
			reason: "lookup-failed",
		});
	}
	if (!integration) {
		return recordDelivery(known, {
			status: 200,
			handled: false,
			reason: "repository-not-connected",
		});
	}
	// Bound to a const so the narrowing survives into the closure below.
	const connected = integration;
	const matched: DeliveryRecord = {
		...known,
		repoLabel: `${connected.repositoryOwner}/${connected.repositoryName}`,
	};

	let settings: Awaited<ReturnType<typeof getProjectQaSettings>>;
	try {
		settings = await getProjectQaSettings(projectId);
	} catch (error) {
		logger.warn("[pr-review-webhook] could not read a project's settings", {
			projectId,
			prNumber,
			error: error instanceof Error ? error.message : String(error),
		});
		return recordDelivery(matched, {
			status: 200,
			handled: false,
			reason: "lookup-failed",
		});
	}
	if (!settings.prReviewAutoReviewEnabled) {
		return recordDelivery(matched, {
			status: 200,
			handled: false,
			reason: "auto-review-off",
		});
	}

	if (
		headSha &&
		(await headAlreadyReviewed({
			projectId,
			connected,
			prNumber,
			headSha,
			qaLens: settings.prReviewQaLensEnabled,
		}))
	) {
		// A vote, a reviewer, a title, a redelivery: the code is the commit
		// already reviewed and posted. Nothing is read from the host and no
		// model is called.
		return recordDelivery(matched, {
			status: 200,
			handled: false,
			reason: "no-code-change",
		});
	}

	const result: PullRequestWebhookResult = {
		status: 200,
		handled: true,
		projects: 1,
	};
	const deliveryId = await recordQueuedDelivery(matched, result);

	// Every model call of the review is this job's, so it may run on the
	// organization's shared ChatGPT plans (Fizzy #2770). It runs in this
	// process, not in a workflow, so a spent plan fails it (or falls back to
	// the API under the organization's policy) instead of waiting for a reset.
	runInBackground(
		runWithAiJobType("pr-review", () =>
			runAutomaticPrReview({
				projectId: connected.projectId,
				repositoryIntegrationId: connected.id,
				prNumber,
				actingUserId: connected.configuredByUserId,
				organizationId: connected.project.organizationId,
			}),
		).then(
			async (outcome) => {
				logger.info("[pr-review-webhook] automatic review finished", {
					projectId: connected.projectId,
					prNumber,
					...outcome,
				});
				await recordReviewCompletion(projectId, deliveryId, outcome);
			},
			(error: unknown) =>
				recordReviewCompletion(projectId, deliveryId, {
					ran: false,
					error:
						error instanceof Error ? error.message : String(error),
				}),
		),
	);

	return result;
}

async function findConnectedRepository(
	projectId: string,
	classified: Extract<PullRequestWebhookClassification, { kind: "review" }>,
): Promise<ConnectedRepository | undefined> {
	if (classified.repositoryUrls.length > 0) {
		const integrations = await findAllByRepoUrl(classified.repositoryUrls);
		const exact = integrations.find((i) => i.projectId === projectId);
		if (exact) {
			return exact;
		}
	}
	if (!classified.fallback) {
		return undefined;
	}
	const { provider, matches } = classified.fallback;
	const candidates = await findActiveProjectRepoIntegrationsByProvider(
		projectId,
		provider,
	);
	return candidates.find(matches);
}

/**
 * True when this head commit's comment was posted and, while the QA lens is
 * on, the automatic review already ran or already tried the QA lens on it. A
 * failure to tell is "no": the review then runs and its own `already-reviewed`
 * gate still applies.
 *
 * The two lenses are treated differently on purpose:
 *
 *  - **QA blocks only until it has been tried.** It is the lens that calls a
 *    model and bills, so a head it was never tried on (switched on since, or
 *    the run stopped before it) must reach the pipeline, which runs it once.
 *    A head it was tried on and that came back unavailable (no AI provider, a
 *    model outage) does not: retrying on every vote billed the lens again per
 *    vote. The next commit is a new row and tries again.
 *  - **Architecture does not.** It is computed from the import graph and
 *    costs nothing, and when it cannot run the cause is persistent project
 *    state — the repository has not been indexed — not something a later
 *    delivery for the same commit would change. Requiring it here meant an
 *    unindexed repository never matched: every vote re-ran the pipeline and
 *    re-edited the comment. It still runs on every new head commit.
 *
 * `pr-review-run.ts` applies the same QA rule in its own gate; it still
 * requires the architecture lens there.
 */
async function headAlreadyReviewed(input: {
	projectId: string;
	connected: ConnectedRepository;
	prNumber: number;
	headSha: string;
	qaLens: boolean;
}): Promise<boolean> {
	try {
		const reviewed = await findReviewedHead({
			projectId: input.projectId,
			provider: input.connected.provider,
			repoOwner: input.connected.repositoryOwner,
			repoName: input.connected.repositoryName,
			prNumber: input.prNumber,
			headSha: input.headSha,
		});
		if (!reviewed?.posted) {
			return false;
		}
		const qaOutstanding =
			input.qaLens &&
			reviewed.qaAnalysedAt === null &&
			!reviewed.qaAttemptedAt;
		return !qaOutstanding;
	} catch (error) {
		logger.warn("[pr-review-webhook] could not check the reviewed head", {
			projectId: input.projectId,
			prNumber: input.prNumber,
			error: error instanceof Error ? error.message : String(error),
		});
		return false;
	}
}
