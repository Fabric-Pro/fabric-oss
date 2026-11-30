/**
 * "Import project from repository" (specs/2026-10-21-ai-artifacts-hub §3.1
 * step 1): read a GitHub repository the user can reach and propose the new
 * project's name, description, tech stack and phase, and say how many AI
 * tool files it holds (offered for moving right after the import).
 *
 * Read-only: nothing is created here. The import itself is `projects.create`
 * followed by `projects.existingSetup.start`, which connects the repository
 * with the same credential and starts the code analysis.
 *
 * The description is written by the model from the README and manifests;
 * when the model is unavailable it falls back to the repository's own
 * description and the README's first paragraph, so the import never depends
 * on an AI provider.
 *
 * `credentialId` reads with a token saved in the credential manager (the
 * import form's "Save in the credential manager"), resolved as the caller;
 * refused while the credential manager is off. Without it the person's
 * GitHub connection is used, as before.
 *
 * GitLab and Azure DevOps repositories are named by `repositoryUrl`. With
 * `credentialId` they are read with that credential-manager credential,
 * resolved as the caller and probed against the repository (the same check
 * `repositoryIntegrations.connect` makes before binding it). Without one,
 * GitLab reads with the person's GitLab connection in the organization, and
 * Azure DevOps, which has no stored connection, with the PAT the form sends
 * (`azureDevOpsPat`), used for this read only and never stored here. Both are
 * read at the default branch's current commit.
 *
 * AUTHORIZATION: tenantProtectedProcedure + PROJECT_CREATE in the resolved
 * organization (as `projects.create`), membership verified.
 */
import { ORPCError } from "@orpc/client";
import { generateText, getAIModelWithMetadata } from "@repo/ai";
import { isManifestPath, parseTechStack } from "@repo/atlas";
import {
	fetchProviderDefaultBranch,
	listRepositoryTree,
	listRepositoryTreeAtCommit,
	type RepositoryTreeEntry,
	readRepositoryFile,
	readRepositoryFileAtCommit,
	resolveRepositoryBranchHead,
} from "@repo/connectors";
import { parseRepoUrl } from "@repo/database";
import {
	planConsolidation,
	type RepositoryProfile,
	repositoryProfile,
} from "@repo/instructions";
import { resolveCredential } from "@repo/integrations/credential-manager";
import { getGitHubWorkflowCredential } from "@repo/integrations/github";
import { getGitLabConnectionToken } from "@repo/integrations/gitlab";
import { REPOSITORY_CREDENTIAL_KINDS } from "@repo/integrations/repo-auth";
import { logger } from "@repo/logs";
import { z } from "zod";
import {
	Permissions,
	requirePermission,
	resolveOrganizationId,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";
import { resolveCredentialActor } from "../../credential-manager/lib/context";
import { verifyOrganizationMembership } from "../../organizations/lib/membership";
import { resolveSavedCredentialForRepository } from "./repository-integrations/lib/saved-credential";

const MAX_MANIFESTS = 20;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_README_CHARS = 12_000;
const MAX_TECH = 15;

const SYSTEM_PROMPT = `You write the brief of a software project for a delivery platform, from its repository's README and dependency manifests.
Write 3–6 sentences of plain prose: what the product is and who it is for, its main capabilities, and how it is built (architecture and key technologies).
Use only facts present in the input; never invent features, customers or numbers. No headings, no lists, no marketing language.`;

/** Markdown to plain prose: no images, badges, HTML, emphasis or link syntax. */
function plainText(block: string): string {
	return block
		.replace(/!\[[^\]]*\]\([^)]*\)/g, "")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/<[^>]+>/g, "")
		.replace(/[*_`]+/g, "")
		.replace(/^\s*[-*+]\s+/gm, "")
		.replace(/\s+/g, " ")
		.trim();
}

/** The README's opening prose, up to about 700 characters: the brief when no model is available. */
function readmeBrief(readme: string): string {
	const parts: string[] = [];
	let length = 0;
	for (const raw of readme.split(/\r?\n\s*\r?\n/)) {
		const block = raw.trim();
		if (
			block === "" ||
			block.startsWith("#") ||
			block.startsWith("```") ||
			block.startsWith("|") ||
			block.startsWith("[!")
		) {
			if (parts.length > 0 && block.startsWith("#")) {
				break;
			}
			continue;
		}
		const text = plainText(block);
		if (text.length < 20) {
			continue;
		}
		parts.push(text);
		length += text.length;
		if (length > 700) {
			break;
		}
	}
	return parts.join("\n\n");
}

/** Package names folded into the technology a person would name. */
const TECH_FAMILIES: [RegExp, string][] = [
	[/^microsoft\.aspnetcore/i, "ASP.NET Core"],
	[/^microsoft\.entityframeworkcore/i, "Entity Framework Core"],
	[/^microsoft\.orleans/i, "Orleans"],
	[/^microsoft\.azure\.cosmos/i, "Azure Cosmos DB"],
	[/^azure\./i, "Azure SDK"],
	[/^react-dom$/i, "React"],
	[/^react$/i, "React"],
	[/^next$/i, "Next.js"],
	[/^vue$/i, "Vue"],
	[/^@angular\/core$/i, "Angular"],
	[/^vite$/i, "Vite"],
	[/^tailwindcss$/i, "Tailwind CSS"],
	[/^typescript$/i, "TypeScript"],
	[/^express$/i, "Express"],
	[/^django$/i, "Django"],
	[/^fastapi$/i, "FastAPI"],
	[/^flask$/i, "Flask"],
];

function familyOf(raw: string): string | null {
	// Manifests can carry a BOM, zero-width characters or surrounding space.
	const name = raw.replace(/[​-‍﻿]/g, "").trim();
	if (/\.(testing|tests?)$|^xunit|^nunit|^moq$/i.test(name)) {
		return null;
	}
	for (const [pattern, family] of TECH_FAMILIES) {
		if (pattern.test(name)) {
			return family;
		}
	}
	return name;
}

function techNames(manifests: { path: string; content: string }[]): string[] {
	const entries = parseTechStack(manifests).filter(
		(entry) =>
			!entry.dev &&
			(entry.kind === "framework" || entry.kind === "runtime"),
	);
	const names: string[] = [];
	for (const entry of entries) {
		const name = familyOf(entry.name);
		if (name && !names.includes(name)) {
			names.push(name);
		}
	}
	return names.slice(0, MAX_TECH);
}

/**
 * The phase a repository suggests, from its file list: application code means
 * the product is being built; documents alone mean it is still being planned.
 * `null` (nothing proposed; the person chooses) when the file list could not
 * be read or holds nothing that counts.
 */
export function proposedPhaseOf(
	profile: RepositoryProfile | null,
): "DEVELOPMENT_EXECUTION" | "DISCOVERY_PLANNING" | null {
	if (!profile || profile.kind === "empty") {
		return null;
	}
	return profile.codeFileCount > 0
		? "DEVELOPMENT_EXECUTION"
		: "DISCOVERY_PLANNING";
}

/** A saved GitHub credential the caller may use, as a token to read with. */
async function savedImportCredential(
	credentialId: string,
	organizationId: string | null,
	userId: string,
): Promise<{ kind: "pat" | "oauth"; token: string }> {
	if (!organizationId) {
		throw new ORPCError("BAD_REQUEST", {
			message: "A saved credential needs an organization.",
		});
	}
	// Refuses while the credential manager is off.
	const actor = await resolveCredentialActor(organizationId, userId);
	const resolved = await resolveCredential({
		credentialId,
		actor: { type: "user", ...actor },
		requirement: { provider: "GITHUB", kinds: REPOSITORY_CREDENTIAL_KINDS },
	});
	if (!resolved.ok) {
		throw new ORPCError("BAD_REQUEST", {
			message: "This saved GitHub token cannot be used here.",
			data: { code: "REPOSITORY_UNREADABLE" },
		});
	}
	return {
		kind: resolved.value.credential.kind === "PAT" ? "pat" : "oauth",
		token: resolved.value.token,
	};
}

type ProposalInput = {
	userId: string;
	organizationId: string | null | undefined;
	owner: string;
	repoName: string;
	htmlUrl: string;
	defaultBranch: string;
	repoDescription: string | null;
	language: string | null;
	/** How the prompt names the repository's own description ("GitHub", ...). */
	providerName: string;
	listTree: () => Promise<
		| { ok: true; entries: RepositoryTreeEntry[] }
		| { ok: false; outcome: string }
	>;
	readFile: (
		path: string,
	) => Promise<
		| { ok: true; state: "found"; bytes: Uint8Array }
		| { ok: true; state: string }
		| { ok: false }
	>;
};

/**
 * The proposal from a repository the caller could read: its file list, README
 * and manifests, the same for every provider.
 */
async function proposeProject(input: ProposalInput) {
	const { owner, repoName, repoDescription, language } = input;
	// The repository itself was read already, so a tree that does not come
	// back in time (a large repository, a slow answer) only costs the
	// proposal its stack and file count: the README is read by name.
	const tree = await input.listTree();
	if (!tree.ok) {
		logger.warn("[projects.import] repository tree read failed", {
			outcome: tree.outcome,
			provider: input.providerName,
		});
	}
	const files: Pick<
		RepositoryTreeEntry,
		"path" | "type" | "blobId" | "mode"
	>[] = tree.ok
		? tree.entries.filter((entry) => entry.type === "file")
		: [{ path: "README.md", type: "file" as const }];
	const read = async (path: string) => {
		const result = await input.readFile(path);
		return result.ok && result.state === "found" && "bytes" in result
			? Buffer.from(result.bytes).toString("utf8")
			: null;
	};

	const readmePath =
		files.find((f) => /^readme(\.md|\.markdown|\.txt)?$/i.test(f.path))
			?.path ?? null;
	const manifestPaths = files
		.map((f) => f.path)
		.filter(
			(path) =>
				isManifestPath(path) &&
				path.split("/").length <= 4 &&
				!/(^|\/)(node_modules|vendor|dist|build|test|tests|examples?)\//i.test(
					path,
				),
		)
		.sort((a, b) => a.split("/").length - b.split("/").length)
		.slice(0, MAX_MANIFESTS);
	const [readme, ...manifestContents] = await Promise.all([
		readmePath ? read(readmePath) : Promise.resolve(null),
		...manifestPaths.map(read),
	]);
	const manifests = manifestPaths
		.map((path, i) => ({ path, content: manifestContents[i] ?? null }))
		.filter(
			(m): m is { path: string; content: string } => m.content !== null,
		);

	const techStack = techNames(manifests);
	if (language && !techStack.includes(language)) {
		techStack.unshift(language);
	}

	const fallback = [
		repoDescription?.trim(),
		readme ? readmeBrief(readme) : "",
	]
		.filter((part): part is string => !!part)
		.join("\n\n");
	let description = fallback;
	let generated = false;
	if (readme || manifests.length > 0) {
		try {
			const { model, trackUsage } = await getAIModelWithMetadata(
				{ taskType: "SIMPLE", complexity: "medium" },
				{
					userId: input.userId,
					organizationId: input.organizationId ?? undefined,
					jobType: "context-summarization",
				},
			);
			const result = await generateText({
				model,
				instructions: SYSTEM_PROMPT,
				prompt: [
					`Repository: ${owner}/${repoName}`,
					repoDescription
						? `${input.providerName} description: ${repoDescription}`
						: "",
					`Detected technologies: ${techStack.join(", ") || "unknown"}`,
					readme
						? `README:\n${readme.slice(0, MAX_README_CHARS)}`
						: "",
					...manifests
						.slice(0, 5)
						.map(
							(m) =>
								`Manifest ${m.path}:\n${m.content.slice(0, 2000)}`,
						),
				]
					.filter(Boolean)
					.join("\n\n"),
			});
			trackUsage();
			if (result.text.trim().length > 0) {
				description = result.text.trim();
				generated = true;
			}
		} catch (error) {
			logger.warn(
				"[projects.import] brief generation failed; using README",
				{
					error: error instanceof Error ? error.name : typeof error,
				},
			);
		}
	}

	const plan = planConsolidation(
		files.map((f) => ({
			path: f.path,
			...(f.blobId ? { oid: f.blobId } : {}),
			...(f.mode ? { mode: f.mode } : {}),
		})),
	);
	const projectPhase = proposedPhaseOf(
		tree.ok ? repositoryProfile(files.map((f) => f.path)) : null,
	);
	return {
		repository: {
			owner,
			name: repoName,
			htmlUrl: input.htmlUrl,
			defaultBranch: input.defaultBranch,
		},
		name: repoName,
		description,
		descriptionGenerated: generated,
		techStack,
		projectPhase,
		aiFileCount: plan.items.filter((item) => item.defaultIncluded).length,
	};
}

const PROVIDER_NAMES = { GITLAB: "GitLab", AZURE_DEVOPS: "Azure DevOps" };

function unreadable(message: string): ORPCError<"BAD_REQUEST", unknown> {
	return new ORPCError("BAD_REQUEST", {
		message,
		data: { code: "REPOSITORY_UNREADABLE" },
	});
}

/**
 * A GitLab or Azure DevOps repository, read at its default branch's current
 * commit. The token only ever goes to the provider's own API: GitLab's
 * configured host, Azure DevOps's `dev.azure.com` or `*.visualstudio.com`
 * (the URL must parse as that provider's, so a lookalike host is refused).
 */
async function previewHostedRepository(input: {
	provider: "GITLAB" | "AZURE_DEVOPS";
	repositoryUrl: string;
	azureDevOpsPat?: string;
	credentialId?: string;
	userId: string;
	organizationId: string | null;
}) {
	const providerName = PROVIDER_NAMES[input.provider];
	const parsed = parseRepoUrl(input.repositoryUrl);
	if (!parsed || parsed.provider !== input.provider) {
		throw new ORPCError("BAD_REQUEST", {
			message: `That is not a ${providerName} repository URL.`,
			data: { code: "REPOSITORY_URL_INVALID" },
		});
	}
	let token: string;
	let gitlabAuth: "bearer" | "private-token" | undefined;
	if (input.credentialId) {
		if (!input.organizationId) {
			throw new ORPCError("BAD_REQUEST", {
				message: "A saved credential needs an organization.",
			});
		}
		// Refuses while the credential manager is off, and a credential the
		// caller may not use or that cannot read this repository.
		const actor = await resolveCredentialActor(
			input.organizationId,
			input.userId,
		);
		const resolved = await resolveSavedCredentialForRepository({
			credentialId: input.credentialId,
			actor,
			provider: input.provider,
			repositoryUrl: parsed.url,
			owner: parsed.owner,
			repo: parsed.name,
		}).catch((error: unknown) => {
			throw unreadable(
				error instanceof Error && error.message
					? error.message
					: `This saved credential cannot read ${parsed.owner}/${parsed.name}.`,
			);
		});
		token = resolved.token;
		gitlabAuth =
			resolved.credential.kind === "PAT" ? "private-token" : "bearer";
	} else if (input.provider === "GITLAB") {
		const connection = input.organizationId
			? await getGitLabConnectionToken(
					{
						userId: input.userId,
						organizationId: input.organizationId,
					},
					{ mode: "strict" },
				)
			: null;
		if (!connection?.ok) {
			throw new ORPCError("PRECONDITION_FAILED", {
				message:
					"Connect GitLab in your integrations to import a GitLab repository.",
				data: { code: "GITLAB_NOT_CONNECTED" },
			});
		}
		// The connectors read gitlab.com only; a connection to another GitLab
		// host must not send its token there.
		if (connection.origin !== "https://gitlab.com") {
			throw unreadable(
				"Only gitlab.com repositories can be imported for now.",
			);
		}
		token = connection.accessToken;
		gitlabAuth =
			connection.issuer?.kind === "pat" ? "private-token" : "bearer";
	} else {
		token = input.azureDevOpsPat ?? "";
	}
	const repository = {
		provider: input.provider,
		token,
		repositoryUrl: parsed.url,
		owner: parsed.owner,
		repo: parsed.name,
		...(input.provider === "AZURE_DEVOPS"
			? {
					azureOrganization: parsed.owner,
					azureDevOpsAuth: "basic" as const,
				}
			: { gitlabAuth }),
	};
	const defaultBranch = await fetchProviderDefaultBranch(repository);
	if (!defaultBranch) {
		logger.warn("[projects.import] repository metadata read failed", {
			provider: input.provider,
		});
		throw unreadable(
			`Your ${providerName} ${input.provider === "GITLAB" ? "connection" : "token"} cannot see ${parsed.owner}/${parsed.name}. Check the URL, or give the ${input.provider === "GITLAB" ? "connection" : "token"} access to it.`,
		);
	}
	const head = await resolveRepositoryBranchHead({
		...repository,
		branch: defaultBranch,
	});
	if (!head.ok) {
		throw unreadable(
			head.outcome === "unauthorized" || head.outcome === "not-found"
				? `Your ${providerName} access cannot read ${parsed.owner}/${parsed.name}.`
				: `Couldn't reach ${providerName} to read the repository. Try again.`,
		);
	}
	return proposeProject({
		userId: input.userId,
		organizationId: input.organizationId,
		owner: parsed.owner,
		repoName: parsed.name,
		htmlUrl: parsed.url,
		defaultBranch,
		repoDescription: null,
		language: null,
		providerName,
		listTree: () =>
			listRepositoryTreeAtCommit({ ...repository, sha: head.commitSha }),
		readFile: (path) =>
			readRepositoryFileAtCommit({
				...repository,
				sha: head.commitSha,
				path,
				maxBytes: MAX_FILE_BYTES,
			}),
	});
}

export const previewRepositoryImportProcedure = tenantProtectedProcedure
	.use(requirePermission(Permissions.PROJECT_CREATE))
	.route({
		method: "POST",
		path: "/projects/import/preview",
		tags: ["Projects"],
		summary:
			"Propose a project's name, brief, tech stack and phase from a repository",
	})
	.input(
		z
			.object({
				organizationId: z.string().nullable().optional(),
				/** Where the repository lives; GitHub when omitted. */
				provider: z
					.enum(["GITHUB", "GITLAB", "AZURE_DEVOPS"])
					.optional(),
				/** GitHub: the repository by owner and name. */
				owner: z
					.string()
					.regex(/^[A-Za-z0-9-]{1,100}$/)
					.optional(),
				repo: z
					.string()
					.regex(/^[A-Za-z0-9._-]{1,100}$/)
					.optional(),
				/** GitLab and Azure DevOps: the repository's web or clone URL. */
				repositoryUrl: z.string().min(1).max(500).optional(),
				/** Azure DevOps: the PAT the repository will be connected with. */
				azureDevOpsPat: z.string().min(1).max(500).optional(),
				/** Omitted for a pasted URL: read from GitHub. */
				defaultBranch: z.string().min(1).max(255).optional(),
				/** The repository's own description and main language, from the picker. */
				description: z.string().max(1000).nullable().optional(),
				language: z.string().max(100).nullable().optional(),
				/** A saved GitHub credential to read with (see above). */
				credentialId: z.string().min(1).optional(),
			})
			.superRefine((value, ctx) => {
				const provider = value.provider ?? "GITHUB";
				if (provider === "GITHUB") {
					if (!value.owner || !value.repo) {
						ctx.addIssue({
							code: "custom",
							message:
								"A GitHub repository needs its owner and name.",
						});
					}
					return;
				}
				if (!value.repositoryUrl) {
					ctx.addIssue({
						code: "custom",
						message: "Give the repository's URL.",
					});
				}
				if (
					provider === "AZURE_DEVOPS" &&
					!value.azureDevOpsPat &&
					!value.credentialId
				) {
					ctx.addIssue({
						code: "custom",
						message:
							"An Azure DevOps repository needs a PAT or a saved credential to read it.",
					});
				}
			}),
	)
	.handler(async ({ input, context }) => {
		const organizationId = resolveOrganizationId(
			input.organizationId,
			context.session,
		);
		if (
			organizationId &&
			!(await verifyOrganizationMembership(
				organizationId,
				context.user.id,
			))
		) {
			throw new ORPCError("FORBIDDEN", {
				message: "You are not a member of this organization",
			});
		}
		if (input.provider === "GITLAB" || input.provider === "AZURE_DEVOPS") {
			return previewHostedRepository({
				provider: input.provider,
				repositoryUrl: input.repositoryUrl ?? "",
				azureDevOpsPat: input.azureDevOpsPat,
				credentialId: input.credentialId,
				userId: context.user.id,
				organizationId: organizationId ?? null,
			});
		}
		const githubOwner = input.owner ?? "";
		const githubRepo = input.repo ?? "";
		const credential = input.credentialId
			? await savedImportCredential(
					input.credentialId,
					organizationId ?? null,
					context.user.id,
				)
			: await getGitHubWorkflowCredential(
					context.user.id,
					organizationId ?? undefined,
				);
		if (!credential) {
			throw new ORPCError("PRECONDITION_FAILED", {
				message:
					"Connect GitHub in your integrations to import a repository.",
				data: { code: "GITHUB_NOT_CONNECTED" },
			});
		}
		// The repository itself: its canonical name, default branch, and the
		// description and language a pasted URL does not carry.
		const meta = await fetch(
			`https://api.github.com/repos/${encodeURIComponent(githubOwner)}/${encodeURIComponent(githubRepo)}`,
			{
				headers: {
					Authorization: `Bearer ${credential.token}`,
					Accept: "application/vnd.github+json",
					"X-GitHub-Api-Version": "2022-11-28",
				},
				signal: AbortSignal.timeout(15_000),
			},
		).catch(() => null);
		if (!meta?.ok) {
			logger.warn("[projects.import] repository metadata read failed", {
				status: meta?.status ?? null,
				credential: credential.kind,
			});
			throw new ORPCError("BAD_REQUEST", {
				message:
					meta &&
					(meta.status === 404 ||
						meta.status === 403 ||
						meta.status === 401)
						? `Your GitHub connection (${credential.kind === "pat" ? "token" : "sign-in"}) cannot see ${githubOwner}/${githubRepo}. Check the name, or give the token access to it.`
						: "Couldn't reach GitHub to read the repository. Try again.",
				data: { code: "REPOSITORY_UNREADABLE" },
			});
		}
		const info = (await meta.json()) as {
			name?: string;
			owner?: { login?: string };
			html_url?: string;
			default_branch?: string;
			description?: string | null;
			language?: string | null;
		};
		const owner = info.owner?.login ?? githubOwner;
		const repoName = info.name ?? githubRepo;
		const defaultBranch =
			input.defaultBranch ?? info.default_branch ?? "main";
		const repoDescription = input.description ?? info.description ?? null;
		const language = input.language ?? info.language ?? null;
		const repository = {
			provider: "GITHUB" as const,
			token: credential.token,
			repositoryUrl: `https://github.com/${owner}/${repoName}`,
			owner,
			repo: repoName,
			branch: defaultBranch,
		};
		return proposeProject({
			userId: context.user.id,
			organizationId,
			owner,
			repoName,
			htmlUrl: info.html_url ?? repository.repositoryUrl,
			defaultBranch,
			repoDescription,
			language,
			providerName: "GitHub",
			listTree: () => listRepositoryTree(repository),
			readFile: (path) =>
				readRepositoryFile({
					...repository,
					path,
					maxBytes: MAX_FILE_BYTES,
				}),
		});
	});
