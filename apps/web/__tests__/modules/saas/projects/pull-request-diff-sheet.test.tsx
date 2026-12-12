/**
 * `PullRequestDiffSheet` — the link to the pull request names its real host.
 *
 * The label was a fixed "Open on GitHub", so an Azure DevOps pull request
 * offered a GitHub link. Resolves the REAL en.json so a renamed key or a lost
 * `{provider}` placeholder fails here.
 */

import messages from "@repo/i18n/translations/en.json";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const { state } = vi.hoisted(() => ({
	state: { detail: undefined as Record<string, unknown> | undefined },
}));

vi.mock("next-intl", () => {
	const lookup = (path: string): unknown =>
		path
			.split(".")
			.reduce<unknown>(
				(node, key) =>
					node && typeof node === "object"
						? (node as Record<string, unknown>)[key]
						: undefined,
				messages,
			);
	const useTranslations = (namespace: string) => {
		const t = (key: string, values: Record<string, unknown> = {}) => {
			const template = lookup(`${namespace}.${key}`);
			if (typeof template !== "string") {
				throw new Error(`Missing translation: ${namespace}.${key}`);
			}
			return template
				.replace(/\{(\w+), plural,.*\}$/, "")
				.replace(/\{(\w+)\}/g, (_all, name: string) =>
					String(values[name] ?? ""),
				);
		};
		return t;
	};
	return { useTranslations };
});

vi.mock("@tanstack/react-query", () => ({
	useQuery: () => ({ data: state.detail, isLoading: false, isError: false }),
}));

vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		projects: {
			pullRequestReviews: {
				get: { queryOptions: () => ({ queryKey: ["get"] }) },
			},
		},
	},
}));

vi.mock(
	"@saas/projects/components/test-cases/pr-review/PrReviewFindings",
	() => ({ PrReviewFindings: () => null }),
);

import { PullRequestDiffSheet } from "@saas/projects/components/test-cases/pr-review/PullRequestDiffSheet";

function detail(overrides: Record<string, unknown>) {
	return {
		id: "rev-1",
		provider: "GITHUB",
		repoOwner: "acme",
		repoName: "store",
		prNumber: 42,
		title: "Add retry",
		headSha: "a".repeat(40),
		prUrl: "https://github.com/acme/store/pull/42",
		changedFiles: 1,
		diff: null,
		findings: [],
		qaAnalysedAt: null,
		qaAnalysisModel: null,
		architectureAnalysedAt: null,
		...overrides,
	};
}

function renderSheet() {
	render(
		<PullRequestDiffSheet
			projectId="proj-1"
			reviewId="rev-1"
			canEdit={false}
			onClose={() => {}}
		/>,
	);
}

describe("PullRequestDiffSheet", () => {
	it("links an Azure DevOps pull request as Azure DevOps", () => {
		const prUrl =
			"https://dev.azure.com/example-org/ExampleProject/_git/Example.Repo/pullrequest/704";
		state.detail = detail({
			provider: "AZURE_DEVOPS",
			repoOwner: "example-org",
			repoName: "Example.Repo",
			prNumber: 704,
			prUrl,
		});

		renderSheet();

		const link = screen.getByRole("link", {
			name: /open on azure devops/i,
		});
		expect(link).toHaveAttribute("href", prUrl);
		expect(screen.queryByText(/github/i)).toBeNull();
		expect(
			screen.getByText(/example-org\/Example\.Repo !704/),
		).toBeVisible();
	});

	it("still links a GitHub pull request as GitHub", () => {
		state.detail = detail({});

		renderSheet();

		expect(
			screen.getByRole("link", { name: /open on github/i }),
		).toHaveAttribute("href", "https://github.com/acme/store/pull/42");
		expect(screen.getByText(/acme\/store #42/)).toBeVisible();
	});
});
