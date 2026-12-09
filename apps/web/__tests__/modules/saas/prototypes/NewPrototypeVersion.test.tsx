/**
 * "New version from feedback" on a prototype page (Fizzy #2611): shown only to
 * the page's owner on a prototype while the flag is on; a dialog that picks
 * the comments left since the latest version and marks older ones "earlier";
 * the payload it sends; and a banner that refreshes the page in place instead
 * of navigating when the run succeeds.
 *
 * react-query is real; the oRPC and tool clients are replaced with mocks. The
 * global next-intl mock renders bare keys.
 */

import { FeatureFlagProvider } from "@saas/shared/components/FeatureFlagProvider";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
	resolveStyleMock,
	iterateMock,
	getRunMock,
	getHistoryMock,
	callFabricToolMock,
	pushMock,
	toastMock,
} = vi.hoisted(() => ({
	resolveStyleMock: vi.fn(),
	iterateMock: vi.fn(),
	getRunMock: vi.fn(),
	getHistoryMock: vi.fn(),
	callFabricToolMock: vi.fn(),
	pushMock: vi.fn(),
	toastMock: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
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
			iterate: {
				mutationOptions: (options: Record<string, unknown>) => ({
					...options,
					mutationFn: (input: unknown) => iterateMock(input),
				}),
			},
		},
	},
}));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: { frames: { getHistory: getHistoryMock } },
}));
vi.mock("@saas/mcp/lib/fabric-tool-client", () => ({
	callFabricTool: callFabricToolMock,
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

import { NewPrototypeVersionButton } from "@saas/prototypes/components/NewPrototypeVersionButton";
import { PrototypeVersionBanner } from "@saas/prototypes/components/PrototypeVersionBanner";

const PROTOTYPE_PAGE = {
	frameId: "frame-1",
	projectId: "project-1",
	ownedByCaller: true,
	sourceRunType: "prototype",
	styleSource: "default",
};

function renderWithClient(ui: ReactElement, flag = true) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	const flags = { PROTOTYPE_SANDBOX: flag } as never;
	render(
		<QueryClientProvider client={queryClient}>
			<FeatureFlagProvider value={flags}>{ui}</FeatureFlagProvider>
		</QueryClientProvider>,
	);
}

function renderButton(
	frame: Partial<typeof PROTOTYPE_PAGE> = {},
	options: { flag?: boolean; onStarted?: () => void } = {},
) {
	renderWithClient(
		<NewPrototypeVersionButton
			frame={{ ...PROTOTYPE_PAGE, ...frame }}
			organizationId="org-1"
			generating={false}
			onStarted={options.onStarted ?? vi.fn()}
		/>,
		options.flag,
	);
}

async function openDialog() {
	const user = userEvent.setup();
	await user.click(screen.getByRole("button", { name: "iterate.button" }));
	await screen.findByRole("dialog");
	return user;
}

const checkboxFor = (text: string) =>
	screen.getByRole("checkbox", { name: new RegExp(text) });

beforeEach(() => {
	vi.clearAllMocks();
	// Oldest first, as the comment list returns them.
	callFabricToolMock.mockResolvedValue({
		comments: [
			{
				id: "c-old",
				text: "Old remark",
				at: "2026-12-01T10:00:00.000Z",
				author: { id: "u-2", name: "Dev Example" },
			},
			{
				id: "c-new",
				text: "Make the table sortable",
				at: "2026-12-05T10:00:00.000Z",
				author: { id: "u-2", name: "Dev Example" },
			},
		],
	});
	getHistoryMock.mockResolvedValue({
		history: [{ id: "edit-1", editedAt: "2026-12-03T10:00:00.000Z" }],
	});
	resolveStyleMock.mockResolvedValue({
		source: "design-system",
		reason: "Style taken from the project's design system document",
		defaultedFields: [],
		disclosureRequired: true,
		designDocumentNeeded: false,
	});
	iterateMock.mockResolvedValue({ runId: "run-2", status: "PENDING" });
});

describe("NewPrototypeVersionButton", () => {
	it("is shown to the owner of a prototype page", () => {
		renderButton();
		expect(
			screen.getByRole("button", { name: "iterate.button" }),
		).toBeInTheDocument();
	});

	it.each([
		["the flag is off", {}, false],
		["the caller does not own the page", { ownedByCaller: false }, true],
		["the page is not a prototype", { sourceRunType: undefined }, true],
		["the page is outside a project", { projectId: undefined }, true],
	])("is hidden when %s", (_case, frame, flag) => {
		renderButton(frame, { flag });
		expect(screen.queryByRole("button")).not.toBeInTheDocument();
	});

	it("picks the comments left since the latest version and marks older ones earlier", async () => {
		renderButton();
		await openDialog();

		await waitFor(() =>
			expect(checkboxFor("Make the table sortable")).toBeChecked(),
		);
		expect(checkboxFor("Old remark")).not.toBeChecked();
		expect(checkboxFor("Old remark")).toHaveAccessibleName(
			/iterate\.earlier/,
		);
		expect(getHistoryMock).toHaveBeenCalledWith({
			id: "frame-1",
			organizationId: "org-1",
			limit: 1,
		});
	});

	it("sends the picked comments, the note and the mode, and reports the run", async () => {
		const onStarted = vi.fn();
		renderButton({}, { onStarted });
		const user = await openDialog();
		await waitFor(() =>
			expect(checkboxFor("Make the table sortable")).toBeChecked(),
		);

		await user.click(checkboxFor("Old remark"));
		await user.type(
			screen.getByLabelText("iterate.noteLabel"),
			"  wider columns  ",
		);
		await user.click(
			screen.getByRole("button", { name: "iterate.submit" }),
		);

		await waitFor(() =>
			expect(iterateMock).toHaveBeenCalledWith({
				projectId: "project-1",
				frameId: "frame-1",
				commentIds: ["c-new", "c-old"],
				note: "wider columns",
				mode: "edit",
				acknowledgeStyleDisclosure: false,
			}),
		);
		expect(onStarted).toHaveBeenCalledWith({
			runId: "run-2",
			commentCount: 2,
		});
		expect(resolveStyleMock).not.toHaveBeenCalled();
	});

	it("cannot submit with no comment picked and no note", async () => {
		renderButton();
		const user = await openDialog();
		await waitFor(() =>
			expect(checkboxFor("Make the table sortable")).toBeChecked(),
		);
		const submit = screen.getByRole("button", { name: "iterate.submit" });
		expect(submit).toBeEnabled();

		await user.click(checkboxFor("Make the table sortable"));

		expect(submit).toBeDisabled();
	});

	it("asks for the disclosure on an edit of a page styled from the design document", async () => {
		renderButton({ styleSource: "design-system" });
		const user = await openDialog();
		await waitFor(() =>
			expect(checkboxFor("Make the table sortable")).toBeChecked(),
		);
		const submit = screen.getByRole("button", { name: "iterate.submit" });
		expect(submit).toBeDisabled();

		await user.click(screen.getByRole("checkbox", { name: "disclosure" }));

		expect(submit).toBeEnabled();
	});

	it("shows the project's style and asks for the disclosure on a rebuild when the API says so", async () => {
		renderButton();
		const user = await openDialog();
		await waitFor(() =>
			expect(checkboxFor("Make the table sortable")).toBeChecked(),
		);

		await user.click(
			screen.getByRole("radio", { name: /iterate\.mode\.rebuild/ }),
		);

		expect(
			await screen.findByTestId("prototype-style"),
		).toBeInTheDocument();
		const submit = screen.getByRole("button", { name: "iterate.submit" });
		expect(submit).toBeDisabled();
		await user.click(screen.getByRole("checkbox", { name: "disclosure" }));
		await user.click(submit);

		await waitFor(() =>
			expect(iterateMock).toHaveBeenCalledWith(
				expect.objectContaining({
					mode: "rebuild",
					acknowledgeStyleDisclosure: true,
				}),
			),
		);
	});
});

describe("PrototypeVersionBanner", () => {
	function renderBanner(callbacks: {
		onSucceeded: () => void;
		onFinished: () => void;
	}) {
		renderWithClient(
			<PrototypeVersionBanner
				projectId="project-1"
				runId="run-2"
				commentCount={2}
				{...callbacks}
			/>,
		);
	}

	it("stays above the page while the run is in flight", async () => {
		getRunMock.mockResolvedValue({
			status: "RUNNING",
			frameId: null,
			error: null,
		});
		renderBanner({ onSucceeded: vi.fn(), onFinished: vi.fn() });

		expect(
			await screen.findByTestId("prototype-version-banner"),
		).toHaveTextContent("iterate.generating");
	});

	it("refreshes the page in place on success, without navigating", async () => {
		getRunMock.mockResolvedValue({
			status: "SUCCEEDED",
			frameId: "frame-1",
			error: null,
		});
		const onSucceeded = vi.fn();
		const onFinished = vi.fn();
		renderBanner({ onSucceeded, onFinished });

		await waitFor(() => expect(onFinished).toHaveBeenCalled());
		expect(onSucceeded).toHaveBeenCalledTimes(1);
		expect(toastMock.success).toHaveBeenCalledWith("iterate.succeeded");
		expect(pushMock).not.toHaveBeenCalled();
	});

	it("shows the run's own message when it fails", async () => {
		getRunMock.mockResolvedValue({
			status: "FAILED",
			frameId: null,
			error: "The page this version was for was deleted.",
		});
		const onSucceeded = vi.fn();
		const onFinished = vi.fn();
		renderBanner({ onSucceeded, onFinished });

		await waitFor(() => expect(onFinished).toHaveBeenCalled());
		expect(toastMock.error).toHaveBeenCalledWith(
			"The page this version was for was deleted.",
		);
		expect(onSucceeded).not.toHaveBeenCalled();
	});
});
