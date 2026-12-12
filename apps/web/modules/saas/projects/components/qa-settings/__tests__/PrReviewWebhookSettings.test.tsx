/**
 * Settings ▸ Testing — the pull-request review controls.
 *
 *  - The webhook card shows one copyable address per host, both carrying this
 *    project's id, so a team can point GitHub or Azure DevOps at it.
 *  - The delivery log says, per delivery, what Fabric did and why.
 *  - The Azure DevOps thread status is offered only to a project that has an
 *    Azure DevOps repository, because elsewhere it would do nothing.
 *
 * `next-intl` is mocked globally to echo keys, so assertions read keys.
 */

import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const useQueryMock = vi.fn();
const useInfiniteQueryMock = vi.fn();

vi.mock("@tanstack/react-query", () => ({
	useQuery: (...args: unknown[]) => useQueryMock(...args),
	useInfiniteQuery: (...args: unknown[]) => useInfiniteQueryMock(...args),
	useMutation: () => ({ mutate: vi.fn(), isPending: false }),
	useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

vi.mock("@saas/shared/components/ConfirmationAlertProvider", () => ({
	useConfirmationAlert: () => ({ confirm: vi.fn() }),
}));

const { mutationOptions } = vi.hoisted(() => ({
	mutationOptions: (opts: unknown) => opts,
}));
vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		projects: {
			qaSettings: {
				webhook: {
					get: {
						queryOptions: (opts: unknown) => ({
							...(opts as object),
							__key: "webhook",
						}),
						key: () => ["webhook"],
					},
					create: { mutationOptions },
					rotate: { mutationOptions },
					updateExpiry: { mutationOptions },
					revoke: { mutationOptions },
					pullRequestDeliveries: {
						infiniteOptions: (opts: unknown) => opts,
					},
				},
			},
			repositoryIntegrations: {
				list: {
					queryOptions: (opts: unknown) => ({
						...(opts as object),
						__key: "repositories",
					}),
				},
			},
		},
	},
}));

import { PrReviewAutomationFields } from "../PrReviewAutomationFields";
import { PrReviewWebhookDeliveries } from "../PrReviewWebhookDeliveries";
import { QaWebhookSettings } from "../QaWebhookSettings";

const WEBHOOK = {
	configured: true,
	endpointPath: "/api/webhooks/qa/p1",
	secretHint: "abcd",
	expiresAt: null,
	expired: false,
	previousSecretRetiresAt: null,
	lastDeliveryAt: null,
	deliveryCount: 0,
	lastError: null,
	lastErrorAt: null,
};

function deliveries(items: unknown[]) {
	useInfiniteQueryMock.mockReturnValue({
		data: { pages: [{ items, nextCursor: null }] },
		isLoading: false,
		isError: false,
		isFetching: false,
		hasNextPage: false,
	});
}

function repositories(providers: string[]) {
	useQueryMock.mockImplementation((opts: { __key?: string }) =>
		opts.__key === "repositories"
			? {
					data: {
						integrations: providers.map((provider, i) => ({
							id: `int-${i}`,
							provider,
						})),
					},
				}
			: { data: WEBHOOK, isLoading: false, isError: false },
	);
}

const DRAFT = {
	prReviewQaLensEnabled: true,
	prReviewArchitectureLensEnabled: true,
	prReviewAutoReviewEnabled: true,
	prReviewAzureThreadStatus: "CLOSED" as const,
};

beforeEach(() => {
	vi.clearAllMocks();
	repositories([]);
	deliveries([]);
});

describe("pull-request webhook addresses", () => {
	it("shows a GitHub and an Azure DevOps address for this project", () => {
		render(<QaWebhookSettings projectId="p1" canEdit />);

		expect(
			screen.getByLabelText<HTMLInputElement>("prReview.githubEndpoint")
				.value,
		).toBe("http://localhost:3000/api/webhooks/github/pull-request/p1");
		expect(
			screen.getByLabelText<HTMLInputElement>("prReview.azureEndpoint")
				.value,
		).toBe(
			"http://localhost:3000/api/webhooks/azure-devops/pull-request/p1",
		);
		expect(screen.getByText("prReview.azureAuth")).toBeTruthy();
	});
});

describe("the delivery log", () => {
	it("lists each delivery with its result and why", () => {
		deliveries([
			{
				id: "d1",
				provider: "AZURE_DEVOPS",
				repoLabel: "example-org/Example.Repo",
				prNumber: 42,
				outcome: "SKIPPED",
				reason: "no-code-change",
				detail: null,
				receivedAt: new Date("2026-12-11T10:00:00Z"),
			},
			{
				id: "d2",
				provider: "GITHUB",
				repoLabel: null,
				prNumber: null,
				outcome: "FAILED",
				reason: "comment-failed",
				detail: "The host refused the comment (HTTP 403).",
				receivedAt: new Date("2026-12-11T09:00:00Z"),
			},
		]);

		render(<PrReviewWebhookDeliveries projectId="p1" />);

		expect(screen.getByText("outcomes.SKIPPED")).toBeTruthy();
		expect(screen.getByText("outcomes.FAILED")).toBeTruthy();
		// The mocked translator has no keys, so the raw reason code renders.
		expect(screen.getByText("no-code-change")).toBeTruthy();
		expect(
			screen.getByText("The host refused the comment (HTTP 403)."),
		).toBeTruthy();
		expect(screen.getByText("providers.azureDevOps")).toBeTruthy();
	});

	it("says so when nothing has arrived yet", () => {
		render(<PrReviewWebhookDeliveries projectId="p1" />);

		expect(screen.getByText("empty")).toBeTruthy();
	});
});

describe("the Azure DevOps thread status", () => {
	it("is offered to a project with an Azure DevOps repository", () => {
		repositories(["GITHUB", "AZURE_DEVOPS"]);

		render(
			<PrReviewAutomationFields
				projectId="p1"
				canEdit
				draft={DRAFT}
				onChange={vi.fn()}
			/>,
		);

		expect(screen.getByText("threadStatus.label")).toBeTruthy();
	});

	it("is not offered where it would do nothing", () => {
		repositories(["GITHUB"]);

		render(
			<PrReviewAutomationFields
				projectId="p1"
				canEdit
				draft={DRAFT}
				onChange={vi.fn()}
			/>,
		);

		expect(screen.queryByText("threadStatus.label")).toBeNull();
		expect(screen.getByText("autoReview.label")).toBeTruthy();
	});
});
