"use client";

import type {
	AppBridge,
	McpUiHostContext,
} from "@modelcontextprotocol/ext-apps/app-bridge";
import { useRouteProjectId } from "@saas/projects/hooks/use-route-project-id";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@ui/components/tooltip";
import { cn } from "@ui/lib";
import { MaximizeIcon, MinimizeIcon, RefreshCwIcon } from "lucide-react";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { extractCheckpointId, normalizeToolArgs } from "./mcp-scene-utils";

const ExcalidrawPreview = dynamic(
	() => import("./ExcalidrawPreview").then((m) => m.ExcalidrawPreview),
	{
		loading: () => (
			<output
				className="block h-64 rounded-lg bg-muted motion-safe:animate-pulse"
				aria-label="Loading diagram"
			/>
		),
	},
);

// Each entry includes the asset base and permissions used on cold and warm
// loads. Share the in-flight promise with prefetch, never a tool result.
type AppResource = {
	html: string;
	allow: string;
	bridge: typeof import("@modelcontextprotocol/ext-apps/app-bridge");
};
const resources = new Map<
	string,
	{ expires: number; request: Promise<AppResource> }
>();
const MAX_INLINE_HEIGHT = 800;
const MAX_RESOURCES = 12;
const RESOURCE_LIFETIME_MS = 5 * 60 * 1000;

function resourceKey({
	organizationId,
	configId,
	resourceUri,
}: McpAppFrameProps) {
	return JSON.stringify([organizationId, configId, resourceUri]);
}

async function requestResource({
	organizationId,
	configId,
	resourceUri,
}: McpAppFrameProps): Promise<AppResource> {
	// Start the sandbox bridge and resource together only for an actual app.
	const [bridge, response] = await Promise.all([
		import("@modelcontextprotocol/ext-apps/app-bridge"),
		fetch("/api/mcp-app/resource", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ configId, resourceUri, organizationId }),
		}),
	]);
	if (!response.ok) {
		const data = await response.json().catch(() => ({}));
		throw new Error(
			data.error || `Failed to load MCP App (${response.status})`,
		);
	}
	const payload = (await response.json()) as McpAppHtmlPayload;
	if (!payload.html) {
		throw new Error("MCP App resource returned no HTML payload");
	}
	return {
		html: injectBaseHref(payload.html, payload.assetBaseUrl),
		bridge,
		allow: bridge.buildAllowAttribute(
			payload.resourceMeta?.permissions as Parameters<
				typeof bridge.buildAllowAttribute
			>[0],
		),
	};
}

function loadResource(props: McpAppFrameProps) {
	const key = resourceKey(props);
	const existing = resources.get(key);
	if (existing && existing.expires > Date.now()) {
		return existing.request;
	}
	resources.delete(key);
	if (resources.size >= MAX_RESOURCES) {
		const oldest = resources.keys().next().value;
		if (oldest !== undefined) {
			resources.delete(oldest);
		}
	}
	const request = requestResource(props);
	resources.set(key, { request, expires: Date.now() + RESOURCE_LIFETIME_MS });
	request.catch(() => {
		if (resources.get(key)?.request === request) {
			resources.delete(key);
		}
	});
	return request;
}

export function prefetchMcpAppHtml(
	configId: string,
	resourceUri: string,
	organizationId?: string | null,
): void {
	if (!resourceUri?.includes("excalidraw")) {
		void loadResource({ configId, resourceUri, organizationId });
	}
}
export interface McpAppFrameProps {
	/** MCP App resource URI (ui://...) — used to fetch the HTML */
	resourceUri: string;
	/** MCP config ID — used to proxy tool calls from the iframe */
	configId: string;
	/** Organization ID for tenant isolation */
	organizationId?: string | null;
	/** The tool call arguments (sent as ui/notifications/tool-input before the result) */
	toolArgs?: Record<string, unknown>;
	/** The tool result to pass to the MCP App on initialization */
	toolResult?: unknown;
	/** Additional CSS classes */
	className?: string;
	/**
	 * Surface hint. Affects two derived defaults that callers usually
	 * want bundled:
	 *   - "chat"  → compact 280-px preview height AND
	 *               `wheelScrollsParent` on (mouse wheel inside the
	 *               canvas scrolls the surrounding chat conversation
	 *               instead of zooming Excalidraw).
	 *   - "page"  → uses ExcalidrawPreview's full 640-px default and
	 *               leaves wheel control to Excalidraw.
	 * The AI Feature Assistant and Nexus both embed the canvas inside a
	 * scrollable chat thread, so both pass "chat" — the only difference
	 * being Nexus may override the height via the `height` prop below.
	 */
	surface?: "chat" | "page";
	/**
	 * Override the surface's default preview height in CSS pixels.
	 * Useful when Nexus wants the chat behaviour (wheel → chat scroll)
	 * but a larger canvas than the AI Feature Assistant sidebar.
	 */
	height?: number;
	/**
	 * Called when the MCP App widget sends an updateModelContext event
	 * (e.g., user edits in fullscreen → diff sent back to agent context).
	 */
	onUpdateModelContext?: (content: unknown[]) => void;
	/** Hosts with a chat can accept a user-reviewed, text-only ui/message. */
	onSendMessage?: (text: string) => Promise<boolean>;
}

interface McpAppHtmlPayload {
	html?: string;
	assetBaseUrl?: string;
	mimeType?: string;
	resourceMeta?: {
		csp?: Record<string, unknown>;
		permissions?: Record<string, unknown>;
		domain?: string;
	};
	contents?: Array<{
		uri: string;
		mimeType?: string;
		text?: string;
		blob?: string;
		_meta?: Record<string, unknown>;
	}>;
}

function shouldInjectBaseHref(
	content: Pick<
		NonNullable<McpAppHtmlPayload["contents"]>[number],
		"mimeType" | "text"
	>,
): boolean {
	if (content.mimeType) {
		return content.mimeType.startsWith("text/html");
	}

	if (typeof content.text !== "string") {
		return false;
	}

	const sample = content.text.trimStart().slice(0, 200).toLowerCase();
	return (
		sample.startsWith("<!doctype html") ||
		sample.startsWith("<html") ||
		sample.includes("<head") ||
		sample.includes("<body")
	);
}

function stableSerialize(value: unknown): string | null {
	if (value === undefined) {
		return null;
	}
	try {
		return JSON.stringify(value);
	} catch {
		return String(value);
	}
}

/**
 * Sandbox flags for the MCP App iframe.
 *
 * The app HTML comes from whichever MCP server the user configured and is
 * loaded through a blob: URL. A blob: document inherits the creator's origin,
 * so granting `allow-same-origin` would let a malicious or compromised server
 * script read `window.parent.document`, the app's storage, and call the API
 * with the session cookie. Without it the frame runs in an opaque origin:
 * scripts, forms and modals still work, `postMessage` still works (the bridge
 * targets `"*"` and validates `event.source`), relative assets still resolve
 * through the injected `<base href>`, and the host fetches every MCP resource
 * on the app's behalf, so nothing inside needs cookies or the parent origin.
 */
const MCP_APP_IFRAME_SANDBOX = "allow-scripts allow-forms allow-modals";

function injectBaseHref(html: string, assetBaseUrl?: string): string {
	if (!assetBaseUrl) {
		return html;
	}

	const normalizedBase = assetBaseUrl.endsWith("/")
		? assetBaseUrl
		: `${assetBaseUrl}/`;
	const baseTag = `<base href="${normalizedBase}">`;

	if (/<base\s/i.test(html)) {
		return html;
	}

	if (/<head[^>]*>/i.test(html)) {
		return html.replace(/<head([^>]*)>/i, `<head$1>${baseTag}`);
	}

	if (/<html[^>]*>/i.test(html)) {
		return html.replace(
			/<html([^>]*)>/i,
			`<html$1><head>${baseTag}</head>`,
		);
	}

	return `<!DOCTYPE html><html><head>${baseTag}</head><body>${html}</body></html>`;
}

function isMcpDebugEnabled(): boolean {
	if (typeof window === "undefined") {
		return false;
	}

	try {
		return (
			window.localStorage.getItem("fabric:mcp-debug") === "1" ||
			window.sessionStorage.getItem("fabric:mcp-debug") === "1"
		);
	} catch {
		return false;
	}
}

/**
 * McpAppIframeFrame — the iframe-based MCP App renderer.
 *
 * Loads the MCP server's HTML UI into a sandboxed iframe and bridges its
 * tool calls back through Fabric. The iframe is NEVER moved in the DOM (no
 * portals) to avoid reload/blank issues. Fullscreen is achieved by adding
 * a class to <body> that overrides stacking contexts.
 */
function McpAppIframeFrame({
	resourceUri,
	configId,
	organizationId,
	toolArgs,
	toolResult,
	className,
	onUpdateModelContext,
	onSendMessage,
}: McpAppFrameProps) {
	const tTooltips = useTranslations("tooltips.common");
	const tFrames = useTranslations("tooltips.frames");
	const iframeRef = useRef<HTMLIFrameElement>(null);
	const containerRef = useRef<HTMLDivElement>(null);

	// Owning project id for the Read-only mode write-gate, read
	// from the route (present only inside a /projects/[id] workspace). Held in a
	// ref so the fetch closures below see the current value without re-running.
	const routeProjectId = useRouteProjectId();
	const projectIdRef = useRef(routeProjectId);
	projectIdRef.current = routeProjectId;

	const [resource, setResource] = useState<AppResource | null>(null);
	const html = resource?.html;
	const bridgeModule = resource?.bridge;
	const [error, setError] = useState<string | null>(null);
	const [isExpanded, setIsExpanded] = useState(false);
	const [review, setReview] = useState<{
		text: string;
		finish: (approved: boolean) => void;
	} | null>(null);
	const [iframeHeight, setIframeHeight] = useState(480);
	const [reload, setReload] = useState(0);
	const refresh = () => {
		resources.delete(
			resourceKey({ organizationId, configId, resourceUri }),
		);
		setError(null);
		setIsExpanded(false);
		setIframeHeight(480);
		setResource(null);
		setReload((n) => n + 1);
	};
	const bridgeRef = useRef<AppBridge | null>(null);
	const lastPartialArgsRef = useRef<string | null>(null);
	const lastFinalArgsRef = useRef<string | null>(null);
	const lastResultRef = useRef<string | null>(null);
	const normalizedToolArgs = normalizeToolArgs(toolArgs);
	const onUpdateModelContextRef = useRef(onUpdateModelContext);
	useEffect(() => {
		onUpdateModelContextRef.current = onUpdateModelContext;
	}, [onUpdateModelContext]);
	const debugLogRef = useRef<
		(message: string, data?: Record<string, unknown>) => void
	>(() => {});

	const debugLog = useCallback(
		(message: string, data?: Record<string, unknown>) => {
			if (!isMcpDebugEnabled()) {
				return;
			}
			console.info("[McpAppFrame debug]", message, {
				resourceUri,
				configId,
				...data,
			});
		},
		[configId, resourceUri],
	);

	const buildHostContext = useCallback((): McpUiHostContext => {
		const isDark =
			typeof document !== "undefined" &&
			document.documentElement.classList.contains("dark");

		return {
			theme: isDark ? "dark" : "light",
			displayMode: isExpanded ? "fullscreen" : "inline",
			availableDisplayModes: ["inline", "fullscreen"],
			containerDimensions: isExpanded
				? undefined
				: {
						// The current size may only fit a loading indicator.
						// Echoing it as a fixed height prevents later growth.
						maxHeight: MAX_INLINE_HEIGHT,
						width: containerRef.current?.clientWidth,
					},
			locale:
				typeof navigator !== "undefined" ? navigator.language : "en-US",
			timeZone:
				typeof Intl !== "undefined"
					? Intl.DateTimeFormat().resolvedOptions().timeZone
					: undefined,
			userAgent:
				typeof navigator !== "undefined"
					? navigator.userAgent
					: undefined,
			platform: "web",
			deviceCapabilities: {
				touch:
					typeof window !== "undefined"
						? navigator.maxTouchPoints > 0
						: false,
				hover:
					typeof window !== "undefined"
						? window.matchMedia?.("(hover: hover)").matches
						: undefined,
			},
		};
	}, [isExpanded]);

	// A fast handshake can batch cleanup and initialization in one render.
	// Track the actual recipient so every new bridge gets its own replay.
	const [initializedBridge, setInitializedBridge] =
		useState<AppBridge | null>(null);

	const syncToolStateToBridge = useCallback(async () => {
		const bridge = bridgeRef.current;
		if (!bridge || bridge !== initializedBridge) {
			return;
		}

		const partialArgsKey =
			toolResult === undefined
				? stableSerialize(normalizedToolArgs)
				: null;
		if (toolResult === undefined && normalizedToolArgs && partialArgsKey) {
			if (partialArgsKey !== lastPartialArgsRef.current) {
				lastPartialArgsRef.current = partialArgsKey;
				debugLog("sendToolInputPartial", {
					keys: Object.keys(normalizedToolArgs),
					serializedLength: partialArgsKey.length,
				});
				await bridge.sendToolInputPartial({
					arguments: normalizedToolArgs,
				});
			}
		}

		if (toolResult !== undefined) {
			const finalArgs = normalizedToolArgs ?? {};
			const finalArgsKey = stableSerialize(finalArgs);
			if (finalArgsKey !== lastFinalArgsRef.current) {
				lastFinalArgsRef.current = finalArgsKey;
				debugLog("sendToolInput", {
					keys: Object.keys(finalArgs),
					serializedLength: finalArgsKey?.length ?? 0,
				});
				await bridge.sendToolInput({
					arguments: finalArgs,
				});
			}

			if (bridge !== bridgeRef.current) {
				return;
			}
			const resultKey = stableSerialize(toolResult);
			if (resultKey !== lastResultRef.current) {
				lastResultRef.current = resultKey;
				debugLog("sendToolResult", {
					serializedLength: resultKey?.length ?? 0,
				});
				await bridge.sendToolResult(toolResult as any);
			}
		}
	}, [debugLog, initializedBridge, normalizedToolArgs, toolResult]);

	const hostContextRef = useRef(buildHostContext);
	useEffect(() => {
		hostContextRef.current = buildHostContext;
		bridgeRef.current?.setHostContext(buildHostContext());
	}, [buildHostContext]);
	useEffect(() => {
		debugLogRef.current = debugLog;
	}, [debugLog]);

	useEffect(() => {
		let cancelled = false;
		loadResource({ organizationId, configId, resourceUri }).then(
			(value) => {
				if (!cancelled) {
					setResource(value);
				}
			},
			(err) => {
				if (!cancelled) {
					setError(
						err instanceof Error
							? err.message
							: "Failed to load MCP App",
					);
				}
			},
		);
		return () => {
			cancelled = true;
		};
	}, [configId, resourceUri, organizationId, reload]);

	useEffect(() => {
		const iframe = iframeRef.current;
		const contentWindow = iframe?.contentWindow;
		if (error || !iframe || !contentWindow || !html || !bridgeModule) {
			return;
		}

		let cancelled = false;

		const blobUrl = URL.createObjectURL(
			new Blob([html], { type: "text/html" }),
		);
		iframe.src = blobUrl;
		lastPartialArgsRef.current = null;
		lastFinalArgsRef.current = null;
		lastResultRef.current = null;

		const bridge = new bridgeModule.AppBridge(
			null,
			{ name: "Fabric", version: "1.0.0" },
			{
				...(onSendMessage && { message: { text: {} } }),
				openLinks: {},
				downloadFile: {},
				serverTools: {},
				serverResources: {},
				logging: {},
				sandbox: {},
			},
			{
				hostContext: hostContextRef.current(),
			},
		);

		bridge.onsizechange = ({ height }) => {
			debugLogRef.current("onsizechange", { height });
			if (
				typeof height === "number" &&
				Number.isFinite(height) &&
				height > 0
			) {
				setIframeHeight(Math.min(Math.ceil(height), MAX_INLINE_HEIGHT));
			}
		};

		// Initialization and subsequent updates use the same deduplicating
		// effect. Sending here as well would replay every completed result.
		bridge.oninitialized = () => {
			if (cancelled) {
				return;
			}
			setInitializedBridge(bridge);
		};
		bridge.onsandboxready = () => {
			debugLogRef.current("onsandboxready");
			void bridge.sendSandboxResourceReady({
				html,
				sandbox: MCP_APP_IFRAME_SANDBOX,
			});
		};

		bridge.onopenlink = async ({ url }) => {
			// Only hand browser destinations to the parent window.
			const link = URL.canParse(url) ? new URL(url) : null;
			if (
				!link ||
				!["https:", "http:"].includes(link.protocol) ||
				link.username ||
				link.password
			) {
				return { isError: true };
			}
			window.open(link.href, "_blank", "noopener,noreferrer");
			return {};
		};

		bridge.onloggingmessage = ({ level, data, logger }) => {
			const prefix = logger ? `[MCP App:${logger}]` : "[MCP App]";
			const log =
				level === "error"
					? console.error
					: level === "warning"
						? console.warn
						: console.info;
			log(prefix, data);
		};

		bridge.onrequestdisplaymode = async ({ mode }) => {
			debugLogRef.current("onrequestdisplaymode", { mode });
			if (mode === "fullscreen") {
				setIsExpanded(true);
				return { mode: "fullscreen" };
			}
			setIsExpanded(false);
			return { mode: "inline" };
		};

		bridge.oncalltool = async ({ name, arguments: args }) => {
			debugLogRef.current("oncalltool", {
				name,
				argKeys:
					args && typeof args === "object"
						? Object.keys(args as Record<string, unknown>)
						: [],
			});
			const response = await fetch("/api/mcp-app/call-tool", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					configId,
					toolName: name,
					args: args || {},
					organizationId,
					projectId: projectIdRef.current,
				}),
			});
			const result = await response.json();
			if (!response.ok) {
				throw new Error(
					typeof result?.error === "string"
						? result.error
						: "Tool call failed",
				);
			}
			return result;
		};

		bridge.onreadresource = async ({ uri }) => {
			debugLogRef.current("onreadresource", { uri });
			const response = await fetch("/api/mcp-app/resource", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					configId,
					resourceUri: uri,
					organizationId,
				}),
			});
			const result = await response.json();
			if (!response.ok) {
				throw new Error(
					typeof result?.error === "string"
						? result.error
						: "Failed to read resource",
				);
			}

			if (Array.isArray(result.contents) && result.contents.length > 0) {
				return {
					contents: result.contents.map(
						(content: Record<string, unknown>) => {
							const maybeMimeType =
								typeof content.mimeType === "string"
									? content.mimeType
									: undefined;

							const text =
								typeof content.text === "string" &&
								shouldInjectBaseHref({
									mimeType: maybeMimeType,
									text: content.text,
								})
									? injectBaseHref(
											content.text,
											result.assetBaseUrl,
										)
									: content.text;
							return {
								...content,
								text,
							};
						},
					),
				};
			}

			return {
				contents: [
					{
						uri,
						mimeType: "text/html;profile=mcp-app",
						text: injectBaseHref(result.html, result.assetBaseUrl),
					},
				],
			};
		};

		// Never send content supplied by a widget on the user's behalf without
		// a separate action in Fabric. Only one request can own the review.
		let decline: (() => void) | undefined;
		bridge.onmessage = async ({ role, content }, extra) => {
			if (
				!onSendMessage ||
				cancelled ||
				decline ||
				role !== "user" ||
				!content.every((block) => block.type === "text")
			) {
				return { isError: true };
			}
			const text = content
				.map((block) => block.text)
				.join("\n")
				.trim();
			const signal = extra?.signal;
			if (!text || signal?.aborted) {
				return { isError: true };
			}
			const approved = await new Promise<boolean>((resolve) => {
				const cancel = () => finish(false);
				const finish = (accepted: boolean) => {
					if (decline !== cancel) {
						return;
					}
					decline = undefined;
					signal?.removeEventListener("abort", cancel);
					setReview(null);
					resolve(accepted);
				};
				decline = cancel;
				signal?.addEventListener("abort", cancel, { once: true });
				setReview({ text, finish });
			});
			if (!approved || cancelled || signal?.aborted) {
				return { isError: true };
			}
			const accepted = await onSendMessage(text).catch(() => false);
			return accepted ? {} : { isError: true };
		};

		bridge.onupdatemodelcontext = async ({
			content,
			structuredContent,
		}) => {
			debugLogRef.current("onupdatemodelcontext", {
				contentType: Array.isArray(content) ? "array" : typeof content,
				hasStructuredContent: structuredContent !== undefined,
			});
			// Forward edit diffs to the parent chat so the agent can see user edits
			if (Array.isArray(content) && content.length > 0) {
				onUpdateModelContextRef.current?.(content);
			}
			return {};
		};

		bridge.ondownloadfile = async ({ contents }) => {
			for (const content of contents) {
				const resource =
					"type" in content && content.type === "resource"
						? content.resource
						: content;

				if (!("blob" in resource) && !("text" in resource)) {
					continue;
				}

				const href =
					"blob" in resource && typeof resource.blob === "string"
						? URL.createObjectURL(
								new Blob(
									[
										Uint8Array.from(
											atob(resource.blob),
											(char) => char.charCodeAt(0),
										),
									],
									{
										type:
											resource.mimeType ??
											"application/octet-stream",
									},
								),
							)
						: URL.createObjectURL(
								new Blob(
									[
										"text" in resource &&
										typeof resource.text === "string"
											? resource.text
											: "",
									],
									{
										type: resource.mimeType ?? "text/plain",
									},
								),
							);
				const anchor = document.createElement("a");
				anchor.href = href;
				anchor.download =
					resource.uri.split("/").pop() || "mcp-app-download";
				anchor.click();
				setTimeout(() => URL.revokeObjectURL(href), 0);
			}
			return {};
		};

		const transport = new bridgeModule.PostMessageTransport(
			contentWindow,
			contentWindow,
		);
		bridgeRef.current = bridge;
		void bridge.connect(transport).catch((err) => {
			if (!cancelled) {
				debugLogRef.current("bridgeConnectFailed", {
					error:
						err instanceof Error
							? err.message
							: "Failed to connect MCP App bridge",
				});
				setError(
					err instanceof Error
						? err.message
						: "Failed to connect MCP App bridge",
				);
			}
		});

		return () => {
			cancelled = true;
			decline?.();
			URL.revokeObjectURL(blobUrl);
			setInitializedBridge(null);
			debugLogRef.current("bridgeCleanup");
			if (bridgeRef.current === bridge) {
				bridgeRef.current = null;
			}
			void bridge.close().catch(() => {});
		};
	}, [bridgeModule, configId, error, html, organizationId, onSendMessage]);

	useEffect(() => {
		const bridge = bridgeRef.current;
		void syncToolStateToBridge().catch(() => {
			if (bridge && bridge === bridgeRef.current) {
				setError(
					"Could not send the result to the app. Reload to try again.",
				);
			}
		});
	}, [syncToolStateToBridge]);

	// Fullscreen: inject/remove a <style> tag that makes our container fixed-position.
	// This avoids portals (which remount the iframe and cause blank screens).
	useEffect(() => {
		if (error || !isExpanded) {
			return;
		}
		const id = "mcp-app-fullscreen-style";
		let style = document.getElementById(id) as HTMLStyleElement | null;
		if (!style) {
			style = document.createElement("style");
			style.id = id;
			document.head.appendChild(style);
		}
		style.textContent = `
			[data-mcp-expanded="true"] {
				position: fixed !important;
				inset: 16px !important;
				z-index: 9999 !important;
				width: auto !important;
				height: auto !important;
				max-width: none !important;
				max-height: none !important;
				box-shadow: 0 25px 50px -12px rgba(0,0,0,0.5) !important;
			}
			[data-mcp-expanded="true"] iframe {
				height: 0 !important;
				flex: 1 !important;
			}
			.mcp-app-backdrop {
				position: fixed;
				inset: 0;
				z-index: 9998;
				background: rgba(0,0,0,0.6);
			}
		`;
		const handleEscape = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				setIsExpanded(false);
			}
		};
		document.addEventListener("keydown", handleEscape);
		return () => {
			document.removeEventListener("keydown", handleEscape);
			if (style) {
				style.textContent = "";
			}
		};
	}, [error, isExpanded]);

	if (error) {
		return (
			<div
				className={cn(
					"rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive",
					className,
				)}
			>
				<p className="font-medium">Failed to load MCP App</p>
				<p className="mt-1 text-xs opacity-80">{error}</p>
				<button
					type="button"
					onClick={refresh}
					className="mt-2 flex items-center gap-1 text-xs underline underline-offset-2 hover:opacity-80"
				>
					<RefreshCwIcon className="size-3" /> Retry
				</button>
			</div>
		);
	}

	return (
		<>
			{/* Backdrop rendered as sibling — only when expanded */}
			{isExpanded && (
				<button
					type="button"
					className="mcp-app-backdrop"
					onClick={() => setIsExpanded(false)}
					tabIndex={-1}
					aria-label="Close expanded view"
				/>
			)}

			<div
				ref={containerRef}
				data-mcp-expanded={isExpanded ? "true" : undefined}
				className={cn(
					"relative w-full overflow-hidden rounded-lg border bg-background flex flex-col",
					className,
				)}
			>
				{!resource && (
					<div className="absolute inset-0 z-10 flex items-center justify-center bg-background/90 pointer-events-none">
						<div className="flex flex-col items-center gap-3">
							<div className="size-6 rounded-full border-2 border-primary border-t-transparent animate-spin" />
							<span className="text-xs text-muted-foreground">
								Loading app...
							</span>
						</div>
					</div>
				)}

				{/* Reserve space for host actions outside the app's own controls. */}
				<div className="flex shrink-0 items-center gap-1 border-b px-2 py-1">
					<span className="mr-auto px-1 text-xs font-medium text-muted-foreground">
						MCP App
					</span>
					<Tooltip>
						<TooltipTrigger asChild>
							<button
								type="button"
								onClick={refresh}
								className="rounded p-1.5 bg-background/70 backdrop-blur-sm border border-border/50 text-muted-foreground hover:text-foreground transition-colors"
								aria-label={tTooltips("reload")}
							>
								<RefreshCwIcon className="size-3.5" />
							</button>
						</TooltipTrigger>
						<TooltipContent>{tTooltips("reload")}</TooltipContent>
					</Tooltip>
					<Tooltip>
						<TooltipTrigger asChild>
							<button
								type="button"
								onClick={() => setIsExpanded((v) => !v)}
								className="rounded p-1.5 bg-background/70 backdrop-blur-sm border border-border/50 text-muted-foreground hover:text-foreground transition-colors"
								aria-label={
									isExpanded
										? tFrames("collapsePanel")
										: tFrames("expandPanel")
								}
							>
								{isExpanded ? (
									<MinimizeIcon className="size-3.5" />
								) : (
									<MaximizeIcon className="size-3.5" />
								)}
							</button>
						</TooltipTrigger>
						<TooltipContent>
							{isExpanded
								? tFrames("collapsePanel")
								: tFrames("expandPanel")}
						</TooltipContent>
					</Tooltip>
				</div>

				{review && (
					<section
						className="shrink-0 space-y-2 border-b bg-muted/40 px-3 py-3 text-sm"
						aria-label="Review app message"
					>
						<p className="font-medium" aria-live="polite">
							Send this message to your agent?
						</p>
						<p
							className="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-background p-2"
							dir="auto"
						>
							{review.text}
						</p>
						<div className="flex justify-end gap-2">
							<button
								type="button"
								className="rounded-md px-3 py-1.5 font-medium hover:bg-muted"
								onClick={() => review.finish(false)}
							>
								Cancel
							</button>
							<button
								type="button"
								className="rounded-md bg-primary px-3 py-1.5 font-medium text-primary-foreground"
								onClick={() => review.finish(true)}
							>
								Send to chat
							</button>
						</div>
					</section>
				)}
				<iframe
					ref={iframeRef}
					aria-busy={!html}
					sandbox={MCP_APP_IFRAME_SANDBOX}
					allow={resource?.allow || undefined}
					style={{ height: `${iframeHeight}px` }}
					className={cn(
						"w-full min-h-0 border-none block shrink-0",
						!html && "bg-muted motion-safe:animate-pulse",
					)}
					title="MCP App"
				/>
			</div>
		</>
	);
}

/**
 * Public entry point for MCP App rendering inside a chat message.
 *
 * Dispatches Excalidraw resources to a native-React renderer
 * (`ExcalidrawPreview`) that owns the canvas + toolbar layout, calls
 * `scrollToContent({ fitToViewport: true })` so the diagram is fully
 * visible without manual zoom, and exposes a Fit / Refresh / Edit /
 * Fullscreen toolbar that lives in a proper header (no overlay clipping).
 * All other MCP App resources continue to render in the sandboxed iframe
 * via `McpAppIframeFrame` — those are unchanged.
 *
 * Centralising the dispatch here means every consumer of `McpAppFrame`
 * (Nexus, the orchestrator chats, the AI assistant copilot, etc.) picks
 * up the new Excalidraw renderer with no changes at the call site.
 */
export function McpAppFrame(props: McpAppFrameProps) {
	const isExcalidraw = props.resourceUri?.includes("excalidraw");
	// Memoize the derived Excalidraw props so they stay referentially stable
	// across parent re-renders. Without this, `normalizeToolArgs` and
	// `extractCheckpointId` would return fresh object references every render,
	// retripping `ExcalidrawPreview`'s data-fetch effect and re-converting the
	// scene on every chat-message-list update — which would manifest as the
	// canvas re-running its font-load + auto-fit pass on every render.
	const excalidrawToolArgs = useMemo(
		() => (isExcalidraw ? normalizeToolArgs(props.toolArgs) : null),
		[isExcalidraw, props.toolArgs],
	);
	const excalidrawCheckpointId = useMemo(
		() => (isExcalidraw ? extractCheckpointId(props.toolResult) : null),
		[isExcalidraw, props.toolResult],
	);

	if (isExcalidraw) {
		// Chat surfaces (AI Feature Assistant sidebar + Nexus) want a
		// compact preview AND the wheel-scrolls-chat behaviour. The
		// default heights differ by surface but the wheel rule is the
		// same for both. Callers can override the height explicitly.
		const isChat = props.surface === "chat";
		const defaultHeight = props.height ?? (isChat ? 280 : undefined);
		return (
			<ExcalidrawPreview
				toolArgs={excalidrawToolArgs}
				checkpointId={excalidrawCheckpointId}
				configId={props.configId}
				organizationId={props.organizationId}
				className={props.className}
				defaultHeight={defaultHeight}
				wheelScrollsParent={isChat}
			/>
		);
	}
	return <McpAppIframeFrame key={resourceKey(props)} {...props} />;
}
