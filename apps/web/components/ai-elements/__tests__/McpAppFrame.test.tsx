import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { McpAppFrame, prefetchMcpAppHtml } from "../McpAppFrame";

const calls = vi.hoisted(() => ({
	input: vi.fn(),
	partial: vi.fn(),
	result: vi.fn(),
	close: vi.fn(),
	connect: vi.fn(),
	initial: vi.fn(),
	context: vi.fn(),
}));
vi.mock("@modelcontextprotocol/ext-apps/app-bridge", () => ({
	buildAllowAttribute: (permissions?: { camera?: unknown }) =>
		permissions?.camera ? "camera" : "",
	PostMessageTransport: class {},
	AppBridge: class {
		oninitialized?: () => void;
		constructor(
			_server: unknown,
			_host: unknown,
			_caps: unknown,
			options: { hostContext: unknown },
		) {
			calls.initial(options.hostContext);
		}
		async connect() {
			calls.connect(this);
			await this.oninitialized?.();
		}
		async close() {
			calls.close();
		}
		sendToolInput = calls.input;
		sendToolInputPartial = calls.partial;
		sendToolResult = calls.result;
		setHostContext = calls.context;
	},
}));
vi.mock("@saas/projects/hooks/use-route-project-id", () => ({
	useRouteProjectId: () => null,
}));
vi.mock("../ExcalidrawPreview", () => ({
	ExcalidrawPreview: () => <div>Diagram</div>,
}));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
const props = {
	configId: "c",
	resourceUri: "ui://example/brief",
	organizationId: "one",
	toolArgs: { topic: "brief" },
	toolResult: { content: [{ type: "text", text: "brief" }] },
};
function setup() {
	const fetch = vi.fn(async () =>
		Response.json({
			html: "<html><head></head><body>Example</body></html>",
		}),
	);
	vi.stubGlobal("fetch", fetch);
	vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock");
	vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
	return fetch;
}
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.clearAllMocks();
});
it("shares a prefetched request with the frame, sends the initial result once and keeps the bridge during resize", async () => {
	const fetch = setup();
	prefetchMcpAppHtml(props.configId, props.resourceUri, props.organizationId);
	const view = render(<McpAppFrame {...props} />);
	await waitFor(() => expect(calls.result).toHaveBeenCalled());
	expect(fetch).toHaveBeenCalledTimes(1);
	expect(calls.input).toHaveBeenCalledTimes(1);
	expect(calls.result).toHaveBeenCalledTimes(1);
	const open = vi.spyOn(window, "open").mockReturnValue(null);
	const bridge = calls.connect.mock.calls[0][0];
	await bridge.onopenlink({ url: "https://techfabric.com/blog" });
	expect(open).toHaveBeenCalledWith(
		"https://techfabric.com/blog",
		"_blank",
		"noopener,noreferrer",
	);
	expect(await bridge.onopenlink({ url: "file:///example" })).toMatchObject({
		isError: true,
	});
	expect(open).toHaveBeenCalledTimes(1);
	act(() => calls.connect.mock.calls[0][0].onsizechange({ height: 215 }));
	expect(calls.connect).toHaveBeenCalledTimes(1);
	view.rerender(<McpAppFrame {...props} toolResult={{ content: [] }} />);
	await waitFor(() => expect(calls.result).toHaveBeenCalledTimes(2));
	expect(calls.input).toHaveBeenCalledTimes(1);
	view.rerender(<McpAppFrame {...props} organizationId="two" />);
	await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
	expect(calls.close).toHaveBeenCalled();
});
it("retries a failed load and opens native diagrams without fetching app HTML", async () => {
	const fetch = setup();
	fetch.mockResolvedValueOnce(
		Response.json({ error: "Unavailable" }, { status: 503 }),
	);
	const view = render(<McpAppFrame {...props} configId="retry" />);
	fireEvent.click(await screen.findByRole("button", { name: /retry/i }));
	await waitFor(() => expect(calls.result).toHaveBeenCalled());
	expect(fetch).toHaveBeenCalledTimes(2);
	view.rerender(
		<McpAppFrame {...props} resourceUri="ui://excalidraw/editor" />,
	);
	expect(await screen.findByText("Diagram")).toBeVisible();
	expect(fetch).toHaveBeenCalledTimes(2);
});

it("keeps the available height independent of the app's first loading state", async () => {
	setup();
	render(<McpAppFrame {...props} configId="dynamic" />);
	await waitFor(() => expect(calls.result).toHaveBeenCalled());
	const bridge = calls.connect.mock.calls[0][0];
	const frame = screen.getByTitle("MCP App");
	const dimensions = calls.initial.mock.calls[0][0].containerDimensions;
	expect(dimensions.height).toBeUndefined();
	expect(dimensions.maxHeight).toBe(800);
	act(() => bridge.onsizechange({ height: 120 }));
	expect(frame.style.height).toBe("120px");
	expect(calls.context).not.toHaveBeenCalled();
	act(() => bridge.onsizechange({ height: 350 }));
	expect(frame.style.height).toBe("350px");
	act(() => bridge.onsizechange({ height: 5000 }));
	expect(frame.style.height).toBe("800px");
	act(() => bridge.onsizechange({ height: -1 }));
	expect(frame.style.height).toBe("800px");
	expect(calls.connect).toHaveBeenCalledTimes(1);
	expect(calls.result).toHaveBeenCalledTimes(1);
});

it("reviews text before a tool can send it and declines unsupported or overlapping requests", async () => {
	setup();
	const send = vi.fn(async () => true);
	const view = render(
		<McpAppFrame {...props} configId="interview" onSendMessage={send} />,
	);
	await waitFor(() => expect(calls.result).toHaveBeenCalled());
	const bridge = calls.connect.mock.calls[0][0];
	const message = {
		role: "user",
		content: [
			{ type: "text", text: "Help me turn this meeting into a brief" },
		],
	};
	expect(
		await bridge.onmessage({ ...message, content: [{ type: "image" }] }),
	).toEqual({ isError: true });
	let outcome!: Promise<unknown>;
	act(() => {
		outcome = bridge.onmessage(message);
	});
	expect(screen.getByText(message.content[0].text)).toBeVisible();
	expect(await bridge.onmessage(message)).toEqual({ isError: true });
	expect(send).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
	expect(await outcome).toEqual({ isError: true });
	expect(send).not.toHaveBeenCalled();
	act(() => {
		outcome = bridge.onmessage(message);
	});
	fireEvent.click(screen.getByRole("button", { name: "Send to chat" }));
	expect(await outcome).toEqual({});
	expect(send).toHaveBeenCalledWith(message.content[0].text);
	act(() => {
		outcome = bridge.onmessage(message);
	});
	view.unmount();
	expect(await outcome).toEqual({ isError: true });
	expect(send).toHaveBeenCalledTimes(1);
});
it("releases the maximized app on delivery failure and retries inline", async () => {
	setup();
	const view = render(<McpAppFrame {...props} configId="sync-failure" />);
	await waitFor(() => expect(calls.result).toHaveBeenCalled());
	fireEvent.click(screen.getByRole("button", { name: "expandPanel" }));
	calls.result.mockRejectedValueOnce(new Error("simulated delivery error"));
	view.rerender(
		<McpAppFrame
			{...props}
			configId="sync-failure"
			toolResult={{ content: [] }}
		/>,
	);
	await screen.findByText(/Failed to load MCP App/);
	await waitFor(() =>
		expect({
			released: calls.close.mock.calls.length,
			revoked: vi.mocked(URL.revokeObjectURL).mock.calls.length,
		}).toEqual({ released: 1, revoked: 1 }),
	);
	expect(
		document.getElementById("mcp-app-fullscreen-style")?.textContent || "",
	).toBe("");
	fireEvent.click(screen.getByRole("button", { name: /retry/i }));
	await waitFor(() => expect(calls.result).toHaveBeenCalledTimes(3));
	expect(calls.result).toHaveBeenLastCalledWith({ content: [] });
	expect(screen.getByRole("button", { name: "expandPanel" })).toBeVisible();
});
it("replays the latest input and result once on immediate reload", async () => {
	setup();
	render(<McpAppFrame {...props} configId="fast" />);
	await waitFor(() => expect(calls.result).toHaveBeenCalledTimes(1));
	fireEvent.click(screen.getByRole("button", { name: "reload" }));
	await waitFor(() => expect(calls.connect).toHaveBeenCalledTimes(2));
	await waitFor(() => expect(calls.result).toHaveBeenCalledTimes(2));
	expect(calls.input).toHaveBeenCalledTimes(2);
	expect(calls.result).toHaveBeenLastCalledWith(props.toolResult);
});

it.each([true, false])(
	"preserves the resource policy through partial and final input (prefetch %s)",
	async (warm) => {
		const fetch = setup();
		const configId = warm ? "prefetched" : "uncached";
		fetch.mockResolvedValueOnce(
			Response.json({
				html: "<html><head></head><body>Interview</body></html>",
				resourceMeta: { permissions: { camera: {} } },
				assetBaseUrl: "https://tools.example.com/apps",
			}),
		);
		if (warm) {
			prefetchMcpAppHtml(
				configId,
				props.resourceUri,
				props.organizationId,
			);
		}
		const frameProps = { ...props, configId };
		const view = render(
			<McpAppFrame {...frameProps} toolResult={undefined} />,
		);
		await waitFor(() => expect(calls.partial).toHaveBeenCalledTimes(1));
		expect(calls.input).not.toHaveBeenCalled();
		expect(calls.result).not.toHaveBeenCalled();
		const frame = view.container.querySelector("iframe");
		expect(frame).toHaveAttribute("allow", "camera");
		expect(frame).toHaveAttribute(
			"sandbox",
			"allow-scripts allow-forms allow-modals",
		);
		const html = vi.mocked(URL.createObjectURL).mock.calls[0]?.[0] as Blob;
		const source = await new Promise<string>((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => resolve(String(reader.result));
			reader.onerror = () => reject(reader.error);
			reader.readAsText(html);
		});
		expect(source).toContain(
			'<base href="https://tools.example.com/apps/">',
		);
		view.rerender(<McpAppFrame {...frameProps} />);
		await waitFor(() => expect(calls.result).toHaveBeenCalledTimes(1));
		expect(calls.input).toHaveBeenCalledExactlyOnceWith({
			arguments: props.toolArgs,
		});
		expect(fetch).toHaveBeenCalledOnce();
		expect(calls.connect).toHaveBeenCalledOnce();
	},
);

it("replays once when a callback change replaces a synchronously initialized bridge in one render", async () => {
	const fetch = setup();
	const frame = { ...props, configId: "changed-callback" };
	const view = render(<McpAppFrame {...frame} onSendMessage={vi.fn()} />);
	await waitFor(() => expect(calls.result).toHaveBeenCalledTimes(1));
	view.rerender(<McpAppFrame {...frame} onSendMessage={vi.fn()} />);
	await waitFor(() => expect(calls.result).toHaveBeenCalledTimes(2));
	expect(fetch).toHaveBeenCalledOnce();
	expect(calls.close).toHaveBeenCalledOnce();
	expect(calls.connect).toHaveBeenCalledTimes(2);
	expect(calls.input).toHaveBeenCalledTimes(2);
	expect(calls.result).toHaveBeenLastCalledWith(props.toolResult);
});
