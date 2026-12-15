import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	DEFAULT_PROJECT_DELEGATION_PREFERENCES,
	saveProjectDelegationPreferences,
} from "../../../lib/implementation-session-labels";
import { ProjectImplementationDefaultsSettings } from "../../ProjectImplementationDefaultsSettings";

const f = vi.hoisted(() => ({
	list: vi.fn(),
	savePreference: vi.fn(),
	error: vi.fn(),
}));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: { codingRuns: { remoteServers: f } },
}));
vi.mock("sonner", () => ({ toast: { error: f.error, success: vi.fn() } }));
vi.mock("../LoopReadinessPanel", () => ({
	useMachineReadiness: () => ({}),
	LoopReadinessPanel: () => null,
}));
vi.mock("../RemoteAgentServerPicker", () => ({
	LOOP_RELAY_ORIGIN: "https://relay.example.com",
	RemoteAgentServerPicker: ({
		onChange,
		value,
	}: {
		value: string;
		onChange: (value: string) => void;
	}) => (
		<button
			data-choice={value}
			type="button"
			onClick={() => onChange("example-new")}
		>
			Select another
		</button>
	),
}));
const project = { id: "example-project", organizationId: "example-org" };
const response = {
	enabled: true,
	servers: [
		{ id: "example-old", name: "Previous laptop", kind: "FABRIC_LOOP" },
		{ id: "example-new", name: "New laptop", kind: "FABRIC_LOOP" },
	],
};
function show() {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	render(
		<QueryClientProvider client={client}>
			<ProjectImplementationDefaultsSettings project={project} />
		</QueryClientProvider>,
	);
}
beforeEach(() => {
	vi.resetAllMocks();
	saveProjectDelegationPreferences(project.id, {
		...DEFAULT_PROJECT_DELEGATION_PREFERENCES,
		preferredServerId: "example-old",
	});
});
afterEach(() => window.localStorage.clear());
it("respects account choice over browser history and keeps a cleared choice empty", async () => {
	f.list
		.mockResolvedValueOnce({
			...response,
			preferredServerId: "example-new",
		})
		.mockResolvedValue({ ...response, preferredServerId: "" });
	f.savePreference.mockResolvedValue({ saved: true });
	show();
	expect(await screen.findByText("New laptop")).toBeVisible();
	fireEvent.click(screen.getByText("Change machine"));
	fireEvent.click(screen.getByText("Clear saved machine"));
	expect(await screen.findByText("Choose a machine")).toBeVisible();
	expect(f.savePreference).toHaveBeenCalledWith({
		projectId: project.id,
		organizationId: project.organizationId,
		serverId: null,
	});
	expect(screen.queryByText("Previous laptop")).toBeNull();
	expect(screen.getByText("Select another")).toHaveAttribute(
		"data-choice",
		"",
	);
});
it("does not silently adopt a previous browser choice if account access was lost", async () => {
	f.list.mockResolvedValue({
		...response,
		preferredServerId: "",
		preferredServerUnavailable: true,
	});
	show();
	expect(await screen.findByText("Machine unavailable")).toBeVisible();
	expect(screen.queryByText("Previous laptop")).toBeNull();
	expect(screen.getByText("Select another")).toHaveAttribute(
		"data-choice",
		"",
	);
	expect(f.savePreference).not.toHaveBeenCalled();
});
it("leaves the current choice intact when saving fails", async () => {
	f.list.mockResolvedValue({ ...response, preferredServerId: null });
	f.savePreference.mockRejectedValue(new Error("offline"));
	show();
	fireEvent.click(await screen.findByText("Change machine"));
	fireEvent.click(screen.getByText("Select another"));
	fireEvent.click(screen.getByText("Use New laptop on all devices"));
	await waitFor(() => expect(f.error).toHaveBeenCalledOnce());
	fireEvent.click(screen.getByText("Cancel"));
	expect(screen.getByText("Previous laptop")).toBeVisible();
	expect(screen.queryByText(/Your default on all devices/)).toBeNull();
});

it("opens repository setup without changing the machine", async () => {
	const onRepository = vi.fn();
	f.list.mockResolvedValue({ ...response, preferredServerId: "example-new" });
	render(
		<QueryClientProvider client={new QueryClient()}>
			<ProjectImplementationDefaultsSettings
				project={project}
				onRepository={onRepository}
			/>
		</QueryClientProvider>,
	);
	fireEvent.click(
		await screen.findByRole("button", { name: "Connect repository" }),
	);
	expect(onRepository).toHaveBeenCalledOnce();
	expect(f.savePreference).not.toHaveBeenCalled();
});
