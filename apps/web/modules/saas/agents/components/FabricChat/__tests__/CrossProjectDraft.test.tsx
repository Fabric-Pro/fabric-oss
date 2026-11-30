import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCrossProjectDraftSession } from "../CrossProjectDraft";

vi.mock("@saas/auth/lib/session-context", async () => {
	const { createContext } = await import("react");
	return { SessionContext: createContext({ user: { id: "example-user" } }) };
});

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
