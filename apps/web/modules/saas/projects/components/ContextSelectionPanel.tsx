"use client";
import type {
	ContextSelectionInput,
	SelectedContextPacket,
} from "@repo/rag/lib/context-continuity/contracts";
import { orpcClient } from "@shared/lib/orpc-client";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useQuery } from "@tanstack/react-query";
import { Alert, AlertDescription } from "@ui/components/alert";
import { Badge } from "@ui/components/badge";
import { Button } from "@ui/components/button";
import { Checkbox } from "@ui/components/checkbox";
import { Input } from "@ui/components/input";
import { Label } from "@ui/components/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@ui/components/select";
import {
	ChevronDownIcon,
	DownloadIcon,
	FileTextIcon,
	Loader2Icon,
	RefreshCwIcon,
	SearchIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import {
	useEffectEvent,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { triggerBlobDownload } from "../lib/markdown-to-document";
import {
	cannotInspect,
	type ProjectSourceStage,
} from "../lib/project-context-availability";
import { ContextBrief } from "./ContextBrief";
import { ContextSelectionReuse } from "./ContextSelectionReuse";
import { useProjectExcerptBudget } from "./use-project-excerpt-budget";

type ContextSelectionReference = ContextSelectionInput["selections"][number];

export interface BriefWorkspace {
	viewerId: string;
	projectName: string;
	basePath: string;
	canHandoff: boolean;
}
interface Props {
	initialBudget?: 1024 | 4096 | 8192 | 16384;
	workspace?: BriefWorkspace;
	projectId: string;
	organizationId: string | null;
	sources: {
		id: string;
		title: string;
		version: string;
		observedAt?: string;
		kind?: string;
		stage?: ProjectSourceStage;
	}[];
	refreshing?: boolean;
	onRefresh?: () => void;
}
function key(ref: ContextSelectionReference) {
	return ref.sourceKind === "project_context"
		? `project:${ref.sourceId}`
		: `workspace:${ref.workspaceId}:${ref.documentId}`;
}
// Verification reads only pinned sources. The full-body revision binds the
// inspected passage even when the vector index or model has since changed.
function confirmsInspection(
	current: SelectedContextPacket,
	inspected: SelectedContextPacket,
) {
	return (
		current.organizationId === inspected.organizationId &&
		current.projectId === inspected.projectId &&
		!current.omissions.length &&
		!inspected.omissions.length &&
		current.sources.length === inspected.sources.length &&
		current.sources.every((source, i) => {
			const previous = inspected.sources[i];
			return (
				source.sourceRevision === previous.sourceRevision &&
				source.title === previous.title &&
				source.indexingExcluded === previous.indexingExcluded &&
				JSON.stringify(source.ref) === JSON.stringify(previous.ref)
			);
		})
	);
}
/** Deliberate, caller-owned inspection/export. No implicit attachment to runs, tasks or shared servers. */
function ContextSelectionContent({
	workspace: settings,
	initialBudget,
	refreshing,
	onRefresh,
	projectId,
	organizationId,
	sources,
}: Props) {
	const t = useTranslations("projects.contexts.selection");
	const b = useTranslations("contextBrief");
	const [filter, setFilter] = useState("");
	const visible = sources.filter((s) =>
		s.title.toLowerCase().includes(filter.trim().toLowerCase()),
	);
	const [selected, setSelected] = useState<ContextSelectionReference[]>([]);
	const [packet, setPacket] = useState<SelectedContextPacket | null>(null);
	const focusId = useId();
	const [semantic, setSemantic] = useState(false);
	const [focusText, setFocusText] = useState("");
	const hasProject = selected.some(
		(ref) => ref.sourceKind === "project_context",
	);
	const focus = hasProject ? focusText.trim() : "";
	const [choiceBudget, setBudget] = useState(
		initialBudget ? "auto" : "default",
	);
	const automatic = useProjectExcerptBudget(
		settings?.viewerId,
		organizationId,
		choiceBudget === "auto" && hasProject,
		initialBudget,
	);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [workspace, setWorkspace] = useState("");
	const [browse, setBrowse] = useState(false);
	const [search, setSearch] = useState("");
	const [workspacePage, setWorkspacePage] = useState(0);
	const [documentPage, setDocumentPage] = useState(0);
	const epoch = useRef(0);
	const pending = useRef<false | "background" | "foreground">(false);
	// The parent keys this component by viewer, tenant and project. A
	// background refresh in the same project should only invalidate evidence
	// if one of the selected sources changed, disappeared or became unreadable.
	const previousSources = useRef(sources);
	const evidence = useRef<HTMLDivElement>(null);
	const inspectTrigger = useRef<HTMLButtonElement | null>(null);
	useLayoutEffect(() => {
		const trigger = inspectTrigger.current;
		if (!trigger || busy) {
			return;
		}
		inspectTrigger.current = null;
		// Only move to results on explicit inspection. A refresh or a user who
		// already moved on to another control should keep their current focus.
		if (
			packet &&
			(document.activeElement === trigger ||
				document.activeElement === document.body)
		) {
			evidence.current?.focus();
		}
	}, [busy, packet]);
	const writeSerial = useRef(0);
	const verifyWrite = useEffectEvent(() => {
		writeSerial.current++;
		// A cache update is not permission to make a new embedding request.
		if (semantic && (packet || pending.current)) {
			invalidate();
			setError(t("sourceChanged"));
			return;
		}
		if (packet && !pending.current) {
			void inspect(false, true, true);
		}
	});
	useLayoutEffect(() => {
		const before = previousSources.current;
		previousSources.current = sources;
		if (before === sources || !selected.length) {
			return;
		}
		let changed = false;
		let written = false;
		const kept = selected.filter((ref) => {
			if (ref.sourceKind !== "project_context") {
				return true;
			}
			const current = sources.find((s) => s.id === ref.sourceId);
			if (!current || cannotInspect(current.stage)) {
				changed = true;
				return false;
			}
			const previous = before.find((s) => s.id === ref.sourceId);
			if (current.observedAt !== previous?.observedAt) {
				written = true;
			}
			if (
				(packet || pending.current) &&
				current.version !== previous?.version
			) {
				changed = true;
			}
			return true;
		});
		if (!changed) {
			// Indexing also writes updatedAt. Check the server-pinned revisions
			// without discarding the user's citations while the check is pending.
			if (written) {
				verifyWrite();
			}
			return;
		}
		epoch.current++;
		pending.current = false;
		setBusy(false);
		setPacket(null);
		setSelected(kept);
		setError(
			t(
				kept.length === selected.length
					? "sourceChanged"
					: "sourceRemoved",
			),
		);
	}, [sources, selected, packet, t]);
	useLayoutEffect(
		() => () => {
			epoch.current++;
		},
		[],
	);
	const workspaces = useQuery(
		orpc.documentWorkspaces.list.queryOptions({
			input: {
				organizationId,
				limit: 20,
				offset: workspacePage * 20,
				status: "ACTIVE",
			},
			enabled: browse && !!organizationId,
			retry: false,
		}),
	);
	const documents = useQuery(
		orpc.documentWorkspaces.documents.list.queryOptions({
			input: {
				organizationId,
				workspaceId: workspace,
				status: "READY",
				limit: 20,
				offset: documentPage * 20,
				search: search || undefined,
			},
			enabled: !!workspace && !!organizationId,
			retry: false,
		}),
	);
	function invalidate() {
		epoch.current++;
		pending.current = false;
		setBusy(false);
		setPacket(null);
		setError(null);
	}
	function toggle(ref: ContextSelectionReference) {
		invalidate();
		if (
			ref.sourceKind === "project_context" &&
			selected
				.filter((item) => item.sourceKind === "project_context")
				.every((item) => item.sourceId === ref.sourceId)
		) {
			setFocusText("");
			setSemantic(false);
		}
		setSelected((previous) =>
			previous.some((item) => key(item) === key(ref))
				? previous.filter((item) => key(item) !== key(ref))
				: previous.length < 12
					? [...previous, ref]
					: previous,
		);
	}
	async function inspect(
		download = false,
		verify = false,
		background = false,
	): Promise<SelectedContextPacket | undefined> {
		// A handoff may finish connection discovery while a poll is checking
		// the same packet. Supersede that read with a fresh pinned verification.
		// The epoch prevents the slower response from replacing its result.
		if (
			(!verify && !download && automatic.loading) ||
			(pending.current &&
				!(pending.current === "background" && verify && !background)) ||
			focus.length === 1 ||
			selected.length === 0 ||
			!organizationId
		) {
			return;
		}
		pending.current = background ? "background" : "foreground";
		setBusy(true);
		setError(null);
		const request = ++epoch.current;

		// Only verification and export must reproduce an inspected packet.
		// A fresh inspection follows the current model, even with a packet open.
		const pinnedLimit =
			verify || download ? packet?.contentBudget?.limit : undefined;
		const budget =
			choiceBudget === "auto"
				? String(pinnedLimit ?? automatic.limit)
				: choiceBudget;
		const input =
			(download || verify) && packet
				? packet.sources.map((source) => source.ref)
				: selected;
		if (!verify && !download) {
			setPacket(null);
		}
		try {
			let result: SelectedContextPacket;
			const pinned =
				semantic && (verify || download) ? packet : undefined;
			const options = pinned
				? { maxContentTokens: 256 }
				: {
						...(focus ? { focus } : {}),
						...(focus && semantic ? { semantic: true } : {}),
						...(budget === "default"
							? {}
							: { maxContentTokens: Number(budget) }),
					};
			let serial: number;
			// A second write racing an inspection or handoff requires a fresh read
			// before exposing evidence or permitting the external action.
			do {
				serial = writeSerial.current;
				result = await orpcClient.projects.contexts.assemble({
					projectId,
					organizationId,
					selections: input,
					...options,
				});
				if (request !== epoch.current) {
					return;
				}
			} while (serial !== writeSerial.current);
			if (pinned) {
				if (!confirmsInspection(result, pinned)) {
					setPacket(null);
					setError(t("sourceChanged"));
					return;
				}
				result = pinned;
			}
			if (
				result.organizationId !== organizationId ||
				result.projectId !== projectId ||
				(!!focus && semantic && !result.semanticStatus) ||
				(focus &&
					result.sources.some(
						(s) =>
							s.ref.sourceKind === "project_context" &&
							typeof s.focusMatched !== "boolean",
					)) ||
				(budget !== "default" &&
					(result.contentBudget?.limit !== Number(budget) ||
						result.contentBudget.used > Number(budget))) ||
				((verify || (download && semantic)) &&
					(!packet ||
						result.selectionHash !== packet.selectionHash ||
						result.sources.length !== selected.length ||
						result.omissions.length > 0))
			) {
				setPacket(null);
				setError(t("sourceChanged"));
				return;
			}
			setPacket(result);
			if (download) {
				triggerBlobDownload(
					new Blob([JSON.stringify(result, null, 2)], {
						type: "application/json",
					}),
					"fabric-selected-context.json",
				);
			}
			return result;
		} catch (cause) {
			if (request === epoch.current) {
				const status =
					cause && typeof cause === "object" && "status" in cause
						? Number(cause.status)
						: undefined;
				if (
					background &&
					(!status ||
						status >= 500 ||
						status === 408 ||
						status === 429)
				) {
					setError(b("verificationPending"));
					return;
				}
				setPacket(null);
				setError(t(background ? "sourceChanged" : "error"));
			}
		} finally {
			if (request === epoch.current) {
				pending.current = false;
				setBusy(false);
			}
		}
	}
	function choice(
		ref: ContextSelectionReference,
		title: string,
		kind?: string,
		stage?: ProjectSourceStage,
	) {
		const unavailable = cannotInspect(stage);
		const checked = selected.some((item) => key(item) === key(ref));
		return (
			<Label
				key={key(ref)}
				className="flex min-w-0 cursor-pointer has-disabled:cursor-not-allowed items-center gap-2.5 rounded-md p-2 motion-safe:transition-colors hover:bg-muted has-[[data-state=checked]]:bg-muted"
			>
				<Checkbox
					checked={checked}
					aria-label={title}
					aria-description={stage ? t(stage) : undefined}
					disabled={
						unavailable || (!checked && selected.length >= 12)
					}
					onCheckedChange={() => toggle(ref)}
				/>
				{settings && (
					<FileTextIcon
						aria-hidden
						className="size-4 shrink-0 text-muted-foreground"
					/>
				)}
				<span className="min-w-0 text-sm font-normal [overflow-wrap:anywhere]">
					{title}
					{(kind || stage) && (
						<span
							aria-hidden
							className="mt-0.5 block text-xs font-normal text-muted-foreground first-letter:uppercase"
						>
							{kind?.toLowerCase().replaceAll("_", " ")}
							{stage &&
								(!kind || stage !== "sourceTextReady") && (
									<span
										className={
											unavailable ||
											stage === "sourceSearchFailed"
												? "text-highlight-ink"
												: undefined
										}
									>
										{kind && " · "}
										{t(stage)}
									</span>
								)}
						</span>
					)}
				</span>
			</Label>
		);
	}
	return (
		<div className={settings ? "@container" : "border-t p-4"}>
			{!settings && (
				<p className="mb-3 max-w-prose text-sm text-muted-foreground">
					{t("description")}
				</p>
			)}
			<div
				className={
					settings
						? "grid min-w-0 @3xl:grid-cols-[17rem_minmax(0,1fr)]"
						: "space-y-4"
				}
			>
				<div
					className={
						settings
							? "min-w-0 space-y-4 border-b bg-muted/40 p-4 @3xl:border-r @3xl:border-b-0"
							: "grid gap-3 md:grid-cols-2"
					}
				>
					<fieldset className="min-w-0">
						<legend className="mb-2 w-full text-sm font-medium">
							<span className="flex items-center justify-between gap-2">
								{settings ? b("sources") : t("projectSources")}
								{onRefresh && (
									<Button
										type="button"
										size="icon"
										variant="ghost"
										className="size-7 text-muted-foreground"
										aria-label={t("refreshSources")}
										title={t("refreshSources")}
										disabled={refreshing}
										onClick={onRefresh}
									>
										<RefreshCwIcon
											aria-hidden
											className={
												refreshing
													? "size-3.5 motion-safe:animate-spin"
													: "size-3.5"
											}
										/>
									</Button>
								)}
							</span>
						</legend>
						{(settings || sources.length > 6) && (
							<div className="relative mb-2">
								<SearchIcon
									aria-hidden
									className="pointer-events-none absolute left-2.5 top-2 size-4 text-muted-foreground"
								/>
								<Input
									aria-label={b("filter")}
									placeholder={b("filter")}
									value={filter}
									onChange={(e) => setFilter(e.target.value)}
									className="h-8 rounded-lg border-border bg-card pl-8 text-sm shadow-none"
								/>
							</div>
						)}
						<div className="max-h-72 overflow-auto">
							{visible.length ? (
								visible.map((source) =>
									choice(
										{
											sourceKind: "project_context",
											sourceId: source.id,
										},
										source.title,
										source.kind,
										source.stage,
									),
								)
							) : (
								<p className="text-sm text-muted-foreground">
									{sources.length
										? b("noMatches")
										: t("empty")}
								</p>
							)}
						</div>
					</fieldset>
					<fieldset className="min-w-0 space-y-3">
						<legend
							className={
								settings
									? "sr-only"
									: "mb-2 text-sm font-medium"
							}
						>
							{t("workspaceSources")}
						</legend>
						{!browse ? (
							<Button
								variant={settings ? "ghost" : "outline"}
								className={
									settings
										? "gap-2 text-xs text-muted-foreground"
										: undefined
								}
								size="sm"
								disabled={!organizationId}
								onClick={() => setBrowse(true)}
							>
								{t("browse")}
							</Button>
						) : (
							<>
								{workspaces.isError ? (
									<p
										role="alert"
										className="text-sm text-destructive"
									>
										{t("workspaceError")}
									</p>
								) : (
									<Select
										value={workspace}
										onValueChange={(value) => {
											setWorkspace(value);
											setDocumentPage(0);
											setSearch("");
										}}
									>
										<SelectTrigger
											aria-label={t("chooseWorkspace")}
										>
											<SelectValue
												placeholder={
													workspaces.isFetching
														? t("loading")
														: t("chooseWorkspace")
												}
											/>
										</SelectTrigger>
										<SelectContent>
											{workspaces.data?.workspaces.map(
												(item) => (
													<SelectItem
														key={item.id}
														value={item.id}
													>
														{item.name}
													</SelectItem>
												),
											)}
										</SelectContent>
									</Select>
								)}
								{workspaces.data && (
									<div className="flex items-center gap-2">
										<Button
											variant="ghost"
											size="sm"
											disabled={
												workspacePage === 0 ||
												workspaces.isFetching
											}
											onClick={() =>
												setWorkspacePage((p) => p - 1)
											}
										>
											{t("previous")}
										</Button>
										<Button
											variant="ghost"
											size="sm"
											disabled={
												!workspaces.data.hasMore ||
												workspaces.isFetching
											}
											onClick={() =>
												setWorkspacePage((p) => p + 1)
											}
										>
											{t("moreWorkspaces")}
										</Button>
									</div>
								)}
								{workspace && (
									<>
										<Input
											value={search}
											aria-label={t("search")}
											placeholder={t("search")}
											onChange={(event) => {
												setSearch(event.target.value);
												setDocumentPage(0);
											}}
										/>
										{documents.isError ? (
											<p
												role="alert"
												className="text-sm text-destructive"
											>
												{t("workspaceError")}
											</p>
										) : documents.isFetching ? (
											<output className="text-sm text-muted-foreground">
												{t("loading")}
											</output>
										) : (
											<div className="max-h-64 overflow-auto">
												{documents.data?.documents.map(
													(doc) =>
														choice(
															{
																sourceKind:
																	"workspace_document",
																workspaceId:
																	workspace,
																documentId:
																	doc.id,
															},
															doc.filename,
														),
												)}
												{documents.data?.documents
													.length === 0 && (
													<p className="text-sm text-muted-foreground">
														{t("emptyDocuments")}
													</p>
												)}
											</div>
										)}
										<div className="flex gap-2">
											<Button
												variant="ghost"
												size="sm"
												disabled={
													documentPage === 0 ||
													documents.isFetching
												}
												onClick={() =>
													setDocumentPage(
														(p) => p - 1,
													)
												}
											>
												{t("previous")}
											</Button>
											<Button
												variant="ghost"
												size="sm"
												disabled={
													!documents.data?.hasMore ||
													documents.isFetching
												}
												onClick={() =>
													setDocumentPage(
														(p) => p + 1,
													)
												}
											>
												{t("moreDocuments")}
											</Button>
										</div>
									</>
								)}
							</>
						)}
					</fieldset>
					{hasProject && (
						<div className="space-y-1 text-xs text-muted-foreground">
							<label htmlFor={focusId}>{t("focus")}</label>
							<Input
								id={focusId}
								type="search"
								className="h-8 rounded-lg text-sm shadow-none"
								value={focusText}
								maxLength={256}
								placeholder={t("focusPlaceholder")}
								onChange={(event) => {
									invalidate();
									setFocusText(event.target.value);
									if (!event.target.value.trim()) {
										setSemantic(false);
									}
								}}
								onKeyDown={(event) => {
									if (
										event.key === "Enter" &&
										!event.nativeEvent.isComposing
									) {
										event.preventDefault();
										void inspect();
									}
								}}
							/>
							{focus.length === 1 && (
								<output>{t("focusMinimum")}</output>
							)}
							{focus.length >= 2 && (
								<>
									<Label
										htmlFor={`${focusId}-semantic`}
										className="flex min-h-8 cursor-pointer items-center gap-2 text-foreground"
									>
										<Checkbox
											id={`${focusId}-semantic`}
											checked={semantic}
											onCheckedChange={(value) => {
												invalidate();
												setSemantic(value === true);
											}}
										/>
										{t("semantic")}
									</Label>
									{semantic && <p>{t("semanticNotice")}</p>}
								</>
							)}
						</div>
					)}
					<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
						<span>{t("excerptBudget")}</span>
						<Select
							value={choiceBudget}
							onValueChange={(value) => {
								invalidate();
								setBudget(value);
							}}
						>
							<SelectTrigger
								aria-label={t("excerptBudget")}
								className="h-8 w-auto gap-2 rounded-lg border-border text-xs shadow-none"
							>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{initialBudget && (
									<SelectItem value="auto">
										{t("autoBudget", {
											limit: automatic.limit,
										})}
									</SelectItem>
								)}
								<SelectItem value="default">
									{t("standardBudget")}
								</SelectItem>
								{[1024, 4096, 8192, 16384].map((limit) => (
									<SelectItem
										key={limit}
										value={String(limit)}
									>
										{t("tokenLimit", { limit })}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
					{packet?.contentBudget && (
						<output className="block text-xs tabular-nums text-muted-foreground">
							{t("tokenUsage", {
								used: packet.contentBudget.used,
								limit: packet.contentBudget.limit,
							})}
							{packet.contentBudget.byteFallback &&
								` ${t("byteFallback")}`}
						</output>
					)}
					<div className="flex flex-wrap items-center gap-2">
						<span className="text-xs text-muted-foreground">
							{t("count", { count: selected.length })}
						</span>
						<Button
							variant={settings ? "ghost" : "default"}
							className={
								settings
									? "w-full rounded-lg bg-foreground text-background hover:bg-foreground/85 hover:text-background"
									: undefined
							}
							size="sm"
							disabled={
								busy ||
								automatic.loading ||
								focus.length === 1 ||
								!selected.length ||
								!organizationId
							}
							onClick={(event) => {
								if (settings) {
									inspectTrigger.current =
										event.currentTarget;
								}
								void inspect();
							}}
						>
							{busy && (
								<Loader2Icon
									className="mr-2 size-4 motion-safe:animate-spin"
									aria-hidden="true"
								/>
							)}
							{t("inspect")}
						</Button>
						{packet && (
							<Button
								variant={settings ? "ghost" : "outline"}
								className={
									settings
										? "h-auto w-full whitespace-normal rounded-lg py-2 text-xs font-normal text-muted-foreground"
										: undefined
								}
								size="sm"
								disabled={busy}
								onClick={() => void inspect(true)}
							>
								<DownloadIcon
									className="mr-2 size-4"
									aria-hidden="true"
								/>
								{t("download")}
							</Button>
						)}
					</div>
				</div>
				<div
					ref={evidence}
					tabIndex={settings ? -1 : undefined}
					className="min-w-0 rounded-lg focus-visible:ring-2 focus-visible:ring-ring"
				>
					{error && (
						<Alert variant="error">
							<AlertDescription>{error}</AlertDescription>
						</Alert>
					)}
					{packet?.semanticStatus === "unavailable" && (
						<output className="mb-2 text-xs text-muted-foreground">
							{t("semanticUnavailable")}
						</output>
					)}
					{settings && organizationId ? (
						<ContextBrief
							workspace={settings}
							busy={busy}
							packet={packet}
							verify={() => inspect(false, true)}
							projectId={projectId}
							organizationId={organizationId}
						/>
					) : (
						packet && (
							<div className="space-y-3" aria-live="polite">
								<p className="text-sm text-muted-foreground">
									{t("notice")}
								</p>
								{packet.omissions.length > 0 && (
									<p className="text-sm text-highlight-ink">
										{t("omitted", {
											count: packet.omissions.length,
										})}
									</p>
								)}
								{packet.sources.map((source) => (
									<article
										key={source.selectionIndex}
										className="space-y-2 border-t border-border pt-3"
									>
										<div className="flex flex-wrap items-center gap-2">
											<h3 className="min-w-0 break-words text-sm font-medium">
												{source.title}
											</h3>
											<Badge variant="outline">
												{source.focusMatched === false
													? t("focusMiss")
													: source.focusMatched ===
															true
														? source.semanticMatch
															? t("semanticHit")
															: t("focusHit")
														: source.truncated
															? t("excerpt")
															: t("complete")}
											</Badge>
											<span className="text-xs text-muted-foreground">
												{t("bytes", {
													count: source.byteLength,
												})}
											</span>
										</div>
										<p className="break-all text-xs text-muted-foreground">
											{t("revision")}:{" "}
											<code>{source.sourceRevision}</code>
										</p>
										<pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-sm font-sans">
											{source.content}
										</pre>
									</article>
								))}
							</div>
						)
					)}
					{packet &&
						packet.sources.length > 0 &&
						packet.sources.length === selected.length &&
						!packet.omissions.length && (
							<div
								inert={busy || !!error}
								aria-busy={busy}
								className={
									settings
										? "border-b px-4 inert:opacity-60"
										: "border-b mb-3 inert:opacity-60"
								}
							>
								<ContextSelectionReuse
									key={packet.selectionHash}
									focus={focus}
									packet={packet}
								/>
							</div>
						)}
				</div>
			</div>
		</div>
	);
}

export function ContextSelectionPanel({
	embedded,
	...props
}: Props & { embedded?: boolean }) {
	const t = useTranslations("projects.contexts.selection");
	const id = useId();
	// Mount the picker on demand. Preserve a draft across subsequent collapses.
	const [state, setState] = useState<"initial" | "open" | "closed">(
		"initial",
	);
	const open = state === "open";
	const b = useTranslations("contextBrief");
	const picker = (
		<ContextSelectionContent
			key={JSON.stringify([
				props.organizationId,
				props.projectId,
				props.workspace?.viewerId,
			])}
			{...props}
		/>
	);
	if (embedded) {
		return (
			<section
				data-context-picker=""
				aria-label={t("title")}
				className="min-w-0 rounded-xl border border-border bg-card"
			>
				{picker}
			</section>
		);
	}
	return (
		<section
			data-context-picker=""
			className="min-w-0 overflow-hidden rounded-xl border border-border bg-card"
			aria-label={t("title")}
		>
			<Button
				variant="ghost"
				className="flex h-auto w-full justify-between gap-2 rounded-none px-3 py-2 text-left aria-expanded:border-b"
				aria-expanded={open}
				aria-controls={id}
				onClick={() => setState(open ? "closed" : "open")}
			>
				{props.workspace ? b("title") : t("title")}
				<ChevronDownIcon
					className={
						open ? "size-4 shrink-0" : "size-4 shrink-0 -rotate-90"
					}
					aria-hidden="true"
				/>
			</Button>
			<div id={id} hidden={!open}>
				{(open || (state === "closed" && props.workspace)) && picker}
			</div>
		</section>
	);
}
