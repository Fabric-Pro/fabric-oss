/**
 * How an Azure DevOps service-hook delivery authenticates and what it asks for.
 *
 * Azure DevOps does not sign a Web Hooks delivery, so the project's secret
 * travels with it instead: as the Basic-auth password (any username), which the
 * docs recommend because a subscription's HTTP headers are visible to anyone
 * who can see the subscription, or in the `X-Fabric-Webhook-Secret` header.
 *
 * Payload fields, from the Microsoft Learn service hook events reference
 * (https://learn.microsoft.com/azure/devops/service-hooks/events): `eventType`
 * is `git.pullrequest.created` or `git.pullrequest.updated`; `resource` is the
 * pull request (`pullRequestId`, `status`, `isDraft`, `lastMergeSourceCommit`,
 * `repository.{name,remoteUrl,project.name}`). `isDraft` is not in the sample
 * payload but is a field of the GitPullRequest resource; when absent the pull
 * request is treated as not a draft.
 */

import { azureParts } from "../../lib/pr-review-hosts";
import type { PullRequestWebhookResult } from "./github-pull-request-webhook";
import {
	type ConnectedRepository,
	handlePullRequestWebhook,
	matchesAnySecret,
	type PullRequestWebhookAdapter,
	type PullRequestWebhookClassification,
} from "./pull-request-webhook-core";

/** Events that can carry a change worth reviewing. */
const PULL_REQUEST_CREATED = "git.pullrequest.created";
const PULL_REQUEST_UPDATED = "git.pullrequest.updated";

type AzurePullRequestEvent = {
	id?: unknown;
	eventType?: unknown;
	resource?: {
		pullRequestId?: unknown;
		status?: unknown;
		isDraft?: unknown;
		lastMergeSourceCommit?: { commitId?: unknown };
		repository?: {
			name?: unknown;
			remoteUrl?: unknown;
			webUrl?: unknown;
			project?: { name?: unknown };
		};
	};
};

function asString(value: unknown): string | null {
	return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * Every field is optional and read defensively below (`?.`, `?? {}`, typed
 * checks), so any object is safe to treat as this shape.
 */
function isEventObject(payload: unknown): payload is AzurePullRequestEvent {
	return typeof payload === "object" && payload !== null;
}

function asEvent(payload: unknown): AzurePullRequestEvent {
	return isEventObject(payload) ? payload : {};
}

/** The secrets a delivery presents: the header, and the Basic-auth password. */
function presentedSecrets(
	authorization: string | null,
	secretHeader: string | null,
): string[] {
	const presented: string[] = [];
	const header = secretHeader?.trim();
	if (header) {
		presented.push(header);
	}
	const match = authorization?.match(/^\s*basic\s+(\S+)\s*$/i);
	if (match?.[1]) {
		const decoded = Buffer.from(match[1], "base64").toString("utf8");
		const colon = decoded.indexOf(":");
		const password = colon >= 0 ? decoded.slice(colon + 1) : "";
		if (password) {
			presented.push(password);
		}
	}
	return presented;
}

function decodeSegment(segment: string): string {
	try {
		return decodeURIComponent(segment);
	} catch {
		return segment;
	}
}

/** The names an Azure DevOps remote URL carries. Null when it is not one. */
function parseAzureRemoteUrl(raw: string): {
	org: string;
	/** Null when the URL leaves the project out (named like the repository). */
	project: string | null;
	repo: string;
} | null {
	let url: URL;
	try {
		url = new URL(raw.trim());
	} catch {
		return null;
	}
	const segments = url.pathname.split("/").filter(Boolean).map(decodeSegment);
	const gitIndex = segments.findIndex((s) => s.toLowerCase() === "_git");
	const repoSegment = gitIndex >= 0 ? segments[gitIndex + 1] : undefined;
	if (!repoSegment) {
		return null;
	}
	const orgFromHost =
		url.hostname.match(/^([^.]+)\.visualstudio\.com$/i)?.[1] ?? null;
	const before = segments.slice(0, gitIndex);
	const org = orgFromHost ?? before[0];
	if (!org) {
		return null;
	}
	const projectSegments = (orgFromHost ? before : before.slice(1)).filter(
		(s) => s.toLowerCase() !== "defaultcollection",
	);
	return {
		org,
		project: projectSegments.at(-1) ?? null,
		repo: repoSegment.replace(/\.git$/i, ""),
	};
}

/** `https://org@host/p/_git/r.git/` → `https://host/p/_git/r`. */
function withoutDecoration(raw: string): string | null {
	let url: URL;
	try {
		url = new URL(raw.trim());
	} catch {
		return null;
	}
	url.username = "";
	url.password = "";
	let path = url.pathname;
	while (path.endsWith("/")) {
		path = path.slice(0, -1);
	}
	return `${url.origin}${path.replace(/\.git$/i, "")}`;
}

/**
 * Every spelling a connected Azure DevOps repository's URL may have been stored
 * in: the URLs the delivery carries, and the canonical forms of both hosts,
 * with and without the project segment when it is named like the repository.
 */
function azureRepositoryUrlCandidates(input: {
	urls: string[];
	org: string;
	project: string;
	repo: string;
}): string[] {
	const seen = new Set<string>();
	const add = (url: string) => {
		seen.add(url);
		seen.add(`${url}.git`);
	};
	for (const raw of input.urls) {
		const clean = withoutDecoration(raw);
		if (clean) {
			add(clean);
		}
	}
	const spellings = (value: string) => [
		...new Set([encodeURIComponent(value), value]),
	];
	for (const org of spellings(input.org)) {
		for (const project of spellings(input.project)) {
			for (const repo of spellings(input.repo)) {
				add(`https://dev.azure.com/${org}/${project}/_git/${repo}`);
				add(`https://${org}.visualstudio.com/${project}/_git/${repo}`);
				add(
					`https://${org}.visualstudio.com/DefaultCollection/${project}/_git/${repo}`,
				);
				if (project.toLowerCase() === repo.toLowerCase()) {
					add(`https://dev.azure.com/${org}/_git/${repo}`);
					add(`https://${org}.visualstudio.com/_git/${repo}`);
				}
			}
		}
	}
	return [...seen];
}

/** Whether a connected repository is the one the delivery names. */
function sameRepository(
	integration: ConnectedRepository,
	target: { org: string; project: string; repo: string },
): boolean {
	if (integration.provider !== "AZURE_DEVOPS") {
		return false;
	}
	let parts: { org: string; project: string; repo: string };
	try {
		parts = azureParts(integration);
	} catch {
		return false;
	}
	return (
		parts.org.toLowerCase() === target.org.toLowerCase() &&
		parts.project.toLowerCase() === target.project.toLowerCase() &&
		parts.repo.toLowerCase() === target.repo.toLowerCase()
	);
}

function classify(payload: unknown): PullRequestWebhookClassification {
	const event = asEvent(payload);
	const eventType = asString(event.eventType);
	const resource = event.resource ?? {};
	const prNumber =
		typeof resource.pullRequestId === "number" &&
		Number.isInteger(resource.pullRequestId) &&
		resource.pullRequestId > 0
			? resource.pullRequestId
			: null;
	const headSha = asString(resource.lastMergeSourceCommit?.commitId);
	const repository = resource.repository ?? {};
	const remoteUrl = asString(repository.remoteUrl);
	const webUrl = asString(repository.webUrl);
	const parsed =
		(remoteUrl ? parseAzureRemoteUrl(remoteUrl) : null) ??
		(webUrl ? parseAzureRemoteUrl(webUrl) : null);
	const repo = asString(repository.name) ?? parsed?.repo ?? null;
	const project =
		asString(repository.project?.name) ?? parsed?.project ?? repo;
	const repoLabel = project && repo ? `${project}/${repo}` : null;
	const known = { prNumber, headSha, repoLabel };

	if (
		eventType !== PULL_REQUEST_CREATED &&
		eventType !== PULL_REQUEST_UPDATED
	) {
		return {
			kind: "skip",
			status: 200,
			reason: "event-not-reviewed",
			...known,
		};
	}
	// A draft is reviewed when it is published: that arrives as an update
	// with `isDraft` false.
	if (resource.isDraft === true) {
		return { kind: "skip", status: 200, reason: "draft", ...known };
	}
	// Completed and abandoned pull requests send updates too. Reactivating an
	// abandoned one arrives as an update with status `active` again. The
	// sample payload spells it in lower case; compared without case so a
	// `PullRequestStatus` serialised by name still reads. Absent means the
	// sender left it out, not that the pull request is closed.
	const status = asString(resource.status)?.toLowerCase();
	if (resource.status !== undefined && status !== "active") {
		return { kind: "skip", status: 200, reason: "not-active", ...known };
	}
	if (!prNumber) {
		return {
			kind: "skip",
			status: 400,
			reason: "no-pull-request-number",
		};
	}
	if (!parsed || !repo || !project) {
		return {
			kind: "skip",
			status: 400,
			reason: "no-repository-url",
			prNumber,
		};
	}

	const target = { org: parsed.org, project, repo };
	return {
		kind: "review",
		prNumber,
		headSha,
		repoLabel,
		repositoryUrls: azureRepositoryUrlCandidates({
			urls: [remoteUrl, webUrl].filter((u): u is string => u !== null),
			...target,
		}),
		fallback: {
			provider: "AZURE_DEVOPS",
			matches: (integration) => sameRepository(integration, target),
		},
	};
}

export function azureDevOpsPullRequestAdapter(params: {
	authorization: string | null;
	secretHeader: string | null;
	payload: unknown;
}): PullRequestWebhookAdapter {
	const event = asEvent(params.payload);
	return {
		provider: "AZURE_DEVOPS",
		eventType: asString(event.eventType) ?? "unknown",
		deliveryId: asString(event.id),
		authenticate: (secrets) => {
			const presented = presentedSecrets(
				params.authorization,
				params.secretHeader,
			);
			if (presented.length === 0) {
				return "missing-secret";
			}
			return presented.some((p) => matchesAnySecret(p, secrets))
				? null
				: "invalid-secret";
		},
		classify: () => classify(params.payload),
	};
}

/** Review an Azure DevOps pull request for one named project. */
export function handleAzureDevOpsPullRequestWebhook(params: {
	projectId: string;
	authorization: string | null;
	secretHeader: string | null;
	payload: unknown;
}): Promise<PullRequestWebhookResult> {
	return handlePullRequestWebhook(
		params.projectId,
		azureDevOpsPullRequestAdapter(params),
	);
}
