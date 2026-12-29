import {
	type ClaimedRepositorySyncRow,
	getProjectRepoIntegration,
} from "@repo/database";
import { resolveFreshRepoToken } from "@repo/integrations";
import { logger } from "@repo/logs";
import {
	buildGitEnv,
	credentialFreeUrl,
	GitCommandError,
	gitUsernameFor,
	LS_REMOTE_TIMEOUT_MS,
	lsRemoteHead,
	type RemoteHead,
	redactSecrets,
} from "./instruction-sync-git";
import { createSyncRunDir, removeSyncRunDir } from "./instruction-sync-temp";

/** `expired`: the check reached its deadline, so it did nothing (Decision 50). */
type HeadRead = RemoteHead | { kind: "transient" } | { kind: "expired" };

export async function readRemoteHead(
	row: Pick<
		ClaimedRepositorySyncRow,
		| "repositoryIntegrationId"
		| "projectId"
		| "userId"
		| "organizationId"
		| "ref"
	>,
	stopAt: number,
	signal?: AbortSignal,
): Promise<HeadRead> {
	const integration = await getProjectRepoIntegration(
		row.repositoryIntegrationId,
		row.projectId,
	);
	// PR 1's helper (Decision 45): origin and path only, userinfo stripped,
	// and null for anything that is not HTTPS or carries a query or a
	// fragment. `lsRemoteHead` re-checks the same at the git sink.
	const url = integration
		? credentialFreeUrl(integration.repositoryUrl)
		: null;
	if (!integration || integration.status !== "ACTIVE" || url === null) {
		return { kind: "transient" };
	}
	// No credential is resolved for a check out of time.
	if (signal?.aborted || Date.now() >= stopAt) {
		return { kind: "expired" };
	}
	let token: string | null;
	try {
		({ token } = await resolveFreshRepoToken({
			integrationId: row.repositoryIntegrationId,
			projectId: row.projectId,
			userId: row.userId,
			organizationId: row.organizationId,
			expectedRepository: {
				url: integration.repositoryUrl,
				organizationId: row.organizationId,
			},
			...(signal ? { signal } : {}),
		}));
	} catch (error) {
		logger.debug(
			{
				event: "instructions.sync.poll_token_failed",
				projectId: row.projectId,
				errorClass: error instanceof Error ? error.name : typeof error,
			},
			"[InstructionSync] could not resolve a repository token",
		);
		return { kind: "transient" };
	}
	// Token resolution can stall (a slow secret store, a refresh). A check
	// released after its deadline runs no git.
	if (signal?.aborted || Date.now() >= stopAt) {
		return { kind: "expired" };
	}
	if (!token) {
		return { kind: "transient" };
	}
	const home = await createSyncRunDir();
	const deadline = deadlineSignal(stopAt);
	try {
		return await lsRemoteHead({
			cwd: home,
			url,
			ref: row.ref,
			timeoutMs: LS_REMOTE_TIMEOUT_MS,
			signal: signal
				? AbortSignal.any([signal, deadline.signal])
				: deadline.signal,
			env: buildGitEnv({
				home,
				username: gitUsernameFor(integration.provider),
				credential: token,
				host: new URL(url).host,
			}),
		});
	} catch (error) {
		if (deadline.signal.aborted) {
			return { kind: "expired" };
		}
		if (!signal) {
			logGitFailure(error, [token]);
		}
		return { kind: "transient" };
	} finally {
		deadline.clear();
		await removeSyncRunDir(home).catch(() => {});
	}
}

/**
 * An `AbortSignal` that fires at `stopAt` (Decision 50). Its reason is a
 * `DOMException` named `TimeoutError`, which the git runner reports as a
 * timeout (`instruction-sync-git.ts:156-160`); `lsRemoteHead` joins it with
 * its own 30 s bound.
 */
function deadlineSignal(stopAt: number): {
	signal: AbortSignal;
	clear: () => void;
} {
	const controller = new AbortController();
	const timer = setTimeout(
		() =>
			controller.abort(
				new DOMException(
					"The check reached its deadline",
					"TimeoutError",
				),
			),
		Math.max(0, stopAt - Date.now()),
	);
	return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

/** Debug level only, after redaction (spec §8.3). */
function logGitFailure(error: unknown, secrets: readonly string[]): void {
	if (error instanceof GitCommandError) {
		logger.debug(
			{
				event: "instructions.sync.poll_git_failed",
				label: error.label,
				kind: error.kind,
				exitCode: error.exitCode,
				stderr: redactSecrets(error.stderrTail, secrets),
			},
			"[InstructionSync] ls-remote failed",
		);
	}
}
