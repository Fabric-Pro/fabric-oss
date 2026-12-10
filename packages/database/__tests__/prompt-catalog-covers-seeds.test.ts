/**
 * Every agent the seeds bind must exist in the prompt action catalog.
 *
 * The seeds are what actually create system prompt bindings; the catalog is what
 * the UI can show and re-bind. When they drift, the prompt an agent really uses
 * becomes invisible — not broken, which would be noticed, but unfindable, which
 * is not. That is exactly the state this test was written to end: the catalog
 * listed 13 agents while the seeds bound 30.
 *
 * The seed file is read as text rather than imported, because importing a seed
 * module runs a script that expects a database. The parse is therefore checked
 * before it is trusted: if the regex stops matching, this fails loudly instead
 * of passing with an empty set, which is the failure mode that would let the
 * drift back in.
 *
 * Run with:
 *   pnpm --filter @repo/database test __tests__/prompt-catalog-covers-seeds.test.ts
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_TASK_PROMPT_AGENT_KEY } from "@repo/utils/agent-task-prompt";
import {
	COMPLETION_CLAIM_CORRECTION_AGENT_KEY,
	COMPLETION_CLAIM_JUDGE_AGENT_KEY,
} from "@repo/utils/completion-claim-prompts";
import { DIRECT_CHAT_MEMORY_PROMPT_AGENT_KEY } from "@repo/utils/direct-chat-memory-prompt";
import {
	FABRIC_SELF_KNOWLEDGE_INTAKE_AGENT_KEY,
	FABRIC_SELF_KNOWLEDGE_PROMPT_AGENT_KEY,
} from "@repo/utils/fabric-self-knowledge-prompt";
import { FEATURE_FLAG_CLEANUP_PROMPT_AGENT_KEY } from "@repo/utils/feature-flag-cleanup-prompt";
import { LIVING_MEMORY_DECISIONS_PROMPT_AGENT_KEY } from "@repo/utils/living-memory-decisions-prompt";
import { ORCHESTRATOR_MEMORY_PROMPT_AGENT_KEY } from "@repo/utils/orchestrator-memory-prompt";
import { PAGE_ASK_PROMPT_AGENT_KEY } from "@repo/utils/page-ask-prompt";
import { PARLUME_NOTES_PROMPT_AGENT_KEY } from "@repo/utils/parlume-notes-prompt";
import { PARLUME_REALTIME_VOICE_PROMPT_AGENT_KEY } from "@repo/utils/parlume-realtime-voice-prompt";
import { PARLUME_RECAP_PROMPT_AGENT_KEY } from "@repo/utils/parlume-recap-prompt";
import { PARLUME_SUGGESTION_PROMPT_AGENT_KEY } from "@repo/utils/parlume-suggestion-prompt";
import { PROJECT_OVERVIEW_REFRESH_PROMPT_AGENT_KEY } from "@repo/utils/project-overview-refresh-prompt";
import {
	listPromptActions,
	PROMPT_AGENT_TARGETS,
	promptActionId,
} from "@repo/utils/prompt-action-catalog";
import { PROTOTYPE_PROMPT_AGENT_KEY } from "@repo/utils/prototype-prompt";
import { PUBLISHING_BLOG_POST_AGENT_KEY } from "@repo/utils/publishing-blog-post-prompt";
import { PUBLISHING_CASE_STUDY_AGENT_KEY } from "@repo/utils/publishing-case-study-prompt";
import { PUBLISHING_LINKEDIN_POST_AGENT_KEY } from "@repo/utils/publishing-linkedin-post-prompt";
import { PUBLISHING_NEWSLETTER_BLURB_AGENT_KEY } from "@repo/utils/publishing-newsletter-blurb-prompt";
import { PUBLISHING_WALKTHROUGH_SCRIPT_AGENT_KEY } from "@repo/utils/publishing-walkthrough-script";
import { PUBLISHING_PLANNING_ANALYSIS_AGENT_KEY } from "@repo/utils/publishing-planning-prompt";
import { PUBLISHING_REFINE_AGENT_KEY } from "@repo/utils/publishing-refine-prompt";
import { PUBLISHING_SHORT_POST_AGENT_KEY } from "@repo/utils/publishing-short-post-prompt";
import { PUBLISHING_STAKEHOLDER_EMAIL_AGENT_KEY } from "@repo/utils/publishing-stakeholder-email-prompt";
import { PUBLISHING_TOPIC_SUGGESTION_AGENT_KEY } from "@repo/utils/publishing-suggestion-prompt";
import { PUBLISHING_WEBINAR_SCRIPT_AGENT_KEY } from "@repo/utils/publishing-webinar-script-prompt";
import { RECURRING_ERROR_BUG_PROMPT_AGENT_KEY } from "@repo/utils/recurring-error-bug-prompt";
import { REPORT_PARAMETER_DEFAULTS_PROMPT_AGENT_KEY } from "@repo/utils/report-parameter-defaults-prompt";
import { REPORT_SAMPLE_PROMPT_AGENT_KEY } from "@repo/utils/report-sample-prompt";
import { ROADMAP_SEARCH_PROMPT_AGENT_KEY } from "@repo/utils/roadmap-search-prompt";
import { TIME_SUGGESTION_PROMPT_AGENT_KEY } from "@repo/utils/time-suggestion-prompt";
import { describe, expect, it } from "vitest";

const SEED = readFileSync(
	join(__dirname, "..", "prisma", "seed-prompts-only.ts"),
	"utf8",
);

/**
 * Agents the seeds still bind but no code resolves any more. Each was checked
 * by grepping the whole repository for its key: zero runtime references, so
 * nothing reads a prompt for them and there is nothing for a user to configure.
 * Delete the seed rows and this list together; do not add to it to silence a
 * failure.
 */
const RETIRED_AGENTS = new Set([
	"code_reviewer_agent",
	"story_breakdown_agent",
	"task_planner_agent",
]);

/**
 * Agent keys the seed references by CONSTANT rather than as a string literal.
 *
 * The Publishing Suite agents define their key once in `@repo/utils` so the
 * seed, the catalog and the Temporal activity cannot drift apart — which is the
 * right shape, and which made all three invisible to a parse that only matched
 * a quoted literal. Worse than invisible in `seededSlots`, where an unmatched
 * `targetKey` fell through to the `project_document_generator` default: a
 * publishing agent bound to the wrong slot would have been checked against the
 * document generator's catalog entry and passed.
 *
 * Resolved by name here, and an unknown name THROWS rather than being skipped —
 * a new constant must be added to this map, not silently dropped out of
 * coverage.
 */
const KEY_CONSTANTS: Record<string, string> = {
	AGENT_TASK_PROMPT_AGENT_KEY,
	ORCHESTRATOR_MEMORY_PROMPT_AGENT_KEY,
	DIRECT_CHAT_MEMORY_PROMPT_AGENT_KEY,
	COMPLETION_CLAIM_JUDGE_AGENT_KEY,
	COMPLETION_CLAIM_CORRECTION_AGENT_KEY,
	FABRIC_SELF_KNOWLEDGE_PROMPT_AGENT_KEY,
	FABRIC_SELF_KNOWLEDGE_INTAKE_AGENT_KEY,
	LIVING_MEMORY_DECISIONS_PROMPT_AGENT_KEY,
	PAGE_ASK_PROMPT_AGENT_KEY,
	PROTOTYPE_PROMPT_AGENT_KEY,
	ROADMAP_SEARCH_PROMPT_AGENT_KEY,
	PARLUME_SUGGESTION_PROMPT_AGENT_KEY,
	PARLUME_REALTIME_VOICE_PROMPT_AGENT_KEY,
	PARLUME_RECAP_PROMPT_AGENT_KEY,
	PARLUME_NOTES_PROMPT_AGENT_KEY,
	PUBLISHING_TOPIC_SUGGESTION_AGENT_KEY,
	PUBLISHING_PLANNING_ANALYSIS_AGENT_KEY,
	PUBLISHING_REFINE_AGENT_KEY,
	PUBLISHING_SHORT_POST_AGENT_KEY,
	PUBLISHING_LINKEDIN_POST_AGENT_KEY,
	PUBLISHING_BLOG_POST_AGENT_KEY,
	PUBLISHING_CASE_STUDY_AGENT_KEY,
	PUBLISHING_STAKEHOLDER_EMAIL_AGENT_KEY,
	PUBLISHING_WEBINAR_SCRIPT_AGENT_KEY,
	PUBLISHING_NEWSLETTER_BLURB_AGENT_KEY,
	PUBLISHING_WALKTHROUGH_SCRIPT_AGENT_KEY,
	RECURRING_ERROR_BUG_PROMPT_AGENT_KEY,
	FEATURE_FLAG_CLEANUP_PROMPT_AGENT_KEY,
	REPORT_SAMPLE_PROMPT_AGENT_KEY,
	REPORT_PARAMETER_DEFAULTS_PROMPT_AGENT_KEY,
	TIME_SUGGESTION_PROMPT_AGENT_KEY,
	PROJECT_OVERVIEW_REFRESH_PROMPT_AGENT_KEY,
};

function resolveKeyConstant(name: string): string {
	const resolved = KEY_CONSTANTS[name];
	if (!resolved) {
		throw new Error(
			`The seed references agent-key constant ${name}, which this test cannot resolve. Add it to KEY_CONSTANTS — do not leave it out, or that agent drops out of catalog coverage entirely.`,
		);
	}
	return resolved;
}

/** Explicit `targetKey: "..."` plus the legacy `bindingTargetKey: "..."` form. */
function seededTargetKeys(): Set<string> {
	const keys = new Set<string>();
	for (const m of SEED.matchAll(/targetKey:\s*"([a-z0-9_]+)"/g)) {
		keys.add(m[1]);
	}
	for (const m of SEED.matchAll(/targetKey:\s*([A-Z][A-Z0-9_]*)\s*,/g)) {
		keys.add(resolveKeyConstant(m[1]));
	}
	for (const m of SEED.matchAll(/bindingTargetKey:\s*"([a-z0-9_]+)"/g)) {
		keys.add(m[1]);
	}
	// Entries with no explicit targetKey fall back to this one — see the
	// `bindingSpec.targetKey ?? "project_document_generator"` line in the seed.
	keys.add("project_document_generator");
	return keys;
}

/**
 * Every `key` a `SYSTEM_PROMPTS` row declares — the seeded prompt itself,
 * as distinct from the binding that points a document/story slot at it.
 *
 * `seededTargetKeys()` above proves a binding exists; this proves the prompt
 * row it points at exists too. A catalog target with a binding but no
 * `SYSTEM_PROMPTS` row is exactly the hole this file did not previously
 * cover: the prompt library shows no entry for it and generation quietly
 * falls back to the hardcoded default forever, with every test green.
 *
 * Sliced to the `const SYSTEM_PROMPTS = [` block and anchored to the start
 * of the line — defensive narrowing, not a fix for a collision that exists
 * today. `targetKey:` and `bindingTargetKey:` are camelCase, so lowercase
 * `key:` never matches either even unanchored and unsliced; the two
 * `key: p.key,` lines that do sit outside the block, in the trailing
 * seed-runner, satisfy neither pattern below anyway (one wants a quoted
 * value, the other an uppercase constant). The slice and the anchor instead
 * bound the search to the region that actually defines seeded prompt keys,
 * so that loosening either pattern below later can't silently widen what
 * this helper accepts to text it was never meant to read.
 */
function seededSystemPromptKeys(): Set<string> {
	const sectionStart = SEED.indexOf("const SYSTEM_PROMPTS = [");
	expect(sectionStart).toBeGreaterThan(0);
	const sectionEnd = SEED.indexOf("\n];", sectionStart);
	const section = SEED.slice(sectionStart, sectionEnd);

	const keys = new Set<string>();
	for (const m of section.matchAll(/^\s*key:\s*"([a-z0-9_]+)"/gm)) {
		keys.add(m[1]);
	}
	for (const m of section.matchAll(/^\s*key:\s*([A-Z][A-Z0-9_]*)\s*,/gm)) {
		keys.add(resolveKeyConstant(m[1]));
	}
	return keys;
}

type SeededSlot = {
	promptKey: string;
	targetKey: string;
	documentType: string;
	storyKind: "FEATURE" | "BUG" | null;
};

/**
 * Every `(targetKey, documentType, storyKind)` slot the seed binds, parsed from
 * the same text the agent-level parse reads.
 *
 * Agent-level coverage is not enough: a catalog entry that names the right
 * agent but declares the wrong document type or kind still strands every
 * binding written through the UI at the declared slot — nothing reads it, and
 * the runtime keeps resolving whatever sits at the seeded slot. That is how a
 * Feature Clean Spec default could be set from the UI and never take effect
 * (the catalog said DRAFT; the seed and every resolver say CLEAN_SPEC).
 */
function seededSlots(): SeededSlot[] {
	const sectionStart = SEED.indexOf(
		"const PROMPT_DOCUMENT_TYPE_BINDINGS: Record<string, SeedBindingSpec> = {",
	);
	expect(sectionStart).toBeGreaterThan(0);
	const sectionEnd = SEED.indexOf("\n};", sectionStart);
	const section = SEED.slice(sectionStart, sectionEnd);

	// Entries come in two shapes — one-line (`prd_template: { ... }`) and
	// multi-line with their own closing brace — so split on entry boundaries
	// rather than trying to match a whole entry with one regexp. A chunk is one
	// entry plus, possibly, the comment lines that follow it; every field below
	// is therefore read from its OWN declaration slice, never from the chunk as
	// a whole, because a neighbour's comment may quote words like CLEAN_SPEC.
	const slots: SeededSlot[] = [];
	// Computed keys (`[PUBLISHING_BLOG_POST_AGENT_KEY]: {`) are entries too, and
	// a splitter that only saw bare identifiers dropped them silently.
	const chunks = section.split(/\n\t(?=\[?[A-Za-z0-9_]+\]?: \{)/).slice(1);

	for (const chunk of chunks) {
		const keyMatch = chunk.match(/^\[?([A-Za-z0-9_]+)\]?: \{/);
		if (!keyMatch) {
			continue;
		}

		const docSlice = chunk.match(/documentTypes:\s*\[([^\]]*)\]/);
		const kindMatch = chunk.match(
			/storyKind:\s*("FEATURE"|"BUG"|null)(?:\s+as\s+null)?/,
		);
		if (!docSlice || !kindMatch) {
			continue;
		}
		const docTypes = [...docSlice[1].matchAll(/"([A-Z_]+)"/g)].map(
			(d) => d[1],
		);
		if (docTypes.length === 0) {
			continue;
		}
		const targetLiteral = chunk.match(/targetKey:\s*"([a-z0-9_]+)"/);
		const targetConstant = chunk.match(
			/targetKey:\s*([A-Z][A-Z0-9_]*)\s*,/,
		);
		// An UNRESOLVED targetKey must not fall through to the document
		// generator default: that is how a publishing agent bound to the wrong
		// slot would have been checked against the wrong agent's catalog entry
		// and passed. Absent is the only case the default is right for.
		const targetKey = targetLiteral
			? targetLiteral[1]
			: targetConstant
				? resolveKeyConstant(targetConstant[1])
				: "project_document_generator";

		const kind = kindMatch[1].replaceAll('"', "");
		for (const documentType of docTypes) {
			slots.push({
				promptKey: keyMatch[1],
				targetKey,
				documentType,
				storyKind:
					kind === "FEATURE"
						? "FEATURE"
						: kind === "BUG"
							? "BUG"
							: null,
			});
		}
	}
	return slots;
}

describe("prompt action catalog covers the seeded agents", () => {
	const seeded = seededTargetKeys();
	const catalog = new Set(PROMPT_AGENT_TARGETS.map((a) => a.key));

	it("parsed a plausible number of keys from the seed file", () => {
		// Guards the guard. A regex that silently stops matching would make
		// every assertion below vacuously true.
		expect(seeded.size).toBeGreaterThan(15);
		expect(seeded.has("project_document_generator")).toBe(true);
		expect(seeded.has("test_case_drafter")).toBe(true);
	});

	it("has a catalog entry for every agent the seeds bind", () => {
		const missing = [...seeded]
			.filter((k) => !catalog.has(k))
			.filter((k) => !RETIRED_AGENTS.has(k))
			.sort();

		expect(
			missing,
			`Seeded agents with no entry in PROMPT_AGENT_TARGETS. A prompt bound to one of these cannot be found or re-bound from the UI:\n  ${missing.join("\n  ")}`,
		).toEqual([]);
	});

	it("does not list a retired agent as if it were live", () => {
		const revived = [...RETIRED_AGENTS].filter((k) => catalog.has(k));
		expect(
			revived,
			"These are in RETIRED_AGENTS but also in the catalog — pick one",
		).toEqual([]);
	});

	it("gives every catalog agent at least one action", () => {
		for (const agent of PROMPT_AGENT_TARGETS) {
			expect(agent.actions.length, agent.key).toBeGreaterThan(0);
		}
	});

	it("gives every catalog agent a unique key", () => {
		const keys = PROMPT_AGENT_TARGETS.map((a) => a.key);
		expect(new Set(keys).size).toBe(keys.length);
	});
});

describe("prompt action catalog covers the seeded slots", () => {
	const actions = listPromptActions();
	const actionIds = new Set(actions.map((a) => a.id));
	const slots = seededSlots();

	it("parsed a plausible number of seeded slots", () => {
		// Guards the guard, as above: a parse that silently stopped matching
		// would make the coverage assertion vacuous.
		expect(slots.length).toBeGreaterThan(40);
		const byKey = (k: string) => slots.filter((s) => s.promptKey === k);
		expect(byKey("bug_clean_spec_generator")).toEqual([
			{
				promptKey: "bug_clean_spec_generator",
				targetKey: "bug_clean_spec_generator",
				documentType: "CLEAN_SPEC",
				storyKind: "BUG",
			},
		]);
	});

	it("declares every slot the seeds bind", () => {
		const missing = slots
			.filter(
				(s) =>
					!actionIds.has(
						promptActionId(
							s.targetKey,
							s.documentType,
							s.storyKind,
						),
					),
			)
			.map(
				(s) =>
					`${s.promptKey} binds (${s.targetKey}, ${s.documentType}, ${s.storyKind ?? "null"}) — no such Action in the catalog`,
			)
			.sort();

		expect(
			missing,
			`Seeded binding slots with no catalog entry. A default set from the UI lands at the declared slot, which nothing then reads — the seeded prompt keeps running instead:\n  ${missing.join("\n  ")}`,
		).toEqual([]);
	});
});

describe("every PUBLISHING catalog target is fully seeded", () => {
	const publishingTargets = PROMPT_AGENT_TARGETS.filter(
		(t) => t.featureType === "PUBLISHING",
	);

	it("parsed a plausible number of keys from the SYSTEM_PROMPTS block", () => {
		// Guards the guard, as above: a parse that silently stopped matching
		// would make every case below vacuously true.
		const seeded = seededSystemPromptKeys();
		expect(seeded.size).toBeGreaterThan(15);
		expect(seeded.has("publishing_topic_case_study")).toBe(true);
	});

	it("finds the targets it is supposed to find", () => {
		// Guard-the-guard: there are eleven PUBLISHING targets today. A floor
		// of 10 would be satisfied by the pre-existing ten alone and would
		// tolerate losing exactly the target this slice added. The same
		// argument applies to the assertions that name a key, so each slice
		// adds one BESIDE its predecessor rather than replacing it.
		expect(publishingTargets.map((t) => t.key)).toContain(
			PUBLISHING_WEBINAR_SCRIPT_AGENT_KEY,
		);
		expect(publishingTargets.map((t) => t.key)).toContain(
			PUBLISHING_NEWSLETTER_BLURB_AGENT_KEY,
		);
		expect(publishingTargets.map((t) => t.key)).toContain(
			PUBLISHING_WALKTHROUGH_SCRIPT_AGENT_KEY,
		);
		expect(publishingTargets.length).toBeGreaterThanOrEqual(11);
	});

	for (const target of publishingTargets) {
		it(`${target.key} has a binding and a SYSTEM_PROMPTS row`, () => {
			expect(seededTargetKeys()).toContain(target.key);
			expect(seededSystemPromptKeys()).toContain(target.key);
		});
	}
});

describe("the Workflow Agent Task prompt is fully seeded", () => {
	// The unattended agent's instructions live in the database, not in the
	// step: a catalog target with no binding or no SYSTEM_PROMPTS row would
	// leave the step on its in-code fallback with nothing to edit in the UI.
	it("has a binding and a SYSTEM_PROMPTS row under the shared key", () => {
		expect(seededTargetKeys()).toContain(AGENT_TASK_PROMPT_AGENT_KEY);
		expect(seededSystemPromptKeys()).toContain(AGENT_TASK_PROMPT_AGENT_KEY);
		expect(PROMPT_AGENT_TARGETS.map((target) => target.key)).toContain(
			AGENT_TASK_PROMPT_AGENT_KEY,
		);
	});

	it("seeds the shared body as HANDLEBARS, so the step and the seed cannot drift", () => {
		const row = SEED.slice(
			SEED.indexOf("key: AGENT_TASK_PROMPT_AGENT_KEY,\n\t\tname:"),
		);

		expect(row.slice(0, 1200)).toContain('format: "HANDLEBARS"');
		expect(row.slice(0, 1200)).toContain(
			"content: AGENT_TASK_FALLBACK_BODY",
		);
	});

	it("binds it for GENERAL with no story kind", () => {
		expect(
			seededSlots()
				.filter(
					(slot) => slot.targetKey === AGENT_TASK_PROMPT_AGENT_KEY,
				)
				.map(({ documentType, storyKind }) => ({
					documentType,
					storyKind,
				})),
		).toEqual([{ documentType: "GENERAL", storyKind: null }]);
	});
});

describe("the Living Memory decision extraction prompt is fully seeded", () => {
	// The extraction activity reads its instructions from the Prompt Library:
	// a catalog target with no binding or no SYSTEM_PROMPTS row would leave it
	// on the in-code fallback with nothing to edit in the UI.
	it("has a binding, a SYSTEM_PROMPTS row and a catalog target under the shared key", () => {
		expect(seededTargetKeys()).toContain(
			LIVING_MEMORY_DECISIONS_PROMPT_AGENT_KEY,
		);
		expect(seededSystemPromptKeys()).toContain(
			LIVING_MEMORY_DECISIONS_PROMPT_AGENT_KEY,
		);
		expect(PROMPT_AGENT_TARGETS.map((target) => target.key)).toContain(
			LIVING_MEMORY_DECISIONS_PROMPT_AGENT_KEY,
		);
	});

	it("seeds the shared body as a HANDLEBARS structured prompt", () => {
		const row = SEED.slice(
			SEED.indexOf(
				"key: LIVING_MEMORY_DECISIONS_PROMPT_AGENT_KEY,\n\t\tname:",
			),
		).slice(0, 1200);

		expect(row).toContain('format: "HANDLEBARS"');
		expect(row).toContain('promptType: "STRUCTURED"');
		expect(row).toContain("content: LIVING_MEMORY_DECISIONS_FALLBACK_BODY");
	});

	it("binds it for GENERAL with no story kind", () => {
		expect(
			seededSlots()
				.filter(
					(slot) =>
						slot.targetKey ===
						LIVING_MEMORY_DECISIONS_PROMPT_AGENT_KEY,
				)
				.map(({ documentType, storyKind }) => ({
					documentType,
					storyKind,
				})),
		).toEqual([{ documentType: "GENERAL", storyKind: null }]);
	});
});

describe("the assistant prompts are fully seeded", () => {
	// The rules for reading recalled conversations, and the completion-claim
	// check, live in the database, not in the activities: a catalog target
	// with no binding or no SYSTEM_PROMPTS row would leave them on the in-code
	// fallback with nothing to edit in the UI.
	for (const [key, constantName, body] of [
		[
			COMPLETION_CLAIM_JUDGE_AGENT_KEY,
			"COMPLETION_CLAIM_JUDGE_AGENT_KEY",
			"COMPLETION_CLAIM_JUDGE_FALLBACK_BODY",
		],
		[
			COMPLETION_CLAIM_CORRECTION_AGENT_KEY,
			"COMPLETION_CLAIM_CORRECTION_AGENT_KEY",
			"COMPLETION_CLAIM_CORRECTION_FALLBACK_BODY",
		],
		[
			ORCHESTRATOR_MEMORY_PROMPT_AGENT_KEY,
			"ORCHESTRATOR_MEMORY_PROMPT_AGENT_KEY",
			"ORCHESTRATOR_MEMORY_FALLBACK_BODY",
		],
		[
			FABRIC_SELF_KNOWLEDGE_PROMPT_AGENT_KEY,
			"FABRIC_SELF_KNOWLEDGE_PROMPT_AGENT_KEY",
			"FABRIC_SELF_KNOWLEDGE_FALLBACK_BODY",
		],
		[
			FABRIC_SELF_KNOWLEDGE_INTAKE_AGENT_KEY,
			"FABRIC_SELF_KNOWLEDGE_INTAKE_AGENT_KEY",
			"FABRIC_SELF_KNOWLEDGE_INTAKE_FALLBACK_BODY",
		],
		[
			DIRECT_CHAT_MEMORY_PROMPT_AGENT_KEY,
			"DIRECT_CHAT_MEMORY_PROMPT_AGENT_KEY",
			"DIRECT_CHAT_MEMORY_FALLBACK_BODY",
		],
	] as const) {
		it(`${key} has a binding, a SYSTEM_PROMPTS row and a catalog target`, () => {
			expect(seededTargetKeys()).toContain(key);
			expect(seededSystemPromptKeys()).toContain(key);
			expect(PROMPT_AGENT_TARGETS.map((target) => target.key)).toContain(
				key,
			);
		});

		it(`${key} seeds the shared body as HANDLEBARS`, () => {
			const row = SEED.slice(
				SEED.indexOf(`key: ${constantName},\n\t\tname:`),
			);

			expect(row.slice(0, 1200)).toContain('format: "HANDLEBARS"');
			expect(row.slice(0, 1200)).toContain(`content: ${body}`);
		});

		it(`${key} is bound for GENERAL with no story kind`, () => {
			expect(
				seededSlots()
					.filter((slot) => slot.targetKey === key)
					.map(({ documentType, storyKind }) => ({
						documentType,
						storyKind,
					})),
			).toEqual([{ documentType: "GENERAL", storyKind: null }]);
		});
	}
});

describe("the Project Overview refresh prompt is fully seeded (Fizzy #2188)", () => {
	// The refresh engine reads its instructions from the Prompt Library: a
	// catalog target with no binding or no SYSTEM_PROMPTS row would leave it on
	// the in-code fallback with nothing to edit in the UI.
	it("has a binding, a SYSTEM_PROMPTS row and a catalog target under the shared key", () => {
		expect(seededTargetKeys()).toContain(
			PROJECT_OVERVIEW_REFRESH_PROMPT_AGENT_KEY,
		);
		expect(seededSystemPromptKeys()).toContain(
			PROJECT_OVERVIEW_REFRESH_PROMPT_AGENT_KEY,
		);
		expect(PROMPT_AGENT_TARGETS.map((target) => target.key)).toContain(
			PROJECT_OVERVIEW_REFRESH_PROMPT_AGENT_KEY,
		);
	});

	it("seeds the shared body as HANDLEBARS", () => {
		const row = SEED.slice(
			SEED.indexOf(
				"key: PROJECT_OVERVIEW_REFRESH_PROMPT_AGENT_KEY,\n\t\tname:",
			),
		).slice(0, 1200);

		expect(row).toContain('format: "HANDLEBARS"');
		expect(row).toContain(
			"content: PROJECT_OVERVIEW_REFRESH_FALLBACK_BODY",
		);
	});

	it("binds it for GENERAL with no story kind", () => {
		expect(
			seededSlots()
				.filter(
					(slot) =>
						slot.targetKey ===
						PROJECT_OVERVIEW_REFRESH_PROMPT_AGENT_KEY,
				)
				.map(({ documentType, storyKind }) => ({
					documentType,
					storyKind,
				})),
		).toEqual([{ documentType: "GENERAL", storyKind: null }]);
	});
});
