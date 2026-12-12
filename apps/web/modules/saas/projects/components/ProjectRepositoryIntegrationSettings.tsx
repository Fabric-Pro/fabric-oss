"use client";

/**
 * Multi-Repository Settings — manages the list of connected repositories.
 *
 * Each connected repository is a ProjectRepositoryIntegration row.
 * Users can add repos via GitHub/GitLab OAuth browse, manual URL, or Azure DevOps PAT.
 * All repos are shared with the team via project-level credentials.
 */

import { PAT_INVALID_REASON } from "@repo/api/modules/projects/procedures/repository-integrations/lib/pat-validation-errors";
import { classificationForRawKind } from "@repo/utils/pipeline-sync-failure-kinds";
import {
	GitHubTokenChecklist,
	type GitHubTokenRefusal,
	needsGitHubTokenConfirmation,
	readGitHubTokenRefusal,
} from "@saas/credential-manager/components/GitHubTokenChecklist";
import {
	GITLAB_STATUS_QUERY_KEY,
	gitlabStatusQueryOptions,
} from "@saas/data-connections/lib/gitlab-status-query";
import { InlineJobProgress } from "@saas/jobs/components/InlineJobProgress";
import type { JobListItem } from "@saas/jobs/hooks/use-jobs";
import {
	findJobForSource,
	useProjectJobProgress,
} from "@saas/jobs/hooks/use-project-job-progress";
import { useContextPath } from "@saas/organizations/hooks/use-organization-context";
import { AttachRepositoryPatDialog } from "@saas/projects/components/AttachRepositoryPatDialog";
import { BitbucketRepoPicker } from "@saas/projects/components/BitbucketRepoPicker";
import { ChooseRepositoryCredentialDialog } from "@saas/projects/components/ChooseRepositoryCredentialDialog";
import { ChooseReviewPostingCredentialDialog } from "@saas/projects/components/ChooseReviewPostingCredentialDialog";
import { ReconnectBitbucketDialog } from "@saas/projects/components/ReconnectBitbucketDialog";
import {
	type ExistingSavedToken,
	SavedTokenReusePrompt,
	SaveInCredentialManagerFields,
} from "@saas/projects/components/SavePastedTokenFields";
import { timeAgo } from "@saas/projects/components/test-cases/pipeline/pipeline-run";
import { repositoryProviderSupportsReconnect } from "@saas/projects/lib/repo-reconnect-capability";
import { getRepoStatusMeta } from "@saas/projects/lib/repo-status-meta";
import { useFeatureFlag } from "@saas/shared/components/FeatureFlagProvider";
import { BitbucketIcon } from "@saas/workflows/lib/plugins/bitbucket/icon";
import { orpcClient } from "@shared/lib/orpc-client";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@ui/components/badge";
import { Button } from "@ui/components/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@ui/components/card";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@ui/components/dropdown-menu";
import { Input } from "@ui/components/input";
import { Label } from "@ui/components/label";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@ui/components/popover";
import { RadioGroup, RadioGroupItem } from "@ui/components/radio-group";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@ui/components/select";
import { Switch } from "@ui/components/switch";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@ui/components/tooltip";
import { cn } from "@ui/lib";
import {
	AlertTriangleIcon,
	CheckCircle2Icon,
	CodeIcon,
	EllipsisVerticalIcon,
	ExternalLink,
	GithubIcon,
	KeyIcon,
	Loader2Icon,
	type LucideIcon,
	PencilIcon,
	PlayIcon,
	PlusIcon,
	RefreshCwIcon,
	SearchIcon,
	TrashIcon,
	XIcon,
} from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import {
	type CodeIndexDetails,
	CodeIndexDetailsPanel,
} from "./CodeIndexDetailsPanel";
import { EditRepositoryBranchDialog } from "./EditRepositoryBranchDialog";
import { FullReindexConfirmDialog } from "./FullReindexConfirmDialog";
import {
	CODE_SEARCH_SETTINGS_ANCHOR_ID,
	REPOSITORY_SETTINGS_ANCHOR_ID,
} from "./settings-tab-navigation";
// The repo pickers live under `wizard/` because project setup was their first
// caller, not because they are setup-only. They take a `projectId` and write
// project-scoped integrations, so Settings mounts the same components rather
// than growing a second, weaker discovery UI (Fizzy #2196).
import { AzureDevOpsPatRepoPicker } from "./wizard/AzureDevOpsPatRepoPicker";
import {
	type GitLabProject,
	GitLabProjectPicker,
} from "./wizard/GitLabProjectPicker";
import {
	REPOSITORY_DESCRIPTION_MAX,
	repositoryDescriptionError,
} from "./wizard/role-tags";

// ─────────────────────────────────────────────────────────────────────
// Icons
// ─────────────────────────────────────────────────────────────────────
function AzureDevOpsIcon({ className }: { className?: string }) {
	return (
		<svg
			className={className}
			viewBox="0 0 24 24"
			fill="currentColor"
			aria-hidden="true"
		>
			<path d="M0 8.877L2.247 5.91l8.405-3.416V.022l7.37 5.393L2.966 8.338v8.225L0 15.707zm24-4.45v14.651l-5.753 4.9-9.303-3.057v3.056l-5.978-7.416 15.057 1.707V2.882z" />
		</svg>
	);
}

function GitLabIcon({ className }: { className?: string }) {
	return (
		<svg
			className={className}
			viewBox="0 0 24 24"
			fill="currentColor"
			aria-hidden="true"
		>
			<path d="m23.546 10.93-.963-2.636-1.907-5.218a.405.405 0 0 0-.771 0l-1.907 5.218H5.999L4.092 3.076a.405.405 0 0 0-.771 0L1.413 8.294.45 10.93a.804.804 0 0 0 .293.898l11.255 8.18 11.255-8.18a.804.804 0 0 0 .293-.898z" />
		</svg>
	);
}

function isBitbucketHost(url: string): boolean {
	if (/^git@bitbucket\.org:/i.test(url)) {
		return true;
	}
	try {
		const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(url)
			? url
			: `https://${url}`;
		const hostname = new URL(withScheme).hostname.toLowerCase();
		return hostname === "bitbucket.org" || hostname === "www.bitbucket.org";
	} catch {
		return false;
	}
}

/** Detect provider from a repo URL */
function detectProvider(
	url: string,
): "GITHUB" | "GITLAB" | "AZURE_DEVOPS" | "BITBUCKET" | null {
	const trimmed = url.trim().toLowerCase();
	if (trimmed.includes("github.com")) {
		return "GITHUB";
	}
	if (trimmed.includes("gitlab.com")) {
		return "GITLAB";
	}
	if (isBitbucketHost(trimmed)) {
		return "BITBUCKET";
	}
	if (
		trimmed.includes("dev.azure.com") ||
		trimmed.includes("visualstudio.com")
	) {
		return "AZURE_DEVOPS";
	}
	return null;
}

/**
 * Parse owner/name from a repo URL.
 *
 * The name group intentionally allows dots — repo names like `Example.Chat`
 * or `lodash.debounce` are valid. A trailing `.git` is stripped by the
 * `(?:\.git)?` suffix, not by excluding `.` from the character class.
 */
function parseRepoFromUrl(url: string): { owner: string; name: string } | null {
	const provider = detectProvider(url);
	if (provider === "GITHUB") {
		const m = url.match(/github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/i);
		if (m) {
			return { owner: m[1], name: m[2] };
		}
	} else if (provider === "GITLAB") {
		const m = url.match(/gitlab\.com\/(.+?)\/([^/]+?)(?:\.git)?\/?$/i);
		if (m) {
			return { owner: m[1], name: m[2] };
		}
	} else if (provider === "BITBUCKET") {
		const m = url.match(
			// Accepts links into the repository, such as /src/main/?at=main.
			/bitbucket\.org[/:]([^/?#]+)\/([^/?#]+?)(?:\.git)?(?:[/?#].*)?$/i,
		);
		if (m) {
			return { owner: m[1], name: m[2] };
		}
	} else if (provider === "AZURE_DEVOPS") {
		const m = url.match(
			/dev\.azure\.com\/([^/]+)\/(?:[^/]+\/)?_git\/(?:[^/]+\/)?([^/]+?)(?:\.git)?\/?$/i,
		);
		const m2 = url.match(
			/\/\/([^.]+)\.visualstudio\.com\/(?:[^/]+\/)?_git\/(?:[^/]+\/)?([^/]+?)(?:\.git)?\/?$/i,
		);
		if (m) {
			return { owner: m[1], name: m[2] };
		}
		if (m2) {
			return { owner: m2[1], name: m2[2] };
		}
	}
	return null;
}

// ─────────────────────────────────────────────────────────────────────
// Props
// ─────────────────────────────────────────────────────────────────────

interface ProjectRepositoryIntegrationSettingsProps {
	project: {
		id: string;
		organizationId?: string | null;
		userId: string;
		userRole?: string | null;
		canEditSettings?: boolean;
		repositoryUrl?: string | null;
		repositoryOwner?: string | null;
		repositoryName?: string | null;
		defaultBranch?: string | null;
		repositoryIntegrations?: Array<{
			id: string;
			status: string;
			provider: string;
			repositoryOwner: string;
			repositoryName: string;
			authMethod?: string;
		}>;
	};
	currentUserId: string;
	/**
	 * Whether the QA / pipeline-results feature is enabled on this deployment
	 * (`NEXT_PUBLIC_FABRIC_FEATURE_TEST_CASES`). Gates the per-repository
	 * pipeline sync health note entirely — matches `QA_SETTINGS_ENABLED` in
	 * `ProjectSettings.tsx`, which also gates the QA settings sub-tabs this
	 * data belongs to. Defaults to `false` so a caller that forgets to pass it
	 * gets NO sync-health query rather than one that 404s against a
	 * feature-gated endpoint.
	 */
	qaEnabled?: boolean;
	/** Open the add-repository form at once (the Context tab's entry point). */
	startAdding?: boolean;
}

// ─────────────────────────────────────────────────────────────────────
// Main component
// ─────────────────────────────────────────────────────────────────────

/**
 * Helper to evaluate if a repository has a prior index record.
 * Returns true for any prior index record or status (READY, FAILED, PENDING, STALE,
 * or legacy project index) to enforce FR2 fail-safe protection.
 * Explicit null returns false.
 */
function hasPriorIndexRecord(
	codeIndex?: {
		status?: string;
		indexedAt?: string | Date | null;
		lastFullIndexAt?: string | Date | null;
	} | null,
	hasLegacyIndexRecord?: boolean,
): boolean {
	if (hasLegacyIndexRecord) {
		return true;
	}
	if (codeIndex === null) {
		return false;
	}
	return true;
}

/** The one-line reason a repository's CI-results sync fails. */
function pipelineSyncSummary(kind: string | null | undefined): string {
	switch (classificationForRawKind(kind)?.kind) {
		case "PERMISSION_MISSING":
			return "CI results not read: the credential lacks Actions access";
		case "CREDENTIAL_MISSING":
		case "CREDENTIAL_REJECTED":
			return "CI results not read: the credential needs reconnecting";
		case "SSO_REQUIRED":
			return "CI results not read: authorize the credential for SSO";
		case "RATE_LIMITED":
			return "CI results paused: provider rate limit";
		case "NOT_FOUND":
			return "CI results not read: repository or branch not found";
		default:
			return "CI results not read";
	}
}

export function ProjectRepositoryIntegrationSettings({
	project,
	currentUserId,
	qaEnabled = false,
	startAdding = false,
}: ProjectRepositoryIntegrationSettingsProps) {
	const queryClient = useQueryClient();
	const credentialManagerEnabled = useFeatureFlag("CREDENTIAL_MANAGER");
	const t = useTranslations("tooltips.projectSettings");
	// Gate edit UI on the capability flag resolved via the permission matrix
	// on the backend (see `get-project.ts`). Falls back to legacy role-string
	// comparison for older payloads that predate `canEditSettings`.
	const canManageIntegrations =
		project.canEditSettings ?? project.userRole === "owner";
	const membersPath = useContextPath("members");
	// Job Hub: in-flight indexing runs for this project, resolved once here and
	// handed to each row. Keyed on the `repositoryIntegration` source the
	// indexing activities write. This is the live view of the run itself;
	// `CodeIndexDetailsPanel` reports the resulting index's state.
	const runningJobs = useProjectJobProgress(project.id);

	// ── Project-level integrations (the canonical repo list) ─────────
	const { data: integrations, isError: integrationsError } = useQuery({
		queryKey: ["projects", "repositoryIntegrations", "list", project.id],
		queryFn: () =>
			orpcClient.projects.repositoryIntegrations.list({
				projectId: project.id,
				organizationId: project.organizationId ?? null,
			}),
		// Poll while any repo is actively indexing so the per-repo progress bar
		// advances; stop once all repos settle.
		refetchInterval: (query) => {
			const list = query.state.data?.integrations ?? [];
			const anyIndexing = list.some(
				(i) =>
					i.codeIndex?.status === "INDEXING" ||
					i.codeIndex?.status === "PENDING",
			);
			return anyIndexing ? 3000 : false;
		},
	});

	const rawIntegrationList =
		integrations?.integrations ?? project.repositoryIntegrations ?? [];
	const hasLegacyIndexRecord = integrations
		? (integrations.hasLegacyIndexRecord ?? true)
		: false;

	// Per-repository pipeline sync health (card #2383's follow-through): the
	// QA-tab failure banner's reconnect link lands HERE, so this page must not
	// keep showing a repo as healthy while QA's own view of it is FAILED. Not
	// polled — a settings page a user opened to fix something is fine reading
	// once; the QA tab already polls the live state.
	//
	// The `orpc.projects.pipelineResults.syncHealth` accessor is read ONLY when
	// `qaEnabled` — not just gated via `enabled` on an eagerly-built options
	// object — so a deployment/test harness whose `orpc` mock predates this
	// endpoint (QA-feature-gated pages have several) never has to know it
	// exists.
	const syncHealthQuery = useQuery(
		qaEnabled
			? orpc.projects.pipelineResults.syncHealth.queryOptions({
					input: { projectId: project.id },
				})
			: {
					queryKey: [
						"pipeline-results-sync-health",
						"disabled",
					] as const,
					queryFn: () => [],
				},
	);
	const syncHealthByIntegrationId = new Map(
		(syncHealthQuery.data ?? []).map((health) => [
			health.integrationId,
			health,
		]),
	);

	// How AI agents search this project's code — gates the per-repo include
	// switch (any mode but Off) and the index badge + Re-index/Cancel controls
	// (RAG only). Shares the query key with CodeSearchModeSetting so it's
	// fetched once.
	const { data: ragSettingsData } = useQuery(
		orpc.projects.ragSettings.get.queryOptions({
			input: {
				projectId: project.id,
				organizationId: project.organizationId ?? null,
			},
		}),
	);
	const codeSearchMode: CodeSearchMode =
		ragSettingsData?.settings?.codeSearchMode ?? "OFF";

	// Fallback: show legacy project.repositoryUrl as a synthetic row for
	// pre-migration projects where the legacy repo isn't yet represented
	// in ProjectRepositoryIntegration.
	const legacyProvider = project.repositoryUrl
		? detectProvider(project.repositoryUrl)
		: null;
	const legacyAlreadyInList =
		legacyProvider &&
		rawIntegrationList.some(
			(i) =>
				i.repositoryOwner === project.repositoryOwner &&
				i.repositoryName === project.repositoryName &&
				i.provider === legacyProvider,
		);
	const legacyRepo =
		!legacyAlreadyInList &&
		project.repositoryUrl &&
		project.repositoryOwner &&
		project.repositoryName
			? [
					{
						id: "__legacy__",
						// No integration row: a saved link, not a connection.
						status: "NOT_CONNECTED",
						provider: legacyProvider ?? "GITHUB",
						repositoryOwner: project.repositoryOwner,
						repositoryName: project.repositoryName,
						isLegacy: true,
						authMethod: undefined,
					},
				]
			: [];

	const integrationList = [...rawIntegrationList, ...legacyRepo];

	// AC-16: when the live status fetch fails (and we never got a successful
	// payload), we cannot assert any row is healthy — surface a notice and
	// render each row's indicator as indeterminate rather than (stale) green.
	const statusUnavailable = integrationsError && integrations === undefined;

	// ── GitHub connection status (for browse feature) ────────────────
	const githubStatusQuery = useQuery({
		queryKey: ["github-oauth-status", project.organizationId],
		queryFn: async () => {
			try {
				return await orpcClient.integrations.github.status({
					organizationId: project.organizationId ?? null,
				});
			} catch {
				return { connected: false };
			}
		},
		staleTime: 30000,
	});
	const githubStatus = githubStatusQuery.data;

	// ── GitLab connection status ────────────────────────────────────
	// A failed first status request leaves `gitlabStatus` undefined, which
	// reads as "not connected" here; a failed refetch keeps the last successful
	// status rather than dropping to "not connected". It must NOT be turned
	// into a cached `{ connected: false }`: the cache entry is shared (see
	// `gitlab-status-query.ts`).
	const { data: gitlabStatus } = useQuery(
		gitlabStatusQueryOptions(project.organizationId),
	);
	// The person's GitLab in the three states every GitLab screen shows.
	// `connected` alone stays true for a connection whose grant died, which
	// cannot browse and must be reconnected instead.
	const gitlabConnectionState =
		gitlabStatus?.state ??
		(gitlabStatus?.connected
			? gitlabStatus.needsReauth
				? "needs-reconnect"
				: "connected"
			: "not-connected");

	const hasGitHubTeamCreds = integrationList.some(
		(i) => i.provider === "GITHUB" && i.status === "ACTIVE",
	);
	const canBrowseGitHub =
		githubStatus?.connected === true || hasGitHubTeamCreds;

	// ── GitHub repo list (for browse dropdown) ───────────────────────
	const reposQuery = useQuery({
		queryKey: ["github-repos-project", project.organizationId, project.id],
		queryFn: async () => {
			try {
				const result = await orpcClient.projects.github.listRepos({
					organizationId: project.organizationId ?? null,
					projectId: project.id,
				});
				if (!result.configured) {
					return {
						repos: [],
						error: null,
						source: undefined,
						sourceIntegrationId: undefined,
					};
				}
				const repos = (result.groups ?? []).flatMap((g) =>
					g.repos.map((r) => ({
						id: `${g.owner}/${r.name}`,
						name: r.name,
						fullName: r.fullName,
						owner: r.owner || g.owner,
						private: r.isPrivate,
						defaultBranch: r.defaultBranch,
						description: r.description,
						url: r.htmlUrl,
					})),
				);
				return {
					repos,
					error: result.error ?? null,
					source: result.source,
					sourceIntegrationId: result.sourceIntegrationId,
				};
			} catch {
				return {
					repos: [],
					error: null,
					source: undefined,
					sourceIntegrationId: undefined,
				};
			}
		},
		enabled: canBrowseGitHub,
		staleTime: 60000,
	});
	const reposData = reposQuery.data;
	const isLoadingRepos = reposQuery.isLoading;

	// ── Local state ──────────────────────────────────────────────────
	const [isAddingRepo, setIsAddingRepo] = useState(
		startAdding && canManageIntegrations,
	);
	const [selectedRepoUrl, setSelectedRepoUrl] = useState("");
	const [manualRepoUrl, setManualRepoUrl] = useState("");
	const [isConnectingOAuth, setIsConnectingOAuth] = useState(false);
	const [isConnectingBrowse, setIsConnectingBrowse] = useState(false);
	const [editTarget, setEditTarget] = useState<{
		id: string;
		repositoryOwner: string;
		repositoryName: string;
		defaultBranch: string;
		provider: string;
	} | null>(null);
	// Tracks whether the current OAuth popup is adding a project repo (true)
	// or just connecting the user's account for browsing (false)
	const [isOAuthForProjectRepo, setIsOAuthForProjectRepo] = useState(false);
	const [showPatForm, setShowPatForm] = useState(false);
	const [patValue, setPatValue] = useState("");
	const [roleTagInput, setRoleTagInput] = useState("");
	const [adoOrganization, setAdoOrganization] = useState("");
	const [adoRepoUrl, setAdoRepoUrl] = useState("");
	const [isSubmittingPat, setIsSubmittingPat] = useState(false);
	// "Save in the credential manager" beside a pasted GitHub token: on by
	// default while the credential manager is on.
	const [savePatAsCredential, setSavePatAsCredential] = useState(true);
	const [patCredentialLabel, setPatCredentialLabel] = useState("");
	const [existingSavedToken, setExistingSavedToken] =
		useState<ExistingSavedToken | null>(null);
	// Why the server would not save the pasted GitHub token, as a checklist.
	const [patTokenCheck, setPatTokenCheck] =
		useState<GitHubTokenRefusal | null>(null);
	const [patPermissionsConfirmed, setPatPermissionsConfirmed] =
		useState(false);
	const [showGitLabPicker, setShowGitLabPicker] = useState(false);
	const [showAdoPicker, setShowAdoPicker] = useState(false);
	const [showBitbucketPicker, setShowBitbucketPicker] = useState(false);
	const [bitbucketInitialSearch, setBitbucketInitialSearch] = useState("");

	// Reset form state when project changes
	useEffect(() => {
		setIsAddingRepo(false);
		setSelectedRepoUrl("");
		setManualRepoUrl("");
		setShowPatForm(false);
		setRoleTagInput("");
		setShowGitLabPicker(false);
		setShowAdoPicker(false);
		setShowBitbucketPicker(false);
	}, [project.id]);

	// ── Mutations ────────────────────────────────────────────────────
	const disconnectIntegrationMutation = useMutation({
		mutationFn: async (integrationId: string) =>
			orpcClient.projects.repositoryIntegrations.disconnect({
				projectId: project.id,
				integrationId,
				organizationId: project.organizationId ?? null,
			}),
		onSuccess: () => {
			toast.success("Repository removed");
			invalidateAll();
		},
		onError: (error) => {
			toast.error(
				error instanceof Error
					? error.message
					: "Failed to remove repository",
			);
		},
	});

	const clearLegacyRepoMutation = useMutation({
		mutationFn: async () =>
			orpcClient.projects.update({
				id: project.id,
				organizationId: project.organizationId ?? null,
				repositoryUrl: null,
				repositoryOwner: null,
				repositoryName: null,
				defaultBranch: null,
			}),
		onSuccess: () => {
			toast.success("Repository removed");
			invalidateAll();
		},
		onError: (error) => {
			toast.error(
				error instanceof Error
					? error.message
					: "Failed to remove repository",
			);
		},
	});

	const reindexMutation = useMutation({
		mutationFn: (variables: {
			integrationId: string;
			mode: "incremental" | "full";
		}) =>
			orpcClient.projects.repositoryIntegrations.reindex({
				projectId: project.id,
				integrationId: variables.integrationId,
				organizationId: project.organizationId ?? null,
				mode: variables.mode,
			}),
		onSuccess: (result, variables) => {
			// Surface the incremental nuance: already-current, or a fall-back to a
			// full rebuild when there was no baseline to diff against.
			if (result?.upToDate) {
				toast.success("Index already up to date");
			} else if (result?.fellBackToFull) {
				toast.success(
					"No incremental baseline — started a full re-index",
				);
			} else {
				toast.success("Re-indexing started");
			}
			queryClient.setQueryData(
				["projects", "repositoryIntegrations", "list", project.id],
				(old: any) => {
					if (!old?.integrations) {
						return old;
					}
					return {
						...old,
						integrations: old.integrations.map((item: any) =>
							item.id === variables.integrationId
								? {
										...item,
										codeIndex: {
											...(item.codeIndex ?? {}),
											status: "PENDING",
										},
									}
								: item,
						),
					};
				},
			);
			invalidateAll();
		},
		onError: (error) => {
			toast.error(
				error instanceof Error
					? error.message
					: "Failed to start re-indexing",
			);
		},
	});

	const cancelReindexMutation = useMutation({
		mutationFn: (integrationId: string) =>
			orpcClient.projects.repositoryIntegrations.cancelReindex({
				projectId: project.id,
				integrationId,
				organizationId: project.organizationId ?? null,
			}),
		onSuccess: () => {
			toast.success("Indexing cancelled");
			invalidateAll();
		},
		onError: (error) => {
			toast.error(
				error instanceof Error
					? error.message
					: "Failed to cancel indexing",
			);
		},
	});

	const invalidateAll = useCallback(() => {
		queryClient.invalidateQueries({
			queryKey: ["projects", "repositoryIntegrations"],
		});
		queryClient.invalidateQueries({
			queryKey: orpc.projects.get.queryKey({
				input: {
					id: project.id,
					organizationId: project.organizationId ?? undefined,
				},
			}),
		});
		queryClient.invalidateQueries({ queryKey: ["projects"] });
		// Connecting through a PAT or the browse picker calls the client
		// directly rather than through `useMutation`, so the central
		// invalidation never sees it — and the gates kept saying "No
		// repository connected" after one was (Fizzy #1930).
		queryClient.invalidateQueries({ queryKey: ["capability-gates"] });
	}, [queryClient, project.id, project.organizationId]);

	// ── OAuth popup listener ─────────────────────────────────────────
	useEffect(() => {
		const handleMessage = (event: MessageEvent) => {
			if (event.origin !== window.location.origin) {
				return;
			}
			if (
				event.data?.type === "github_oauth_success" ||
				event.data?.type === "gitlab_oauth_success"
			) {
				if (isOAuthForProjectRepo) {
					// Project-level repo was added via OAuth. The callback may
					// have attached a verdict caveat (repo connected but not
					// readable) — surface it instead of a blanket success line.
					toast.success(
						typeof event.data.message === "string" &&
							event.data.message
							? event.data.message
							: "Repository connected!",
					);
					invalidateAll();
					setIsAddingRepo(false);
					setSelectedRepoUrl("");
					setManualRepoUrl("");
				} else {
					// Account-level connect — refresh browse state, keep panel open
					toast.success(
						"Account connected! You can now browse repositories.",
					);
					queryClient.invalidateQueries({
						queryKey: ["github-oauth-status"],
					});
					queryClient.invalidateQueries({
						queryKey: [GITLAB_STATUS_QUERY_KEY],
					});
					queryClient.invalidateQueries({
						queryKey: ["github-repos-project"],
					});
				}
				setIsConnectingOAuth(false);
				setIsOAuthForProjectRepo(false);
			} else if (
				event.data?.type === "github_oauth_error" ||
				event.data?.type === "gitlab_oauth_error"
			) {
				toast.error(
					event.data.message || "Failed to connect repository",
				);
				setIsConnectingOAuth(false);
				setIsOAuthForProjectRepo(false);
			}
		};
		window.addEventListener("message", handleMessage);
		return () => window.removeEventListener("message", handleMessage);
	}, [invalidateAll, isOAuthForProjectRepo, queryClient]);

	// ── Handlers ─────────────────────────────────────────────────────
	const openOAuthPopup = useCallback((url: string, name: string) => {
		const w = 600;
		const h = 700;
		const left = window.screenX + (window.outerWidth - w) / 2;
		const top = window.screenY + (window.outerHeight - h) / 2;
		window.open(
			url,
			name,
			`width=${w},height=${h},left=${left},top=${top}`,
		);
	}, []);

	const handleAddGitHubRepo = useCallback(
		async (
			repoUrl: string,
			owner: string,
			name: string,
			// Omitted when nothing was chosen: the server then asks the
			// provider for the repository's own default branch.
			branch?: string,
			roleTag?: string | null,
		) => {
			setIsConnectingOAuth(true);
			setIsOAuthForProjectRepo(true);
			try {
				const tagToUse =
					roleTag === null
						? undefined
						: (roleTag ?? (roleTagInput.trim() || undefined));
				const callbackUrl = `${window.location.origin}/api/integrations/github/oauth/callback`;
				const result = await orpcClient.integrations.github.start({
					redirectUri: callbackUrl,
					returnUrl:
						window.location.pathname +
						window.location.search +
						window.location.hash,
					organizationId: project.organizationId ?? null,
					targetType: "project",
					projectId: project.id,
					repositoryUrl: repoUrl,
					repositoryOwner: owner,
					repositoryName: name,
					defaultBranch: branch,
					roleTag: tagToUse,
				});
				setRoleTagInput("");
				openOAuthPopup(result.authorizationUrl, "github-oauth-project");
			} catch (error) {
				toast.error(
					error instanceof Error
						? error.message
						: "Failed to start GitHub connection",
				);
				setIsConnectingOAuth(false);
			}
		},
		[project.id, project.organizationId, openOAuthPopup, roleTagInput],
	);

	const handleAddGitLabRepo = useCallback(
		async (
			repoUrl: string,
			owner: string,
			name: string,
			// Omitted when nothing was chosen: the server then asks the
			// provider for the repository's own default branch.
			branch?: string,
			roleTag?: string | null,
		) => {
			setIsConnectingOAuth(true);
			setIsOAuthForProjectRepo(true);
			try {
				const tagToUse =
					roleTag === null
						? undefined
						: (roleTag ?? (roleTagInput.trim() || undefined));
				const callbackUrl = `${window.location.origin}/api/integrations/gitlab/oauth/callback`;
				const result = await orpcClient.integrations.gitlab.start({
					redirectUri: callbackUrl,
					returnUrl:
						window.location.pathname +
						window.location.search +
						window.location.hash,
					organizationId: project.organizationId ?? null,
					targetType: "project",
					projectId: project.id,
					repositoryUrl: repoUrl,
					repositoryOwner: owner,
					repositoryName: name,
					defaultBranch: branch,
					roleTag: tagToUse,
				});
				setRoleTagInput("");
				openOAuthPopup(result.authorizationUrl, "gitlab-oauth-project");
			} catch (error) {
				toast.error(
					error instanceof Error
						? error.message
						: "Failed to start GitLab connection",
				);
				setIsConnectingOAuth(false);
			}
		},
		[project.id, project.organizationId, openOAuthPopup, roleTagInput],
	);

	const handleReconnect = useCallback(
		(integration: {
			provider: string;
			repositoryUrl?: string | null;
			repositoryOwner: string;
			repositoryName: string;
			defaultBranch?: string | null;
		}) => {
			const url =
				integration.repositoryUrl ??
				`https://${integration.provider === "GITLAB" ? "gitlab" : "github"}.com/${integration.repositoryOwner}/${integration.repositoryName}`;
			// The stored branch wins; without one the server resolves the
			// provider's default rather than this client inventing "main".
			const branch = integration.defaultBranch || undefined;
			if (integration.provider === "GITHUB") {
				handleAddGitHubRepo(
					url,
					integration.repositoryOwner,
					integration.repositoryName,
					branch,
					null,
				);
			} else if (integration.provider === "GITLAB") {
				handleAddGitLabRepo(
					url,
					integration.repositoryOwner,
					integration.repositoryName,
					branch,
					null,
				);
			}
		},
		[handleAddGitHubRepo, handleAddGitLabRepo],
	);

	const handleConnectGitHub = useCallback(async () => {
		setIsConnectingOAuth(true);
		try {
			const callbackUrl = `${window.location.origin}/api/integrations/github/oauth/callback`;
			const result = await orpcClient.integrations.github.start({
				redirectUri: callbackUrl,
				returnUrl:
					window.location.pathname +
					window.location.search +
					window.location.hash,
				organizationId: project.organizationId ?? null,
			});
			openOAuthPopup(result.authorizationUrl, "github-oauth");
		} catch (error) {
			toast.error(
				error instanceof Error
					? error.message
					: "Failed to start GitHub connection",
			);
			setIsConnectingOAuth(false);
		}
	}, [project.organizationId, openOAuthPopup]);

	const handleConnectGitLab = useCallback(async () => {
		setIsConnectingOAuth(true);
		try {
			const callbackUrl = `${window.location.origin}/api/integrations/gitlab/oauth/callback`;
			const result = await orpcClient.integrations.gitlab.start({
				redirectUri: callbackUrl,
				returnUrl:
					window.location.pathname +
					window.location.search +
					window.location.hash,
				organizationId: project.organizationId ?? null,
			});
			openOAuthPopup(result.authorizationUrl, "gitlab-oauth");
		} catch (error) {
			toast.error(
				error instanceof Error
					? error.message
					: "Failed to start GitLab connection",
			);
			setIsConnectingOAuth(false);
		}
	}, [project.organizationId, openOAuthPopup]);

	const handleAddFromGitHubBrowse = useCallback(async () => {
		if (!selectedRepoUrl || !reposData?.repos) {
			return;
		}
		const repo = reposData.repos.find((r) => r.url === selectedRepoUrl);
		if (!repo) {
			return;
		}
		// Check if this repo is already connected
		const alreadyConnected = integrationList.some(
			(i) =>
				i.repositoryOwner === repo.owner &&
				i.repositoryName === repo.name &&
				i.provider === "GITHUB",
		);
		if (alreadyConnected) {
			toast.error("This repository is already connected");
			return;
		}

		const hasOAuth = githubStatus?.connected === true;
		const hasGitHubPat = integrationList.some(
			(i) =>
				i.provider === "GITHUB" &&
				"authMethod" in i &&
				i.authMethod === "PAT" &&
				i.status === "ACTIVE",
		);

		// Rolling-deploy compatibility: if an older backend serves a populated repo
		// list without `source`, infer PAT when the project has active PAT integrations and no OAuth.
		const isPatSource =
			reposData?.source === "pat" ||
			(reposData?.source === undefined && !hasOAuth && hasGitHubPat);

		if (isPatSource) {
			setIsConnectingBrowse(true);
			try {
				await orpcClient.projects.repositoryIntegrations.connect({
					projectId: project.id,
					organizationId: project.organizationId ?? null,
					provider: "GITHUB",
					authMethod: "PAT",
					repositoryUrl: repo.url,
					repositoryOwner: repo.owner,
					repositoryName: repo.name,
					defaultBranch: repo.defaultBranch || undefined,
					roleTag: roleTagInput.trim() || undefined,
					sourceIntegrationId: reposData?.sourceIntegrationId,
				});
				toast.success("Repository connected!");
				setSelectedRepoUrl("");
				setRoleTagInput("");
				setIsAddingRepo(false);
				invalidateAll();
				return;
			} catch (error) {
				const err = error as {
					code?: string;
					status?: number;
					data?: { reason?: string };
				};
				const isConflict =
					err?.code === "CONFLICT" || err?.status === 409;

				// Only fall through to OAuth on credential validation errors
				const isCredentialError =
					err?.data?.reason === PAT_INVALID_REASON ||
					(error instanceof Error &&
						(error.message.includes("Invalid PAT") ||
							error.message.includes("No stored") ||
							error.message.includes("PAT is required")));

				if (isConflict || !isCredentialError) {
					toast.error(
						error instanceof Error
							? error.message
							: "Failed to connect repository",
					);
					return;
				}

				// In case the PAT is expired or lacks access, fallback is OAuth
			} finally {
				setIsConnectingBrowse(false);
			}
		}

		// Fallback to OAuth sign-in flow (or default when not served via PAT)
		handleAddGitHubRepo(
			repo.url,
			repo.owner,
			repo.name,
			repo.defaultBranch || undefined,
		);
	}, [
		selectedRepoUrl,
		reposData,
		integrationList,
		githubStatus,
		handleAddGitHubRepo,
		project.id,
		project.organizationId,
		roleTagInput,
		invalidateAll,
	]);

	/**
	 * GitLab picker confirm.
	 *
	 * GitLab repos can only be attached through the OAuth start endpoint
	 * (`connect` rejects authMethod OAUTH by design), and that endpoint always
	 * returns an authorization URL — so each repo costs one popup. Adding a
	 * whole multi-selection would fire popups in a loop and be blocked. We take
	 * the first not-yet-connected repo and say so plainly rather than silently
	 * dropping the rest.
	 */
	const handleGitLabPickerConfirm = useCallback(
		(repos: GitLabProject[]) => {
			setShowGitLabPicker(false);
			// The picker's `repo.name` is GitLab's `path_with_namespace` (the
			// full path, e.g. "group/subgroup/repo"), but a connected
			// integration's stored `repositoryName` is now the bare slug
			// (e.g. "repo") — a row created before that normalization may
			// still carry the legacy full-path form. Match either shape so an
			// already-connected repo (old or new row) isn't shown as fresh.
			const fresh = repos.filter(
				(repo) =>
					!integrationList.some(
						(i) =>
							i.provider === "GITLAB" &&
							i.repositoryOwner === repo.owner &&
							(i.repositoryName === repo.name ||
								`${i.repositoryOwner}/${i.repositoryName}` ===
									repo.name),
					),
			);
			if (fresh.length === 0) {
				if (repos.length > 0) {
					toast.error("Those repositories are already connected");
				}
				return;
			}
			const [first, ...rest] = fresh;
			if (rest.length > 0) {
				toast.info(
					`Adding ${first.fullName}. GitLab repositories are authorized one at a time — add the other ${rest.length} after this one finishes.`,
				);
			}
			handleAddGitLabRepo(
				first.htmlUrl,
				first.owner,
				first.name,
				first.defaultBranch || undefined,
				first.roleTag || undefined,
			);
		},
		[integrationList, handleAddGitLabRepo],
	);

	/**
	 * Azure DevOps picker confirm. The picker persists one integration per
	 * selected repo itself (PAT auth via `connect`) when given a `projectId`,
	 * so there is nothing to write here — just pick up what it created.
	 */
	const handleAdoPickerConfirm = useCallback(() => {
		setShowAdoPicker(false);
		invalidateAll();
	}, [invalidateAll]);

	const handleBitbucketPickerConfirm = useCallback(() => {
		setShowBitbucketPicker(false);
		invalidateAll();
	}, [invalidateAll]);

	const handleAddFromManualUrl = useCallback(() => {
		const url = manualRepoUrl.trim();
		if (!url) {
			return;
		}
		const provider = detectProvider(url);
		const parsed = parseRepoFromUrl(url);
		if (!parsed) {
			toast.error(
				"Could not parse repository URL. Use format: https://github.com/owner/repo, https://gitlab.com/owner/repo, https://bitbucket.org/workspace/repo, or https://dev.azure.com/org/project/_git/repo",
			);
			return;
		}
		// Check duplicate (include provider — same repo on different providers is valid)
		const alreadyConnected = integrationList.some(
			(i) =>
				i.repositoryOwner === parsed.owner &&
				i.repositoryName === parsed.name &&
				i.provider === provider,
		);
		if (alreadyConnected) {
			toast.error("This repository is already connected");
			return;
		}
		if (provider === "GITHUB") {
			handleAddGitHubRepo(url, parsed.owner, parsed.name);
		} else if (provider === "GITLAB") {
			handleAddGitLabRepo(url, parsed.owner, parsed.name);
		} else if (provider === "AZURE_DEVOPS") {
			// Pre-fill the PAT form with the URL
			setAdoRepoUrl(url);
			setAdoOrganization(parsed.owner);
			setShowPatForm(true);
			setManualRepoUrl("");
		} else if (provider === "BITBUCKET") {
			setBitbucketInitialSearch(`${parsed.owner}/${parsed.name}`);
			setShowBitbucketPicker(true);
			setManualRepoUrl("");
		} else {
			toast.error("Unsupported repository provider");
		}
	}, [
		manualRepoUrl,
		integrationList,
		handleAddGitHubRepo,
		handleAddGitLabRepo,
	]);

	// Connect any provider (Azure DevOps, GitHub, GitLab) with a PAT. Azure DevOps
	// also needs the organization; GitHub/GitLab need only the URL + token. A
	// scoped PAT is the reliable way to pull CI pipeline results from GitHub,
	// since the GitHub App's OAuth token is Contents-scoped and can't read Actions.
	//
	// A GitHub token saved in the credential manager may name one the person
	// already saved for the same account; then nothing is connected yet and
	// the form asks. "Use it" sends `credentialId`, "Save as new" `saveAsNew`.
	const handleConnectPat = useCallback(
		async (followUp?: { credentialId: string } | { saveAsNew: true }) => {
			const url = adoRepoUrl.trim();
			if ((!patValue.trim() && !followUp) || !url) {
				toast.error("Enter the repository URL and access token.");
				return;
			}

			const provider = detectProvider(url);
			const parsed = parseRepoFromUrl(url);
			if (!provider || !parsed) {
				toast.error("Unsupported or unparseable repository URL");
				return;
			}
			if (provider === "AZURE_DEVOPS" && !adoOrganization.trim()) {
				toast.error("Organization name is required for Azure DevOps");
				return;
			}

			const savesCredential =
				credentialManagerEnabled &&
				provider === "GITHUB" &&
				savePatAsCredential;
			const usesCredentialId =
				followUp && "credentialId" in followUp
					? followUp.credentialId
					: undefined;

			setIsSubmittingPat(true);
			try {
				const result =
					await orpcClient.projects.repositoryIntegrations.connect({
						projectId: project.id,
						organizationId: project.organizationId ?? null,
						provider,
						authMethod: "PAT",
						repositoryUrl: url,
						repositoryOwner: parsed.owner,
						repositoryName: parsed.name,
						...(usesCredentialId
							? { credentialId: usesCredentialId }
							: { pat: patValue }),
						...(savesCredential && !usesCredentialId
							? {
									saveCredential: {
										label:
											patCredentialLabel.trim() ||
											undefined,
										saveAsNew: Boolean(
											followUp && "saveAsNew" in followUp,
										),
										confirmFineGrainedPermissions:
											patPermissionsConfirmed,
									},
								}
							: {}),
						roleTag: roleTagInput.trim() || undefined,
						...(provider === "AZURE_DEVOPS"
							? { azureOrganization: adoOrganization.trim() }
							: {}),
					});

				if (
					"existingCredential" in result &&
					result.existingCredential
				) {
					setExistingSavedToken(result.existingCredential);
					return;
				}

				toast.success("Repository connected!");
				setExistingSavedToken(null);
				setPatTokenCheck(null);
				setPatPermissionsConfirmed(false);
				setPatCredentialLabel("");
				setShowPatForm(false);
				setPatValue("");
				setRoleTagInput("");
				setAdoOrganization("");
				setAdoRepoUrl("");
				setIsAddingRepo(false);
				invalidateAll();
			} catch (error) {
				const refusal = readGitHubTokenRefusal(error);
				if (refusal) {
					setPatTokenCheck(refusal);
					return;
				}
				toast.error(
					error instanceof Error
						? error.message
						: "Failed to connect repository",
				);
			} finally {
				setIsSubmittingPat(false);
			}
		},
		[
			project.id,
			project.organizationId,
			patValue,
			roleTagInput,
			adoOrganization,
			adoRepoUrl,
			invalidateAll,
			credentialManagerEnabled,
			savePatAsCredential,
			patCredentialLabel,
			patPermissionsConfirmed,
		],
	);

	// ── Derived state ────────────────────────────────────────────────
	const hasRepos = integrationList.length > 0;

	// ═════════════════════════════════════════════════════════════════
	// RENDER
	// ═════════════════════════════════════════════════════════════════

	return (
		<Card
			id={REPOSITORY_SETTINGS_ANCHOR_ID}
			className="border-foreground/10 col-span-full"
		>
			<CardHeader>
				<div className="flex items-center gap-3">
					<div className="rounded-lg bg-gradient-to-br from-gray-500/20 to-gray-600/20 p-2">
						<CodeIcon className="size-4 text-gray-500" />
					</div>
					<div className="flex-1">
						<CardTitle className="text-base">
							Repositories
						</CardTitle>
						<CardDescription>
							Connect GitHub, GitLab, Azure DevOps or Bitbucket
							repositories for AI-powered code analysis.
						</CardDescription>
					</div>
					{canManageIntegrations && !isAddingRepo && (
						<Button
							variant="outline"
							size="sm"
							onClick={() => setIsAddingRepo(true)}
						>
							<PlusIcon className="mr-1 h-3 w-3" />
							Add Repository
						</Button>
					)}
				</div>
			</CardHeader>

			<CardContent className="space-y-4">
				{/* ── Connected repositories list ─────────────────── */}
				{hasRepos ? (
					<div className="space-y-2">
						{statusUnavailable && (
							<p
								className="text-xs text-muted-foreground"
								role="status"
							>
								Couldn't load current repository status —
								showing the last known state may be unavailable.
								Try refreshing.
							</p>
						)}
						{integrationList.map((integration) => {
							const isLegacy =
								"isLegacy" in integration &&
								integration.isLegacy === true;
							// The configured branch only travels on canonical
							// `list` rows. Project-payload fallback rows (rendered
							// before the list resolves, or if it fails) lack it.
							const rowBranch =
								"defaultBranch" in integration &&
								typeof integration.defaultBranch === "string"
									? integration.defaultBranch
									: null;
							// Gate Edit/Reconnect on a known branch so we can never
							// silently reset the monitored branch to "main" (FR-5).
							const branchKnown = rowBranch !== null;
							return (
								<IntegrationStatusRow
									key={integration.id}
									integration={integration}
									syncHealth={
										syncHealthByIntegrationId.get(
											integration.id,
										) ?? null
									}
									indexingJob={findJobForSource(
										runningJobs,
										"repositoryIntegration",
										integration.id,
									)}
									projectId={project.id}
									organizationId={
										project.organizationId ?? null
									}
									onAttached={invalidateAll}
									credentialManagerEnabled={
										credentialManagerEnabled
									}
									statusUnavailable={statusUnavailable}
									canManageIntegrations={
										canManageIntegrations
									}
									isLegacy={isLegacy}
									onTagLegacy={
										isLegacy &&
										project.repositoryUrl &&
										(integration.provider === "GITHUB" ||
											integration.provider === "GITLAB")
											? (roleTag) =>
													(integration.provider ===
														"GITHUB"
														? handleAddGitHubRepo
														: handleAddGitLabRepo)(
														project.repositoryUrl as string,
														integration.repositoryOwner,
														integration.repositoryName,
														undefined,
														roleTag,
													)
											: undefined
									}
									branchKnown={branchKnown}
									hasLegacyIndexRecord={hasLegacyIndexRecord}
									codeSearchMode={codeSearchMode}
									onReindex={(mode) =>
										reindexMutation.mutate({
											integrationId: integration.id,
											mode,
										})
									}
									onCancelReindex={() =>
										cancelReindexMutation.mutate(
											integration.id,
										)
									}
									isReindexing={
										reindexMutation.isPending &&
										reindexMutation.variables
											?.integrationId === integration.id
									}
									isCancellingReindex={
										cancelReindexMutation.isPending &&
										cancelReindexMutation.variables ===
											integration.id
									}
									onReconnect={() =>
										handleReconnect(integration)
									}
									onEdit={() => {
										if (rowBranch) {
											setEditTarget({
												id: integration.id,
												repositoryOwner:
													integration.repositoryOwner,
												repositoryName:
													integration.repositoryName,
												defaultBranch: rowBranch,
												provider: integration.provider,
											});
										}
									}}
									onDisconnect={() =>
										isLegacy
											? clearLegacyRepoMutation.mutate()
											: disconnectIntegrationMutation.mutate(
													integration.id,
												)
									}
									isDisconnecting={
										isLegacy
											? clearLegacyRepoMutation.isPending
											: disconnectIntegrationMutation.isPending
									}
								/>
							);
						})}
					</div>
				) : !isAddingRepo ? (
					<div className="rounded-lg border border-dashed p-6 text-center">
						<CodeIcon className="mx-auto h-8 w-8 text-muted-foreground/50 mb-2" />
						<p className="text-sm text-muted-foreground mb-3">
							{canManageIntegrations ? (
								"No repositories connected. Add a repository to enable AI code analysis."
							) : (
								<>
									No repositories connected. A project admin
									or owner can configure this — see{" "}
									<a
										href={membersPath}
										className="underline underline-offset-4 hover:text-foreground"
									>
										project members
									</a>
									.
								</>
							)}
						</p>
						{canManageIntegrations && (
							<Button
								variant="outline"
								size="sm"
								onClick={() => setIsAddingRepo(true)}
							>
								<PlusIcon className="mr-1 h-3 w-3" />
								Add Repository
							</Button>
						)}
					</div>
				) : null}

				{/* ── Add repository section ──────────────────────── */}
				{isAddingRepo && canManageIntegrations && (
					<div className="space-y-4 rounded-lg border p-4 bg-muted/20">
						<div className="flex items-center justify-between">
							<span className="text-sm font-medium">
								Add Repository
							</span>
							<Tooltip>
								<TooltipTrigger asChild>
									<Button
										variant="ghost"
										size="sm"
										onClick={() => {
											setIsAddingRepo(false);
											setSelectedRepoUrl("");
											setManualRepoUrl("");
											setShowPatForm(false);
										}}
										aria-label="Cancel adding repository"
									>
										<XIcon className="h-4 w-4" />
									</Button>
								</TooltipTrigger>
								<TooltipContent>
									{t("repositoryCancelAdd")}
								</TooltipContent>
							</Tooltip>
						</div>

						{/* GitHub browse */}
						{canBrowseGitHub && (
							<div className="space-y-3 rounded-lg border p-3 bg-card">
								<div className="flex items-center gap-2">
									<GithubIcon className="h-4 w-4 text-muted-foreground" />
									<Label className="text-xs font-medium">
										Browse GitHub Repositories
									</Label>
								</div>
								{isLoadingRepos ? (
									<div className="flex items-center gap-2 text-sm text-muted-foreground py-2">
										<Loader2Icon className="h-4 w-4 animate-spin" />
										Loading repositories...
									</div>
								) : reposData?.error ? (
									<div className="flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
										<AlertTriangleIcon className="h-4 w-4 shrink-0" />
										<span>{reposData.error}</span>
									</div>
								) : (
									<div className="flex gap-2">
										<Select
											value={selectedRepoUrl}
											onValueChange={setSelectedRepoUrl}
										>
											<SelectTrigger className="flex-1">
												<SelectValue placeholder="Select a repository" />
											</SelectTrigger>
											<SelectContent className="max-h-60 overflow-y-auto">
												{reposData?.repos.map(
													(repo) => (
														<SelectItem
															key={repo.id}
															value={repo.url}
														>
															<div className="flex items-center gap-2">
																<span className="font-medium">
																	{
																		repo.fullName
																	}
																</span>
																{repo.private && (
																	<span className="text-xs text-muted-foreground">
																		(private)
																	</span>
																)}
															</div>
														</SelectItem>
													),
												)}
											</SelectContent>
										</Select>
										<Input
											type="text"
											placeholder="Role tag (e.g. Legacy)"
											className="h-9 text-xs w-36"
											maxLength={50}
											value={roleTagInput}
											onChange={(e) =>
												setRoleTagInput(e.target.value)
											}
										/>
										<Tooltip>
											<TooltipTrigger asChild>
												<Button
													size="sm"
													onClick={
														handleAddFromGitHubBrowse
													}
													disabled={
														isConnectingOAuth ||
														isConnectingBrowse ||
														!selectedRepoUrl
													}
												>
													{isConnectingOAuth ||
													isConnectingBrowse ? (
														<Loader2Icon className="h-4 w-4 animate-spin" />
													) : (
														"Add"
													)}
												</Button>
											</TooltipTrigger>
											<TooltipContent>
												{t("repositoryAddFromBrowse")}
											</TooltipContent>
										</Tooltip>
									</div>
								)}
							</div>
						)}

						{/* Connect GitHub (if not available) */}
						{!canBrowseGitHub && (
							<div className="rounded-lg border border-dashed p-3">
								<div className="flex items-center justify-between">
									<div className="flex items-center gap-2">
										<GithubIcon className="h-4 w-4 text-muted-foreground" />
										<span className="text-sm">
											Connect GitHub to browse
											repositories
										</span>
									</div>
									<Tooltip>
										<TooltipTrigger asChild>
											<Button
												variant="outline"
												size="sm"
												onClick={handleConnectGitHub}
												disabled={isConnectingOAuth}
											>
												{isConnectingOAuth ? (
													<Loader2Icon className="mr-2 h-4 w-4 animate-spin" />
												) : (
													<GithubIcon className="mr-2 h-4 w-4" />
												)}
												Connect
											</Button>
										</TooltipTrigger>
										<TooltipContent>
											{t("repositoryConnectGithub")}
										</TooltipContent>
									</Tooltip>
								</div>
							</div>
						)}

						{/* GitLab browse. Before #2196 the not-connected state
						    below was the only GitLab affordance here: it
						    promised "connect to browse", and once you connected
						    it simply vanished with no browser behind it. */}
						{gitlabConnectionState === "connected" ? (
							<div className="rounded-lg border p-3 bg-card">
								<div className="flex items-center justify-between">
									<div className="flex items-center gap-2">
										<GitLabIcon className="h-4 w-4 text-muted-foreground" />
										<Label className="text-xs font-medium">
											Browse GitLab Repositories
										</Label>
									</div>
									<Button
										variant="outline"
										size="sm"
										onClick={() =>
											setShowGitLabPicker(true)
										}
										disabled={isConnectingOAuth}
									>
										Browse
									</Button>
								</div>
							</div>
						) : gitlabConnectionState === "needs-reconnect" ? (
							<div className="rounded-lg border border-destructive/50 p-3">
								<div className="flex items-center justify-between">
									<div className="flex items-center gap-2">
										<AlertTriangleIcon
											className="h-4 w-4 text-destructive"
											aria-hidden="true"
										/>
										<span className="text-sm">
											Reconnect GitLab to browse
											repositories
										</span>
									</div>
									<Button
										variant="outline"
										size="sm"
										onClick={handleConnectGitLab}
										disabled={isConnectingOAuth}
									>
										{isConnectingOAuth ? (
											<Loader2Icon className="mr-2 h-4 w-4 animate-spin" />
										) : (
											<GitLabIcon className="mr-2 h-4 w-4" />
										)}
										Reconnect GitLab
									</Button>
								</div>
							</div>
						) : (
							<div className="rounded-lg border border-dashed p-3">
								<div className="flex items-center justify-between">
									<div className="flex items-center gap-2">
										<GitLabIcon className="h-4 w-4 text-muted-foreground" />
										<span className="text-sm">
											Connect GitLab to browse
											repositories
										</span>
									</div>
									<Tooltip>
										<TooltipTrigger asChild>
											<Button
												variant="outline"
												size="sm"
												onClick={handleConnectGitLab}
												disabled={isConnectingOAuth}
											>
												{isConnectingOAuth ? (
													<Loader2Icon className="mr-2 h-4 w-4 animate-spin" />
												) : (
													<GitLabIcon className="mr-2 h-4 w-4" />
												)}
												Connect
											</Button>
										</TooltipTrigger>
										<TooltipContent>
											{t("repositoryConnectGitlab")}
										</TooltipContent>
									</Tooltip>
								</div>
							</div>
						)}

						{/* Azure DevOps browse. No connected-state check: the
						    picker collects the PAT itself, the same way it does
						    during project setup. */}
						<div className="rounded-lg border p-3 bg-card">
							<div className="flex items-center justify-between">
								<div className="flex items-center gap-2">
									<AzureDevOpsIcon className="h-4 w-4 text-muted-foreground" />
									<Label className="text-xs font-medium">
										Browse Azure DevOps Repositories
									</Label>
								</div>
								<Button
									variant="outline"
									size="sm"
									onClick={() => setShowAdoPicker(true)}
									disabled={isConnectingOAuth}
								>
									Browse
								</Button>
							</div>
						</div>

						<div className="rounded-lg border p-3 bg-card">
							<div className="flex items-center justify-between">
								<div className="flex items-center gap-2">
									<BitbucketIcon className="h-4 w-4 text-muted-foreground" />
									<Label className="text-xs font-medium">
										Browse Bitbucket Repositories
									</Label>
								</div>
								<Button
									variant="outline"
									size="sm"
									onClick={() => setShowBitbucketPicker(true)}
									disabled={isConnectingOAuth}
								>
									Browse
								</Button>
							</div>
						</div>

						{/* Divider */}
						<div
							className="flex items-center gap-3"
							aria-hidden="true"
						>
							<span className="h-px flex-1 bg-border" />
							<span className="text-xs uppercase text-muted-foreground">
								or enter URL directly
							</span>
							<span className="h-px flex-1 bg-border" />
						</div>

						{/* Manual URL entry */}
						<div className="space-y-3 rounded-lg border p-3 bg-card">
							<Label className="text-xs text-muted-foreground">
								Repository URL (GitHub, GitLab, Azure DevOps or
								Bitbucket)
							</Label>
							<div className="flex gap-2">
								<Input
									type="url"
									placeholder="https://github.com/org/repo"
									className="font-mono text-sm flex-1"
									value={manualRepoUrl}
									onChange={(e) =>
										setManualRepoUrl(e.target.value)
									}
								/>
								<Input
									type="text"
									placeholder="Role tag (e.g. Legacy)"
									className="h-9 text-xs w-36"
									maxLength={50}
									value={roleTagInput}
									onChange={(e) =>
										setRoleTagInput(e.target.value)
									}
								/>
								<Tooltip>
									<TooltipTrigger asChild>
										<Button
											size="sm"
											onClick={handleAddFromManualUrl}
											disabled={
												isConnectingOAuth ||
												!manualRepoUrl.trim()
											}
										>
											{isConnectingOAuth ? (
												<Loader2Icon className="h-4 w-4 animate-spin" />
											) : (
												"Add"
											)}
										</Button>
									</TooltipTrigger>
									<TooltipContent>
										{t("repositoryAddFromUrl")}
									</TooltipContent>
								</Tooltip>
							</div>
						</div>

						{/* Connect with a token (PAT) — Azure DevOps, GitHub, or GitLab */}
						{showPatForm &&
							(() => {
								const patProvider = detectProvider(adoRepoUrl);
								const isAdo = patProvider === "AZURE_DEVOPS";
								const hint =
									patProvider === "GITHUB"
										? "GitHub: a classic PAT with 'repo', or a fine-grained token with Contents: Read + Actions: Read (Actions: Read is required to pull CI pipeline results)."
										: patProvider === "GITLAB"
											? "GitLab: a token with 'read_api' scope."
											: isAdo
												? "Azure DevOps: Code (Read); add Test Management (Read) to pull pipeline results."
												: "Paste a GitHub, GitLab, Azure DevOps or Bitbucket repository URL above.";
								return (
									<div className="rounded-lg border p-3 bg-card space-y-3">
										<div className="flex items-center justify-between">
											<div className="flex items-center gap-2">
												<KeyIcon className="h-4 w-4" />
												<span className="text-sm font-medium">
													Connect with a token (PAT)
												</span>
											</div>
											<Tooltip>
												<TooltipTrigger asChild>
													<Button
														variant="ghost"
														size="sm"
														onClick={() =>
															setShowPatForm(
																false,
															)
														}
														aria-label="Close PAT form"
													>
														<XIcon className="h-4 w-4" />
													</Button>
												</TooltipTrigger>
												<TooltipContent>
													{t(
														"repositoryClosePatForm",
													)}
												</TooltipContent>
											</Tooltip>
										</div>
										<div>
											<Label className="text-xs text-muted-foreground mb-1 block">
												Repository URL
											</Label>
											<Input
												type="url"
												placeholder="https://github.com/org/repo, https://gitlab.com/group/repo, or https://dev.azure.com/org/project/_git/repo"
												value={adoRepoUrl}
												onChange={(e) =>
													setAdoRepoUrl(
														e.target.value,
													)
												}
												className="text-sm font-mono"
											/>
										</div>
										{isAdo && (
											<div>
												<Label className="text-xs text-muted-foreground mb-1 block">
													Organization name
												</Label>
												<Input
													placeholder="my-organization"
													value={adoOrganization}
													onChange={(e) =>
														setAdoOrganization(
															e.target.value,
														)
													}
													className="text-sm"
												/>
											</div>
										)}
										<div>
											<Label className="text-xs text-muted-foreground mb-1 block">
												Role Tag (optional)
											</Label>
											<Input
												type="text"
												placeholder="Role tag (e.g. Legacy, Primary, Auth Service)"
												maxLength={50}
												value={roleTagInput}
												onChange={(e) =>
													setRoleTagInput(
														e.target.value,
													)
												}
												className="text-sm"
											/>
										</div>
										<div>
											<Label className="text-xs text-muted-foreground mb-1 block">
												Personal Access Token
											</Label>
											<Input
												type="password"
												placeholder="Paste your token here"
												value={patValue}
												onChange={(e) => {
													setPatValue(e.target.value);
													setExistingSavedToken(null);
													setPatTokenCheck(null);
													setPatPermissionsConfirmed(
														false,
													);
												}}
												className="text-sm font-mono"
											/>
										</div>
										{credentialManagerEnabled &&
										patProvider === "GITHUB" ? (
											<SaveInCredentialManagerFields
												save={savePatAsCredential}
												onSaveChange={(next) => {
													setSavePatAsCredential(
														next,
													);
													setExistingSavedToken(null);
												}}
												label={patCredentialLabel}
												onLabelChange={
													setPatCredentialLabel
												}
												disabled={isSubmittingPat}
											/>
										) : null}
										{patTokenCheck ? (
											<GitHubTokenChecklist
												refusal={patTokenCheck}
												confirmed={
													patPermissionsConfirmed
												}
												onConfirmedChange={
													setPatPermissionsConfirmed
												}
											/>
										) : null}
										{existingSavedToken ? (
											<SavedTokenReusePrompt
												existing={existingSavedToken}
												busy={isSubmittingPat}
												onUse={() =>
													void handleConnectPat({
														credentialId:
															existingSavedToken.id,
													})
												}
												onSaveAsNew={() =>
													void handleConnectPat({
														saveAsNew: true,
													})
												}
											/>
										) : null}
										<Tooltip>
											<TooltipTrigger asChild>
												<Button
													size="sm"
													onClick={() =>
														void handleConnectPat()
													}
													disabled={
														isSubmittingPat ||
														!patValue.trim() ||
														needsGitHubTokenConfirmation(
															patTokenCheck,
															patPermissionsConfirmed,
														) ||
														!adoRepoUrl.trim() ||
														(isAdo &&
															!adoOrganization.trim())
													}
												>
													{isSubmittingPat ? (
														<Loader2Icon className="mr-2 h-4 w-4 animate-spin" />
													) : null}
													Test & Connect
												</Button>
											</TooltipTrigger>
											<TooltipContent>
												{t("repositoryTestConnectPat")}
											</TooltipContent>
										</Tooltip>
										<p className="text-xs text-muted-foreground">
											{hint}
										</p>
									</div>
								);
							})()}

						{/* Show PAT connect button if not already shown */}
						{!showPatForm && (
							<Button
								variant="ghost"
								size="sm"
								onClick={() => setShowPatForm(true)}
								className="w-full"
							>
								<KeyIcon className="mr-2 h-4 w-4" />
								Connect with a token (PAT)
							</Button>
						)}
					</div>
				)}

				{/* ── How AI agents search code ─────────────────── */}
				{hasRepos && (
					<CodeSearchModeSetting
						projectId={project.id}
						organizationId={project.organizationId ?? null}
					/>
				)}

				<p className="text-xs text-muted-foreground">
					AI agents use connected repositories for code analysis and
					document generation across all repos.
				</p>
			</CardContent>

			{editTarget && (
				<EditRepositoryBranchDialog
					open
					onOpenChange={(open) => {
						if (!open) {
							setEditTarget(null);
						}
					}}
					integration={editTarget}
					projectId={project.id}
					organizationId={project.organizationId ?? null}
					onSaved={invalidateAll}
				/>
			)}

			<GitLabProjectPicker
				open={showGitLabPicker}
				onOpenChange={setShowGitLabPicker}
				organizationId={project.organizationId ?? null}
				projectId={project.id}
				onConfirm={handleGitLabPickerConfirm}
			/>

			<AzureDevOpsPatRepoPicker
				open={showAdoPicker}
				onOpenChange={setShowAdoPicker}
				organizationId={project.organizationId ?? null}
				projectId={project.id}
				onConfirm={handleAdoPickerConfirm}
			/>

			<BitbucketRepoPicker
				open={showBitbucketPicker}
				onOpenChange={(open) => {
					setShowBitbucketPicker(open);
					if (!open) {
						setBitbucketInitialSearch("");
					}
				}}
				organizationId={project.organizationId ?? null}
				projectId={project.id}
				otherTags={(integrations?.integrations ?? [])
					.map((i) => i.roleTag)
					.filter((tag): tag is string => Boolean(tag))}
				initialSearchQuery={bitbucketInitialSearch}
				onConfirm={handleBitbucketPickerConfirm}
			/>
		</Card>
	);
}

// ─────────────────────────────────────────────────────────────────────
// Integration status row
// ─────────────────────────────────────────────────────────────────────

export function IntegrationStatusRow({
	integration,
	projectId,
	organizationId,
	statusUnavailable,
	canManageIntegrations,
	onReconnect,
	onEdit,
	onDisconnect,
	isDisconnecting,
	isLegacy,
	onTagLegacy,
	hasLegacyIndexRecord,
	branchKnown = true,
	codeSearchMode = "OFF",
	onReindex,
	onCancelReindex,
	isReindexing = false,
	isCancellingReindex = false,
	indexingJob,
	syncHealth = null,
	onAttached,
	credentialManagerEnabled = false,
}: {
	integration: {
		id: string;
		status: string;
		provider: string;
		repositoryOwner: string;
		repositoryName: string;
		/**
		 * The status writer's own explanation (which probe failed, which HTTP
		 * status, what to do). The fixed per-status hint above says the remedy
		 * category; this names the actual cause. Absent on project-payload
		 * fallback rows.
		 */
		lastError?: string | null;
		roleTag?: string | null;
		description?: string | null;
		codeIndex?: (CodeIndexDetails & { filesIndexed: number }) | null;
		/**
		 * Whether AI code search may search, read and index this repository.
		 * Absent on project-payload fallback rows; treated as included, the
		 * default for every repository.
		 */
		includedInCodeSearch?: boolean;
		/** The credential-manager credential the repository runs with. */
		credentialId?: string | null;
		/** A separate credential that only posts pull-request reviews. */
		reviewPostingCredentialId?: string | null;
	};
	projectId: string;
	organizationId: string | null;
	statusUnavailable?: boolean;
	canManageIntegrations: boolean;
	onReconnect: () => void;
	onEdit: () => void;
	onDisconnect: () => void;
	isDisconnecting: boolean;
	isLegacy?: boolean;
	onTagLegacy?: (roleTag: string) => void;
	hasLegacyIndexRecord?: boolean;
	/**
	 * Whether the row's configured branch is known. Project-payload fallback
	 * rows (rendered before the canonical list resolves, or if it fails) lack
	 * `defaultBranch`; gating Edit/Reconnect on this prevents silently resetting
	 * the monitored branch to "main" (FR-5). Defaults to `true`.
	 */
	branchKnown?: boolean;
	/**
	 * How AI agents search the project's code. Any mode but Off shows the
	 * "Include in AI code search" switch; RAG also shows the index panel and
	 * the re-index controls.
	 */
	codeSearchMode?: CodeSearchMode;
	onReindex?: (mode: "incremental" | "full") => void;
	onCancelReindex?: () => void;
	isReindexing?: boolean;
	isCancellingReindex?: boolean;
	/**
	 * In-flight indexing run for this repo, if any. Passed in rather than
	 * queried here: this row is presentational and its other data (`codeIndex`,
	 * the handlers) arrives the same way, so it stays renderable without a
	 * QueryClient.
	 */
	indexingJob?: JobListItem;
	/**
	 * This repo's pipeline-results sync health (card #2383's follow-through),
	 * joined by the caller from `syncHealth` + this row's integration id. Null
	 * when QA is disabled on this deployment or the repo has never attempted a
	 * sync — both render nothing, not an empty note.
	 */
	syncHealth?: {
		lastFetchedAt: string | Date | null;
		status: string | null;
		lastError: string | null;
		lastErrorKind: string | null;
	} | null;
	/** Called after the attach-PAT dialog successfully rebinds a credential. */
	onAttached?: () => void;
	/**
	 * Whether the organization has the credential manager. Then a GitHub or
	 * GitLab row chooses its credential there instead of offering Reconnect
	 * and the PAT dialog.
	 */
	credentialManagerEnabled?: boolean;
}) {
	const [showFullReindexConfirm, setShowFullReindexConfirm] = useState(false);
	// AC5 (Fizzy #2252): attaching a PAT to the existing row — the no-disconnect
	// remedy for a No-access row and an escape hatch for any credential swap.
	const [patDialogOpen, setPatDialogOpen] = useState(false);
	// Deep link to the GitHub App installation page, shown on No-access GitHub
	// rows when the deployment knows its app slug. Installing the app fixes the
	// root cause directly; absent slug → no button (PAT attach still available).
	const githubAppInstallUrl = process.env.NEXT_PUBLIC_FABRIC_GITHUB_APP_SLUG
		? `https://github.com/apps/${process.env.NEXT_PUBLIC_FABRIC_GITHUB_APP_SLUG}/installations/new`
		: null;
	const meta = getRepoStatusMeta(
		statusUnavailable ? "__UNAVAILABLE__" : integration.status,
	);
	const StatusIcon = meta.icon;

	const ProviderIcon =
		integration.provider === "GITHUB"
			? GithubIcon
			: integration.provider === "GITLAB"
				? GitLabIcon
				: integration.provider === "BITBUCKET"
					? BitbucketIcon
					: AzureDevOpsIcon;

	const isBitbucket = integration.provider === "BITBUCKET";
	const bitbucketConnectionsHref = useContextPath(
		"settings/integrations/providers/BITBUCKET",
	);
	const showBitbucketHint =
		isBitbucket && !isLegacy && integration.status !== "ACTIVE";
	const showBitbucketReconnect =
		showBitbucketHint ||
		(isBitbucket && !isLegacy && Boolean(integration.credentialId));
	const canReconnect =
		!isLegacy &&
		branchKnown &&
		repositoryProviderSupportsReconnect(integration.provider);
	// REPO_UNAVAILABLE means the credential is fine but cannot read THIS
	// repository — reconnecting refreshes the wrong grant and lands back on the
	// same badge, so the menu must not offer it (Disconnect/Edit remain; the
	// hint names the real fix).
	const rowMenuReconnect =
		canReconnect && integration.status !== "REPO_UNAVAILABLE";
	const canEdit = !isLegacy && branchKnown && !isBitbucket;
	const [credentialDialogOpen, setCredentialDialogOpen] = useState(false);
	const [postingCredentialOpen, setPostingCredentialOpen] = useState(false);
	const tReviewPosting = useTranslations(
		"projects.testCases.reviewPostingCredential",
	);
	const [bitbucketDialogOpen, setBitbucketDialogOpen] = useState(false);
	const credentialOrganizationId = organizationId;
	const choosesCredential =
		credentialManagerEnabled &&
		!isLegacy &&
		credentialOrganizationId !== null &&
		(integration.provider === "GITHUB" ||
			integration.provider === "GITLAB" ||
			integration.provider === "AZURE_DEVOPS" ||
			integration.provider === "BITBUCKET");
	const repoLabel = `${integration.repositoryOwner}/${integration.repositoryName}`;

	const [isEditingTag, setIsEditingTag] = useState(false);
	const [editingRoleTagValue, setEditingRoleTagValue] = useState(
		integration.roleTag || "",
	);
	const [isEditingDescription, setIsEditingDescription] = useState(false);
	const [editingDescriptionValue, setEditingDescriptionValue] = useState(
		integration.description || "",
	);
	const descErrorId = useId();
	const editDescriptionRef = useRef<HTMLButtonElement>(null);
	const wasEditingDescription = useRef(false);
	useEffect(() => {
		if (wasEditingDescription.current && !isEditingDescription) {
			editDescriptionRef.current?.focus();
		}
		wasEditingDescription.current = isEditingDescription;
	}, [isEditingDescription]);

	const queryClient = useQueryClient();
	const updateDescriptionMutation = useMutation({
		mutationFn: async ({ description }: { description: string | null }) =>
			orpcClient.projects.repositoryIntegrations.updateDescription({
				integrationId: integration.id,
				projectId,
				description,
				expectedPreviousDescription: integration.description ?? null,
				organizationId: organizationId ?? null,
			}),
		onSuccess: () => {
			toast.success("Repository description updated");
			setIsEditingDescription(false);
			queryClient.invalidateQueries({
				queryKey: ["projects", "repositoryIntegrations"],
			});
		},
		onError: (error) => {
			toast.error(
				error instanceof Error
					? error.message
					: "Failed to update repository description",
			);
		},
	});
	const descriptionError = repositoryDescriptionError(
		editingDescriptionValue,
	);
	const saveDescription = () => {
		if (descriptionError || updateDescriptionMutation.isPending) {
			return;
		}
		const description = editingDescriptionValue.trim() || null;
		updateDescriptionMutation.mutate({ description });
	};
	const updateTagMutation = useMutation({
		mutationFn: async ({ roleTag }: { roleTag: string | null }) =>
			orpcClient.projects.repositoryIntegrations.updateTag({
				integrationId: integration.id,
				projectId,
				roleTag,
				expectedPreviousRoleTag: integration.roleTag ?? null,
				organizationId: organizationId ?? null,
			}),
		onSuccess: () => {
			toast.success("Role tag updated");
			setIsEditingTag(false);
			queryClient.invalidateQueries({
				queryKey: ["projects", "repositoryIntegrations"],
			});
		},
		onError: (error) => {
			toast.error(
				error instanceof Error
					? error.message
					: "Failed to update role tag",
			);
		},
	});

	const saveRoleTag = () => {
		const roleTag = editingRoleTagValue.trim() || null;
		if (isLegacy) {
			setIsEditingTag(false);
			if (roleTag && onTagLegacy) {
				onTagLegacy(roleTag);
			}
			return;
		}
		updateTagMutation.mutate({ roleTag });
	};

	const isIncludedInCodeSearch = integration.includedInCodeSearch ?? true;
	const showCodeSearchInclusion = codeSearchMode !== "OFF" && !isLegacy;
	// The code index exists only in RAG mode, and an excluded repository is
	// never indexed — so its index panel and re-index controls go with it.
	const canIndex =
		codeSearchMode === "RAG" && !isLegacy && isIncludedInCodeSearch;
	const integrationListQueryKey = [
		"projects",
		"repositoryIntegrations",
		"list",
		projectId,
	] as const;
	const inclusionMutation = useMutation({
		mutationFn: (included: boolean) =>
			orpcClient.projects.repositoryIntegrations.updateCodeSearchInclusion(
				{
					projectId,
					integrationId: integration.id,
					organizationId: organizationId ?? null,
					included,
				},
			),
		onMutate: async (included) => {
			await queryClient.cancelQueries({
				queryKey: integrationListQueryKey,
			});
			const previous = queryClient.getQueryData(integrationListQueryKey);
			queryClient.setQueryData(
				integrationListQueryKey,
				(old: { integrations?: Array<{ id: string }> } | undefined) => {
					if (!old?.integrations) {
						return old;
					}
					return {
						...old,
						integrations: old.integrations.map((row) =>
							row.id === integration.id
								? { ...row, includedInCodeSearch: included }
								: row,
						),
					};
				},
			);
			return { previous };
		},
		onError: (error, _included, context) => {
			if (context?.previous !== undefined) {
				queryClient.setQueryData(
					integrationListQueryKey,
					context.previous,
				);
			}
			toast.error(
				error instanceof Error
					? error.message
					: "Failed to update AI code search for this repository",
			);
		},
		onSettled: () => {
			queryClient.invalidateQueries({
				queryKey: ["projects", "repositoryIntegrations"],
			});
			// Which repositories are searchable decides what the capability
			// gates can promise.
			queryClient.invalidateQueries({ queryKey: ["capability-gates"] });
		},
	});

	// Three independent conditions, all required before this row offers a
	// Reconnect button:
	//  - the failure KIND is one reconnecting actually fixes — a missing or
	//    rejected credential, never a missing permission or an SSO requirement
	//    (see `sync-failure-classification.ts`'s module doc);
	//  - `canReconnect` — Azure DevOps (PAT-based) has no in-app reconnect flow
	//    on this page at all, so the note there stays text-only;
	//  - `canManageIntegrations` — the viewer is allowed to PERFORM it. Sync
	//    health is readable at viewer tier (the procedure gates on
	//    `TEST_CASE_READ`), so a viewer legitimately sees this row; offering
	//    them a button that walks an OAuth round trip and ends at a mutation
	//    they cannot authorise is worse than offering nothing. Only the action
	//    is suppressed — the failure sentence still renders, because knowing
	//    the sync is broken is exactly what a viewer should be able to see.
	const syncHealthReconnectFixes =
		canManageIntegrations &&
		canReconnect &&
		(classificationForRawKind(syncHealth?.lastErrorKind)?.reconnectFixes ??
			false);

	const isIndexStateKnown =
		!statusUnavailable &&
		"codeIndex" in integration &&
		integration.codeIndex !== undefined;
	const hasPriorIndex =
		!isIndexStateKnown ||
		hasPriorIndexRecord(integration.codeIndex, hasLegacyIndexRecord);
	// An index run is going: its Job Hub job, or the row itself. A full
	// re-index keeps the row READY while it runs, so the job is what shows
	// it. Nothing may start another run until this one ends or is cancelled.
	const indexRunning =
		!!indexingJob ||
		integration.codeIndex?.status === "INDEXING" ||
		integration.codeIndex?.status === "PENDING";

	return (
		<div className={`rounded-lg border p-3 ${meta.bgColor}`}>
			<div className="flex items-center justify-between">
				<div className="flex items-center gap-3">
					<StatusIcon
						className={`h-4 w-4 ${meta.iconColor}`}
						aria-label={meta.label}
					/>
					<div>
						<div className="flex items-center gap-2">
							<ProviderIcon className="h-3.5 w-3.5 text-muted-foreground" />
							<span className="text-sm">{repoLabel}</span>
							<Badge variant="outline" className="text-xs">
								{integration.provider === "GITHUB"
									? "GitHub"
									: integration.provider === "GITLAB"
										? "GitLab"
										: integration.provider === "BITBUCKET"
											? "Bitbucket"
											: "Azure DevOps"}
							</Badge>
							{isEditingTag ? (
								<div className="flex items-center gap-1.5">
									<Input
										type="text"
										placeholder="Role tag (e.g. Legacy)"
										className="h-6 text-xs w-32"
										maxLength={50}
										value={editingRoleTagValue}
										onChange={(e) =>
											setEditingRoleTagValue(
												e.target.value,
											)
										}
										onKeyDown={(e) => {
											if (e.key === "Enter") {
												saveRoleTag();
											} else if (e.key === "Escape") {
												setIsEditingTag(false);
											}
										}}
									/>
									<Button
										size="sm"
										className="h-6 px-2 text-xs"
										onClick={saveRoleTag}
										disabled={updateTagMutation.isPending}
									>
										Save
									</Button>
									<Button
										size="sm"
										variant="ghost"
										className="h-6 px-1.5 text-xs"
										onClick={() => setIsEditingTag(false)}
									>
										Cancel
									</Button>
								</div>
							) : (
								<div className="flex items-center gap-1">
									<Badge
										variant={
											integration.roleTag
												? "secondary"
												: "outline"
										}
										className="text-xs font-semibold"
									>
										{integration.roleTag || "Untagged"}
									</Badge>
									{canManageIntegrations &&
										!isEditingDescription &&
										(!isLegacy || onTagLegacy) && (
											<Button
												variant="ghost"
												size="sm"
												className="h-5 px-1.5 text-[10px] text-muted-foreground hover:text-foreground"
												onClick={() => {
													setIsEditingTag(true);
													setEditingRoleTagValue(
														integration.roleTag ||
															"",
													);
												}}
											>
												Edit Tag
											</Button>
										)}
									{canManageIntegrations &&
										!isLegacy &&
										!isEditingDescription && (
											<Button
												ref={editDescriptionRef}
												variant="ghost"
												size="sm"
												className="h-5 px-1.5 text-[10px] text-muted-foreground hover:text-foreground"
												onClick={() => {
													setIsEditingDescription(
														true,
													);
													setEditingDescriptionValue(
														integration.description ||
															"",
													);
												}}
											>
												Edit Description
											</Button>
										)}
								</div>
							)}
							<span className="text-xs text-muted-foreground">
								{meta.label}
							</span>
						</div>
						{isEditingDescription ? (
							<div className="mt-1.5 space-y-1">
								<div className="flex items-center gap-1.5">
									<Input
										type="text"
										autoFocus
										placeholder="Short description for AI (optional)"
										aria-label={`Description for ${repoLabel}`}
										aria-invalid={
											descriptionError ? true : undefined
										}
										aria-describedby={
											descriptionError
												? descErrorId
												: undefined
										}
										className="h-7 text-xs flex-1"
										maxLength={REPOSITORY_DESCRIPTION_MAX}
										value={editingDescriptionValue}
										onChange={(e) =>
											setEditingDescriptionValue(
												e.target.value,
											)
										}
										onKeyDown={(e) => {
											if (e.key === "Enter") {
												saveDescription();
											} else if (e.key === "Escape") {
												setIsEditingDescription(false);
											}
										}}
									/>
									<span className="text-xs text-muted-foreground shrink-0">
										{editingDescriptionValue.length}/
										{REPOSITORY_DESCRIPTION_MAX}
									</span>
									<Button
										size="sm"
										className="h-7 px-2 text-xs"
										onClick={saveDescription}
										disabled={
											updateDescriptionMutation.isPending ||
											Boolean(descriptionError)
										}
									>
										Save
									</Button>
									<Button
										size="sm"
										variant="ghost"
										className="h-7 px-1.5 text-xs"
										onClick={() =>
											setIsEditingDescription(false)
										}
									>
										Cancel
									</Button>
								</div>
								{descriptionError && (
									<p
										id={descErrorId}
										className="text-xs text-destructive"
									>
										{descriptionError}
									</p>
								)}
							</div>
						) : (
							integration.description && (
								<p className="text-xs text-muted-foreground break-words mt-0.5">
									{integration.description}
								</p>
							)
						)}
						{meta.hint && (
							<p className="text-xs text-muted-foreground mt-0.5">
								{meta.hint}
							</p>
						)}
						{integration.lastError && (
							// Unclamped: this is the actual cause, the sentence a person
							// triaging needs in full, and a title tooltip would hide the
							// overflow from touch and keyboard users.
							<p className="text-muted-foreground mt-0.5 text-xs break-words">
								{integration.lastError}
							</p>
						)}
						{integration.status === "REPO_UNAVAILABLE" &&
							integration.provider === "GITHUB" &&
							canManageIntegrations &&
							githubAppInstallUrl && (
								// AC5's other half: for an app-less GitHub repo,
								// installing the app fixes the root cause directly —
								// no credential swap needed. Gated on the deploy
								// knowing its app slug.
								<a
									href={githubAppInstallUrl}
									target="_blank"
									rel="noopener noreferrer"
									className="inline-flex items-center gap-1 text-xs text-primary-ink underline underline-offset-2 hover:text-primary-hover"
								>
									Install the GitHub App
									<ExternalLink className="h-3 w-3" />
								</a>
							)}
						{showBitbucketHint && (
							<p className="mt-1 text-muted-foreground text-xs">
								{integration.credentialId ? (
									"Update or replace the saved Bitbucket credential this repository uses, or choose Reconnect."
								) : (
									<>
										The person who connected this repository
										needs to update their Bitbucket
										connection in{" "}
										<Link
											href={bitbucketConnectionsHref}
											className="text-primary-ink underline underline-offset-2 hover:text-primary-hover"
										>
											Connections
										</Link>
										, or someone can choose Reconnect to use
										their own.
									</>
								)}
								{/* No-access rows stop being rechecked after repeated failures. */}
								{integration.status !== "REPO_UNAVAILABLE" &&
									" Fabric checks again within 30 minutes."}
							</p>
						)}
						{/* Pipeline sync health (card #2383): the repo's code-index
						    status above can be green while QA's CI-results pull is
						    failing (e.g. the token lost "Actions: read" but can
						    still read code) — this line is what keeps the two from
						    contradicting each other on the page the QA-tab banner's
						    reconnect link sends people to. */}
						{syncHealth?.status === "FAILED" ? (
							// One compact line; the provider's full answer is
							// behind the icon. Choosing another credential is
							// in the ⋮ menu; Reconnect shows only when it fixes
							// the failure.
							<div className="mt-1 flex flex-wrap items-center gap-2">
								<Popover>
									<PopoverTrigger asChild>
										<button
											type="button"
											className="inline-flex items-center gap-1 rounded text-amber-700 text-xs hover:underline focus-visible:outline-2 focus-visible:outline-ring dark:text-amber-400"
											aria-label={`${pipelineSyncSummary(syncHealth.lastErrorKind)}. Show details`}
										>
											<AlertTriangleIcon
												className="size-3.5 shrink-0"
												aria-hidden="true"
											/>
											{pipelineSyncSummary(
												syncHealth.lastErrorKind,
											)}
										</button>
									</PopoverTrigger>
									<PopoverContent className="w-96 text-sm">
										<p className="font-medium">
											Pipeline sync failing
										</p>
										<p className="mt-1 break-words text-muted-foreground text-xs">
											{syncHealth.lastError ??
												"The provider gave no reason."}
										</p>
										<p className="mt-2 text-muted-foreground text-xs">
											Code search and indexing are not
											affected. QA reads CI results
											through this sync.
										</p>
									</PopoverContent>
								</Popover>
								{syncHealthReconnectFixes && (
									<Button
										type="button"
										size="sm"
										variant="outline"
										className="h-6 px-2 text-xs"
										onClick={onReconnect}
									>
										Reconnect
									</Button>
								)}
							</div>
						) : (
							syncHealth?.lastFetchedAt && (
								<p className="mt-1 text-muted-foreground text-xs">
									Pipeline sync last succeeded{" "}
									{timeAgo(syncHealth.lastFetchedAt)}
								</p>
							)
						)}
						{indexingJob && (
							<div className="mt-1 flex items-center gap-2 text-xs">
								<InlineJobProgress job={indexingJob} />
								{canManageIntegrations && onCancelReindex && (
									<Button
										type="button"
										variant="ghost"
										size="sm"
										className="h-6 gap-1 px-2 text-xs"
										onClick={onCancelReindex}
										disabled={isCancellingReindex}
										aria-label={`Cancel indexing ${repoLabel}`}
									>
										<XIcon
											className="size-3"
											aria-hidden="true"
										/>
										Cancel
									</Button>
								)}
							</div>
						)}
						{showCodeSearchInclusion && (
							<CodeSearchInclusionSwitch
								repoLabel={repoLabel}
								included={isIncludedInCodeSearch}
								canManage={canManageIntegrations}
								isPending={inclusionMutation.isPending}
								onChange={(included) =>
									inclusionMutation.mutate(included)
								}
							/>
						)}
						{canIndex && (
							<CodeIndexDetailsPanel
								projectId={projectId}
								organizationId={organizationId}
								repositoryIntegrationId={integration.id}
								codeIndex={integration.codeIndex ?? null}
								isStateKnown={isIndexStateKnown}
								hasLegacyIndexRecord={hasLegacyIndexRecord}
								canManageIntegrations={canManageIntegrations}
								onReindex={onReindex}
								isReindexing={isReindexing || indexRunning}
								job={indexingJob}
							/>
						)}
					</div>
				</div>
				{canManageIntegrations && (
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<Button
								variant="ghost"
								size="sm"
								className="text-muted-foreground"
								aria-label={`Manage ${repoLabel}`}
							>
								<EllipsisVerticalIcon
									strokeWidth={2.5}
									className="h-4 w-4"
								/>
							</Button>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end" className="w-44">
							{choosesCredential && (
								<DropdownMenuItem
									onClick={() =>
										setCredentialDialogOpen(true)
									}
								>
									<KeyIcon className="mr-2 size-4" />
									Choose credential
								</DropdownMenuItem>
							)}
							{choosesCredential && !isBitbucket && (
								<DropdownMenuItem
									onClick={() =>
										setPostingCredentialOpen(true)
									}
								>
									<KeyIcon className="mr-2 size-4" />
									{tReviewPosting("menuItem")}
								</DropdownMenuItem>
							)}
							{rowMenuReconnect && !choosesCredential && (
								<DropdownMenuItem onClick={onReconnect}>
									<RefreshCwIcon className="mr-2 size-4" />
									Reconnect
								</DropdownMenuItem>
							)}
							{showBitbucketReconnect && (
								<DropdownMenuItem
									onClick={() => setBitbucketDialogOpen(true)}
								>
									<RefreshCwIcon className="mr-2 size-4" />
									Reconnect
								</DropdownMenuItem>
							)}
							{canEdit && (
								<DropdownMenuItem onClick={onEdit}>
									<PencilIcon className="mr-2 size-4" />
									Edit branch
								</DropdownMenuItem>
							)}
							{!isLegacy &&
								!isBitbucket &&
								!choosesCredential && (
									// AC5 (Fizzy #2252): swap this row's credential for a
									// validated PAT without disconnecting — THE remedy for
									// a No-access row.
									<DropdownMenuItem
										onClick={() => setPatDialogOpen(true)}
									>
										<KeyIcon className="mr-2 size-4" />
										Connect with a token (PAT)
									</DropdownMenuItem>
								)}
							{canIndex && (
								<>
									{(canReconnect ||
										canEdit ||
										showBitbucketReconnect ||
										choosesCredential) && (
										<DropdownMenuSeparator />
									)}
									{indexRunning ? (
										<DropdownMenuItem
											onClick={onCancelReindex}
											disabled={isCancellingReindex}
										>
											<XIcon className="mr-2 size-4" />
											Cancel indexing
										</DropdownMenuItem>
									) : (
										<DropdownMenuItem
											onClick={() => {
												if (hasPriorIndex) {
													setShowFullReindexConfirm(
														true,
													);
												} else {
													onReindex?.("full");
												}
											}}
											disabled={isReindexing}
											className={
												hasPriorIndex
													? "text-destructive focus:text-destructive"
													: "text-emerald-700 dark:text-emerald-400 focus:text-emerald-700 dark:focus:text-emerald-400"
											}
										>
											{hasPriorIndex ? (
												<RefreshCwIcon className="mr-2 size-4" />
											) : (
												<PlayIcon className="mr-2 size-4" />
											)}
											{hasPriorIndex
												? "Full re-index"
												: "Index codebase"}
										</DropdownMenuItem>
									)}
								</>
							)}
							{(canReconnect ||
								canEdit ||
								canIndex ||
								(isBitbucket && choosesCredential) ||
								showBitbucketReconnect) && (
								<DropdownMenuSeparator />
							)}
							<DropdownMenuItem
								onClick={onDisconnect}
								disabled={isDisconnecting}
								className="text-destructive focus:text-destructive"
							>
								<TrashIcon className="mr-2 size-4" />
								Disconnect
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				)}
			</div>
			<FullReindexConfirmDialog
				open={showFullReindexConfirm}
				onOpenChange={setShowFullReindexConfirm}
				repoLabel={repoLabel}
				isReindexing={isReindexing}
				onConfirm={() => {
					setShowFullReindexConfirm(false);
					onReindex?.("full");
				}}
			/>
			{credentialDialogOpen &&
				credentialOrganizationId !== null &&
				(integration.provider === "GITHUB" ||
					integration.provider === "GITLAB" ||
					integration.provider === "AZURE_DEVOPS" ||
					integration.provider === "BITBUCKET") && (
					<ChooseRepositoryCredentialDialog
						open
						onOpenChange={setCredentialDialogOpen}
						integration={{
							id: integration.id,
							repositoryOwner: integration.repositoryOwner,
							repositoryName: integration.repositoryName,
							provider: integration.provider,
							credentialId: integration.credentialId ?? null,
						}}
						projectId={projectId}
						organizationId={credentialOrganizationId}
						onSaved={() => onAttached?.()}
					/>
				)}
			{postingCredentialOpen &&
				credentialOrganizationId !== null &&
				(integration.provider === "GITHUB" ||
					integration.provider === "GITLAB" ||
					integration.provider === "AZURE_DEVOPS") && (
					<ChooseReviewPostingCredentialDialog
						open
						onOpenChange={setPostingCredentialOpen}
						integration={{
							id: integration.id,
							repositoryOwner: integration.repositoryOwner,
							repositoryName: integration.repositoryName,
							provider: integration.provider,
							reviewPostingCredentialId:
								integration.reviewPostingCredentialId ?? null,
						}}
						projectId={projectId}
						organizationId={credentialOrganizationId}
						onSaved={() => onAttached?.()}
					/>
				)}
			{bitbucketDialogOpen && (
				<ReconnectBitbucketDialog
					open
					onOpenChange={setBitbucketDialogOpen}
					integration={{
						id: integration.id,
						repositoryOwner: integration.repositoryOwner,
						repositoryName: integration.repositoryName,
						credentialId: integration.credentialId ?? null,
					}}
					projectId={projectId}
					onSaved={() => onAttached?.()}
				/>
			)}
			{patDialogOpen && (
				<AttachRepositoryPatDialog
					open
					onOpenChange={setPatDialogOpen}
					integration={{
						id: integration.id,
						repositoryOwner: integration.repositoryOwner,
						repositoryName: integration.repositoryName,
						provider: integration.provider,
						status: integration.status,
					}}
					projectId={projectId}
					onSaved={() => onAttached?.()}
				/>
			)}
		</div>
	);
}

// ─────────────────────────────────────────────────────────────────────
// Code index status
// ─────────────────────────────────────────────────────────────────────

/**
 * Honest, user-facing description of the project's code index in RAG mode.
 * Deliberately carries no deployment internals (no env-var names, no worker
 * instructions). Colours are design tokens only. RAG mode has no live-search
 * fallback, so no state promises one.
 *
 * `indexStatus` crosses an API boundary as a widened string, so unknown values
 * read as "not indexed yet". A pending or errored status lookup is reported
 * honestly ("checking" / "couldn't check") rather than being mistaken for an
 * unindexed project.
 */
function getCodeIndexStatusMeta({
	isPending,
	isError,
	indexStatus,
	filesIndexed,
}: {
	isPending: boolean;
	isError: boolean;
	indexStatus: string | undefined;
	filesIndexed: number;
}): { icon: LucideIcon; iconColor: string; spin?: boolean; text: string } {
	// The status lookup failed — say so plainly rather than claiming the code
	// isn't indexed (it may well be).
	if (isError) {
		return {
			icon: AlertTriangleIcon,
			iconColor: "text-muted-foreground",
			text: "Couldn't check the code index status. Try refreshing.",
		};
	}

	// Neutral placeholder while the status loads (including offline/paused, when
	// isPending stays true), so an already-indexed project never briefly reads
	// as "not indexed yet".
	if (isPending) {
		return {
			icon: Loader2Icon,
			iconColor: "text-muted-foreground",
			spin: true,
			text: "Checking the code index status…",
		};
	}

	switch (indexStatus) {
		case "READY": {
			const suffix =
				filesIndexed > 0
					? ` · ${filesIndexed.toLocaleString()} files`
					: "";
			return {
				icon: CheckCircle2Icon,
				iconColor: "text-success",
				text: `Code indexed — agents search the pre-built index.${suffix}`,
			};
		}
		case "INDEXING":
			return {
				icon: Loader2Icon,
				iconColor: "text-highlight",
				spin: true,
				text: "Building the code index…",
			};
		case "PENDING":
			return {
				icon: Loader2Icon,
				iconColor: "text-highlight",
				spin: true,
				text: "Code index queued…",
			};
		case "STALE":
			return {
				icon: AlertTriangleIcon,
				iconColor: "text-highlight",
				text: "Code index is out of date — it refreshes on the next change.",
			};
		case "FAILED":
			return {
				icon: AlertTriangleIcon,
				iconColor: "text-destructive",
				text: "Code indexing failed — agents can't search this code until it is re-indexed.",
			};
		default:
			return {
				icon: SearchIcon,
				iconColor: "text-muted-foreground",
				text: "Not indexed yet — agents can search the code once the index is built.",
			};
	}
}

function CodeIndexStatusRow({
	isPending,
	isError,
	indexStatus,
	filesIndexed,
}: {
	isPending: boolean;
	isError: boolean;
	indexStatus: string | undefined;
	filesIndexed: number;
}) {
	const meta = getCodeIndexStatusMeta({
		isPending,
		isError,
		indexStatus,
		filesIndexed,
	});
	const Icon = meta.icon;
	return (
		<output className="flex items-start gap-2 px-3 text-xs text-muted-foreground">
			<Icon
				className={cn(
					"mt-0.5 size-3.5 shrink-0",
					meta.iconColor,
					meta.spin && "motion-safe:animate-spin",
				)}
				aria-hidden="true"
			/>
			<span>{meta.text}</span>
		</output>
	);
}

// ─────────────────────────────────────────────────────────────────────
// How AI agents search code
// ─────────────────────────────────────────────────────────────────────

export type CodeSearchMode = "OFF" | "CODE_SEARCH" | "RAG";

const CODE_SEARCH_MODE_OPTIONS: Array<{
	value: CodeSearchMode;
	label: string;
	description: string;
}> = [
	{
		value: "OFF",
		label: "Off",
		description: "Agents don't search code.",
	},
	{
		value: "CODE_SEARCH",
		label: "Code search",
		description:
			"Agents search the repositories live through GitHub, GitLab, Azure DevOps or Bitbucket. Nothing is indexed. Bitbucket needs its code search turned on.",
	},
	{
		value: "RAG",
		label: "RAG",
		description:
			"Repositories are split into chunks and embedded. Agents search the code index.",
	},
];

function isCodeSearchMode(value: string): value is CodeSearchMode {
	return CODE_SEARCH_MODE_OPTIONS.some((option) => option.value === value);
}

type CodeIndexRefreshInterval = "OFF" | "HOURLY" | "EVERY_6_HOURS" | "DAILY";

const CODE_INDEX_REFRESH_OPTIONS: Array<{
	value: CodeIndexRefreshInterval;
	label: string;
}> = [
	{ value: "HOURLY", label: "Every hour" },
	{ value: "EVERY_6_HOURS", label: "Every 6 hours" },
	{ value: "DAILY", label: "Every day" },
	{ value: "OFF", label: "Off" },
];

/**
 * Project setting "How AI agents search code" (spec 2026-10-29 §6a). Shown in
 * Development (repositories) and RAG Settings; one component, one query key.
 */
export function CodeSearchModeSetting({
	projectId,
	organizationId,
	anchor = true,
}: {
	projectId: string;
	organizationId: string | null;
	/**
	 * Whether this copy is the one capability gates scroll to. The setting is
	 * also shown on RAG Settings; only the Development copy carries the anchor.
	 */
	anchor?: boolean;
}) {
	const queryClient = useQueryClient();
	const fieldId = useId();
	const labelId = `${fieldId}-label`;

	const ragQueryOptions = orpc.projects.ragSettings.get.queryOptions({
		input: { projectId, organizationId },
	});

	const { data: ragSettings } = useQuery(ragQueryOptions);
	const mode: CodeSearchMode = ragSettings?.settings?.codeSearchMode ?? "OFF";
	const isRagMode = mode === "RAG";

	const codeIndexStatusQuery = useQuery({
		...orpc.agents.codeIndex.status.queryOptions({
			input: { projectId, organizationId },
		}),
		enabled: isRagMode,
	});

	const refreshInterval: CodeIndexRefreshInterval =
		ragSettings?.settings?.codeIndexRefreshInterval ?? "DAILY";
	const intervalMutation = useMutation({
		mutationFn: (interval: CodeIndexRefreshInterval) =>
			orpcClient.projects.ragSettings.update({
				projectId,
				organizationId,
				codeIndexRefreshInterval: interval,
			}),
		onError: (error) => {
			toast.error(
				error instanceof Error
					? error.message
					: "Failed to update the refresh interval",
			);
		},
		onSettled: () => {
			queryClient.invalidateQueries({
				queryKey: ragQueryOptions.queryKey,
			});
		},
	});

	const updateMutation = useMutation({
		mutationFn: (codeSearchMode: CodeSearchMode) =>
			orpcClient.projects.ragSettings.update({
				projectId,
				organizationId,
				codeSearchMode,
			}),
		onMutate: async (codeSearchMode) => {
			await queryClient.cancelQueries({
				queryKey: ragQueryOptions.queryKey,
			});
			const previous = queryClient.getQueryData(ragQueryOptions.queryKey);
			queryClient.setQueryData(
				ragQueryOptions.queryKey,
				(old: typeof previous) => {
					if (!old) {
						return old;
					}
					return {
						...old,
						settings: {
							...old.settings,
							codeSearchMode,
						},
					};
				},
			);
			return { previous };
		},
		onError: (error, _mode, context) => {
			if (context?.previous) {
				queryClient.setQueryData(
					ragQueryOptions.queryKey,
					context.previous,
				);
			}
			toast.error(
				error instanceof Error
					? error.message
					: "Failed to update how AI agents search code",
			);
		},
		onSettled: () => {
			queryClient.invalidateQueries({
				queryKey: ragQueryOptions.queryKey,
			});
			// The mode decides whether the capability gates can say "indexing"
			// or must say "turn code search on" (Fizzy #1930).
			queryClient.invalidateQueries({ queryKey: ["capability-gates"] });
		},
	});

	return (
		<div
			id={anchor ? CODE_SEARCH_SETTINGS_ANCHOR_ID : undefined}
			className="space-y-2"
		>
			<div className="space-y-3 rounded-lg border p-3 bg-muted/20">
				<div className="space-y-0.5">
					<p id={labelId} className="text-sm font-medium">
						How AI agents search code
					</p>
					<p className="text-xs text-muted-foreground">
						Agents can search repository code, read files, and
						browse the directory structure of the repositories
						included below.
					</p>
				</div>
				<RadioGroup
					aria-labelledby={labelId}
					value={mode}
					onValueChange={(value) => {
						if (isCodeSearchMode(value) && value !== mode) {
							updateMutation.mutate(value);
						}
					}}
					disabled={updateMutation.isPending}
					className="gap-3"
				>
					{CODE_SEARCH_MODE_OPTIONS.map((option) => {
						const optionId = `${fieldId}-${option.value}`;
						return (
							<div
								key={option.value}
								className="flex items-start gap-2"
							>
								<RadioGroupItem
									id={optionId}
									value={option.value}
									aria-describedby={`${optionId}-description`}
									className="mt-0.5"
								/>
								<div className="space-y-0.5">
									<Label
										htmlFor={optionId}
										className="text-sm font-normal"
									>
										{option.label}
									</Label>
									<p
										id={`${optionId}-description`}
										className="text-xs text-muted-foreground"
									>
										{option.description}
									</p>
								</div>
							</div>
						);
					})}
				</RadioGroup>
			</div>
			{isRagMode && (
				<div className="flex items-center justify-between gap-4 px-3">
					<div className="space-y-0.5">
						<Label
							htmlFor={`${fieldId}-refresh`}
							className="text-sm"
						>
							Keep the code index up to date
						</Label>
						<p className="text-xs text-muted-foreground">
							Checks the indexed branch and re-embeds only the
							files that changed.
						</p>
					</div>
					<Select
						value={refreshInterval}
						onValueChange={(value) =>
							intervalMutation.mutate(
								value as CodeIndexRefreshInterval,
							)
						}
						disabled={intervalMutation.isPending}
					>
						<SelectTrigger
							id={`${fieldId}-refresh`}
							className="w-40"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{CODE_INDEX_REFRESH_OPTIONS.map((option) => (
								<SelectItem
									key={option.value}
									value={option.value}
								>
									{option.label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
			)}
			{isRagMode && (
				<CodeIndexStatusRow
					isPending={codeIndexStatusQuery.isPending}
					isError={codeIndexStatusQuery.isError}
					indexStatus={codeIndexStatusQuery.data?.status}
					filesIndexed={codeIndexStatusQuery.data?.filesIndexed ?? 0}
				/>
			)}
		</div>
	);
}

// ─────────────────────────────────────────────────────────────────────
// Per-repository "Include in AI code search"
// ─────────────────────────────────────────────────────────────────────

function CodeSearchInclusionSwitch({
	repoLabel,
	included,
	canManage,
	isPending,
	onChange,
}: {
	repoLabel: string;
	included: boolean;
	canManage: boolean;
	isPending: boolean;
	onChange: (included: boolean) => void;
}) {
	const switchId = useId();
	return (
		<div className="mt-1.5 space-y-0.5">
			<div className="flex items-center gap-2">
				<Switch
					id={switchId}
					checked={included}
					onCheckedChange={onChange}
					disabled={!canManage || isPending}
					aria-label={`Include ${repoLabel} in AI code search`}
				/>
				<Label htmlFor={switchId} className="text-xs font-normal">
					Include in AI code search
				</Label>
			</div>
			{!included && (
				<p className="text-xs text-muted-foreground">
					AI agents don't search or read this repository.
				</p>
			)}
		</div>
	);
}
