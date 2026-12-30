"use client";

import type { SelectedContextPacket } from "@repo/rag/lib/context-continuity/contracts";
import { Button } from "@ui/components/button";
import { Check, ChevronDown, Copy, Download } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { triggerBlobDownload } from "../lib/markdown-to-document";

const surfaces = ["CLI", "API", "SDK", "MCP"] as const;
type Surface = (typeof surfaces)[number];

function requestBody(value: object) {
	const pretty = JSON.stringify(value, null, 2);
	return new Blob([pretty]).size <= 16 * 1024
		? pretty
		: JSON.stringify(value);
}

function RequestExample({ value }: { value: string }) {
	const t = useTranslations("projects.contexts.selection");
	const [status, setStatus] = useState<
		"copyRequest" | "copiedRequest" | "copyFailed"
	>("copyRequest");
	useEffect(() => {
		if (status === "copyRequest") {
			return;
		}
		const timer = window.setTimeout(() => setStatus("copyRequest"), 3000);
		return () => window.clearTimeout(timer);
	}, [status]);
	async function copy() {
		try {
			await navigator.clipboard.writeText(value);
			setStatus("copiedRequest");
		} catch {
			setStatus("copyFailed");
		}
	}
	return (
		<div className="min-w-0">
			<pre
				// biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users need to scroll long JSON selections
				tabIndex={0}
				className="focus-visible:outline-ring max-h-48 select-text overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-3 font-mono text-xs"
			>
				<code>{value}</code>
			</pre>
			<div className="mt-1 flex items-center gap-2" aria-live="polite">
				<Button size="sm" variant="ghost" onClick={copy}>
					{status === "copiedRequest" ? (
						<Check aria-hidden />
					) : (
						<Copy aria-hidden />
					)}
					{t(status === "copiedRequest" ? status : "copyRequest")}
				</Button>
				{status === "copyFailed" && (
					<span className="text-xs">{t("copyFailed")}</span>
				)}
			</div>
		</div>
	);
}

// Share pinned references and explicit search options. Each client must authenticate
// and resolve the sources again with its own permissions.
export function ContextSelectionReuse({
	packet,
	focus,
}: {
	focus?: string;
	packet: SelectedContextPacket;
}) {
	const t = useTranslations("projects.contexts.selection");
	const [surface, setSurface] = useState<Surface>("CLI");
	const { projectId, sources } = packet;
	if (!/^[a-f0-9]{64}$/.test(packet.selectionHash)) {
		return null;
	}
	const fileName = `fabric-selection-${packet.selectionHash.slice(0, 12)}.json`;
	const selections = sources.map(({ ref }) => ref);
	const input = {
		selections,
		...(focus ? { focus } : {}),
		...(packet.semanticStatus ? { semantic: true } : {}),
		...(packet.contentBudget
			? { maxContentTokens: packet.contentBudget.limit }
			: {}),
	};
	const body = requestBody(input);
	const sdk = `await client.withoutContext().contexts.assemble(${JSON.stringify(projectId)}, ${body})`;
	const command = `fabric context assemble --project ${projectId} --selection-file ${fileName}`;
	if (
		!/^[a-zA-Z0-9_][a-zA-Z0-9_-]*$/.test(projectId) ||
		new Blob([body]).size > 16 * 1024
	) {
		return null;
	}
	return (
		<details className="group/reuse min-w-0 text-sm">
			<summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-md py-2 text-muted-foreground hover:text-foreground focus-visible:outline-ring">
				{t("reuse")}
				<ChevronDown
					aria-hidden
					className="size-4 shrink-0 motion-safe:transition-transform group-open/reuse:rotate-180"
				/>
			</summary>
			<div className="space-y-2 pb-2">
				<p className="text-muted-foreground">
					{t(focus ? "focusAccessNotice" : "accessNotice")}
				</p>
				{selections.some(
					(ref) => ref.sourceKind === "workspace_document",
				) && <p>{t("workspaceAccess")}</p>}
				<div className="flex flex-wrap gap-1">
					{surfaces.map((item) => (
						<Button
							key={item}
							size="sm"
							variant="ghost"
							aria-pressed={surface === item}
							className="font-normal aria-pressed:bg-muted"
							onClick={() => setSurface(item)}
						>
							{item}
						</Button>
					))}
				</div>
				{surface === "CLI" && (
					<>
						<p>{t("cliUsage")}</p>
						<Button
							variant="outline"
							size="sm"
							onClick={() =>
								triggerBlobDownload(
									new Blob([body], {
										type: "application/json",
									}),
									fileName,
								)
							}
						>
							<Download aria-hidden />
							{fileName}
						</Button>
					</>
				)}
				{surface === "API" && (
					<p className="break-all font-mono text-xs">
						POST /api/v1/projects/{projectId}/contexts/assemble
					</p>
				)}
				{surface === "MCP" && (
					<p className="break-all font-mono text-xs">
						fabric_assemble_project_context
					</p>
				)}
				<RequestExample
					key={surface}
					value={
						surface === "CLI"
							? command
							: surface === "SDK"
								? sdk
								: surface === "API"
									? body
									: requestBody({ projectId, ...input })
					}
				/>
			</div>
		</details>
	);
}
