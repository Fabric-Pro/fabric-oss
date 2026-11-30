import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

beforeAll(() => {
	if (typeof globalThis.ResizeObserver === "undefined") {
		class ResizeObserverPolyfill {
			observe(): void {}
			unobserve(): void {}
			disconnect(): void {}
		}
		(
			globalThis as unknown as {
				ResizeObserver: typeof ResizeObserverPolyfill;
			}
		).ResizeObserver = ResizeObserverPolyfill;
	}
});

const { listReposMock } = vi.hoisted(() => ({
	listReposMock: vi.fn(),
}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: {
			github: { listRepos: (input: unknown) => listReposMock(input) },
		},
	},
}));
vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useContextPath: (path: string) => `/app/example-org/${path}`,
}));
vi.mock("@saas/settings/hooks/use-settings-return-url", () => ({
	useSettingsReturnUrl: () => (path: string) => path,
}));

import { type GitHubRepo, GitHubRepoPicker } from "../GitHubRepoPicker";

function makeRepo(
	name: string,
	overrides: Partial<GitHubRepo> = {},
): GitHubRepo {
	const fullName = `example-org/${name}`;
	return {
		name,
		fullName,
		description: null,
		isPrivate: true,
		htmlUrl: `https://github.com/${fullName}`,
		language: "TypeScript",
		defaultBranch: "main",
		updatedAt: "2026-01-01T00:00:00Z",
		stars: 0,
		isFork: false,
		owner: "example-org",
		...overrides,
	};
}

const TWO_REPOS_RESULT = {
	configured: true,
	username: "dev",
	groups: [
		{
			owner: "example-org",
			ownerType: "org" as const,
			repos: [makeRepo("legacy-shop"), makeRepo("new-shop")],
		},
	],
};

describe("GitHubRepoPicker — per-repository role tags", () => {
	beforeEach(() => {
		listReposMock.mockReset();
		listReposMock.mockResolvedValue(TWO_REPOS_RESULT);
	});

	it("gives each selected repository its own roleTag on confirm", async () => {
		const onConfirm = vi.fn();
		const user = userEvent.setup();
		render(
			<GitHubRepoPicker
				open
				onOpenChange={vi.fn()}
				organizationId="example-org"
				onConfirm={onConfirm}
			/>,
		);

		await user.click(await screen.findByText("legacy-shop"));
		await user.click(screen.getByText("new-shop"));

		await user.type(
			screen.getByLabelText("Role tag for example-org/legacy-shop"),
			"Legacy",
		);
		await user.type(
			screen.getByLabelText("Role tag for example-org/new-shop"),
			"New",
		);

		await user.click(screen.getByRole("button", { name: /add 2 repos/i }));

		expect(onConfirm).toHaveBeenCalledTimes(1);
		expect(onConfirm.mock.calls[0]?.[0]).toEqual([
			expect.objectContaining({
				fullName: "example-org/legacy-shop",
				roleTag: "Legacy",
			}),
			expect.objectContaining({
				fullName: "example-org/new-shop",
				roleTag: "New",
			}),
		]);
	});

	it("flags duplicate tags in the batch and disables Add", async () => {
		const user = userEvent.setup();
		render(
			<GitHubRepoPicker
				open
				onOpenChange={vi.fn()}
				organizationId="example-org"
				onConfirm={vi.fn()}
			/>,
		);

		await user.click(await screen.findByText("legacy-shop"));
		await user.click(screen.getByText("new-shop"));

		await user.type(
			screen.getByLabelText("Role tag for example-org/legacy-shop"),
			"Legacy",
		);
		await user.type(
			screen.getByLabelText("Role tag for example-org/new-shop"),
			"legacy",
		);

		expect(
			screen.getAllByText("Already used by another repository"),
		).toHaveLength(2);
		expect(
			screen.getByRole("button", { name: /add 2 repos/i }),
		).toBeDisabled();
	});

	it("flags invalid characters in a role tag", async () => {
		const user = userEvent.setup();
		render(
			<GitHubRepoPicker
				open
				onOpenChange={vi.fn()}
				organizationId="example-org"
				onConfirm={vi.fn()}
			/>,
		);

		await user.click(await screen.findByText("legacy-shop"));
		await user.type(
			screen.getByLabelText("Role tag for example-org/legacy-shop"),
			"bad@tag",
		);

		expect(
			screen.getByText("Letters, numbers, spaces, - _ . / only (no ---)"),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: /add 1 repo/i }),
		).toBeDisabled();
	});

	it("preserves existing tags from initialRepos when re-opened", async () => {
		const onConfirm = vi.fn();
		const user = userEvent.setup();
		render(
			<GitHubRepoPicker
				open
				onOpenChange={vi.fn()}
				organizationId="example-org"
				initialRepos={[makeRepo("legacy-shop", { roleTag: "Legacy" })]}
				onConfirm={onConfirm}
			/>,
		);

		const legacyInput = await screen.findByLabelText(
			"Role tag for example-org/legacy-shop",
		);
		expect(legacyInput).toHaveValue("Legacy");

		await user.click(screen.getByText("new-shop"));
		await user.click(screen.getByRole("button", { name: /add 2 repos/i }));

		expect(onConfirm).toHaveBeenCalledWith([
			expect.objectContaining({
				fullName: "example-org/legacy-shop",
				roleTag: "Legacy",
			}),
			expect.objectContaining({
				fullName: "example-org/new-shop",
				roleTag: undefined,
			}),
		]);
	});

	it("flags a tag that clashes with otherTags from another provider", async () => {
		const user = userEvent.setup();
		render(
			<GitHubRepoPicker
				open
				onOpenChange={vi.fn()}
				organizationId="example-org"
				otherTags={["Legacy"]}
				onConfirm={vi.fn()}
			/>,
		);

		await user.click(await screen.findByText("legacy-shop"));
		await user.type(
			screen.getByLabelText("Role tag for example-org/legacy-shop"),
			"legacy",
		);

		expect(
			screen.getByText("Already used by another repository"),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: /add 1 repo/i }),
		).toBeDisabled();
	});
});
