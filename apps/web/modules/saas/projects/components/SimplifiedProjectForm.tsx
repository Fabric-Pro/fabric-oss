"use client";

import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { Input } from "@ui/components/input";
import { Label } from "@ui/components/label";
import { Textarea } from "@ui/components/textarea";
import { FileUpIcon, Loader2Icon, MicIcon, PlugIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import {
	lazy,
	Suspense,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { useDebounceValue } from "usehooks-ts";

const ContextUploaderDialog = lazy(() =>
	import("./ContextUploaderDialog").then(({ ContextUploaderDialog }) => ({
		default: ContextUploaderDialog,
	})),
);
const UploadTranscriptDialog = lazy(() =>
	import("./meeting-sources/AddMeetingMenu").then(
		({ UploadTranscriptDialog }) => ({ default: UploadTranscriptDialog }),
	),
);
const ContextPendingItemsList = lazy(() =>
	import("./wizard/ContextPendingItemsList").then(
		({ ContextPendingItemsList }) => ({ default: ContextPendingItemsList }),
	),
);

const sources = [
	["file", "Upload files", FileUpIcon],
	["transcript", "Meeting transcript", MicIcon],
	["connectors", "Connectors", PlugIcon],
] as const;
type Source = (typeof sources)[number][0];

const EMPTY_FORM = { name: "", description: "" };
type SimplifiedFormData = typeof EMPTY_FORM;

function createDraftKey(): string {
	return crypto.randomUUID
		? crypto.randomUUID()
		: "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
				const r = (Math.random() * 16) | 0;
				const v = c === "x" ? r : (r & 0x3) | 0x8;
				return v.toString(16);
			});
}

type SimplifiedProjectFormMode = "create" | "edit";

export interface SimplifiedProjectFormProps {
	organizationId?: string;
	/**
	 * The project this form is working on: a DRAFT being resumed in `create`
	 * mode, or the project being edited in `edit` mode.
	 */
	projectId?: string;
	/**
	 * `create` activates a project — a fresh one, or a DRAFT being resumed.
	 * `edit` changes one that is already live and never touches its status.
	 */
	mode?: SimplifiedProjectFormMode;
	/** The page already titles the form (New Project's start choice). */
	hideHeading?: boolean;
}

/** Optional sources attach to the same draft that Create activates. */
export function SimplifiedProjectForm({
	organizationId: propsOrganizationId,
	projectId,
	mode = "create",
	hideHeading = false,
}: SimplifiedProjectFormProps = {}) {
	const isEditMode = mode === "edit";
	const router = useRouter();
	const queryClient = useQueryClient();
	const { organizationId: contextOrgId, basePath } = useOrganizationContext();
	const effectiveOrganizationId = propsOrganizationId || contextOrgId;
	const projectsBasePath = `${basePath}/projects`;

	const [formData, setFormData] = useState<SimplifiedFormData>(EMPTY_FORM);
	const [draftKey, setDraftKey] = useState<string>("");

	/**
	 * Set once the project has been activated. Autosave reads it before every
	 * write so a debounced save that was already in flight cannot land on a
	 * project that is no longer a DRAFT.
	 */
	const hasActivatedRef = useRef(false);
	const [hasHydrated, setHasHydrated] = useState(false);

	/**
	 * The DRAFT being resumed, if any. Submitting one goes through
	 * `projects.update`, never `projects.create({ draftKey })`: create's
	 * activation branch writes `techStack: input.techStack || []` — and the
	 * same for features, projectTypes and tags — so a title and description would
	 * blank whatever a draft abandoned in the five-step wizard had saved.
	 * `projects.update` passes those fields bare, so absent means untouched.
	 */
	const [resumedDraftId, setResumedDraftId] = useState<string | null>(null);

	// A fresh project autosaves under a key this form generates. A resumed
	// DRAFT reuses the key already stored on the row, so continuing one and
	// closing the tab again updates that draft instead of writing a second.
	useEffect(() => {
		if (!projectId && !isEditMode) {
			setDraftKey((prev) => prev || createDraftKey());
		}
	}, [projectId, isEditMode]);

	// This form seeds its fields once. A cached project may predate a
	// successful save, so wait for a fresh read before accepting edits.
	const {
		data: existingProjectData,
		isFetchedAfterMount,
		isError,
		refetch,
		isFetching,
	} = useQuery({
		...orpc.projects.get.queryOptions({
			input: {
				id: projectId ?? "",
				organizationId: effectiveOrganizationId ?? null,
			},
		}),
		enabled: !!projectId,
		refetchOnMount: "always",
	});

	useEffect(() => {
		const project = existingProjectData?.project;
		if (!isFetchedAfterMount || isError || !project || hasHydrated) {
			return;
		}
		setHasHydrated(true);

		setFormData({
			name: project.name ?? "",
			description: project.description ?? "",
		});

		if (isEditMode) {
			// An already-live project. Nothing about a draft applies: no
			// draftKey, no autosave, and its status is never written.
			return;
		}

		if (project.status === "DRAFT") {
			setResumedDraftId(project.id);
			// A DRAFT written by the v1 API or the agent tool carries no
			// draftKey. Leaving the key empty disables autosave for it rather
			// than minting one, which would upsert a SECOND draft alongside the
			// row being resumed. Nothing is lost: the row already exists, and
			// submitting goes through `projects.update` either way.
			if (project.draftKey) {
				setDraftKey(project.draftKey);
			}
		}
	}, [
		existingProjectData,
		isEditMode,
		isFetchedAfterMount,
		isError,
		hasHydrated,
	]);

	// Mirrors the uniqueness rules creation itself applies, so the message
	// cannot disagree with the failure.
	const [debouncedName] = useDebounceValue(formData.name, 500);
	const trimmedDebouncedName = debouncedName.trim();
	const { data: nameCheckData } = useQuery({
		...orpc.projects.checkName.queryOptions({
			input: {
				name: trimmedDebouncedName,
				organizationId: effectiveOrganizationId ?? null,
			},
		}),
		enabled:
			!resumedDraftId && !isEditMode && trimmedDebouncedName.length >= 1,
	});
	// Skipped when working on a project that already exists — the endpoint has
	// no notion of "except this one", so an unchanged name would report itself
	// as taken and block the save.
	const isDuplicateName =
		!resumedDraftId &&
		!isEditMode &&
		trimmedDebouncedName.length >= 1 &&
		trimmedDebouncedName === formData.name.trim() &&
		nameCheckData?.available === false;

	const canSubmit = !!formData.name.trim() && !isDuplicateName;
	const [source, setSource] = useState<Source | null>(null);
	const [savedId, setSavedId] = useState<string | null>(null);
	const [showSources, setShowSources] = useState(false);
	const sourceProjectId = resumedDraftId ?? savedId;
	const sourceTrigger = useRef<HTMLButtonElement | null>(null);
	const onSourceOpenChange = (open: boolean) => {
		if (!open) {
			setSource(null);
			requestAnimationFrame(() => sourceTrigger.current?.focus());
		}
	};

	const lastDraft = useRef<SimplifiedFormData | null>(null);
	const edited = useRef(false);
	const updateFormData = (patch: Partial<SimplifiedFormData>) => {
		edited.current = true;
		setFormData((prev) => ({ ...prev, ...patch }));
	};

	const saveDraftMutation = useMutation(
		orpc.projects.saveDraft.mutationOptions({
			onError: () => {
				if (!sourceProjectId) {
					setSource(null);
				}
			},
			onSuccess: ({ project }) => {
				setSavedId(project.id);
				queryClient.invalidateQueries({
					queryKey: orpc.projects.listDrafts.queryOptions({
						input: {
							organizationId: effectiveOrganizationId ?? null,
						},
					}).queryKey,
				});
			},
		}),
	);

	const saveDraftToServer = useCallback(
		(data: SimplifiedFormData) => {
			// Deliberately NOT skipped while a previous save is in flight. The
			// debounce fires only when the form data changes, so a save dropped
			// for being concurrent would never be retried, and an edit made
			// while the last one was still going would be lost the moment the
			// user closed the tab. `upsertDraftProjectByKey` is idempotent by
			// draftKey and carries an explicit P2002 race branch, so overlapping
			// saves are a case the server already handles.
			if (
				isEditMode ||
				!edited.current ||
				hasActivatedRef.current ||
				!draftKey ||
				!data.name.trim()
			) {
				return;
			}
			lastDraft.current = data;
			saveDraftMutation.mutate({
				draftKey,
				name: data.name.trim(),
				organizationId: effectiveOrganizationId ?? null,
				description: data.description,
				currentStep: 1,
			});
		},
		[
			draftKey,
			effectiveOrganizationId,
			isEditMode,
			saveDraftMutation.mutate,
		],
	);

	const goToProject = (id: string) => {
		hasActivatedRef.current = true;
		// All filters (including the status counts) can be stale on return.
		void queryClient.invalidateQueries({
			queryKey: orpc.projects.list.key({
				input: { organizationId: effectiveOrganizationId ?? null },
			}),
		});
		if (effectiveOrganizationId) {
			void queryClient.invalidateQueries({
				queryKey: orpc.reports.organizationProjects.key({
					input: { organizationId: effectiveOrganizationId },
				}),
			});
		}
		// Mark the shared overview and edit query stale without refetching
		// the form we are about to leave.
		if (projectId) {
			void queryClient.invalidateQueries({
				queryKey: orpc.projects.get.key({
					input: {
						id,
						organizationId: effectiveOrganizationId ?? null,
					},
				}),
				refetchType: "none",
			});
		}
		if (isEditMode) {
			toast.success("Project updated");
			router.push(`${projectsBasePath}/${id}`);
			return;
		}
		queryClient.invalidateQueries({
			queryKey: orpc.projects.listDrafts.queryOptions({
				input: { organizationId: effectiveOrganizationId ?? null },
			}).queryKey,
		});
		// After returning from a connector the draft already owns its sources.
		// Reuse the list the user saw rather than fetching again on activation.
		const openContext =
			showSources ||
			(resumedDraftId &&
				queryClient.getQueryData(
					orpc.projects.contexts.list.queryOptions({
						input: {
							projectId: resumedDraftId,
							organizationId: effectiveOrganizationId ?? null,
						},
					}).queryKey,
				)?.contexts.length);
		toast.success("Project created successfully");
		router.push(
			`${projectsBasePath}/${id}${openContext ? "?tab=context" : ""}`,
		);
	};

	const onSubmitError = (error: unknown) => {
		hasActivatedRef.current = false;
		toast.error(
			error instanceof Error
				? error.message
				: isEditMode
					? "Could not update the project"
					: "Could not create the project",
		);
	};
	const createMutation = useMutation(
		orpc.projects.create.mutationOptions({
			onSuccess: (data) => goToProject(data.project.id),
			onError: onSubmitError,
		}),
	);
	const updateMutation = useMutation(
		orpc.projects.update.mutationOptions({
			onSuccess: (data) => goToProject(data.project.id),
			onError: onSubmitError,
		}),
	);

	const isSubmitting =
		createMutation.isPending ||
		updateMutation.isPending ||
		createMutation.isSuccess ||
		updateMutation.isSuccess;

	// A debounce that fires during activation must be replayed on failure.
	// Only save the latest edit, never a previous value from draft hydration.
	const [debouncedFormData] = useDebounceValue(formData, 500);
	useEffect(() => {
		if (
			!isSubmitting &&
			debouncedFormData === formData &&
			lastDraft.current !== formData
		) {
			saveDraftToServer(formData);
		}
	}, [isSubmitting, debouncedFormData, formData, saveDraftToServer]);
	const handleSubmit = (event: React.FormEvent) => {
		event.preventDefault();
		if (source || isSubmitting || hasActivatedRef.current) {
			return;
		}

		if (!formData.name.trim()) {
			toast.error("Please enter a project name");
			return;
		}
		if (isDuplicateName) {
			toast.error("A project with this name already exists");
			return;
		}
		// Stop the debounced autosave before either write, so a trailing
		// `saveDraft` cannot land on the project once it is no longer a DRAFT.
		hasActivatedRef.current = true;

		// Keep legacy planning fields intact. Only resuming a draft changes status.
		if (isEditMode && projectId) {
			updateMutation.mutate({
				id: projectId,
				organizationId: effectiveOrganizationId ?? null,
				name: formData.name.trim(),
				description: formData.description,
			});
			return;
		}

		if (resumedDraftId) {
			updateMutation.mutate({
				id: resumedDraftId,
				organizationId: effectiveOrganizationId ?? null,
				name: formData.name.trim(),
				description: formData.description,
				status: "ACTIVE",
			});
			return;
		}

		createMutation.mutate({
			name: formData.name.trim(),
			description: formData.description,
			organizationId: effectiveOrganizationId ?? null,
			// Activates the draft this form has been autosaving instead of
			// leaving it behind as a second row.
			draftKey: draftKey || undefined,
		});
	};

	if (
		projectId &&
		!hasHydrated &&
		(isError || (isFetchedAfterMount && !existingProjectData?.project))
	) {
		return (
			<div
				role="alert"
				className="flex flex-wrap items-center justify-center gap-3 py-16 text-sm"
			>
				Couldn’t load this project.
				<Button
					type="button"
					size="sm"
					variant="outline"
					disabled={isFetching}
					onClick={() => void refetch()}
				>
					Try again
				</Button>
			</div>
		);
	}

	if (projectId && !hasHydrated) {
		return (
			<div
				className="flex items-center justify-center py-16"
				data-testid="simplified-creation-loading"
			>
				<Loader2Icon className="size-5 animate-spin text-muted-foreground" />
			</div>
		);
	}

	return (
		<div className="mx-auto w-full max-w-2xl">
			{!hideHeading && (
				<div className="mb-8">
					<h1 className="font-semibold text-xl leading-tight">
						{isEditMode
							? "Edit project"
							: resumedDraftId
								? "Continue your project"
								: "New project"}
					</h1>
					<p className="mt-2 text-muted-foreground text-sm">
						{isEditMode
							? "Update your project name or description."
							: "Start with a name and add context when you’re ready."}
					</p>
				</div>
			)}

			<form
				onSubmit={handleSubmit}
				className="space-y-4 rounded-lg border border-border bg-card p-4 sm:p-6"
				data-testid="simplified-project-creation-form"
			>
				<div className="space-y-2">
					<Label htmlFor="project-name">Project title</Label>
					<Input
						id="project-name"
						maxLength={255}
						disabled={isSubmitting}
						value={formData.name}
						onChange={(e) =>
							updateFormData({ name: e.target.value })
						}
						placeholder="e.g. Customer portal"
						aria-required="true"
						aria-invalid={isDuplicateName || undefined}
						aria-describedby={
							isDuplicateName ? "project-name-error" : undefined
						}
						data-testid="simplified-project-name"
					/>
					{isDuplicateName && (
						<p
							id="project-name-error"
							className="text-destructive text-xs"
						>
							A project with this name already exists
						</p>
					)}
				</div>

				<div className="space-y-2">
					<Label htmlFor="project-description">
						Description (optional)
					</Label>
					<Textarea
						id="project-description"
						disabled={isSubmitting}
						value={formData.description}
						onChange={(e) =>
							updateFormData({ description: e.target.value })
						}
						rows={3}
						maxLength={5000}
						placeholder="What are you working on, and who is it for?"
						data-testid="simplified-project-description"
					/>
				</div>
				{!isEditMode && (
					<fieldset className="min-w-0 space-y-2">
						<legend className="font-medium text-sm">
							Project context (optional)
						</legend>
						<div className="flex flex-wrap gap-2">
							{sources.map(([kind, label, Icon]) => (
								<Button
									key={kind}
									type="button"
									variant="outline"
									size="sm"
									disabled={
										!canSubmit ||
										isSubmitting ||
										source !== null ||
										!(sourceProjectId || draftKey)
									}
									aria-describedby="project-context-help"
									onClick={(event) => {
										sourceTrigger.current =
											event.currentTarget;
										setSource(kind);
										setShowSources(true);
										if (
											!sourceProjectId &&
											(!saveDraftMutation.isPending ||
												lastDraft.current !== formData)
										) {
											saveDraftToServer(formData);
										}
									}}
								>
									<Icon
										aria-hidden="true"
										className="size-4"
									/>
									{label}
								</Button>
							))}
						</div>
						<p
							className="text-xs text-muted-foreground"
							id="project-context-help"
						>
							{formData.name.trim()
								? "Sources are saved with your draft. You can add more later."
								: "Enter a project title to add sources."}
						</p>
						{source && !sourceProjectId && (
							<output className="text-xs text-muted-foreground">
								Preparing your draft…
							</output>
						)}
						{sourceProjectId && (showSources || resumedDraftId) && (
							<Suspense fallback={null}>
								<ContextPendingItemsList
									projectId={sourceProjectId}
									organizationId={
										effectiveOrganizationId ?? null
									}
								/>
							</Suspense>
						)}
					</fieldset>
				)}
				<div className="flex flex-wrap items-center justify-end gap-3 border-t pt-4">
					{!isEditMode &&
						draftKey &&
						!isSubmitting &&
						formData === debouncedFormData &&
						!!formData.name.trim() && (
							<output className="mr-auto text-xs text-muted-foreground">
								{saveDraftMutation.isPending ? (
									"Saving draft…"
								) : saveDraftMutation.isError ? (
									<span className="text-destructive">
										Draft not saved.{" "}
										<button
											className="underline"
											type="button"
											onClick={() =>
												saveDraftToServer(formData)
											}
										>
											Retry
										</button>
									</span>
								) : saveDraftMutation.isSuccess ? (
									"Draft saved"
								) : null}
							</output>
						)}
					<Button
						type="button"
						variant="ghost"
						onClick={() =>
							router.push(
								isEditMode && projectId
									? `${projectsBasePath}/${projectId}`
									: projectsBasePath,
							)
						}
						disabled={isSubmitting}
					>
						Cancel
					</Button>
					<Button
						type="submit"
						disabled={!canSubmit || isSubmitting || source !== null}
						data-testid="simplified-create-project"
					>
						{isSubmitting && (
							<Loader2Icon className="mr-2 size-4 animate-spin" />
						)}
						{isEditMode ? "Save changes" : "Create project"}
					</Button>
				</div>
			</form>
			{source && sourceProjectId && (
				<Suspense
					fallback={
						<output className="text-sm text-muted-foreground">
							Opening sources…
						</output>
					}
				>
					{source === "transcript" ? (
						<UploadTranscriptDialog
							projectId={sourceProjectId}
							organizationId={effectiveOrganizationId ?? null}
							open
							onOpenChange={onSourceOpenChange}
						/>
					) : (
						<ContextUploaderDialog
							projectId={sourceProjectId}
							open
							initialSource={source}
							surface="wizard"
							onOpenChange={onSourceOpenChange}
						/>
					)}
				</Suspense>
			)}
		</div>
	);
}
