import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const searchChat = vi.hoisted(() => vi.fn());

vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		projects: {
			stories: {
				searchChat: {
					mutationOptions: () => ({ mutationFn: searchChat }),
				},
			},
		},
	},
}));

import { RoadmapAiSearchSheet } from "../RoadmapAiSearchSheet";

beforeAll(() => {
	if (!Element.prototype.scrollIntoView) {
		Element.prototype.scrollIntoView = () => {};
	}
});

beforeEach(() => {
	searchChat.mockReset();
});

function turn(
	overrides: Partial<{
		reply: string;
		matches: Array<{
			storyId: string;
			identifier: string;
			title: string;
			closed: boolean;
		}>;
		ended: boolean;
	}> = {},
) {
	return {
		reply: "F-12 Sign-in with SSO looks like it.",
		outcome: "results",
		matches: [
			{
				storyId: "story_sso",
				identifier: "F-12",
				title: "Sign-in with SSO",
				closed: false,
			},
		],
		turn: 1,
		maxTurns: 4,
		ended: false,
		...overrides,
	};
}

function renderSheet(query = "code base") {
	const onClose = vi.fn();
	const client = new QueryClient({
		defaultOptions: { mutations: { retry: false } },
	});
	render(
		<QueryClientProvider client={client}>
			<RoadmapAiSearchSheet
				projectId="project_1"
				basePath="/app/example-org"
				seed={{ query, key: 1 }}
				onClose={onClose}
			/>
		</QueryClientProvider>,
	);
	return { onClose };
}

function sentMessages(call: number) {
	return searchChat.mock.calls[call]?.[0]?.messages;
}

describe("RoadmapAiSearchSheet", () => {
	it("sends the search box text as the first message and links each match to its work item", async () => {
		searchChat.mockResolvedValueOnce(turn());

		renderSheet("  code base ");

		expect(await screen.findByText("code base")).toBeInTheDocument();
		await screen.findByText("F-12 Sign-in with SSO looks like it.");
		expect(searchChat).toHaveBeenCalledTimes(1);
		expect(searchChat.mock.calls[0]?.[0]).toEqual({
			projectId: "project_1",
			messages: [{ role: "user", content: "code base" }],
		});
		const matches = screen.getByRole("list", {
			name: "Matching work items",
		});
		expect(
			within(matches).getByRole("link", {
				name: /F-12 Sign-in with SSO/,
			}),
		).toHaveAttribute(
			"href",
			"/app/example-org/projects/project_1/stories/story_sso",
		);
	});

	it("sends the whole thread with each follow-up", async () => {
		const user = userEvent.setup();
		searchChat
			.mockResolvedValueOnce(
				turn({ reply: "Recent, or an older ticket?", matches: [] }),
			)
			.mockResolvedValueOnce(turn());
		renderSheet("code base");
		await screen.findByText("Recent, or an older ticket?");

		await user.type(
			screen.getByLabelText("Message to AI search"),
			"an old one about migrations{Enter}",
		);

		await waitFor(() => expect(searchChat).toHaveBeenCalledTimes(2));
		expect(sentMessages(1)).toEqual([
			{ role: "user", content: "code base" },
			{ role: "assistant", content: "Recent, or an older ticket?" },
			{ role: "user", content: "an old one about migrations" },
		]);
	});

	it("ends the thread when the server says so, and offers a new search", async () => {
		const user = userEvent.setup();
		searchChat.mockResolvedValueOnce(
			turn({
				reply: "I couldn't find a confident match.",
				matches: [],
				ended: true,
			}),
		);
		renderSheet();
		await screen.findByText("I couldn't find a confident match.");

		expect(
			screen.queryByLabelText("Message to AI search"),
		).not.toBeInTheDocument();
		expect(screen.getByText("This search has ended.")).toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: "New search" }));

		expect(screen.getByLabelText("Message to AI search")).toHaveFocus();
		expect(
			screen.queryByText("I couldn't find a confident match."),
		).not.toBeInTheDocument();
	});

	it("keeps the thread at the sheet's width when a match title is long", async () => {
		// Radix gives the viewport's child `display: table`, which grew to the
		// longest match title and clipped the bubbles on staging. jsdom has no
		// layout engine, so this locks the mechanism, not the measured width.
		searchChat.mockResolvedValueOnce(turn());
		renderSheet();
		await screen.findByText("F-12 Sign-in with SSO looks like it.");

		const viewport = document.querySelector(
			"[data-radix-scroll-area-viewport]",
		);
		expect(viewport).not.toBeNull();
		expect(viewport?.parentElement?.className).toContain(
			"[&_[data-radix-scroll-area-viewport]>div]:!block",
		);
	});

	it("waits for the person's words when the search box was empty", () => {
		renderSheet("   ");

		expect(searchChat).not.toHaveBeenCalled();
		expect(
			screen.getByLabelText("Message to AI search"),
		).toBeInTheDocument();
	});

	it("shows a failure and retries the same thread", async () => {
		const user = userEvent.setup();
		searchChat
			.mockRejectedValueOnce(new Error("No AI provider is configured."))
			.mockResolvedValueOnce(turn());
		renderSheet("code base");

		expect(await screen.findByRole("alert")).toHaveTextContent(
			"No AI provider is configured.",
		);
		await user.click(screen.getByRole("button", { name: "Try again" }));

		await screen.findByText("F-12 Sign-in with SSO looks like it.");
		expect(sentMessages(1)).toEqual([
			{ role: "user", content: "code base" },
		]);
	});

	it("closes without choosing a result", async () => {
		const user = userEvent.setup();
		searchChat.mockResolvedValueOnce(turn());
		const { onClose } = renderSheet();
		await screen.findByText("F-12 Sign-in with SSO looks like it.");

		await user.click(screen.getByRole("button", { name: "Close" }));

		expect(onClose).toHaveBeenCalledTimes(1);
	});
});
