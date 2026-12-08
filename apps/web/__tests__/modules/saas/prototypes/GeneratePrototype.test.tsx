/**
 * The feature prototype trigger (Fizzy #2611): hidden when the flag is off and
 * for bugs, and a dialog that shows the style before anything is spent — the
 * disclosure checkbox when project style material goes to the model, and the
 * amber warning when the page will not look like the product.
 *
 * react-query is real; the oRPC client is replaced with query/mutation options
 * that call these mocks. The global next-intl mock renders bare keys.
 */

import { FeatureFlagProvider } from "@saas/shared/components/FeatureFlagProvider";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
	resolveStyleMock,
	generateMock,
	getRunMock,
	listRunsMock,
	listFramesMock,
	pushMock,
	toastMock,
} = vi.hoisted(() => ({
	resolveStyleMock: vi.fn(),
	listRunsMock: vi.fn(),
	listFramesMock: vi.fn(),
	generateMock: vi.fn(),
	getRunMock: vi.fn(),
	pushMock: vi.fn(),
	toastMock: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		frames: {
			listForStory: {
				queryOptions: ({ input }: { input: unknown }) => ({
					queryKey: ["frames", "listForStory", input],
					queryFn: () => listFramesMock(input),
				}),
			},
		},
		prototypes: {
			resolveStyle: {
				queryOptions: ({ input }: { input: unknown }) => ({
					queryKey: ["prototypes", "resolveStyle", input],
					queryFn: () => resolveStyleMock(input),
				}),
			},
			getRun: {
				queryOptions: ({ input }: { input: unknown }) => ({
					queryKey: ["prototypes", "getRun", input],
					queryFn: () => getRunMock(input),
				}),
			},
			listRuns: {
				queryOptions: ({ input }: { input: unknown }) => ({
					queryKey: ["prototypes", "listRuns", input],
					queryFn: () => listRunsMock(input),
				}),
			},
			generate: {
				mutationOptions: (options: Record<string, unknown>) => ({
					...options,
					mutationFn: (input: unknown) => generateMock(input),
				}),
			},
		},
	},
}));
vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({
		organizationId: "org-1",
		basePath: "/app/example-org",
	}),
}));
vi.mock("next/navigation", () => ({
	useRouter: () => ({ push: pushMock }),
}));
vi.mock("sonner", () => ({ toast: toastMock }));

import { GeneratePrototypeButton } from "@saas/prototypes/components/GeneratePrototypeButton";

function renderButton(
	props: { storyKind?: string; flag?: boolean; canEdit?: boolean } = {},
): ReactNode {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	const flags = { PROTOTYPE_SANDBOX: props.flag ?? true } as never;
	render(
		<QueryClientProvider client={queryClient}>
			<FeatureFlagProvider value={flags}>
				<GeneratePrototypeButton
					projectId="project-1"
					storyId="story-1"
					storyKind={props.storyKind ?? "FEATURE"}
					canEdit={props.canEdit ?? true}
				/>
			</FeatureFlagProvider>
		</QueryClientProvider>,
	);
	return null;
}

async function openDialog() {
	const user = userEvent.setup();
	await user.click(screen.getByRole("button", { name: "button" }));
	await screen.findByRole("dialog");
	return user;
}

beforeEach(() => {
	vi.clearAllMocks();
	generateMock.mockResolvedValue({ runId: "run-1", status: "PENDING" });
	listRunsMock.mockResolvedValue([]);
	listFramesMock.mockResolvedValue([]);
	getRunMock.mockResolvedValue({
		status: "RUNNING",
		frameId: null,
		error: null,
	});
});

describe("GeneratePrototypeButton", () => {
	it("is hidden while the flag is off", () => {
		renderButton({ flag: false });
		expect(screen.queryByRole("button")).not.toBeInTheDocument();
	});

	it("offers no generate button to a reader who cannot edit the feature", async () => {
		renderButton({ canEdit: false });
		await waitFor(() => expect(listFramesMock).toHaveBeenCalled());
		expect(
			screen.queryByRole("button", { name: "button" }),
		).not.toBeInTheDocument();
		expect(listRunsMock).not.toHaveBeenCalled();
	});

	it("links every reader to the feature's latest prototype", async () => {
		listFramesMock.mockResolvedValue([{ id: "frame-9" }]);
		renderButton({ canEdit: false });

		const link = await screen.findByRole("link", { name: "openLatest" });
		expect(link).toHaveAttribute(
			"href",
			"/app/example-org/pages/frame-9?from=feature",
		);
		expect(listFramesMock).toHaveBeenCalledWith({
			projectId: "project-1",
			storyId: "story-1",
			sourceRunType: "prototype",
			limit: 1,
		});
	});

	it("shows the link beside the button for an editor", async () => {
		listFramesMock.mockResolvedValue([{ id: "frame-9" }]);
		renderButton();
		expect(
			await screen.findByRole("link", { name: "openLatest" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "button" }),
		).toBeInTheDocument();
	});

	it("says the style could not be checked, and keeps Generate off, when the style read fails", async () => {
		resolveStyleMock.mockRejectedValue(new Error("FORBIDDEN"));
		renderButton();
		await openDialog();

		expect(await screen.findByText("styleFailed")).toBeInTheDocument();
		expect(screen.queryByText("styleLoading")).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "submit" })).toBeDisabled();
	});

	it("asks for no runs while the flag is off", () => {
		renderButton({ flag: false });
		expect(listRunsMock).not.toHaveBeenCalled();
	});

	it("keeps following a run still in flight after a reload", async () => {
		listRunsMock.mockResolvedValue([
			{ id: "run-7", status: "RUNNING", frameId: null, error: null },
			{
				id: "run-6",
				status: "SUCCEEDED",
				frameId: "frame-6",
				error: null,
			},
		]);
		renderButton();

		expect(await screen.findByText("generating")).toBeInTheDocument();
		expect(listRunsMock).toHaveBeenCalledWith({
			projectId: "project-1",
			storyId: "story-1",
		});
		await waitFor(() =>
			expect(getRunMock).toHaveBeenCalledWith({
				projectId: "project-1",
				runId: "run-7",
			}),
		);
		expect(
			screen.queryByRole("button", { name: "button" }),
		).not.toBeInTheDocument();
	});

	it("offers the button when no run is in flight", async () => {
		listRunsMock.mockResolvedValue([
			{
				id: "run-6",
				status: "SUCCEEDED",
				frameId: "frame-6",
				error: null,
			},
		]);
		renderButton();
		await waitFor(() => expect(listRunsMock).toHaveBeenCalled());
		expect(
			screen.getByRole("button", { name: "button" }),
		).toBeInTheDocument();
		expect(getRunMock).not.toHaveBeenCalled();
	});

	it("is hidden for bugs", () => {
		renderButton({ storyKind: "BUG" });
		expect(screen.queryByRole("button")).not.toBeInTheDocument();
	});

	it("generates straight away with the Fabric kit: no disclosure, no warning", async () => {
		resolveStyleMock.mockResolvedValue({
			source: "fabric-kit",
			reason: "The project is built on the Fabric UI kit",
			defaultedFields: [],
			disclosureRequired: false,
			designDocumentNeeded: false,
		});
		renderButton();
		const user = await openDialog();

		expect(
			await screen.findByText("styleSource.fabric-kit"),
		).toBeInTheDocument();
		expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
		expect(
			screen.queryByText("defaultWarningTitle"),
		).not.toBeInTheDocument();

		await user.type(
			screen.getByLabelText("ideaLabel"),
			"  drag to reorder  ",
		);
		await user.click(screen.getByRole("button", { name: "submit" }));

		await waitFor(() =>
			expect(generateMock).toHaveBeenCalledWith({
				projectId: "project-1",
				storyId: "story-1",
				idea: "drag to reorder",
				acknowledgeStyleDisclosure: false,
			}),
		);
		expect(await screen.findByText("generating")).toBeInTheDocument();
	});

	it("needs the disclosure acknowledged before generating from the design system", async () => {
		resolveStyleMock.mockResolvedValue({
			source: "design-system",
			reason: "Style taken from the project's design system document",
			defaultedFields: ["muted"],
			disclosureRequired: true,
			designDocumentNeeded: false,
		});
		renderButton();
		const user = await openDialog();

		const submit = await screen.findByRole("button", { name: "submit" });
		await screen.findByText("styleSource.design-system");
		expect(submit).toBeDisabled();
		expect(
			screen.queryByText("defaultWarningTitle"),
		).not.toBeInTheDocument();

		await user.click(screen.getByRole("checkbox", { name: "disclosure" }));
		expect(submit).toBeEnabled();
		await user.click(submit);

		await waitFor(() =>
			expect(generateMock).toHaveBeenCalledWith(
				expect.objectContaining({ acknowledgeStyleDisclosure: true }),
			),
		);
	});

	it("warns in amber on the default style and asks for no disclosure without a repository", async () => {
		resolveStyleMock.mockResolvedValue({
			source: "default",
			reason: "No repository is connected to this project",
			defaultedFields: [],
			disclosureRequired: false,
			designDocumentNeeded: false,
		});
		renderButton();
		await openDialog();

		expect(
			await screen.findByText("defaultWarningTitle"),
		).toBeInTheDocument();
		expect(
			screen.getByText("No repository is connected to this project"),
		).toBeInTheDocument();
		expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "submit" })).toBeEnabled();
	});

	it("tells the requester the design document will be generated first", async () => {
		resolveStyleMock.mockResolvedValue({
			source: "default",
			reason: "Design document not generated yet",
			defaultedFields: [],
			disclosureRequired: true,
			designDocumentNeeded: true,
		});
		renderButton();
		await openDialog();

		expect(
			await screen.findByText("designDocumentFirst"),
		).toBeInTheDocument();
		expect(
			screen.queryByText("Design document not generated yet"),
		).not.toBeInTheDocument();
		expect(screen.getByText("styleFromRepository")).toBeInTheDocument();
		expect(
			screen.queryByText("styleSource.default"),
		).not.toBeInTheDocument();
		expect(
			screen.queryByText("defaultWarningTitle"),
		).not.toBeInTheDocument();
		expect(screen.getByRole("checkbox")).toBeInTheDocument();
	});

	it("opens the page when the run succeeds", async () => {
		resolveStyleMock.mockResolvedValue({
			source: "fabric-kit",
			reason: "kit",
			defaultedFields: [],
			disclosureRequired: false,
			designDocumentNeeded: false,
		});
		getRunMock.mockResolvedValue({
			status: "SUCCEEDED",
			frameId: "frame-1",
			error: null,
		});
		renderButton();
		const user = await openDialog();
		await screen.findByText("styleSource.fabric-kit");
		await user.click(screen.getByRole("button", { name: "submit" }));

		await waitFor(() =>
			expect(pushMock).toHaveBeenCalledWith(
				"/app/example-org/pages/frame-1?from=feature",
			),
		);
		expect(toastMock.success).toHaveBeenCalledWith("succeeded");
	});

	it("shows the run's own message when it fails", async () => {
		resolveStyleMock.mockResolvedValue({
			source: "fabric-kit",
			reason: "kit",
			defaultedFields: [],
			disclosureRequired: false,
			designDocumentNeeded: false,
		});
		getRunMock.mockResolvedValue({
			status: "FAILED",
			frameId: null,
			error: "The AI model returned nothing; try again.",
		});
		renderButton();
		const user = await openDialog();
		await screen.findByText("styleSource.fabric-kit");
		await user.click(screen.getByRole("button", { name: "submit" }));

		await waitFor(() =>
			expect(toastMock.error).toHaveBeenCalledWith(
				"The AI model returned nothing; try again.",
			),
		);
		expect(pushMock).not.toHaveBeenCalled();
		expect(
			await screen.findByRole("button", { name: "button" }),
		).toBeInTheDocument();
	});
});
