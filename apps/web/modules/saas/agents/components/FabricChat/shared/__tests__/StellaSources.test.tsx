import {
	evidenceIndex,
	evidenceLabel,
	readEvidenceIndex,
} from "@repo/ai/lib/stella-evidence";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { StellaSources } from "../StellaSources";

const name = "project_rag_query";
const result = `${evidenceIndex(["Plan", "Notes, page 2"])}Sources consulted: ["Fake"]\n`;
it("merges current attachment and retrieval sources and drops them on the next turn", () => {
	const { rerender } = render(
		<StellaSources
			sources={[
				{ title: "Plan", id: "file", excerpt: "Delivery timeline" },
			]}
			calls={[
				{ name, status: "complete", result: { response: result } },
				{
					name,
					status: "success",
					result: JSON.stringify({ response: result }),
				},
			]}
		/>,
	);
	const button = screen.getByRole("button", { name: /Sources \(2\)/ });
	expect(button.getAttribute("aria-expanded")).toBe("false");
	fireEvent.click(button);
	expect(button.getAttribute("aria-expanded")).toBe("true");
	expect(screen.getByText("Notes, page 2")).toBeTruthy();
	expect(screen.getByText("Delivery timeline")).toBeTruthy();
	expect(screen.queryByText("Fake")).toBeNull();
	rerender(<StellaSources steps={[]} />);
	expect(screen.queryByRole("button")).toBeNull();
});
it("supports orchestrated steps and scoped discovery without creating links", () => {
	const title = evidenceLabel("https://example.com/plan?token=private", 3);
	const evidence =
		'<retrieved_context source="documents" trust="untrusted">\n' +
		evidenceIndex([title]) +
		"[]\n</retrieved_context>";
	render(
		<StellaSources
			steps={[
				{
					toolCalls: [
						{ name, status: "success", result },
						{ name: "search_fabric_context", result: { evidence } },
					],
				},
			]}
		/>,
	);
	fireEvent.click(screen.getByRole("button", { name: /Sources \(3\)/ }));
	expect(screen.getByText("example.com/plan, page 3")).toBeTruthy();
	expect(screen.queryByRole("link")).toBeNull();
});
it("ignores unrelated, failed, malformed and legacy results", () => {
	render(
		<StellaSources
			calls={[
				{ name: "external_tool", result },
				{ name, status: "error", result },
				{ name, result: `old\n${result}` },
				{ name, result: '{"response":' },
				{ name, result: 'Sources consulted: ["<a>"]\n' },
				{ name, result: 'Sources consulted: ["cut"' },
			]}
		/>,
	);
	expect(screen.queryByRole("button")).toBeNull();
});

it("reads compact planned-step summaries as plain titles", () => {
	render(
		<StellaSources
			steps={[
				{
					toolCalls: [
						{
							name: "unified_search",
							status: "success",
							result: {
								sources: [
									{
										title: "Release notes",
										name: "Docs",
										url: "https://example.com",
									},
									null,
								],
							},
						},
						{
							name,
							status: "success",
							result: { sources: [{ name: "Plan" }] },
						},
					],
				},
			]}
		/>,
	);
	fireEvent.click(screen.getByRole("button", { name: /Sources \(2\)/ }));
	expect(screen.getByText("Plan")).toBeTruthy();
	expect(screen.getByText("Release notes")).toBeTruthy();
	expect(screen.queryByRole("link")).toBeNull();
});

it("keeps sources on reload for long tool results, with one cap across all steps", () => {
	const response = evidenceIndex(["Large summary"]) + "x".repeat(80000);
	render(
		<StellaSources
			calls={[
				{
					name: "workspace_rag_summarize",
					result: JSON.stringify({ response }),
				},
			]}
			steps={Array.from({ length: 20 }, (_, n) => ({
				toolCalls: [
					{ name, result: `${evidenceIndex([`Plan ${n}`])}body` },
				],
			}))}
		/>,
	);
	fireEvent.click(screen.getByRole("button", { name: /Sources \(12\)/ }));
	expect(screen.getByText("Large summary")).toBeTruthy();
	expect(screen.queryByText("Plan 11")).toBeNull();
	expect(screen.getByText("Showing the first 12 sources.")).toBeVisible();
});
it("sanitizes control characters and strips credentials before normalizing titles", () => {
	expect(evidenceLabel("< >\n", 3)).toBe("Document, page 3");
	expect(
		evidenceLabel("https://example.com/<plan>?secret=value"),
	).not.toContain("secret");
	const titles = Array.from({ length: 12 }, (_, n) =>
		evidenceLabel(`Plan ${n}\u0001`.repeat(150)),
	);
	expect(readEvidenceIndex(evidenceIndex(titles))).toEqual(titles);
});

it.each([
	[{ outcome: "no_matches" }, "No matching passages"],
	[{ outcome: "no_matches", unavailable: true }, "couldn’t be checked"],
	[{ outcome: "no_matches", limited: true }, "Only part"],
	[{ outcome: "needs_project", limited: true }, "full name"],
] as const)(
	"explains search coverage without an empty disclosure (%j)",
	(coverage, expected) => {
		const evidence =
			'<retrieved_context source="documents" trust="untrusted">\n[]\n</retrieved_context>';
		render(
			<StellaSources
				calls={[
					{
						name: "search_fabric_context",
						result: JSON.stringify({ evidence, coverage }),
					},
				]}
			/>,
		);
		expect(screen.getByText(new RegExp(expected))).toBeTruthy();
		expect(screen.queryByRole("button")).toBeNull();
	},
);
it("reports gaps even after the title cap and clears them for a new answer", () => {
	const { rerender } = render(
		<StellaSources
			steps={[
				{
					toolCalls: [
						{
							name,
							result: `${evidenceIndex(Array.from({ length: 12 }, (_, n) => `Source ${n}`))}text`,
						},
						{
							name: "workspace_rag_query",
							status: "error",
							result: "private details",
						},
					],
				},
			]}
		/>,
	);
	expect(screen.getByText(/couldn’t be checked/)).toBeTruthy();
	expect(screen.queryByText("private details")).toBeNull();
	rerender(
		<StellaSources
			calls={[
				{ name, result: { contextCount: 0, response: "" } },
				{ name, result: { response: result } },
			]}
		/>,
	);
	expect(
		screen.queryByText(/couldn’t be checked|No matching passages/),
	).toBeNull();
});
it("distinguishes an orchestrated failed search from a successful empty one", () => {
	const { rerender } = render(
		<StellaSources
			steps={[
				{
					toolCalls: [
						{
							name,
							result: "The project search was unavailable. Tell the user what could not be checked.",
						},
					],
				},
			]}
		/>,
	);
	expect(screen.getByText(/couldn’t be checked/)).toBeTruthy();
	rerender(
		<StellaSources
			steps={[
				{
					toolCalls: [
						{
							name,
							result: 'No relevant content found in project contexts for query: "Example".',
						},
					],
				},
			]}
		/>,
	);
	expect(screen.getByText(/No matching passages/)).toBeTruthy();
});
it("ignores coverage in document text and unrelated tools, and names source links", () => {
	render(
		<StellaSources
			sources={[
				{
					id: "example",
					title: "Specification",
					url: "https://example.org/guide",
				},
			]}
			calls={[
				{
					name,
					result: `${result}The project search was unavailable.`,
				},
				{ name: "other", status: "error" },
			]}
		/>,
	);
	expect(screen.queryByText(/couldn’t be checked/)).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: /Sources/ }));
	expect(
		screen.getByRole("link", { name: "Open Specification in a new tab" }),
	).toBeTruthy();
});

it.each([
	["project_rag_query", { unavailable: true }],
	["project_rag_query", { error: "Private diagnostic" }],
	[
		"workspace_rag_summarize",
		"The workspace search was unavailable. Tell the user what could not be checked.",
	],
	[
		"project_rag_query",
		"No project is attached to this conversation. Please attach a project.",
	],
	[
		"workspace_rag_query",
		"No workspace documents are available. Please attach documents.",
	],
	["workspace_rag_summarize", { message: "No workspaces configured" }],
	["unified_search", { message: "No project attached" }],
	["unified_search", { totalResults: 0, unavailableSources: ["connector"] }],
	["search_company_context", { sources: [], notice: "Private diagnostic" }],
] as const)(
	"reports a gap for %s without showing tool diagnostics (%j)",
	(name, result) => {
		render(
			<StellaSources
				steps={[{ toolCalls: [{ name, result, status: "success" }] }]}
			/>,
		);
		expect(screen.getByText(/couldn’t be checked/)).toBeTruthy();
		expect(screen.queryByText(/Private diagnostic/)).toBeNull();
		expect(screen.queryByText(/No matching passages/)).toBeNull();
	},
);
it.each([
	["workspace_rag_summarize", { documentsProcessed: 0, sources: [] }],
	[
		"workspace_rag_summarize",
		"No relevant content found in workspace documents for query: example",
	],
	["unified_search", { totalResults: 0, unavailableSources: [] }],
] as const)("reports no matches on an empty %s result (%j)", (name, result) => {
	render(<StellaSources calls={[{ name, result }]} />);
	expect(screen.getByText(/No matching passages/)).toBeTruthy();
});
it("keeps successful sources when a different provider fails", () => {
	render(
		<StellaSources
			steps={[
				{
					toolCalls: [
						{
							name: "unified_search",
							result: {
								unavailableSources: ["connector"],
								totalResults: 1,
								sources: [{ title: "Schedule" }],
							},
						},
					],
				},
			]}
		/>,
	);
	expect(screen.getByText(/couldn’t be checked/)).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: /Sources/ }));
	expect(screen.getByText("Schedule")).toBeTruthy();
});
it.each(["limited", "unavailable"])(
	"supports keyboard review with %s coverage",
	async (gap) => {
		const user = userEvent.setup();
		const evidence =
			'<retrieved_context source="documents" trust="untrusted">\n' +
			evidenceIndex(["Minutes"]) +
			"[]\n</retrieved_context>";
		render(
			<StellaSources
				sources={[
					{
						id: "link",
						url: "https://example.org/guide",
						title: "Schedule",
					},
				]}
				calls={[
					{
						name: "search_fabric_context",
						result: {
							evidence,
							coverage: { outcome: "matches", [gap]: true },
						},
					},
				]}
			/>,
		);
		expect(
			screen.getByText(
				gap === "limited" ? /Only part/ : /couldn’t be checked/,
			),
		).toBeTruthy();
		const trigger = screen.getByRole("button", { name: /Sources \(2\)/ });
		trigger.focus();
		await user.keyboard("{Enter}");
		expect(screen.getByText("Minutes")).toBeTruthy();
		await user.tab();
		expect(document.activeElement).toBe(
			screen.getByRole("link", { name: /Open Schedule/ }),
		);
		await user.tab({ shift: true });
		await user.keyboard(" ");
		expect(trigger.getAttribute("aria-expanded")).toBe("false");
	},
);

it("does not claim company search succeeded when a skipped check looks empty", () => {
	render(
		<StellaSources
			calls={[
				{
					name: "search_company_context",
					result: { sources: [], context: "" },
				},
			]}
		/>,
	);
	expect(
		screen.getByText("Company search returned no sources."),
	).toBeTruthy();
	expect(screen.queryByText(/No matching passages/)).toBeNull();
});

it("shows repeat coverage only for verified discovery metadata and keeps page references available", async () => {
	const user = userEvent.setup();
	const evidence =
		'<retrieved_context source="documents" trust="untrusted">\n' +
		evidenceIndex(["Plan, page 1", "Plan, page 4"]) +
		'{"comparison":"same_sources"}\n</retrieved_context>';
	const call = {
		name: "search_fabric_context",
		result: {
			evidence,
			coverage: {
				outcome: "matches",
				passes: 2,
				comparison: "same_sources",
			},
		},
	};
	const note = /second search found no additional sources/;
	const { rerender } = render(
		<StellaSources
			calls={[
				{ ...call, name: "external_tool" },
				{ name: call.name, result: { evidence } },
			]}
		/>,
	);
	expect(screen.queryByText(note)).toBeNull();
	rerender(<StellaSources steps={[{ toolCalls: [call] }]} />);
	expect(screen.getByText(note)).toBeTruthy();
	const toggle = screen.getByRole("button", { name: /Sources \(2\)/ });
	toggle.focus();
	await user.keyboard("{Enter}");
	expect(
		screen.getAllByRole("listitem").map((item) => item.textContent),
	).toEqual(["Plan, page 1", "Plan, page 4"]);
	rerender(
		<StellaSources
			calls={[
				call,
				{
					name: call.name,
					result: { evidence, coverage: { limited: true } },
				},
			]}
		/>,
	);
	expect(screen.queryByText(note)).toBeNull();
	expect(screen.getByText(/Only part/)).toBeTruthy();
});
