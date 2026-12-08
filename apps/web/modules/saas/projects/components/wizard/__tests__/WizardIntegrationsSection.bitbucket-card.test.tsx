/**
 * The Bitbucket card in `WizardIntegrationsSection`: shown only with
 * `onBitbucketReposChange`, its summary and chips, removing a chip, and its
 * role tags shared with the other providers' pickers. The picker's own
 * connect behaviour is covered by `BitbucketRepoPicker.test.tsx`.
 */

import { render, screen, within } from "@testing-library/react";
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
	if (typeof Element.prototype.hasPointerCapture === "undefined") {
		Element.prototype.hasPointerCapture = () => false;
	}
	if (typeof Element.prototype.scrollIntoView === "undefined") {
		Element.prototype.scrollIntoView = () => undefined;
	}
});

const { listReposMock } = vi.hoisted(() => ({ listReposMock: vi.fn() }));

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({
		organizationId: "org-1",
		organizationSlug: "example-org",
		basePath: "/app",
	}),
	useContextPath: (path: string) => `/app/example-org/${path}`,
}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: {
			azureDevOps: { listRepos: vi.fn() },
			bitbucket: { listRepos: (input: unknown) => listReposMock(input) },
			repositoryIntegrations: { connect: vi.fn() },
		},
	},
}));

import {
	type SelectedBitbucketRepo,
	WizardIntegrationsSection,
} from "../WizardIntegrationsSection";

function makeRepo(
	slug: string,
	overrides: Partial<SelectedBitbucketRepo> = {},
): SelectedBitbucketRepo {
	return {
		workspace: "example-ws",
		slug,
		name: slug,
		fullName: `example-ws/${slug}`,
		isPrivate: true,
		mainBranch: "main",
		url: `https://bitbucket.org/example-ws/${slug}`,
		...overrides,
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	listReposMock.mockResolvedValue({
		repos: [makeRepo("web-app"), makeRepo("api-service")],
	});
});

describe("WizardIntegrationsSection — Bitbucket card", () => {
	it("does not render the Bitbucket card without onBitbucketReposChange", () => {
		render(<WizardIntegrationsSection sessionId="wiz_1" />);

		expect(screen.queryByText("Bitbucket")).not.toBeInTheDocument();
	});

	it("renders the Bitbucket card with an Add button and an empty summary", () => {
		render(
			<WizardIntegrationsSection
				sessionId="wiz_1"
				selectedBitbucketRepos={[]}
				onBitbucketReposChange={vi.fn()}
			/>,
		);

		expect(screen.getByText("Bitbucket")).toBeInTheDocument();
		expect(screen.getByText(/no repositories added/i)).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: /add/i }),
		).toBeInTheDocument();
	});

	it.each([
		[[makeRepo("web-app")], "1 repo added"],
		[[makeRepo("web-app"), makeRepo("api-service")], "2 repos added"],
	])("summarises the selection (%#)", (repos, summary) => {
		render(
			<WizardIntegrationsSection
				sessionId="wiz_1"
				selectedBitbucketRepos={repos}
				onBitbucketReposChange={vi.fn()}
			/>,
		);

		expect(screen.getByText(summary)).toBeInTheDocument();
	});

	it("shows a chip per repository with its role tag", () => {
		render(
			<WizardIntegrationsSection
				sessionId="wiz_1"
				selectedBitbucketRepos={[
					makeRepo("web-app", { roleTag: "Frontend" }),
					makeRepo("api-service"),
				]}
				onBitbucketReposChange={vi.fn()}
			/>,
		);

		expect(screen.getByText("example-ws/web-app")).toBeInTheDocument();
		expect(screen.getByText("example-ws/api-service")).toBeInTheDocument();
		expect(screen.getByText("Frontend")).toBeInTheDocument();
	});

	it("removes a chip and hands back the rest", async () => {
		const user = userEvent.setup();
		const onBitbucketReposChange = vi.fn();

		render(
			<WizardIntegrationsSection
				sessionId="wiz_1"
				selectedBitbucketRepos={[
					makeRepo("web-app"),
					makeRepo("api-service"),
				]}
				onBitbucketReposChange={onBitbucketReposChange}
			/>,
		);

		await user.click(
			screen.getByRole("button", { name: "Remove example-ws/web-app" }),
		);

		expect(onBitbucketReposChange).toHaveBeenCalledTimes(1);
		expect(
			onBitbucketReposChange.mock.calls[0]?.[0].map(
				(repo: SelectedBitbucketRepo) => repo.fullName,
			),
		).toEqual(["example-ws/api-service"]);
	});

	it("names a role tag shared with another provider's repository", () => {
		render(
			<WizardIntegrationsSection
				sessionId="wiz_1"
				selectedAzureDevOpsRepos={[
					{
						name: "api",
						projectName: "Platform",
						fullName:
							"https://dev.azure.com/example-org/Platform/_git/api",
						htmlUrl:
							"https://dev.azure.com/example-org/Platform/_git/api",
						defaultBranch: "main",
						isPrivate: true,
						language: null,
						roleTag: "Backend",
					},
				]}
				onAzureDevOpsReposChange={vi.fn()}
				selectedBitbucketRepos={[
					makeRepo("web-app", { roleTag: "backend" }),
				]}
				onBitbucketReposChange={vi.fn()}
			/>,
		);

		expect(
			screen.getByText(/Two repositories share the tag/),
		).toBeInTheDocument();
	});

	it("opens the picker without a project, with the other providers' tags taken", async () => {
		const user = userEvent.setup();

		render(
			<WizardIntegrationsSection
				sessionId="wiz_1"
				selectedAzureDevOpsRepos={[
					{
						name: "api",
						projectName: "Platform",
						fullName:
							"https://dev.azure.com/example-org/Platform/_git/api",
						htmlUrl:
							"https://dev.azure.com/example-org/Platform/_git/api",
						defaultBranch: "main",
						isPrivate: true,
						language: null,
						roleTag: "Backend",
					},
				]}
				onAzureDevOpsReposChange={vi.fn()}
				selectedBitbucketRepos={[]}
				onBitbucketReposChange={vi.fn()}
			/>,
		);

		const card = screen.getByText("Bitbucket").closest("div.rounded-lg");
		if (!(card instanceof HTMLElement)) {
			throw new Error("Bitbucket card not found");
		}
		await user.click(within(card).getByRole("button", { name: /add/i }));

		const dialog = await screen.findByRole("dialog");
		expect(listReposMock).toHaveBeenCalledWith({
			organizationId: "org-1",
			projectId: undefined,
		});
		await user.click(
			await within(dialog).findByRole("checkbox", {
				name: "Select example-ws/web-app",
			}),
		);
		await user.type(
			within(dialog).getByLabelText("Role tag for example-ws/web-app"),
			"Backend",
		);
		expect(
			within(dialog).getByRole("button", { name: /Add 1 Repo/i }),
		).toBeDisabled();
	});
});
