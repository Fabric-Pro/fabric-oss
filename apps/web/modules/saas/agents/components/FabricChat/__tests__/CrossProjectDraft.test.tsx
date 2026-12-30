import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	act,
	cleanup,
	fireEvent,
	render,
	renderHook,
	screen,
	waitFor,
} from "@testing-library/react";
import { type ReactNode, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	CrossProjectAttachmentPicker,
	useCrossProjectDraftSession,
} from "../CrossProjectDraft";

vi.mock("@saas/auth/lib/session-context", async () => {
	const { createContext } = await import("react");
	return { SessionContext: createContext({ user: { id: "example-user" } }) };
});

const enabled = vi.hoisted(() => vi.fn(() => false));
vi.mock("@saas/shared/components/FeatureFlagProvider", () => ({
	useFeatureFlag: enabled,
}));
vi.mock("../shared/ChatInput", () => ({ ChatInput: () => null }));

const projects = [
	{ id: "project-a", name: "Alpha" },
	{ id: "project-b", name: "Beta" },
	{ id: "project-c", name: "Gamma" },
];

const fetchDraft = vi.fn<typeof fetch>();

function renderDraftSession() {
	const client = new QueryClient();
	return renderHook(
		({ session }) => useCrossProjectDraftSession("example-org", session),
		{
			initialProps: { session: "first" },
			wrapper: ({ children }: { children: ReactNode }) => (
				<QueryClientProvider client={client}>
					{children}
				</QueryClientProvider>
			),
		},
	);
}

function bodyForRequest(index: number) {
	const body = fetchDraft.mock.calls[index]?.[1]?.body;
	if (typeof body !== "string") {
		throw new Error("Expected a JSON draft request");
	}
	return JSON.parse(body);
}

beforeEach(() => {
	fetchDraft.mockReset();
	vi.stubGlobal("fetch", fetchDraft);
});

afterEach(() => vi.unstubAllGlobals());

describe("the active cross-project attachment", () => {
	it("uses the same attached projects for consecutive sends and drops a removed project", async () => {
		fetchDraft.mockImplementation(async () =>
			Response.json({ text: "Example draft", sources: [] }),
		);
		const { result } = renderDraftSession();
		act(() => result.current.select(projects));
		expect(result.current.active).toBe(true);

		act(() => {
			result.current.send("First prompt");
		});
		await waitFor(() =>
			expect(result.current.draft.status).toBe("success"),
		);
		act(() => {
			result.current.send("Follow-up");
		});
		await waitFor(() =>
			expect(result.current.draft.status).toBe("success"),
		);
		expect(bodyForRequest(1)).toEqual({
			organizationId: "example-org",
			projectIds: projects.map(({ id }) => id),
			prompt: "Follow-up",
		});

		act(() => result.current.select(projects.slice(0, 2)));
		expect(result.current.draft.status).toBe("idle");
		act(() => {
			result.current.send("After removal");
		});
		await waitFor(() =>
			expect(result.current.draft.status).toBe("success"),
		);
		expect(bodyForRequest(2)).toEqual({
			organizationId: "example-org",
			projectIds: ["project-a", "project-b"],
			prompt: "After removal",
		});

		act(() => result.current.select([]));
		expect(result.current.active).toBe(false);
		expect(result.current.send("Ordinary mode owns this")).toBe(false);
		expect(fetchDraft).toHaveBeenCalledTimes(3);
	});

	it("keeps a revoked selection in read-only mode until the caller chooses the next step", async () => {
		fetchDraft.mockResolvedValue(new Response(null, { status: 403 }));
		const { result } = renderDraftSession();
		act(() => result.current.select(projects));
		act(() => {
			result.current.send("A source I used to have");
		});

		await waitFor(() => expect(result.current.draft.status).toBe("error"));
		expect(result.current.active).toBe(true);
		expect(result.current.projects).toEqual([]);
		expect(result.current.send("Do not fall through")).toBe(false);
		expect(fetchDraft).toHaveBeenCalledOnce();
	});

	it("clears stale sources without sending a disabled team's draft to regular chat", async () => {
		fetchDraft.mockResolvedValueOnce(
			Response.json({ code: "FEATURE_DISABLED" }, { status: 404 }),
		);
		const { result, rerender } = renderDraftSession();
		act(() => result.current.select(projects));
		act(() => {
			result.current.send("Make a draft");
		});
		await waitFor(() => expect(result.current.draft.status).toBe("error"));
		expect(result.current.unavailable).toBe(true);
		expect(result.current.active).toBe(true);
		expect(result.current.projects).toEqual([]);
		expect(result.current.send("Do not fall through")).toBe(false);
		expect(fetchDraft).toHaveBeenCalledOnce();
		act(() => result.current.select([]));
		expect(result.current.active).toBe(false);
		expect(result.current.unavailable).toBe(true);
		rerender({ session: "next" });
		expect(result.current.unavailable).toBe(false);
	});

	it("aborts an outdated response and clears the roster when leaving and reopening a session", async () => {
		let finish: (response: Response) => void = () => {};
		fetchDraft.mockImplementation(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		const { result, rerender } = renderDraftSession();
		act(() => result.current.select(projects));
		act(() => {
			result.current.send("In progress");
		});
		const oldSignal = fetchDraft.mock.calls[0]?.[1]?.signal;

		rerender({ session: "second" });
		expect(oldSignal?.aborted).toBe(true);
		rerender({ session: "first" });
		await act(async () => {
			finish(Response.json({ text: "Old response", sources: [] }));
		});
		expect(result.current.projects).toEqual([]);
		expect(result.current.draft.status).toBe("idle");
	});
});

function Composer() {
	const session = useCrossProjectDraftSession("example-org", "first");
	return <CrossProjectAttachmentPicker session={session} />;
}
function renderPicker(enrolled: boolean) {
	enabled.mockReturnValue(enrolled);
	return render(
		<QueryClientProvider client={new QueryClient()}>
			<StrictMode>
				<Composer />
			</StrictMode>
		</QueryClientProvider>,
	);
}
describe("project picker availability", () => {
	afterEach(() => {
		cleanup();
		enabled.mockReset();
	});
	it("skips the catalog entirely when the organization is not enrolled", () => {
		renderPicker(false);
		expect(enabled).toHaveBeenCalledWith("CROSS_PROJECT_AI_CONTEXT");
		expect(fetchDraft).not.toHaveBeenCalled();
		expect(screen.queryByRole("button")).toBeNull();
	});
	it("loads the catalog only on open and respects the server selection limit", async () => {
		fetchDraft.mockResolvedValueOnce(
			Response.json({ projects, maxProjects: 2, nextOffset: null }),
		);
		renderPicker(true);
		expect(fetchDraft).not.toHaveBeenCalled();
		fireEvent.click(
			screen.getByRole("button", { name: "Attach multiple projects" }),
		);
		fireEvent.click(await screen.findByLabelText("Alpha"));
		fireEvent.click(screen.getByLabelText("Beta"));
		expect(screen.getByLabelText("Gamma")).toBeDisabled();
		expect(
			screen.getByRole("button", { name: "Apply project selection" }),
		).toBeEnabled();
		expect(fetchDraft).toHaveBeenCalledOnce();
	});
	it("lets the user retry a missing route without reporting lost team access", async () => {
		fetchDraft
			.mockResolvedValueOnce(new Response(null, { status: 404 }))
			.mockResolvedValueOnce(
				Response.json({ projects, maxProjects: 2, nextOffset: null }),
			);
		renderPicker(true);
		fireEvent.click(
			screen.getByRole("button", { name: "Attach multiple projects" }),
		);
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Could not load projects",
		);
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		expect(await screen.findByLabelText("Alpha")).toBeVisible();
	});
	it("recovers after a failed lookup and explains revoked availability", async () => {
		fetchDraft
			.mockResolvedValueOnce(new Response(null, { status: 503 }))
			.mockResolvedValueOnce(
				Response.json({ code: "FEATURE_DISABLED" }, { status: 404 }),
			);
		renderPicker(true);
		fireEvent.click(
			screen.getByRole("button", { name: "Attach multiple projects" }),
		);
		fireEvent.click(
			await screen.findByRole("button", { name: "Try again" }),
		);
		expect(await screen.findByText(/no longer available/)).toBeTruthy();
		expect(screen.queryByRole("searchbox")).toBeNull();
		expect(
			screen.queryByRole("button", { name: "Apply project selection" }),
		).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(screen.queryByText("Attach multiple projects")).toBeNull();
		expect(screen.queryByText("No matching projects.")).toBeNull();
	});
});
