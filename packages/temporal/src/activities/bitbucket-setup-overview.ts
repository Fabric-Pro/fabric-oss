/**
 * Reads a Bitbucket repository's top-level entries, README and manifests as
 * text for the setup analysis, since Bitbucket has no MCP tools.
 */
import { isManifestPath } from "@repo/atlas";
import {
	type FileContentResult,
	getRepositoryFile,
	listRepositoryStructure,
} from "@repo/connectors";
import { db } from "@repo/database";
import { resolveBitbucketRepoCredential } from "@repo/integrations/bitbucket-credential";

const MAX_REPOSITORIES = 5;
const MAX_LISTED_ENTRIES = 100;
const MAX_MANIFESTS = 4;
const README_MAX_CHARS = 8_000;
const MANIFEST_MAX_CHARS = 3_000;
/** Kept small: the text goes into the workflow history and the prompt. */
const TOTAL_MAX_CHARS = 40_000;
/** Less room than this left, a repository is not started. */
const MIN_SECTION_CHARS = 500;
/** Well inside the activity's 90 s timeout, so what was read is returned. */
const TIME_BUDGET_MS = 60_000;
const CUT = "\n[…cut]";
const README = /^readme(?:\.[a-z0-9]+)?$/i;
/**
 * The name of the prompt's wrapper around this text. Removed wherever it
 * appears, so repository text can neither close the wrapper (whole or
 * unterminated) nor leave half a tag for the next section to complete.
 */
const WRAPPER_NAME = /bitbucket_repository_content/gi;

export interface ReadBitbucketSetupOverviewInput {
	projectId: string;
	organizationId: string;
	/** The project's Bitbucket repository integrations the analysis reads. */
	integrationIds: string[];
}

export interface ReadBitbucketSetupOverviewOutput {
	/** One section per repository read; empty when none could be. */
	overview: string;
	/** The integrations in `overview`; any other was not read. */
	readIntegrationIds: string[];
}

type BitbucketRow = {
	id: string;
	repositoryOwner: string;
	repositoryName: string;
	defaultBranch: string;
	credentialId: string | null;
};

/** At most `max` characters, the cut marker included. */
function clip(text: string, max: number): string {
	return text.length > max
		? `${text.slice(0, Math.max(0, max - CUT.length))}${CUT}`
		: text;
}

/** The text with the wrapper's name gone, however it is nested. */
function withoutWrapperName(text: string): string {
	let current = text;
	let previous: string;
	do {
		previous = current;
		current = current.replace(WRAPPER_NAME, "");
	} while (current !== previous);
	return current;
}

/** A readable text file's content, or null. */
function textOf(file: FileContentResult, max: number): string | null {
	if (file.error || file.isBinary || !file.content.trim()) {
		return null;
	}
	return clip(file.content, max);
}

async function readRepository(
	row: BitbucketRow,
	organizationId: string,
	deadline: number,
): Promise<string | null> {
	const credential = await resolveBitbucketRepoCredential({
		integrationId: row.id,
		credentialId: row.credentialId,
		organizationId,
	});
	if (!credential) {
		return null;
	}
	const base = {
		provider: "BITBUCKET" as const,
		token: credential.token,
		email: credential.email,
		owner: row.repositoryOwner,
		repo: row.repositoryName,
		branch: row.defaultBranch,
	};

	// One level only: a deeper listing of a large repository can stop at its
	// entry cap before every top-level file is listed.
	const structure = await listRepositoryStructure({
		...base,
		directory: "",
		maxDepth: 1,
	});
	if (structure.error) {
		return null;
	}
	const topLevel = structure.entries.filter(
		(entry) => !entry.path.includes("/"),
	);
	const files = topLevel.filter((entry) => entry.type === "file");
	const readme = files.find((entry) => README.test(entry.path));
	const manifests = files
		.filter((entry) => entry !== readme && isManifestPath(entry.path))
		.slice(0, MAX_MANIFESTS);

	const lines = [
		`### ${row.repositoryOwner}/${row.repositoryName} (Bitbucket, branch ${row.defaultBranch})`,
		"Top-level entries:",
		...topLevel
			.slice(0, MAX_LISTED_ENTRIES)
			.map((entry) =>
				entry.type === "directory" ? `${entry.path}/` : entry.path,
			),
	];
	if (topLevel.length > MAX_LISTED_ENTRIES) {
		lines.push(`(${topLevel.length - MAX_LISTED_ENTRIES} more)`);
	}
	const reads = [
		...(readme ? [{ path: readme.path, max: README_MAX_CHARS }] : []),
		...manifests.map((entry) => ({
			path: entry.path,
			max: MANIFEST_MAX_CHARS,
		})),
	];
	let filesRead = 0;
	for (const { path, max } of reads) {
		if (Date.now() >= deadline) {
			break;
		}
		const text = textOf(await getRepositoryFile({ ...base, path }), max);
		if (text) {
			lines.push("", `#### ${path}`, text);
			filesRead += 1;
		}
	}
	return filesRead > 0 ? withoutWrapperName(lines.join("\n")) : null;
}

/**
 * Reads each of the project's ACTIVE Bitbucket integrations named in
 * `integrationIds`, checked against the project and its organization.
 */
export async function readBitbucketSetupOverview(
	input: ReadBitbucketSetupOverviewInput,
): Promise<ReadBitbucketSetupOverviewOutput> {
	const none = { overview: "", readIntegrationIds: [] };
	const deadline = Date.now() + TIME_BUDGET_MS;
	const project = await db.project.findFirst({
		where: { id: input.projectId, organizationId: input.organizationId },
		select: { id: true },
	});
	if (!project) {
		return none;
	}
	const rows: BitbucketRow[] = await db.projectRepositoryIntegration.findMany(
		{
			where: {
				id: {
					in: [...new Set(input.integrationIds)].slice(
						0,
						MAX_REPOSITORIES,
					),
				},
				projectId: input.projectId,
				provider: "BITBUCKET",
				status: "ACTIVE",
			},
			select: {
				id: true,
				repositoryOwner: true,
				repositoryName: true,
				defaultBranch: true,
				credentialId: true,
			},
		},
	);

	const sections: string[] = [];
	const readIntegrationIds: string[] = [];
	let total = 0;
	for (const row of rows) {
		const room = TOTAL_MAX_CHARS - total;
		if (room < MIN_SECTION_CHARS || Date.now() >= deadline) {
			break;
		}
		let section: string | null = null;
		try {
			section = await readRepository(row, input.organizationId, deadline);
		} catch (error) {
			console.warn("[BitbucketSetupOverview] Read failed", {
				integrationId: row.id,
				errorClass: error instanceof Error ? error.name : typeof error,
			});
		}
		if (section) {
			// Joined with a blank line, which counts too.
			const kept = clip(section, room - (sections.length > 0 ? 2 : 0));
			sections.push(kept);
			readIntegrationIds.push(row.id);
			total = sections.join("\n\n").length;
		}
	}
	return { overview: sections.join("\n\n"), readIntegrationIds };
}
