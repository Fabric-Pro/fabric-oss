import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
	type FabricAgentPageView,
	resetFabricAgentPageViews,
	snapshotPage,
	useFabricAgentLocation,
	useFabricAgentPageView,
	useRegisterFabricAgentPageView,
	useRegisterFabricAgentPlace,
} from "../agent-page-view";

function Page({ view }: { view: FabricAgentPageView | null }) {
	useRegisterFabricAgentPageView(view);
	return null;
}

function Panel() {
	const view = useFabricAgentPageView();
	return <output>{view ? `${view.projectId}:${view.text}` : "none"}</output>;
}

afterEach(() => resetFabricAgentPageViews());

describe("the Fabric Agent page view", () => {
	it("follows the page as it changes and is gone when it unmounts", () => {
		const { rerender, unmount } = render(
			<>
				<Page view={{ projectId: "p1", text: "3 items" }} />
				<Panel />
			</>,
		);
		expect(screen.getByRole("status")).toHaveTextContent("p1:3 items");

		rerender(
			<>
				<Page view={{ projectId: "p1", text: "1 item" }} />
				<Panel />
			</>,
		);
		expect(screen.getByRole("status")).toHaveTextContent("p1:1 item");

		unmount();
		render(<Panel />);
		expect(screen.getByRole("status")).toHaveTextContent("none");
	});

	it("ignores an empty view", () => {
		render(
			<>
				<Page view={{ projectId: "p1", text: "  " }} />
				<Panel />
			</>,
		);
		expect(screen.getByRole("status")).toHaveTextContent("none");
	});
});

describe("where the user is", () => {
	function Place({ level, text }: { level: 1 | 2 | 3; text: string }) {
		useRegisterFabricAgentPlace({ level, text });
		return null;
	}
	function Location() {
		return <output>{useFabricAgentLocation() ?? "nowhere"}</output>;
	}

	it("reads the levels in order, whichever registered first", () => {
		render(
			<>
				<Place level={3} text="Settings section: Categories" />
				<Place level={1} text="Project: Example" />
				<Place level={2} text="Tab: Settings" />
				<Location />
			</>,
		);
		expect(screen.getByRole("status").textContent).toBe(
			"Project: Example\nTab: Settings\nSettings section: Categories",
		);
	});
});

describe("snapshotPage", () => {
	it("reads the page's title, address without secrets and main text", () => {
		document.title = "Fabric AI";
		window.history.replaceState(
			null,
			"",
			"/app/example/connections?tab=mcp&token=abc",
		);
		document.body.innerHTML =
			"<nav>Sidebar</nav><main><h1>Connections</h1><p>  MCP servers </p></main>";
		const main = document.querySelector("main") as HTMLElement;
		Object.defineProperty(main, "innerText", {
			value: "Connections\n\n  MCP servers \n",
		});

		expect(snapshotPage()).toBe(
			"Page: Fabric AI (/app/example/connections?tab=mcp)\nVisible text of the page:\nConnections\nMCP servers",
		);
	});
});
