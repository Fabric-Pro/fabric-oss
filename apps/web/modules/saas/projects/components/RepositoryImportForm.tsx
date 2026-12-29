"use client";

/**
 * New Project → "Import from a repository" (specs/2026-10-23-repository-import
 * §6a). Pick or paste the product repository; the preview proposes the
 * title and description. The detected stack stays in the background. Create saves the
 * project, connects the repositories with the same GitHub connection, starts
 * the code analysis (`existingSetup.start`) and the repository import
 * (`repositoryImport.start`), then opens the project's overview, where the
 * import's checklist and proposal are reviewed.
 *
 * "My coding instructions live in a separate repository" picks a second
 * repository. It is connected with the product repository and configured as
 * the project's Coding Instructions sync (`repositorySync.configure`) before
 * the import starts, so the import does not offer to move the product
 * repository's AI tool files.
 *
 * "Other code repositories" connects more of the product's code (a backend,
 * a frontend, a service) beside the product repository; the analysis reads
 * them all as one product. "Keep documentation in Living Memory" connects a
 * repository (or one already listed) and syncs its folders into Living Memory
 * (`contexts.repositorySync.configure`, then the first sync). Each repository
 * reaches the analysis with its role (`repoRoles`), so the instructions and
 * the documentation are not read as product code.
 *
 * The repositories can be on GitHub, GitLab (gitlab.com) or Azure DevOps.
 * GitHub takes `owner/name` or its URL; the others are named by their URL or
 * chosen in that provider's picker. GitLab reads and connects with the
 * person's GitLab connection. Azure DevOps has no stored connection: the form
 * asks for a PAT, reads with it, and connects each Azure DevOps repository
 * with it (`repositoryIntegrations.connect`) before the analysis starts, as
 * the project wizard does.
 *
 * While the credential manager is on, both use it (ADR-026). Azure DevOps
 * offers the person's saved Azure DevOps PATs, or a pasted PAT that is saved
 * there by default ("Save in the credential manager"): the first Azure DevOps
 * repository connected saves it, and the others are connected with that same
 * credential, so no token lands in a repository's own column. GitLab offers
 * the person's saved GitLab credentials beside their GitLab connection; with
 * one chosen, its repositories are read and connected with it.
 *
 * A pasted token, while the credential manager is on, is saved there by
 * default ("Save in the credential manager", `credentialManager.saveGitHubToken`)
 * instead of as the person's GitHub connection. The saved credential reads
 * the repository (`previewRepositoryImport`) and the import binds it to the
 * GitHub repositories it connects (`existingSetup.start`). When the person
 * already saved a token for the same account, the form asks: "Use it" reads
 * with that one, "Save as new" saves the token once more.
 */

import { CredentialPicker } from "@saas/credential-manager/components/CredentialPicker";
import {
	GitHubTokenChecklist,
	type GitHubTokenRefusal,
	needsGitHubTokenConfirmation,
	readGitHubTokenRefusal,
} from "@saas/credential-manager/components/GitHubTokenChecklist";
import { savedGitHubAccounts } from "@saas/credential-manager/lib/saved-github-accounts";
import { useFeatureFlag } from "@saas/shared/components/FeatureFlagProvider";
import { openOAuthPopup, POPUP_BLOCKED_MESSAGE } from "@shared/lib/oauth-popup";
import { orpcClient } from "@shared/lib/orpc-client";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { Checkbox } from "@ui/components/checkbox";
import { Input } from "@ui/components/input";
import { Label } from "@ui/components/label";
import { Textarea } from "@ui/components/textarea";
import {
	GithubIcon,
	Loader2Icon,
	LockIcon,
	TriangleAlertIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import {
	type ContextSyncNowResult,
	contextSyncConfigureErrorMessage,
	contextSyncNowResultMessage,
} from "../lib/context-repository-sync";
import {
	configureErrorMessage,
	repositorySyncTreeSelection,
} from "../lib/instructions-repository-sync";
import {
	type ExistingSavedToken,
	SavedTokenReusePrompt,
	SaveInCredentialManagerFields,
} from "./SavePastedTokenFields";
import { AzureDevOpsPatRepoPicker } from "./wizard/AzureDevOpsPatRepoPicker";
import { type GitHubRepo, GitHubRepoPicker } from "./wizard/GitHubRepoPicker";
import { GitLabProjectPicker } from "./wizard/GitLabProjectPicker";

type ImportedRepository = {
	owner: string;
	name: string;
	htmlUrl: string;
	defaultBranch: string;
};

type RepositoryProvider = "GITHUB" | "GITLAB" | "AZURE_DEVOPS";

/** One repository as typed or picked: its provider, owner, name and URL. */
type RepositoryReference = {
	provider: RepositoryProvider;
	/** GitHub owner, GitLab namespace path, or Azure DevOps organization. */
	owner: string;
	repo: string;
	/** Canonical https address: what is connected and sent to the analysis. */
	url: string;
};

const GITHUB_REFERENCE =
	/^(?:(?:https?:\/\/)?(?:www\.)?github\.com\/)?([A-Za-z0-9-]{1,100})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/;

/**
 * A repository as typed: GitHub's `owner/name` or `github.com/owner/name`, or
 * the https (or .git) address of a GitHub, gitlab.com or Azure DevOps
 * (`dev.azure.com/{org}/{project}/_git/{repo}`, `{org}.visualstudio.com/…`)
 * repository. The same shapes the server's `parseRepoUrl` accepts, so what
 * the form sends is what the server connects.
 */
export function parseRepositoryReference(
	value: string,
): RepositoryReference | null {
	const trimmed = value.trim();
	const github = trimmed.match(GITHUB_REFERENCE);
	if (github?.[1] && github[2]) {
		return {
			provider: "GITHUB",
			owner: github[1],
			repo: github[2],
			url: `https://github.com/${github[1]}/${github[2]}`,
		};
	}
	let address: URL;
	try {
		address = new URL(
			/^[a-z][a-z\d+.-]*:\/\//i.test(trimmed)
				? trimmed
				: `https://${trimmed}`,
		);
	} catch {
		return null;
	}
	if (
		address.protocol !== "https:" ||
		address.search !== "" ||
		address.hash !== "" ||
		address.port !== ""
	) {
		return null;
	}
	const host = address.hostname.toLowerCase();
	const path = address.pathname.split("/").filter(Boolean);
	const name = path.at(-1)?.replace(/\.git$/i, "");
	if (!name || !path[0]) {
		return null;
	}
	const rest = [...path.slice(0, -1), name].join("/");
	if (host === "gitlab.com" && path.length >= 2) {
		return {
			provider: "GITLAB",
			owner: path.slice(0, -1).join("/"),
			repo: name,
			url: `https://gitlab.com/${rest}`,
		};
	}
	const gitIndex = path.findIndex((part) => part.toLowerCase() === "_git");
	if (
		host === "dev.azure.com" &&
		(path.length === 3 || path.length === 4) &&
		(gitIndex === 1 || gitIndex === 2)
	) {
		return {
			provider: "AZURE_DEVOPS",
			owner: path[0],
			repo: name,
			url: `https://dev.azure.com/${rest}`,
		};
	}
	const legacy = host.match(/^([^.]+)\.visualstudio\.com$/)?.[1];
	if (
		legacy &&
		(path.length === 2 || path.length === 3) &&
		(gitIndex === 0 || gitIndex === 1)
	) {
		return {
			provider: "AZURE_DEVOPS",
			owner: legacy,
			repo: name,
			url: `https://${host}/${rest}`,
		};
	}
	return null;
}

/** How a chosen repository is listed: GitHub's `owner/name`, else its URL. */
function displayName(reference: RepositoryReference): string {
	return reference.provider === "GITHUB"
		? `${reference.owner}/${reference.repo}`
		: reference.url;
}

function sameRepository(
	a: { owner: string; name: string; provider?: RepositoryProvider },
	b: { repositoryOwner: string; repositoryName: string; provider?: string },
): boolean {
	return (
		(a.provider === undefined ||
			b.provider === undefined ||
			a.provider === b.provider) &&
		a.owner.toLowerCase() === b.repositoryOwner.toLowerCase() &&
		a.name.toLowerCase() === b.repositoryName.toLowerCase()
	);
}

/** Provider, owner and name, lower-cased: one repository however it was typed. */
function repositoryKey(reference: RepositoryReference): string {
	return `${reference.provider}:${reference.owner}/${reference.repo}`.toLowerCase();
}

/**
 * "docs, adr/" → ["docs", "adr"]: the folders Living Memory syncs, without
 * the slashes around them; none typed is the whole repository (`""`).
 */
export function parseMemoryFolders(value: string): string[] {
	const folders: string[] = [];
	for (const part of value.split(",")) {
		const folder = part.trim().replace(/^\/+|\/+$/g, "");
		if (folder !== "" && !folders.includes(folder)) {
			folders.push(folder);
		}
	}
	return folders.length > 0 ? folders : [""];
}

export function RepositoryImportForm({
	active = true,
	organizationId,
	projectsBasePath,
	initialSource = "",
	setup,
}: {
	active?: boolean;
	organizationId: string;
	projectsBasePath: string;
	/** A repository to read on mount: the return from a GitHub sign-in. */
	initialSource?: string;
	/** Keep the authorized preview in this form while the workspace connects tools. */
	setup?: {
		host: RepositoryProvider;
		choosing: boolean;
		onPreview: () => void;
		onCreated: () => void;
		onBusy: (busy: boolean) => void;
	};
}) {
	const t = useTranslations("projects.newProjectStart.import");
	const onboarding = useTranslations("onboarding.setup");
	const tSync = useTranslations("projects.codingInstructions.repositorySync");
	const tMemory = useTranslations(
		"projects.contexts.livingMemory.repositorySync",
	);
	const id = useId();
	const router = useRouter();
	/** The repository the preview resolved; set once GitHub has answered. */
	const [repo, setRepo] = useState<ImportedRepository | null>(null);
	/** The same repository with its provider, for comparing and connecting. */
	const [productReference, setProductReference] =
		useState<RepositoryReference | null>(null);
	const [source, setSource] = useState(initialSource);
	const moreOptions = useRef<HTMLDetailsElement>(null);
	// Query the existing authorized GitHub catalog only on the import surface.
	const github = useQuery({
		...orpc.projects.github.listRepos.queryOptions({
			input: { organizationId },
		}),
		enabled:
			active &&
			(!setup || setup.host === "GITHUB") &&
			!repo &&
			(!initialSource || !source),
		retry: false,
		staleTime: 60_000,
		refetchOnWindowFocus: false,
	});
	const search = source.trim().toLowerCase();
	const previewLimit = 20;
	const matches =
		setup && setup.host !== "GITHUB"
			? []
			: (github.data?.groups.flatMap((group) =>
					group.repos.filter((item) =>
						item.fullName.toLowerCase().includes(search),
					),
				) ?? []);

	/** GitHub could not be reached with the saved connection: offer one here. */
	const [needsAccess, setNeedsAccess] = useState(false);
	// Listing saved repositories and signing in are separate capabilities.
	const githubSignIn = useQuery({
		queryKey: ["github-oauth-configured", organizationId],
		queryFn: async () =>
			(await orpcClient.integrations.github.isConfigured({})).configured,
		enabled:
			active &&
			(!setup || setup.host === "GITHUB") &&
			!repo &&
			(needsAccess || github.data?.configured === false),
		retry: false,
		staleTime: 60_000,
	});
	const [token, setToken] = useState("");
	const [savingToken, setSavingToken] = useState(false);
	const credentialManagerEnabled = useFeatureFlag("CREDENTIAL_MANAGER");
	const [saveTokenAsCredential, setSaveTokenAsCredential] = useState(true);
	const [tokenLabel, setTokenLabel] = useState("");
	const [existingSavedToken, setExistingSavedToken] =
		useState<ExistingSavedToken | null>(null);
	/** Why the server would not save the pasted token, as a checklist. */
	const [tokenCheck, setTokenCheck] = useState<GitHubTokenRefusal | null>(
		null,
	);
	const [permissionsConfirmed, setPermissionsConfirmed] = useState(false);
	/**
	 * The saved credential the import reads and connects with. A ref as well,
	 * so the read that follows choosing it already sends it.
	 */
	const [credentialId, setCredentialId] = useState<string | null>(null);
	const credentialIdRef = useRef<string | null>(null);
	const offerAccounts = credentialManagerEnabled && setup?.host === "GITHUB";
	const accounts = useQuery({
		...savedGitHubAccounts(organizationId),
		enabled: offerAccounts && active && !repo && !needsAccess,
	});
	/** Which field the repository picker fills while it is open. */
	const [pickerFor, setPickerFor] = useState<
		"product" | "instructions" | "code" | "memory" | null
	>(null);
	/** Whose repositories the open picker lists. */
	const [pickerProvider, setPickerProvider] =
		useState<RepositoryProvider>("GITHUB");
	/**
	 * The PAT every Azure DevOps repository of the import is read and
	 * connected with. Held in this form only: never stored by it, and sent
	 * once per repository to `repositoryIntegrations.connect`, which keeps it
	 * encrypted on that connection.
	 */
	const [azureDevOpsPat, setAzureDevOpsPat] = useState("");
	/** A saved Azure DevOps PAT chosen instead of pasting one. */
	const [azureDevOpsCredentialId, setAzureDevOpsCredentialId] = useState<
		string | null
	>(null);
	const [saveAzureDevOpsPat, setSaveAzureDevOpsPat] = useState(true);
	const [azureDevOpsPatLabel, setAzureDevOpsPatLabel] = useState("");
	/** A saved GitLab credential chosen instead of the person's connection. */
	const [gitlabCredentialId, setGitLabCredentialId] = useState<string | null>(
		null,
	);
	/** More of the product's code, as `owner/name`, beside the product repository. */
	const [codeRepositories, setCodeRepositories] = useState<string[]>([]);
	const [codeSource, setCodeSource] = useState("");
	const [codeProblem, setCodeProblem] = useState<string | null>(null);
	const [livingMemory, setLivingMemory] = useState(false);
	const [memorySource, setMemorySource] = useState("");
	const [memoryBranch, setMemoryBranch] = useState("");
	const [memoryFolders, setMemoryFolders] = useState("");
	const [memoryProblem, setMemoryProblem] = useState<string | null>(null);
	const [name, setName] = useState("");
	const [description, setDescription] = useState("");
	const [separateInstructions, setSeparateInstructions] = useState(false);
	const [instructionsSource, setInstructionsSource] = useState("");
	/** The picker knows the default branch; a pasted name does not. */
	const [instructionsBranch, setInstructionsBranch] = useState("");
	const [instructionsFolder, setInstructionsFolder] = useState("");
	const [problem, setProblem] = useState<string | null>(null);
	/** Why the pasted token was not saved, shown under the token field. */
	const [tokenProblem, setTokenProblem] = useState<string | null>(null);
	const [instructionsProblem, setInstructionsProblem] = useState<
		string | null
	>(null);
	const [importing, setImporting] = useState(false);
	const preview = useMutation(
		orpc.projects.previewRepositoryImport.mutationOptions(),
	);

	function errorMessage(error: unknown): string {
		return error instanceof Error && error.message
			? error.message
			: t("errors.generic");
	}

	async function read(
		reference: RepositoryReference,
		picked: {
			defaultBranch?: string;
			description?: string | null;
			language?: string | null;
		} = {},
	) {
		setProblem(null);
		setNeedsAccess(false);
		setRepo(null);
		setProductReference(null);
		const savedForProvider =
			reference.provider === "AZURE_DEVOPS"
				? azureDevOpsCredentialIdRef.current
				: reference.provider === "GITLAB"
					? gitlabCredentialIdRef.current
					: null;
		if (
			reference.provider === "AZURE_DEVOPS" &&
			!savedForProvider &&
			azureDevOpsPatRef.current.trim() === ""
		) {
			setProblem(t("errors.azureDevOpsPatRequired"));
			return;
		}
		try {
			const proposed = await preview.mutateAsync(
				reference.provider === "GITHUB"
					? {
							organizationId,
							owner: reference.owner,
							repo: reference.repo,
							...picked,
							...(credentialIdRef.current
								? { credentialId: credentialIdRef.current }
								: {}),
						}
					: {
							organizationId,
							provider: reference.provider,
							repositoryUrl: reference.url,
							...(savedForProvider
								? { credentialId: savedForProvider }
								: reference.provider === "AZURE_DEVOPS"
									? {
											azureDevOpsPat:
												azureDevOpsPatRef.current.trim(),
										}
									: {}),
						},
			);
			setRepo(proposed.repository);
			setProductReference(
				reference.provider === "GITHUB"
					? {
							provider: "GITHUB",
							owner: proposed.repository.owner,
							repo: proposed.repository.name,
							url: `https://github.com/${proposed.repository.owner}/${proposed.repository.name}`,
						}
					: reference,
			);
			setName(proposed.name);
			setDescription(proposed.description);
			setup?.onPreview();
		} catch (error) {
			const code = (error as { data?: { code?: string } }).data?.code;
			setProblem(
				code === "GITHUB_NOT_CONNECTED" ? null : errorMessage(error),
			);
			// Signing in or pasting a token here is GitHub's; GitLab is
			// connected in the integrations, and Azure DevOps reads with the
			// PAT field above.
			setNeedsAccess(
				reference.provider === "GITHUB" &&
					(code === "REPOSITORY_UNREADABLE" ||
						code === "GITHUB_NOT_CONNECTED"),
			);
		}
	}

	// Preserve the project draft in memory across mode switches, never pasted secrets.
	useEffect(() => {
		if (!active) {
			clearPastedToken();
			setAzureDevOpsPat("");
			azureDevOpsPatRef.current = "";
			setPickerFor(null);
		}
	}, [active]);

	function clearPastedToken() {
		setTokenProblem(null);
		setToken("");
		setTokenLabel("");
		setTokenCheck(null);
		setExistingSavedToken(null);
		setPermissionsConfirmed(false);
	}
	// Back from a GitHub sign-in with the repository in the address: read it,
	// once, on mount.
	useEffect(() => {
		if (initialSource !== "") {
			readTyped();
		}
	}, []);

	function chooseCredential(id: string | null) {
		credentialIdRef.current = id;
		setCredentialId(id);
		clearPastedToken();
		setProblem(null);
	}
	function adoptSavedCredential(id: string) {
		chooseCredential(id);
		readTyped();
	}

	/**
	 * Saves the pasted token, then reads again: in the credential manager
	 * when the box is ticked, otherwise as the user's GitHub connection.
	 */
	async function saveToken(saveAsNew = false) {
		setSavingToken(true);
		setTokenProblem(null);
		setProblem(null);
		try {
			if (credentialManagerEnabled && saveTokenAsCredential) {
				const target = parseRepositoryReference(source);
				if (!target) {
					setProblem(t("errors.repositoryFormat"));
					return;
				}
				const result =
					await orpcClient.credentialManager.saveGitHubToken({
						organizationId,
						token: token.trim(),
						owner: target.owner,
						repo: target.repo,
						label: tokenLabel.trim() || undefined,
						saveAsNew,
						confirmFineGrainedPermissions: permissionsConfirmed,
					});
				setTokenCheck(null);
				if (result.existingCredential) {
					setExistingSavedToken(result.existingCredential);
					return;
				}
				if (result.credential) {
					adoptSavedCredential(result.credential.id);
				}
				return;
			}
			await orpcClient.workflows.integrations.save({
				type: "GITHUB",
				credentials: { GITHUB_TOKEN: token.trim() },
				organizationId,
			});
			chooseCredential(null);
			void github.refetch();
			readTyped();
		} catch (error) {
			const refusal = readGitHubTokenRefusal(error);
			if (refusal) {
				setTokenCheck(refusal);
				return;
			}
			setTokenProblem(errorMessage(error));
		} finally {
			setSavingToken(false);
		}
	}

	const signInListener = useRef<AbortController | null>(null);
	useEffect(
		() => () => {
			signInListener.current?.abort();
		},
		[active, source],
	);

	/**
	 * GitHub sign-in in a popup, so this form keeps its state; when the
	 * popup reports success the repository is read again. The popup opens
	 * on the click itself (before the start request) so it is not blocked.
	 */
	async function signInWithGitHub() {
		signInListener.current?.abort();
		const popup = openOAuthPopup({
			url: "about:blank",
			name: "github-oauth-import",
		});
		if (!popup) {
			// No popups here (a browser or an embedded view that blocks them):
			// sign in in this tab, and come back to this form with the
			// repository, which is read again on return.
			const back = new URL(window.location.href);
			if (setup) {
				back.pathname = `${projectsBasePath}/new`;
				back.search = "";
			}
			back.searchParams.set(
				"import",
				setup
					? (parseRepositoryReference(source)?.url ?? "")
					: source.trim(),
			);
			try {
				const { authorizationUrl } =
					await orpcClient.integrations.github.start({
						redirectUri: `${window.location.origin}/api/integrations/github/oauth/callback`,
						returnUrl: back.pathname + back.search,
						organizationId,
						targetType: "user",
					});
				window.location.assign(authorizationUrl);
			} catch (error) {
				setProblem(`${POPUP_BLOCKED_MESSAGE} ${errorMessage(error)}`);
			}
			return;
		}
		const listener = new AbortController();
		signInListener.current = listener;
		const onMessage = (event: MessageEvent) => {
			const data = event.data as {
				type?: string;
				provider?: string;
			} | null;
			if (
				event.origin !== window.location.origin ||
				event.source !== popup ||
				(data?.type !== "github_oauth_success" &&
					data?.type !== "github_oauth_error")
			) {
				return;
			}
			listener.abort();
			if (data.type === "github_oauth_success") {
				chooseCredential(null);
				void github.refetch();
				if (source.trim()) {
					readTypedRef.current();
				}
			} else {
				setProblem(t("errors.signInIncomplete"));
			}
		};
		window.addEventListener("message", onMessage, {
			signal: listener.signal,
		});
		try {
			const { authorizationUrl } =
				await orpcClient.integrations.github.start({
					redirectUri: `${window.location.origin}/api/integrations/github/oauth/callback`,
					returnUrl: window.location.pathname,
					organizationId,
					targetType: "user",
				});
			if (!listener.signal.aborted) {
				popup.location.href = authorizationUrl;
			}
		} catch (error) {
			if (listener.signal.aborted) {
				return;
			}
			popup.close();
			listener.abort();
			setProblem(errorMessage(error));
		}
	}

	function readTyped() {
		const parsed = parseRepositoryReference(source);
		if (!parsed || (setup && parsed.provider !== setup.host)) {
			setProblem(t("errors.repositoryFormat"));
			return;
		}
		void read(parsed);
	}
	// A PAT picked in the Azure DevOps picker is read in the same tick.
	const azureDevOpsPatRef = useRef(azureDevOpsPat);
	azureDevOpsPatRef.current = azureDevOpsPat;
	const azureDevOpsCredentialIdRef = useRef(azureDevOpsCredentialId);
	azureDevOpsCredentialIdRef.current = azureDevOpsCredentialId;
	const gitlabCredentialIdRef = useRef(gitlabCredentialId);
	gitlabCredentialIdRef.current = gitlabCredentialId;
	// The popup's message arrives after renders; read with the latest field.
	const readTypedRef = useRef(readTyped);
	readTypedRef.current = readTyped;

	function choose(next: GitHubRepo) {
		setSource(next.fullName);
		void read(
			{
				provider: "GITHUB",
				owner: next.owner,
				repo: next.name,
				url: `https://github.com/${next.owner}/${next.name}`,
			},
			{
				defaultBranch: next.defaultBranch,
				description: next.description,
				language: next.language,
			},
		);
	}

	/** A GitLab or Azure DevOps repository the picker returned, by its URL. */
	function chooseUrl(url: string) {
		setSource(url);
		const parsed = parseRepositoryReference(url);
		if (!parsed) {
			setProblem(t("errors.repositoryFormat"));
			return;
		}
		void read(parsed);
	}

	const instructionsRepo = separateInstructions
		? parseRepositoryReference(instructionsSource)
		: null;

	/** Why the separate instructions repository cannot be used, if it cannot. */
	function instructionsRefusal(): string | null {
		if (!separateInstructions) {
			return null;
		}
		if (!instructionsRepo) {
			return t("errors.repositoryFormat");
		}
		if (
			productReference &&
			repositoryKey(productReference) === repositoryKey(instructionsRepo)
		) {
			return t("errors.instructionsSameRepository");
		}
		if (
			codeRepositories.some((value) => {
				const parsed = parseRepositoryReference(value);
				return (
					parsed !== null &&
					repositoryKey(parsed) === repositoryKey(instructionsRepo)
				);
			})
		) {
			return t("errors.instructionsIsCode");
		}
		return null;
	}

	/** The product repository and everything else already chosen, by key. */
	function chosenRepositoryKeys(): Set<string> {
		const keys = new Set(
			codeRepositories.flatMap((value) => {
				const parsed = parseRepositoryReference(value);
				return parsed ? [repositoryKey(parsed)] : [];
			}),
		);
		if (productReference) {
			keys.add(repositoryKey(productReference));
		}
		return keys;
	}

	/** Adds one more code repository, or says why it cannot be added. */
	function addCodeRepository(value: string) {
		const parsed = parseRepositoryReference(value);
		if (!parsed) {
			setCodeProblem(t("errors.repositoryFormat"));
			return;
		}
		if (chosenRepositoryKeys().has(repositoryKey(parsed))) {
			setCodeProblem(t("errors.codeRepositoryListed"));
			return;
		}
		if (
			instructionsRepo &&
			repositoryKey(instructionsRepo) === repositoryKey(parsed)
		) {
			setCodeProblem(t("errors.codeRepositoryIsInstructions"));
			return;
		}
		setCodeRepositories((list) => [...list, displayName(parsed)]);
		setCodeSource("");
		setCodeProblem(null);
	}

	const extraCodeRepos = codeRepositories.flatMap((value) => {
		const parsed = parseRepositoryReference(value);
		return parsed ? [parsed] : [];
	});
	const memoryRepo = livingMemory
		? parseRepositoryReference(memorySource)
		: null;

	/**
	 * Every repository of one provider the import connects, once each. Azure
	 * DevOps ones (and GitLab ones with a saved credential) are connected
	 * before the analysis starts.
	 */
	function repositoriesOn(
		provider: RepositoryProvider,
	): RepositoryReference[] {
		const seen = new Set<string>();
		const all = [
			productReference,
			...extraCodeRepos,
			instructionsRepo,
			memoryRepo,
		];
		return all.filter((reference): reference is RepositoryReference => {
			if (reference?.provider !== provider) {
				return false;
			}
			const key = repositoryKey(reference);
			if (seen.has(key)) {
				return false;
			}
			seen.add(key);
			return true;
		});
	}
	const typedReference = parseRepositoryReference(source);
	/** Whether any repository chosen so far is on Azure DevOps. */
	const usesAzureDevOps =
		typedReference?.provider === "AZURE_DEVOPS" ||
		repositoriesOn("AZURE_DEVOPS").length > 0;
	/** Whether any repository chosen so far is on GitLab. */
	const usesGitLab =
		typedReference?.provider === "GITLAB" ||
		repositoriesOn("GITLAB").length > 0;

	/**
	 * Connects each Azure DevOps repository, as the wizard does: the analysis
	 * cannot create these connections itself. With the credential manager on,
	 * a chosen saved PAT binds them all; a pasted PAT is saved there by the
	 * first connection (unless the person cleared "Save in the credential
	 * manager") and that credential binds the rest. One already connected is
	 * fine. Returns the ones that could not be connected.
	 */
	async function connectAzureDevOps(projectId: string): Promise<string[]> {
		const failed: string[] = [];
		let credentialId = credentialManagerEnabled
			? azureDevOpsCredentialId
			: null;
		const saveFirst =
			credentialManagerEnabled && !credentialId && saveAzureDevOpsPat;
		for (const reference of repositoriesOn("AZURE_DEVOPS")) {
			try {
				const connected =
					await orpcClient.projects.repositoryIntegrations.connect({
						projectId,
						organizationId,
						provider: "AZURE_DEVOPS",
						authMethod: "PAT",
						repositoryUrl: reference.url,
						repositoryOwner: reference.owner,
						repositoryName: reference.repo,
						azureOrganization: reference.owner,
						...(credentialId
							? { credentialId }
							: {
									pat: azureDevOpsPat.trim(),
									...(saveFirst
										? {
												saveCredential: {
													label:
														azureDevOpsPatLabel.trim() ||
														undefined,
													saveAsNew: false,
													confirmFineGrainedPermissions: false,
												},
											}
										: {}),
								}),
					});
				const saved = (
					connected as
						| { savedCredential?: { id: string } }
						| undefined
				)?.savedCredential;
				if (saved) {
					credentialId = saved.id;
				}
			} catch (error) {
				if ((error as { code?: string })?.code !== "CONFLICT") {
					failed.push(displayName(reference));
				}
			}
		}
		return failed;
	}

	/**
	 * Connects each GitLab repository with the chosen saved credential; with
	 * none, the analysis connects them with the person's GitLab connection.
	 */
	async function connectGitLab(projectId: string): Promise<string[]> {
		if (!credentialManagerEnabled || !gitlabCredentialId) {
			return [];
		}
		const failed: string[] = [];
		for (const reference of repositoriesOn("GITLAB")) {
			try {
				await orpcClient.projects.repositoryIntegrations.connect({
					projectId,
					organizationId,
					provider: "GITLAB",
					authMethod: "PAT",
					repositoryUrl: reference.url,
					repositoryOwner: reference.owner,
					repositoryName: reference.repo,
					credentialId: gitlabCredentialId,
				});
			} catch (error) {
				if ((error as { code?: string })?.code !== "CONFLICT") {
					failed.push(displayName(reference));
				}
			}
		}
		return failed;
	}

	/** Why the Living Memory repository cannot be used, if it cannot. */
	function memoryRefusal(): string | null {
		if (!livingMemory) {
			return null;
		}
		if (!memoryRepo) {
			return t("errors.repositoryFormat");
		}
		if (
			instructionsRepo &&
			repositoryKey(instructionsRepo) === repositoryKey(memoryRepo)
		) {
			return t("errors.memoryIsInstructions");
		}
		return null;
	}

	/** The project's connected repositories, as the sync settings list them. */
	async function connectedRepositories(projectId: string) {
		const { availableIntegrations } =
			await orpcClient.projects.instructions.repositorySync.get({
				projectId,
			});
		return availableIntegrations;
	}

	/**
	 * Syncs the chosen folders of the Living Memory repository into the new
	 * project's Living Memory and starts the first sync, as the Living Memory
	 * dialog does. A failure is reported; the project stands either way.
	 */
	async function configureLivingMemory(
		projectId: string,
		memory: RepositoryReference,
		integrations: Awaited<ReturnType<typeof connectedRepositories>>,
	) {
		const integration = integrations.find((i) =>
			sameRepository(
				{
					owner: memory.owner,
					name: memory.repo,
					provider: memory.provider,
				},
				i,
			),
		);
		if (!integration) {
			toast.error(t("errors.memoryNotConnected"));
			return;
		}
		const ref = memoryBranch.trim() || integration.defaultBranch;
		try {
			const saved =
				await orpcClient.projects.contexts.repositorySync.configure({
					projectId,
					organizationId,
					repositoryIntegrationId: integration.id,
					ref,
					paths: parseMemoryFolders(memoryFolders),
				});
			if ("syncQueued" in saved) {
				return;
			}
		} catch (error) {
			const mapped = contextSyncConfigureErrorMessage(error, ref);
			toast.error(
				t("errors.memoryNotConfigured", {
					reason: tMemory(mapped.key, mapped.values),
				}),
			);
			return;
		}
		try {
			const result =
				(await orpcClient.projects.contexts.repositorySync.syncNow({
					projectId,
					organizationId,
				})) as ContextSyncNowResult;
			const announced = contextSyncNowResultMessage(result);
			if (announced.tone === "error") {
				toast.error(tMemory(announced.key));
			}
		} catch {
			toast.error(t("errors.memoryNotSynced"));
		}
	}

	/**
	 * Points the new project's Coding Instructions at the connected
	 * instructions repository.
	 */
	async function configureInstructions(
		projectId: string,
		instructions: RepositoryReference,
		integrations: Awaited<ReturnType<typeof connectedRepositories>>,
	): Promise<void> {
		const instructionsIntegration = integrations.find((i) =>
			sameRepository(
				{
					owner: instructions.owner,
					name: instructions.repo,
					provider: instructions.provider,
				},
				i,
			),
		);
		if (!instructionsIntegration) {
			toast.error(t("errors.instructionsNotConnected"));
			return;
		}
		const ref =
			instructionsBranch.trim() || instructionsIntegration.defaultBranch;
		try {
			await orpcClient.projects.instructions.repositorySync.configure({
				projectId,
				repositoryIntegrationId: instructionsIntegration.id,
				ref,
				rootPath: repositorySyncTreeSelection(instructionsFolder),
			});
		} catch (error) {
			toast.error(
				t("errors.instructionsNotConfigured", {
					reason: tSync(configureErrorMessage(error).key, { ref }),
				}),
			);
		}
	}

	async function createProject() {
		if (!repo) {
			return;
		}
		const refusal = instructionsRefusal();
		setInstructionsProblem(refusal);
		const memoryIssue = memoryRefusal();
		setMemoryProblem(memoryIssue);
		if (refusal || memoryIssue) {
			if (moreOptions.current) {
				moreOptions.current.open = true;
			}
			return;
		}
		if (
			usesAzureDevOps &&
			!(credentialManagerEnabled && azureDevOpsCredentialId) &&
			azureDevOpsPat.trim() === ""
		) {
			setProblem(t("errors.azureDevOpsPatRequired"));
			return;
		}
		setProblem(null);
		setImporting(true);
		try {
			const { project } = await orpcClient.projects.create({
				name: name.trim(),
				description: description.trim() || undefined,
				techStack: preview.data?.techStack,
				organizationId,
				repositoryUrl: repo.htmlUrl,
				repositoryOwner: repo.owner,
				repositoryName: repo.name,
				defaultBranch: repo.defaultBranch,
			});
			const instructionsUrl = instructionsRepo
				? instructionsRepo.url
				: null;
			// The Living Memory repository is connected here only when it is
			// not one of the code repositories already listed.
			const memoryUrl =
				memoryRepo &&
				!chosenRepositoryKeys().has(repositoryKey(memoryRepo))
					? memoryRepo.url
					: null;
			const repoRoles: Record<string, "instructions" | "knowledge"> = {
				...(instructionsUrl
					? { [instructionsUrl]: "instructions" }
					: {}),
				...(memoryUrl ? { [memoryUrl]: "knowledge" } : {}),
			};
			try {
				// Azure DevOps repositories (and GitLab ones with a saved
				// credential) are connected first; the analysis then finds them
				// connected.
				const notConnected = await connectAzureDevOps(project.id);
				if (notConnected.length > 0) {
					toast.error(
						t("errors.azureDevOpsNotConnected", {
							repositories: notConnected.join(", "),
						}),
					);
				}
				const gitlabNotConnected = await connectGitLab(project.id);
				if (gitlabNotConnected.length > 0) {
					toast.error(
						t("errors.gitlabNotConnected", {
							repositories: gitlabNotConnected.join(", "),
						}),
					);
				}
				const setup = await orpcClient.projects.existingSetup.start({
					projectId: project.id,
					organizationId,
					repoUrls: [
						repo.htmlUrl,
						...extraCodeRepos.map((reference) => reference.url),
						...(instructionsUrl ? [instructionsUrl] : []),
						...(memoryUrl ? [memoryUrl] : []),
					],
					...(instructionsUrl
						? { repoTags: { [instructionsUrl]: "instructions" } }
						: {}),
					...(Object.keys(repoRoles).length > 0 ? { repoRoles } : {}),
					selectedDocumentTypes: [],
					projectTypes: [],
					projectName: project.name,
					...(credentialId ? { credentialId } : {}),
				});
				// A repository the connection could not read is skipped, not
				// refused: the project keeps only its link until it is added.
				if (setup?.skippedRepos?.length) {
					toast.error(
						t("errors.notConnected", {
							repositories: setup.skippedRepos.join(", "),
						}),
					);
				}
				// With more than one repository connected, the import is told
				// which one is the product's.
				const integrations =
					instructionsRepo ||
					memoryRepo ||
					extraCodeRepos.length > 0 ||
					productReference?.provider !== "GITHUB"
						? await connectedRepositories(project.id)
						: [];
				if (instructionsRepo) {
					await configureInstructions(
						project.id,
						instructionsRepo,
						integrations,
					);
				}
				if (memoryRepo) {
					await configureLivingMemory(
						project.id,
						memoryRepo,
						integrations,
					);
				}
				const repositoryIntegrationId = integrations.find((i) =>
					sameRepository(
						{
							owner: repo.owner,
							name: repo.name,
							provider: productReference?.provider,
						},
						i,
					),
				)?.id;
				await orpcClient.projects.repositoryImport.start({
					projectId: project.id,
					organizationId,
					...(repositoryIntegrationId
						? { repositoryIntegrationId }
						: {}),
				});
			} catch (error) {
				toast.error(
					t("errors.createdNotRead", { reason: errorMessage(error) }),
				);
			}
			toast.success(t("created"));
			setup?.onCreated();
			router.push(`${projectsBasePath}/${project.id}?tab=overview`);
		} catch (error) {
			setProblem(errorMessage(error));
		} finally {
			setImporting(false);
		}
	}

	/** Fills the field the picker was opened for with what it returned. */
	function applyPicked(picked: { source: string; defaultBranch: string }[]) {
		const target = pickerFor;
		setPickerFor(null);
		const last = picked[picked.length - 1];
		if (!last) {
			return;
		}
		if (target === "instructions") {
			setInstructionsSource(last.source);
			setInstructionsBranch(last.defaultBranch);
			setInstructionsProblem(null);
		} else if (target === "code") {
			for (const one of picked) {
				addCodeRepository(one.source);
			}
		} else if (target === "memory") {
			setMemorySource(last.source);
			setMemoryBranch(last.defaultBranch);
			setMemoryProblem(null);
		} else {
			chooseUrl(last.source);
		}
	}

	/** "Or browse repositories on GitHub · GitLab · Azure DevOps", for one field. */
	function browseLinks(target: NonNullable<typeof pickerFor>) {
		if (
			target === "product" &&
			setup?.host === "GITHUB" &&
			!github.data?.configured
		) {
			return null;
		}
		return (
			<p className="flex flex-wrap items-center gap-2 text-muted-foreground text-xs">
				<span>{t("browseOn")}</span>
				{(
					[
						["GITHUB", "GitHub"],
						["GITLAB", "GitLab"],
						["AZURE_DEVOPS", "Azure DevOps"],
					] as const
				)
					.filter(
						([provider]) =>
							target !== "product" ||
							((!setup || provider === setup.host) &&
								(provider !== "GITHUB" ||
									github.data?.configured !== false)),
					)
					.map(([provider, label]) => (
						<Button
							key={provider}
							type="button"
							size="sm"
							variant={target === "product" ? "outline" : "ghost"}
							disabled={pending}
							onClick={() => {
								setPickerProvider(provider);
								setPickerFor(target);
							}}
						>
							{provider === "GITHUB" && target === "product"
								? t("allGitHub")
								: label}
						</Button>
					))}
			</p>
		);
	}

	const aiFileCount = preview.data?.aiFileCount ?? 0;
	const pending = preview.isPending || importing;
	const reportBusy = setup?.onBusy;
	useEffect(() => {
		reportBusy?.(pending || savingToken);
	}, [reportBusy, pending, savingToken]);
	const ids = {
		source: `${id}-source`,
		token: `${id}-token`,
		azureDevOpsPat: `${id}-azure-devops-pat`,
		azureDevOpsPatHint: `${id}-azure-devops-pat-hint`,
		tokenHint: `${id}-token-hint`,
		tokenError: `${id}-token-error`,
		name: `${id}-name`,
		description: `${id}-description`,
		separate: `${id}-separate`,
		instructionsSource: `${id}-instructions-source`,
		instructionsBranch: `${id}-instructions-branch`,
		instructionsFolder: `${id}-instructions-folder`,
		instructionsFolderHint: `${id}-instructions-folder-hint`,
		instructionsError: `${id}-instructions-error`,
		codeSource: `${id}-code-source`,
		codeHint: `${id}-code-hint`,
		codeError: `${id}-code-error`,
		memory: `${id}-memory`,
		memorySource: `${id}-memory-source`,
		memoryBranch: `${id}-memory-branch`,
		memoryFolders: `${id}-memory-folders`,
		memoryFoldersHint: `${id}-memory-folders-hint`,
		memoryError: `${id}-memory-error`,
	};

	return (
		<div className="mx-auto w-full max-w-2xl">
			<GitHubRepoPicker
				open={pickerFor !== null && pickerProvider === "GITHUB"}
				onOpenChange={(next) => {
					if (!next) {
						setPickerFor(null);
					}
				}}
				organizationId={organizationId}
				onConfirm={(repos) => {
					const last = repos[repos.length - 1];
					if (pickerFor === "product" && last) {
						setPickerFor(null);
						choose(last);
						return;
					}
					applyPicked(
						repos.map((picked) => ({
							source: picked.fullName,
							defaultBranch: picked.defaultBranch,
						})),
					);
				}}
			/>
			<GitLabProjectPicker
				open={pickerFor !== null && pickerProvider === "GITLAB"}
				onOpenChange={(next) => {
					if (!next) {
						setPickerFor(null);
					}
				}}
				organizationId={organizationId}
				onConfirm={(repos) =>
					applyPicked(
						repos.map((picked) => ({
							source: picked.htmlUrl,
							defaultBranch: picked.defaultBranch,
						})),
					)
				}
			/>
			{active &&
				pickerFor !== null &&
				pickerProvider === "AZURE_DEVOPS" && (
					<AzureDevOpsPatRepoPicker
						open
						onOpenChange={(next) => {
							if (!next) {
								setPickerFor(null);
							}
						}}
						organizationId={organizationId}
						onConfirm={(repos, creds) => {
							if (creds?.pat) {
								// Read in this same tick, before the state has rendered:
								// the PAT typed in the picker, not a saved one.
								azureDevOpsPatRef.current = creds.pat;
								setAzureDevOpsPat(creds.pat);
								azureDevOpsCredentialIdRef.current = null;
								setAzureDevOpsCredentialId(null);
							}
							applyPicked(
								repos.map((picked) => ({
									source: picked.htmlUrl,
									defaultBranch: picked.defaultBranch ?? "",
								})),
							);
						}}
					/>
				)}
			<div
				className={
					setup
						? "flex min-w-0 flex-col gap-4"
						: "flex flex-col gap-4 rounded-lg border bg-card p-4 sm:p-6"
				}
			>
				<form
					className={
						setup && !setup.choosing && repo
							? "hidden"
							: "flex flex-col gap-1.5"
					}
					onSubmit={(event) => {
						event.preventDefault();
						if (!pending && !savingToken) {
							if (
								(!setup || setup.host === "GITHUB") &&
								typedReference?.provider === "GITHUB" &&
								githubSignIn.data === false &&
								github.data?.configured === false &&
								!credentialIdRef.current &&
								!github.isFetching
							) {
								setProblem(null);
								setNeedsAccess(true);
								return;
							}

							readTyped();
						}
					}}
				>
					{offerAccounts &&
						!repo &&
						!needsAccess &&
						!!accounts.data?.length && (
							<label className="mb-2 flex flex-col gap-1.5 text-sm">
								{onboarding("githubAccount")}
								<select
									className="h-9 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm"
									value={credentialId ?? ""}
									disabled={pending || savingToken}
									onChange={(event) =>
										chooseCredential(
											event.target.value || null,
										)
									}
								>
									<option value="">
										{onboarding("githubDefault")}
									</option>
									{accounts.data.map((account) => (
										<option
											key={account.id}
											value={account.id}
										>
											{account.externalAccountLogin
												? `@${account.externalAccountLogin} · `
												: ""}
											{account.label}
										</option>
									))}
								</select>
							</label>
						)}
					<Label htmlFor={ids.source}>{t("repositoryLabel")}</Label>
					<div className="flex gap-2">
						<Input
							id={ids.source}
							value={source}
							disabled={pending || savingToken}
							placeholder={
								setup
									? {
											GITHUB: "owner/repository",
											GITLAB: "https://gitlab.com/group/repository",
											AZURE_DEVOPS:
												"https://dev.azure.com/org/project/_git/repository",
										}[setup.host]
									: t("repositoryPlaceholder")
							}
							onChange={(e) => {
								setSource(e.target.value);
								// Keep an explicit account while typing. Clear credentials
								// obtained through recovery for a different repository.
								if (
									!offerAccounts ||
									!accounts.data?.some(
										(a) => a.id === credentialId,
									)
								) {
									chooseCredential(null);
								}
								setRepo(null);
								setProductReference(null);
								setNeedsAccess(false);
								setProblem(null);
							}}
						/>
						<Button
							type="submit"
							variant="outline"
							disabled={
								pending || savingToken || source.trim() === ""
							}
						>
							{t("read")}
						</Button>
					</div>
					{/* The catalog is served by the default connection, not a picked account. */}
					{!repo && !needsAccess && !pending && !credentialId && (
						<>
							{(!setup || setup.host === "GITHUB") && (
								<>
									{github.isLoading && (
										<output className="py-2 text-xs text-muted-foreground">
											{t("loadingRepositories")}
										</output>
									)}
									{matches.length > 0 && (
										<ul
											className="max-h-60 divide-y overflow-y-auto rounded-md border"
											aria-label={t("repositories")}
										>
											{matches
												.slice(0, previewLimit)
												.map((item) => (
													<li key={item.fullName}>
														<Button
															variant="ghost"
															type="button"
															className="w-full justify-start"
															onClick={() =>
																choose(item)
															}
														>
															<GithubIcon
																aria-hidden
																className="size-4 shrink-0"
															/>
															<span className="truncate">
																{item.fullName}
															</span>
															{item.isPrivate && (
																<LockIcon
																	aria-label={t(
																		"private",
																	)}
																	className="size-3.5 shrink-0 text-muted-foreground"
																/>
															)}
															<span className="ml-auto shrink-0 max-w-32 truncate text-xs text-muted-foreground">
																{
																	item.defaultBranch
																}
															</span>
														</Button>
													</li>
												))}
										</ul>
									)}
									{matches.length > previewLimit && (
										<p className="text-xs text-muted-foreground">
											{t("narrowSearch", {
												limit: previewLimit,
											})}
										</p>
									)}
									{github.data?.configured === false &&
									!source.trim() ? (
										githubSignIn.data ? (
											<div className="flex flex-wrap items-center justify-between gap-2 border-b py-3 text-sm">
												<span>{t("connectHint")}</span>
												<Button
													variant="outline"
													size="sm"
													type="button"
													onClick={signInWithGitHub}
												>
													<GithubIcon
														aria-hidden
														className="size-4"
													/>
													{t("connect")}
												</Button>
											</div>
										) : githubSignIn.isLoading ? null : (
											<p className="py-2 text-xs text-muted-foreground">
												{t("tokenConnectionHint")}
											</p>
										)
									) : github.isError ||
										(github.data?.configured &&
											github.data.error &&
											!matches.length) ? (
										<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
											{t("loadError")}{" "}
											<Button
												variant="ghost"
												size="sm"
												type="button"
												disabled={github.isFetching}
												onClick={() =>
													void github.refetch()
												}
											>
												{t("retry")}
											</Button>
										</div>
									) : github.data?.configured &&
										!matches.length ? (
										<p className="py-2 text-xs text-muted-foreground">
											{t("empty")}
										</p>
									) : null}
								</>
							)}
							{browseLinks("product")}
						</>
					)}
				</form>
				{usesAzureDevOps ? (
					<div className="flex flex-col gap-3">
						{credentialManagerEnabled ? (
							<CredentialPicker
								organizationId={organizationId}
								provider="AZURE_DEVOPS"
								kinds={["PAT"]}
								label={t("azureDevOpsPat.credentialLabel")}
								connectionLabel={t("azureDevOpsPat.pasteOne")}
								value={azureDevOpsCredentialId}
								onChange={setAzureDevOpsCredentialId}
								disabled={pending}
							/>
						) : null}
						{credentialManagerEnabled &&
						azureDevOpsCredentialId ? null : (
							<div className="flex flex-col gap-1.5">
								<Label htmlFor={ids.azureDevOpsPat}>
									{t("azureDevOpsPat.label")}
								</Label>
								<Input
									id={ids.azureDevOpsPat}
									type="password"
									autoComplete="off"
									value={azureDevOpsPat}
									disabled={pending}
									aria-describedby={ids.azureDevOpsPatHint}
									onChange={(e) =>
										setAzureDevOpsPat(e.target.value)
									}
								/>
								<p
									id={ids.azureDevOpsPatHint}
									className="text-muted-foreground text-xs"
								>
									{credentialManagerEnabled &&
									saveAzureDevOpsPat
										? t("azureDevOpsPat.hintSaved")
										: t("azureDevOpsPat.hint")}
								</p>
								{credentialManagerEnabled ? (
									<SaveInCredentialManagerFields
										save={saveAzureDevOpsPat}
										onSaveChange={setSaveAzureDevOpsPat}
										label={azureDevOpsPatLabel}
										onLabelChange={setAzureDevOpsPatLabel}
										labelPlaceholder={t(
											"azureDevOpsPat.namePlaceholder",
										)}
										labelHint={t("azureDevOpsPat.nameHint")}
										disabled={pending}
									/>
								) : null}
							</div>
						)}
					</div>
				) : null}
				{usesGitLab && credentialManagerEnabled ? (
					<CredentialPicker
						organizationId={organizationId}
						provider="GITLAB"
						kinds={["PAT", "OAUTH"]}
						label={t("gitlabCredential.label")}
						connectionLabel={t("gitlabCredential.connection")}
						value={gitlabCredentialId}
						onChange={setGitLabCredentialId}
						disabled={pending}
					/>
				) : null}
				{preview.isPending ? (
					<p
						className="flex items-center gap-2 text-muted-foreground text-sm"
						aria-live="polite"
					>
						<Loader2Icon
							className="size-4 motion-safe:animate-spin"
							aria-hidden="true"
						/>
						{t("reading")}
					</p>
				) : null}
				{needsAccess ? (
					<div className="flex flex-col gap-2 rounded-md border p-3">
						<p className="font-medium text-sm">
							{t("access.title")}
						</p>
						{githubSignIn.data && (
							<Button
								type="button"
								variant="outline"
								disabled={pending || savingToken}
								onClick={() => void signInWithGitHub()}
							>
								{t("access.signIn")}
							</Button>
						)}
						{credentialManagerEnabled && (
							<CredentialPicker
								organizationId={organizationId}
								provider="GITHUB"
								kinds={["PAT", "OAUTH", "GITHUB_APP_USER"]}
								label={t("access.saved")}
								connectionLabel={t("access.choose")}
								disabled={savingToken || pending}
								value={credentialId}
								onChange={(id) =>
									id
										? adoptSavedCredential(id)
										: chooseCredential(null)
								}
							/>
						)}
						<form
							className="flex flex-col gap-1.5"
							onSubmit={(event) => {
								event.preventDefault();
								if (
									token.trim() !== "" &&
									!savingToken &&
									!needsGitHubTokenConfirmation(
										tokenCheck,
										permissionsConfirmed,
									)
								) {
									void saveToken();
								}
							}}
						>
							<Label htmlFor={ids.token}>
								{githubSignIn.data || credentialManagerEnabled
									? t("access.tokenLabel")
									: t("access.plainTokenLabel")}
							</Label>
							<div className="flex gap-2">
								<Input
									id={ids.token}
									type="password"
									autoComplete="off"
									value={token}
									disabled={savingToken}
									onChange={(e) => {
										setToken(e.target.value);
										setTokenProblem(null);
										setExistingSavedToken(null);
										setTokenCheck(null);
										setPermissionsConfirmed(false);
									}}
									aria-invalid={
										tokenProblem ? true : undefined
									}
									aria-describedby={
										[
											tokenProblem
												? ids.tokenError
												: null,
											credentialManagerEnabled &&
											saveTokenAsCredential
												? null
												: ids.tokenHint,
										]
											.filter(Boolean)
											.join(" ") || undefined
									}
								/>
								<Button
									type="submit"
									disabled={
										savingToken ||
										token.trim() === "" ||
										needsGitHubTokenConfirmation(
											tokenCheck,
											permissionsConfirmed,
										)
									}
								>
									{savingToken ? (
										<Loader2Icon
											className="size-4 motion-safe:animate-spin"
											aria-hidden="true"
										/>
									) : null}
									{t("access.save")}
								</Button>
							</div>
							{tokenProblem ? (
								<FormProblem id={ids.tokenError}>
									{tokenProblem}
								</FormProblem>
							) : null}
							{credentialManagerEnabled ? (
								<SaveInCredentialManagerFields
									save={saveTokenAsCredential}
									onSaveChange={(next) => {
										setSaveTokenAsCredential(next);
										setExistingSavedToken(null);
									}}
									label={tokenLabel}
									onLabelChange={setTokenLabel}
									disabled={savingToken}
								/>
							) : null}
							{tokenCheck ? (
								<GitHubTokenChecklist
									refusal={tokenCheck}
									confirmed={permissionsConfirmed}
									onConfirmedChange={setPermissionsConfirmed}
								/>
							) : null}
							{existingSavedToken ? (
								<SavedTokenReusePrompt
									existing={existingSavedToken}
									busy={savingToken}
									onUse={() =>
										adoptSavedCredential(
											existingSavedToken.id,
										)
									}
									onSaveAsNew={() => void saveToken(true)}
								/>
							) : null}
							{credentialManagerEnabled &&
							saveTokenAsCredential ? null : (
								<p
									id={ids.tokenHint}
									className="text-muted-foreground text-xs"
								>
									{t("access.tokenHint")}
								</p>
							)}
						</form>
					</div>
				) : null}
				{repo && setup?.choosing ? (
					<Button onClick={setup.onPreview} type="button">
						<span className="truncate">
							{repo.owner}/{repo.name}
						</span>{" "}
						→
					</Button>
				) : repo ? (
					<form
						className={
							setup
								? "flex flex-col gap-3 [overflow-wrap:anywhere]"
								: "flex flex-col gap-6"
						}
						aria-label={t("detailsLabel")}
						onSubmit={(event) => {
							event.preventDefault();
							if (!pending && name.trim() !== "") {
								void createProject();
							}
						}}
					>
						<p className="text-sm">
							<a
								href={repo.htmlUrl}
								target="_blank"
								rel="noreferrer"
								className="underline"
							>
								{`${repo.owner}/${repo.name}`}
							</a>{" "}
							<span className="text-muted-foreground">
								({repo.defaultBranch})
							</span>
						</p>
						<div className="flex flex-col gap-1.5">
							<Label htmlFor={ids.name}>{t("nameLabel")}</Label>
							<Input
								id={ids.name}
								maxLength={255}
								value={name}
								required
								disabled={pending}
								onChange={(e) => setName(e.target.value)}
							/>
						</div>
						<div className="flex flex-col gap-1.5">
							<Label htmlFor={ids.description}>
								{t("descriptionLabel")}
							</Label>
							<Textarea
								id={ids.description}
								value={description}
								rows={3}
								maxLength={5000}
								disabled={pending}
								onChange={(e) => setDescription(e.target.value)}
							/>
						</div>
						<details
							ref={moreOptions}
							className="space-y-4 border-y py-3 text-sm"
						>
							<summary className="cursor-pointer font-medium">
								{t("moreRepositories")}
							</summary>
							<div className="flex flex-col gap-3">
								<div className="flex items-start gap-2">
									<Checkbox
										id={ids.separate}
										checked={separateInstructions}
										disabled={pending}
										onCheckedChange={(checked) => {
											setSeparateInstructions(
												checked === true,
											);
											setInstructionsProblem(null);
										}}
									/>
									<Label
										htmlFor={ids.separate}
										className="font-normal leading-snug"
									>
										{t("instructions.separate")}
									</Label>
								</div>
								{separateInstructions ? (
									<fieldset className="flex flex-col gap-4 rounded-md border p-3">
										<legend className="px-1 font-medium text-sm">
											{t("instructions.legend")}
										</legend>
										<div className="flex flex-col gap-1.5">
											<Label
												htmlFor={ids.instructionsSource}
											>
												{t("repositoryLabel")}
											</Label>
											<Input
												id={ids.instructionsSource}
												value={instructionsSource}
												disabled={pending}
												placeholder={t(
													"repositoryPlaceholder",
												)}
												aria-invalid={
													instructionsProblem
														? true
														: undefined
												}
												aria-describedby={
													instructionsProblem
														? ids.instructionsError
														: undefined
												}
												onChange={(e) => {
													setInstructionsSource(
														e.target.value,
													);
													setInstructionsBranch("");
													setInstructionsProblem(
														null,
													);
												}}
											/>
											{browseLinks("instructions")}
										</div>
										<div className="grid gap-4 sm:grid-cols-2">
											<div className="flex flex-col gap-1.5">
												<Label
													htmlFor={
														ids.instructionsBranch
													}
												>
													{t(
														"instructions.branchLabel",
													)}
												</Label>
												<Input
													id={ids.instructionsBranch}
													value={instructionsBranch}
													disabled={pending}
													placeholder={t(
														"instructions.branchPlaceholder",
													)}
													onChange={(e) =>
														setInstructionsBranch(
															e.target.value,
														)
													}
												/>
											</div>
											<div className="flex flex-col gap-1.5">
												<Label
													htmlFor={
														ids.instructionsFolder
													}
												>
													{t(
														"instructions.folderLabel",
													)}
												</Label>
												<Input
													id={ids.instructionsFolder}
													value={instructionsFolder}
													disabled={pending}
													placeholder={t(
														"instructions.folderPlaceholder",
													)}
													aria-describedby={
														ids.instructionsFolderHint
													}
													onChange={(e) =>
														setInstructionsFolder(
															e.target.value,
														)
													}
												/>
											</div>
										</div>
										<p
											id={ids.instructionsFolderHint}
											className="text-muted-foreground text-xs"
										>
											{t("instructions.folderHint")}
										</p>
										{instructionsProblem ? (
											<p
												id={ids.instructionsError}
												role="alert"
												className="text-destructive text-xs"
											>
												{instructionsProblem}
											</p>
										) : null}
									</fieldset>
								) : null}
							</div>
							<fieldset className="flex flex-col gap-3">
								<legend className="font-medium text-sm">
									{t("code.legend")}
								</legend>
								<p
									id={ids.codeHint}
									className="text-muted-foreground text-xs"
								>
									{t("code.hint")}
								</p>
								{codeRepositories.length > 0 ? (
									<ul className="flex flex-col gap-1">
										{codeRepositories.map((value) => (
											<li
												key={value}
												className="flex items-center justify-between gap-2 rounded-md border px-3 py-1.5 text-sm"
											>
												<span>{value}</span>
												<Button
													type="button"
													variant="ghost"
													size="sm"
													disabled={pending}
													aria-label={t(
														"code.remove",
														{
															repository: value,
														},
													)}
													onClick={() =>
														setCodeRepositories(
															(list) =>
																list.filter(
																	(item) =>
																		item !==
																		value,
																),
														)
													}
												>
													{t("code.removeShort")}
												</Button>
											</li>
										))}
									</ul>
								) : null}
								<div className="flex flex-col gap-1.5">
									<Label htmlFor={ids.codeSource}>
										{t("repositoryLabel")}
									</Label>
									<div className="flex gap-2">
										<Input
											id={ids.codeSource}
											value={codeSource}
											disabled={pending}
											placeholder={t(
												"repositoryPlaceholder",
											)}
											aria-invalid={
												codeProblem ? true : undefined
											}
											aria-describedby={
												codeProblem
													? `${ids.codeHint} ${ids.codeError}`
													: ids.codeHint
											}
											onChange={(e) => {
												setCodeSource(e.target.value);
												setCodeProblem(null);
											}}
											onKeyDown={(e) => {
												if (e.key === "Enter") {
													e.preventDefault();
													if (
														codeSource.trim() !== ""
													) {
														addCodeRepository(
															codeSource,
														);
													}
												}
											}}
										/>
										<Button
											type="button"
											variant="outline"
											disabled={
												pending ||
												codeSource.trim() === ""
											}
											onClick={() =>
												addCodeRepository(codeSource)
											}
										>
											{t("code.add")}
										</Button>
									</div>
									{browseLinks("code")}
									{codeProblem ? (
										<p
											id={ids.codeError}
											role="alert"
											className="text-destructive text-xs"
										>
											{codeProblem}
										</p>
									) : null}
								</div>
							</fieldset>
							<div className="flex flex-col gap-3">
								<div className="flex items-start gap-2">
									<Checkbox
										id={ids.memory}
										checked={livingMemory}
										disabled={pending}
										onCheckedChange={(checked) => {
											setLivingMemory(checked === true);
											setMemoryProblem(null);
										}}
									/>
									<Label
										htmlFor={ids.memory}
										className="font-normal leading-snug"
									>
										{t("memory.toggle")}
									</Label>
								</div>
								{livingMemory ? (
									<fieldset className="flex flex-col gap-4 rounded-md border p-3">
										<legend className="px-1 font-medium text-sm">
											{t("memory.legend")}
										</legend>
										<div className="flex flex-col gap-1.5">
											<Label htmlFor={ids.memorySource}>
												{t("repositoryLabel")}
											</Label>
											<Input
												id={ids.memorySource}
												value={memorySource}
												disabled={pending}
												placeholder={t(
													"memory.repositoryPlaceholder",
												)}
												aria-invalid={
													memoryProblem
														? true
														: undefined
												}
												aria-describedby={
													memoryProblem
														? ids.memoryError
														: undefined
												}
												onChange={(e) => {
													setMemorySource(
														e.target.value,
													);
													setMemoryBranch("");
													setMemoryProblem(null);
												}}
											/>
											{browseLinks("memory")}
										</div>
										<div className="grid gap-4 sm:grid-cols-2">
											<div className="flex flex-col gap-1.5">
												<Label
													htmlFor={ids.memoryBranch}
												>
													{t(
														"instructions.branchLabel",
													)}
												</Label>
												<Input
													id={ids.memoryBranch}
													value={memoryBranch}
													disabled={pending}
													placeholder={t(
														"instructions.branchPlaceholder",
													)}
													onChange={(e) =>
														setMemoryBranch(
															e.target.value,
														)
													}
												/>
											</div>
											<div className="flex flex-col gap-1.5">
												<Label
													htmlFor={ids.memoryFolders}
												>
													{t("memory.foldersLabel")}
												</Label>
												<Input
													id={ids.memoryFolders}
													value={memoryFolders}
													disabled={pending}
													placeholder={t(
														"instructions.folderPlaceholder",
													)}
													aria-describedby={
														ids.memoryFoldersHint
													}
													onChange={(e) =>
														setMemoryFolders(
															e.target.value,
														)
													}
												/>
											</div>
										</div>
										<p
											id={ids.memoryFoldersHint}
											className="text-muted-foreground text-xs"
										>
											{t("memory.foldersHint")}
										</p>
										{memoryProblem ? (
											<p
												id={ids.memoryError}
												role="alert"
												className="text-destructive text-xs"
											>
												{memoryProblem}
											</p>
										) : null}
									</fieldset>
								) : null}
							</div>
						</details>
						{aiFileCount > 0 ? (
							<p className="text-sm">
								{separateInstructions
									? t("aiFilesStay", { count: aiFileCount })
									: t("aiFilesMove", { count: aiFileCount })}
							</p>
						) : null}
						<p className="text-muted-foreground text-sm">
							{t("next")}
						</p>
						<div
							className={
								setup
									? "sticky bottom-0 flex justify-end bg-background py-2"
									: "flex justify-end"
							}
						>
							<Button
								type="submit"
								disabled={pending || name.trim() === ""}
							>
								{importing ? (
									<Loader2Icon
										className="size-4 motion-safe:animate-spin"
										aria-hidden="true"
									/>
								) : null}
								{t("create")}
							</Button>
						</div>
					</form>
				) : null}
				{problem ? <FormProblem>{problem}</FormProblem> : null}
			</div>
		</div>
	);
}

/**
 * A problem with the form, readable without telling colors apart: a warning
 * icon and body-size text, announced as an alert.
 */
function FormProblem({ id, children }: { id?: string; children: ReactNode }) {
	return (
		<p
			id={id}
			role="alert"
			className="flex items-start gap-1.5 font-medium text-destructive text-sm"
		>
			<TriangleAlertIcon
				className="mt-0.5 size-4 shrink-0"
				aria-hidden="true"
			/>
			<span>{children}</span>
		</p>
	);
}
