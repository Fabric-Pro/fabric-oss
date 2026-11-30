/**
 * Copying one exact version of a prompt into the caller's own prompts.
 *
 * A personal default carries no organization, so an organization prompt
 * cannot back one directly — the bind procedure refuses it. Choosing one "just
 * for me" copies the chosen version to a personal prompt first and binds the
 * copy. That copy must carry the version the user picked rather than whatever
 * is newest, and it must not become a way to read a prompt the caller could
 * not read anyway: the source still goes through the tenant read check.
 *
 * Run with:
 *   pnpm --filter @repo/api test modules/prompts/__tests__/fork-personal-copy.test.ts
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const database = vi.hoisted(() => ({
	forkPrompt: vi.fn(),
	getPromptById: vi.fn(),
}));
const { forkPrompt, getPromptById } = database;

vi.mock("@repo/database", () => database);

// Only the ORG-target branch consults membership; every fork here is USER.
vi.mock("../../organizations/lib/membership", () => ({
	verifyOrganizationMembership: vi.fn(),
}));

vi.mock("../../../orpc/procedures", () => ({
	Permissions: { PROMPT_UPDATE: "prompt:update" },
	requireInputOrgPermission: () => (next: unknown) => next,
	resolveOrganizationId: (input: string | null | undefined) => input ?? null,
	tenantProtectedProcedure: (() => {
		const link: Record<string, unknown> = {};
		for (const key of ["use", "route", "input", "output"]) {
			link[key] = () => link;
		}
		link.handler = (fn: unknown) => fn;
		return link;
	})(),
}));

import { forkProcedures } from "../procedures/fork";

const callFork = (input: Record<string, unknown>) =>
	(forkProcedures.fork as unknown as (a: unknown) => Promise<unknown>)({
		input,
		context: { user: { id: "member-1", role: null }, session: {} },
	});

/** An organization prompt with two versions, newest first. */
const orgSource = (
	latestContent = "Newest body",
	olderContent = "Older body",
) => ({
	id: "prompt-org-1",
	scope: "ORG",
	organizationId: "org-1",
	userId: null,
	versions: [
		{ id: "pv-2", version: 2, content: latestContent },
		{ id: "pv-1", version: 1, content: olderContent },
	],
});

beforeEach(() => {
	vi.clearAllMocks();
	getPromptById.mockResolvedValue(orgSource());
	forkPrompt.mockResolvedValue({
		id: "prompt-copy-1",
		scope: "USER",
		versionId: "pv-copy-1",
	});
});

describe("copying a named version to the caller's own prompts", () => {
	it("copies the version that was chosen, not the latest", async () => {
		const result = await callFork({
			sourcePromptId: "prompt-org-1",
			sourceVersionId: "pv-1",
			targetScope: "USER",
			organizationId: "org-1",
		});

		expect(forkPrompt).toHaveBeenCalledWith({
			sourcePromptId: "prompt-org-1",
			sourceVersionId: "pv-1",
			targetScope: "USER",
			userId: "member-1",
			// The copy is personal: no organization is stamped on it.
			organizationId: undefined,
		});
		// The caller binds the copy by this id.
		expect(result).toMatchObject({ versionId: "pv-copy-1" });
	});

	it("refuses a version that belongs to a different prompt", async () => {
		// The read check covers the prompt; a version id from elsewhere must
		// not ride along on it.
		await expect(
			callFork({
				sourcePromptId: "prompt-org-1",
				sourceVersionId: "pv-of-another-prompt",
				targetScope: "USER",
				organizationId: "org-1",
			}),
		).rejects.toThrow(/Source prompt version not found/);
		expect(forkPrompt).not.toHaveBeenCalled();
	});

	it("applies the length limit to the chosen version", async () => {
		getPromptById.mockResolvedValue(
			orgSource("Short newest body", "x".repeat(50_001)),
		);

		await expect(
			callFork({
				sourcePromptId: "prompt-org-1",
				sourceVersionId: "pv-1",
				targetScope: "USER",
				organizationId: "org-1",
			}),
		).rejects.toThrow(/the maximum is 50,000/);
		expect(forkPrompt).not.toHaveBeenCalled();
	});
});

describe("the tenant read check still guards the source", () => {
	it("reads the source inside the organization the caller named", async () => {
		await callFork({
			sourcePromptId: "prompt-org-1",
			sourceVersionId: "pv-2",
			targetScope: "USER",
			organizationId: "org-1",
		});

		expect(getPromptById).toHaveBeenCalledWith("prompt-org-1", {
			userId: "member-1",
			organizationId: "org-1",
		});
		expect(forkPrompt).toHaveBeenCalled();
	});

	it("refuses a source the caller cannot read from where they are", async () => {
		// Asked from personal context, the read check is scoped to SYSTEM and
		// the caller's own prompts, so an organization prompt is not found.
		getPromptById.mockResolvedValue(null);

		await expect(
			callFork({
				sourcePromptId: "prompt-org-1",
				sourceVersionId: "pv-2",
				targetScope: "USER",
				organizationId: null,
			}),
		).rejects.toThrow(/Source prompt not found/);
		expect(getPromptById).toHaveBeenCalledWith("prompt-org-1", {
			userId: "member-1",
			organizationId: null,
		});
		expect(forkPrompt).not.toHaveBeenCalled();
	});
});
