import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { FrameDocumentView } from "../FrameRenderer";
import { FrameVizShell } from "../FrameVizShell";

const bridge = vi.hoisted(() => ({ calls: [] as Array<{ enabled: boolean }> }));

vi.mock("../../hooks/use-frame-runtime-bridge", () => ({
	useFrameRuntimeBridge: (input: { enabled: boolean }) => {
		bridge.calls.push(input);
		return { pendingCall: null, answerConfirmation: vi.fn() };
	},
}));

vi.mock("../FrameShellHeader", () => ({
	FrameShellHeader: ({
		prototypeDisclaimer,
	}: {
		prototypeDisclaimer?: string;
	}) =>
		prototypeDisclaimer ? (
			<p data-testid="prototype-disclaimer">{prototypeDisclaimer}</p>
		) : null,
}));

vi.mock("../FrameRenderer", () => ({
	FrameRenderer: ({ frame }: { frame: FrameDocumentView }) => (
		<div data-testid="inline-frame">{frame.blocks[0]?.content}</div>
	),
}));

const EMBED_URL = "/app/example-org/frames/frame-1/embed";

const frameDocument: FrameDocumentView = {
	version: 1,
	kind: "frame",
	title: "Sprint review",
	blocks: [{ id: "main", type: "html", content: "Report body" }],
};

function embedIframes(container: HTMLElement) {
	return [...container.querySelectorAll("iframe")].filter(
		(iframe) => iframe.getAttribute("src") === EMBED_URL,
	);
}

describe("FrameVizShell", () => {
	it("draws a static page from its document without loading the embed route", async () => {
		const { container } = render(
			<FrameVizShell
				title="Sprint review"
				kind="frame"
				embedUrl={EMBED_URL}
				frameDocument={frameDocument}
				interactive={false}
			/>,
		);

		expect(await screen.findByTestId("inline-frame")).toHaveTextContent(
			"Report body",
		);
		expect(embedIframes(container)).toHaveLength(0);
	});

	it("loads an interactive page through the embed route behind a visible loading state", () => {
		const { container } = render(
			<FrameVizShell
				title="Sprint review"
				kind="frame"
				embedUrl={EMBED_URL}
				frameDocument={frameDocument}
				surface="artifact"
			/>,
		);

		expect(embedIframes(container)).toHaveLength(1);
		expect(screen.getByRole("status")).toHaveTextContent(
			"Loading artifact…",
		);
		expect(screen.queryByTestId("inline-frame")).toBeNull();
	});

	it("gives a prototype no Fabric runtime and tells every viewer what it is", () => {
		bridge.calls = [];
		render(
			<FrameVizShell
				title="Checkout"
				kind="frame"
				embedUrl={EMBED_URL}
				frameDocument={frameDocument}
				prototype={{ styleSource: "default" }}
			/>,
		);

		expect(bridge.calls.length).toBeGreaterThan(0);
		expect(bridge.calls.every((call) => call.enabled === false)).toBe(true);
		expect(screen.getByTestId("prototype-disclaimer")).toHaveTextContent(
			"Prototype · sample data · default style, not your product's look",
		);
	});

	it("still runs the bridge and shows no disclaimer for any other page", () => {
		bridge.calls = [];
		render(
			<FrameVizShell
				title="Sprint review"
				kind="frame"
				embedUrl={EMBED_URL}
				frameDocument={frameDocument}
			/>,
		);

		expect(bridge.calls.at(-1)?.enabled).toBe(true);
		expect(screen.queryByTestId("prototype-disclaimer")).toBeNull();
	});
});
