/**
 * Replacing a saved token in place: the new secret goes to
 * `credentialManager.update` for the same credential id, and a GitHub token
 * the server refuses keeps the dialog open with its checklist.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
	update: vi.fn(),
	toastError: vi.fn(),
	toastSuccess: vi.fn(),
}));

vi.mock("sonner", () => ({
	toast: { success: m.toastSuccess, error: m.toastError, info: vi.fn() },
}));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		credentialManager: { update: (input: unknown) => m.update(input) },
	},
}));

import { UpdateCredentialSecretDialog } from "../UpdateCredentialSecretDialog";

function renderDialog(kind = "PAT") {
	const onUpdated = vi.fn();
	render(
		<QueryClientProvider client={new QueryClient()}>
			<UpdateCredentialSecretDialog
				organizationId="org-1"
				credential={{ id: "cred-1", label: "dev@example.com", kind }}
				onUpdated={onUpdated}
			/>
		</QueryClientProvider>,
	);
	return { onUpdated, user: userEvent.setup() };
}

beforeEach(() => {
	m.update.mockReset();
	m.toastError.mockReset();
	m.toastSuccess.mockReset();
});

describe("UpdateCredentialSecretDialog", () => {
	it("replaces the token of the same credential", async () => {
		m.update.mockResolvedValue({ credential: { id: "cred-1" } });
		const { onUpdated, user } = renderDialog();

		await user.click(screen.getByRole("button", { name: "Update token" }));
		await user.type(screen.getByLabelText("New token"), "ghp_new_value");
		await user.click(screen.getByRole("button", { name: "Update" }));

		expect(m.update).toHaveBeenCalledWith({
			organizationId: "org-1",
			id: "cred-1",
			secret: "ghp_new_value",
			username: undefined,
			confirmFineGrainedPermissions: false,
		});
		expect(onUpdated).toHaveBeenCalled();
	});

	it("asks for the user name of a user + token credential", async () => {
		m.update.mockResolvedValue({ credential: { id: "cred-1" } });
		const { user } = renderDialog("BASIC");

		await user.click(screen.getByRole("button", { name: "Update token" }));
		await user.type(screen.getByLabelText("New token"), "secret-value");
		expect(screen.getByRole("button", { name: "Update" })).toBeDisabled();
		await user.type(screen.getByLabelText("User name"), "dev");
		await user.click(screen.getByRole("button", { name: "Update" }));

		expect(m.update).toHaveBeenCalledWith(
			expect.objectContaining({
				username: "dev",
				secret: "secret-value",
			}),
		);
	});

	it("keeps the dialog open with the checklist when GitHub refuses the token", async () => {
		m.update.mockRejectedValue(
			Object.assign(new Error("This token is missing: workflow."), {
				code: "BAD_REQUEST",
				data: {
					reason: "GITHUB_TOKEN_MISSING_SCOPES",
					tokenType: "classic",
					required: ["repo", "workflow"],
					missing: ["workflow"],
				},
			}),
		);
		const { onUpdated, user } = renderDialog();

		await user.click(screen.getByRole("button", { name: "Update token" }));
		await user.type(screen.getByLabelText("New token"), "ghp_short");
		await user.click(screen.getByRole("button", { name: "Update" }));

		expect(
			await screen.findByText(/missing workflow/i),
		).toBeInTheDocument();
		expect(onUpdated).not.toHaveBeenCalled();
		expect(m.toastError).not.toHaveBeenCalled();
	});

	it("names a key a key", async () => {
		renderDialog("API_KEY");
		expect(
			screen.getByRole("button", { name: "Update key" }),
		).toBeInTheDocument();
	});
});
