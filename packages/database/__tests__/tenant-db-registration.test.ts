import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// `fileURLToPath`, not `URL#pathname`: on Windows the pathname is `/D:/…` and
// joining it produced `D:\D:\…`, so this suite never loaded there.
const here = path.dirname(fileURLToPath(import.meta.url));
const tenantDb = readFileSync(path.join(here, "../src/tenant-db.ts"), "utf8");
const rls = readFileSync(
	path.join(here, "../scripts/apply-rls-direct.ts"),
	"utf8",
);
const schema = readFileSync(path.join(here, "../prisma/schema.prisma"), "utf8");

describe("Coding Instructions tables are registered on the tenant path", () => {
	it.each([
		"ProjectInstructionSnapshot",
		"ProjectInstructionFile",
		"ProjectInstructionGitIntentEntry",
		"ProjectInstructionRepositorySync",
		"ProjectInstructionRepositorySyncRun",
	])("%s is user-owned and project-scoped", (model) => {
		expect(tenantDb).toMatch(new RegExp(`"${model}",`));
		expect(tenantDb).toMatch(new RegExp(`${model}: "projectId",`));
	});
	it.each([
		"project_instruction_snapshot",
		"project_instruction_file",
		"project_instruction_git_intent_entry",
		"project_instruction_repository_sync",
		"project_instruction_repository_sync_run",
	])("%s has an RLS policy", (table) => {
		expect(rls).toMatch(
			new RegExp(
				`\\{\\s*name: "${table}",\\s*policy: "user_owned",?\\s*\\}`,
			),
		);
	});
});

/**
 * Living Memory repository sync (design 2026-09-23 §4.1, §4.2). Both tables
 * carry `organizationId`, `userId` and `projectId`; unregistered, they fail
 * OPEN on the tenant path. The sets are sliced (see `setMembers` below) so a
 * table registered in the wrong set fails here.
 */
describe("Living Memory repository sync tables are registered on the tenant path", () => {
	it.each([
		"ProjectContextRepositorySync",
		"ProjectContextRepositorySyncRun",
	])("%s is user-owned and project-scoped", (model) => {
		expect(
			setMembers(tenantDb, "const USER_OWNED_TABLES = new Set(["),
		).toContain(model);
		expect(tenantDb).toMatch(new RegExp(`\\b${model}: "projectId",`));
	});
	it.each([
		"project_context_repository_sync",
		"project_context_repository_sync_run",
	])("%s has a user_owned RLS policy", (table) => {
		expect(rls).toMatch(
			new RegExp(
				`\\{\\s*name: "${table}",\\s*policy: "user_owned",?\\s*\\}`,
			),
		);
	});
});

/**
 * Living Memory write folders (ADR-022). The folder and its receipt carry
 * `organizationId`, `userId` and `projectId`; unregistered, they fail OPEN on
 * the tenant path. A write's paths carry none of the three, so they are
 * parent-scoped: tenancy is the write's, through the `write` relation, and
 * the RLS policy joins to `project_memory_write`. A user-owned policy there
 * would compare columns the table does not have.
 */
describe("Living Memory write lane tables are registered on the tenant path", () => {
	it.each(["ProjectContextWriteTarget", "ProjectMemoryWrite"])(
		"%s is user-owned and project-scoped",
		(model) => {
			expect(
				setMembers(tenantDb, "const USER_OWNED_TABLES = new Set(["),
			).toContain(model);
			expect(tenantDb).toMatch(new RegExp(`\\b${model}: "projectId",`));
		},
	);
	it.each(["project_context_write_target", "project_memory_write"])(
		"%s has a user_owned RLS policy",
		(table) => {
			expect(rls).toMatch(
				new RegExp(
					`\\{\\s*name: "${table}",\\s*policy: "user_owned",?\\s*\\}`,
				),
			);
		},
	);

	it("ProjectMemoryWriteEntry is parent-scoped through its write, never user-owned", () => {
		expect(
			setMembers(tenantDb, "const USER_OWNED_TABLES = new Set(["),
		).not.toContain("ProjectMemoryWriteEntry");
		expect(tenantDb).not.toMatch(/\bProjectMemoryWriteEntry: "projectId",/);
		expect(tenantDb).toMatch(
			/ProjectMemoryWriteEntry: \{\s*relation: "write",\s*projectPath: "write\.projectId",?\s*\}/,
		);
		expect(rls).toMatch(
			/\{\s*name: "project_memory_write_entry",\s*policy: "memory_write_parent",?\s*\}/,
		);
	});

	it("the entry model has no tenant columns for a user-owned policy to compare", () => {
		const body = schema.slice(
			schema.indexOf("model ProjectMemoryWriteEntry {"),
		);
		const model = body.slice(0, body.indexOf("\n}"));

		expect(model).not.toMatch(/^\s*(organizationId|userId|projectId)\s/m);
	});
});

/**
 * #2340. The suite above matches a bare substring anywhere in tenant-db.ts,
 * which cannot tell one registration set from another — a model listed in the
 * wrong set would still pass it. These cases slice the actual set literals, so
 * a to-do row registered as organization-only (or a contact registered as
 * user-owned, which would apply a policy comparing a column it does not have)
 * fails here rather than at `apply:rls` time.
 */
function setMembers(source: string, declaration: string): string[] {
	const start = source.indexOf(declaration);
	if (start === -1) {
		throw new Error(`declaration not found: ${declaration}`);
	}
	const body = source.slice(start + declaration.length);
	const end = body.indexOf("]);");
	return [...body.slice(0, end).matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

describe("To Do list tables are registered on the tenant path", () => {
	it("TodoItem is user-owned and project-scoped", () => {
		expect(
			setMembers(tenantDb, "const USER_OWNED_TABLES = new Set(["),
		).toContain("TodoItem");
		expect(tenantDb).toMatch(/TodoItem: "projectId",/);
		expect(rls).toContain('{ name: "todo_item", policy: "user_owned" }');
	});

	it("NonMemberContact is organization-only, never user-owned", () => {
		expect(
			setMembers(tenantDb, "const ORG_ONLY_TABLES = new Set(["),
		).toContain("NonMemberContact");
		expect(
			setMembers(tenantDb, "const USER_OWNED_TABLES = new Set(["),
		).not.toContain("NonMemberContact");
		expect(rls).toContain(
			'{ name: "non_member_contact", policy: "org_only" }',
		);
	});
});

/**
 * Logged time is organization-scoped so organization reports can read every
 * member's rows, and project-scoped so an invited project guest who logs time
 * reaches their own rows. Authorship is narrowed by userId in the queries.
 */
describe("Time tracking tables are registered on the tenant path", () => {
	it("TimeEntry is user-owned and project-scoped", () => {
		expect(
			setMembers(tenantDb, "const USER_OWNED_TABLES = new Set(["),
		).toContain("TimeEntry");
		expect(
			setMembers(tenantDb, "const ORG_ONLY_TABLES = new Set(["),
		).not.toContain("TimeEntry");
		expect(tenantDb).toMatch(/TimeEntry: "projectId",/);
		expect(rls).toContain('{ name: "time_entry", policy: "user_owned" }');
	});

	it("TimeEntry requires an organization", () => {
		expect(schema).toMatch(
			/model TimeEntry \{[^}]*\n\s+organizationId\s+String\s*\n[^}]*@@map\("time_entry"\)/,
		);
	});

	it.each([
		["TimeSuggestion", "time_suggestion"],
		["TimeSuggestionEvidence", "time_suggestion_evidence"],
	])("%s is user-owned and project-scoped", (model, table) => {
		expect(
			setMembers(tenantDb, "const USER_OWNED_TABLES = new Set(["),
		).toContain(model);
		expect(
			setMembers(tenantDb, "const ORG_ONLY_TABLES = new Set(["),
		).not.toContain(model);
		expect(tenantDb).toMatch(new RegExp(`\\b${model}: "projectId",`));
		expect(rls).toContain(`{ name: "${table}", policy: "user_owned" }`);
	});

	it("TimeSuggestionRun is user-owned and, having no project, not project-scoped", () => {
		expect(
			setMembers(tenantDb, "const USER_OWNED_TABLES = new Set(["),
		).toContain("TimeSuggestionRun");
		expect(tenantDb).not.toMatch(/\bTimeSuggestionRun: "projectId",/);
		expect(rls).toContain(
			'{ name: "time_suggestion_run", policy: "user_owned" }',
		);
	});

	it("TimeTimer is user-owned and project-scoped", () => {
		expect(
			setMembers(tenantDb, "const USER_OWNED_TABLES = new Set(["),
		).toContain("TimeTimer");
		expect(
			setMembers(tenantDb, "const ORG_ONLY_TABLES = new Set(["),
		).not.toContain("TimeTimer");
		expect(tenantDb).toMatch(/\bTimeTimer: "projectId",/);
		expect(rls).toContain('{ name: "time_timer", policy: "user_owned" }');
	});

	it.each([
		["TimeTimerSegment", "time_timer_segment"],
		["TimeTimerStop", "time_timer_stop"],
	])(
		"%s is user-owned and, having no project, not project-scoped",
		(model, table) => {
			expect(
				setMembers(tenantDb, "const USER_OWNED_TABLES = new Set(["),
			).toContain(model);
			expect(tenantDb).not.toMatch(
				new RegExp(`\\b${model}: "projectId",`),
			);
			expect(rls).toContain(`{ name: "${table}", policy: "user_owned" }`);
		},
	);

	it("TimeTrackingPreference is per user within the organization", () => {
		expect(
			setMembers(tenantDb, "const PER_USER_ORG_TABLES = new Set(["),
		).toContain("TimeTrackingPreference");
		expect(
			setMembers(tenantDb, "const USER_OWNED_TABLES = new Set(["),
		).not.toContain("TimeTrackingPreference");
		expect(rls).toContain(
			'{ name: "time_tracking_preference", policy: "per_user_within_org" }',
		);
	});

	it.each([
		["TimeSuggestion", "time_suggestion"],
		["TimeSuggestionEvidence", "time_suggestion_evidence"],
		["TimeSuggestionRun", "time_suggestion_run"],
		["TimeTimer", "time_timer"],
		["TimeTimerSegment", "time_timer_segment"],
		["TimeTimerStop", "time_timer_stop"],
		["TimeTrackingPreference", "time_tracking_preference"],
	])("%s requires an organization and an owner", (model, table) => {
		const block = schema.match(
			new RegExp(`model ${model} \\{([^}]*)\\}`),
		)?.[1];
		expect(block).toContain(`@@map("${table}")`);
		expect(block).toMatch(/^\s+organizationId\s+String[ \t]*$/m);
		expect(block).toMatch(/^\s+userId\s+String[ \t]*$/m);
	});
});

/**
 * Member proposal branches (Fizzy #2738 spec §4.6). The branch row carries
 * `organizationId`, `userId` and `projectId`; the reservation and the journal
 * carry `organizationId` alone, so a user-owned policy would compare a column
 * they do not have.
 */
describe("Member proposal branch tables are registered on the tenant path", () => {
	it("ProjectInstructionProposalBranch is user-owned and project-scoped", () => {
		expect(
			setMembers(tenantDb, "const USER_OWNED_TABLES = new Set(["),
		).toContain("ProjectInstructionProposalBranch");
		expect(tenantDb).toMatch(
			/\bProjectInstructionProposalBranch: "projectId",/,
		);
		expect(rls).toMatch(
			/\{\s*name: "project_instruction_proposal_branch",\s*policy: "user_owned",?\s*\}/,
		);
	});

	it.each([
		[
			"ProjectInstructionProposalRefReservation",
			"project_instruction_proposal_ref_reservation",
		],
		[
			"ProjectInstructionProposalBranchOperation",
			"project_instruction_proposal_branch_operation",
		],
	])("%s is organization-only, never user-owned", (model, table) => {
		expect(
			setMembers(tenantDb, "const ORG_ONLY_TABLES = new Set(["),
		).toContain(model);
		expect(
			setMembers(tenantDb, "const USER_OWNED_TABLES = new Set(["),
		).not.toContain(model);
		expect(rls).toMatch(
			new RegExp(
				`\\{\\s*name: "${table}",\\s*policy: "org_only",?\\s*\\}`,
			),
		);
	});
});

/**
 * Members' read access to the instructions repository (spec 2026-11-04 §4.5).
 * The grant row carries `organizationId`, `projectId` and the member's
 * `userId`; settings editors manage every member's row inside the
 * organization, which the org-context arm of user_owned allows.
 */
describe("Instructions access grants are registered on the tenant path", () => {
	it("ProjectInstructionsAccessGrant is user-owned and project-scoped", () => {
		expect(
			setMembers(tenantDb, "const USER_OWNED_TABLES = new Set(["),
		).toContain("ProjectInstructionsAccessGrant");
		expect(
			setMembers(tenantDb, "const ORG_ONLY_TABLES = new Set(["),
		).not.toContain("ProjectInstructionsAccessGrant");
		expect(tenantDb).toMatch(
			/\bProjectInstructionsAccessGrant: "projectId",/,
		);
		expect(rls).toMatch(
			/\{\s*name: "project_instructions_access_grant",\s*policy: "user_owned",?\s*\}/,
		);
	});
});

/**
 * Glossy editions (Fizzy #2589). The five project tables carry organizationId
 * and projectId and no userId, so they are organization-only in tenant-db — a
 * USER_OWNED_TABLES entry would inject a userId filter Prisma rejects — and
 * project-scoped, so accepted guests reach the rows of the project they were
 * invited to. The Brand kit is organization-only and not project-scoped: guests
 * read it only through getBrandKitForProject.
 */
describe("Glossy edition tables are registered on the tenant path", () => {
	const orgOnly = setMembers(tenantDb, "const ORG_ONLY_TABLES = new Set([");
	const userOwned = setMembers(
		tenantDb,
		"const USER_OWNED_TABLES = new Set([",
	);

	it.each([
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
	])(
		"%s is organization-only, project-scoped, and tenant-consistent under RLS",
		(model, table) => {
			expect(orgOnly).toContain(model);
			expect(userOwned).not.toContain(model);
			expect(tenantDb).toMatch(new RegExp(`\\b${model}: "projectId",`));
			expect(rls).toMatch(
				new RegExp(
					`\\{\\s*name: "${table}",\\s*policy: "project_member_or_tenant_consistent",?\\s*\\}`,
				),
			);
		},
	);

	it("OrganizationBrandKit is organization-only with a guest read policy, never project-scoped", () => {
		expect(orgOnly).toContain("OrganizationBrandKit");
		expect(userOwned).not.toContain("OrganizationBrandKit");
		expect(tenantDb).not.toMatch(/\bOrganizationBrandKit: "/);
		expect(rls).toMatch(
			/\{\s*name: "organization_brand_kit",\s*policy: "org_only_with_project_guest_read",?\s*\}/,
		);
	});
});

/**
 * Company context (Fizzy #2719). Both tables carry organizationId alone, so a
 * USER_OWNED_TABLES entry would inject a userId filter Prisma rejects, and a
 * project-scoped entry would let a guest's invited projects reach them. RLS is
 * plain org_only: no guest-read branch.
 */
describe("Company context tables are registered on the tenant path", () => {
	const orgOnly = setMembers(tenantDb, "const ORG_ONLY_TABLES = new Set([");
	const userOwned = setMembers(
		tenantDb,
		"const USER_OWNED_TABLES = new Set([",
	);
	const perUserOrg = setMembers(
		tenantDb,
		"const PER_USER_ORG_TABLES = new Set([",
	);

	it.each([
		["CompanyContextSource", "company_context_source"],
		["CompanyContextUrlPage", "company_context_url_page"],
	])(
		"%s is organization-only and never project-scoped, under org_only RLS",
		(model, table) => {
			expect(orgOnly).toContain(model);
			expect(userOwned).not.toContain(model);
			expect(perUserOrg).not.toContain(model);
			expect(tenantDb).not.toMatch(new RegExp(`\\b${model}: "`));
			expect(rls).toMatch(
				new RegExp(
					`\\{\\s*name: "${table}",\\s*policy: "org_only",?\\s*\\}`,
				),
			);
		},
	);
});

/**
 * Proposal artifact (Fizzy #2801, #2946). Analysis runs, findings, members'
 * answers to findings and the document style carry organizationId and no
 * userId, so they are organization-only — a USER_OWNED_TABLES entry would
 * inject a userId filter Prisma rejects — and never project-scoped, so an
 * invited guest's projects cannot reach internal review material. RLS is
 * plain org_only: no guest-read branch.
 */
describe("Proposal artifact tables are registered on the tenant path", () => {
	const orgOnly = setMembers(tenantDb, "const ORG_ONLY_TABLES = new Set([");
	const userOwned = setMembers(
		tenantDb,
		"const USER_OWNED_TABLES = new Set([",
	);
	const perUserOrg = setMembers(
		tenantDb,
		"const PER_USER_ORG_TABLES = new Set([",
	);

	it.each([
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
	])(
		"%s is organization-only and never project-scoped, under org_only RLS",
		(model, table) => {
			expect(orgOnly).toContain(model);
			expect(userOwned).not.toContain(model);
			expect(perUserOrg).not.toContain(model);
			expect(tenantDb).not.toMatch(new RegExp(`\\b${model}: "`));
			expect(rls).toMatch(
				new RegExp(
					`\\{\\s*name: "${table}",\\s*policy: "org_only",?\\s*\\}`,
				),
			);
		},
	);
});

/**
 * Agent sign-in's OAuth tables belong to Better Auth, like `session` and
 * `account`: its adapter writes them on the base client, outside any tenant
 * context, so they are classified the same way — off the tenant path and off
 * the RLS allowlist. Tenant access is settled at the app layer: every token
 * verification re-reads membership of the organization in `referenceId`, or the
 * person's access to the project it names, and listing or revoking is scoped
 * to the signed-in user. The authorization-resource table, which carries a
 * `projectId` and nothing else tenant-shaped, is keyed by a client and a PKCE
 * challenge and is read only through the consent flow, which checks the
 * signed-in person's access to that project first. None of them carries an
 * `organizationId` column; adding one would put the table under the RLS
 * coverage guard (`rls-coverage.test.ts`), which then demands a decision.
 */
describe("Better Auth's OAuth tables stay off the tenant path, like session and account", () => {
	function modelBody(model: string): string {
		const start = schema.indexOf(`model ${model} {`);
		if (start === -1) {
			throw new Error(`model not found: ${model}`);
		}
		return schema.slice(start, schema.indexOf("\n}", start));
	}

	it.each([
		["OauthClient", "oauth_client"],
		["OauthRefreshToken", "oauth_refresh_token"],
		["OauthAccessToken", "oauth_access_token"],
		["OauthConsent", "oauth_consent"],
		["OauthAuthorizationResource", "oauth_authorization_resource"],
		["Session", "session"],
		["Account", "account"],
	])("%s is neither tenant-registered nor RLS-listed", (model, table) => {
		expect(tenantDb).not.toMatch(new RegExp(`["\\s]${model}["]`));
		expect(tenantDb).not.toMatch(new RegExp(`\\b${model}:`));
		expect(rls).not.toMatch(new RegExp(`name:\\s*"${table}"`));
	});

	it.each([
		"OauthClient",
		"OauthRefreshToken",
		"OauthAccessToken",
		"OauthConsent",
		"OauthAuthorizationResource",
	])(
		"%s has no organizationId column (the organization is in referenceId)",
		(model) => {
			const body = modelBody(model);
			expect(body).not.toMatch(/^\s*organizationId\s/m);
			expect(body).toMatch(/@@map\("oauth_/);
		},
	);
});

describe("AI output provenance tenant registration", () => {
	it("registers a user-owned and project-scoped model with RLS", () => {
		expect(
			setMembers(tenantDb, "const USER_OWNED_TABLES = new Set(["),
		).toContain("AiOutputProvenance");
		expect(tenantDb).toMatch(/AiOutputProvenance: "projectId",/);
		expect(rls).toMatch(
			/\{\s*name: "ai_output_provenance",\s*policy: "user_owned",?\s*\}/,
		);
	});
});

/**
 * Report template defaults carry `organizationId` and an optional
 * `projectId`, and no `userId`, so they are organization-only: a
 * USER_OWNED_TABLES entry would inject a userId filter Prisma rejects, and no
 * project guest carve-out applies.
 */
describe("Report template override tenant registration", () => {
	it("is organization-only, never user-owned or project-scoped, with an org_only RLS policy", () => {
		expect(
			setMembers(tenantDb, "const ORG_ONLY_TABLES = new Set(["),
		).toContain("ReportTemplateOverride");
		expect(
			setMembers(tenantDb, "const USER_OWNED_TABLES = new Set(["),
		).not.toContain("ReportTemplateOverride");
		expect(tenantDb).not.toMatch(/\bReportTemplateOverride: "projectId",/);
		expect(rls).toMatch(
			/\{\s*name: "report_template_override",\s*policy: "org_only",?\s*\}/,
		);
	});
});

/**
 * Decisions extracted from synced Living Memory files carry `organizationId`,
 * `userId` and `projectId`, copied from the parent context; unregistered, they
 * fail OPEN on the tenant path.
 */
describe("Living Memory decision extraction tenant registration", () => {
	it("is user-owned and project-scoped, with a user_owned RLS policy", () => {
		expect(
			setMembers(tenantDb, "const USER_OWNED_TABLES = new Set(["),
		).toContain("ProjectContextDecisionExtraction");
		expect(tenantDb).toMatch(
			/\bProjectContextDecisionExtraction: "projectId",/,
		);
		expect(rls).toMatch(
			/\{\s*name: "project_context_decision_extraction",\s*policy: "user_owned",?\s*\}/,
		);
	});

	it("maps to its physical name and carries both tenant columns", () => {
		const body = schema.slice(
			schema.indexOf("model ProjectContextDecisionExtraction {"),
		);
		const model = body.slice(0, body.indexOf("\n}"));

		expect(model).toContain('@@map("project_context_decision_extraction")');
		expect(model).toMatch(/^\s*userId\s+String\?/m);
		expect(model).toMatch(/^\s*organizationId\s+String\?/m);
		expect(model).toMatch(/^\s*@@unique\(\[contextId, contentHash\]\)/m);
	});
});

/**
 * Document folders and the files seen in them carry `organizationId`, `userId`
 * and `projectId`; unregistered, they fail OPEN on the tenant path. Their
 * organization is required, so no row can fall to the personal arm.
 */
describe("Document folder tables are registered on the tenant path", () => {
	it.each([
		["ProjectDocumentFolder", "project_document_folder"],
		["ProjectDocumentFolderFile", "project_document_folder_file"],
	])("%s is user-owned and project-scoped", (model, table) => {
		expect(
			setMembers(tenantDb, "const USER_OWNED_TABLES = new Set(["),
		).toContain(model);
		expect(
			setMembers(tenantDb, "const ORG_ONLY_TABLES = new Set(["),
		).not.toContain(model);
		expect(tenantDb).toMatch(new RegExp(`\\b${model}: "projectId",`));
		expect(rls).toContain(`{ name: "${table}", policy: "user_owned" }`);
	});

	it.each([
		["ProjectDocumentFolder", "project_document_folder"],
		["ProjectDocumentFolderFile", "project_document_folder_file"],
	])("%s requires an organization", (model, table) => {
		const body = schema.slice(schema.indexOf(`model ${model} {`));
		const definition = body.slice(0, body.indexOf("\n}"));

		expect(definition).toContain(`@@map("${table}")`);
		expect(definition).toMatch(/^\s*organizationId\s+String\s*$/m);
		expect(definition).toMatch(
			/^\s*organization\s+Organization\s+@relation/m,
		);
	});
});
