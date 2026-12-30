"use client";

import { GENERATION_DEPENDENCY_CATEGORIES } from "@repo/database/src/generation-dependency-categories";
import {
	isDeprecatedDocumentType,
	type ProjectDocumentTypeName,
} from "@repo/utils/document-type-catalog";
import { isGlossyEligible } from "@repo/utils/glossy/eligibility";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { useFeatureFlag } from "@saas/shared/components/FeatureFlagProvider";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@ui/components/badge";
import { Button } from "@ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@ui/components/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@ui/components/dropdown-menu";
import { Skeleton } from "@ui/components/skeleton";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@ui/components/tooltip";
import { cn } from "@ui/lib";
import { formatDistanceToNow } from "date-fns";
import type { LucideIcon } from "lucide-react";
import {
	AlertTriangleIcon,
	CheckCheckIcon,
	CheckCircleIcon,
	ClipboardListIcon,
	ClockIcon,
	CodeIcon,
	EyeIcon,
	FileTextIcon,
	LayoutIcon,
	ListChecksIcon,
	Loader2Icon,
	MoreHorizontalIcon,
	PlusIcon,
	RefreshCwIcon,
	SwatchBookIcon,
	Trash2Icon,
	UsersIcon,
	WrenchIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
	needsLegacyGlossyEdition,
	useLegacyGlossyEditions,
} from "../hooks/use-legacy-glossy-edition";
import {
	getDocumentsPollInterval,
	getDocumentsVersionStepPollInterval,
	isDocumentGenerationRunning,
	shorterPollInterval,
	type VersionStepWatch,
} from "../lib/document-pipeline";
import { describeDocumentWriteRefusal } from "../lib/document-write-refusal";
import {
	consumeLocationSearchParam,
	consumePendingReadinessAction,
	isCreatableDocumentType,
	PROJECT_READINESS_ACTION_EVENT,
	type ProjectReadinessActionEventDetail,
} from "../lib/readiness-actions";
import { buildGlossyEditionRoute } from "../lib/stories/routes";
import { CreateDocumentDialog } from "./CreateDocumentDialog";
import { DocumentDownloadDropdown } from "./DocumentDownloadDropdown";
import { DocumentTitleInlineEdit } from "./DocumentTitleInlineEdit";
import { DeprecatedDocumentTypeBadge } from "./FeaturesDeprecationNotice";
import { ProjectSectionHero } from "./ProjectSectionHero";
import {
	describeGenerationRefusal,
	isRegenerateToastWarning,
	readSameRequest,
	resolveRegenerateToastKey,
} from "./proposal-artifact/generation-feedback";
import {
	useWebResearchAvailability,
	webResearchToSend,
} from "./web-research/use-web-research-availability";
import { WebResearchOption } from "./web-research/WebResearchOption";

export { resolveRegenerateToastKey };

/**
 * How old the list's answer may be when its tab comes back before the list
 * asks again (Fizzy #2946): the widest the list's own polling gets. A tab in
 * the background is not polled, so a run that started and ended meanwhile was
 * never seen under way, and the card kept its version number for minutes.
 */
const DOCUMENTS_FOCUS_REFRESH_MS = 30_000;

type Props = {
	projectId: string;
	enableDelete?: boolean;
	canEdit?: boolean;
	onDeletedAll?: () => void;
	onDeleted?: (id: string) => void;
};

const documentIcons: Record<string, LucideIcon> = {
	GENERAL: FileTextIcon,
	PRD: ClipboardListIcon,
	PROPOSAL: LayoutIcon,
	ARCHITECTURE: CodeIcon,
	TECHNICAL_SPEC: WrenchIcon,
	USER_STORY: UsersIcon,
	API_SPEC: CodeIcon,
	BUSINESS_CASE: ClipboardListIcon,
	DESIGN_SYSTEM: SwatchBookIcon,
	TEST_PLAN: WrenchIcon,
	TEST_REPORT: WrenchIcon,
	TRACEABILITY_MATRIX: WrenchIcon,
	QA_STRATEGY: WrenchIcon,
	SRS: ListChecksIcon,
	INTEGRATION_CONTRACT: ClipboardListIcon,
};

const statusConfig: Record<
	string,
	{ label: string; className: string; dotClassName: string }
> = {
	DRAFT: {
		label: "Draft",
		className: "border-border/70 bg-muted/60 text-muted-foreground",
		dotClassName: "bg-muted-foreground/70",
	},
	/**
	 * A real entry, not an inference. The queued pill used to be derived from
	 * `GENERATING` with zero progress, which meant the genuine QUEUED status
	 * missed this map entirely — and the `?? DRAFT` fallback below would have
	 * rendered a document that is actively waiting as an untouched draft.
	 */
	QUEUED: {
		label: "Queued",
		className:
			"border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-400",
		dotClassName: "bg-amber-500 dark:bg-amber-400",
	},
	GENERATING: {
		label: "Generating",
		className:
			"border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
		dotClassName: "bg-sky-500 dark:bg-sky-400",
	},
	IN_PROGRESS: {
		label: "In Progress",
		className:
			"border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300",
		dotClassName: "bg-amber-500 dark:bg-amber-400",
	},
	REVIEW: {
		label: "Review",
		className:
			"border-violet-500/30 bg-violet-500/10 text-violet-600 dark:text-violet-300",
		dotClassName: "bg-violet-500 dark:bg-violet-400",
	},
	COMPLETE: {
		label: "Complete",
		className:
			"border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
		dotClassName: "bg-emerald-500 dark:bg-emerald-400",
	},
	FAILED: {
		label: "Failed",
		className: "border-destructive/20 bg-destructive/10 text-destructive",
		dotClassName: "bg-destructive",
	},
};

const documentTypeLabels: Record<string, string> = {
	PRD: "PRD",
	PROPOSAL: "Proposal",
	BUSINESS_CASE: "Business Case",
	DESIGN_SYSTEM: "Design System",
	ARCHITECTURE: "Architecture",
	TECHNICAL_SPEC: "Tech Spec",
	USER_STORY: "Features",
	API_SPEC: "API Spec",
	QA_STRATEGY: "Testing Strategy",
	TEST_PLAN: "Test Plan",
	TEST_REPORT: "Test Report",
	TRACEABILITY_MATRIX: "Traceability Matrix",
	SRS: "SRS",
	INTEGRATION_CONTRACT: "Integration Contract",
	GENERAL: "General",
};

const documentTypeDescriptions: Record<string, string> = {
	PRD: "Benefit hypothesis, requirements, success metrics, and key flows",
	PROPOSAL:
		"Benefit hypothesis, scope, deliverables, phases, and success metrics",
	BUSINESS_CASE:
		"Decision ask, options considered, recommendation, value, and risks",
	DESIGN_SYSTEM:
		"Tokens, components, accessibility, responsive behavior, and implementation guidance",
	ARCHITECTURE: "System design, components, data flow, and infrastructure",
	TECHNICAL_SPEC:
		"Detailed technical requirements and implementation details",
	USER_STORY:
		"Historical snapshot of generated features. Feature recommendations now live in Roadmap",
	API_SPEC: "API endpoints, request/response formats, and authentication",
	QA_STRATEGY:
		"Testing overview: risks, scope, tools, environments, and ramp-up — depth scaled to QA maturity",
	TEST_PLAN:
		"Scope, rigor, environments and entry/exit criteria for testing a feature",
	TEST_REPORT:
		"What a test run covered and what it found, versioned alongside the feature",
	TRACEABILITY_MATRIX:
		"Point-in-time export of acceptance criteria against the cases covering them",
	SRS: "Formal requirements baseline: scope, functional and non-functional requirements, interfaces, and acceptance criteria",
	INTEGRATION_CONTRACT:
		"Per-feature identity, roles, data classes, endpoints, tenancy and open questions from a Discovery run",
	GENERAL: "General purpose document",
};

// 44px with a coarse pointer: the minimum tap target for touch.
//
// `disabled:pointer-events-auto` undoes the button's own
// `disabled:pointer-events-none`. A disabled button is one whose action is in
// flight, and the row around it passes clicks through to the card: left
// transparent, a second click on its spinner would open the document.
const actionButtonClassName =
	"size-8 pointer-coarse:size-11 border border-border bg-background text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-auto";

/**
 * The document status pill. When there is something to say beyond the status
 * word — why a generation failed, what a queued one is waiting on — the pill
 * becomes a tooltip trigger; otherwise it stays a plain `<span>` and no tooltip
 * renders at all.
 *
 * The copy is repeated in an `sr-only` child rather than an `aria-label`, which
 * would replace the visible status word instead of extending it. That child is
 * also the reason the pill reads as more than "Queued" to a screen reader: the
 * pill is not focusable, so the tooltip alone would never be announced.
 */
function StatusBadge({
	className,
	detailCopy,
	children,
}: {
	className?: string;
	detailCopy: string | null;
	children: ReactNode;
}) {
	if (!detailCopy) {
		return <span className={className}>{children}</span>;
	}
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<span className={className}>
					{children}
					<span className="sr-only">{detailCopy}</span>
				</span>
			</TooltipTrigger>
			<TooltipContent>{detailCopy}</TooltipContent>
		</Tooltip>
	);
}

/**
 * Resolves the stored queue category to the copy key that explains it.
 *
 * The column is a plain `String?` on the wire, so the union has to be checked
 * rather than trusted — but it is the SAME union the probe writes, imported
 * from the client-safe module both ends share.
 *
 * `null` means the first dependency probe has not reported yet — a real state
 * that lasts a poll interval or two after the request is accepted, and one the
 * card has to say something about rather than showing an empty reason. A
 * category this build does not recognise falls back to the generic key instead
 * of claiming we are still checking.
 */
export function resolveQueueReasonKey(
	reason: string | null | undefined,
): string | null {
	if (!reason) {
		return null;
	}
	return (GENERATION_DEPENDENCY_CATEGORIES as readonly string[]).includes(
		reason,
	)
		? reason
		: "unknown";
}

function _toSlug(input: string): string {
	return (
		input
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 80) || "document"
	);
}

/**
 * Whether a stood-down document can be made canonical again.
 *
 * The rule has to be at least as wide as whatever stands documents down. A
 * document lands inactive whenever one of its type is already active, and that
 * happens at any status — so anything that can end up inactive must be
 * restorable. What is excluded is only what has no body to be canonical with:
 * a run still writing, a run that failed, and a run still waiting to start.
 *
 * This was COMPLETE-only, which left an inactive draft with no way back at all.
 * Found on a deployed environment, where two drafts were inactive and neither
 * card offered the action.
 */
export function canBeMadeActive(status: string | null | undefined): boolean {
	return (
		status !== "QUEUED" && status !== "GENERATING" && status !== "FAILED"
	);
}

export function DocumentsList({
	projectId,
	enableDelete,
	canEdit = true,
	onDeletedAll,
	onDeleted,
}: Props) {
	const tTooltips = useTranslations("tooltips.documentEditor");
	const tDocuments = useTranslations("projects.documents");
	const tRegenerateToast = useTranslations(
		"projects.documents.regenerateToast",
	);
	const tGenerationFeedback = useTranslations(
		"projects.proposalArtifact.generationFeedback",
	);
	const tRefusal = useTranslations("projects.documentWriteRefusal");
	const router = useRouter();
	const {
		basePath: orgBasePath,
		organizationId,
		organizationSlug,
	} = useOrganizationContext();
	const basePath = `${orgBasePath}/projects`;
	// The Glossy page is an organization route behind the `GLOSSY_EDITION`
	// rollout gate (Fizzy #2589, R1, R40). The list decides; the download
	// menu only renders the href it is handed.
	const glossyEnabled =
		useFeatureFlag("GLOSSY_EDITION") && !!organizationSlug;
	// A Proposal under the Proposal artifact gate needs no Glossy edition
	// (Fizzy #2801): its entry points stay only where a legacy edition was
	// published. Decided here, so the menu item and the tour anchor below
	// agree; the menu asks the same cached question again before showing it.
	const proposalArtifactEnabled = useFeatureFlag("PROPOSAL_ARTIFACT");
	const queryClient = useQueryClient();
	const [createDialogOpen, setCreateDialogOpen] = useState(false);
	const [initialCreateType, setInitialCreateType] = useState<
		ProjectDocumentTypeName | undefined
	>(undefined);

	const openCreateDialogWithType = useCallback(
		(docType?: ProjectDocumentTypeName) => {
			if (!canEdit) {
				return;
			}
			setInitialCreateType(docType);
			setCreateDialogOpen(true);
		},
		[canEdit],
	);

	useEffect(() => {
		const pending = consumePendingReadinessAction(
			projectId,
			"create-document",
		);
		const urlCreateDoc = consumeLocationSearchParam("createDoc");
		if (pending) {
			openCreateDialogWithType(pending.documentType);
		} else if (isCreatableDocumentType(urlCreateDoc)) {
			openCreateDialogWithType(urlCreateDoc);
		}
		const handleReadinessAction = (event: Event) => {
			const detail = (
				event as CustomEvent<ProjectReadinessActionEventDetail>
			).detail;
			if (
				detail?.projectId === projectId &&
				detail.action.kind === "create-document"
			) {
				consumePendingReadinessAction(projectId, "create-document");
				consumeLocationSearchParam("createDoc");
				openCreateDialogWithType(detail.action.documentType);
			}
		};
		window.addEventListener(
			PROJECT_READINESS_ACTION_EVENT,
			handleReadinessAction,
		);
		return () => {
			window.removeEventListener(
				PROJECT_READINESS_ACTION_EVENT,
				handleReadinessAction,
			);
		};
	}, [projectId, openCreateDialogWithType]);
	const [regeneratingDocId, setRegeneratingDocId] = useState<string | null>(
		null,
	);
	const [confirmRegenDoc, setConfirmRegenDoc] = useState<{
		id: string;
		title: string;
		source: string | null;
	} | null>(null);
	// Consent for the regenerate being confirmed, and only that one: unticked
	// each time the dialog opens or closes, so no run inherits a tick.
	const [allowWebResearch, setAllowWebResearch] = useState(false);
	const webResearchAvailability = useWebResearchAvailability({
		projectId,
		enabled: confirmRegenDoc !== null,
	});
	const closeRegenerateConfirm = () => {
		setConfirmRegenDoc(null);
		setAllowWebResearch(false);
	};
	const [togglingActiveDocId, setTogglingActiveDocId] = useState<
		string | null
	>(null);
	const [completingDocId, setCompletingDocId] = useState<string | null>(null);
	const [editingDocId, setEditingDocId] = useState<string | null>(null);

	// The list also asks for a short while after a run it saw under way ends,
	// so the run's version step reaches the card's version number even where
	// its nudge does not arrive (Fizzy #2946). The watches belong to one query
	// key.
	const versionStepWatchRef = useRef<{
		queryHash: string;
		watches: Record<string, VersionStepWatch>;
	} | null>(null);
	const { data, isLoading, error, refetch, isFetching } = useQuery({
		...orpc.projects.documents.list.queryOptions({
			input: { projectId, organizationId },
		}),
		// Cadence, not a flat tick: a queued document is watching a wait the
		// server owns and backs off from on its own, so the list widens toward
		// 30s rather than asking twenty times a minute for an hour.
		refetchInterval: (query) => {
			const documents = query.state.data?.documents;
			const held = versionStepWatchRef.current;
			const { watches, interval } = getDocumentsVersionStepPollInterval(
				held?.queryHash === query.queryHash ? held.watches : undefined,
				documents,
			);
			versionStepWatchRef.current = {
				queryHash: query.queryHash,
				watches,
			};
			return shorterPollInterval(
				getDocumentsPollInterval(documents),
				interval,
			);
		},
		// Back from the background: asked again when a run was under way, or
		// when the answer is older than `DOCUMENTS_FOCUS_REFRESH_MS`, whatever
		// the app's minute of freshness says (Fizzy #2946).
		refetchOnWindowFocus: (query) =>
			query.state.data?.documents?.some((d) =>
				isDocumentGenerationRunning(d.status),
			) ||
			Date.now() - query.state.dataUpdatedAt > DOCUMENTS_FOCUS_REFRESH_MS
				? "always"
				: true,
	});

	const legacyGlossyEditions = useLegacyGlossyEditions(
		projectId,
		glossyEnabled
			? (data?.documents ?? [])
					.filter((doc) =>
						needsLegacyGlossyEdition(
							doc.type,
							proposalArtifactEnabled,
						),
					)
					.map((doc) => doc.id)
			: [],
	);

	const deleteMutation = useMutation(
		orpc.projects.documents.delete.mutationOptions({
			onSuccess: () => {
				queryClient.invalidateQueries({
					queryKey: orpc.projects.documents.list.queryKey({
						input: { projectId, organizationId },
					}),
				});
			},
		}),
	);
	const deleteAllMutation = useMutation(
		orpc.projects.documents.deleteAll.mutationOptions({
			onSuccess: () => {
				queryClient.invalidateQueries({
					queryKey: orpc.projects.documents.list.queryKey({
						input: { projectId, organizationId },
					}),
				});
			},
		}),
	);

	const regenerateMutation = useMutation(
		orpc.projects.documents.generate.mutationOptions({
			onSuccess: (result, variables) => {
				// The row as the list last saw it. For a duplicate start that
				// IS the run under way, so it is what decides between "already
				// queued" and "already running".
				const existing = data?.documents?.find(
					(doc) => doc.id === variables.id,
				);
				const toastKey = resolveRegenerateToastKey({
					outcome: result?.outcome,
					documentStatus: existing?.status ?? null,
					requestedWebResearch: variables.allowWebResearch === true,
					sameRequest: readSameRequest(result),
				});
				// A live run that could not be confirmed, or a joined run that
				// will not research the web the person ticked, is a warning,
				// not a success: what they asked for did not happen.
				(isRegenerateToastWarning(toastKey)
					? toast.warning
					: toast.success)(tRegenerateToast(toastKey));
				queryClient.invalidateQueries({
					queryKey: orpc.projects.documents.list.queryKey({
						input: { projectId, organizationId },
					}),
				});
			},
			onError: (error) => {
				// A coded refusal — nothing bound to the prompt a Proposal is
				// written from, or an action the Proposal artifact supersedes —
				// is said in the reader's language with the way to resolve it
				// (Fizzy #2946); anything else keeps the regenerate failure.
				const refusal = describeGenerationRefusal(error, {
					t: tGenerationFeedback,
					basePath: orgBasePath,
				});
				if (refusal) {
					toast.error(refusal.message, {
						action: {
							label: refusal.catalog.label,
							onClick: () => router.push(refusal.catalog.href),
						},
					});
					return;
				}
				toast.error(
					tRegenerateToast("failed", { message: error.message }),
				);
			},
			onSettled: () => {
				setRegeneratingDocId(null);
			},
		}),
	);

	const setActiveMutation = useMutation(
		orpc.projects.documents.setActive.mutationOptions({
			onSuccess: () => {
				toast.success(tDocuments("setActive.updated"));
				queryClient.invalidateQueries({
					queryKey: orpc.projects.documents.list.queryKey({
						input: { projectId, organizationId },
					}),
				});
			},
			onError: () => {
				toast.error(tDocuments("setActive.failed"));
			},
			onSettled: () => {
				setTogglingActiveDocId(null);
			},
		}),
	);

	const handleSetActive = (e: React.MouseEvent, docId: string) => {
		e.stopPropagation();
		setTogglingActiveDocId(docId);
		setActiveMutation.mutate({
			projectId,
			id: docId,
			organizationId,
		});
	};

	const markCompleteMutation = useMutation(
		orpc.projects.documents.update.mutationOptions({
			onSuccess: (result) => {
				// The server completes only a document that is still a draft,
				// and says whether this request did. This card may be older
				// than the row — a generation started from another tab, or
				// someone else completing it — and then nothing was changed
				// here, whatever status the row has now.
				if (result?.draftCompleted) {
					toast.success(tDocuments("markComplete.completed"));
				} else {
					toast.info(tDocuments("markComplete.notDraft"));
				}
				queryClient.invalidateQueries({
					queryKey: orpc.projects.documents.list.queryKey({
						input: { projectId, organizationId },
					}),
				});
			},
			onError: (error) => {
				// Why the write was refused, in the reader's words; never the
				// server's (Fizzy #2946). A refusal it recognises already says
				// what happened, so it is shown alone; anything else gets this
				// action's own sentence, never one sentence inside another.
				const refusal = describeDocumentWriteRefusal(error, tRefusal);
				toast.error(
					refusal.kind === "failed"
						? tDocuments("markComplete.failed")
						: refusal.message,
				);
			},
			onSettled: () => {
				setCompletingDocId(null);
			},
		}),
	);

	const handleMarkComplete = (e: React.MouseEvent, docId: string) => {
		e.stopPropagation();
		setCompletingDocId(docId);
		markCompleteMutation.mutate({
			projectId,
			id: docId,
			organizationId,
			completeDraft: true,
		});
	};

	const handleRegenerateClick = (
		e: React.MouseEvent,
		doc: { id: string; title: string; source?: string | null },
	) => {
		e.stopPropagation();
		// Always confirm before regenerating: regen replaces the live content
		// with a fresh AI generation. The current content is preserved in
		// version history, but the user should know that's about to happen.
		setAllowWebResearch(false);
		setConfirmRegenDoc({
			id: doc.id,
			title: doc.title,
			source: doc.source ?? null,
		});
	};

	const handleConfirmRegenerate = () => {
		if (!confirmRegenDoc) {
			return;
		}
		setRegeneratingDocId(confirmRegenDoc.id);
		// The dialog offered the option, so the request says what was chosen,
		// `false` included.
		regenerateMutation.mutate({
			id: confirmRegenDoc.id,
			allowWebResearch: webResearchToSend(
				allowWebResearch,
				webResearchAvailability,
			),
		});
		closeRegenerateConfirm();
	};

	const handleDocumentClick = (documentId: string) => {
		router.push(`${basePath}/${projectId}/documents/${documentId}`);
	};

	const handleViewClick = (e: React.MouseEvent, documentId: string) => {
		e.stopPropagation();
		handleDocumentClick(documentId);
	};

	if (isLoading) {
		return (
			<div className="grid grid-cols-1 gap-4 md:grid-cols-2">
				{[1, 2, 3, 4].map((i) => (
					<Skeleton key={i} className="h-40 w-full rounded-lg" />
				))}
			</div>
		);
	}

	if (error) {
		return (
			<div className="rounded-lg border bg-card/50 p-6 backdrop-blur-sm">
				<p className="text-destructive">
					Failed to load documents: {error.message}
				</p>
			</div>
		);
	}

	const documents = Array.isArray(data?.documents) ? data.documents : [];
	const createAction = canEdit ? (
		<Button
			size="sm"
			variant="ghost"
			className="gap-1.5 rounded-lg bg-foreground text-background hover:bg-foreground/85 hover:text-background"
			onClick={() => openCreateDialogWithType()}
			data-onboarding-target="documents-create"
		>
			<PlusIcon className="size-4" aria-hidden />
			{tDocuments("directory.new")}
		</Button>
	) : null;
	return (
		<div className="space-y-4">
			<ProjectSectionHero
				compact
				title={tDocuments("directory.title")}
				getStartedPageId="documents"
				badges={
					documents.length > 0 && (
						<span className="text-sm text-muted-foreground">
							{documents.length}
						</span>
					)
				}
				aside={
					documents.length > 0 && (
						<div className="flex items-center gap-1">
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<Button
										size="icon"
										variant="ghost"
										className="size-8 rounded-lg text-muted-foreground"
										aria-label={tDocuments(
											"directory.actions",
										)}
									>
										<MoreHorizontalIcon
											className="size-4"
											aria-hidden
										/>
									</Button>
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end">
									<DropdownMenuItem
										disabled={isFetching}
										onSelect={() => void refetch()}
									>
										<RefreshCwIcon
											className="mr-2 size-4"
											aria-hidden
										/>
										{tDocuments("directory.refresh")}
									</DropdownMenuItem>
									{enableDelete && canEdit && (
										<DropdownMenuItem
											disabled={
												deleteAllMutation.isPending
											}
											className="text-destructive focus:text-destructive"
											onSelect={() => {
												if (
													window.confirm(
														tDocuments(
															"directory.confirmDelete",
														),
													)
												) {
													deleteAllMutation.mutate(
														{ projectId },
														{
															onSuccess: () =>
																onDeletedAll?.(),
															onError: () =>
																toast.error(
																	tDocuments(
																		"directory.deleteError",
																	),
																),
														},
													);
												}
											}}
										>
											<Trash2Icon
												className="mr-2 size-4"
												aria-hidden
											/>
											{tDocuments("directory.deleteAll")}
										</DropdownMenuItem>
									)}
								</DropdownMenuContent>
							</DropdownMenu>
							{createAction}
						</div>
					)
				}
			/>
			{documents.length === 0 ? (
				<div className="flex flex-col items-center gap-3 px-4 py-14 text-center sm:py-20">
					<FileTextIcon
						className="size-7 text-muted-foreground"
						strokeWidth={1.5}
						aria-hidden
					/>
					<div className="space-y-1">
						<p className="text-sm font-medium">
							{tDocuments("directory.empty")}
						</p>
						{canEdit && (
							<p className="max-w-xs text-sm text-muted-foreground">
								{tDocuments("directory.hint")}
							</p>
						)}
					</div>
					{createAction}
				</div>
			) : (
				<div
					className="grid grid-cols-1 gap-4 md:grid-cols-2"
					data-onboarding-target="documents-list"
				>
					{documents.map((doc) => {
						const Icon = documentIcons[doc.type] ?? FileTextIcon;
						const status =
							statusConfig[doc.status] || statusConfig.DRAFT;

						/*
						 * Queue copy, resolved once: the badge's screen-reader
						 * supplement and the visible reason beside it say the
						 * same thing at two different lengths. A null reason
						 * key means the first dependency probe has not reported
						 * back yet — a wait of its own, and one that needs
						 * saying, because an empty reason beside a "Queued"
						 * pill reads as a bug rather than as a state.
						 */
						const isQueued = doc.status === "QUEUED";
						const queueReasonKey = isQueued
							? resolveQueueReasonKey(doc.generationQueueReason)
							: null;
						const queueReasonWhat = queueReasonKey
							? tDocuments(`queued.reasons.${queueReasonKey}`)
							: null;
						const queueDetail = !isQueued
							? null
							: queueReasonWhat
								? tDocuments("queued.detail", {
										what: queueReasonWhat,
									})
								: tDocuments("queued.detailChecking");
						const queueSummary = !isQueued
							? null
							: queueReasonWhat
								? tDocuments("queued.waitingOn", {
										what: queueReasonWhat,
									})
								: tDocuments("queued.checking");

						// Check if document has content (failed docs with 0 words have no content)
						const hasContent =
							doc.status !== "FAILED" || (doc.wordCount ?? 0) > 0;
						const isClickable = hasContent;
						const isActive = (doc as any).isActive !== false;
						const glossyHref =
							glossyEnabled &&
							isGlossyEligible(doc.type) &&
							(!needsLegacyGlossyEdition(
								doc.type,
								proposalArtifactEnabled,
							) ||
								legacyGlossyEditions.has(doc.id))
								? buildGlossyEditionRoute(
										orgBasePath,
										projectId,
										doc.id,
									)
								: undefined;

						return (
							<div
								key={doc.id}
								className={cn(
									"group @container relative min-w-0 overflow-hidden rounded-xl border border-border bg-card motion-safe:transition-colors",
									isClickable &&
										"cursor-pointer hover:border-muted-foreground/50 focus-within:border-ring",
									!isClickable && "opacity-75",
									!isActive && "opacity-60",
								)}
							>
								{isClickable && (
									<button
										type="button"
										aria-label={`Open ${doc.title}`}
										className="absolute inset-0 z-0 rounded-lg"
										onClick={() => {
											if (editingDocId === doc.id) {
												return;
											}
											handleDocumentClick(doc.id);
										}}
									/>
								)}

								{/*
								 * Get Started anchor for the Glossy edition step
								 * (Fizzy #2589): only on a card whose Download menu
								 * offers the Glossy item, so with the rollout gate
								 * off, or no Proposal or Business Case with content,
								 * the tour finds no anchor and degrades as it does
								 * for any conditional one. Under the Proposal
								 * artifact gate a Proposal carries it only with a
								 * published legacy edition (Fizzy #2801). A marker
								 * covering the card rather than a conditional
								 * attribute on it, so the anchor stays a literal
								 * the Get Started drift test can find; inert to
								 * pointer and assistive technology.
								 */}
								{isClickable && glossyHref && (
									<span
										aria-hidden="true"
										data-onboarding-target="documents-glossy"
										className="pointer-events-none absolute inset-0 rounded-lg"
									/>
								)}

								<div className="pointer-events-none relative z-10 p-4">
									{/*
									 * Active badge - top right. It makes way for
									 * the action row wherever that row appears
									 * over it: on hover, and with keyboard focus
									 * inside the card. With a coarse pointer the
									 * row has a line of its own, so the badge
									 * stays. `:focus-visible`, not `:focus-within`:
									 * a button clicked with the mouse keeps focus,
									 * and the badge must come back when the
									 * pointer leaves.
									 */}
									{isActive && (
										<div className="absolute top-4 right-4 z-10 transition-opacity group-hover:opacity-0 not-pointer-coarse:group-has-focus-visible:opacity-0 pointer-events-none">
											<Badge className="border-transparent bg-muted font-sans text-xs font-normal text-foreground">
												Active
											</Badge>
										</div>
									)}

									{/* Header */}
									<div className="flex items-start gap-x-3 gap-y-1 @max-lg:flex-wrap pointer-coarse:flex-wrap">
										<Icon
											className="mt-0.5 size-5 shrink-0 text-muted-foreground"
											aria-hidden
										/>
										{/*
										 * Not a click target of its own: a click
										 * on the title or the description opens
										 * the document like the rest of the card.
										 * The rename control inside takes its own
										 * pointer events.
										 *
										 * `pr-16` keeps the Active badge's corner
										 * free, and a long title truncates there.
										 * With a coarse pointer and no badge
										 * nothing sits in that corner — the action
										 * row has a line of its own — so the title
										 * gets it back.
										 */}
										<div
											className={cn(
												"min-w-0 flex-1 pr-16",
												!isActive &&
													"pointer-coarse:pr-0",
											)}
											onMouseDownCapture={
												canEdit
													? (e) => e.stopPropagation()
													: undefined
											}
										>
											<h3 className="font-medium text-sm leading-5">
												<DocumentTitleInlineEdit
													projectId={projectId}
													documentId={doc.id}
													organizationId={
														organizationId
													}
													title={doc.title}
													canEdit={canEdit}
													inputClassName="h-8 text-base font-semibold"
													onEditingChange={(
														editing,
													) =>
														setEditingDocId(
															editing
																? doc.id
																: null,
														)
													}
												/>
											</h3>
											<p className="mt-0.5 line-clamp-2 text-muted-foreground text-xs leading-normal">
												{documentTypeDescriptions[
													doc.type
												] ||
													documentTypeDescriptions.GENERAL}
											</p>
										</div>

										{/*
										 * Actions. Hidden until the card is
										 * hovered — but hover styles apply only
										 * where the device can hover, and a bare
										 * `opacity-0` would leave invisible,
										 * still tappable buttons (Delete among
										 * them) on a card whose own tap navigates
										 * away. So the row also shows with
										 * keyboard focus inside the card, and
										 * on touch devices and narrow cards, where it
										 * takes a line of its own under the title
										 * instead of squeezing it. Only the
										 * buttons take pointer events: on its own
										 * line the row spans the card, and the gap
										 * beside the buttons must still open the
										 * document.
										 */}
										<div className="pointer-events-none flex shrink-0 items-start gap-1 pt-0.5 opacity-0 transition-opacity *:pointer-events-auto group-hover:opacity-100 group-has-focus-visible:opacity-100 @max-lg:basis-full @max-lg:flex-wrap @max-lg:justify-end @max-lg:opacity-100 pointer-coarse:basis-full pointer-coarse:flex-wrap pointer-coarse:justify-end pointer-coarse:opacity-100">
											{/* Only show View/Download for documents with content */}
											{isClickable && (
												<>
													<Button
														variant="ghost"
														size="icon"
														title="View"
														className={
															actionButtonClassName
														}
														onClick={(e) =>
															handleViewClick(
																e,
																doc.id,
															)
														}
													>
														<EyeIcon className="size-4" />
													</Button>
													<DocumentDownloadDropdown
														documentId={doc.id}
														title={doc.title}
														projectId={projectId}
														documentType={doc.type}
														organizationId={
															organizationId
														}
														glossyHref={glossyHref}
														sourceFile={
															doc.sourceFile
														}
														className={
															actionButtonClassName
														}
													/>
												</>
											)}
											{/* Show regenerate button for failed or complete documents */}
											{canEdit &&
												(doc.status === "FAILED" ||
													doc.status ===
														"COMPLETE") && (
													<Button
														variant="ghost"
														size="icon"
														title="Regenerate"
														className={
															actionButtonClassName
														}
														disabled={
															regeneratingDocId ===
															doc.id
														}
														onClick={(e) =>
															handleRegenerateClick(
																e,
																doc,
															)
														}
													>
														{regeneratingDocId ===
														doc.id ? (
															<Loader2Icon className="size-4 animate-spin text-primary" />
														) : (
															<RefreshCwIcon className="size-4 text-primary" />
														)}
													</Button>
												)}
											{/*
											 * The way out of DRAFT for a
											 * document written by hand, from
											 * the list. Regenerate above is
											 * withheld from a draft, so a draft
											 * with content had no action here
											 * that finished it. An empty draft
											 * has nothing to complete, and an
											 * integration contract's status
											 * belongs to its discovery run.
											 */}
											{canEdit &&
												doc.status === "DRAFT" &&
												doc.type !==
													"INTEGRATION_CONTRACT" &&
												(doc.content ?? "").trim() !==
													"" && (
													<Tooltip>
														<TooltipTrigger asChild>
															<Button
																variant="ghost"
																size="icon"
																aria-label={tDocuments(
																	"markComplete.action",
																)}
																className={
																	actionButtonClassName
																}
																disabled={
																	completingDocId ===
																	doc.id
																}
																onClick={(e) =>
																	handleMarkComplete(
																		e,
																		doc.id,
																	)
																}
															>
																{completingDocId ===
																doc.id ? (
																	<Loader2Icon className="size-4 animate-spin text-highlight" />
																) : (
																	<CheckCheckIcon className="size-4 text-success" />
																)}
															</Button>
														</TooltipTrigger>
														<TooltipContent>
															{tTooltips(
																"markComplete",
															)}
														</TooltipContent>
													</Tooltip>
												)}
											{/*
											 * The way back from being stood down.
											 *
											 * Offered for anything that has a
											 * body to be canonical with — which
											 * is every status except the two
											 * that have none: one still being
											 * written, and one whose run failed.
											 * It used to require COMPLETE, and
											 * that was narrower than the rule it
											 * has to undo: creating a document
											 * displaces whatever is active
											 * regardless of status, so a DRAFT
											 * could be stood down with no way
											 * back. Found on a deployed
											 * environment, where two drafts were
											 * demoted and neither card offered
											 * this.
											 */}
											{canEdit &&
												!isActive &&
												canBeMadeActive(doc.status) && (
													<Button
														variant="ghost"
														size="icon"
														title="Set as active"
														className={
															actionButtonClassName
														}
														disabled={
															togglingActiveDocId ===
															doc.id
														}
														onClick={(e) =>
															handleSetActive(
																e,
																doc.id,
															)
														}
													>
														{togglingActiveDocId ===
														doc.id ? (
															<Loader2Icon className="size-4 animate-spin text-highlight" />
														) : (
															<CheckCircleIcon className="size-4 text-emerald-500" />
														)}
													</Button>
												)}

											{enableDelete && canEdit && (
												<Button
													variant="ghost"
													size="icon"
													title="Delete"
													className={
														actionButtonClassName
													}
													onClick={async (e) => {
														e.stopPropagation();
														if (
															!window.confirm(
																`Delete "${doc.title}"? This cannot be undone.`,
															)
														) {
															return;
														}
														await deleteMutation.mutateAsync(
															{
																id: doc.id,
																projectId,
															},
														);
														onDeleted?.(doc.id);
													}}
												>
													<Trash2Icon className="size-4 text-destructive" />
												</Button>
											)}
										</div>
									</div>

									{/* Footer */}
									<div className="mt-4 flex flex-wrap items-center gap-2">
										{/* Status badge with gradient. The detail copy is
											only attached when there is something to say
											beyond the status word — a failure reason, or
											what a queued run is waiting on — otherwise no
											tooltip renders. The badge is not focusable, so
											the copy also lives in an `sr-only` child;
											`aria-label` would replace the visible status
											label. */}
										<StatusBadge
											className={cn(
												"inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium text-xs",
												status.className,
											)}
											detailCopy={
												queueDetail ??
												(doc.status === "FAILED" &&
												doc.generationError
													? tTooltips(
															"generationError",
															{
																error: doc.generationError,
															},
														)
													: null)
											}
										>
											{isQueued ? (
												<>
													{/* Indefinite by design: the wait this marks
														can outlast an hour, which is exactly the
														animation `prefers-reduced-motion` exists
														to stop. */}
													<ClockIcon
														aria-hidden="true"
														className="size-3 motion-safe:animate-pulse text-amber-500"
													/>
													{status.label}
												</>
											) : doc.status === "GENERATING" ? (
												<>
													<span
														className={cn(
															"size-1.5 rounded-full animate-pulse",
															status.dotClassName,
														)}
													/>
													Generating (
													{doc.generationProgress ??
														0}
													%)
												</>
											) : (
												<>
													<span
														className={cn(
															"size-1.5 rounded-full",
															status.dotClassName,
														)}
													/>
													{status.label}
												</>
											)}
										</StatusBadge>

										{/* What a queued document is waiting on, as visible
											text rather than tooltip-only. The badge above is
											a non-focusable span, so a hover tooltip would put
											the whole point of the state out of reach of
											keyboard and touch users. Mirrors the failure
											reason below it; the untruncated copy is in the
											`title` and in the badge's `sr-only` child. */}
										{queueSummary && (
											<span
												className="max-w-[200px] truncate text-xs text-amber-700 dark:text-amber-400"
												title={queueDetail ?? undefined}
											>
												{queueSummary}
											</span>
										)}

										{/* Show error message for failed documents */}
										{doc.status === "FAILED" &&
											doc.generationError && (
												<span
													className="text-xs text-destructive max-w-[200px] truncate"
													title={doc.generationError}
												>
													{doc.generationError}
												</span>
											)}

										{/* Type badge */}
										<Badge
											variant="outline"
											className="font-sans border-border/70 bg-background/40 text-xs text-muted-foreground"
										>
											{documentTypeLabels[doc.type] ??
												doc.type.replace(/_/g, " ")}
										</Badge>
										{isDeprecatedDocumentType(doc.type) && (
											<DeprecatedDocumentTypeBadge />
										)}

										{/* Source badge for imported/external docs */}
										{doc.source === "IMPORTED" && (
											<Badge
												variant="outline"
												className="font-sans border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-xs"
											>
												Imported
											</Badge>
										)}
										{doc.source === "EXTERNAL" && (
											<Badge
												variant="outline"
												className="font-sans border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300 text-xs"
											>
												External
											</Badge>
										)}

										{/* Inactive badge */}
										{!isActive && (
											<Badge
												variant="outline"
												className="font-sans border-border/70 bg-background/40 text-muted-foreground text-xs"
											>
												Inactive
											</Badge>
										)}

										{/* Meta info */}
										<div className="flex items-center gap-2 text-muted-foreground text-xs">
											<span>v{doc.version}</span>
											<span>•</span>
											<span>
												{doc.wordCount || 0} words
											</span>
											{doc.updatedAt && (
												<>
													<span>•</span>
													<span>
														{formatDistanceToNow(
															typeof doc.updatedAt ===
																"string"
																? new Date(
																		doc.updatedAt,
																	)
																: doc.updatedAt,
														)}{" "}
														ago
													</span>
												</>
											)}
										</div>
									</div>
								</div>
							</div>
						);
					})}
				</div>
			)}

			{/* Regenerate confirmation dialog */}
			<Dialog
				open={!!confirmRegenDoc}
				onOpenChange={(open) => {
					if (!open) {
						closeRegenerateConfirm();
					}
				}}
			>
				<DialogContent className="max-w-md">
					{(() => {
						const isImported =
							confirmRegenDoc?.source === "IMPORTED" ||
							confirmRegenDoc?.source === "EXTERNAL";
						return (
							<>
								<DialogHeader>
									<DialogTitle className="flex items-center gap-2">
										<AlertTriangleIcon className="h-5 w-5 text-highlight" />
										{isImported
											? "Regenerate Imported Document?"
											: "Regenerate this document?"}
									</DialogTitle>
									{isImported && (
										<DialogDescription>
											{confirmRegenDoc?.source ===
											"EXTERNAL"
												? "This document was imported from an external source."
												: "This document was imported from an uploaded file."}
										</DialogDescription>
									)}
								</DialogHeader>

								<div className="py-2 space-y-3">
									<p className="text-sm">
										Regenerating will replace the current
										content with a new AI-generated version
										using all your project context.
									</p>
									<div className="p-3 bg-muted rounded-lg">
										<p className="text-sm text-muted-foreground">
											{isImported
												? "Your imported version will be preserved in version history."
												: "Your current content will be saved to version history before being replaced."}
										</p>
									</div>
									<WebResearchOption
										checked={allowWebResearch}
										onCheckedChange={setAllowWebResearch}
										availability={webResearchAvailability}
										onNavigate={closeRegenerateConfirm}
									/>
								</div>

								<DialogFooter>
									<Button
										variant="outline"
										onClick={closeRegenerateConfirm}
									>
										Cancel
									</Button>
									<Button onClick={handleConfirmRegenerate}>
										<RefreshCwIcon className="mr-2 h-4 w-4" />
										Regenerate
									</Button>
								</DialogFooter>
							</>
						);
					})()}
				</DialogContent>
			</Dialog>

			{/* Create document dialog */}
			<CreateDocumentDialog
				projectId={projectId}
				open={createDialogOpen}
				onOpenChange={(nextOpen) => {
					setCreateDialogOpen(nextOpen);
					if (!nextOpen) {
						setInitialCreateType(undefined);
					}
				}}
				initialType={initialCreateType}
			/>
		</div>
	);
}
