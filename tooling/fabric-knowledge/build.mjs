#!/usr/bin/env node
/**
 * Builds the Fabric knowledge index: a chunked text index of this public
 * repository, attached to each release as `fabric-knowledge.ndjson.gz`.
 * The output contract is in README.md beside this file.
 *
 * Node built-ins only, so it runs on a bare checkout with no install.
 *
 * Usage:
 *   build.mjs --source <repo dir> --out <dir> --tag <tag> --commit <sha>
 *             [--secret-report <gitleaks JSON report>] [--allow-missing-terms]
 *
 * Every candidate file is scanned for the identifier guard's blocked terms
 * (FABRIC_BLOCKED_TERMS) and dropped whole on a match. Without terms the build
 * fails closed; `--allow-missing-terms` is for local and test use only.
 * Every file named in a gitleaks JSON report (`--secret-report`, from a
 * `gitleaks dir` scan of the same source) is dropped whole as well.
 * Excluded paths and matched terms are never printed, only counts.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	closeSync,
	constants,
	fstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { parseRules, scan } from "../identifier-guard/rules.mjs";

export const OUTPUT_FILE = "fabric-knowledge.ndjson.gz";

/** Plain JavaScript and shell scripts, wherever product code may keep them. */
const SCRIPT_EXTENSIONS = [".mjs", ".mts", ".cjs", ".js", ".sh"];

/**
 * Which tracked files enter the index. A path is included when it matches an
 * `include` rule and no `exclude` rule; exclusions always win.
 */
export const SELECTION = Object.freeze({
	include: [
		{
			prefix: "packages/",
			extensions: [".ts", ".tsx", ...SCRIPT_EXTENSIONS],
		},
		{
			prefix: "apps/web/",
			extensions: [".ts", ".tsx", ...SCRIPT_EXTENSIONS],
		},
		{
			prefix: "agents/",
			extensions: [".ts", ".py", ".md", ...SCRIPT_EXTENSIONS],
		},
		// Repository tooling and scripts: the changeset gate, the identifier
		// guard, release and build helpers are part of how Fabric works.
		{
			prefix: "tooling/",
			extensions: [".ts", ".md", ...SCRIPT_EXTENSIONS],
		},
		{
			prefix: "scripts/",
			extensions: [".ts", ".md", ...SCRIPT_EXTENSIONS],
		},
		{ prefix: "docs/", extensions: [".md"] },
		{ path: "packages/database/prisma/schema.prisma" },
		{ basename: "README.md" },
	],
	exclude: {
		prefixes: [
			".github/",
			"deployment/",
			"deploy/",
			"apps/web/content/docs/",
			"packages/database/prisma/zod/",
		],
		segments: [
			"__tests__",
			"tests",
			"test",
			"__mocks__",
			"__snapshots__",
			"e2e",
			"fixtures",
			"node_modules",
			"dist",
			"generated",
			"__generated__",
			".next",
		],
		basenamePatterns: [
			/\.(test|spec|node-test)\.[^.]+$/,
			/\.d\.[cm]?ts$/,
			/\.generated\.[^.]+$/,
			/\.sql$/,
			/^\.env/,
			/^(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|poetry\.lock|uv\.lock)$/,
		],
	},
	maxBytes: 200 * 1024,
});

export const CHUNK_TARGET_CHARS = 1500;
export const CHUNK_MAX_CHARS = 3000;

/** @param {string} path */
export function isSelected(path) {
	const name = basename(path);
	const segments = path.split("/").slice(0, -1);
	const { exclude } = SELECTION;
	if (
		exclude.prefixes.some((prefix) => path.startsWith(prefix)) ||
		segments.some((segment) => exclude.segments.includes(segment)) ||
		exclude.basenamePatterns.some((pattern) => pattern.test(name))
	) {
		return false;
	}
	return SELECTION.include.some((rule) => {
		if ("path" in rule) {
			return path === rule.path;
		}
		if ("basename" in rule) {
			return name === rule.basename;
		}
		return (
			path.startsWith(rule.prefix) &&
			rule.extensions.some((extension) => name.endsWith(extension))
		);
	});
}

/**
 * @typedef {{ startLine: number, endLine: number, title: string, text: string }} Piece
 */

/**
 * Splits lines at line boundaries into pieces no longer than
 * `CHUNK_MAX_CHARS`. A single line longer than the cap is sliced.
 *
 * @param {string[]} lines
 * @param {number} firstLine 1-based number of `lines[0]`
 * @param {string} title
 * @returns {Piece[]}
 */
function packLines(lines, firstLine, title) {
	/** @type {Piece[]} */
	const pieces = [];
	/** @type {string[]} */
	let current = [];
	let start = firstLine;
	let size = 0;
	const flush = (end) => {
		if (current.length > 0) {
			pieces.push({
				startLine: start,
				endLine: end,
				title,
				text: current.join("\n"),
			});
		}
		current = [];
		size = 0;
	};
	lines.forEach((line, i) => {
		const number = firstLine + i;
		if (line.length > CHUNK_MAX_CHARS) {
			flush(number - 1);
			for (let at = 0; at < line.length; at += CHUNK_MAX_CHARS) {
				pieces.push({
					startLine: number,
					endLine: number,
					title,
					text: line.slice(at, at + CHUNK_MAX_CHARS),
				});
			}
			start = number + 1;
			return;
		}
		if (current.length > 0 && size + 1 + line.length > CHUNK_MAX_CHARS) {
			flush(number - 1);
			start = number;
		}
		size += (current.length > 0 ? 1 : 0) + line.length;
		current.push(line);
	});
	flush(firstLine + lines.length - 1);
	return pieces;
}

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE = /^\s*(```|~~~)/;

/**
 * Markdown splits on headings (outside fenced code). A heading with no body
 * of its own joins the section after it.
 *
 * @param {string[]} lines
 * @param {string} fileName
 * @returns {Piece[]}
 */
function chunkMarkdown(lines, fileName) {
	/** @type {{ start: number, title: string, hasBody: boolean }[]} */
	const sections = [{ start: 0, title: fileName, hasBody: false }];
	/** @type {string[]} */
	const path = [];
	let inFence = false;
	lines.forEach((line, i) => {
		if (FENCE.test(line)) {
			inFence = !inFence;
		}
		const heading = inFence ? null : HEADING.exec(line);
		const last = sections[sections.length - 1];
		if (!heading) {
			last.hasBody ||= line.trim() !== "";
			return;
		}
		path.length = heading[1].length - 1;
		path.push(heading[2]);
		const title = path.filter(Boolean).join(" > ");
		if (last.hasBody) {
			sections.push({ start: i, title, hasBody: false });
		} else {
			last.title = title;
		}
	});
	return sections.flatMap((section, i) => {
		const end = sections[i + 1]?.start ?? lines.length;
		return packLines(
			lines.slice(section.start, end),
			section.start + 1,
			section.title,
		);
	});
}

const DECLARATION =
	/^(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|interface|type|const|let|var|enum|def|model|view)\s+([A-Za-z_$][\w$]*)/;
// `model`, `view`, `generator` and `datasource` are the Prisma schema's blocks.
const BOUNDARY =
	/^(?:export|async|function|class|interface|type|const|let|var|enum|def|declare|abstract|model|view|generator|datasource)\b/;
const ATTACHED = /^(?:@|\/\/|\/\*|\s\*|\*\/|#)/;

/**
 * Code splits at top-level declarations (column 0), keeping the decorators and
 * comments directly above a declaration with it, then packs small
 * declarations together.
 *
 * @param {string[]} lines
 * @param {string} fileName
 * @returns {Piece[]}
 */
function chunkCode(lines, fileName) {
	const starts = [0];
	lines.forEach((line, i) => {
		if (i === 0 || !BOUNDARY.test(line)) {
			return;
		}
		let start = i;
		const floor = starts[starts.length - 1];
		while (start - 1 > floor && ATTACHED.test(lines[start - 1])) {
			start--;
		}
		if (start > floor) {
			starts.push(start);
		}
	});
	const units = starts.map((start, i) => {
		const unitLines = lines.slice(start, starts[i + 1] ?? lines.length);
		const name = unitLines
			.map((line) => DECLARATION.exec(line)?.[1])
			.find(Boolean);
		return { start, lines: unitLines, name };
	});

	/** @type {Piece[]} */
	const pieces = [];
	/** @type {typeof units} */
	let group = [];
	const flush = () => {
		if (group.length > 0) {
			const title =
				group.map((unit) => unit.name).find(Boolean) ?? fileName;
			pieces.push(
				...packLines(
					group.flatMap((unit) => unit.lines),
					group[0].start + 1,
					title,
				),
			);
		}
		group = [];
	};
	const size = (unitLines) => unitLines.join("\n").length;
	for (const unit of units) {
		const grouped = group.flatMap((member) => member.lines);
		if (
			group.length > 0 &&
			size([...grouped, ...unit.lines]) > CHUNK_TARGET_CHARS
		) {
			flush();
		}
		group.push(unit);
		if (size(unit.lines) > CHUNK_TARGET_CHARS) {
			flush();
		}
	}
	flush();
	return pieces;
}

/** Drops blank edge lines so every chunk's line range starts and ends on content. */
function trimPiece(piece) {
	const lines = piece.text.split("\n");
	let first = 0;
	let last = lines.length - 1;
	while (first <= last && lines[first].trim() === "") {
		first++;
	}
	while (last >= first && lines[last].trim() === "") {
		last--;
	}
	if (first > last) {
		return null;
	}
	return {
		...piece,
		startLine: piece.startLine + first,
		endLine: piece.startLine + last,
		text: lines.slice(first, last + 1).join("\n"),
	};
}

/**
 * @param {string} path repository-relative, forward slashes
 * @param {string} content
 */
export function chunkFile(path, content) {
	const lines = content.replace(/\r\n?/g, "\n").split("\n");
	const kind = path.endsWith(".md") ? "doc" : "code";
	const fileName = basename(path);
	const pieces =
		kind === "doc"
			? chunkMarkdown(lines, fileName)
			: chunkCode(lines, fileName);
	return pieces
		.map(trimPiece)
		.filter((piece) => piece !== null)
		.map((piece) => ({
			type: "chunk",
			id: createHash("sha256")
				.update(
					`${path}:${piece.startLine}:${piece.endLine}:${piece.text}`,
				)
				.digest("hex")
				.slice(0, 32),
			path,
			startLine: piece.startLine,
			endLine: piece.endLine,
			kind,
			title: piece.title,
			text: piece.text,
		}));
}

/**
 * The repository-relative paths of the files a gitleaks JSON report names.
 * The report comes from `gitleaks dir` run on `source`, so each `File` is
 * relative to it or absolute.
 * @param {string} reportPath
 * @param {string} source
 */
export function secretReportPaths(reportPath, source) {
	const findings = JSON.parse(readFileSync(reportPath, "utf8"));
	if (!Array.isArray(findings)) {
		throw new Error("the secret report is not a gitleaks JSON report");
	}
	return new Set(
		findings.map((finding) =>
			relative(source, resolve(source, String(finding.File))).replaceAll(
				"\\",
				"/",
			),
		),
	);
}

/**
 * @param {{ source: string, tag: string, commit: string, rules: import("../identifier-guard/rules.mjs").Rule[], secretPaths?: Set<string>, builtAt?: string }} options
 */
export function buildIndex({
	source,
	tag,
	commit,
	rules,
	secretPaths = new Set(),
	builtAt = new Date().toISOString(),
}) {
	const tracked = execFileSync("git", ["-C", source, "ls-files", "-z"], {
		encoding: "utf8",
		maxBuffer: 256 * 1024 * 1024,
	})
		.split("\0")
		.filter(Boolean)
		.filter(isSelected)
		.sort();

	const excluded = { sensitive: 0, secret: 0, oversize: 0 };
	const chunks = [];
	let fileCount = 0;
	for (const path of tracked) {
		const absolute = join(source, path);
		let fd;
		try {
			// A tracked path replaced with a FIFO must not block before fstat.
			fd = openSync(
				absolute,
				constants.O_RDONLY |
					constants.O_NOFOLLOW |
					constants.O_NONBLOCK,
			);
		} catch (error) {
			if (error.code === "ENOENT" || error.code === "ELOOP") {
				continue; // deleted in the work tree or a symlink
			}
			throw error;
		}
		let bytes;
		try {
			const stat = fstatSync(fd);
			if (!stat.isFile()) {
				continue;
			}
			if (secretPaths.has(path)) {
				excluded.secret++;
				continue;
			}
			if (stat.size > SELECTION.maxBytes) {
				excluded.oversize++;
				continue;
			}
			bytes = readFileSync(fd);
		} finally {
			closeSync(fd);
		}
		if (bytes.includes(0)) {
			continue; // binary
		}
		const content = bytes.toString("utf8");
		if (scan(path, rules).length > 0 || scan(content, rules).length > 0) {
			excluded.sensitive++;
			continue;
		}
		const fileChunks = chunkFile(path, content);
		if (fileChunks.length > 0) {
			fileCount++;
			chunks.push(...fileChunks);
		}
	}

	const manifest = {
		type: "manifest",
		schemaVersion: 1,
		repository: "Fabric-Pro/fabric-oss",
		tag,
		commit,
		builtAt,
		fileCount,
		chunkCount: chunks.length,
		excluded,
	};
	return { manifest, chunks };
}

function main() {
	const { values } = parseArgs({
		options: {
			source: { type: "string" },
			out: { type: "string" },
			tag: { type: "string" },
			commit: { type: "string" },
			"secret-report": { type: "string" },
			"allow-missing-terms": { type: "boolean", default: false },
		},
	});
	const { source, out, tag, commit } = values;
	if (!source || !out || !tag || !commit) {
		console.error(
			"usage: build.mjs --source <repo dir> --out <dir> --tag <tag> --commit <sha> [--secret-report <file>] [--allow-missing-terms]",
		);
		process.exit(2);
	}

	const rules = parseRules(process.env.FABRIC_BLOCKED_TERMS ?? "");
	if (rules.length === 0 && !values["allow-missing-terms"]) {
		console.error(
			"FABRIC_BLOCKED_TERMS is empty, so the index cannot be scanned for blocked terms. Refusing to build. (--allow-missing-terms is for local and test use only.)",
		);
		process.exit(1);
	}

	const sourceDir = resolve(source);
	const { manifest, chunks } = buildIndex({
		source: sourceDir,
		tag,
		commit,
		rules,
		secretPaths: values["secret-report"]
			? secretReportPaths(values["secret-report"], sourceDir)
			: undefined,
	});
	const ndjson = `${[manifest, ...chunks].map((line) => JSON.stringify(line)).join("\n")}\n`;
	mkdirSync(out, { recursive: true });
	writeFileSync(join(out, OUTPUT_FILE), gzipSync(ndjson, { level: 9 }));

	console.log(`files: ${manifest.fileCount}, chunks: ${manifest.chunkCount}`);
	console.log(
		`excluded: sensitive=${manifest.excluded.sensitive}, secret=${manifest.excluded.secret}, oversize=${manifest.excluded.oversize}`,
	);
	console.log(`wrote ${join(out, OUTPUT_FILE)}`);
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
	main();
}
