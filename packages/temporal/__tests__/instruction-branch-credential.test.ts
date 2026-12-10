/**
 * `withBranchRepoCredential` itself, which the branch activity tests replace
 * with a stub: an authentication failure forces one credential re-exchange
 * and one more run, and only when that also fails is the integration flagged
 * for reconnect, ending in a retryable AUTHENTICATION_FAILED. Any other
 * failure is the caller's, untouched. Every identifier is synthetic.
 */
import { InstructionPullRequestError } from "@repo/integrations/instruction-pull-requests";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	getProjectRepoIntegration: vi.fn(),
	resolveFreshRepoToken: vi.fn(),
	forceReExchangeRepoCredentials: vi.fn(),
	markRepoReauthRequired: vi.fn(),
}));

vi.mock("@repo/database", async (importOriginal) => {
	const real = await importOriginal<typeof import("@repo/database")>();
	return { ...real, getProjectRepoIntegration: h.getProjectRepoIntegration };
});
vi.mock("@repo/logs", () => ({
	logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@repo/integrations", () => ({
	resolveFreshRepoToken: h.resolveFreshRepoToken,
	forceReExchangeRepoCredentials: h.forceReExchangeRepoCredentials,
	markRepoReauthRequired: h.markRepoReauthRequired,
	REPO_REAUTH_STEP_BOUND_MS: 20_000,
	isGitAuthError: (e: unknown) =>
		String(e instanceof Error ? e.message : e)
			.toLowerCase()
			.includes("authentication failed"),
}));

import {
	type BranchCredential,
	withBranchRepoCredential,
} from "../src/activities/lib/instruction-branch-credential";
import { ProposalStepFailure } from "../src/activities/lib/instruction-proposal-boundary";

const ORG = "org_example";
const PROJECT = "proj_example";
const USER = "user_example_member";
const INTEGRATION = "int_example";

const branch = {
	id: "branch_example",
	projectId: PROJECT,
	userId: USER,
	organizationId: ORG,
	destination: {
		integrationId: INTEGRATION,
		syncId: "sync_example",
		repositoryKey: "GITHUB:example-org/example-repo",
		provider: "GITHUB" as const,
		repository: {
			provider: "GITHUB" as const,
			owner: "example-org",
			repo: "example-repo",
		},
		targetRef: "main",
		rootPath: "",
	},
};

const authFailure = () =>
	new InstructionPullRequestError({
		code: "AUTHENTICATION_FAILED",
		retryable: false,
		cause: "auth",
	});

function run(fn: (credential: BranchCredential) => Promise<string>) {
	return withBranchRepoCredential(
		{
			branch,
			phase: "create",
			signal: new AbortController().signal,
		},
		fn,
	);
}

beforeEach(() => {
	vi.resetAllMocks();
	h.getProjectRepoIntegration.mockResolvedValue({
		id: INTEGRATION,
		projectId: PROJECT,
		provider: "GITHUB",
		repositoryUrl: "https://github.com/example-org/example-repo",
		authMethod: "OAUTH",
	});
	h.resolveFreshRepoToken
		.mockResolvedValueOnce({ token: "token-first", authMethod: "OAUTH" })
		.mockResolvedValueOnce({ token: "token-fresh", authMethod: "OAUTH" });
	h.forceReExchangeRepoCredentials.mockResolvedValue({ refreshed: true });
	h.markRepoReauthRequired.mockResolvedValue(undefined);
});

describe("withBranchRepoCredential", () => {
	it("re-exchanges once after an authentication failure and returns the second run's result", async () => {
		const tokens: string[] = [];
		const fn = vi.fn(async (credential: BranchCredential) => {
			tokens.push(credential.target.auth.token);
			if (tokens.length === 1) {
				throw authFailure();
			}
			return "opened";
		});

		const result = await run(fn);

		expect(result).toBe("opened");
		expect(tokens).toEqual(["token-first", "token-fresh"]);
		expect(h.forceReExchangeRepoCredentials).toHaveBeenCalledTimes(1);
		expect(h.forceReExchangeRepoCredentials).toHaveBeenCalledWith(
			expect.objectContaining({
				integrationId: INTEGRATION,
				userId: USER,
				organizationId: ORG,
			}),
		);
		expect(h.markRepoReauthRequired).not.toHaveBeenCalled();
	});

	it("flags the integration for reconnect and fails retryably when the second run also fails to authenticate", async () => {
		const fn = vi.fn(async () => {
			throw authFailure();
		});

		const error = await run(fn).then(
			() => undefined,
			(caught: unknown) => caught,
		);

		expect(error).toBeInstanceOf(ProposalStepFailure);
		expect(error).toMatchObject({
			code: "AUTHENTICATION_FAILED",
			phase: "create",
			retryable: true,
		});
		expect(fn).toHaveBeenCalledTimes(2);
		expect(h.markRepoReauthRequired).toHaveBeenCalledTimes(1);
		expect(h.markRepoReauthRequired).toHaveBeenCalledWith(
			expect.objectContaining({ integrationId: INTEGRATION }),
		);
	});

	it("flags the integration for reconnect without a second run when the re-exchange refreshes nothing", async () => {
		h.forceReExchangeRepoCredentials.mockResolvedValue({
			refreshed: false,
		});
		const fn = vi.fn(async () => {
			throw authFailure();
		});

		await expect(run(fn)).rejects.toMatchObject({
			code: "AUTHENTICATION_FAILED",
			retryable: true,
		});
		expect(fn).toHaveBeenCalledTimes(1);
		expect(h.resolveFreshRepoToken).toHaveBeenCalledTimes(1);
		expect(h.markRepoReauthRequired).toHaveBeenCalledTimes(1);
	});

	it("rethrows a failure that is not an authentication failure without re-exchanging", async () => {
		const failure = new InstructionPullRequestError({
			code: "PROVIDER_TEMPORARY",
			retryable: true,
			cause: "transient",
		});
		const fn = vi.fn(async () => {
			throw failure;
		});

		await expect(run(fn)).rejects.toBe(failure);
		expect(fn).toHaveBeenCalledTimes(1);
		expect(h.forceReExchangeRepoCredentials).not.toHaveBeenCalled();
		expect(h.markRepoReauthRequired).not.toHaveBeenCalled();
	});
});
