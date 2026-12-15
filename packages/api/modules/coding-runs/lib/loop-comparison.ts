import {
	isSecretFileName,
	scanTextForSecrets,
	validateRelativePath,
} from "@repo/instructions";
import { getOwnGitHubSearchToken } from "@repo/integrations/github";
import { z } from "zod";

const sha = z.string().regex(/^[a-f0-9]{40}$/i);
const slug = z
	.string()
	.regex(/^[a-z0-9_.-]{1,100}$/i)
	.refine((s) => s !== "." && s !== "..");
export const buildRef = z.strictObject({
	base: sha,
	head: sha,
	owner: slug,
	repo: slug,
	number: z.number().int().positive(),
	revision: z.number().int().nonnegative(),
	connectionId: z.string().min(1),
});
type BuildRef = z.infer<typeof buildRef>;

const snapshot = z.object({
	provider: z.literal("LOOP"),
	repositoryOwner: slug,
	repositoryName: slug,
	pullRequestNumber: z.number(),
	pullRequestUrl: z.string(),
	providerMetadata: z.object({
		privateSession: z.literal(false).optional(),
		loop: z.object({ base: sha, head: sha, revision: z.number() }),
		executionTarget: z.object({
			kind: z.literal("FABRIC_LOOP"),
			connectionId: z.string(),
		}),
	}),
	loopEvidence: z.object({ head: sha }),
});

// The supplied ref is a precondition, never permission to browse a repo.
export function matchesBuild(value: unknown, ref: BuildRef) {
	const parsed = snapshot.safeParse(value);
	if (!parsed.success) {
		return false;
	}
	const run = parsed.data;
	const { loop, executionTarget } = run.providerMetadata;
	return (
		run.repositoryOwner === ref.owner &&
		run.repositoryName === ref.repo &&
		run.pullRequestNumber === ref.number &&
		run.pullRequestUrl.toLowerCase() ===
			`https://github.com/${ref.owner}/${ref.repo}/pull/${ref.number}`.toLowerCase() &&
		executionTarget.connectionId === ref.connectionId &&
		loop.revision === ref.revision &&
		loop.base === ref.base &&
		loop.head === ref.head &&
		run.loopEvidence.head === ref.head
	);
}

const count = z.number().int().nonnegative();
const fileSchema = z.object({
	filename: z.string().min(1).max(512),
	previous_filename: z.string().max(512).optional(),
	status: z.enum([
		"added",
		"removed",
		"modified",
		"renamed",
		"copied",
		"changed",
	]),
	additions: count,
	deletions: count,
	patch: z.string().max(60000).optional(),
});
const oid = z.object({ sha });
const compareSchema = z.object({
	base_commit: oid,
	merge_base_commit: oid,
	files: z.array(fileSchema).max(60),
});
const pullSchema = z.object({
	state: z.string().optional(),
	number: count,
	head: oid,
	base: z.object({ repo: z.object({ full_name: z.string() }) }),
});

function safePath(path: string) {
	return (
		validateRelativePath(path).ok &&
		!isSecretFileName(path.toLowerCase()) &&
		!/[\u202a-\u202e\u2066-\u2069]/.test(path)
	);
}

type File = z.infer<typeof fileSchema>;
function completePatch(file: File) {
	if (!file.patch || file.patch.includes("\0")) {
		return false;
	}
	let added = 0;
	let removed = 0;
	let oldLeft = 0;
	let newLeft = 0;
	let started = false;
	for (const line of file.patch.split("\n")) {
		const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
		if (hunk) {
			if (oldLeft || newLeft) {
				return false;
			}
			started = true;
			oldLeft = Number(hunk[1] ?? 1);
			newLeft = Number(hunk[2] ?? 1);
		} else if (!started || line.length > 4000) {
			return false;
		} else if (line.startsWith("+")) {
			added++;
			newLeft--;
		} else if (line.startsWith("-")) {
			removed++;
			oldLeft--;
		} else if (line.startsWith(" ")) {
			oldLeft--;
			newLeft--;
		} else if (line !== "\\ No newline at end of file") {
			return false;
		}
		if (oldLeft < 0 || newLeft < 0) {
			return false;
		}
	}
	return (
		started &&
		oldLeft === 0 &&
		newLeft === 0 &&
		added === file.additions &&
		removed === file.deletions
	);
}

export function comparisonFiles(value: unknown, base: string) {
	const result = compareSchema.safeParse(value);
	if (
		!result.success ||
		result.data.base_commit.sha !== base ||
		result.data.merge_base_commit.sha !== base
	) {
		return null;
	}
	const files = [];
	let size = 0;
	let lines = 0;
	for (const file of result.data.files) {
		if (
			!safePath(file.filename) ||
			(file.previous_filename && !safePath(file.previous_filename))
		) {
			return null;
		}
		const patch = file.patch;
		if (patch) {
			size += Buffer.byteLength(patch);
			lines += patch.split("\n").length;
			if (
				size > 180000 ||
				lines > 2500 ||
				!completePatch(file) ||
				scanTextForSecrets(patch).length
			) {
				return null;
			}
		}
		files.push({
			path: file.filename,
			previous: file.previous_filename,
			status: file.status,
			additions: file.additions,
			deletions: file.deletions,
			patch: patch ?? null,
		});
	}
	return files;
}

async function readGitHub(
	path: string,
	token: string,
	signal: AbortSignal,
	max: number,
) {
	const response = await fetch(`https://api.github.com/repos/${path}`, {
		headers: {
			Accept: "application/vnd.github+json",
			Authorization: `Bearer ${token}`,
			"User-Agent": "Fabric-Portal",
		},
		redirect: "error",
		cache: "no-store",
		signal,
	});
	if (
		!response.ok ||
		!response.body ||
		Number(response.headers.get("content-length")) > max
	) {
		await response.body?.cancel();
		return null;
	}
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let bytes = 0;
	while (true) {
		const { done, value } = await reader.read();
		if (done) {
			break;
		}
		bytes += value.length;
		if (bytes > max) {
			await reader.cancel();
			return null;
		}
		chunks.push(value);
	}
	return JSON.parse(
		new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
	) as unknown;
}

export async function loadComparison(
	ref: BuildRef,
	userId: string,
	organizationId: string,
	headOnly = false,
	requireOpen = false,
) {
	try {
		const credential = await getOwnGitHubSearchToken(
			userId,
			organizationId,
		);
		if (!credential) {
			return { state: "connect" as const };
		}
		const signal = AbortSignal.timeout(12000);
		const root = `${ref.owner}/${ref.repo}`;
		const read = (path: string, max: number) =>
			readGitHub(`${root}/${path}`, credential, signal, max);
		let closed = false;
		const current = async () => {
			const result = pullSchema.safeParse(
				await read(`pulls/${ref.number}`, 256000),
			);
			if (
				!result.success ||
				result.data.number !== ref.number ||
				result.data.base.repo.full_name.toLowerCase() !==
					root.toLowerCase()
			) {
				throw new Error("Unavailable");
			}
			closed = result.data.state === "closed";
			return (
				(!requireOpen || result.data.state === "open") &&
				result.data.head.sha === ref.head
			);
		};
		if (!(await current())) {
			return { state: "changed" as const };
		}
		if (headOnly && closed) {
			return { state: "closed" as const, head: ref.head };
		}
		if (headOnly) {
			return { state: "current" as const, head: ref.head };
		}
		const files = comparisonFiles(
			await read(`compare/${ref.base}...${ref.head}?per_page=1`, 1500000),
			ref.base,
		);
		if (files) {
			if (!(await current())) {
				return { state: "changed" as const };
			}
			return {
				state: "ready" as const,
				files,
				base: ref.base,
				head: ref.head,
			};
		}
	} catch {
		// Do not expose upstream responses, request details or connection errors.
	}
	return { state: "unavailable" as const };
}
