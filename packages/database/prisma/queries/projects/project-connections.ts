/**
 * One read-only list of everything a project uses to reach an external
 * system: its PM tool, code repositories, cloud and transcript folders,
 * meeting sync and linked chat channels. Each row says what it is, which
 * saved credential or whose connection it uses, and its last known state.
 *
 * Nothing here calls a provider; rows bound to a saved credential can be
 * checked live by the caller (see the project connections check procedure).
 */
import { db } from "../../client";

export type ProjectConnectionKind =
	| "pm"
	| "repository"
	| "document-folder"
	| "transcript-folder"
	| "meeting-sync"
	| "teams-channel"
	| "teams-chat"
	| "slack-channel";

/** Where in project settings a row is changed. */
export type ProjectConnectionSettingsTab =
	| "project-management"
	| "development"
	| "knowledge";

export type ProjectConnectionState = "ok" | "attention" | "unknown";

export interface ProjectConnectionCredential {
	id: string;
	label: string;
	provider: string;
	kind: string;
	status: string;
	externalAccountLogin: string | null;
	lastCheckedAt: Date | null;
	lastError: string | null;
}

export interface ProjectConnectionPerson {
	id: string;
	name: string | null;
	email: string;
}

export interface ProjectConnectionRow {
	/** Stable per row, e.g. `repository:<id>`. */
	id: string;
	kind: ProjectConnectionKind;
	title: string;
	detail: string | null;
	settingsTab: ProjectConnectionSettingsTab;
	/** A saved credential the row is bound to, when it uses one. */
	credential: ProjectConnectionCredential | null;
	/** The Fabric member whose own connection the row uses, when known. */
	person: ProjectConnectionPerson | null;
	/**
	 * Who the connection acts as when no credential or person is stored:
	 * `viewer` means each member's own connection is used.
	 */
	usesViewerConnection: boolean;
	state: ProjectConnectionState;
	stateText: string | null;
	lastActivityAt: Date | null;
	/** PM row only: the catalog key of the PM server and the bound container. */
	pmServerKey?: string | null;
	pmContainerId?: string | null;
	/** Repository row only: the integration id and its provider. */
	repositoryIntegrationId?: string;
	repositoryProvider?: string;
}

const credentialSelect = {
	id: true,
	label: true,
	provider: true,
	kind: true,
	status: true,
	externalAccountLogin: true,
	lastCheckedAt: true,
	lastError: true,
} as const;

function credentialState(
	credential: ProjectConnectionCredential | null,
): { state: ProjectConnectionState; text: string | null } | null {
	if (!credential) {
		return null;
	}
	if (credential.status === "ACTIVE") {
		return { state: "ok", text: null };
	}
	return {
		state: "attention",
		text:
			credential.lastError ??
			`The saved credential is ${credential.status.toLowerCase().replace("_", " ")}`,
	};
}

function readCredentialId(additionalContext: unknown): string | null {
	if (!additionalContext || typeof additionalContext !== "object") {
		return null;
	}
	const value = (additionalContext as Record<string, unknown>).credentialId;
	return typeof value === "string" && value ? value : null;
}

function failingState(input: {
	deactivatedAt: Date | null;
	consecutiveFailures: number;
	lastErrorMessage: string | null;
}): { state: ProjectConnectionState; text: string | null } {
	if (input.deactivatedAt) {
		return { state: "attention", text: "Paused" };
	}
	if (input.consecutiveFailures > 0) {
		return {
			state: "attention",
			text: input.lastErrorMessage ?? "The last reads failed",
		};
	}
	return { state: "ok", text: null };
}

/** Every external connection of a project, PM tool first. */
export async function listProjectConnections(input: {
	projectId: string;
	organizationId: string;
}): Promise<ProjectConnectionRow[]> {
	const { projectId, organizationId } = input;
	const project = await db.project.findFirst({
		where: { id: projectId, organizationId },
		select: {
			projectManagementMcpServerId: true,
			projectManagementContainerName: true,
			projectManagementContainerId: true,
			projectManagementAdditionalContext: true,
			meetingTranscriptSyncEnabled: true,
			meetingTranscriptSyncUserId: true,
		},
	});
	if (!project) {
		return [];
	}

	const [
		repositories,
		documentFolders,
		transcriptFolders,
		teamsChannels,
		teamsChats,
		slackChannels,
	] = await Promise.all([
		db.projectRepositoryIntegration.findMany({
			where: { projectId },
			orderBy: { createdAt: "asc" },
			select: {
				id: true,
				provider: true,
				authMethod: true,
				repositoryOwner: true,
				repositoryName: true,
				credentialId: true,
				status: true,
				lastHealthCheck: true,
				lastError: true,
				configuredByUserId: true,
			},
		}),
		db.projectDocumentFolder.findMany({
			where: { projectId, disconnectedAt: null },
			select: {
				id: true,
				provider: true,
				name: true,
				problemCode: true,
				lastReadAt: true,
				userId: true,
			},
		}),
		db.projectTranscriptFolder.findMany({
			where: { projectId, disconnectedAt: null },
			select: {
				id: true,
				name: true,
				lastSyncAt: true,
				lastSyncError: true,
				userId: true,
			},
		}),
		db.projectLinkedTeamsChannel.findMany({
			where: { projectId },
			select: {
				id: true,
				teamName: true,
				channelName: true,
				deactivatedAt: true,
				consecutiveFailures: true,
				lastErrorMessage: true,
				lastMessageCreatedAt: true,
				userId: true,
			},
		}),
		db.projectLinkedTeamsChat.findMany({
			where: { projectId },
			select: {
				id: true,
				chatTopic: true,
				deactivatedAt: true,
				consecutiveFailures: true,
				lastErrorMessage: true,
				lastMessageCreatedAt: true,
				userId: true,
			},
		}),
		db.projectLinkedSlackChannel.findMany({
			where: { projectId },
			select: {
				id: true,
				teamName: true,
				channelName: true,
				deactivatedAt: true,
				consecutiveFailures: true,
				lastErrorMessage: true,
				lastErrorAt: true,
				userId: true,
			},
		}),
	]);

	const pmCredentialId = readCredentialId(
		project.projectManagementAdditionalContext,
	);
	const credentialIds = [
		...new Set(
			[pmCredentialId, ...repositories.map((r) => r.credentialId)].filter(
				(id): id is string => Boolean(id),
			),
		),
	];
	const userIds = [
		...new Set(
			[
				project.meetingTranscriptSyncUserId,
				...repositories.map((r) => r.configuredByUserId),
				...documentFolders.map((f) => f.userId),
				...transcriptFolders.map((f) => f.userId),
				...teamsChannels.map((c) => c.userId),
				...teamsChats.map((c) => c.userId),
				...slackChannels.map((c) => c.userId),
			].filter((id): id is string => Boolean(id)),
		),
	];
	const [credentials, users, pmServer] = await Promise.all([
		credentialIds.length > 0
			? db.credential.findMany({
					where: { id: { in: credentialIds }, organizationId },
					select: credentialSelect,
				})
			: [],
		userIds.length > 0
			? db.user.findMany({
					where: { id: { in: userIds } },
					select: { id: true, name: true, email: true },
				})
			: [],
		project.projectManagementMcpServerId &&
		!project.projectManagementMcpServerId.startsWith("key:")
			? db.mCPServer.findUnique({
					where: { id: project.projectManagementMcpServerId },
					select: { name: true, key: true },
				})
			: null,
	]);
	const credentialById = new Map(credentials.map((c) => [c.id, c]));
	const userById = new Map(users.map((u) => [u.id, u]));
	const person = (id: string | null | undefined) =>
		id ? (userById.get(id) ?? null) : null;

	const rows: ProjectConnectionRow[] = [];

	if (project.projectManagementMcpServerId) {
		const credential = pmCredentialId
			? (credentialById.get(pmCredentialId) ?? null)
			: null;
		const tool =
			pmServer?.name ??
			project.projectManagementMcpServerId.replace(/^key:/, "");
		const byCredential = credentialState(credential);
		const pmServerKey =
			pmServer?.key ??
			(project.projectManagementMcpServerId.startsWith("key:")
				? project.projectManagementMcpServerId.slice("key:".length)
				: null);
		rows.push({
			id: "pm",
			pmServerKey,
			pmContainerId: project.projectManagementContainerId,
			kind: "pm",
			title: project.projectManagementContainerName
				? `${tool}: ${project.projectManagementContainerName}`
				: tool,
			detail: "PM tool sync",
			settingsTab: "project-management",
			credential,
			person: null,
			usesViewerConnection: !credential,
			// A working token does not prove the board is reachable by its
			// account, so the PM row is only "ok" after a check reads it.
			state:
				byCredential?.state === "attention" ? "attention" : "unknown",
			stateText:
				byCredential?.text ??
				(pmCredentialId && !credential
					? "The bound credential no longer exists"
					: null),
			lastActivityAt: credential?.lastCheckedAt ?? null,
		});
	}

	for (const repo of repositories) {
		const credential = repo.credentialId
			? (credentialById.get(repo.credentialId) ?? null)
			: null;
		const byCredential = credentialState(credential);
		const repoState: ProjectConnectionState =
			repo.status === "ACTIVE" ? "ok" : "attention";
		rows.push({
			id: `repository:${repo.id}`,
			kind: "repository",
			repositoryIntegrationId: repo.id,
			repositoryProvider: repo.provider,
			title: `${repo.repositoryOwner}/${repo.repositoryName}`,
			detail: `${repo.provider.replace("_", " ")} repository`,
			settingsTab: "development",
			credential,
			person: credential ? null : person(repo.configuredByUserId),
			usesViewerConnection: false,
			state:
				byCredential?.state === "attention" ? "attention" : repoState,
			stateText:
				byCredential?.text ??
				(repo.status === "ACTIVE"
					? null
					: (repo.lastError ?? repo.status.toLowerCase())),
			lastActivityAt: repo.lastHealthCheck,
		});
	}

	for (const folder of documentFolders) {
		rows.push({
			id: `document-folder:${folder.id}`,
			kind: "document-folder",
			title: folder.name,
			detail: `${folder.provider} folder`,
			settingsTab: "knowledge",
			credential: null,
			person: person(folder.userId),
			usesViewerConnection: false,
			state: folder.problemCode ? "attention" : "ok",
			stateText: folder.problemCode
				? folder.problemCode.toLowerCase().replaceAll("_", " ")
				: null,
			lastActivityAt: folder.lastReadAt,
		});
	}

	for (const folder of transcriptFolders) {
		rows.push({
			id: `transcript-folder:${folder.id}`,
			kind: "transcript-folder",
			title: folder.name,
			detail: "Transcript folder",
			settingsTab: "knowledge",
			credential: null,
			person: person(folder.userId),
			usesViewerConnection: false,
			state: folder.lastSyncError ? "attention" : "ok",
			stateText: folder.lastSyncError,
			lastActivityAt: folder.lastSyncAt,
		});
	}

	if (project.meetingTranscriptSyncEnabled) {
		rows.push({
			id: "meeting-sync",
			kind: "meeting-sync",
			title: "Teams meeting transcripts",
			detail: "Meeting sync",
			settingsTab: "knowledge",
			credential: null,
			person: person(project.meetingTranscriptSyncUserId),
			usesViewerConnection: false,
			state: "unknown",
			stateText: null,
			lastActivityAt: null,
		});
	}

	for (const channel of teamsChannels) {
		const s = failingState(channel);
		rows.push({
			id: `teams-channel:${channel.id}`,
			kind: "teams-channel",
			title:
				[channel.teamName, channel.channelName]
					.filter(Boolean)
					.join(" / ") || "Teams channel",
			detail: "Teams channel",
			settingsTab: "knowledge",
			credential: null,
			person: person(channel.userId),
			usesViewerConnection: false,
			state: s.state,
			stateText: s.text,
			lastActivityAt: channel.lastMessageCreatedAt,
		});
	}

	for (const chat of teamsChats) {
		const s = failingState(chat);
		rows.push({
			id: `teams-chat:${chat.id}`,
			kind: "teams-chat",
			title: chat.chatTopic ?? "Teams chat",
			detail: "Teams chat",
			settingsTab: "knowledge",
			credential: null,
			person: person(chat.userId),
			usesViewerConnection: false,
			state: s.state,
			stateText: s.text,
			lastActivityAt: chat.lastMessageCreatedAt,
		});
	}

	for (const channel of slackChannels) {
		const s = failingState(channel);
		rows.push({
			id: `slack-channel:${channel.id}`,
			kind: "slack-channel",
			title: channel.channelName
				? `#${channel.channelName}`
				: "Slack channel",
			detail: channel.teamName ? `Slack · ${channel.teamName}` : "Slack",
			settingsTab: "knowledge",
			credential: null,
			person: person(channel.userId),
			usesViewerConnection: false,
			state: s.state,
			stateText: s.text,
			lastActivityAt: channel.lastErrorAt,
		});
	}

	return rows;
}
