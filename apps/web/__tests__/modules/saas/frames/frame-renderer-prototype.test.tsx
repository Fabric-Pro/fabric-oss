/**
 * A prototype in an embed (Fizzy #2611): its scripts run with the prototype kit
 * and without the page runtime, and the embed relays nothing for it. A request
 * the page posts in the runtime's shape goes nowhere, and the page is never
 * told a host is listening.
 *
 * The kit is mocked to a few bytes; the real one is pinned by the kit's drift
 * test. jsdom does not run a sandboxed srcdoc, so the page's window is a
 * stand-in, as in frame-renderer-runtime-relay.test.tsx.
 */
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("html2canvas", () => ({ default: vi.fn() }));

vi.mock("../../../../modules/marketing/blog/components/Mermaid", () => ({
	Mermaid: () => null,
}));

vi.mock("../../../../components/ai-elements/response", () => ({
	Response: ({ children }: { children?: React.ReactNode }) => (
		<div>{children}</div>
	),
}));

vi.mock("@saas/prototypes/kit/prototype-kit.generated", () => ({
	PROTOTYPE_KIT_CSS: ".kit-test{color:red}",
	PROTOTYPE_KIT_JS: "window.FabricKit={test:true};",
}));

import {
	type FrameDocumentView,
	FrameRenderer,
} from "@saas/frames/components/FrameRenderer";
import { FABRIC_RUNTIME_SCRIPT } from "@saas/frames/lib/fabric-runtime-script";
import {
	FRAME_RUNTIME_HELLO_TYPE,
	FRAME_RUNTIME_HOST_READY_TYPE,
	isFrameRuntimeRequest,
} from "@saas/frames/lib/frame-embed-protocol";
import { PROJECT_FRAME_HEIGHT_MESSAGE } from "@saas/frames/lib/project-frame-srcdoc";

const frame: FrameDocumentView = {
	version: 1,
	kind: "frame",
	title: "Checkout",
	blocks: [
		{ id: "page", type: "html", content: "<button id='go'>Pay</button>" },
	],
};

let toHost: unknown[] = [];
let toPage: unknown[] = [];
const pageWindow = {
	postMessage: (message: unknown) => {
		toPage.push(message);
	},
};

beforeEach(() => {
	toHost = [];
	toPage = [];
	vi.spyOn(window.parent, "postMessage").mockImplementation(
		(message: unknown) => {
			toHost.push(message);
		},
	);
	vi.spyOn(
		HTMLIFrameElement.prototype,
		"contentWindow",
		"get",
	).mockReturnValue(pageWindow as unknown as Window);
});

afterEach(() => {
	vi.restoreAllMocks();
});

function fromPage(data: unknown) {
	const event = new MessageEvent("message", { data, origin: "null" });
	Object.defineProperty(event, "source", { value: pageWindow });
	window.dispatchEvent(event);
}

async function prototypeSrcdoc(container: HTMLElement) {
	await waitFor(() =>
		expect(
			container.querySelector('iframe[data-frame-scope="project"]'),
		).not.toBeNull(),
	);
	return (
		container
			.querySelector('iframe[data-frame-scope="project"]')
			?.getAttribute("srcdoc") ?? ""
	);
}

describe("a prototype in an embed", () => {
	it("shows a placeholder until the kit has loaded, then draws the page with it", async () => {
		const { container } = render(
			<FrameRenderer frame={frame} embedded prototype />,
		);
		expect(screen.getByRole("status")).toHaveTextContent(
			"Loading prototype…",
		);

		const srcdoc = await prototypeSrcdoc(container);
		expect(srcdoc).toContain("window.FabricKit={test:true};");
		expect(srcdoc).toContain(".kit-test{color:red}");
		expect(srcdoc).not.toContain(FABRIC_RUNTIME_SCRIPT);
		expect(srcdoc.indexOf("window.FabricKit")).toBeLessThan(
			srcdoc.indexOf("Pay"),
		);
	});

	it("never tells the page a host is listening", async () => {
		const { container } = render(
			<FrameRenderer frame={frame} embedded prototype />,
		);
		await prototypeSrcdoc(container);

		fromPage({ type: FRAME_RUNTIME_HELLO_TYPE });

		expect(
			toPage.filter(
				(message) =>
					(message as { type?: string }).type ===
					FRAME_RUNTIME_HOST_READY_TYPE,
			),
		).toEqual([]);
	});

	const RUNTIME_REQUESTS = [
		{
			type: "fabric-frame:call",
			requestId: "call-1",
			name: "fabric_list_workflows",
			args: { limit: 2 },
		},
		{ type: "fabric-frame:open-agent", prompt: "Explain this page" },
		{ type: "fabric-frame:navigate", path: "/app/example-org/projects" },
		{
			type: "fabric-frame:download",
			filename: "report.csv",
			mimeType: "text/csv",
			dataBase64: btoa("a,b\n1,2\n"),
		},
	];

	it.each(RUNTIME_REQUESTS)(
		"relays nothing a prototype posts as $type",
		async (request) => {
			expect(isFrameRuntimeRequest(request)).toBe(true);
			const { container } = render(
				<FrameRenderer frame={frame} embedded prototype />,
			);
			await prototypeSrcdoc(container);

			fromPage(request);

			const runtimeTypes = RUNTIME_REQUESTS.map((entry) => entry.type);
			expect(
				toHost.filter((message) =>
					runtimeTypes.includes(
						String((message as { type?: string }).type),
					),
				),
			).toEqual([]);
		},
	);

	it.each(RUNTIME_REQUESTS)(
		"relays the same $type from any other page",
		(request) => {
			render(<FrameRenderer frame={frame} embedded />);

			fromPage(request);

			expect(
				toHost.filter(
					(message) =>
						(message as { type?: string }).type === request.type,
				),
			).toHaveLength(1);
		},
	);

	it("still sizes the frame from the page's height message", async () => {
		const { container } = render(
			<FrameRenderer frame={frame} embedded prototype />,
		);
		await prototypeSrcdoc(container);

		// The listener is registered by an effect after the iframe mounts, and
		// the height lands in a later render, so the page repeats its message
		// until both have happened, as a real page does on every resize.
		await waitFor(() => {
			fromPage({ type: PROJECT_FRAME_HEIGHT_MESSAGE, height: 900 });
			expect(
				container.querySelector<HTMLIFrameElement>("iframe")?.style
					.height,
			).toBe("900px");
		});
	});

	it("leaves any other page with the runtime and the handshake", () => {
		const { container } = render(<FrameRenderer frame={frame} embedded />);

		expect(
			container
				.querySelector('iframe[data-frame-scope="project"]')
				?.getAttribute("srcdoc"),
		).toContain(FABRIC_RUNTIME_SCRIPT);
		expect(toPage).toEqual([{ type: FRAME_RUNTIME_HOST_READY_TYPE }]);
	});
});
