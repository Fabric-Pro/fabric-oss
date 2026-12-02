/**
 * Coding instructions — the published snapshot of a project's agent
 * instruction tree (AGENTS.md, .claude/ skills, rules, settings).
 *
 * Two calls, and they are meant to be used in that order by a client that
 * keeps a working tree current: `getPublished` with the digest you already
 * hold answers "did anything move?" for the cost of one request and no file
 * list, and only when something did move is `createDownloadUrl` worth making.
 */
import type { FabricHttpClient } from "../client.js";
import {
	type DirectInstructionRepositoryFilesRead,
	type ReadDirectInstructionRepositoryFilesInput,
	readPinnedRepositoryFiles,
} from "./instruction-repository-files.js";

/**
 * Where a project's instructions are authored. `REPOSITORY` means they are
 * changed in git and mirrored into Fabric, so a tool that writes them into a
 * checkout would be fighting `git pull`.
 */
export type InstructionSourceOfTruth = "UPLOAD" | "REPOSITORY";

export type InstructionFileKind =
	| "SKILL"
	| "AGENT"
	| "RULE"
	| "INSTRUCTIONS"
	| "SETTINGS"
	| "SCRIPT"
	| "KNOWLEDGE"
	| "OTHER";

export interface InstructionManifestEntry {
	/** Relative POSIX path inside the tree. Never absolute, never traversing. */
	path: string;
	/** Hex sha256 of the file's exact bytes. */
	sha256: string;
	size: number;
	/** POSIX mode as stored at upload, or null when none was recorded. */
	mode: number | null;
	kind: InstructionFileKind;
}

export interface InstructionChanges {
	added: string[];
	removed: string[];
	changed: string[];
}

/**
 * Per-snapshot provenance: where THIS snapshot's files actually came from,
 * not the project setting `sourceOfTruth` (where future changes should come
 * from), which is reported alongside it and stays independent.
 *
 * `REPOSITORY` means the snapshot was published by a repository sync.
 * `current` is true only when this snapshot's repository integration and
 * branch both still equal the project's CURRENT sync configuration's — NOT
 * the same sync row (its id, or a reconfigure that only flips a setting like
 * `automatic`, never changes this) — and false when either has since been
 * re-pointed at a different branch or repository, or the sync has been
 * disconnected; `ref` and `commitSha` stay the ones this snapshot actually
 * published from either way. Every other snapshot (a folder upload, a
 * proposal, a CLI push) is `UPLOAD`.
 *
 * The repository itself (provider, host, path, root) is NOT here: it is the
 * project's current configuration, not per-snapshot, and is reported once as
 * `PublishedInstructions.repository`.
 */
export type PublishedInstructionSource =
	| { kind: "UPLOAD" }
	| {
			kind: "REPOSITORY";
			ref: string;
			commitSha: string;
			current: boolean;
	  };

export interface PublishedInstructionSnapshot {
	id: string;
	version: number;
	/**
	 * sha256 over the snapshot's sorted path+hash lines — the sync key. A
	 * file's normalised mode (permission bits only; null/absent reads as
	 * 0644) is folded into its line when it is not the default, so a
	 * mode-only republish gets a new digest too.
	 */
	digest: string;
	fileCount: number;
	/** ISO 8601, or null for a snapshot published before the column existed. */
	publishedAt: string | null;
	/** Absent when talking to a server that does not report it yet. */
	source?: PublishedInstructionSource;
}

/** A provider a repository sync can be configured against. */
export type InstructionRepositoryProvider =
	| "GITHUB"
	| "GITLAB"
	| "AZURE_DEVOPS";

/**
 * The project's CURRENT repository-sync configuration — independent of any
 * one snapshot, present only while `sourceOfTruth` is `REPOSITORY` and a
 * sync row still exists (a disconnect or a switch back to upload leaves this
 * `null` from then on, even though earlier snapshots may still say
 * `source.kind === "REPOSITORY"`).
 *
 * `host` is the bare, lowercased hostname the sync reads from — never the
 * full repository URL, and never any credential or userinfo it might carry.
 * `path` is `"<owner>/<name>"` — on GitLab every subgroup segment, on Azure
 * DevOps the repository's URL path including `_git`
 * (`"<organization>/<project>/_git/<repository>"`). `rootPath` is `""` for the
 * repository root.
 */
export interface PublishedInstructionRepository {
	provider: InstructionRepositoryProvider;
	host: string;
	path: string;
	ref: string;
	rootPath: string;
	generation: number;
	/**
	 * The provider's canonical HTTPS clone URL, with no credential in it. A
	 * developer's own git credentials do the authenticating. `null` only for
	 * a legacy stored value that is not a URL a clone can use; absent when
	 * talking to a server that does not report it yet.
	 */
	cloneUrl?: string | null;
	/**
	 * How Fabric's own copy follows the branch. Absent when talking to a
	 * server that does not report it yet.
	 */
	sync?: PublishedInstructionRepositorySync;
}

/** The latest repository-sync run, as far as a checkout needs to say. */
export interface PublishedInstructionSyncRun {
	trigger: string;
	/** `null` while the run is still open. */
	status: string | null;
	/** A stable error code (for instance `TREE_REFUSED`), or `null` on success. */
	error: string | null;
	commitSha: string | null;
	/** ISO 8601, or `null` while the run has not finished. */
	finishedAt: string | null;
}

export interface PublishedInstructionRepositorySync {
	/** Whether Fabric re-syncs on every push and on a timer. */
	automatic: boolean;
	/** Why automatic sync is paused, or `null` when it is not. */
	pausedReason: string | null;
	lastRun: PublishedInstructionSyncRun | null;
}

/**
 * A project whose repository one of the caller's own checkout remotes names.
 * `cloneUrl` is credential-free; `rootPath` is `""` for the repository root.
 */
export interface InstructionCheckoutMatch {
	projectId: string;
	projectName: string;
	/** `null` for a personal project. */
	organizationSlug: string | null;
	provider: InstructionRepositoryProvider;
	host: string;
	path: string;
	ref: string;
	rootPath: string;
	cloneUrl: string;
}

export interface ResolvedInstructionCheckouts {
	/** Empty when no project the caller can read uses any of the candidates. */
	matches: InstructionCheckoutMatch[];
}

export interface PublishedInstructions {
	published: boolean;
	sourceOfTruth: InstructionSourceOfTruth;
	/** Present only when `published` is true. */
	snapshot?: PublishedInstructionSnapshot;
	/**
	 * Present only when `sinceDigest` was sent. `true` means the caller
	 * already holds this exact content, and no manifest is returned.
	 */
	unchanged?: boolean;
	/**
	 * Present only when `sinceDigest` was sent. `null` means the base digest
	 * is not one this project has published (or has been pruned), so nothing
	 * can be said about what changed — take a full copy.
	 */
	changes?: InstructionChanges | null;
	/** Omitted when `unchanged` is true, and when nothing is published. */
	manifest?: InstructionManifestEntry[];
	/**
	 * The project's current repository-sync configuration, or `null` when it
	 * is not repository-backed (or the sync has been disconnected). Absent
	 * when talking to a server that does not report it yet.
	 */
	repository?: PublishedInstructionRepository | null;
	/** Present for an active direct repository read, never a snapshot manifest. */
	direct?: DirectInstructionRepositoryState;
}

export type DirectInstructionRepositoryAvailability =
	| "READY"
	| "UPLOAD"
	| "MIGRATING"
	| "DISCONNECTED"
	| "CREDENTIALS_EXPIRED"
	| "NOT_FOUND"
	| "UNAVAILABLE";

export type DirectInstructionRepositoryState =
	| {
			availability: "READY";
			readState: "DIRECT";
			generation: number;
			currentCommitSha: string;
			ref: string;
			rootPath: string;
			provider: InstructionRepositoryProvider;
			/** Fabric supports authenticated native Git upload-pack transport. */
			gitGateway?: { version: "v1" };
			repository: {
				provider: InstructionRepositoryProvider;
				host: string;
				path: string;
				cloneUrl: string | null;
			};
	  }
	| {
			availability: Exclude<
				DirectInstructionRepositoryAvailability,
				"READY"
			>;
			readState: "DIRECT";
	  };

/** Provider tree metadata at one direct, immutable repository commit. */
export interface DirectInstructionRepositoryFile {
	path: string;
	kind: InstructionFileKind;
	blobId?: string;
	size?: number;
	mode?: string;
}

export interface DirectInstructionRepositoryFiles {
	generation: number;
	commitSha: string;
	files: DirectInstructionRepositoryFile[];
	incomplete: boolean;
	refusal: "invalid_tree" | null;
}

export type DirectInstructionRepositoryFileRead =
	| {
			generation: number;
			commitSha: string;
			state: "found";
			body: string;
			offset: number;
			nextOffset: number | null;
			truncated: boolean;
	  }
	| {
			generation: number;
			commitSha: string;
			state: "absent" | "tooLarge" | "binary";
	  };

export interface InstructionDownload {
	snapshotId: string;
	digest: string;
	/** Short-lived signed URL to a zip of the whole published tree. */
	url: string;
	expiresInSeconds: number;
}

/** One named file of the published tree, with a short-lived signed URL for its bytes. */
export interface InstructionFileDownload {
	path: string;
	sha256: string;
	size: number;
	mode: number | null;
	url: string;
}

export interface InstructionFileDownloads {
	snapshotId: string;
	digest: string;
	files: InstructionFileDownload[];
	expiresInSeconds: number;
}

export interface CreateInstructionFileDownloadsInput {
	/** The digest of the published version the caller planned against. */
	digest: string;
	/** 1 to 200 unique paths of the published manifest. */
	paths: string[];
}

/** Named files of a version that was published, which may since have been replaced. */
export interface InstructionVersionFileDownloads {
	snapshotId: string;
	version: number;
	digest: string;
	files: InstructionFileDownload[];
	/** The asked-for paths that version does not hold. */
	missing: string[];
	expiresInSeconds: number;
}

export interface GetPublishedInstructionsOptions {
	/** The digest already held locally; turns the call into a delta. */
	sinceDigest?: string;
	org?: string;
	personal?: boolean;
}

export interface CreateInstructionDownloadOptions {
	org?: string;
	personal?: boolean;
}

export interface GetDirectInstructionRepositoryStateOptions {
	org?: string;
	personal?: boolean;
}

export interface GetDirectInstructionRepositoryFilesOptions {
	/** Omit both fields only for the first request, which pins the branch head. */
	generation?: number;
	commitSha?: string;
	org?: string;
	personal?: boolean;
}

export interface GetDirectInstructionRepositoryFileOptions {
	generation: number;
	commitSha: string;
	path: string;
	offset?: number;
	maxLength?: number;
	org?: string;
	personal?: boolean;
}

/**
 * One path's change, with the file's bytes carried inline.
 *
 * `content` is the file itself, not a URL: a change set is a handful of small
 * text files, and a round trip per file to a signed upload URL buys nothing at
 * that size. `encoding` defaults to `utf8`; send `base64` for anything that is
 * not text.
 *
 * `size` and `sha256` are deliberately absent. The server holds the bytes on
 * this path, so it computes both itself — a client-supplied hash could only
 * ever make the stored row disagree with the stored object.
 */
export type InstructionChange =
	| {
			op: "put";
			/** Relative POSIX path inside the tree. Never absolute, never traversing. */
			path: string;
			content: string;
			encoding?: "utf8" | "base64";
	  }
	| { op: "delete"; path: string };

export interface SubmitInstructionChangeOptions {
	org?: string;
	personal?: boolean;
}

/**
 * The suggestion's title and description (Fizzy #2563 spec §5.2). Both
 * optional. The title is one line of at most 120 characters and the body at
 * most 4096 bytes; a note that breaks a rule, or that looks like it carries
 * a credential, is refused as a 422 whose `FabricError.code` is
 * `NOTE_REJECTED` and whose `data.field` names `title` or `body`.
 */
export interface InstructionChangeNote {
	title?: string;
	body?: string;
}

export interface SubmitInstructionProposalOptions
	extends SubmitInstructionChangeOptions {
	/** Sent in the request body; never in the query. */
	note?: InstructionChangeNote;
}

/**
 * Where a REPOSITORY proposal's pull request stands (Fizzy #2563 spec §4.2).
 * `OPEN` has a `url`; `MERGED`, `CLOSED` and `CANCELED` are final; `BLOCKED`
 * carries a `failure` saying why Fabric could not open it.
 */
export type ProposalPullRequestState =
	| "QUEUED"
	| "OPENING"
	| "OPEN"
	| "CLOSE_REQUESTED"
	| "BLOCKED"
	| "MERGED"
	| "CLOSED"
	| "CANCELED";

/** Why a pull request is blocked. `params` holds safe values only. */
export interface ProposalPullRequestFailure {
	phase: string;
	code: string;
	retryable: boolean;
	/** ISO 8601. */
	at: string;
	params: Record<string, unknown>;
}

/** Where a member's proposal branch stands. */
export type ProposalBranchState =
	| "PENDING"
	| "OPENING"
	| "OPEN"
	| "CLOSE_REQUESTED"
	| "BLOCKED"
	| "MERGED"
	| "CLOSED"
	| "CANCELED";

/**
 * The member's own branch that a suggestion to a repository-backed project
 * is added to, one commit per suggestion, with one pull request for all of
 * them. A mirror of the server's view, written by hand.
 */
export interface ProposalBranch {
	id: string;
	/** `fabric/instructions/members/<name>-<id>/<n>`. */
	ref: string;
	number: number;
	state: ProposalBranchState;
	/** The branch's fencing attempt: pass it as `expectedAttempt` to a branch command. */
	attempt: number;
	/** The branch has commits made outside Fabric. */
	foreignCommits: boolean;
	/** Whether Fabric has checked which changes the finished pull request carried. */
	membership: "pending" | "done" | "unverified" | null;
	failure: {
		code: string;
		retryable: boolean;
		params?: Record<string, unknown>;
	} | null;
	/** The project's repository settings changed; this branch takes no new changes. */
	retired: boolean;
	/** Null until Fabric has opened the pull request. */
	pullRequest: {
		url: string;
		externalId: string;
		state: "OPEN" | "MERGED" | "CLOSED";
		/** ISO 8601, or null before Fabric first checked it. */
		lastCheckedAt: string | null;
	} | null;
}

/**
 * What adding a suggestion to its branch did: `appended` with the commit,
 * `already_on_branch` when every file already matched (the suggestion is
 * `CANCELED` and nothing was added), null while that is not known yet.
 */
export interface ProposalAppend {
	outcome: "appended" | "already_on_branch" | null;
	commitSha: string | null;
	/** Whether Fabric proved the commit was in the finished pull request. */
	membership: "included" | "unverified" | null;
}

/**
 * The pull request a suggestion to a repository-backed project opens.
 * Everything here is what Fabric last recorded; nothing is read from the
 * provider on request.
 *
 * On a suggestion added to the member's branch, `state` is the suggestion's
 * own and `url` and `externalId` are the branch's pull request; `branch` and
 * `append` say more. Both are null for any other suggestion, and absent from
 * a server that predates member branches.
 */
export interface ProposalPullRequest {
	operationId: string;
	state: ProposalPullRequestState;
	url: string | null;
	externalId: string | null;
	failure: ProposalPullRequestFailure | null;
	/** ISO 8601, or null before Fabric first checked it. */
	lastCheckedAt: string | null;
	branch?: ProposalBranch | null;
	append?: ProposalAppend | null;
}

/** `getProposalPullRequest`'s answer: the block plus what the tab's card shows. */
export interface ProposalPullRequestStatus extends ProposalPullRequest {
	attempt: number;
	observation: {
		targetRef: string | null;
		targetMismatch: boolean;
		mergedAt: string | null;
		closedAt: string | null;
	} | null;
	mergeSync: {
		requestedAt: string | null;
		runId: string | null;
		runStatus: string | null;
	} | null;
}

export interface GetProposalPullRequestOptions {
	org?: string;
	personal?: boolean;
	/**
	 * Cancels the request: the fetch, the body read and any retry backoff.
	 * The call then rejects with the signal's own `reason`, never a
	 * `FabricError`.
	 */
	signal?: AbortSignal;
}

/**
 * Coding instructions are an organization surface with no personal arm, so
 * there is no `personal` option: the request names an organization or none.
 */
export interface GetOpenProposalsOptions {
	org?: string;
	/**
	 * Cancels the request: the fetch, the body read and any retry backoff.
	 * The call then rejects with the signal's own `reason`, never a
	 * `FabricError`.
	 */
	signal?: AbortSignal;
}

/** A coding-instructions snapshot's validation state. */
export type InstructionSnapshotStatus =
	| "RECEIVING"
	| "VALIDATING"
	| "READY"
	| "REJECTED"
	| "FAILED";

/**
 * One path an open proposal changes, stated against that proposal's own base:
 * `put` with the proposed file's sha256, or `delete` with `sha256: null`.
 */
export interface OpenInstructionProposalChange {
	path: string;
	op: "put" | "delete";
	sha256: string | null;
}

/**
 * One of the caller's own proposals that is still open (`PENDING`), with the
 * hashes of what it changes and never the bytes. `fabric instructions push`
 * reads these so it does not send a change the caller has already proposed.
 */
interface OpenInstructionProposalDetails {
	/** The proposal snapshot's validation state. */
	status: InstructionSnapshotStatus;
	/** A repository-backed project's pull request; null for a proposal Fabric reviews itself. */
	pullRequest: {
		state: ProposalPullRequestState;
		url: string | null;
	} | null;
	changes: OpenInstructionProposalChange[];
	/** The member branch the proposal is on, or null. Absent from an older server. */
	branch?: ProposalBranch | null;
}

export type OpenInstructionProposal = OpenInstructionProposalDetails &
	(
		| {
				snapshotId: string;
				version: number;
				baseSnapshotId: string;
				kind?: "snapshot";
		  }
		| {
				kind: "native";
				operationId: string;
				nativeBase: { generation: number; commitSha: string };
		  }
	);

export interface SubmittedInstructionChange {
	/**
	 * Which route answered: `proposal` from `submitChange`, `publish` from
	 * `publishChange`. Echoed by the server, so it says what actually
	 * happened rather than what was asked for.
	 */
	mode: "proposal" | "publish";
	snapshotId: string;
	version: number;
	baseSnapshotId: string;
	baseVersion: number;
	fileCount: number;
	inheritedCount: number;
	putCount: number;
	deleteCount: number;
	/**
	 * The review state. `PENDING` for a proposal — a later state means an
	 * earlier attempt at the same change set was already decided. `MERGED`
	 * and `CLOSED` belong to a repository-backed project's suggestion, decided
	 * on its pull request. Always `null` for a publish: there is nobody to
	 * review it.
	 */
	proposalStatus:
		| "PENDING"
		| "APPROVED"
		| "REJECTED"
		| "MERGED"
		| "CLOSED"
		| null;
	/**
	 * The snapshot's status once its validation run was started, normally
	 * `VALIDATING`. A publish is NOT finished at this point, and `READY` here
	 * does NOT by itself mean it landed — see `published`.
	 */
	status: string;
	/**
	 * True when this snapshot has been published at least once by the time of
	 * this response. A publish normally lands AFTER the response returns —
	 * the server-side workflow that validates and publishes a snapshot keeps
	 * running past `publishChange`'s own return — so `false` means "not yet
	 * confirmed", never "refused": the same publish can still land a moment
	 * later without this field ever telling you so. `status: "READY"` does
	 * NOT imply `published: true` for exactly that reason. Poll `getPublished`
	 * or check the project's Coding Instructions tab to see the outcome once
	 * it has actually happened. Always `false` for `submitChange`'s proposal
	 * — nothing about that call ever asks the workflow to publish one.
	 */
	published: boolean;
	/**
	 * For a project whose instructions come from its repository, the pull
	 * request this suggestion opens (normally `QUEUED` here: it is opened
	 * after the files pass the same checks). `null` for a suggestion Fabric
	 * reviews itself, and for a publish. Follow it with
	 * `getProposalPullRequest`.
	 */
	pullRequest?: ProposalPullRequest | null;
	/**
	 * Answers `submitChange`'s `supersedesSnapshotId`: the proposal the new one
	 * replaces, or `null` when it replaces nothing. Absent from a server that
	 * does not take the option, where the proposal named stays open.
	 */
	supersedesSnapshotId?: string | null;
}

export interface SubmittedRepositoryInstructionChange {
	mode: "proposal";
	operationId: string;
	nativeBase: { generation: number; commitSha: string };
	putCount: number;
	deleteCount: number;
	status: "READY";
	proposalStatus: "PENDING";
}

/**
 * A move or copy of a code repository's AI files into a separate
 * instructions repository Fabric creates (`instructions.getAiFilesRun`).
 * MOVE also opens a pull request removing the files from the code
 * repository; COPY leaves the code repository as it is and can be synced
 * from it one way (`instructions.syncAiFilesCopy`).
 */
export interface AiFilesRun {
	id: string;
	mode: "MOVE" | "COPY";
	status: "RUNNING" | "COMPLETED" | "FAILED";
	/** CREATED | COPYING | CONFIGURING | CLEANUP | DONE */
	step: string;
	fileCount: number;
	targetRepositoryUrl: string | null;
	cleanupPullRequestUrl: string | null;
	error: string | null;
	/** The newest one-way sync of a COPY run; null before the first. */
	sync: AiFilesSync | null;
	createdAt: string;
	updatedAt: string;
}

export interface AiFilesSync {
	status: "RUNNING" | "COMPLETED" | "FAILED";
	sourceCommitSha: string | null;
	/** The instructions repository commit it pushed; null when nothing changed. */
	commitSha: string | null;
	changed: number | null;
	deleted: number | null;
	at: string | null;
	error: string | null;
}

/** One AI file of the code repository as the plan proposes it. */
export interface AiFilesPlanFile {
	/** The path in the code repository. */
	from: string;
	/** The path in the instructions repository; null for an identical duplicate. */
	to: string | null;
	path: string;
	target: string;
	tool: string;
	/** "product" files ship with the product and are unselected by default. */
	group: "development" | "product";
	reason?: string;
	selected: boolean;
}

export interface AiFilesPlan {
	repository: {
		owner: string | null;
		name: string | null;
		defaultBranch: string;
	};
	files: AiFilesPlanFile[];
	skipped: { path: string; reason: string }[];
	truncated: boolean;
	suggested: { owner: string | null; name: string };
	/** A stored GitHub credential can create the repository without a token. */
	storedTokenAvailable: boolean;
}

export interface StartAiFilesInput {
	repositoryIntegrationId: string;
	/** MOVE (the default) removes the files from the code repository; COPY never changes it. */
	mode?: "MOVE" | "COPY";
	repository: { owner: string | null; name: string; private?: boolean };
	/** A GitHub PAT that may create the repository; omit to use the stored one. */
	token?: string;
	/** The `from` paths to move or copy, out of `previewAiFiles(...).files`. */
	include: string[];
}

export interface StartedAiFiles {
	run: AiFilesRun | null;
	repository: {
		url: string;
		owner: string;
		name: string;
		defaultBranch: string;
	};
}

export interface AiFilesCleanupPullRequest {
	state: "OPEN" | "MERGED" | "CLOSED" | "UNKNOWN";
	url: string;
	number: string | null;
	provider: string;
	repository: string;
	defaultBranch: string;
	fileCount: number;
	mergedAt: string | null;
	canMerge: boolean;
}

export interface AiFilesProjectOptions {
	org?: string;
}

export class InstructionsResource {
	constructor(private readonly http: FabricHttpClient) {}

	/**
	 * The project's published instruction manifest.
	 *
	 * Pass `sinceDigest` on every repeat call. An equal digest is answered
	 * before the server reads a single file row, which is what makes a
	 * session-start check cheap enough to run every time.
	 */
	getPublished(
		projectId: string,
		options: GetPublishedInstructionsOptions = {},
	): Promise<PublishedInstructions> {
		return this.http.get<PublishedInstructions>(
			`/projects/${encodeURIComponent(projectId)}/instructions/published${buildQuery(options)}`,
		);
	}

	/**
	 * The credential-free metadata for a repository that Fabric reads directly.
	 * It resolves the configured branch once but never creates a snapshot,
	 * manifest, archive or provider write.
	 */
	getRepositoryState(
		projectId: string,
		options: GetDirectInstructionRepositoryStateOptions = {},
	): Promise<DirectInstructionRepositoryState> {
		return this.http.get<DirectInstructionRepositoryState>(
			`/projects/${encodeURIComponent(projectId)}/instructions/repository${buildQuery(options)}`,
		);
	}

	/**
	 * Bounded repository metadata at one commit. The first call returns the
	 * commit pin; repeat calls must carry that pin so a moving branch cannot
	 * mix tree metadata with later file bytes.
	 */
	listRepositoryFiles(
		projectId: string,
		options: GetDirectInstructionRepositoryFilesOptions = {},
		request: { signal?: AbortSignal } = {},
	): Promise<DirectInstructionRepositoryFiles> {
		return this.http.get<DirectInstructionRepositoryFiles>(
			`/projects/${encodeURIComponent(projectId)}/instructions/repository/files${buildQuery(options)}`,
			request,
		);
	}

	/** Read-only POST, with at most two retries and a two-minute total budget. */
	readRepositoryFiles(
		projectId: string,
		input: ReadDirectInstructionRepositoryFilesInput,
		options: { org?: string; signal?: AbortSignal } = {},
	): Promise<DirectInstructionRepositoryFilesRead> {
		return readPinnedRepositoryFiles(
			this.http,
			`/projects/${encodeURIComponent(projectId)}/instructions/repository/files/read${buildQuery({ org: options.org })}`,
			input,
			options.signal,
		);
	}

	/** Read one text file from an already pinned direct repository commit. */
	getRepositoryFile(
		projectId: string,
		options: GetDirectInstructionRepositoryFileOptions,
	): Promise<DirectInstructionRepositoryFileRead> {
		return this.http.get<DirectInstructionRepositoryFileRead>(
			`/projects/${encodeURIComponent(projectId)}/instructions/repository/file${buildQuery(options)}`,
		);
	}

	/**
	 * Which projects use the repository a checkout was cloned from.
	 *
	 * `candidates` are credential-free HTTPS spellings of the checkout's
	 * remotes, as the server stores them (see `canonicalRemoteCandidates` in
	 * the CLI): one to eight URLs. The answer lists only projects the caller
	 * can read and that sync their instructions from one of those
	 * repositories; an empty list is the ordinary "none" answer. The call
	 * names no project and no organization, so it ignores any default
	 * context, so call it on a client built `withoutContext()`: a default
	 * `org` would be appended to the URL. POST because the candidate list is
	 * a body, not because anything changes.
	 */
	resolveCheckout(
		candidates: string[],
	): Promise<ResolvedInstructionCheckouts> {
		return this.http.post<ResolvedInstructionCheckouts>(
			"/instructions/checkouts/resolve",
			{ candidates },
		);
	}

	/**
	 * A signed URL to a zip of the published tree.
	 *
	 * POST because it materialises an export object. It is idempotent in
	 * RESULT — the archive is keyed on the snapshot's digest, so a rebuild
	 * reuses whatever object is already at that key — but not in EFFECT: this
	 * route does not honour `Idempotency-Key`, and a retry does not wait for a
	 * build already in flight on the server, it starts another. On a large
	 * tree with no archive built yet, the client's default retry policy would
	 * turn one timed-out request into two or three concurrent builds of the
	 * same archive. So this call is sent once: `{ maxRetries: 0 }` overrides
	 * the client's retry policy for this request alone.
	 */
	createDownloadUrl(
		projectId: string,
		options: CreateInstructionDownloadOptions = {},
	): Promise<InstructionDownload> {
		return this.http.post<InstructionDownload>(
			`/projects/${encodeURIComponent(projectId)}/instructions/published/download${buildQuery(options)}`,
			{},
			{ retry: { maxRetries: 0 } },
		);
	}

	/**
	 * Short-lived signed URLs for ONLY the named files of the published tree,
	 * for a caller that writes a few files and has no use for the whole archive.
	 *
	 * `digest` is the version the caller planned against. When the published
	 * version has moved on the server answers 409 `PUBLISHED_CHANGED` before
	 * signing anything, which surfaces here as a thrown API error the caller
	 * handles by planning again. Unlike `createDownloadUrl` this builds
	 * nothing, so the client's normal retry policy applies.
	 */
	createFileDownloadUrls(
		projectId: string,
		input: CreateInstructionFileDownloadsInput,
		options: CreateInstructionDownloadOptions = {},
	): Promise<InstructionFileDownloads> {
		return this.http.post<InstructionFileDownloads>(
			`/projects/${encodeURIComponent(projectId)}/instructions/published/files${buildQuery(options)}`,
			input,
		);
	}

	/**
	 * Short-lived signed URLs for named files of a version that WAS published,
	 * by its `snapshotId`, such as the one `.fabric/instructions.lock` names
	 * after the published version has moved on. `fabric instructions push
	 * --rebase` reads it as the common base of a three-way merge.
	 *
	 * A snapshot that was never published, or is not this project's, is a 404.
	 * Paths the version does not hold come back in `missing`. Requires a key
	 * with `instructions:read`; builds nothing, so the client's normal retry
	 * policy applies.
	 */
	createVersionFileDownloadUrls(
		projectId: string,
		snapshotId: string,
		paths: string[],
		options: CreateInstructionDownloadOptions = {},
	): Promise<InstructionVersionFileDownloads> {
		return this.http.post<InstructionVersionFileDownloads>(
			`/projects/${encodeURIComponent(projectId)}/instructions/versions/${encodeURIComponent(snapshotId)}/files${buildQuery(options)}`,
			{ paths },
		);
	}

	/**
	 * Suggest a change to the project's coding instructions.
	 *
	 * It opens a PROPOSAL and only a proposal: nothing is published until
	 * somebody who can edit the project's instructions approves it in the
	 * Coding Instructions tab. The body has no mode to set —
	 * `instructions:write` is offered to read-only roles and described as
	 * review-gated, and a publish mode here would make that description untrue
	 * for any key whose creator happens to hold the publishing permission.
	 * Publishing is `publishChange` below, a different route behind a
	 * different scope.
	 *
	 * `baseSnapshotId` is REQUIRED and positional: it is the id of the
	 * published snapshot the change set is stated against — `snapshotId` from
	 * `getPublished`, or the one recorded in `.fabric/instructions.lock`. A
	 * base that is no longer the published version comes back as a 409 whose
	 * `FabricError.code` is `PULL_FIRST`, meaning sync and make the change
	 * again, or merge the change onto the published version first and state
	 * it against that one (what `fabric instructions push --rebase` does,
	 * reading the old version through `createVersionFileDownloadUrls`). It
	 * has no default on purpose: falling back to whatever is published now
	 * would silently rebase an edit onto a version the caller never read. The other codes this call can answer with are
	 * `NOTHING_PUBLISHED`, `PROPOSAL_PROPOSER_LIMIT`, `PROPOSAL_PROJECT_LIMIT`,
	 * `NOTE_REJECTED` (422, `data.field` names the field) and, for a project
	 * whose instructions come from its repository, `REPOSITORY_UNAVAILABLE`
	 * and `REPOSITORY_BASE_UNAVAILABLE` (412).
	 *
	 * For such a project the suggestion is added as one commit to the
	 * member's own branch and pull request in the repository, which Fabric
	 * opens if the member has none, and is reported as awaiting review: the
	 * result's `pullRequest` names it, with its `branch` and `append`, and
	 * `getProposalPullRequest` follows it. `options.note` is the suggestion's
	 * title and description; on such a project it describes the commit, and
	 * the member's pull request keeps its own title and description.
	 *
	 * Requires a key with `instructions:write`. The key's creator must still
	 * hold the project permission the tab requires to propose — the scope is a
	 * ceiling, never a grant.
	 *
	 * **Safe to retry**, and retried by the client's default policy like every
	 * other mutating call here. The route deduplicates by the CONTENT of the
	 * change set — the base it is stated against plus the set of paths,
	 * operations and hashes — so a request whose response was lost comes back
	 * with the proposal the first attempt opened rather than a second one
	 * against the five-per-proposer cap. The `snapshotId` a retry returns is
	 * therefore the same `snapshotId`.
	 */
	submitRepositoryChange(
		projectId: string,
		nativeBase: { generation: number; commitSha: string },
		changes: InstructionChange[],
		options: SubmitInstructionProposalOptions = {},
	): Promise<SubmittedRepositoryInstructionChange> {
		const { note, ...context } = options;
		return this.http.post<SubmittedRepositoryInstructionChange>(
			`/projects/${encodeURIComponent(projectId)}/instructions/changes${buildQuery(context)}`,
			{ nativeBase, changes, ...(note ? { note } : {}) },
		);
	}

	submitChange(
		projectId: string,
		baseSnapshotId: string,
		changes: InstructionChange[],
		options: SubmitInstructionProposalOptions & {
			/**
			 * The caller's own stale proposal this one replaces. It closes once
			 * the new one passes its checks; `supersedesSnapshotId` on the answer
			 * says whether the server took it.
			 */
			supersedesSnapshotId?: string;
		} = {},
	): Promise<SubmittedInstructionChange> {
		// The note and the replaced proposal are body, not query: `buildQuery`
		// serialises every key it is given.
		const { note, supersedesSnapshotId, ...context } = options;
		return this.http.post<SubmittedInstructionChange>(
			`/projects/${encodeURIComponent(projectId)}/instructions/changes${buildQuery(context)}`,
			{
				baseSnapshotId,
				changes,
				...(note ? { note } : {}),
				...(supersedesSnapshotId ? { supersedesSnapshotId } : {}),
			},
		);
	}

	/**
	 * A repository-backed project's suggestion: its pull request as Fabric
	 * last recorded it (Fizzy #2563 spec §12). `null` for a suggestion Fabric
	 * reviews itself.
	 *
	 * Requires a key with `instructions:read`, and its creator must be the
	 * member who made the suggestion or someone who can review suggestions,
	 * checked live on every call.
	 *
	 * `options.signal` cancels the request, including the client's retry
	 * backoff, and the call then rejects with the signal's own reason: a
	 * caller waiting against a deadline can tell its deadline from a failure.
	 */
	async getProposalPullRequest(
		projectId: string,
		snapshotId: string,
		options: GetProposalPullRequestOptions = {},
	): Promise<ProposalPullRequestStatus | null> {
		const { signal, ...context } = options;
		const result = await this.http.get<{
			pullRequest: ProposalPullRequestStatus | null;
		}>(
			`/projects/${encodeURIComponent(projectId)}/instructions/proposals/${encodeURIComponent(snapshotId)}/pull-request${buildQuery(context)}`,
			{ signal },
		);
		return result.pullRequest;
	}

	/**
	 * The caller's own proposals that are still open (`PENDING`), each with
	 * the paths it changes against its base and the proposed files' sha256.
	 * Hashes only: no bytes, and never another member's proposal, whatever
	 * the caller may review.
	 *
	 * Requires a key with `instructions:read`, and its creator must still
	 * hold read permission on the project's coding instructions, checked
	 * live on every call. A server that predates this route answers 404.
	 *
	 * `options.signal` cancels the request, including the client's retry
	 * backoff, and the call then rejects with the signal's own reason.
	 */
	async getOpenProposals(
		projectId: string,
		options: GetOpenProposalsOptions = {},
	): Promise<OpenInstructionProposal[]> {
		// Named field by field rather than spread: a key that is not part of
		// this request's context never reaches the query.
		const result = await this.http.get<{
			proposals: OpenInstructionProposal[];
		}>(
			`/projects/${encodeURIComponent(projectId)}/instructions/proposals/open${buildQuery({ org: options.org })}`,
			{ signal: options.signal },
		);
		return result.proposals;
	}

	/**
	 * Publish the same change set as a new version, with no review.
	 *
	 * A separate method for a separate route and a separate scope. It takes
	 * the same three arguments as `submitChange` and differs in authorization
	 * in two ways that matter to a caller: the key must carry `instructions:publish`
	 * rather than `instructions:write`, and its creator must still hold the
	 * project permission the Coding Instructions tab requires to publish —
	 * checked live on every call, so a demotion takes effect at once.
	 * `instructions:write` cannot reach this route and this scope cannot open
	 * a proposal; a key may of course carry both.
	 *
	 * Publishing is not instantaneous. What comes back is a snapshot whose
	 * validation run has just started, normally `status: "VALIDATING"`: the
	 * same verify → secret-scan → publish workflow a folder upload runs
	 * decides, and the version replaces the published one only when it
	 * passes. Poll `getPublished` if you need to see that it landed.
	 *
	 * `baseSnapshotId` is REQUIRED for the same reason as on `submitChange`,
	 * and matters more here: a publish is a fast-forward claim on the
	 * published pointer, so a base that is no longer published is a 409 whose
	 * `FabricError.code` is `PULL_FIRST` and nothing is written. The other
	 * codes are the same set `submitChange` documents, minus the two proposal
	 * caps, which do not apply to a version.
	 *
	 * **Sent once**: `{ maxRetries: 0 }` overrides the client's retry policy
	 * for this request alone. `submitChange` can be retried safely because the
	 * server recognises a change set it has already admitted as a proposal and
	 * answers with that proposal; a publish has no such dedup — the second
	 * request would create a second version of the same content — so a
	 * response lost in transit is reported rather than repeated. Check
	 * `getPublished` before sending it again.
	 */
	publishChange(
		projectId: string,
		baseSnapshotId: string,
		changes: InstructionChange[],
		options: SubmitInstructionChangeOptions = {},
	): Promise<SubmittedInstructionChange> {
		return this.http.post<SubmittedInstructionChange>(
			`/projects/${encodeURIComponent(projectId)}/instructions/versions${buildQuery(options)}`,
			{ baseSnapshotId, changes },
			{ retry: { maxRetries: 0 } },
		);
	}
	/**
	 * The project's newest move or copy of a code repository's AI files, or
	 * `null`. `instructions:read` and live INSTRUCTION_READ.
	 */
	getAiFilesRun(
		projectId: string,
		options: AiFilesProjectOptions = {},
	): Promise<{ run: AiFilesRun | null }> {
		return this.http.get<{ run: AiFilesRun | null }>(
			`/projects/${encodeURIComponent(projectId)}/instructions/consolidation${buildQuery(options)}`,
		);
	}

	/**
	 * Plans moving or copying a connected code repository's AI files: every
	 * file, where it goes, and whether it is selected by default.
	 * `projects:write` and live INSTRUCTION_CREATE.
	 */
	previewAiFiles(
		projectId: string,
		repositoryIntegrationId: string,
		options: AiFilesProjectOptions = {},
	): Promise<AiFilesPlan> {
		return this.http.post<AiFilesPlan>(
			`/projects/${encodeURIComponent(projectId)}/instructions/consolidation/preview${buildQuery(options)}`,
			{ repositoryIntegrationId },
		);
	}

	/**
	 * Creates an instructions repository on GitHub, moves or copies the
	 * selected AI files there and points Coding Instructions at it. MOVE also
	 * opens a pull request removing the files from the code repository; COPY
	 * never changes the code repository. Runs in the background: poll
	 * `getAiFilesRun`. `projects:write`, live INSTRUCTION_CREATE and
	 * PROJECT_SETTINGS_EDIT. Codes: `CONSOLIDATION_RUNNING`,
	 * `TOKEN_REQUIRED`, `REPOSITORY_EXISTS`, `SELECTION_NOT_IN_PLAN`,
	 * `NOTHING_SELECTED`. **Sent once**: it creates a repository.
	 */
	startAiFiles(
		projectId: string,
		input: StartAiFilesInput,
		options: AiFilesProjectOptions = {},
	): Promise<StartedAiFiles> {
		return this.http.post<StartedAiFiles>(
			`/projects/${encodeURIComponent(projectId)}/instructions/consolidation${buildQuery(options)}`,
			input,
			{ retry: { maxRetries: 0 } },
		);
	}

	/** Runs a failed move or copy again. Same scope and permissions as `startAiFiles`. Code: `NOTHING_TO_RETRY`. */
	retryAiFiles(
		projectId: string,
		options: AiFilesProjectOptions = {},
	): Promise<{ run: AiFilesRun | null }> {
		return this.http.post<{ run: AiFilesRun | null }>(
			`/projects/${encodeURIComponent(projectId)}/instructions/consolidation/retry${buildQuery(options)}`,
			{},
			{ retry: { maxRetries: 0 } },
		);
	}

	/**
	 * Syncs a completed COPY one way: the copied files are read from the code
	 * repository's default branch and written to the instructions repository
	 * in one commit (changed ones updated, removed ones deleted). The code
	 * repository is only read. Runs in the background: poll `getAiFilesRun`
	 * and read `run.sync`. Same scope and permissions as `startAiFiles`.
	 * Codes: `NOTHING_TO_SYNC`, `SYNC_RUNNING`.
	 */
	syncAiFilesCopy(
		projectId: string,
		options: AiFilesProjectOptions = {},
	): Promise<{ run: AiFilesRun | null }> {
		return this.http.post<{ run: AiFilesRun | null }>(
			`/projects/${encodeURIComponent(projectId)}/instructions/consolidation/sync${buildQuery(options)}`,
			{},
			{ retry: { maxRetries: 0 } },
		);
	}

	/** A move's cleanup pull request, read live. `instructions:read` and live INSTRUCTION_READ. */
	getAiFilesCleanupPullRequest(
		projectId: string,
		options: AiFilesProjectOptions = {},
	): Promise<{ pullRequest: AiFilesCleanupPullRequest | null }> {
		return this.http.get<{ pullRequest: AiFilesCleanupPullRequest | null }>(
			`/projects/${encodeURIComponent(projectId)}/instructions/consolidation/cleanup-pull-request${buildQuery(options)}`,
		);
	}

	/**
	 * Merges a move's cleanup pull request, only while it is open and its head
	 * is the commit Fabric pushed. Pass the number you confirmed.
	 * `projects:write`, live INSTRUCTION_CREATE and PROJECT_SETTINGS_EDIT.
	 */
	mergeAiFilesCleanupPullRequest(
		projectId: string,
		pullRequestNumber: string,
		options: AiFilesProjectOptions = {},
	): Promise<{ pullRequest: AiFilesCleanupPullRequest }> {
		return this.http.post<{ pullRequest: AiFilesCleanupPullRequest }>(
			`/projects/${encodeURIComponent(projectId)}/instructions/consolidation/cleanup-pull-request/merge${buildQuery(options)}`,
			{ pullRequestNumber },
			{ retry: { maxRetries: 0 } },
		);
	}
}

/**
 * `personal` is emitted ONLY when true.
 *
 * The shared helper in `projects.ts` emits `personal=` for `false`, and
 * `FabricHttpClient.buildUrl` treats the mere presence of `personal=` as
 * "the caller set an explicit context" and skips injecting the client's
 * default `org`. Passing `personal: false` therefore silently dropped the
 * org a caller had configured.
 */
function buildQuery(opts: object): string {
	const params = new URLSearchParams();
	for (const [key, value] of Object.entries(
		opts as Record<string, unknown>,
	)) {
		if (value === undefined || value === null) {
			continue;
		}
		if (key === "personal") {
			if (value === true) {
				params.set(key, "1");
			}
			continue;
		}
		params.set(key, String(value));
	}
	const query = params.toString();
	return query ? `?${query}` : "";
}
