import { ORPCError } from "@orpc/client";
import { db } from "@repo/database";

/** `owner/name` as GitHub spells it: an owner of letters, digits and hyphens. */
const LOOP_REPO = /^[A-Za-z0-9-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

export function isLoopRepo(value: string): boolean {
	return LOOP_REPO.test(value) && !/\/\.{1,2}$/.test(value);
}

export interface LoopServerTargetInput {
	kind: "FABRIC_LOOP";
	name: string;
	url: string;
	connectionId: string;
	projectId: string;
	organizationId: string;
	userId: string;
}

export type LoopReadinessAnswer =
	| {
			available: true;
			ready: boolean;
			checks: Array<{
				id: string;
				status: "ok" | "warning" | "error";
				code?: string;
				title: string;
				detail: string;
				fix?: string;
			}>;
	  }
	| { available: false };

/**
 * A failure to read a Loop server's readiness as a person can act on it.
 * Refusals that can't be retried are PRECONDITION_FAILED (the same words as
 * at Start); anything else (the network, the relay, the server busy) is
 * SERVICE_UNAVAILABLE. Never a 500. A disconnected server is matched first
 * (it is an AuthError too), then the server's own problem code, never the
 * message.
 */
export function loopReadinessError(
	error: unknown,
	repo: string | null,
): ORPCError<string, unknown> {
	if (error instanceof ORPCError) {
		return error;
	}
	const name = error instanceof Error ? error.name : "";
	if (name === "LoopCredentialUnavailable") {
		return new ORPCError("PRECONDITION_FAILED", {
			message:
				"This server was disconnected: connect it again to send it work.",
		});
	}
	if (name === "AuthError") {
		const problemCode = (error as { problemCode?: string }).problemCode;
		return new ORPCError("PRECONDITION_FAILED", {
			message:
				problemCode === "REPO_DENIED"
					? `This server's token may not use ${repo ?? "that repository"}: pair the server again with it.`
					: "The server refused Fabric's token: reconnect the server.",
		});
	}
	return new ORPCError("SERVICE_UNAVAILABLE", {
		message:
			"Fabric could not reach the Loop server just now. Try again in a moment.",
	});
}

/**
 * The readiness a Loop server gives for `repo` (and its server-wide checks),
 * through the relay for a server without a public address. `available:
 * false` for a server that doesn't answer it (an older version). Throws what
 * `loopReadinessError` maps.
 */
export async function readLoopReadiness(
	target: LoopServerTargetInput,
	repo: string | null,
): Promise<LoopReadinessAnswer> {
	const { LoopClient } = await import("@repo/temporal/coding-execution");
	const client = await LoopClient.forTarget(target, { requireActive: true });
	const answer = await client.readiness(repo ?? undefined);
	return answer
		? { available: true, ready: answer.ready, checks: answer.checks }
		: { available: false };
}

/**
 * The checks that stop work for `repo` now: errors in that repository's own
 * checks (`<kind>:<owner/name>`) or server-wide (any check of no repository).
 * Another repository's are not this run's.
 */
export function blockingLoopChecks(
	checks: Extract<LoopReadinessAnswer, { available: true }>["checks"],
	repo: string,
): Extract<LoopReadinessAnswer, { available: true }>["checks"] {
	const own = repo.toLowerCase();
	return checks.filter((check) => {
		if (check.status !== "error") {
			return false;
		}
		const at = check.id.indexOf(":");
		const subject = at === -1 ? "" : check.id.slice(at + 1);
		return !subject.includes("/") || subject.toLowerCase() === own;
	});
}

/**
 * The repositories a project's work may go to, as `owner/name` in lower case:
 * its own, those connected to it, and those its open tasks name. A readiness
 * read for any other is refused, so a person on one project never learns about
 * another project's repository through a shared Loop server.
 */
export async function projectLoopRepos(projectId: string): Promise<string[]> {
	const [project, integrations, tasks] = await Promise.all([
		db.project.findUnique({
			where: { id: projectId },
			select: { repositoryOwner: true, repositoryName: true },
		}),
		db.projectRepositoryIntegration.findMany({
			where: { projectId, status: { not: "DISCONNECTED" } },
			select: { repositoryOwner: true, repositoryName: true },
		}),
		db.storyTask.findMany({
			where: {
				story: { projectId },
				isCompleted: false,
				repositoryOwner: { not: null },
				repositoryName: { not: null },
			},
			select: { repositoryOwner: true, repositoryName: true },
			distinct: ["repositoryOwner", "repositoryName"],
			take: 200,
		}),
	]);
	const repos = new Set<string>();
	for (const entry of [project, ...integrations, ...tasks]) {
		if (entry?.repositoryOwner && entry.repositoryName) {
			const slug = `${entry.repositoryOwner}/${entry.repositoryName}`;
			if (isLoopRepo(slug)) {
				repos.add(slug.toLowerCase());
			}
		}
	}
	return [...repos];
}

/**
 * The checks of `repo` and the server-wide ones; with no repository, the
 * server-wide ones alone. Another repository's are never passed on.
 */
export function checksFor(
	checks: Extract<LoopReadinessAnswer, { available: true }>["checks"],
	repo: string | null,
): Extract<LoopReadinessAnswer, { available: true }>["checks"] {
	const own = repo?.toLowerCase() ?? null;
	return checks.filter((check) => {
		const at = check.id.indexOf(":");
		const subject = at === -1 ? "" : check.id.slice(at + 1);
		return !subject.includes("/") || subject.toLowerCase() === own;
	});
}
