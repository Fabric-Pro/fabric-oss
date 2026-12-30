"use client";
import type { SelectedContextPacket } from "@repo/rag/lib/context-continuity/contracts";
import { useOptionalFabricAgentLauncher } from "@saas/agents/components/FabricAgentLauncher";
import {
	PROJECT_MESSAGE_LIMIT,
	projectEvidencePrompt,
} from "@saas/prompts/lib/project-evidence";
import { useFeatureFlag } from "@saas/shared/components/FeatureFlagProvider";
import { SparklesIcon } from "@saas/shared/components/icons/SparklesIcon";
import { Button } from "@ui/components/button";
import { Input } from "@ui/components/input";
import { Textarea } from "@ui/components/textarea";
import {
	ArrowRightIcon,
	ArrowUpIcon,
	CheckIcon,
	ChevronDownIcon,
	CopyIcon,
	FileCheck2Icon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useState } from "react";
import type { BriefWorkspace } from "./ContextSelectionPanel";
import {
	SuperPlaneDraft,
	TaskProgress,
	type TaskReceipt,
} from "./SuperPlaneDraft";

interface Props {
	workspace: BriefWorkspace;
	projectId: string;
	organizationId: string;
	packet: SelectedContextPacket | null;
	verify: () => Promise<SelectedContextPacket | undefined>;
	busy: boolean;
}

export function ContextBrief({
	workspace,
	projectId,
	organizationId,
	packet,
	verify,
	busy,
}: Props) {
	const t = useTranslations("contextBrief");
	const selection = useTranslations("projects.contexts.selection");
	const launcher = useOptionalFabricAgentLauncher();
	const unified = useFeatureFlag("UNIFIED_AGENT_INTERFACE");
	// The picker is keyed by viewer, organization and project. Remember only
	// that a write may have landed, never the brief, destination or excerpts.
	const dispatchKey = JSON.stringify([
		"fabric:pending-handoff",
		workspace.viewerId,
		organizationId,
		projectId,
	]);
	const [unconfirmed, setUnconfirmed] = useState(() => {
		try {
			return sessionStorage.getItem(dispatchKey) === "1";
		} catch {
			return false;
		}
	});
	function markDispatch(pending: boolean) {
		setUnconfirmed(pending);
		try {
			if (pending) {
				sessionStorage.setItem(dispatchKey, "1");
			} else {
				sessionStorage.removeItem(dispatchKey);
			}
		} catch {
			// Storage may be disabled. Keep the warning for this mounted brief.
		}
	}
	const [writing, setWriting] = useState(false);
	const [title, setTitle] = useState("");
	const [goal, setGoal] = useState("");
	const [criteria, setCriteria] = useState("");
	const [questions, setQuestions] = useState("");
	const [question, setQuestion] = useState("");
	const [copy, setCopy] = useState<"done" | "error" | null>(null);
	const [review, setReview] = useState<
		"open" | "dispatched" | "changed" | null
	>(null);
	const [tooLong, setTooLong] = useState(false);
	const [citations, setCitations] = useState<string[]>([]);
	const [sent, setSent] = useState<{ text: string; receipt: TaskReceipt }>();
	const updateReceipt = (receipt: TaskReceipt) =>
		setSent((previous) =>
			previous &&
			previous.receipt.id === receipt.id &&
			previous.receipt.configId === receipt.configId
				? { ...previous, receipt }
				: previous,
		);
	const selectionHash = packet?.selectionHash;
	useEffect(() => {
		if (selectionHash) {
			setReview((state) => (state === "changed" ? null : state));
		} else {
			setCitations([]);
			// A source poll may invalidate the preview, but cannot cancel an external write.
			setReview((state) => (state === "open" ? "changed" : state));
			setTooLong(false);
			setCopy(null);
		}
	}, [selectionHash]);
	const refs =
		packet?.sources.flatMap((source, i) =>
			source.ref.sourceKind === "project_context" &&
			!source.indexingExcluded &&
			citations.includes(source.ref.sourceId)
				? [
						`[${i + 1}] ${source.title} (${source.sourceRevision.slice(0, 12)})`,
					]
				: [],
		) ?? [];

	const prefix = useId();
	const fields = [
		{ label: t("outcome"), hint: t("goalHint"), text: goal, set: setGoal },
		{
			label: t("criteria"),
			hint: t("criteriaHint"),
			text: criteria,
			set: setCriteria,
		},
		{
			label: t("questions"),
			hint: t("questionsHint"),
			text: questions,
			set: setQuestions,
		},
	];
	const editBrief = (editorId: string) => (
		<div className="space-y-3" onChange={() => setCopy(null)}>
			<Input
				aria-label={t("taskTitle")}
				value={title}
				maxLength={180}
				onChange={(e) => setTitle(e.target.value)}
				placeholder={t("titleHint")}
				className="h-9 rounded-lg border-border bg-card text-sm font-medium shadow-none"
			/>
			{fields.map((f, i) => (
				<label
					key={f.label}
					htmlFor={editorId + i}
					className="block space-y-1.5 text-xs font-medium"
				>
					{f.label}
					<Textarea
						id={editorId + i}
						value={f.text}
						onChange={(e) => f.set(e.target.value)}
						className="min-h-14 resize-y rounded-lg border-border bg-card text-sm font-normal leading-5 shadow-none"
						rows={2}
						maxLength={4000}
						placeholder={f.hint}
					/>
				</label>
			))}
		</div>
	);
	const description = [
		...fields
			.filter((f) => f.text.trim())
			.map((f) => `## ${f.label}\n${f.text.trim()}`),
		...(refs.length ? [`## ${t("evidence")}\n${refs.join("\n")}`] : []),
	].join("\n\n");
	const ready = !!packet?.sources.length && !packet.omissions.length;
	const inspectionOnly = packet?.sources.some(
		(s) => s.ref.sourceKind !== "project_context" || s.indexingExcluded,
	);
	const canAsk = ready && !inspectionOnly;
	const text = [title.trim(), description].filter(Boolean).join("\n\n");
	const reviewed = sent?.text === text;
	async function copyBrief() {
		try {
			if (
				refs.length &&
				typeof ClipboardItem !== "undefined" &&
				navigator.clipboard.write
			) {
				// WebKit requires write() during the gesture. Resolve the data only after verification.
				const data = verify().then((current) => {
					if (!current) {
						throw new Error("Stale citation");
					}
					return new Blob([text], { type: "text/plain" });
				});
				// A denied pasteboard permission may reject the write before consuming data.
				await Promise.all([
					data,
					navigator.clipboard.write([
						new ClipboardItem({ "text/plain": data }),
					]),
				]);
			} else {
				if (refs.length && !(await verify())) {
					return;
				}
				await navigator.clipboard.writeText(text);
			}
			setCopy("done");
		} catch {
			setCopy("error");
		}
	}
	async function ask(request: string) {
		if (!request.trim() || !launcher || !unified || !canAsk) {
			return;
		}
		const checked = await verify();
		if (!checked) {
			return;
		}
		const prompt = projectEvidencePrompt(request, text, checked.sources);
		// Match the direct-turn limit after JSON escaping. Never silently drop evidence.
		setTooLong(prompt.length > PROJECT_MESSAGE_LIMIT);
		if (prompt.length > PROJECT_MESSAGE_LIMIT) {
			return;
		}
		launcher.openLauncher(
			{
				projectId,
				projectName: workspace.projectName,
				prompt,
			},
			{ send: false },
		);
	}
	return (
		<div className="mx-auto min-w-0 max-w-3xl space-y-5 p-4 @3xl:p-5">
			<section className="min-w-0 space-y-2" aria-busy={busy}>
				<output className="sr-only">
					{packet && !packet.omissions.length
						? t("inspectionReady")
						: ""}
				</output>
				<h3 className="text-sm font-medium">{t("evidence")}</h3>
				{!packet ? (
					<p className="text-sm text-muted-foreground">
						{t("guide")}
					</p>
				) : (
					<div className="space-y-1">
						{!!packet.omissions.length && (
							<p role="alert">
								{selection("omitted", {
									count: packet.omissions.length,
								})}
							</p>
						)}
						{packet.sources.map((source, i) => (
							<details
								key={
									source.sourceRevision +
									source.selectionIndex
								}
								className="group/evidence border-b border-border text-sm"
							>
								<summary className="cursor-pointer py-2 [overflow-wrap:anywhere]">
									<span className="mr-2 rounded bg-muted px-1.5 text-xs tabular-nums">
										{i + 1}
									</span>
									{source.title}{" "}
									<span className="text-xs text-muted-foreground">
										{source.focusMatched === false
											? selection("focusMiss")
											: source.focusMatched === true
												? source.semanticMatch
													? selection("semanticHit")
													: selection("focusHit")
												: source.truncated
													? selection("excerpt")
													: selection("complete")}
									</span>
								</summary>
								{source.ref.sourceKind === "project_context" &&
									!source.indexingExcluded && (
										<label className="mb-2 flex items-center gap-2 text-xs">
											<input
												type="checkbox"
												aria-label={`${t("cite")} · ${i + 1} ${source.title}`}
												checked={citations.includes(
													source.ref.sourceKind ===
														"project_context"
														? source.ref.sourceId
														: "",
												)}
												onChange={(e) => {
													if (
														source.ref
															.sourceKind !==
														"project_context"
													) {
														return;
													}
													const id =
														source.ref.sourceId;
													setCopy(null);
													setCitations(
														e.target.checked
															? [...citations, id]
															: citations.filter(
																	(c) =>
																		c !==
																		id,
																),
													);
												}}
											/>
											{t("cite")}
										</label>
									)}
								<pre className="max-h-64 overflow-y-auto whitespace-pre-wrap pb-2 font-sans text-sm leading-6 [overflow-wrap:anywhere]">
									{source.content}
								</pre>
								<p className="break-all pb-2 text-xs text-muted-foreground">
									{selection("revision")}{" "}
									<code>{source.sourceRevision}</code>
								</p>
							</details>
						))}
						{inspectionOnly && (
							<p className="text-xs text-muted-foreground">
								{t("private")}
							</p>
						)}
					</div>
				)}
			</section>
			{launcher && unified && packet && (
				<form
					className="space-y-2"
					onSubmit={(e) => {
						e.preventDefault();
						void ask(question);
					}}
				>
					<div className="flex flex-wrap gap-1.5">
						{(["draftBrief", "gaps", "tests"] as const).map(
							(action) => (
								<Button
									key={action}
									type="button"
									disabled={!canAsk || busy}
									variant="ghost"
									className="h-auto whitespace-normal rounded-lg py-1.5 text-left text-xs font-normal text-muted-foreground"
									size="sm"
									onClick={() => void ask(t(action))}
								>
									{t(action)}
								</Button>
							),
						)}
					</div>
					<div className="flex items-center gap-2 rounded-xl border bg-card px-2 py-1 shadow-sm focus-within:ring-2 focus-within:ring-ring">
						<SparklesIcon className="ml-1 size-5 shrink-0" />
						<Input
							className="min-w-0 flex-1 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0"
							value={question}
							onChange={(e) => setQuestion(e.target.value)}
							placeholder={t("ask")}
							aria-label={t("ask")}
							maxLength={1500}
						/>
						<Button
							type="submit"
							size="sm"
							variant="ghost"
							className="size-8 shrink-0 rounded-full bg-foreground text-background hover:bg-foreground/85 hover:text-background"
							disabled={!canAsk || busy || !question.trim()}
							aria-label={t("openStella")}
						>
							<ArrowUpIcon aria-hidden />
						</Button>
					</div>
					<p className="text-xs text-muted-foreground">
						{t("stellaNote")}
					</p>
					{tooLong && (
						<p role="alert" className="text-sm">
							{t("tooLong")}
						</p>
					)}
				</form>
			)}
			{sent && (review === null || review === "changed") && (
				<TaskProgress
					key={sent.receipt.id}
					receipt={sent.receipt}
					onChange={updateReceipt}
					organizationId={organizationId}
					projectId={projectId}
				/>
			)}

			{unconfirmed && review !== "dispatched" && workspace.canHandoff && (
				<div
					role="alert"
					className="space-y-2 rounded-lg border border-border p-3 text-sm"
				>
					<p>{t("unknown")}</p>
					<Button
						size="sm"
						variant="outline"
						onClick={() => markDispatch(false)}
					>
						{t("checked")}
					</Button>
				</div>
			)}
			<section className="border-t border-border pt-2">
				<button
					type="button"
					aria-controls={`${prefix}-editor`}
					aria-expanded={writing}
					className="flex w-full items-center gap-2 rounded-md py-2 text-left text-sm font-medium hover:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
					onClick={() => setWriting((value) => !value)}
				>
					<FileCheck2Icon
						aria-hidden
						className="size-4 text-muted-foreground"
					/>
					{t(text ? "task" : "writeBrief")}
					{text && (
						<span className="text-xs font-normal text-muted-foreground">
							{t("draft")}
						</span>
					)}
					<ChevronDownIcon
						aria-hidden
						className={
							writing
								? "ml-auto size-4 rotate-180"
								: "ml-auto size-4"
						}
					/>
				</button>
				<div
					id={`${prefix}-editor`}
					hidden={!writing}
					className="space-y-3 pt-2"
				>
					{editBrief(prefix)}
					{workspace.canHandoff &&
						!reviewed &&
						(!ready || !title.trim() || !goal.trim()) && (
							<p className="text-xs text-muted-foreground">
								{t(!ready ? "needsSources" : "needsFields")}
							</p>
						)}
					{copy && (
						<output className="block text-xs text-muted-foreground">
							{t(copy === "done" ? "copied" : "copyFailed")}
						</output>
					)}
					<div className="flex flex-wrap items-center justify-end gap-2">
						<Button
							size="sm"
							variant="ghost"
							disabled={busy || !text}
							aria-label={t("copy")}
							title={t("copy")}
							onClick={copyBrief}
						>
							{copy === "done" ? (
								<CheckIcon aria-hidden />
							) : (
								<CopyIcon aria-hidden />
							)}
						</Button>
						{workspace.canHandoff && (
							<Button
								size="sm"
								variant="ghost"
								className="rounded-lg bg-foreground text-background hover:bg-foreground/85 hover:text-background"
								disabled={
									busy ||
									!title.trim() ||
									unconfirmed ||
									reviewed ||
									!goal.trim() ||
									!ready
								}
								onClick={() => setReview("open")}
							>
								{t("review")}
								<ArrowRightIcon
									aria-hidden
									className="size-4"
								/>
							</Button>
						)}
					</div>
				</div>
			</section>
			{review === "changed" && !ready && (
				<p role="alert" className="text-sm">
					{t("changed")}
				</p>
			)}
			{((review === "open" && ready && workspace.canHandoff) ||
				review === "dispatched") && (
				<SuperPlaneDraft
					organizationId={organizationId}
					projectId={projectId}
					basePath={workspace.basePath}
					title={title.trim()}
					description={description}
					verify={verify}
					showPreview={ready && workspace.canHandoff}
					editor={editBrief(`${prefix}-review-`)}
					canSend={
						workspace.canHandoff &&
						review === "open" &&
						!busy &&
						ready &&
						!!title.trim() &&
						!!goal.trim() &&
						!unconfirmed &&
						!reviewed
					}
					onDispatch={() => {
						markDispatch(true);
						setReview("dispatched");
					}}
					onConfirmed={() => markDispatch(false)}
					close={() => setReview(null)}
					receipt={sent?.receipt}
					onChange={updateReceipt}
					onCreated={(receipt) => setSent({ text, receipt })}
				/>
			)}
		</div>
	);
}
