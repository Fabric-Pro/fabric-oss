import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	buildRef,
	comparisonFiles,
	loadComparison,
	matchesBuild,
} from "../lib/loop-comparison";

const own = vi.hoisted(() => vi.fn());
vi.mock("@repo/integrations/github", () => ({ getOwnGitHubSearchToken: own }));
const request = vi.fn();
const ref = {
	base: "a".repeat(40),
	head: "b".repeat(40),
	number: 7,
	revision: 3,
	owner: "example-org",
	repo: "example-repo",
	connectionId: "example-connection",
};
const pr = {
	number: ref.number,
	head: { sha: ref.head },
	base: { repo: { full_name: "example-org/example-repo" } },
};
const file = {
	filename: "src/export.ts",
	status: "modified",
	additions: 1,
	deletions: 1,
	patch: "@@ -2,2 +2,2 @@\n export\n-old\n+new",
};
const compare = {
	base_commit: { sha: ref.base },
	merge_base_commit: { sha: ref.base },
	files: [file],
};
const read = () => loadComparison(ref, "example-actor", "example-tenant");
beforeEach(() => {
	vi.resetAllMocks();
	vi.stubGlobal("fetch", request);
	own.mockResolvedValue("example");
});
afterEach(() => vi.unstubAllGlobals());
it("binds the requested comparison to all recorded identities", () => {
	const run = {
		provider: "LOOP",
		repositoryOwner: ref.owner,
		repositoryName: ref.repo,
		pullRequestNumber: ref.number,
		pullRequestUrl: "https://github.com/example-org/example-repo/pull/7",
		providerMetadata: {
			executionTarget: {
				kind: "FABRIC_LOOP",
				connectionId: ref.connectionId,
			},
			loop: ref,
		},
		loopEvidence: { head: ref.head },
	};
	expect(matchesBuild(run, ref)).toBe(true);
	for (const bad of [
		{ provider: "OTHER" },
		{ loopEvidence: { head: ref.base } },
		{ providerMetadata: { privateSession: true } },
		{ pullRequestNumber: 6 },
		{ pullRequestUrl: `${run.pullRequestUrl}0` },
	]) {
		expect(matchesBuild({ ...run, ...bad }, ref)).toBe(false);
	}
	for (const bad of [
		{ owner: "other" },
		{ repo: "other" },
		{ connectionId: "other" },
		{ revision: 1 },
		{ head: ref.base },
		{ base: ref.head },
	]) {
		expect(matchesBuild(run, { ...ref, ...bad })).toBe(false);
	}
	expect(buildRef.safeParse({ ...ref, repo: ".." }).success).toBe(false);
});
it("only uses the viewer's own connection and a bounded, pinned GitHub request", async () => {
	request
		.mockResolvedValueOnce(Response.json(pr))
		.mockResolvedValueOnce(Response.json(compare))
		.mockResolvedValueOnce(Response.json(pr));
	expect(await read()).toMatchObject({
		state: "ready",
		head: ref.head,
		base: ref.base,
		files: [{ path: file.filename, patch: file.patch }],
	});
	expect(own).toHaveBeenCalledWith("example-actor", "example-tenant");
	expect(request).toHaveBeenCalledTimes(3);
	expect(request.mock.calls[1][0]).toBe(
		`https://api.github.com/repos/example-org/example-repo/compare/${ref.base}...${ref.head}?per_page=1`,
	);
	expect(request.mock.calls[1][1]).toMatchObject({
		cache: "no-store",
		redirect: "error",
	});
});
it("discards the diff if the live PR changes during the read", async () => {
	request
		.mockResolvedValueOnce(Response.json(pr))
		.mockResolvedValueOnce(Response.json(compare))
		.mockResolvedValueOnce(
			Response.json({ ...pr, head: { sha: ref.base } }),
		);
	expect(await read()).toEqual({ state: "changed" });
});
it("never calls a provider without the user's own connection or returns upstream errors", async () => {
	own.mockResolvedValueOnce(null);
	expect(await read()).toEqual({ state: "connect" });
	expect(request).not.toHaveBeenCalled();
	request.mockResolvedValueOnce(new Response("details", { status: 403 }));
	expect(await read()).toEqual({ state: "unavailable" });
	request.mockResolvedValueOnce(new Response("x".repeat(256001)));
	expect(await read()).toEqual({ state: "unavailable" });
	request.mockRejectedValueOnce(new Error("private details"));
	expect(await read()).toEqual({ state: "unavailable" });
});
it("rejects truncated, oversized, mismatched and unsupported comparisons without partial disclosure", () => {
	for (const bad of [
		{ merge_base_commit: { sha: ref.head } },
		{ files: Array(61).fill(file) },
		...[
			{ filename: "../outside" },
			{ filename: ".env" },
			{ previous_filename: "nested/.env" },
			{ patch: "@@ -2 +2 @@\n-old" },
			{ patch: "unparsed" },
			{ patch: "@@ -2 +2 @@\n-old\n+new\0" },
			{ deletions: 4 },
			{ patch: `@@ -2 +2 @@\n-old\n+${"y".repeat(4001)}` },
		].map((f) => ({ files: [file, { ...file, ...f }] })),
	]) {
		expect(comparisonFiles({ ...compare, ...bad }, ref.base)).toBeNull();
	}
	expect(
		comparisonFiles(
			{ ...compare, files: [{ ...file, patch: undefined }] },
			ref.base,
		),
	).toMatchObject([{ patch: null }]);
});

it("checks the reviewed revision without fetching source files on overview", async () => {
	const check = () =>
		loadComparison(ref, "example-actor", "example-tenant", true);
	request
		.mockResolvedValueOnce(Response.json(pr))
		.mockResolvedValueOnce(
			Response.json({ ...pr, head: { sha: ref.base } }),
		);
	expect(await check()).toEqual({ state: "current", head: ref.head });
	expect(await check()).toEqual({ state: "changed" });
	expect(request).toHaveBeenCalledTimes(2);
	own.mockResolvedValue(null);
	expect(await check()).toEqual({ state: "connect" });
	expect(request).toHaveBeenCalledTimes(2);
});

it("requires explicit open state for revision requests", async () => {
	const check = () => loadComparison(ref, "actor", "org", true, true);
	for (const state of [undefined, "closed", "open"]) {
		request.mockResolvedValueOnce(Response.json({ ...pr, state }));
		expect((await check()).state).toBe(
			state === "open" ? "current" : "changed",
		);
	}
});

it("distinguishes closed PRs without treating a matching head as superseded", async () => {
	request.mockResolvedValueOnce(Response.json({ ...pr, state: "closed" }));
	expect(await loadComparison(ref, "actor", "org", true)).toEqual({
		state: "closed",
		head: ref.head,
	});
});
