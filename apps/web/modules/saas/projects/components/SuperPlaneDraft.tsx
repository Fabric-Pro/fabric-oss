"use client";
import { orpcClient } from "@shared/lib/orpc-client";
import { Button } from "@ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@ui/components/dialog";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { z } from "zod";

const configsSchema = z.array(
	z.object({
		id: z.string().min(1),
		enabled: z.boolean(),
		transport: z.string().nullish(),
		displayName: z.string().nullish(),
		baseUrl: z.string().nullish(),
		mcpServer: z
			.object({
				defaultUrl: z.string().nullish(),
				name: z.string().nullish(),
				transport: z.string().nullish(),
			})
			.nullish(),
	}),
);
const workspacesSchema = z.object({
	workspaces: z.array(
		z.object({ id: z.string().min(1), name: z.string().min(1) }),
	),
});
const taskState = z.enum(["draft", "open", "closed"]);
const taskSchema = z.object({
	id: z.string().min(1),
	key: z.string().optional(),
	state: z.unknown().optional(),
	url: z.string().optional(),
});
const cloud = "https://app.superplane.com/mcp";
async function connections(organizationId: string) {
	const rows = configsSchema.parse(
		await orpcClient.mcp.configs.list({ organizationId }),
	);
	return rows.filter(
		(row) =>
			row.enabled &&
			(row.transport ?? row.mcpServer?.transport) !== "STDIO" &&
			(row.baseUrl || row.mcpServer?.defaultUrl)?.replace(/\/$/, "") ===
				cloud,
	);
}
function resultData(response: { success: boolean; result?: unknown }) {
	if (!response.success) {
		throw new Error("MCP request failed");
	}
	const value = z
		.object({
			isError: z.literal(false).optional(),
			content: z
				.array(z.object({ type: z.literal("text"), text: z.string() }))
				.length(1),
		})
		.parse(response.result);
	return JSON.parse(value.content[0].text) as unknown;
}
// These execute-tool responses occur before an external tool is invoked.
const notDispatched = new Set([
	"CONFIG_NOT_FOUND",
	"CONFIG_DISABLED",
	"CONNECTION_ERROR",
	"TOOL_NOT_FOUND",
	"TOOL_NOT_EXECUTABLE",
]);
export interface TaskReceipt {
	key: string;
	id: string;
	configId: string;
	workspace: string;
	url?: string;
	state?: z.infer<typeof taskState>;
	failed?: boolean;
}
// Keep only the receipt for this mounted brief. Never cache the task body or
// interpret an unavailable status as permission to retry the write.
export function TaskProgress({
	receipt,
	organizationId,
	projectId,
	onChange,
}: {
	receipt: TaskReceipt;
	organizationId: string;
	projectId: string;
	onChange: (value: TaskReceipt) => void;
}) {
	const t = useTranslations("contextBrief");
	const [phase, setPhase] = useState<"idle" | "loading">("idle");
	async function refresh() {
		if (phase === "loading") {
			return;
		}
		setPhase("loading");
		try {
			const configs = await connections(organizationId);
			if (!configs.some((item) => item.id === receipt.configId)) {
				throw new Error("Connection changed");
			}
			const reply = await orpcClient.mcp.tools.execute({
				organizationId,
				projectId,
				configId: receipt.configId,
				toolName: "get_task",
				args: { workspace: receipt.workspace, task: receipt.id },
			});
			const task = taskSchema.parse(resultData(reply));
			if (task.id !== receipt.id) {
				throw new Error("Task changed");
			}
			const state = taskState.parse(task.state);
			onChange({ ...receipt, state, failed: false });
			setPhase("idle");
		} catch {
			onChange({ ...receipt, state: undefined, failed: true });
			setPhase("idle");
		}
	}
	return (
		<div className="flex flex-wrap items-center gap-2 text-sm">
			<output className="flex flex-wrap items-center gap-2">
				{t("created")}
				{receipt.url ? (
					<a
						className="underline"
						href={receipt.url}
						target="_blank"
						rel="noopener noreferrer"
					>
						{receipt.key}
					</a>
				) : (
					receipt.key
				)}
				{receipt.failed
					? t("statusFailed")
					: receipt.state && t(`taskState.${receipt.state}`)}
			</output>
			<Button
				type="button"
				variant="ghost"
				size="sm"
				disabled={phase === "loading"}
				onClick={() => void refresh()}
			>
				{t(phase === "loading" ? "checkingTask" : "checkTask")}
			</Button>
		</div>
	);
}
interface Props {
	showPreview: boolean;
	editor: ReactNode;
	canSend: boolean;
	onDispatch: () => void;
	onConfirmed: () => void;
	organizationId: string;
	projectId: string;
	basePath: string;
	title: string;
	description: string;
	verify: () => Promise<unknown>;
	close: () => void;
	onCreated: (receipt: TaskReceipt) => void;
	receipt?: TaskReceipt;
	onChange: (receipt: TaskReceipt) => void;
}
export function SuperPlaneDraft({
	showPreview,
	editor,
	canSend,
	onDispatch,
	onConfirmed,
	organizationId,
	projectId,
	basePath,
	title,
	description,
	verify,
	onCreated,
	receipt,
	onChange,
	close,
}: Props) {
	const t = useTranslations("contextBrief");
	const [targets, setTargets] = useState<
		{ configId: string; workspace: string; name: string }[]
	>([]);
	const [discovery, setDiscovery] = useState(0);
	const [editing, setEditing] = useState(false);
	const [choice, setChoice] = useState("");
	const [status, setStatus] = useState<
		| "loading"
		| "ready"
		| "setup"
		| "failed"
		| "sending"
		| "readOnly"
		| "refused"
		| "unknown"
		| "changed"
		| "sent"
	>("loading");

	const lock = useRef(false);
	const mounted = useRef(false);
	useEffect(() => {
		let current = true;
		mounted.current = true;
		async function discover() {
			const configs = await connections(organizationId);
			if (!current) {
				return;
			}
			if (!configs.length) {
				setStatus("setup");
				return;
			}
			const results = await Promise.allSettled(
				configs.map(async (config) => {
					const response = await orpcClient.mcp.tools.execute({
						organizationId,
						projectId,
						configId: config.id,
						toolName: "list_workspaces",
						args: {},
					});
					return workspacesSchema
						.parse(resultData(response))
						.workspaces.map((w) => ({
							configId: config.id,
							workspace: w.id,
							name:
								(config.displayName || "SuperPlane Cloud") +
								" / " +
								w.name,
						}));
				}),
			);
			if (!current) {
				return;
			}
			const rows = results.flatMap((r) =>
				r.status === "fulfilled" ? r.value : [],
			);
			setTargets(rows);
			if (rows.length === 1) {
				setChoice("0");
			}
			setStatus(rows.length ? "ready" : "failed");
		}
		void discover().catch(() => {
			if (current) {
				setStatus("failed");
			}
		});
		return () => {
			mounted.current = false;
			current = false;
		};
	}, [organizationId, projectId, discovery]);
	async function send() {
		const target = targets[Number(choice)];
		if (
			!canSend ||
			editing ||
			lock.current ||
			!target ||
			!choice ||
			status !== "ready"
		) {
			return;
		}
		lock.current = true;
		setStatus("sending");
		let attempted = false;
		try {
			const configs = await connections(organizationId);
			if (!configs.some((c) => c.id === target.configId)) {
				throw new Error("Configuration changed");
			}
			if (!mounted.current) {
				return;
			}
			const current = await verify();
			if (!mounted.current) {
				return;
			}
			if (!current) {
				setStatus("changed");
				return;
			}
			onDispatch();
			attempted = true;
			const reply = await orpcClient.mcp.tools.execute({
				organizationId,
				projectId,
				configId: target.configId,
				toolName: "create_task",
				args: { workspace: target.workspace, title, description },
			});
			// A remounted picker must still warn the user if they missed the result.
			if (!mounted.current) {
				return;
			}
			if (!reply.success && reply.errorCode === "PROJECT_READ_ONLY") {
				onConfirmed();
				setStatus("readOnly");
				return;
			}
			if (
				!reply.success &&
				reply.errorCode &&
				notDispatched.has(reply.errorCode)
			) {
				onConfirmed();
				setStatus("refused");
				return;
			}
			const task = taskSchema.parse(resultData(reply));
			const link =
				task.url && URL.canParse(task.url) ? new URL(task.url) : null;
			onCreated({
				id: task.id,
				configId: target.configId,
				workspace: target.workspace,
				state: taskState.safeParse(task.state).data,
				key: task.key || task.id,
				url:
					link?.origin === "https://app.superplane.com" &&
					!link.username &&
					!link.password
						? link.href
						: undefined,
			});
			onConfirmed();
			setStatus("sent");
		} catch {
			setStatus(attempted ? "unknown" : "failed");
		}
	}
	const sending = status === "sending";
	const completed = status === "sent" || status === "unknown";
	function retryDiscovery() {
		setChoice("");
		setTargets([]);
		setStatus("loading");
		lock.current = false;
		setDiscovery((value) => value + 1);
	}
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && !sending) {
					close();
				}
			}}
		>
			<DialogContent
				hideCloseButton
				className="flex max-h-[90dvh] w-[calc(100%-2rem)] max-w-xl flex-col gap-0 overflow-hidden rounded-xl p-0"
			>
				<div className="min-h-0 min-w-0 space-y-4 overflow-y-auto p-5">
					<DialogHeader className="text-left">
						<DialogTitle className="text-base">
							{t(
								status === "sent"
									? "createdHeading"
									: status === "unknown"
										? "checkHeading"
										: "handoff",
							)}
						</DialogTitle>
						{!completed && (
							<DialogDescription className="text-sm leading-5">
								{t("handoffHint")}
							</DialogDescription>
						)}
					</DialogHeader>
					{status === "loading" && <output>{t("checking")}</output>}
					{(status === "setup" || status === "failed") && (
						<p role="alert" className="text-sm">
							{t(
								status === "failed"
									? "failedConnection"
									: "setup",
							)}{" "}
							<a
								className="underline"
								target="_blank"
								rel="noopener noreferrer"
								href={
									basePath +
									"/connections?tab=mcp&setup=superplane-cloud"
								}
							>
								{t("connect")}
							</a>
						</p>
					)}
					{!completed && !!targets.length && (
						<label className="grid min-w-0 gap-1 text-sm font-medium">
							{t("destination")}
							<select
								value={choice}
								disabled={status !== "ready"}
								onChange={(e) => setChoice(e.target.value)}
								className="h-9 w-full min-w-0 rounded-lg border border-border bg-card px-2 text-sm font-normal focus-visible:ring-2 focus-visible:ring-ring"
							>
								<option value="">{t("choose")}</option>
								{targets.map((target, i) => (
									<option
										key={`${target.configId}:${target.workspace}`}
										value={String(i)}
									>
										{target.name}
									</option>
								))}
							</select>
						</label>
					)}
					{showPreview && status === "ready" && (
						<div className="flex items-center justify-between gap-2">
							<span className="text-sm font-medium">
								{t("task")}
							</span>
							<Button
								size="sm"
								variant="ghost"
								onClick={() => setEditing(!editing)}
								disabled={editing && !canSend}
							>
								{t(editing ? "previewBrief" : "editBrief")}
							</Button>
						</div>
					)}
					{!completed && showPreview && editing
						? editor
						: !completed &&
							showPreview && (
								<article className="min-w-0 space-y-2 rounded-lg bg-muted/50 p-4 [overflow-wrap:anywhere]">
									<h3 className="text-sm font-semibold">
										{title}
									</h3>
									<pre className="whitespace-pre-wrap font-sans text-sm leading-6 [overflow-wrap:anywhere]">
										{description}
									</pre>
								</article>
							)}
					{(status === "unknown" ||
						status === "readOnly" ||
						status === "changed" ||
						status === "refused") && (
						<p role="alert" className="text-sm">
							{t(status)}
						</p>
					)}
					{status === "sent" && receipt && (
						<TaskProgress
							organizationId={organizationId}
							projectId={projectId}
							receipt={receipt}
							onChange={onChange}
						/>
					)}
				</div>
				<DialogFooter className="shrink-0 flex-row flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-3 sm:space-x-0">
					<Button
						size="sm"
						variant="ghost"
						disabled={sending}
						onClick={close}
					>
						{t("close")}
					</Button>
					{(status === "setup" || status === "failed") && (
						<Button
							size="sm"
							variant="outline"
							onClick={retryDiscovery}
						>
							{t("checkAgain")}
						</Button>
					)}
					{(status === "ready" || sending) && (
						<Button
							variant="ghost"
							size="sm"
							className="rounded-lg bg-foreground text-background hover:bg-foreground/85 hover:text-background"
							onClick={() => void send()}
							disabled={!choice || sending || editing || !canSend}
						>
							{t(sending ? "sending" : "create")}
						</Button>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
