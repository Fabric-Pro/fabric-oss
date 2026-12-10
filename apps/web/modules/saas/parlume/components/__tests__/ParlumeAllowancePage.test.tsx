import { ORPCError } from "@orpc/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ParlumeAllowancePage } from "../ParlumeAllowancePage";
import { PROJECT_BASE_PATH } from "./fixtures";

const mocks = vi.hoisted(() => ({
	allowance: vi.fn(),
	grantAllowance: vi.fn(),
}));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: { projects: { parlume: mocks } },
}));

function allowance(
	overrides: Partial<{
		participantName: string;
		status: "pending" | "granted" | "expired";
		grantedByName: string | null;
		expiresAt: Date;
	}> = {},
) {
	return {
		participantName: "Guest One",
		status: "pending" as const,
		grantedByName: null,
		expiresAt: new Date("2026-10-01T10:30:00Z"),
		...overrides,
	};
}

function showPage() {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false, gcTime: 0 } },
	});
	render(
		<QueryClientProvider client={client}>
			<ParlumeAllowancePage
				projectId="example-project"
				token="example-token"
				projectBasePath={PROJECT_BASE_PATH}
			/>
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	vi.resetAllMocks();
	mocks.allowance.mockResolvedValue(allowance());
});
afterEach(cleanup);

describe("ParlumeAllowancePage", () => {
	it("asks to allow the participant for this meeting only, and changes nothing on opening", async () => {
		showPage();

		expect(
			await screen.findByRole("heading", {
				level: 1,
				name: "Allow Guest One in this meeting?",
			}),
		).toBeInTheDocument();
		expect(screen.getByText(/for this meeting only/)).toBeInTheDocument();
		expect(
			screen.getByText(/does not give\s+Guest One access to Fabric/),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Allow for this meeting" }),
		).toBeEnabled();
		expect(mocks.grantAllowance).not.toHaveBeenCalled();
	});

	it("allows the participant with one button and shows who allowed them", async () => {
		mocks.grantAllowance.mockResolvedValue({
			status: "granted",
			sessionId: "s2",
		});
		mocks.allowance
			.mockResolvedValueOnce(allowance())
			.mockResolvedValue(
				allowance({ status: "granted", grantedByName: "Dev One" }),
			);

		showPage();
		await userEvent.click(
			await screen.findByRole("button", {
				name: "Allow for this meeting",
			}),
		);

		expect(mocks.grantAllowance).toHaveBeenCalledWith({
			projectId: "example-project",
			token: "example-token",
		});
		expect(
			await screen.findByRole("heading", {
				level: 1,
				name: "Guest One is allowed in this meeting",
			}),
		).toBeInTheDocument();
		expect(
			screen.getByText(/Dev One allowed Guest One for this meeting\./),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Allow for this meeting" }),
		).not.toBeInTheDocument();
	});

	it("shows why the rejoin failed and keeps the link usable", async () => {
		mocks.grantAllowance.mockRejectedValue(
			new ORPCError("CONFLICT", {
				message:
					"Parlume is already in this meeting. Its session is leaving; invite Parlume again once it has left.",
			}),
		);

		showPage();
		await userEvent.click(
			await screen.findByRole("button", {
				name: "Allow for this meeting",
			}),
		);

		expect(await screen.findByRole("alert")).toHaveTextContent(
			/Its session is leaving/,
		);
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: "Allow for this meeting" }),
			).toBeEnabled(),
		);
	});

	it("says an expired link allowed nothing", async () => {
		mocks.allowance.mockResolvedValue(allowance({ status: "expired" }));

		showPage();

		expect(
			await screen.findByRole("heading", {
				level: 1,
				name: "This link has expired",
			}),
		).toBeInTheDocument();
		expect(screen.getByText(/Nothing was allowed/)).toBeInTheDocument();
		expect(screen.queryByRole("button")).not.toBeInTheDocument();
	});

	it("shows a visitor who may not allow only the refusal, never the participant", async () => {
		mocks.allowance.mockRejectedValue(
			new ORPCError("FORBIDDEN", {
				message:
					"Only a project Editor or Admin who is in this meeting can allow attendees.",
			}),
		);

		showPage();

		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Only a project Editor or Admin who is in this meeting can allow attendees.",
		);
		expect(screen.queryByText(/Guest One/)).not.toBeInTheDocument();
		expect(screen.queryByRole("button")).not.toBeInTheDocument();
	});

	it("treats a link of another project as unknown", async () => {
		mocks.allowance.mockRejectedValue(
			new ORPCError("NOT_FOUND", { message: "not found" }),
		);

		showPage();

		expect(await screen.findByRole("alert")).toHaveTextContent(
			"This link does not exist in this project, or it is no longer valid.",
		);
	});
});
