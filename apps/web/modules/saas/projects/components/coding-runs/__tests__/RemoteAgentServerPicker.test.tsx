import messages from "@repo/i18n/translations/en.json";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	generateServerSecret,
	getLoopbackHostMismatchUrl,
	LOOP_RELAY_ORIGIN,
	RemoteAgentServerPicker,
	resolvePersonalLoopbackUrl,
} from "../RemoteAgentServerPicker";

const f = vi.hoisted(() => ({
	toastError: vi.fn(),
	connect: vi.fn(),
	disconnect: vi.fn(),
	rotate: vi.fn(),
	createPairing: vi.fn(),
	pairingStatus: vi.fn().mockResolvedValue({ state: "waiting" }),
}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		codingRuns: {
			remoteServers: {
				connect: f.connect,
				disconnect: f.disconnect,
				rotateNotifySecret: f.rotate,
				createPairing: f.createPairing,
				pairingStatus: f.pairingStatus,
			},
		},
	},
}));

vi.mock("sonner", () => ({
	toast: { error: f.toastError, success: vi.fn() },
}));

vi.mock("next-intl", () => ({
	useTranslations: () => (key: string) =>
		messages.projects.remoteAgents[
			key as keyof typeof messages.projects.remoteAgents
		] as string,
}));

function renderPicker(
	props: Partial<Parameters<typeof RemoteAgentServerPicker>[0]> = {},
) {
	const client = new QueryClient({
		defaultOptions: {
			queries: { retry: false },
			mutations: { retry: false },
		},
	});
	return render(
		<QueryClientProvider client={client}>
			<RemoteAgentServerPicker
				projectId="example-project"
				organizationId="example-org"
				servers={[]}
				canShare={true}
				value=""
				onChange={vi.fn()}
				{...props}
			/>
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	vi.clearAllMocks();
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it.each([true, false])(
	"offers the deployment server only when configured: %s",
	(configured) => {
		renderPicker({
			canShare: false,
			hasDefaultServer: configured,
		});
		expect(
			Boolean(
				screen.queryByRole("option", { name: "Deployment server" }),
			),
		).toBe(configured);
	},
);

describe("RemoteAgentServerPicker loopback helpers", () => {
	it("resolves personal loopback URLs to match the Portal loopback hostname", () => {
		expect(resolvePersonalLoopbackUrl("localhost")).toBe(
			"http://localhost:9100",
		);
		expect(resolvePersonalLoopbackUrl("127.0.0.1")).toBe(
			"http://127.0.0.1:9100",
		);
		expect(resolvePersonalLoopbackUrl("[::1]")).toBe("http://[::1]:9100");
		expect(resolvePersonalLoopbackUrl("::1")).toBe("http://[::1]:9100");
		expect(resolvePersonalLoopbackUrl("portal.example.com")).toBe(
			"http://localhost:9100",
		);
		expect(resolvePersonalLoopbackUrl(undefined)).toBe(
			"http://localhost:9100",
		);
	});

	it("detects cross-site loopback hostname mismatches while preserving port", () => {
		expect(
			getLoopbackHostMismatchUrl("http://127.0.0.1:19125", "localhost"),
		).toBe("http://localhost:19125");
		expect(
			getLoopbackHostMismatchUrl("http://localhost:9100", "127.0.0.1"),
		).toBe("http://127.0.0.1:9100");
		expect(
			getLoopbackHostMismatchUrl("http://localhost:9100", "localhost"),
		).toBeNull();
		expect(
			getLoopbackHostMismatchUrl(
				"https://agents.example.com",
				"localhost",
			),
		).toBeNull();
	});
});

describe("RemoteAgentServerPicker", () => {
	it("uses localhost:9100 for the personal preset on localhost and replaces it when switching to the organization preset", async () => {
		renderPicker();

		const personalPresetBtn = await screen.findByRole("button", {
			name: /Personal Fabric Agents Remote Server \(localhost:9100\)/i,
		});
		fireEvent.click(personalPresetBtn);

		const urlInput = screen.getByLabelText(
			"Server URL",
		) as HTMLInputElement;
		expect(urlInput.value).toBe("http://localhost:9100");
		expect(
			screen.queryByTestId("loopback-host-mismatch-hint"),
		).not.toBeInTheDocument();

		fireEvent.click(
			screen.getByRole("button", {
				name: /Organization Fabric Agents Remote Server/i,
			}),
		);
		expect(urlInput.value).toBe("https://agents.example.com");
	});

	it("uses 127.0.0.1:9100 when the Portal is opened via 127.0.0.1", async () => {
		vi.stubGlobal("location", {
			...window.location,
			hostname: "127.0.0.1",
			origin: "http://127.0.0.1:3032",
		});

		renderPicker();

		const personalPresetBtn = await screen.findByRole("button", {
			name: /Personal Fabric Agents Remote Server \(127\.0\.0\.1:9100\)/i,
		});
		fireEvent.click(personalPresetBtn);

		const urlInput = screen.getByLabelText(
			"Server URL",
		) as HTMLInputElement;
		expect(urlInput.value).toBe("http://127.0.0.1:9100");
	});

	it("offers a one-click hostname fix when the user enters a mismatched loopback address", async () => {
		renderPicker();

		const urlInput = screen.getByLabelText(
			"Server URL",
		) as HTMLInputElement;
		fireEvent.change(urlInput, {
			target: { value: "http://127.0.0.1:19125" },
		});

		expect(
			await screen.findByTestId("loopback-host-mismatch-hint"),
		).toHaveTextContent("SameSite=Strict");

		fireEvent.click(
			screen.getByRole("button", {
				name: "Use http://localhost:19125",
			}),
		);

		expect(urlInput.value).toBe("http://localhost:19125");
		expect(
			screen.queryByTestId("loopback-host-mismatch-hint"),
		).not.toBeInTheDocument();
	});

	it("renders actionable readiness errors returned by connectRemoteServer", async () => {
		f.connect.mockRejectedValueOnce(
			new Error(
				"This Fabric Agents server is reachable, but it has no workspace yet. Open the server Web UI or Fabric Agents Desktop, create a workspace, and verify again.",
			),
		);

		renderPicker();

		fireEvent.click(
			await screen.findByRole("button", {
				name: /Personal Fabric Agents Remote Server/i,
			}),
		);
		fireEvent.click(
			screen.getByRole("button", { name: "Verify and connect" }),
		);

		await waitFor(() =>
			expect(screen.getByRole("alert")).toHaveTextContent(
				"This Fabric Agents server is reachable, but it has no workspace yet.",
			),
		);
	});
});

const secureRandomError =
	"Cannot generate a server secret because secure randomness is unavailable. Enter a server secret manually.";

describe("generateServerSecret", () => {
	it("encodes 24 bytes from Web Crypto as 48 lowercase hex digits", () => {
		const getRandomValues = vi.fn((bytes: Uint8Array) => bytes.fill(0x0a));
		vi.stubGlobal("crypto", { getRandomValues });

		expect(generateServerSecret()).toBe(`fab_srv_${"0a".repeat(24)}`);
		expect(getRandomValues).toHaveBeenCalledExactlyOnceWith(
			expect.any(Uint8Array),
		);
	});

	it.each([
		["missing crypto", undefined],
		["missing getRandomValues", {}],
		["non-callable getRandomValues", { getRandomValues: true }],
	])("throws without using Math.random for %s", (_, crypto) => {
		vi.stubGlobal("crypto", crypto);
		const random = vi.spyOn(Math, "random");

		expect.soft(generateServerSecret).toThrow(new Error(secureRandomError));
		expect(random).not.toHaveBeenCalled();
	});
});

it.each([
	/Personal Fabric Agents Remote Server/i,
	/Organization Fabric Agents Remote Server/i,
	"Generate token",
	"Copy setup command",
])("surfaces a generation failure from %s", (name) => {
	vi.stubGlobal("crypto", {});
	const writeText = vi.fn();
	vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
	renderPicker();

	fireEvent.click(screen.getByRole("button", { name }));

	expect(f.toastError).toHaveBeenCalledExactlyOnceWith(secureRandomError);
	expect(writeText).not.toHaveBeenCalled();
	const connect = screen.getByRole("button", { name: "Verify and connect" });
	expect(connect).toBeDisabled();
	fireEvent.click(connect);
	expect(f.connect).not.toHaveBeenCalled();
});

describe("Fabric Loop servers", () => {
	beforeEach(() => {
		f.connect.mockReset();
		f.rotate.mockReset();
	});

	it("shows only the Loop form when only the Loop is on", () => {
		renderPicker({ bridgeEnabled: false, loopEnabled: true });
		expect(screen.getByText("Connect a Fabric Loop server")).toBeTruthy();
		expect(screen.queryByLabelText(/execution service secret/i)).toBeNull();
	});

	it("pairs by a code by default: shows the code and the command, never asking for a token", async () => {
		f.createPairing.mockResolvedValue({
			requestId: "example-pairing",
			code: "ABCD-2345",
			expiresAt: new Date(Date.now() + 600_000).toISOString(),
			portal: "https://app.example.com",
			command:
				"fabric-cli loop pair https://app.example.com ABCD-2345 --server-url https://<this server>",
		});
		renderPicker({ bridgeEnabled: false, loopEnabled: true });
		expect(screen.queryByLabelText("API token")).toBeNull();
		expect(screen.queryByLabelText("Server address")).toBeNull();
		const get = screen.getByRole("button", { name: /get a pairing code/i });
		expect((get as HTMLButtonElement).disabled).toBe(true);
		fireEvent.change(screen.getByLabelText("Name"), {
			target: { value: "Build server" },
		});
		fireEvent.click(get);
		await screen.findByText("ABCD-2345");
		expect(f.createPairing).toHaveBeenCalledWith({
			projectId: "example-project",
			organizationId: "example-org",
			name: "Build server",
			scope: "PRIVATE",
		});
		expect(
			screen.getByText(
				"fabric-cli loop pair https://app.example.com ABCD-2345 --server-url https://<this server>",
			),
		).toBeTruthy();
		expect(
			screen.getByRole("button", { name: /new pairing code/i }),
		).toBeTruthy();
	});

	it("chooses the paired server once it appears, and puts the spent code away", async () => {
		f.createPairing.mockResolvedValue({
			requestId: "example-pairing",
			code: "ABCD-2345",
			expiresAt: new Date(Date.now() + 600_000).toISOString(),
			portal: "https://app.example.com",
			command:
				"fabric-cli loop pair https://app.example.com ABCD-2345 --server-url https://<this server>",
		});
		const onChange = vi.fn();
		const client = new QueryClient({
			defaultOptions: { mutations: { retry: false } },
		});
		const existing = {
			id: "existing-loop",
			name: "Old server",
			scope: "PRIVATE" as const,
			url: "https://old.example.com",
			ownedByCaller: true,
			kind: "FABRIC_LOOP" as const,
		};
		const picker = (
			servers: Parameters<typeof RemoteAgentServerPicker>[0]["servers"],
		) => (
			<QueryClientProvider client={client}>
				<RemoteAgentServerPicker
					projectId="example-project"
					organizationId="example-org"
					servers={servers}
					canShare={true}
					value=""
					onChange={onChange}
					bridgeEnabled={false}
					loopEnabled={true}
				/>
			</QueryClientProvider>
		);
		const view = render(picker([existing]));
		fireEvent.click(screen.getByText("Connect a Fabric Loop server"));
		fireEvent.change(screen.getByLabelText("Name"), {
			target: { value: "Build server" },
		});
		fireEvent.click(
			screen.getByRole("button", { name: /get a pairing code/i }),
		);
		await screen.findByText("ABCD-2345");
		view.rerender(picker([existing]));
		expect(onChange).not.toHaveBeenCalled();
		// Even an identical name is not proof of a connection.
		const teammates = {
			...existing,
			id: "team-loop",
			name: "Build server",
		};
		view.rerender(picker([existing, teammates]));
		expect(onChange).not.toHaveBeenCalled();
		expect(screen.getByText("ABCD-2345")).toBeTruthy();
		view.rerender(
			picker([
				existing,
				teammates,
				{ ...existing, id: "paired-loop", name: "Build server" },
			]),
		);
		expect(onChange).not.toHaveBeenCalled();
		f.pairingStatus.mockResolvedValueOnce({
			state: "connected",
			connectionId: "paired-loop",
		});
		fireEvent.click(screen.getByRole("button", { name: "Check now" }));
		await waitFor(() =>
			expect(onChange).toHaveBeenCalledWith("paired-loop"),
		);
		expect(screen.queryByText("ABCD-2345")).toBeNull();
	});

	it("says why a pairing code could not be made", async () => {
		f.createPairing.mockRejectedValue(
			new Error(
				"An organization administrator must connect a team server.",
			),
		);
		renderPicker({ bridgeEnabled: false, loopEnabled: true });
		fireEvent.change(screen.getByLabelText("Name"), {
			target: { value: "Build server" },
		});
		fireEvent.click(
			screen.getByRole("button", { name: /get a pairing code/i }),
		);
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"An organization administrator must connect a team server.",
		);
	});

	it("connects a Loop server with its token and shows the notification setup once", async () => {
		const onChange = vi.fn();
		f.connect.mockResolvedValue({
			id: "example-loop",
			notify: {
				url: "https://app.example.com/api/loop/events/example-loop",
				secret: "example-notify-secret",
				files: { config: "notify.json", secret: "notify-secret" },
			},
		});
		renderPicker({ bridgeEnabled: false, loopEnabled: true, onChange });
		fireEvent.click(screen.getByRole("radio", { name: /paste a token/i }));
		fireEvent.change(screen.getByLabelText("Name"), {
			target: { value: "Build server" },
		});
		fireEvent.change(screen.getByLabelText("Server address"), {
			target: { value: "https://loop.example.com" },
		});
		const connect = screen.getByRole("button", {
			name: /check and connect/i,
		});
		fireEvent.change(screen.getByLabelText("API token"), {
			target: { value: "not-a-token" },
		});
		expect((connect as HTMLButtonElement).disabled).toBe(true);
		fireEvent.change(screen.getByLabelText("API token"), {
			target: { value: `fab_${"a".repeat(40)}` },
		});
		fireEvent.click(connect);
		await waitFor(() =>
			expect(onChange).toHaveBeenCalledWith("example-loop"),
		);
		expect(f.connect).toHaveBeenCalledWith({
			projectId: "example-project",
			organizationId: "example-org",
			name: "Build server",
			url: "https://loop.example.com",
			scope: "PRIVATE",
			kind: "FABRIC_LOOP",
			token: `fab_${"a".repeat(40)}`,
		});
		expect(
			screen.getByText(
				"https://app.example.com/api/loop/events/example-loop",
			),
		).toBeTruthy();
		expect(screen.queryByText("example-notify-secret")).toBeNull();
	});

	it("keeps the notification setup visible after the new server folds the connect form", async () => {
		// Live test: the form starts open only while no server exists, so the
		// server it adds folded it, hiding the secret that is shown only once.
		f.connect.mockResolvedValue({
			id: "example-loop",
			notify: {
				url: "https://app.example.com/api/loop/events/example-loop",
				secret: "example-notify-secret",
				files: { config: "notify.json", secret: "notify-secret" },
			},
		});
		const client = new QueryClient({
			defaultOptions: { mutations: { retry: false } },
		});
		const picker = (
			servers: Parameters<typeof RemoteAgentServerPicker>[0]["servers"],
		) => (
			<QueryClientProvider client={client}>
				<RemoteAgentServerPicker
					projectId="example-project"
					organizationId="example-org"
					servers={servers}
					canShare={true}
					value=""
					onChange={vi.fn()}
					bridgeEnabled={false}
					loopEnabled={true}
				/>
			</QueryClientProvider>
		);
		const view = render(picker([]));
		fireEvent.click(screen.getByRole("radio", { name: /paste a token/i }));
		fireEvent.change(screen.getByLabelText("Name"), {
			target: { value: "Build server" },
		});
		fireEvent.change(screen.getByLabelText("Server address"), {
			target: { value: "https://loop.example.com" },
		});
		fireEvent.change(screen.getByLabelText("API token"), {
			target: { value: `fab_${"a".repeat(40)}` },
		});
		fireEvent.click(
			screen.getByRole("button", { name: /check and connect/i }),
		);
		await screen.findByText(
			"https://app.example.com/api/loop/events/example-loop",
		);
		view.rerender(
			picker([
				{
					id: "example-loop",
					name: "Build server",
					scope: "PRIVATE",
					url: "https://loop.example.com",
					ownedByCaller: true,
					kind: "FABRIC_LOOP",
				},
			]),
		);
		const address = screen.getByText(
			"https://app.example.com/api/loop/events/example-loop",
		);
		const folding = address.closest("details");
		expect(folding === null || folding.open).toBe(true);
	});

	it("offers a new notification secret for the owner's Loop server", async () => {
		f.rotate.mockResolvedValue({
			notify: {
				url: "https://app.example.com/api/loop/events/example-loop",
				secret: "example-new-secret",
				files: { config: "notify.json", secret: "notify-secret" },
			},
		});
		renderPicker({
			loopEnabled: true,
			value: "example-loop",
			servers: [
				{
					id: "example-loop",
					name: "Build server",
					scope: "PRIVATE",
					url: "https://loop.example.com",
					ownedByCaller: true,
					kind: "FABRIC_LOOP",
				},
			],
		});
		expect(screen.getByText("Personal Fabric Loop")).toBeTruthy();
		fireEvent.click(
			screen.getByRole("button", { name: /new notification secret/i }),
		);
		await waitFor(() =>
			expect(f.rotate).toHaveBeenCalledWith({
				projectId: "example-project",
				organizationId: "example-org",
				id: "example-loop",
			}),
		);
		expect(
			await screen.findByText(/Let the Loop server tell Fabric/),
		).toBeTruthy();
	});
});

it("shows a server without a public address as through the relay, and offers no address to open", () => {
	renderPicker({
		loopEnabled: true,
		bridgeEnabled: false,
		value: "relay-loop",
		servers: [
			{
				id: "relay-loop",
				name: "Laptop",
				scope: "PRIVATE",
				url: LOOP_RELAY_ORIGIN,
				ownedByCaller: true,
				kind: "FABRIC_LOOP",
			},
		],
	});
	expect(
		screen.getByText(messages.projects.remoteAgents.throughRelay),
	).toBeTruthy();
	expect(screen.queryByText(LOOP_RELAY_ORIGIN)).toBeNull();
	expect(
		screen.queryByText(messages.projects.remoteAgents.openServer),
	).toBeNull();
	// (its secret is the one it paired with, and disconnecting closes its
	// relay: Gemini 4 Neon review, phase 3 round 2)
	expect(screen.queryByText("New notification secret")).toBeNull();
	expect(
		screen
			.getByText(messages.projects.remoteAgents.disconnect)
			.closest("button")
			?.getAttribute("title"),
	).toMatch(/closes the relay/);
	// (the same address @repo/database keeps relay connections under)
	expect(LOOP_RELAY_ORIGIN).toBe("https://loop-relay.invalid");
});

it("hands off only a request reference and explicitly confirms a matching fingerprint", async () => {
	f.createPairing.mockResolvedValue({
		portal: window.location.origin,
		requestId: "example-device",
		expiresAt: new Date(Date.now() + 600000).toISOString(),
		code: "",
		command: "",
	});
	f.pairingStatus.mockResolvedValueOnce({
		state: "confirm",
		fingerprint: "012345abcdef",
	});
	renderPicker({
		bridgeEnabled: false,
		loopEnabled: true,
		guidedPairing: true,
		repo: "example/app",
	});
	fireEvent.change(screen.getByLabelText("Name"), {
		target: { value: "Workstation" },
	});
	fireEvent.click(
		screen.getByRole("button", { name: "Create connection request" }),
	);
	const link = new URL(
		(await screen.findByText("Open Fabric Agents")).getAttribute("href") ??
			"",
	);
	expect([...link.searchParams.keys()]).toEqual(["portal", "request"]);
	expect(link.searchParams.get("request")).toBe("example-device");
	expect(screen.queryByText(/fabric-cli/)).toBeNull();
	await screen.findByText("012345abcdef");
	expect(f.pairingStatus).toHaveBeenCalledTimes(1);
	fireEvent.click(screen.getByRole("button", { name: "Numbers match" }));
	await waitFor(() =>
		expect(f.pairingStatus).toHaveBeenCalledWith(
			expect.objectContaining({
				action: "approve",
				requestId: "example-device",
				fingerprint: "012345abcdef",
			}),
		),
	);
	sessionStorage.clear();
});
