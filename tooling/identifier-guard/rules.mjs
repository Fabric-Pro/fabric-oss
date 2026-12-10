/**
 * The identifier guard's term parser and matcher, shared by `check.mjs` and
 * by `tooling/fabric-knowledge/build.mjs`. See `check.mjs` for the term list
 * format and why matched terms are never printed.
 */

/**
 * @typedef {{ index: number, regex: RegExp, warnOnly: boolean }} Rule
 */

/**
 * @param {string} raw
 * @returns {Rule[]}
 */
export function parseRules(raw) {
	if (!raw.trim()) {
		return [];
	}

	// Strip comments per LINE before splitting on commas. Doing both at once
	// would split a comment containing a comma and treat everything after it as
	// a term — "# local only, never commit" silently becomes a rule matching
	// the words "never commit".
	return raw
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line && !line.startsWith("#"))
		.flatMap((line) => line.split(","))
		.map((entry) => entry.trim())
		.filter(Boolean)
		.map((entry, i) => {
			// Strip prefixes in a loop rather than testing a fixed order, so
			// `~+Term` and `+~Term` mean the same thing. A list is hand-edited
			// by whoever owns it; the order they happen to type is not a
			// distinction worth having.
			let term = entry;
			let warnOnly = false;
			let separatedOnly = false;
			while (term.startsWith("~") || term.startsWith("+")) {
				warnOnly = warnOnly || term.startsWith("~");
				separatedOnly = separatedOnly || term.startsWith("+");
				term = term.slice(1).trim();
			}
			return {
				index: i + 1,
				regex: buildRegex(term, separatedOnly),
				warnOnly,
			};
		});
}

/**
 * Match a term tolerantly. The term is split into its natural word parts — on
 * explicit separators AND on camel-case boundaries — and rejoined so any
 * separator (or none) matches between them. `AcmeCorp`, `Acme Corp`,
 * `acme-corp` and `acme_corp` are therefore all caught by a single entry,
 * whichever form the list happens to use.
 *
 * Splitting on case boundaries matters because a branch name is where a term
 * most often turns up in a different shape than it was written in the list.
 *
 * `separatedOnly` requires at least one separator between the parts instead of
 * allowing none. Use it for a term whose concatenation is a real word; without
 * it that term blocks every ordinary use of the word.
 *
 * Note "parts" includes camel-case boundaries, not only explicit separators, so
 * `+ZephyrCorp` stops matching the run-together `ZephyrCorp` as well. Write the
 * term the way it should still be caught — `+Zephyr Corp` if the spaced form is
 * the real name — and leave `+` off any term whose concatenation is not a word
 * in its own right. A single-part term has no join to constrain and is
 * unaffected.
 *
 * @param {string} term
 * @param {boolean} [separatedOnly]
 * @returns {RegExp}
 */
function buildRegex(term, separatedOnly = false) {
	const escaped = term
		.split(/[\s\-_]+/)
		.flatMap((chunk) => chunk.split(/(?<=[a-z0-9])(?=[A-Z])/))
		.filter(Boolean)
		.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
		.join(separatedOnly ? "[\\s\\-_]+" : "[\\s\\-_]*");
	return new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, "i");
}

/**
 * @param {string} content
 * @param {Rule[]} rules
 * @returns {{ rule: Rule, line: number }[]}
 */
export function scan(content, rules) {
	const findings = [];
	const lines = content.split("\n");
	for (const rule of rules) {
		for (let i = 0; i < lines.length; i++) {
			if (rule.regex.test(lines[i])) {
				findings.push({ rule, line: i + 1 });
				break; // one finding per rule per target is enough to act on
			}
		}
	}
	return findings;
}
