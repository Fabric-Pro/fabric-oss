"use client";

import { SessionContext } from "@saas/auth/lib/session-context";
import { useFeatureFlag } from "@saas/shared/components/FeatureFlagProvider";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@ui/components/dialog";
import { Input } from "@ui/components/input";
import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { useDebounceValue } from "usehooks-ts";
import { z } from "zod";
import { ChatInput } from "./shared/ChatInput";

const route = "/api/agents/fabric-ai/cross-project-context";
const maxPromptLength = 8000;
const projectSchema = z.object({ id: z.string(), name: z.string() });
type Project = z.infer<typeof projectSchema>;

const projectPage = z.object({
	projects: z.array(projectSchema),
	maxProjects: z.number().int().min(2),
	nextOffset: z.number().int().nonnegative().nullable(),
});

const draftResponse = z.object({
	text: z.string(),
	sources: z.array(
		z.object({
			projectId: z.string(),
			projectName: z.string(),
			status: z.enum(["available", "empty", "unavailable"]),
		}),
	),
});

type DraftState =
	| { status: "idle" | "pending" }
	| { status: "error"; message: string; needsSelection?: boolean }
	| { status: "success"; data: z.infer<typeof draftResponse> };

interface DraftSessionState {
	scope: string;
	projects: Project[];
	draft: DraftState;
}

function emptySession(scope: string): DraftSessionState {
	return { scope, projects: [], draft: { status: "idle" } };
}

// A proxy or missing route can also return 404. Only a structured
// refusal means the organization is no longer enrolled.
async function isDisabledResponse(response: Response) {
	const refusal: unknown = await response.json().catch(() => null);
	return z.object({ code: z.literal("FEATURE_DISABLED") }).safeParse(refusal)
		.success;
}

async function fetchProjectPage(
	organizationId: string,
	search: string,
	offset: number,
	signal: AbortSignal,
) {
	// Skip the network if the picker unmounted during this render cycle.
	await Promise.resolve();
	signal.throwIfAborted();
	const params = new URLSearchParams({
		organizationId,
		search,
		offset: String(offset),
	});
	const response = await fetch(`${route}?${params}`, { signal });
	if (response.status === 404 && (await isDisabledResponse(response))) {
		return null;
	}
	if (!response.ok) {
		throw new Error("Could not load projects.");
	}
	return projectPage.parse(await response.json());
}

// The host view owns this state. Neither the normal chat history nor editor
// state receives the draft or the retrieved project text.
export function useCrossProjectDraftSession(
	organizationId: string | null,
	sessionKey: string,
) {
	const userId = useContext(SessionContext)?.user?.id;
	const queryClient = useQueryClient();
	const scope = JSON.stringify([userId, organizationId, sessionKey]);
	const activeScope = useRef(scope);
	activeScope.current = scope;
	const [state, setState] = useState(() => emptySession(scope));
	const request = useRef<{
		scope: string;
		controller: AbortController;
	} | null>(null);
	const current = state.scope === scope ? state : emptySession(scope);
	const { draft, projects } = current;
	const [unavailableScope, setUnavailableScope] = useState<string | null>(
		null,
	);
	const unavailable = unavailableScope === scope;
	const markUnavailable = useCallback(() => {
		if (activeScope.current !== scope) {
			return;
		}
		setUnavailableScope(scope);
		// Keep an existing read-only session locked until the user explicitly
		// clears it. Never pass a pending prompt into ordinary chat.
		setState((previous) =>
			previous.scope === scope && previous.projects.length
				? {
						scope,
						projects: [],
						draft: {
							status: "error",
							needsSelection: true,
							message:
								"Multiple project sources are no longer available for this team. Clear project context to continue.",
						},
					}
				: previous,
		);
	}, [scope]);

	useEffect(() => {
		setState((previous) =>
			previous.scope === scope ? previous : emptySession(scope),
		);
		return () => {
			if (request.current?.scope === scope) {
				request.current.controller.abort();
				request.current = null;
			}
		};
	}, [scope]);

	function abort() {
		if (request.current?.scope === scope) {
			request.current.controller.abort();
			request.current = null;
			return true;
		}
		return false;
	}

	function stop() {
		if (abort()) {
			setState({ ...current, draft: { status: "idle" } });
		}
	}

	function select(projects: Project[]) {
		if (activeScope.current !== scope) {
			return;
		}
		abort();
		setState({ scope, projects, draft: { status: "idle" } });
	}

	function send(text: string): boolean {
		const prompt = text.trim();
		if (
			activeScope.current !== scope ||
			!userId ||
			!organizationId ||
			unavailable ||
			projects.length < 2 ||
			!prompt ||
			prompt.length > maxPromptLength ||
			request.current?.scope === scope
		) {
			return false;
		}

		const controller = new AbortController();
		request.current?.controller.abort();
		request.current = { scope, controller };
		const isCurrent = () =>
			activeScope.current === scope &&
			request.current?.controller === controller &&
			!controller.signal.aborted;
		setState({ ...current, draft: { status: "pending" } });
		void (async () => {
			try {
				const response = await fetch(route, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						organizationId,
						projectIds: projects.map(({ id }) => id),
						prompt,
					}),
					signal: controller.signal,
				});
				if (!isCurrent()) {
					return;
				}
				if (
					response.status === 404 &&
					(await isDisabledResponse(response))
				) {
					if (isCurrent()) {
						markUnavailable();
					}
					return;
				}
				if (!isCurrent()) {
					return;
				}
				if (response.status === 403 || response.status === 404) {
					void queryClient.invalidateQueries({
						queryKey: [
							"cross-project-context-picker",
							userId,
							organizationId,
						],
					});
					setState({
						scope,
						projects: [],
						draft: {
							status: "error",
							message:
								"Project context is no longer available. Select your projects again.",
							needsSelection: true,
						},
					});
					return;
				}
				if (response.status === 429) {
					setState({
						...current,
						draft: {
							status: "error",
							message:
								"The draft limit was reached. Try again later.",
						},
					});
					return;
				}
				if (!response.ok) {
					throw new Error("Draft request failed.");
				}
				const data = draftResponse.parse(await response.json());
				if (isCurrent()) {
					setState({
						...current,
						draft: { status: "success", data },
					});
				}
			} catch {
				if (isCurrent()) {
					setState({
						...current,
						draft: {
							status: "error",
							message: "Could not generate a draft. Try again.",
						},
					});
				}
			} finally {
				if (request.current?.controller === controller) {
					request.current = null;
				}
			}
		})();
		return true;
	}

	return {
		scope,
		userId,
		organizationId,
		projects,
		draft,
		unavailable,
		markUnavailable,
		active:
			projects.length >= 2 ||
			(draft.status === "error" && draft.needsSelection === true),
		select,
		send,
		stop,
	};
}

type DraftSession = ReturnType<typeof useCrossProjectDraftSession>;

interface AttachmentPickerProps {
	session: DraftSession;
	disabled?: boolean;
	onUseSingleProject?: (projectId: string) => Promise<void>;
}

export function CrossProjectAttachmentPicker({
	session,
	disabled,
	onUseSingleProject,
}: AttachmentPickerProps) {
	const { organizationId, userId, scope } = session;
	const pickerScope =
		session.draft.status === "error" && session.draft.needsSelection
			? `${scope}:reselect`
			: scope;
	const [openScope, setOpenScope] = useState<string | null>(null);
	useEffect(() => setOpenScope(null), [pickerScope]);
	const enabled = useFeatureFlag("CROSS_PROJECT_AI_CONTEXT");
	const { unavailable } = session;

	if (
		!enabled ||
		!userId ||
		!organizationId ||
		(unavailable && openScope !== pickerScope)
	) {
		return null;
	}
	return (
		<Dialog
			open={openScope === pickerScope}
			onOpenChange={(open) => setOpenScope(open ? pickerScope : null)}
		>
			<DialogTrigger asChild>
				<Button
					size="sm"
					variant="outline"
					type="button"
					disabled={disabled}
				>
					{session.active
						? "Edit project context"
						: "Attach multiple projects"}
				</Button>
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Project context</DialogTitle>
					<DialogDescription>
						{unavailable
							? "Multiple project sources are no longer available for this team."
							: "Choose projects to use as sources for a read-only draft."}
					</DialogDescription>
				</DialogHeader>
				{unavailable ? (
					<DialogClose asChild>
						<Button
							type="button"
							size="sm"
							onClick={() => session.select([])}
						>
							{session.active
								? "Clear project context"
								: "Back to chat"}
						</Button>
					</DialogClose>
				) : (
					openScope === pickerScope && (
						<ProjectPicker
							onUnavailable={session.markUnavailable}
							organizationId={organizationId}
							userId={userId}
							initialProjects={session.projects}
							disabled={disabled}
							onConfirm={async (projects) => {
								if (
									projects.length === 1 &&
									onUseSingleProject
								) {
									await onUseSingleProject(projects[0].id);
								}
								session.select(
									projects.length >= 2 ? projects : [],
								);
								setOpenScope((current) =>
									current === pickerScope ? null : current,
								);
							}}
							canUseSingleProject={
								session.active && Boolean(onUseSingleProject)
							}
						/>
					)
				)}
			</DialogContent>
		</Dialog>
	);
}

function ProjectPicker({
	onUnavailable,
	organizationId,
	userId,
	initialProjects,
	disabled,
	onConfirm,
	canUseSingleProject,
}: {
	organizationId: string;
	userId: string;
	initialProjects: Project[];
	disabled?: boolean;
	onConfirm: (projects: Project[]) => Promise<void>;
	onUnavailable: () => void;
	canUseSingleProject: boolean;
}) {
	const searchId = useId();
	const [search, setSearch] = useState("");
	const [debouncedSearch] = useDebounceValue(search.trim(), 250);
	const [selected, setSelected] = useState(initialProjects);
	const [saving, setSaving] = useState(false);
	const projects = useInfiniteQuery({
		queryKey: [
			"cross-project-context-picker",
			userId,
			organizationId,
			debouncedSearch,
		],
		queryFn: ({ pageParam, signal }) =>
			fetchProjectPage(
				organizationId,
				debouncedSearch,
				pageParam,
				signal,
			),
		initialPageParam: 0,
		getNextPageParam: (page) => page?.nextOffset ?? undefined,
		gcTime: 0,
		retry: false,
	});
	const pages = projects.data?.pages;
	const unavailable = pages?.includes(null);
	useEffect(() => {
		if (unavailable) {
			onUnavailable();
		}
	}, [onUnavailable, unavailable]);
	const maxProjects = pages?.[0]?.maxProjects;
	const available = pages?.flatMap((page) => page?.projects ?? []) ?? [];
	const canConfirm =
		!!maxProjects &&
		(!projects.isError || projects.isFetchNextPageError) &&
		((selected.length >= 2 && selected.length <= maxProjects) ||
			(canUseSingleProject && selected.length === 1));
	async function confirm() {
		setSaving(true);
		try {
			await onConfirm(selected);
		} catch {
			toast.error("Could not change the project attachment. Try again.");
		} finally {
			setSaving(false);
		}
	}

	if (unavailable) {
		return null;
	}
	return (
		<form
			className="space-y-4"
			onSubmit={(event) => {
				event.preventDefault();
				if (canConfirm && !disabled && !saving) {
					void confirm();
				}
			}}
		>
			<fieldset disabled={disabled || saving} className="space-y-2">
				<legend className="text-sm font-medium">
					Selected projects ({selected.length}
					{maxProjects ? `/${maxProjects}` : ""})
				</legend>
				{selected.length > 0 && (
					<ul
						className="flex flex-wrap gap-2"
						aria-label="Selected projects"
					>
						{selected.map((item) => (
							<li key={item.id}>
								<Button
									type="button"
									variant="secondary"
									size="sm"
									aria-label={`Remove ${item.name}`}
									onClick={() =>
										setSelected((current) =>
											current.filter(
												({ id }) => id !== item.id,
											),
										)
									}
								>
									{item.name} ×
								</Button>
							</li>
						))}
					</ul>
				)}
				<label htmlFor={searchId} className="sr-only">
					Search projects
				</label>
				<Input
					id={searchId}
					type="search"
					value={search}
					maxLength={100}
					placeholder="Search projects"
					onChange={(event) => setSearch(event.target.value)}
				/>
				<div className="max-h-40 space-y-2 overflow-y-auto">
					{available.map((item) => {
						const checked = selected.some(
							({ id }) => id === item.id,
						);
						return (
							<label
								key={item.id}
								className="flex items-center gap-2 text-sm"
							>
								<input
									type="checkbox"
									className="size-4 accent-primary"
									checked={checked}
									disabled={
										!checked &&
										selected.length >= (maxProjects ?? 0)
									}
									onChange={() =>
										setSelected((current) =>
											checked
												? current.filter(
														({ id }) =>
															id !== item.id,
													)
												: [...current, item],
										)
									}
								/>
								{item.name}
							</label>
						);
					})}
				</div>
				{projects.isPending && <output>Loading projects…</output>}
				{projects.isError && !projects.isFetchNextPageError && (
					<>
						<p role="alert">Could not load projects.</p>
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={projects.isFetching}
							onClick={() => void projects.refetch()}
						>
							Try again
						</Button>
					</>
				)}
				{projects.isFetchNextPageError && (
					<p role="alert">Could not load more projects. Try again.</p>
				)}
				{projects.isSuccess && available.length === 0 && (
					<p className="text-sm text-muted-foreground">
						No matching projects.
					</p>
				)}
				{projects.hasNextPage && (
					<Button
						type="button"
						size="sm"
						variant="ghost"
						disabled={projects.isFetchingNextPage}
						onClick={() => void projects.fetchNextPage()}
					>
						More projects
					</Button>
				)}
			</fieldset>

			<Button type="submit" disabled={!canConfirm || disabled || saving}>
				Apply project selection
			</Button>
		</form>
	);
}

const sourceLabels = {
	available: "Context included",
	empty: "No matching context",
	unavailable: "Some context was unavailable",
};

export function CrossProjectDraftResult({
	session,
}: {
	session: DraftSession;
}) {
	const { draft, projects } = session;
	return (
		<section
			aria-label="Cross-project draft"
			className="space-y-2 px-4 py-3"
		>
			<p className="text-sm font-medium">Read-only project context</p>
			<ul
				className="text-sm text-muted-foreground"
				aria-label="Attached projects"
			>
				{projects.map(({ id, name }) => (
					<li key={id}>{name}</li>
				))}
			</ul>
			<Button
				type="button"
				variant="ghost"
				size="sm"
				onClick={() => session.select([])}
			>
				Clear multi-project context
			</Button>
			{draft.status === "pending" && <output>Generating draft…</output>}
			{draft.status === "error" && <p role="alert">{draft.message}</p>}
			{draft.status === "success" && (
				<>
					<output className="sr-only">Draft ready</output>
					<ul aria-label="Project source status" className="text-sm">
						{draft.data.sources.map(
							({ projectId, projectName, status }) => (
								<li key={projectId}>
									{projectName} · {sourceLabels[status]}
								</li>
							),
						)}
					</ul>
					<p className="whitespace-pre-wrap rounded-md border p-3 text-sm">
						{draft.data.text}
					</p>
					{draft.data.text && (
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={async () => {
								try {
									await navigator.clipboard.writeText(
										draft.data.text,
									);
									toast.success("Draft copied");
								} catch {
									toast.error("Could not copy the draft.");
								}
							}}
						>
							Copy draft
						</Button>
					)}
				</>
			)}
		</section>
	);
}

export function CrossProjectDraftInput({ session }: { session: DraftSession }) {
	const [prompt, setPrompt] = useState("");
	return (
		<ChatInput
			showAttachButton={false}
			value={prompt}
			onChange={(value) => setPrompt(value.slice(0, maxPromptLength))}
			onSend={() => {
				if (session.send(prompt)) {
					setPrompt("");
				}
			}}
			onStop={session.stop}
			isLoading={session.draft.status === "pending"}
			disabled={session.projects.length < 2}
			placeholder="Ask for a draft from the attached projects"
		/>
	);
}

export const CrossProjectSidebarContext = createContext<DraftSession | null>(
	null,
);

export function CrossProjectSidebarInput() {
	const session = useContext(CrossProjectSidebarContext);
	return session ? (
		<div className="shrink-0 px-4 pb-3">
			<CrossProjectDraftInput key={session.scope} session={session} />
		</div>
	) : null;
}

export function CrossProjectSidebarMessages() {
	const session = useContext(CrossProjectSidebarContext);
	return session ? (
		<div className="copilotKitMessages min-h-0">
			<CrossProjectDraftResult session={session} />
		</div>
	) : null;
}
