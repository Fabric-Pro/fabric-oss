/**
 * RLS coverage guard (SOC 2 CC6.1 — M-A1 / M-A2).
 *
 * Compare the RLS allowlist in scripts/apply-rls-direct.ts with Prisma models
 * and recognized, explicitly schema-qualified CREATE TABLE declarations in
 * migration SQL. Unknown targets and uncovered organization-scoped models or
 * recognized non-public tables fail the checks below.
 *
 * Migration discovery is lexical: it does not evaluate dynamic SQL or every
 * PostgreSQL DDL form. The capture integration suite also checks the current
 * decision_event table's tenant policy and owner exemption against restricted roles.
 *
 * This static guard checks registration, not whether a host has applied the
 * policies or which roles its application uses.
 */

import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const schemaSrc = readFileSync(
	resolve(__dirname, "../prisma/schema.prisma"),
	"utf-8",
);
const applySrc = readFileSync(
	resolve(__dirname, "../scripts/apply-rls-direct.ts"),
	"utf-8",
);
const tenantDbSrc = readFileSync(
	resolve(__dirname, "../src/tenant-db.ts"),
	"utf-8",
);

type Model = {
	name: string;
	physical: string;
	hasOrg: boolean;
	hasUser: boolean;
	hasProject: boolean;
};

/** Robust line-based Prisma model parser (regex-over-whole-body is unreliable
 * because adjacent models share `}` boundaries). */
function parseModels(schema: string): Model[] {
	const models: Model[] = [];
	let cur: Model | null = null;
	for (const line of schema.split("\n")) {
		const start = line.match(/^model\s+(\w+)\s*\{/);
		if (start) {
			cur = {
				name: start[1],
				physical: start[1],
				hasOrg: false,
				hasUser: false,
				hasProject: false,
			};
			models.push(cur);
			continue;
		}
		if (!cur) {
			continue;
		}
		if (/^\}/.test(line)) {
			cur = null;
			continue;
		}
		const map = line.match(/@@map\("([^"]+)"\)/);
		if (map) {
			cur.physical = map[1];
		}
		if (/^\s*organizationId\s+/.test(line)) {
			cur.hasOrg = true;
		}
		if (/^\s*userId\s+/.test(line)) {
			cur.hasUser = true;
		}
		if (/^\s*projectId\s+/.test(line)) {
			cur.hasProject = true;
		}
	}
	return models;
}

/** Physical table names in the RLS allowlist (`{ name: "x", policy: "y" }`). */
function parseAllowlist(src: string): Set<string> {
	return new Set(
		[
			...src.matchAll(
				/name:\s*"([^"]+)",\s*policy:\s*"[^"]+"(?:,\s*schema:\s*"([^"]+)")?/g,
			),
		].map((m) => (m[2] ? `${m[2]}.${m[1]}` : m[1])),
	);
}

// This lexical inventory recognizes explicitly schema-qualified CREATE TABLE
// declarations in migration SQL; it is not a general SQL parser.
function discoverMigrationTables(source: string): string[] {
	const identifier = '(?:"((?:[^"]|"")*)"|([a-z_][a-z0-9_$]*))';
	const declaration = new RegExp(
		String.raw`\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${identifier}\s*\.\s*${identifier}\s*\(`,
		"gi",
	);
	return [...source.matchAll(declaration)]
		.map((match) => ({
			schema:
				match[1] === undefined
					? match[2].toLowerCase()
					: match[1].replaceAll('""', '"'),
			table:
				match[3] === undefined
					? match[4].toLowerCase()
					: match[3].replaceAll('""', '"'),
		}))
		.filter(({ schema }) => schema !== "public")
		.map(({ schema, table }) => `${schema}.${table}`);
}

const migrationsDir = resolve(__dirname, "../prisma/migrations");
const exportTables = readdirSync(migrationsDir, { withFileTypes: true })
	.filter((entry) => entry.isDirectory())
	.flatMap((entry) =>
		discoverMigrationTables(
			readFileSync(
				resolve(migrationsDir, entry.name, "migration.sql"),
				"utf8",
			),
		),
	);

/**
 * Org-scoped tables intentionally NOT under an RLS policy (yet). Each MUST have
 * a justification. Keep this shrinking: the target is an empty set once the
 * latent-RLS backfill (and getTenantDb activation, H8) lands. Better-Auth-owned
 * tables are managed by the auth library and are covered by app-layer tenant
 * checks; the rest are the tracked defense-in-depth backfill.
 */
const EXEMPT: ReadonlyMap<string, string> = new Map([
	// Better-Auth-owned org tables (managed by the auth library; tenant access
	// is enforced at the app layer via membership checks).
	["member", "Better-Auth-managed; app-layer membership enforced"],
	["invitation", "Better-Auth-managed; app-layer membership enforced"],
	// Instance-admin control table, not tenant data. The platform's flag
	// resolver reads it outside any tenant context — the Publishing Suite
	// suggestion sweep reads it with no tenant context at all — so an RLS
	// policy would either break that read or force the resolver to run
	// elevated. Distinct from the H8 entries below, which are tenant tables
	// still awaiting their correct policy shape.
	[
		"organization_feature_flag_override",
		"instance-admin control table; read by the platform flag resolver outside tenant context",
	],
	// Tracked defense-in-depth backfill — latent until getTenantDb is the app
	// query path (H8). Each needs its correct per-table policy shape (org-only
	// vs org+user XOR/both) determined before an RLS policy is applied; adding a
	// wrong policy would be worse than a documented gap while RLS is bypassed.
	["organization_rag_settings", "latent-RLS backfill (H8); org-only"],
	["organization_rag_provider", "latent-RLS backfill (H8); org-only"],
	["organization_search_provider", "latent-RLS backfill (H8); org-only"],
	["organization_api_key", "latent-RLS backfill (H8); org-only"],
	["integration_approval", "latent-RLS backfill (H8); org+user"],
	["channel_thread_mapping", "latent-RLS backfill (H8); org+user"],
	["sdlc_artifact", "latent-RLS backfill (H8); org-only"],
	["project_code_index", "latent-RLS backfill (H8); org+user"],
	// A code index's file text: no userId, read only through its index, so it
	// takes the policy its parent gets when that one is backfilled.
	[
		"project_code_file",
		"latent-RLS backfill (H8); follows project_code_index",
	],
	["project_linked_teams_chat", "latent-RLS backfill (H8); org+user"],
	["request_span", "latent-RLS backfill (H8); org+user"],
	["task_workflow_plan", "latent-RLS backfill (H8); org+user"],
	["mcp_oauth_state", "latent-RLS backfill (H8); org+user"],
	["mcp_client_session", "latent-RLS backfill (H8); org+user"],
	["prompt_binding", "latent-RLS backfill (H8); org+user"],
	["azure_agent_deployment", "latent-RLS backfill (H8); org-only"],
	["azure_ai_model_deployment", "latent-RLS backfill (H8); org-only"],
	["cloud_provider_config", "latent-RLS backfill (H8); org-only"],
	["model_router_config", "latent-RLS backfill (H8); org-only"],
	["frame_template", "latent-RLS backfill (H8); org-only"],
	["user_orchestrator_preferences", "latent-RLS backfill (H8); org+user"],
	["user_chat_agent_selection", "latent-RLS backfill (H8); org+user"],
	["notification_preference", "latent-RLS backfill (H8); org+user"],
	["organization_model_preference", "latent-RLS backfill (H8); org-only"],
	["ai_provider_fallback", "latent-RLS backfill (H8); org+user"],
	["approval_template", "latent-RLS backfill (H8); org+user"],
	["agent_template", "latent-RLS backfill (H8); org+user"],
	["agent_template_instance", "latent-RLS backfill (H8); org+user"],
	["agent_template_conversation", "latent-RLS backfill (H8); org+user"],
	["agent_template_execution", "latent-RLS backfill (H8); org+user"],
	["agent_deployment", "latent-RLS backfill (H8); org+user"],
	["agent_deployment_execution", "latent-RLS backfill (H8); org+user"],
	["task_queue_shard", "latent-RLS backfill (H8); org-only"],
	["organization_deployment_quota", "latent-RLS backfill (H8); org-only"],
	["agent_memory_file", "latent-RLS backfill (H8); org+user"],
	["agent_memory_edit", "latent-RLS backfill (H8); org+user"],
	["data_connection_credential", "latent-RLS backfill (H8); org+user"],
	["external_api_usage_log", "latent-RLS backfill (H8); org+user"],
	["kanban_queue", "latent-RLS backfill (H8); org-only"],
	["weave_plan_template", "latent-RLS backfill (H8); org+user"],
	["chat_artifact", "latent-RLS backfill (H8); org+user"],
	["notification", "latent-RLS backfill (H8); org+user"],
	["notification_delivery_preference", "latent-RLS backfill (H8); org+user"],
	["subscription", "latent-RLS backfill (H8); org+user"],
]);

const models = parseModels(schemaSrc);
const allowlist = parseAllowlist(applySrc);
const physicals = new Set([...models.map((m) => m.physical), ...exportTables]);

describe("RLS coverage guard (SOC 2 CC6.1)", () => {
	it("sanity: schema + allowlist parsed", () => {
		expect(models.length).toBeGreaterThan(100);
		expect(allowlist.size).toBeGreaterThan(50);
	});

	it("every RLS allowlist entry targets a real physical table (M-A2)", () => {
		const bogus = [...allowlist].filter((n) => !physicals.has(n));
		if (bogus.length > 0) {
			throw new Error(
				`${bogus.length} RLS allowlist entr(ies) target a nonexistent table (use the physical @@map name, not the model name):\n  ${bogus.join("\n  ")}`,
			);
		}
		expect(bogus.length).toBe(0);
	});

	it("every organization-scoped tenant table is RLS-covered or exempted (M-A1)", () => {
		const uncovered = models
			.filter((m) => m.hasOrg)
			.filter(
				(m) => !allowlist.has(m.physical) && !EXEMPT.has(m.physical),
			)
			.map((m) => `${m.name} (table ${m.physical})`);
		if (uncovered.length > 0) {
			throw new Error(
				`${uncovered.length} organization-scoped table(s) have no RLS policy and no documented exemption. ` +
					"Add each to the allowlist in scripts/apply-rls-direct.ts (physical @@map name + correct policy) " +
					`or, if intentionally excluded, to EXEMPT in this test with a justification:\n  ${uncovered.join("\n  ")}`,
			);
		}
		expect(uncovered.length).toBe(0);
	});

	it("scopes test-case work-item links through the story's project", () => {
		expect(applySrc).toContain(
			'JOIN "project" AS usp ON usp.id = us."projectId"',
		);
		expect(applySrc).toContain('AND us."projectId" = tc."projectId"');
		expect(applySrc).not.toContain('us."organizationId"');
		expect(applySrc).not.toContain('us."userId"');
	});
});

/**
 * Second half of the same guard, in the OTHER direction.
 *
 * Registering a table for RLS is only half the job: `tenant-db.ts` must also
 * know how to scope it, because `getTenantFilter` returns `null` for a model it
 * doesn't recognise and `mergeWithTenantFilter` then passes the WHERE through
 * UNFILTERED — it fails OPEN, not closed. The RLS list above and the tenant-db
 * allowlist are maintained by hand in two files, and they have now drifted
 * twice: the pipeline tables in one wave (caught in review) and
 * ProjectQaSettings / ProjectEnvironment in the next (shipped, caught by audit).
 * Nothing compared the two lists until this test.
 */
/**
 * Tables that are RLS-registered but NOT yet scoped by tenant-db, frozen as of
 * 2026-07-26. This is a real pre-existing backlog (42 tables, mostly Atlas,
 * scanning and newsletter), not an approval — each still needs its tenant
 * column confirmed before it can be added. The list exists so the guard below
 * can ratchet: nothing NEW may join it.
 */
const TENANT_DB_BASELINE = new Set([
	"project_document_asset",
	"project_context_summary",
	"project_scan_config",
	"project_scan",
	"project_scan_checkpoint",
	"scan_finding",
	"scan_activity",
	"scan_finding_review",
	"scan_finding_grouping",
	"atlas_analysis",
	"atlas_parse_checkpoint",
	"atlas_node",
	"atlas_edge",
	"atlas_analysis_run",
	"atlas_conversation",
	"atlas_node_override",
	"atlas_node_override_history",
	"atlas_cross_edge",
	"atlas_cross_link",
	"atlas_cross_link_run",
	"atlas_system_layout",
	"atlas_edge_override",
	"atlas_edge_override_history",
	"project_meeting_action_item",
	"project_slack_huddle_note",
	"project_linked_teams_channel",
	"project_linked_slack_channel",
	"pending_backlog_proposal",
	"backlog_update_session",
	"pm_sync_log",
	"project_user_function_tag",
	"daily_brief",
	"newsletter_settings",
	"newsletter_subscriber",
	"newsletter_send",
	"newsletter_delivery",
	"newsletter_chat_delivery",
	"decision_log_entry",
	"architecture_decision",
	"architecture_decision_version",
	"document_assistant_conversation",
	"template_instance_artifact_email_delivery",
]);

const PROJECT_SCOPE_BASELINE = new Set([
	"document_auto_refresh_settings",
	"audit_log",
	"daily_brief_release_note_exclusion",
	"workflow",
	"ai_usage_log",
	"agent_deployment_trigger",
	"weave_plan",
	"weave_execution",
]);

/**
 * `publishing_topic_decision_entry` registration (Publishing Suite 2A-3).
 *
 * A tenant table missing from EITHER tenant-db list is not "less isolated",
 * it is UNFILTERED: `tenantProtectedProcedure` looks the model up by name and
 * silently applies no filter when it is absent. So the registration is the
 * isolation, and it is worth its own assertion rather than trusting review.
 *
 * `RLS_TABLES` in apply-rls-direct.ts is a plain array literal local to
 * `applyRLS()` (not a module-level export), so — matching how the rest of
 * this file already checks that script's content — these assertions read its
 * source text directly rather than importing a symbol that isn't exported.
 */
describe("publishing_topic_decision_entry registration", () => {
	it("is registered as a tenant table", () => {
		const block =
			tenantDbSrc.match(
				/const USER_OWNED_TABLES = new Set\(\[([\s\S]*?)\]\);/,
			)?.[1] ?? "";
		expect(block).toMatch(/"PublishingTopicDecisionEntry",/);
	});

	it("is registered as project-scoped on projectId", () => {
		const block =
			tenantDbSrc.match(
				/const PROJECT_SCOPED_TABLES:[^{]+\{([\s\S]*?)\n\};/,
			)?.[1] ?? "";
		expect(block).toMatch(/PublishingTopicDecisionEntry:\s*"projectId",/);
	});

	it("has an RLS policy in the inventory", () => {
		expect(applySrc).toMatch(
			/name:\s*"publishing_topic_decision_entry"\s*,\s*policy:\s*"user_owned"/,
		);
	});
});

/**
 * `publishing_topic_question_assignee` registration (Fizzy #1851).
 *
 * Its own block for the same reason the parent's has one: a tenant table
 * missing from EITHER tenant-db list is not "less isolated", it is UNFILTERED —
 * `tenantProtectedProcedure` looks the model up by name and silently applies no
 * filter when it is absent. The registration IS the isolation.
 *
 * It matters more here than usual because the table's own `assigneeUserId`
 * looks like a scoping key and is not one. If a reader ever "fixes" the tenant
 * filter to use it, these three assertions are what say which columns actually
 * carry the tenancy.
 */
describe("publishing_topic_question_assignee registration", () => {
	it("is registered as a tenant table", () => {
		const block =
			tenantDbSrc.match(
				/const USER_OWNED_TABLES = new Set\(\[([\s\S]*?)\]\);/,
			)?.[1] ?? "";
		expect(block).toMatch(/"PublishingTopicQuestionAssignee",/);
	});

	it("is registered as project-scoped on projectId", () => {
		const block =
			tenantDbSrc.match(
				/const PROJECT_SCOPED_TABLES:[^{]+\{([\s\S]*?)\n\};/,
			)?.[1] ?? "";
		expect(block).toMatch(
			/PublishingTopicQuestionAssignee:\s*"projectId",/,
		);
	});

	it("has an RLS policy in the inventory", () => {
		expect(applySrc).toMatch(
			/name:\s*"publishing_topic_question_assignee"\s*,\s*policy:\s*"user_owned"/,
		);
	});
});

/**
 * CLI connection nudge registration (Fizzy #2457).
 *
 * Three new tables, and each has to be registered in BOTH files. The generic
 * guards above catch only half of that: the M-A1 check would be satisfied by an
 * EXEMPT entry, and the parity check below reads the `user_owned` policy only,
 * so an org_only or per_user_within_org table missing from tenant-db.ts slips
 * through it. A tenant table absent from tenant-db.ts is not "less isolated",
 * it is UNFILTERED — `getTenantFilter` returns null for a model it does not
 * recognise and the WHERE passes through untouched. The registration IS the
 * isolation, so it is asserted here rather than trusted to review.
 *
 * The split of policies is the point and is worth pinning: the two reach tables
 * report a fact about the ORGANIZATION, which every member may read, while a
 * dismissal is one person's answer and must not be visible to a colleague.
 */
describe("CLI connection nudge registration (Fizzy #2457)", () => {
	const orgOnlyBlock =
		tenantDbSrc.match(
			/const ORG_ONLY_TABLES = new Set\(\[([\s\S]*?)\]\);/,
		)?.[1] ?? "";
	const perUserOrgBlock =
		tenantDbSrc.match(
			/const PER_USER_ORG_TABLES = new Set\(\[([\s\S]*?)\]\);/,
		)?.[1] ?? "";

	it("sanity: both tenant-db table sets parsed", () => {
		expect(orgOnlyBlock).not.toBe("");
		expect(perUserOrgBlock).not.toBe("");
	});

	it.each([
		"organization_cli_reach",
		"organization_cli_first_reach",
		"cli_connection_prompt_dismissal",
	])("%s is registered rather than exempted", (physical) => {
		expect(allowlist.has(physical)).toBe(true);
		expect(EXEMPT.has(physical)).toBe(false);
		expect(physicals.has(physical)).toBe(true);
	});

	it("scopes both reach tables to the organization alone", () => {
		expect(applySrc).toMatch(
			/name:\s*"organization_cli_reach"\s*,\s*policy:\s*"org_only"/,
		);
		expect(applySrc).toMatch(
			/name:\s*"organization_cli_first_reach"\s*,\s*policy:\s*"org_only"/,
		);
		expect(orgOnlyBlock).toMatch(/"OrganizationCliReach",/);
		expect(orgOnlyBlock).toMatch(/"OrganizationCliFirstReach",/);
	});

	it("scopes the dismissal to its own user within the organization", () => {
		expect(applySrc).toMatch(
			/name:\s*"cli_connection_prompt_dismissal"\s*,\s*policy:\s*"per_user_within_org"/,
		);
		expect(perUserOrgBlock).toMatch(/"CliConnectionPromptDismissal",/);
	});

	it("does not scope a reach record per user, which would hide the org fact", () => {
		expect(perUserOrgBlock).not.toMatch(/"OrganizationCliReach",/);
		expect(perUserOrgBlock).not.toMatch(/"OrganizationCliFirstReach",/);
		expect(orgOnlyBlock).not.toMatch(/"CliConnectionPromptDismissal",/);
	});
});

/**
 * Glossy editions registration (Fizzy #2589).
 *
 * Six new organization-scoped tables. The generic M-A1 check above would be
 * satisfied by an EXEMPT entry, and the parity check below reads user_owned
 * policies only, so neither notices a Glossy table missing from tenant-db.ts or
 * registered under the wrong policy. These assertions pin both halves.
 */
describe("Glossy editions registration (Fizzy #2589)", () => {
	const orgOnlyBlock =
		tenantDbSrc.match(
			/const ORG_ONLY_TABLES = new Set\(\[([\s\S]*?)\]\);/,
		)?.[1] ?? "";
	const projectScopedBlock =
		tenantDbSrc.match(
			/const PROJECT_SCOPED_TABLES:[^{]+\{([\s\S]*?)\n\};/,
		)?.[1] ?? "";

	const projectTables = [
		["GlossyEdition", "glossy_edition"],
		["GlossyBuild", "glossy_build"],
		["GlossyVisualDecision", "glossy_visual_decision"],
		["GlossySegmentCache", "glossy_segment_cache"],
		["ProjectRecipientBrand", "project_recipient_brand"],
		// Generated visuals' specs (Fizzy #2946): a guest with edit rights
		// writes them through Edit with instructions, so the Glossy class.
		["ProjectDocumentVisualSpec", "project_document_visual_spec"],
		// Overview refresh (Fizzy #2188): an invited guest reads the Overview,
		// and every write carries the project's organization, so the Glossy
		// class.
		["ProjectOverviewSettings", "project_overview_settings"],
		["ProjectOverviewItem", "project_overview_item"],
		["ProjectOverviewRefreshRun", "project_overview_refresh_run"],
		["ProjectOverviewRecommendation", "project_overview_recommendation"],
	] as const;

	const allTables: readonly (readonly [string, string])[] = [
		...projectTables,
		["OrganizationBrandKit", "organization_brand_kit"],
	];

	it.each(allTables)(
		"%s (%s) is a real table registered for RLS, not exempted",
		(model, physical) => {
			expect(physicals.has(physical)).toBe(true);
			expect(allowlist.has(physical)).toBe(true);
			expect(EXEMPT.has(physical)).toBe(false);
			expect(orgOnlyBlock).toMatch(new RegExp(`"${model}",`));
			const parsed = models.find((m) => m.name === model);
			expect(parsed?.hasOrg).toBe(true);
			// Organization is the only tenant: no author column to forge.
			expect(parsed?.hasUser).toBe(false);
		},
	);

	it.each(projectTables)(
		"%s is project-scoped under the tenant-consistent policy",
		(model, physical) => {
			expect(projectScopedBlock).toMatch(
				new RegExp(`${model}:\\s*"projectId",`),
			);
			expect(applySrc).toMatch(
				new RegExp(
					`name:\\s*"${physical}"\\s*,\\s*policy:\\s*"project_member_or_tenant_consistent"`,
				),
			);
		},
	);

	it("the Brand kit is writable by its organization only, readable by project guests", () => {
		expect(applySrc).toMatch(
			/name:\s*"organization_brand_kit"\s*,\s*policy:\s*"org_only_with_project_guest_read"/,
		);
		expect(projectScopedBlock).not.toMatch(/OrganizationBrandKit:/);
	});
});

/**
 * Company context registration (Fizzy #2719).
 *
 * Two organization-owned tables. Project guests must never read them, so the
 * policy is plain `org_only` — the Brand kit's guest-read variant would hand
 * a guest the organization's sales material — and neither table is
 * project-scoped in tenant-db.ts, which would OR a guest's invited projects
 * into the filter.
 */
describe("Company context registration (Fizzy #2719)", () => {
	const orgOnlyBlock =
		tenantDbSrc.match(
			/const ORG_ONLY_TABLES = new Set\(\[([\s\S]*?)\]\);/,
		)?.[1] ?? "";
	const projectScopedBlock =
		tenantDbSrc.match(
			/const PROJECT_SCOPED_TABLES:[^{]+\{([\s\S]*?)\n\};/,
		)?.[1] ?? "";

	const tables = [
		["CompanyContextSource", "company_context_source"],
		["CompanyContextUrlPage", "company_context_url_page"],
	] as const;

	it("sanity: the tenant-db table sets parsed", () => {
		expect(orgOnlyBlock).not.toBe("");
		expect(projectScopedBlock).not.toBe("");
	});

	it.each(tables)(
		"%s (%s) is a real table under org_only RLS, not exempted",
		(model, physical) => {
			expect(physicals.has(physical)).toBe(true);
			expect(allowlist.has(physical)).toBe(true);
			expect(EXEMPT.has(physical)).toBe(false);
			expect(applySrc).toMatch(
				new RegExp(
					`name:\\s*"${physical}"\\s*,\\s*policy:\\s*"org_only"\\s*}`,
				),
			);
			expect(orgOnlyBlock).toMatch(new RegExp(`"${model}",`));
			expect(projectScopedBlock).not.toMatch(new RegExp(`\\b${model}:`));
			const parsed = models.find((m) => m.name === model);
			expect(parsed?.hasOrg).toBe(true);
			// Organization is the only tenant: no userId, and no projectId
			// that could route a project carve-out to these rows.
			expect(parsed?.hasUser).toBe(false);
			expect(parsed?.hasProject).toBe(false);
		},
	);
});

/**
 * Proposal artifact registration (Fizzy #2801, #2946).
 *
 * Internal analysis runs, their findings, members' answers to findings and
 * the document style. A project guest must never read internal review
 * material, so the policy is plain `org_only` and none of the four is
 * project-scoped in tenant-db.ts — the Glossy project tables' carve-out would
 * OR a guest's invited projects into the filter. Analysis, answers and Style
 * carry a projectId for cascade and lookup; that column must not become a
 * guest route. An answer's `authorId` is attribution, not a tenant column.
 */
describe("Proposal artifact registration (Fizzy #2801)", () => {
	const orgOnlyBlock =
		tenantDbSrc.match(
			/const ORG_ONLY_TABLES = new Set\(\[([\s\S]*?)\]\);/,
		)?.[1] ?? "";
	const projectScopedBlock =
		tenantDbSrc.match(
			/const PROJECT_SCOPED_TABLES:[^{]+\{([\s\S]*?)\n\};/,
		)?.[1] ?? "";

	const tables = [
		["ProjectDocumentAnalysis", "project_document_analysis"],
		["ProjectDocumentFinding", "project_document_finding"],
		["ProjectDocumentFindingResponse", "project_document_finding_response"],
		["ProjectDocumentStyle", "project_document_style"],
		// Brand sources (Fizzy #2946): written only by automation.
		["OrganizationBrandSiteFetch", "organization_brand_site_fetch"],
		[
			"ProjectRecipientBrandSuggestion",
			"project_recipient_brand_suggestion",
		],
		["ProjectDocumentExportBrand", "project_document_export_brand"],
	] as const;

	it("sanity: the tenant-db table sets parsed", () => {
		expect(orgOnlyBlock).not.toBe("");
		expect(projectScopedBlock).not.toBe("");
	});

	it.each(tables)(
		"%s (%s) is a real table under org_only RLS, not exempted or project-scoped",
		(model, physical) => {
			expect(physicals.has(physical)).toBe(true);
			expect(allowlist.has(physical)).toBe(true);
			expect(EXEMPT.has(physical)).toBe(false);
			expect(applySrc).toMatch(
				new RegExp(
					`name:\\s*"${physical}"\\s*,\\s*policy:\\s*"org_only"\\s*}`,
				),
			);
			expect(orgOnlyBlock).toMatch(new RegExp(`"${model}",`));
			expect(projectScopedBlock).not.toMatch(new RegExp(`\\b${model}:`));
			const parsed = models.find((m) => m.name === model);
			expect(parsed?.hasOrg).toBe(true);
			// Organization is the only tenant: no userId to route a personal
			// arm to these rows.
			expect(parsed?.hasUser).toBe(false);
		},
	);
});

/**
 * Problem Log registration (Fizzy #2277).
 *
 * Organization-owned audit material: plain `org_only`, never project-scoped
 * in tenant-db.ts, so a project guest cannot reach the organization's problem
 * log through an invited project. `projectId` is a filter, not a tenant route.
 */
describe("Problem Log registration (Fizzy #2277)", () => {
	const orgOnlyBlock =
		tenantDbSrc.match(
			/const ORG_ONLY_TABLES = new Set\(\[([\s\S]*?)\]\);/,
		)?.[1] ?? "";
	const projectScopedBlock =
		tenantDbSrc.match(
			/const PROJECT_SCOPED_TABLES:[^{]+\{([\s\S]*?)\n\};/,
		)?.[1] ?? "";

	it("problem_log_entry is a real table under org_only RLS, not exempted or project-scoped", () => {
		expect(physicals.has("problem_log_entry")).toBe(true);
		expect(allowlist.has("problem_log_entry")).toBe(true);
		expect(EXEMPT.has("problem_log_entry")).toBe(false);
		expect(applySrc).toMatch(
			/name:\s*"problem_log_entry"\s*,\s*policy:\s*"org_only"\s*}/,
		);
		expect(orgOnlyBlock).toMatch(/"ProblemLogEntry",/);
		expect(projectScopedBlock).not.toMatch(/\bProblemLogEntry:/);
		const parsed = models.find((m) => m.name === "ProblemLogEntry");
		expect(parsed?.hasOrg).toBe(true);
		expect(parsed?.hasUser).toBe(false);
	});
});

describe("tenant-db allowlist parity with the RLS registration", () => {
	const userOwnedBlock =
		tenantDbSrc.match(
			/const USER_OWNED_TABLES = new Set\(\[([\s\S]*?)\]\);/,
		)?.[1] ?? "";
	const projectScopedBlock =
		tenantDbSrc.match(
			/const PROJECT_SCOPED_TABLES:[^{]+\{([\s\S]*?)\n\};/,
		)?.[1] ?? "";
	const userOwnedModels = new Set(
		[...userOwnedBlock.matchAll(/^\s*"([A-Z][A-Za-z0-9]*)",/gm)].map(
			(m) => m[1],
		),
	);
	const projectScopedModels = new Set(
		[
			...projectScopedBlock.matchAll(
				/^\s*([A-Z][A-Za-z0-9]*):\s*"[^"]+",/gm,
			),
		].map((m) => m[1]),
	);

	it("sanity: tenant-db allowlist parsed", () => {
		expect(userOwnedModels.size).toBeGreaterThan(20);
		expect(projectScopedModels.size).toBeGreaterThan(20);
	});

	it("every user_owned RLS table is also scoped by tenant-db", () => {
		const userOwnedPhysicals = new Set(
			[
				...applySrc.matchAll(
					/name:\s*"([a-z0-9_]+)"\s*,\s*policy:\s*"user_owned"/g,
				),
			].map((m) => m[1]),
		);
		const missing = models
			.filter(
				(m) =>
					userOwnedPhysicals.has(m.physical) &&
					!userOwnedModels.has(m.name) &&
					!TENANT_DB_BASELINE.has(m.physical),
			)
			.map((m) => `${m.name} (${m.physical})`);

		expect(
			missing,
			missing.length === 0
				? ""
				: `${missing.length} table(s) are registered for RLS as user_owned but missing from ` +
						"tenant-db.ts. getTenantFilter returns null for an unregistered model, so its " +
						"queries run WITHOUT a tenant filter — add them to USER_OWNED_TABLES and " +
						`PROJECT_SCOPED_TABLES: ${missing.join(", ")}`,
		).toEqual([]);
	});

	it("project-backed user-owned tables are registered for project access", () => {
		const userOwnedPhysicals = new Set(
			[
				...applySrc.matchAll(
					/name:\s*"([a-z0-9_]+)"\s*,\s*policy:\s*"user_owned"/g,
				),
			].map((m) => m[1]),
		);
		const missing = models
			.filter(
				(model) =>
					model.hasProject &&
					userOwnedPhysicals.has(model.physical) &&
					userOwnedModels.has(model.name) &&
					!projectScopedModels.has(model.name) &&
					!PROJECT_SCOPE_BASELINE.has(model.physical),
			)
			.map((model) => `${model.name} (${model.physical})`);

		expect(missing).toEqual([]);
	});
});

describe("migration-only export RLS registration", () => {
	it("enumerates the export table with an explicit schema and org policy", () => {
		expect(exportTables).toContain("lakehouse_export.decision_event");
		expect(allowlist.has("lakehouse_export.decision_event")).toBe(true);
		for (const table of exportTables) {
			expect(allowlist.has(table)).toBe(true);
		}
		expect(applySrc).toMatch(
			/name:\s*"decision_event",\s*policy:\s*"export_org_only",\s*schema:\s*"lakehouse_export"/,
		);
		expect(applySrc).toContain(
			'const ownerManagedExport = table.policy === "export_org_only"',
		);
		expect(applySrc).toMatch(
			/ownerManagedExport\s*\?\s*"NO FORCE"\s*:\s*"FORCE"/,
		);
		expect(applySrc).toMatch(/!ownerManagedExport\s*&&\s*workerEnabled/);
		expect(applySrc).toContain("!ownerManagedExport && appRlsBypass");
		expect(applySrc).toContain("const tableSql =");
		expect(applySrc).toContain('case "export_org_only":');
		expect(applySrc).toContain("GRANT USAGE ON SCHEMA lakehouse_export");
	});
});

describe("migration-only table discovery", () => {
	it("recognizes any explicit non-public schema, including IF NOT EXISTS", () => {
		expect(
			discoverMigrationTables(
				'CREATE TABLE IF NOT EXISTS "example_export"."example_missing" (organization_id text); CREATE TABLE public.example_public (id text); create table other_export.example_second (id text); CREATE TABLE "PUBLIC".example_quoted (id text); CREATE TABLE IF NOT EXISTS "example schema"."example-table" (id text);',
			),
		).toEqual([
			"example_export.example_missing",
			"other_export.example_second",
			"PUBLIC.example_quoted",
			"example schema.example-table",
		]);
	});
});
