#!/usr/bin/env node
/**
 * Identifier guard.
 *
 * Keeps real organization, deployment and person names out of everything that
 * becomes public on push: file content, commit messages, branch names, PR
 * titles and PR bodies. Use placeholder values instead — see CONTRIBUTING.md
 * § Placeholder Data.
 *
 * The term list is supplied at runtime and is not part of this repository:
 *   - `FABRIC_BLOCKED_TERMS` (CI: a repository secret), or
 *   - `.blocked-terms` at the repo root (local: gitignored)
 * With neither present this exits 0 and does nothing, so a fresh clone and
 * every fork PR keep working unchanged.
 *
 * Matched terms are NEVER printed. A finding reports the rule index and the
 * location only; echoing the text in a public PR annotation would publish the
 * very thing being guarded.
 *
 * Term list format — one per line, `#` comments ignored:
 *   AcmeCorp        block (exit 1)
 *   ~Ambiguous      warn only (exit 0) — for terms that collide with real words
 *   +Zephyr Corp    block, but only where the parts are actually separated
 *
 * `+` exists because the tolerant match below joins a term's parts with
 * `[\s\-_]*`, so a two-word term also matches the run-together spelling of its
 * parts. When that spelling is an ordinary word, the entry blocks every innocent
 * use of it — in whole blobs of any file a branch touches, for content nobody on
 * that branch wrote. `~` would silence that, at the cost of never blocking the
 * real name either. `+` keeps the block for every separated spelling and drops
 * only the concatenation. Prefixes may be combined in either order: `~+Term`,
 * `+~Term`.
 *
 * Usage:
 *   check.mjs --files <path>...        scan file contents
 *   check.mjs --text <label> <string>  scan a single string (branch, PR title, ...)
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseRules, scan } from "./rules.mjs";

const TERMS_FILE = resolve(process.cwd(), ".blocked-terms");

/** @returns {import("./rules.mjs").Rule[]} */
function loadRules() {
	let raw = process.env.FABRIC_BLOCKED_TERMS ?? "";
	if (!raw && existsSync(TERMS_FILE)) {
		raw = readFileSync(TERMS_FILE, "utf8");
	}
	return parseRules(raw);
}

function main() {
	const rules = loadRules();
	if (rules.length === 0) {
		process.exit(0);
	}

	const [mode, ...rest] = process.argv.slice(2);
	/** @type {{ where: string, rule: import("./rules.mjs").Rule, line: number }[]} */
	const findings = [];

	if (mode === "--files") {
		for (const path of rest) {
			if (!existsSync(path)) {
				continue;
			}
			let content;
			try {
				content = readFileSync(path, "utf8");
			} catch {
				continue; // unreadable or binary — nothing to scan
			}
			if (content.includes("\0")) {
				continue;
			}
			for (const f of scan(content, rules)) {
				findings.push({ where: `${path}:${f.line}`, ...f });
			}
		}
	} else if (mode === "--text") {
		const [label, ...text] = rest;
		for (const f of scan(text.join(" "), rules)) {
			findings.push({ where: label, ...f });
		}
	} else {
		console.error(
			"usage: check.mjs --files <path>... | --text <label> <string>",
		);
		process.exit(2);
	}

	if (findings.length === 0) {
		process.exit(0);
	}

	const blocking = findings.filter((f) => !f.rule.warnOnly);

	console.error("");
	console.error(
		blocking.length > 0
			? "BLOCKED: a blocked term was found."
			: "WARNING: a possible blocked term was found.",
	);
	console.error(
		"The term is not printed here on purpose — this output can end up on a public PR.",
	);
	console.error("");
	for (const f of findings) {
		const kind = f.rule.warnOnly ? "warn" : "block";
		console.error(`  ${f.where} — matched rule #${f.rule.index} (${kind})`);
	}
	console.error("");
	console.error(
		"Describe the capability, not the account. Reference the ticket by number only.",
	);
	console.error("See CONTRIBUTING.md § Client identifiers.");
	console.error("");

	process.exit(blocking.length > 0 ? 1 : 0);
}

main();
