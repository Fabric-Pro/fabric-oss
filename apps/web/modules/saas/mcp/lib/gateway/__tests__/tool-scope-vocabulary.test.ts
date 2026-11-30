/**
 * Every API-key tool scope can be granted through the API-key vocabulary.
 * Caller-private dashboard tools use explicit project-bound OAuth consent.
 *
 * Three lists have to agree and none of them knows about the others: what the
 * MCP tools require, what the create procedure accepts, and what the settings
 * picker offers. Two ways for that to go wrong, and both had already happened:
 *
 *  - A tool demands a scope the procedure rejects, so no key can ever be made
 *    that reaches it. Adding `features:read` to the tool map before adding it
 *    to the vocabulary would have done exactly this — an organization key could
 *    tick "Projects Read" and still be refused on `fabric_list_features`, with
 *    nothing in the interface to explain why.
 *  - The procedure accepts a scope the picker never shows, so it exists but is
 *    unreachable. The picker was five scopes behind: `audit_log:read`,
 *    `audit_log:export`, `system_health:read`, `status_updates:read` and `*`.
 *    Four of those were added to the picker; `*` was removed from the
 *    procedure instead, and the last test here holds it removed.
 *
 * This is a static consistency check, not a behavioural one — the enforcement
 * itself is covered in `tool-scope-enforcement.test.ts`.
 */

import { ORG_API_KEY_SCOPES } from "@repo/api/modules/organizations/procedures/api-keys/create";
import { API_KEY_SCOPES } from "@repo/api/modules/users/procedures/api-keys/create";
import { OAUTH_SCOPES } from "@repo/auth/lib/oauth-scopes";
import { describe, expect, it } from "vitest";
import { AVAILABLE_SCOPES } from "../../../../organizations/components/OrganizationApiKeysSettings";
import { BROWSER_TOOL_SCOPES } from "../browser-tool-scope";
import { TOOL_SCOPES } from "../platform-tools";

const accepted = new Set<string>(ORG_API_KEY_SCOPES);
const offered = new Set(AVAILABLE_SCOPES.map((scope) => scope.id));
const oauthOnlyTools = new Set([
	"fabric_get_project_dashboard_status",
	"fabric_draft_project_dashboard_summary",
	"fabric_draft_project_dashboard",
]);

describe("the scope vocabularies agree", () => {
	it("every browser tool scope can be minted on both key types and selected for organization keys", () => {
		const required = [
			...new Set(Object.values(BROWSER_TOOL_SCOPES).map((s) => s.scope)),
		];
		for (const scope of required) {
			expect(API_KEY_SCOPES).toContain(scope);
			expect(ORG_API_KEY_SCOPES).toContain(scope);
			expect(offered).toContain(scope);
		}
	});
	it("every API-key tool scope can be granted to an organization key", () => {
		const ungrantable = [
			...new Set(
				Object.entries(TOOL_SCOPES)
					.filter(([name]) => !oauthOnlyTools.has(name))
					.map(([, policy]) => policy.scope),
			),
		]
			.filter((scope) => !accepted.has(scope))
			.sort();

		expect(ungrantable).toEqual([]);
	});

	it("every API-key tool scope is offered in the settings picker", () => {
		const unofferable = [
			...new Set(
				Object.entries(TOOL_SCOPES)
					.filter(([name]) => !oauthOnlyTools.has(name))
					.map(([, policy]) => policy.scope),
			),
		]
			.filter((scope) => !offered.has(scope))
			.sort();

		expect(unofferable).toEqual([]);
	});

	it("grants dashboard tools through OAuth and excludes their scope from API keys", () => {
		for (const name of oauthOnlyTools) {
			expect(TOOL_SCOPES[name]).toMatchObject({
				scope: "dashboard:read",
			});
		}
		expect(OAUTH_SCOPES).toContain("dashboard:read");
		expect(API_KEY_SCOPES).not.toContain("dashboard:read");
		expect(accepted.has("dashboard:read")).toBe(false);
		expect(offered.has("dashboard:read")).toBe(false);
	});

	it("the picker offers everything the procedure accepts", () => {
		const missing = ORG_API_KEY_SCOPES.filter(
			(scope) => !offered.has(scope),
		).sort();

		expect(missing).toEqual([]);
	});

	// The wildcard used to be accepted here and deliberately hidden from the
	// picker, which meant any member could still mint one by calling the
	// procedure directly. It is gone from the vocabulary now, so the two lists
	// agree with no exemption — and this holds it gone, because re-adding it
	// would restore a credential broader than the role that minted it.
	it("the wildcard cannot be granted to an organization key", () => {
		expect(accepted.has("*")).toBe(false);
		expect(offered.has("*")).toBe(false);
	});

	it("the picker offers nothing the procedure would reject", () => {
		const rejected = [...offered].filter((s) => !accepted.has(s)).sort();

		expect(rejected).toEqual([]);
	});

	it("offers both Kanban scopes on personal and organization keys", () => {
		for (const scope of ["kanban:read", "kanban:write"]) {
			expect(API_KEY_SCOPES).toContain(scope);
			expect(accepted.has(scope)).toBe(true);
			expect(offered.has(scope)).toBe(true);
		}
	});
});

/**
 * The read/write split inside the coding-instructions surface (Fizzy #2539).
 *
 * `instructions:read` was minted by the Connect dialog for every developer who
 * set a checkout up, and those keys are still in the field. When the proposal
 * tool landed it had to sit behind a scope none of them carries, or every one
 * of them would silently have gained the ability to change what a project's
 * agents read.
 */
describe("the coding-instructions scopes stay split", () => {
	it("offers both, and the procedure accepts both", () => {
		for (const scope of ["instructions:read", "instructions:write"]) {
			expect(accepted.has(scope)).toBe(true);
			expect(offered.has(scope)).toBe(true);
		}
	});

	it("puts every instruction READ tool on instructions:read", () => {
		const readTools = Object.entries(TOOL_SCOPES).filter(
			([, value]) => value.kind === "read",
		);
		const misfiled = readTools
			.filter(([, value]) => value.scope === "instructions:write")
			.map(([name]) => name);

		expect(misfiled).toEqual([]);
	});

	it("puts nothing that writes on instructions:read", () => {
		const misfiled = Object.entries(TOOL_SCOPES)
			.filter(
				([, value]) =>
					value.scope === "instructions:read" &&
					value.kind === "write",
			)
			.map(([name]) => name);

		expect(misfiled).toEqual([]);
	});
});
