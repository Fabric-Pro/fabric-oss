import { describe, expect, it } from "vitest";
import {
	FEATURE_FLAG_KEYS,
	FEATURE_FLAG_REGISTRY,
	type FeatureFlagDefinition,
	isFeatureFlagKey,
	ORG_SCOPABLE_FLAG_KEYS,
	resolveFlag,
} from "../lib/feature-flag-registry";

describe("FEATURE_FLAG_REGISTRY", () => {
	it("registers PERSONAL_MEETINGS with its env var and default", () => {
		expect(FEATURE_FLAG_REGISTRY.PERSONAL_MEETINGS.envVar).toBe(
			"FABRIC_FEATURE_PERSONAL_MEETINGS",
		);
		expect(FEATURE_FLAG_REGISTRY.PERSONAL_MEETINGS.default).toBe(false);
	});

	// #2170. This flag gates the only path that writes personal meeting content
	// to the database, so a default of `true` would publish it on deploy. The
	// assertion is on the default specifically, not just the env var name.
	it("registers MEETING_CONTEXT_IMPORT off by default", () => {
		expect(FEATURE_FLAG_REGISTRY.MEETING_CONTEXT_IMPORT.envVar).toBe(
			"FABRIC_FEATURE_MEETING_CONTEXT_IMPORT",
		);
		expect(FEATURE_FLAG_REGISTRY.MEETING_CONTEXT_IMPORT.default).toBe(
			false,
		);
	});

	// Independent of PERSONAL_MEETINGS on purpose: withdrawing the import must
	// not take the read-only personal lane down with it, and vice versa.
	it("resolves MEETING_CONTEXT_IMPORT independently of PERSONAL_MEETINGS", () => {
		expect(
			resolveFlag(
				"MEETING_CONTEXT_IMPORT",
				{ global: true },
				{
					FABRIC_FEATURE_PERSONAL_MEETINGS: "false",
				},
			).enabled,
		).toBe(true);
		expect(
			resolveFlag(
				"MEETING_CONTEXT_IMPORT",
				{ global: undefined },
				{
					FABRIC_FEATURE_PERSONAL_MEETINGS: "true",
				},
			).enabled,
		).toBe(false);
	});

	// #2210. The capability was gated twice before this entry existed — a runtime
	// server variable and a build-time public twin with a different parser. The
	// assertion is on the env var name specifically: keeping it is what lets an
	// existing deployment carry its setting across the migration unchanged.
	it("registers LIVING_DOCS_REFRESH as the rollout gate, on its own env var", () => {
		// The env var name is load-bearing. FABRIC_FEATURE_LIVING_DOCS_REFRESH is
		// the SWEEP kill switch and is true in every environment, so binding the
		// rollout to it would have launched the feature on deploy.
		expect(FEATURE_FLAG_REGISTRY.LIVING_DOCS_REFRESH.envVar).toBe(
			"FABRIC_FEATURE_LIVING_DOCS_REFRESH_ROLLOUT",
		);
		expect(FEATURE_FLAG_REGISTRY.LIVING_DOCS_REFRESH.default).toBe(false);
	});

	it("registers LIVING_DOCS_REFRESH_SWEEP on the original kill-switch env var", () => {
		expect(FEATURE_FLAG_REGISTRY.LIVING_DOCS_REFRESH_SWEEP.envVar).toBe(
			"FABRIC_FEATURE_LIVING_DOCS_REFRESH",
		);
		expect(FEATURE_FLAG_REGISTRY.LIVING_DOCS_REFRESH_SWEEP.default).toBe(
			false,
		);
	});

	// The two must stay independent: an operator holds "not rolled out" and
	// "brakes armed" at the same time, which is the state every environment is in
	// today. A change that makes one imply the other breaks that.
	it("resolves the rollout and sweep gates independently", () => {
		const env = { FABRIC_FEATURE_LIVING_DOCS_REFRESH: "true" };
		expect(
			resolveFlag("LIVING_DOCS_REFRESH_SWEEP", { global: undefined }, env)
				.enabled,
		).toBe(true);
		expect(
			resolveFlag("LIVING_DOCS_REFRESH", { global: undefined }, env)
				.enabled,
		).toBe(false);
	});

	// An admin's explicit OFF must beat a truthy env var, or the runtime switch
	// this flag was registered for would be unable to stop an in-flight refresh
	// on a deployment whose env var says on.
	it("lets an explicit LIVING_DOCS_REFRESH override beat a truthy env var", () => {
		const on = { FABRIC_FEATURE_LIVING_DOCS_REFRESH_ROLLOUT: "true" };
		expect(
			resolveFlag("LIVING_DOCS_REFRESH", { global: false }, on),
		).toEqual({
			enabled: false,
			source: "override",
		});
		expect(
			resolveFlag("LIVING_DOCS_REFRESH", { global: undefined }, on),
		).toEqual({
			enabled: true,
			source: "env",
		});
		expect(
			resolveFlag("LIVING_DOCS_REFRESH", { global: undefined }, {}),
		).toEqual({
			enabled: false,
			source: "default",
		});
	});

	// The same override discipline on the brakes: an admin's OFF must stop an
	// in-flight sweep even though every environment sets the env var to true.
	it("lets an explicit LIVING_DOCS_REFRESH_SWEEP override beat a truthy env var", () => {
		expect(
			resolveFlag(
				"LIVING_DOCS_REFRESH_SWEEP",
				{ global: false },
				{
					FABRIC_FEATURE_LIVING_DOCS_REFRESH: "true",
				},
			),
		).toEqual({ enabled: false, source: "override" });
	});

	it("registers PROJECT_SHORTCUTS with its env var and default", () => {
		expect(FEATURE_FLAG_REGISTRY.PROJECT_SHORTCUTS.envVar).toBe(
			"FABRIC_FEATURE_PROJECT_SHORTCUTS",
		);
		expect(FEATURE_FLAG_REGISTRY.PROJECT_SHORTCUTS.default).toBe(false);
	});

	it("registers REPORT_SUITE_V2 off by default and per organization", () => {
		expect(FEATURE_FLAG_REGISTRY.REPORT_SUITE_V2.envVar).toBe(
			"FABRIC_FEATURE_REPORT_SUITE_V2",
		);
		expect(FEATURE_FLAG_REGISTRY.REPORT_SUITE_V2.default).toBe(false);
		expect(ORG_SCOPABLE_FLAG_KEYS).toContain("REPORT_SUITE_V2");
	});

	it("registers PROJECT_FAVORITES with its env var and default", () => {
		expect(FEATURE_FLAG_REGISTRY.PROJECT_FAVORITES.envVar).toBe(
			"FABRIC_FEATURE_PROJECT_FAVORITES",
		);
		expect(FEATURE_FLAG_REGISTRY.PROJECT_FAVORITES.default).toBe(false);
	});

	// #2204 / #2208. Off by default and per organization: the recommendation
	// entry points and their door must not appear for every tenant on deploy.
	it("registers ROADMAP_RECOMMENDATIONS off by default, org-scopable", () => {
		expect(FEATURE_FLAG_REGISTRY.ROADMAP_RECOMMENDATIONS.envVar).toBe(
			"FABRIC_FEATURE_ROADMAP_RECOMMENDATIONS",
		);
		expect(FEATURE_FLAG_REGISTRY.ROADMAP_RECOMMENDATIONS.default).toBe(
			false,
		);
		expect(ORG_SCOPABLE_FLAG_KEYS).toContain("ROADMAP_RECOMMENDATIONS");
	});

	// #2211. The rollback lever for Protect and Remove, not for the stamp.
	it("registers AI_RECOMMENDED_LIFECYCLE off by default, org-scopable", () => {
		expect(FEATURE_FLAG_REGISTRY.AI_RECOMMENDED_LIFECYCLE.envVar).toBe(
			"FABRIC_FEATURE_AI_RECOMMENDED_LIFECYCLE",
		);
		expect(FEATURE_FLAG_REGISTRY.AI_RECOMMENDED_LIFECYCLE.default).toBe(
			false,
		);
		expect(ORG_SCOPABLE_FLAG_KEYS).toContain("AI_RECOMMENDED_LIFECYCLE");
	});

	// #2611. Ships dark; an organization is enrolled only after the worker is live.
	it("registers PROTOTYPE_SANDBOX off by default, org-scopable", () => {
		expect(FEATURE_FLAG_REGISTRY.PROTOTYPE_SANDBOX.envVar).toBe(
			"FABRIC_FEATURE_PROTOTYPE_SANDBOX",
		);
		expect(FEATURE_FLAG_REGISTRY.PROTOTYPE_SANDBOX.default).toBe(false);
		expect(ORG_SCOPABLE_FLAG_KEYS).toContain("PROTOTYPE_SANDBOX");
	});

	// Durable assistants roll out one organization at a time: off for every
	// tenant on deploy, on only where an organization row (or the instance
	// switch) says so, and an organization's off beats the instance's on.
	it("registers COPILOTKIT_DURABLE_ASSISTANTS off by default, org-scopable", () => {
		expect(FEATURE_FLAG_REGISTRY.COPILOTKIT_DURABLE_ASSISTANTS.envVar).toBe(
			"FABRIC_FEATURE_COPILOTKIT_DURABLE_ASSISTANTS",
		);
		expect(
			FEATURE_FLAG_REGISTRY.COPILOTKIT_DURABLE_ASSISTANTS.default,
		).toBe(false);
		expect(ORG_SCOPABLE_FLAG_KEYS).toContain(
			"COPILOTKIT_DURABLE_ASSISTANTS",
		);
		expect(
			resolveFlag("COPILOTKIT_DURABLE_ASSISTANTS", {}, {}).enabled,
		).toBe(false);
		expect(
			resolveFlag("COPILOTKIT_DURABLE_ASSISTANTS", { org: true }, {})
				.enabled,
		).toBe(true);
		expect(
			resolveFlag(
				"COPILOTKIT_DURABLE_ASSISTANTS",
				{ org: false, global: true },
				{},
			).enabled,
		).toBe(false);
	});

	// The Direct chat's runtime transport rolls out the same way: off for every
	// tenant on deploy, and an organization's off beats the instance's on.
	it("registers COPILOTKIT_DIRECT_CHAT off by default, org-scopable", () => {
		expect(FEATURE_FLAG_REGISTRY.COPILOTKIT_DIRECT_CHAT.envVar).toBe(
			"FABRIC_FEATURE_COPILOTKIT_DIRECT_CHAT",
		);
		expect(FEATURE_FLAG_REGISTRY.COPILOTKIT_DIRECT_CHAT.default).toBe(
			false,
		);
		expect(ORG_SCOPABLE_FLAG_KEYS).toContain("COPILOTKIT_DIRECT_CHAT");
		expect(resolveFlag("COPILOTKIT_DIRECT_CHAT", {}, {}).enabled).toBe(
			false,
		);
		expect(
			resolveFlag("COPILOTKIT_DIRECT_CHAT", { org: true }, {}).enabled,
		).toBe(true);
		expect(
			resolveFlag(
				"COPILOTKIT_DIRECT_CHAT",
				{ org: false, global: true },
				{},
			).enabled,
		).toBe(false);
	});

	// The Orchestrator chat's runtime transport rolls out the same way.
	it("registers COPILOTKIT_ORCHESTRATOR_CHAT off by default, org-scopable", () => {
		expect(FEATURE_FLAG_REGISTRY.COPILOTKIT_ORCHESTRATOR_CHAT.envVar).toBe(
			"FABRIC_FEATURE_COPILOTKIT_ORCHESTRATOR_CHAT",
		);
		expect(FEATURE_FLAG_REGISTRY.COPILOTKIT_ORCHESTRATOR_CHAT.default).toBe(
			false,
		);
		expect(ORG_SCOPABLE_FLAG_KEYS).toContain(
			"COPILOTKIT_ORCHESTRATOR_CHAT",
		);
		expect(
			resolveFlag("COPILOTKIT_ORCHESTRATOR_CHAT", {}, {}).enabled,
		).toBe(false);
		expect(
			resolveFlag("COPILOTKIT_ORCHESTRATOR_CHAT", { org: true }, {})
				.enabled,
		).toBe(true);
		expect(
			resolveFlag(
				"COPILOTKIT_ORCHESTRATOR_CHAT",
				{ org: false, global: true },
				{},
			).enabled,
		).toBe(false);
	});

	// The multi-agent mode of that chat rolls out on its own switch.
	it("registers COPILOTKIT_MULTI_AGENT_CHAT off by default, org-scopable", () => {
		expect(FEATURE_FLAG_REGISTRY.COPILOTKIT_MULTI_AGENT_CHAT.envVar).toBe(
			"FABRIC_FEATURE_COPILOTKIT_MULTI_AGENT_CHAT",
		);
		expect(FEATURE_FLAG_REGISTRY.COPILOTKIT_MULTI_AGENT_CHAT.default).toBe(
			false,
		);
		expect(ORG_SCOPABLE_FLAG_KEYS).toContain("COPILOTKIT_MULTI_AGENT_CHAT");
		expect(resolveFlag("COPILOTKIT_MULTI_AGENT_CHAT", {}, {}).enabled).toBe(
			false,
		);
		expect(
			resolveFlag("COPILOTKIT_MULTI_AGENT_CHAT", { org: true }, {})
				.enabled,
		).toBe(true);
	});

	// The library document chat's runtime transport rolls out the same way.
	it("registers COPILOTKIT_LIBRARY_CHAT off by default, org-scopable", () => {
		expect(FEATURE_FLAG_REGISTRY.COPILOTKIT_LIBRARY_CHAT.envVar).toBe(
			"FABRIC_FEATURE_COPILOTKIT_LIBRARY_CHAT",
		);
		expect(FEATURE_FLAG_REGISTRY.COPILOTKIT_LIBRARY_CHAT.default).toBe(
			false,
		);
		expect(ORG_SCOPABLE_FLAG_KEYS).toContain("COPILOTKIT_LIBRARY_CHAT");
		expect(resolveFlag("COPILOTKIT_LIBRARY_CHAT", {}, {}).enabled).toBe(
			false,
		);
		expect(
			resolveFlag("COPILOTKIT_LIBRARY_CHAT", { org: true }, {}).enabled,
		).toBe(true);
		expect(
			resolveFlag(
				"COPILOTKIT_LIBRARY_CHAT",
				{ org: false, global: true },
				{},
			).enabled,
		).toBe(false);
	});

	// The Atlas codebase chat's runtime transport rolls out the same way.
	it("registers COPILOTKIT_ATLAS_CHAT off by default, org-scopable", () => {
		expect(FEATURE_FLAG_REGISTRY.COPILOTKIT_ATLAS_CHAT.envVar).toBe(
			"FABRIC_FEATURE_COPILOTKIT_ATLAS_CHAT",
		);
		expect(FEATURE_FLAG_REGISTRY.COPILOTKIT_ATLAS_CHAT.default).toBe(false);
		expect(ORG_SCOPABLE_FLAG_KEYS).toContain("COPILOTKIT_ATLAS_CHAT");
		expect(resolveFlag("COPILOTKIT_ATLAS_CHAT", {}, {}).enabled).toBe(
			false,
		);
		expect(
			resolveFlag("COPILOTKIT_ATLAS_CHAT", { org: true }, {}).enabled,
		).toBe(true);
		expect(
			resolveFlag(
				"COPILOTKIT_ATLAS_CHAT",
				{ org: false, global: true },
				{},
			).enabled,
		).toBe(false);
	});

	// The Agent Builder Sidekick's runtime transport rolls out the same way.
	it("registers COPILOTKIT_SIDEKICK_CHAT off by default, org-scopable", () => {
		expect(FEATURE_FLAG_REGISTRY.COPILOTKIT_SIDEKICK_CHAT.envVar).toBe(
			"FABRIC_FEATURE_COPILOTKIT_SIDEKICK_CHAT",
		);
		expect(FEATURE_FLAG_REGISTRY.COPILOTKIT_SIDEKICK_CHAT.default).toBe(
			false,
		);
		expect(ORG_SCOPABLE_FLAG_KEYS).toContain("COPILOTKIT_SIDEKICK_CHAT");
		expect(resolveFlag("COPILOTKIT_SIDEKICK_CHAT", {}, {}).enabled).toBe(
			false,
		);
		expect(
			resolveFlag("COPILOTKIT_SIDEKICK_CHAT", { org: true }, {}).enabled,
		).toBe(true);
		expect(
			resolveFlag(
				"COPILOTKIT_SIDEKICK_CHAT",
				{ org: false, global: true },
				{},
			).enabled,
		).toBe(false);
	});

	// Create Plan's refinement chat's runtime transport rolls out the same way.
	it("registers COPILOTKIT_WEAVE_REFINE_CHAT off by default, org-scopable", () => {
		expect(FEATURE_FLAG_REGISTRY.COPILOTKIT_WEAVE_REFINE_CHAT.envVar).toBe(
			"FABRIC_FEATURE_COPILOTKIT_WEAVE_REFINE_CHAT",
		);
		expect(FEATURE_FLAG_REGISTRY.COPILOTKIT_WEAVE_REFINE_CHAT.default).toBe(
			false,
		);
		expect(ORG_SCOPABLE_FLAG_KEYS).toContain(
			"COPILOTKIT_WEAVE_REFINE_CHAT",
		);
		expect(
			resolveFlag("COPILOTKIT_WEAVE_REFINE_CHAT", {}, {}).enabled,
		).toBe(false);
		expect(
			resolveFlag("COPILOTKIT_WEAVE_REFINE_CHAT", { org: true }, {})
				.enabled,
		).toBe(true);
		expect(
			resolveFlag(
				"COPILOTKIT_WEAVE_REFINE_CHAT",
				{ org: false, global: true },
				{},
			).enabled,
		).toBe(false);
	});

	// Deep Research's runtime transport rolls out the same way.
	it("registers COPILOTKIT_RESEARCH_RUNS off by default, org-scopable", () => {
		expect(FEATURE_FLAG_REGISTRY.COPILOTKIT_RESEARCH_RUNS.envVar).toBe(
			"FABRIC_FEATURE_COPILOTKIT_RESEARCH_RUNS",
		);
		expect(FEATURE_FLAG_REGISTRY.COPILOTKIT_RESEARCH_RUNS.default).toBe(
			false,
		);
		expect(ORG_SCOPABLE_FLAG_KEYS).toContain("COPILOTKIT_RESEARCH_RUNS");
		expect(resolveFlag("COPILOTKIT_RESEARCH_RUNS", {}, {}).enabled).toBe(
			false,
		);
		expect(
			resolveFlag("COPILOTKIT_RESEARCH_RUNS", { org: true }, {}).enabled,
		).toBe(true);
		expect(
			resolveFlag(
				"COPILOTKIT_RESEARCH_RUNS",
				{ org: false, global: true },
				{},
			).enabled,
		).toBe(false);
	});

	// The CUGA chat's runtime transport rolls out the same way.
	it("registers COPILOTKIT_CUGA_CHAT off by default, org-scopable", () => {
		expect(FEATURE_FLAG_REGISTRY.COPILOTKIT_CUGA_CHAT.envVar).toBe(
			"FABRIC_FEATURE_COPILOTKIT_CUGA_CHAT",
		);
		expect(FEATURE_FLAG_REGISTRY.COPILOTKIT_CUGA_CHAT.default).toBe(false);
		expect(ORG_SCOPABLE_FLAG_KEYS).toContain("COPILOTKIT_CUGA_CHAT");
		expect(resolveFlag("COPILOTKIT_CUGA_CHAT", {}, {}).enabled).toBe(false);
		expect(
			resolveFlag("COPILOTKIT_CUGA_CHAT", { org: true }, {}).enabled,
		).toBe(true);
		expect(
			resolveFlag(
				"COPILOTKIT_CUGA_CHAT",
				{ org: false, global: true },
				{},
			).enabled,
		).toBe(false);
	});

	// The Data Analyst chat's runtime transport rolls out the same way.
	it("registers COPILOTKIT_DATA_ANALYST_CHAT off by default, org-scopable", () => {
		expect(FEATURE_FLAG_REGISTRY.COPILOTKIT_DATA_ANALYST_CHAT.envVar).toBe(
			"FABRIC_FEATURE_COPILOTKIT_DATA_ANALYST_CHAT",
		);
		expect(FEATURE_FLAG_REGISTRY.COPILOTKIT_DATA_ANALYST_CHAT.default).toBe(
			false,
		);
		expect(ORG_SCOPABLE_FLAG_KEYS).toContain(
			"COPILOTKIT_DATA_ANALYST_CHAT",
		);
		expect(
			resolveFlag("COPILOTKIT_DATA_ANALYST_CHAT", {}, {}).enabled,
		).toBe(false);
		expect(
			resolveFlag("COPILOTKIT_DATA_ANALYST_CHAT", { org: true }, {})
				.enabled,
		).toBe(true);
		expect(
			resolveFlag(
				"COPILOTKIT_DATA_ANALYST_CHAT",
				{ org: false, global: true },
				{},
			).enabled,
		).toBe(false);
	});

	// The two #1694 flags are deliberately independent: the shortcuts work from
	// recency alone, so a fault on the favorite write surface must not force the
	// shortcuts off with it.
	it("keeps the two project-shortcut flags independently resolvable", () => {
		expect(
			resolveFlag("PROJECT_FAVORITES", { global: true }, {}).enabled,
		).toBe(true);
		expect(
			resolveFlag("PROJECT_SHORTCUTS", { global: undefined }, {}).enabled,
		).toBe(false);
	});
});

describe("resolveFlag", () => {
	it("prefers the override row over everything", () => {
		const env = { FABRIC_FEATURE_PERSONAL_MEETINGS: "false" };
		expect(resolveFlag("PERSONAL_MEETINGS", { global: true }, env)).toEqual(
			{
				enabled: true,
				source: "override",
			},
		);
	});

	it("honours an override of false over a truthy env var", () => {
		const env = { FABRIC_FEATURE_PERSONAL_MEETINGS: "true" };
		expect(
			resolveFlag("PERSONAL_MEETINGS", { global: false }, env),
		).toEqual({
			enabled: false,
			source: "override",
		});
	});

	it("falls back to the env var when no override exists", () => {
		const env = { FABRIC_FEATURE_PERSONAL_MEETINGS: "true" };
		expect(
			resolveFlag("PERSONAL_MEETINGS", { global: undefined }, env),
		).toEqual({
			enabled: true,
			source: "env",
		});
	});

	it("accepts the opt-in aliases the existing reader accepts", () => {
		for (const raw of ["true", "1", "on", "yes", "TRUE", " yes "]) {
			expect(
				resolveFlag(
					"PERSONAL_MEETINGS",
					{ global: undefined },
					{
						FABRIC_FEATURE_PERSONAL_MEETINGS: raw,
					},
				).enabled,
			).toBe(true);
		}
	});

	it("falls back to the registry default when neither is set", () => {
		expect(
			resolveFlag("PERSONAL_MEETINGS", { global: undefined }, {}),
		).toEqual({
			enabled: false,
			source: "default",
		});
	});
});

describe("isFeatureFlagKey", () => {
	it("accepts a registered key", () => {
		expect(isFeatureFlagKey("PERSONAL_MEETINGS")).toBe(true);
	});

	it("rejects an unregistered key", () => {
		expect(isFeatureFlagKey("PERSONAL_MEETNGS")).toBe(false);
		expect(isFeatureFlagKey("FABRIC_FEATURE_PERSONAL_MEETINGS")).toBe(
			false,
		);
	});
});

describe("MEETING_AGENDA", () => {
	it("is registered and defaults to off", () => {
		expect(isFeatureFlagKey("MEETING_AGENDA")).toBe(true);
		expect(FEATURE_FLAG_REGISTRY.MEETING_AGENDA.default).toBe(false);
		expect(FEATURE_FLAG_REGISTRY.MEETING_AGENDA.envVar).toBe(
			"FABRIC_FEATURE_MEETING_AGENDA",
		);
	});

	it("reads the flag's own env var when no override row exists", () => {
		const resolved = resolveFlag("MEETING_AGENDA", { global: undefined }, {
			FABRIC_FEATURE_MEETING_AGENDA: "true",
		} as NodeJS.ProcessEnv);
		expect(resolved).toEqual({ enabled: true, source: "env" });
	});

	it("falls back to the registry default when neither is set", () => {
		const resolved = resolveFlag(
			"MEETING_AGENDA",
			{ global: undefined },
			{} as NodeJS.ProcessEnv,
		);
		expect(resolved).toEqual({ enabled: false, source: "default" });
	});
});

describe("MEETING_ACTION_ITEM_LINKING", () => {
	it("is registered and defaults to off", () => {
		expect(isFeatureFlagKey("MEETING_ACTION_ITEM_LINKING")).toBe(true);
		expect(FEATURE_FLAG_REGISTRY.MEETING_ACTION_ITEM_LINKING.default).toBe(
			false,
		);
		expect(FEATURE_FLAG_REGISTRY.MEETING_ACTION_ITEM_LINKING.envVar).toBe(
			"FABRIC_FEATURE_MEETING_ACTION_ITEM_LINKING",
		);
	});

	it("reads the flag's own env var when no override row exists", () => {
		const resolved = resolveFlag(
			"MEETING_ACTION_ITEM_LINKING",
			{ global: undefined },
			{
				FABRIC_FEATURE_MEETING_ACTION_ITEM_LINKING: "true",
			} as NodeJS.ProcessEnv,
		);
		expect(resolved).toEqual({ enabled: true, source: "env" });
	});

	it("lets an explicit admin off-override beat a truthy env var", () => {
		const resolved = resolveFlag(
			"MEETING_ACTION_ITEM_LINKING",
			{ global: false },
			{
				FABRIC_FEATURE_MEETING_ACTION_ITEM_LINKING: "true",
			} as NodeJS.ProcessEnv,
		);
		expect(resolved).toEqual({ enabled: false, source: "override" });
	});

	it("falls back to the registry default when neither is set", () => {
		const resolved = resolveFlag(
			"MEETING_ACTION_ITEM_LINKING",
			{ global: undefined },
			{} as NodeJS.ProcessEnv,
		);
		expect(resolved).toEqual({ enabled: false, source: "default" });
	});
});

describe("PERSONAL_INSIGHTS_CACHE (#2104)", () => {
	it("is registered and defaults to off", () => {
		const flag = FEATURE_FLAG_REGISTRY.PERSONAL_INSIGHTS_CACHE;
		expect(flag).toBeDefined();
		expect(flag.default).toBe(false);
	});

	it("uses the conventional env var name", () => {
		expect(FEATURE_FLAG_REGISTRY.PERSONAL_INSIGHTS_CACHE.envVar).toBe(
			"FABRIC_FEATURE_PERSONAL_INSIGHTS_CACHE",
		);
	});

	it("is separate from PERSONAL_MEETINGS so it can be rolled back alone", () => {
		expect(FEATURE_FLAG_REGISTRY.PERSONAL_INSIGHTS_CACHE.envVar).not.toBe(
			FEATURE_FLAG_REGISTRY.PERSONAL_MEETINGS.envVar,
		);
	});
});

describe("UNIFIED_AGENT_INTERFACE", () => {
	it("is registered and defaults ON", () => {
		expect(isFeatureFlagKey("UNIFIED_AGENT_INTERFACE")).toBe(true);
		expect(FEATURE_FLAG_REGISTRY.UNIFIED_AGENT_INTERFACE.default).toBe(
			true,
		);
		expect(FEATURE_FLAG_REGISTRY.UNIFIED_AGENT_INTERFACE.envVar).toBe(
			"FABRIC_FEATURE_UNIFIED_AGENT_INTERFACE",
		);
	});

	it("serves the unified interface when nothing is configured", () => {
		const resolved = resolveFlag(
			"UNIFIED_AGENT_INTERFACE",
			{ global: undefined },
			{} as NodeJS.ProcessEnv,
		);
		expect(resolved).toEqual({ enabled: true, source: "default" });
	});

	it("rolls back from an admin override, which is the whole point of the flag", () => {
		const resolved = resolveFlag(
			"UNIFIED_AGENT_INTERFACE",
			{ global: false },
			{} as NodeJS.ProcessEnv,
		);
		expect(resolved).toEqual({ enabled: false, source: "override" });
	});

	it("rolls back from the env var, so a deploy can disable it without a database write", () => {
		// The reader only treats the opt-in aliases as true, so any other
		// value reads false — that is what lets a default-ON flag be turned
		// off through the same mechanism the opt-in flags use to turn on.
		const resolved = resolveFlag(
			"UNIFIED_AGENT_INTERFACE",
			{ global: undefined },
			{
				FABRIC_FEATURE_UNIFIED_AGENT_INTERFACE: "false",
			} as NodeJS.ProcessEnv,
		);
		expect(resolved).toEqual({ enabled: false, source: "env" });
	});

	it("lets an override of true win back over an env rollback", () => {
		const resolved = resolveFlag(
			"UNIFIED_AGENT_INTERFACE",
			{ global: true },
			{
				FABRIC_FEATURE_UNIFIED_AGENT_INTERFACE: "false",
			} as NodeJS.ProcessEnv,
		);
		expect(resolved).toEqual({ enabled: true, source: "override" });
	});
});

describe("NEWSLETTER_APPROVAL_CHAT (#2203)", () => {
	it("is registered and defaults ON", () => {
		expect(isFeatureFlagKey("NEWSLETTER_APPROVAL_CHAT")).toBe(true);
		expect(FEATURE_FLAG_REGISTRY.NEWSLETTER_APPROVAL_CHAT.default).toBe(
			true,
		);
		expect(FEATURE_FLAG_REGISTRY.NEWSLETTER_APPROVAL_CHAT.envVar).toBe(
			"FABRIC_FEATURE_NEWSLETTER_APPROVAL_CHAT",
		);
	});

	// The Bicep parameter that used to set this env var is deleted in the same
	// change, so nothing sets it in a deployed environment. This default is
	// what actually governs there — which is the whole point of the move.
	it("resolves ON when neither an override nor the env var is set", () => {
		expect(
			resolveFlag(
				"NEWSLETTER_APPROVAL_CHAT",
				{ global: undefined },
				{} as NodeJS.ProcessEnv,
			),
		).toEqual({ enabled: true, source: "default" });
	});

	it("rolls back from the env var, so a deploy can disable it with no database write", () => {
		expect(
			resolveFlag("NEWSLETTER_APPROVAL_CHAT", { global: undefined }, {
				FABRIC_FEATURE_NEWSLETTER_APPROVAL_CHAT: "false",
			} as NodeJS.ProcessEnv),
		).toEqual({ enabled: false, source: "env" });
	});

	// The admin console is the intended kill switch, so an override of false
	// must beat both a truthy env var and the ON default.
	//
	// Note this one assertion is NOT sensitive to registration: `resolveFlag`
	// returns from its override branch before it ever indexes the registry, so
	// this passed while NEWSLETTER_APPROVAL_CHAT did not exist. It is kept
	// because it states the kill-switch contract at this flag's level, not
	// because it covers the entry — the three above do that.
	it("lets an admin off-override beat a truthy env var", () => {
		expect(
			resolveFlag("NEWSLETTER_APPROVAL_CHAT", { global: false }, {
				FABRIC_FEATURE_NEWSLETTER_APPROVAL_CHAT: "true",
			} as NodeJS.ProcessEnv),
		).toEqual({ enabled: false, source: "override" });
	});
});

describe("ROLE_TAG_ENFORCEMENT", () => {
	it("is registered and defaults to false", () => {
		expect(FEATURE_FLAG_REGISTRY.ROLE_TAG_ENFORCEMENT).toBeDefined();
		expect(FEATURE_FLAG_REGISTRY.ROLE_TAG_ENFORCEMENT.default).toBe(false);
		expect(FEATURE_FLAG_REGISTRY.ROLE_TAG_ENFORCEMENT.envVar).toBe(
			"FABRIC_FEATURE_ROLE_TAG_ENFORCEMENT",
		);
	});

	it("resolves off when nothing is set, and an admin OFF beats a truthy env var", () => {
		expect(
			resolveFlag("ROLE_TAG_ENFORCEMENT", { global: undefined }, {})
				.enabled,
		).toBe(false);
		expect(
			resolveFlag(
				"ROLE_TAG_ENFORCEMENT",
				{ global: undefined },
				{
					FABRIC_FEATURE_ROLE_TAG_ENFORCEMENT: "true",
				},
			).enabled,
		).toBe(true);
		expect(
			resolveFlag(
				"ROLE_TAG_ENFORCEMENT",
				{ global: false },
				{
					FABRIC_FEATURE_ROLE_TAG_ENFORCEMENT: "true",
				},
			).enabled,
		).toBe(false);
	});
});

describe("PUBLISHING_INBOX", () => {
	it("is registered, defaults ON, and is seeded by its env var", () => {
		expect(FEATURE_FLAG_REGISTRY.PUBLISHING_INBOX).toBeDefined();
		expect(FEATURE_FLAG_REGISTRY.PUBLISHING_INBOX.default).toBe(true);
		expect(FEATURE_FLAG_REGISTRY.PUBLISHING_INBOX.envVar).toBe(
			"FABRIC_FEATURE_PUBLISHING_INBOX",
		);
	});

	// Nothing sets FABRIC_FEATURE_PUBLISHING_INBOX in any deployed
	// environment: no Bicep parameter, no workflow step, no .env template.
	// Every occurrence of the name is inert — this registry entry, these
	// tests, and the changeset that ships the flip (which is consumed and
	// deleted at release). That makes this default the thing that actually
	// governs staging and production, which is the whole point of flipping it
	// rather than setting an env var.
	it("resolves ON when neither an override nor the env var is set", () => {
		expect(
			resolveFlag("PUBLISHING_INBOX", { global: undefined }, {}),
		).toEqual({
			enabled: true,
			source: "default",
		});
	});

	it("rolls back from the env var, so a deploy can disable it with no database write", () => {
		expect(
			resolveFlag(
				"PUBLISHING_INBOX",
				{ global: undefined },
				{
					FABRIC_FEATURE_PUBLISHING_INBOX: "false",
				},
			),
		).toEqual({ enabled: false, source: "env" });
	});

	// An explicit admin OFF must beat a truthy env var — that is the whole
	// point of the override row, and the reason rollback needs no redeploy.
	//
	// This one assertion is NOT sensitive to registration: `resolveFlag`
	// returns from its override branch before it ever indexes the registry, so
	// it would pass even if the key did not exist. It is kept because it
	// states the kill-switch contract; the three above cover the entry.
	it("lets an admin off-override beat a truthy env var", () => {
		expect(
			resolveFlag(
				"PUBLISHING_INBOX",
				{ global: false },
				{
					FABRIC_FEATURE_PUBLISHING_INBOX: "true",
				},
			),
		).toEqual({ enabled: false, source: "override" });
	});
});

describe("PUBLISHING_SUITE org-scoped resolution", () => {
	it("registers PUBLISHING_SUITE with its env var, default and org marker", () => {
		expect(FEATURE_FLAG_REGISTRY.PUBLISHING_SUITE.envVar).toBe(
			"FABRIC_FEATURE_PUBLISHING_SUITE",
		);
		expect(FEATURE_FLAG_REGISTRY.PUBLISHING_SUITE.default).toBe(false);
		expect(FEATURE_FLAG_REGISTRY.PUBLISHING_SUITE.orgScopable).toBe(true);
	});

	it("prefers an org override over every level beneath it", () => {
		expect(
			resolveFlag(
				"PUBLISHING_SUITE",
				{ org: true, global: false },
				{ FABRIC_FEATURE_PUBLISHING_SUITE: "false" },
			),
		).toEqual({ enabled: true, source: "org-override" });
	});

	// The per-organization kill switch. An org-level `false` must beat a global
	// `true`, or an organization can never be excluded from a globally-enabled
	// feature — which is the whole reason the row stores a value rather than
	// being a bare membership entry.
	it("lets an org override of false beat a global override of true", () => {
		expect(
			resolveFlag("PUBLISHING_SUITE", { org: false, global: true }, {}),
		).toEqual({ enabled: false, source: "org-override" });
	});

	// `undefined` (no row) and `false` (explicitly disabled) must stay distinct
	// at the org level, exactly as they already are at the global level. A
	// resolver that collapsed them would disable the feature for every
	// organization the moment a global override was cleared.
	it("inherits when there is no org row, rather than denying", () => {
		expect(
			resolveFlag(
				"PUBLISHING_SUITE",
				{ org: undefined, global: true },
				{},
			),
		).toEqual({ enabled: true, source: "override" });
	});

	// Personal context: callers pass no org level at all. This is the whole of
	// "personal off in production" (spec DEC-1) — production sets neither the
	// env var nor a global override, so this resolves false.
	it("falls through to env then default when no org level is supplied", () => {
		expect(resolveFlag("PUBLISHING_SUITE", {}, {})).toEqual({
			enabled: false,
			source: "default",
		});
		expect(
			resolveFlag(
				"PUBLISHING_SUITE",
				{},
				{
					FABRIC_FEATURE_PUBLISHING_SUITE: "true",
				},
			),
		).toEqual({ enabled: true, source: "env" });
	});
});

describe("orgScopable is a constraint, not documentation", () => {
	it("an org override is ignored for a flag not marked orgScopable", () => {
		// Pick any registered key whose definition omits `orgScopable`. A row
		// for it can only arrive by a direct write; the resolver must not act
		// on one, or a single stray row re-skins that organization's whole UI
		// once getAllFlagsForOrganization feeds every key to the provider.
		const key = FEATURE_FLAG_KEYS.find(
			(k) =>
				!(FEATURE_FLAG_REGISTRY[k] as FeatureFlagDefinition)
					.orgScopable,
		);
		if (!key) {
			throw new Error(
				"precondition failed: every registry entry is orgScopable, so this test proves nothing",
			);
		}

		const withOrgRow = resolveFlag(key, { org: true, global: false }, {});
		const withoutOrgRow = resolveFlag(key, { global: false }, {});

		expect(withOrgRow).toEqual(withoutOrgRow);
		expect(withOrgRow.source).not.toBe("org-override");
	});

	it("an org override still wins for a flag that IS orgScopable", () => {
		expect(FEATURE_FLAG_REGISTRY.PUBLISHING_SUITE.orgScopable).toBe(true);
		expect(
			resolveFlag("PUBLISHING_SUITE", { org: true, global: false }, {}),
		).toEqual({ enabled: true, source: "org-override" });
	});
});

describe("SIMPLIFIED_PROJECT_CREATION", () => {
	it("registers the flag with its env var, default and org marker", () => {
		expect(FEATURE_FLAG_REGISTRY.SIMPLIFIED_PROJECT_CREATION.envVar).toBe(
			"FABRIC_FEATURE_SIMPLIFIED_PROJECT_CREATION",
		);
		expect(FEATURE_FLAG_REGISTRY.SIMPLIFIED_PROJECT_CREATION.default).toBe(
			false,
		);
		expect(
			FEATURE_FLAG_REGISTRY.SIMPLIFIED_PROJECT_CREATION.orgScopable,
		).toBe(true);
	});

	// The rollback direction is the one that has to be reliable: with no
	// override and no env var the five-step wizard is what serves, so a
	// deployment that has never heard of this flag is unaffected by it.
	it("falls back to the wizard when nothing is configured", () => {
		expect(resolveFlag("SIMPLIFIED_PROJECT_CREATION", {}, {})).toEqual({
			enabled: false,
			source: "default",
		});
	});

	// The whole point of registering it: an operator turns the simplified form
	// off from the admin console and the wizard is back on the next page load,
	// without a redeploy — even where the env var says otherwise.
	it("lets a global override of false beat an enabling env var", () => {
		expect(
			resolveFlag(
				"SIMPLIFIED_PROJECT_CREATION",
				{ global: false },
				{ FABRIC_FEATURE_SIMPLIFIED_PROJECT_CREATION: "true" },
			),
		).toEqual({ enabled: false, source: "override" });
	});

	// Piloting one organization is the reason this flag is orgScopable: 4A's
	// PROJECT_READINESS is not, so there was no pilot tenant for either before.
	it("lets one organization be piloted ahead of the deployment", () => {
		expect(
			resolveFlag("SIMPLIFIED_PROJECT_CREATION", { org: true }, {}),
		).toEqual({ enabled: true, source: "org-override" });
	});
});

describe("CLI_CONNECTION_NUDGE (#2457)", () => {
	// The default is the assertion that matters, not just the env var name: this
	// gate decides whether the prompt interrupts anyone and whether a ninth row
	// joins the readiness checklist. A default of `true` would do both on deploy,
	// to every organization at once, which is the opposite of a staged rollout.
	it("is registered off by default, on its own env var, and org-scopable", () => {
		expect(isFeatureFlagKey("CLI_CONNECTION_NUDGE")).toBe(true);
		expect(FEATURE_FLAG_REGISTRY.CLI_CONNECTION_NUDGE.default).toBe(false);
		expect(FEATURE_FLAG_REGISTRY.CLI_CONNECTION_NUDGE.envVar).toBe(
			"FABRIC_FEATURE_CLI_CONNECTION_NUDGE",
		);
		expect(FEATURE_FLAG_REGISTRY.CLI_CONNECTION_NUDGE.orgScopable).toBe(
			true,
		);
	});

	// A deployment that has never heard of this flag must get neither surface:
	// merging it changes no project's readiness row, count or level.
	it("resolves off when neither an override nor the env var is set", () => {
		expect(resolveFlag("CLI_CONNECTION_NUDGE", {}, {})).toEqual({
			enabled: false,
			source: "default",
		});
	});

	// The env var name is load-bearing, and sharing one is a known failure mode
	// in this registry: LIVING_DOCS_REFRESH would have launched on deploy had it
	// inherited the sweep kill switch's name, which is true in every environment.
	// A collision here would hand this gate whatever the other feature's rollout
	// state happens to be, with no visible cause.
	it("does not share its env var with any other entry", () => {
		const mine = FEATURE_FLAG_REGISTRY.CLI_CONNECTION_NUDGE.envVar;
		const others = FEATURE_FLAG_KEYS.filter(
			(key) => key !== "CLI_CONNECTION_NUDGE",
		).map(
			(key) =>
				(FEATURE_FLAG_REGISTRY[key] as FeatureFlagDefinition).envVar,
		);

		expect(others).not.toContain(mine);
	});

	// The whole reason it is orgScopable: the rollout is one organization at a
	// time, and the resolver ignores an org row for a flag that does not declare
	// it — so without the marker the pilot would silently resolve to the default.
	it("lets one organization be enabled ahead of the deployment", () => {
		expect(resolveFlag("CLI_CONNECTION_NUDGE", { org: true }, {})).toEqual({
			enabled: true,
			source: "org-override",
		});
	});

	// The other direction of the same lever: an organization that has said it
	// does not want the prompt must stay excluded once the gate goes
	// deployment-wide, or the rollout can only ever move forwards.
	it("lets an org override of false beat a global override of true", () => {
		expect(
			resolveFlag(
				"CLI_CONNECTION_NUDGE",
				{ org: false, global: true },
				{},
			),
		).toEqual({ enabled: false, source: "org-override" });
	});
});

describe("AI_ANSWER_RECOMMENDATIONS (#2300)", () => {
	// Default OFF is load-bearing: ON spends a model call per batch of newly
	// extracted questions in every organization it reaches, so merging this
	// entry must enable nothing anywhere. Organizations that had the old SQL
	// column set keep the feature through a per-organization row written by
	// the carry-over migration, not through this default.
	it("is registered off by default, on its own env var, and org-scopable", () => {
		expect(isFeatureFlagKey("AI_ANSWER_RECOMMENDATIONS")).toBe(true);
		expect(FEATURE_FLAG_REGISTRY.AI_ANSWER_RECOMMENDATIONS.default).toBe(
			false,
		);
		expect(FEATURE_FLAG_REGISTRY.AI_ANSWER_RECOMMENDATIONS.envVar).toBe(
			"FABRIC_FEATURE_AI_ANSWER_RECOMMENDATIONS",
		);
		expect(
			FEATURE_FLAG_REGISTRY.AI_ANSWER_RECOMMENDATIONS.orgScopable,
		).toBe(true);
	});

	// Two API tests take `ORG_SCOPABLE_FLAG_KEYS[0]` as their fixture flag, so
	// a new org-scopable entry is appended and PUBLISHING_SUITE stays first.
	// Stated as relative order rather than as the tail, so that appending the
	// next org-scopable entry does not make this block fail for its neighbour.
	it("is appended after every org-scopable flag that preceded it", () => {
		expect(ORG_SCOPABLE_FLAG_KEYS[0]).toBe("PUBLISHING_SUITE");
		expect(
			ORG_SCOPABLE_FLAG_KEYS.indexOf("AI_ANSWER_RECOMMENDATIONS"),
		).toBeGreaterThan(
			ORG_SCOPABLE_FLAG_KEYS.indexOf("CLI_CONNECTION_NUDGE"),
		);
	});

	it("resolves off when neither an override nor the env var is set", () => {
		expect(resolveFlag("AI_ANSWER_RECOMMENDATIONS", {}, {})).toEqual({
			enabled: false,
			source: "default",
		});
	});

	// Proves the entry names its own env var: `resolveFlag` reads the env
	// level through the definition, unlike an override, which it honours for
	// any key.
	it("is seeded by its env var when no override row exists", () => {
		expect(
			resolveFlag(
				"AI_ANSWER_RECOMMENDATIONS",
				{},
				{ FABRIC_FEATURE_AI_ANSWER_RECOMMENDATIONS: "true" },
			),
		).toEqual({ enabled: true, source: "env" });
	});

	// The carried-over organizations: a per-organization row keeps each one
	// enabled while the instance-wide value stays off. Only an org-scopable
	// definition makes the resolver honour this level.
	it("lets one organization be enabled while the deployment stays off", () => {
		expect(
			resolveFlag("AI_ANSWER_RECOMMENDATIONS", { org: true }, {}),
		).toEqual({ enabled: true, source: "org-override" });
	});

	it("lets an org override of false beat a global override of true", () => {
		expect(
			resolveFlag(
				"AI_ANSWER_RECOMMENDATIONS",
				{ org: false, global: true },
				{},
			),
		).toEqual({ enabled: false, source: "org-override" });
	});

	// A shared env var would hand this spend switch whatever another feature's
	// rollout state happens to be.
	it("does not share its env var with any other entry", () => {
		const mine = FEATURE_FLAG_REGISTRY.AI_ANSWER_RECOMMENDATIONS.envVar;
		const others = FEATURE_FLAG_KEYS.filter(
			(key) => key !== "AI_ANSWER_RECOMMENDATIONS",
		).map(
			(key) =>
				(FEATURE_FLAG_REGISTRY[key] as FeatureFlagDefinition).envVar,
		);

		expect(others).not.toContain(mine);
	});
});

describe("CAPABILITY_GATING (#1930)", () => {
	// Default OFF is the whole safety property of merging this entry: ON makes
	// every gated surface start resolving gates and every gated mutation start
	// asserting, so a deployment that has never heard of this flag must see the
	// surfaces behave exactly as they did before.
	it("is registered off by default, on its own env var, and org-scopable", () => {
		expect(isFeatureFlagKey("CAPABILITY_GATING")).toBe(true);
		expect(FEATURE_FLAG_REGISTRY.CAPABILITY_GATING.default).toBe(false);
		expect(FEATURE_FLAG_REGISTRY.CAPABILITY_GATING.envVar).toBe(
			"FABRIC_FEATURE_CAPABILITY_GATING",
		);
		expect(FEATURE_FLAG_REGISTRY.CAPABILITY_GATING.orgScopable).toBe(true);
	});

	// Stated as relative order rather than as the tail, for the reason the
	// #2300 block above records: #2340's TODO_LIST has since been appended
	// after this entry, so a block pinning the tail by name would fail for
	// its neighbour rather than for itself.
	it("is appended after every org-scopable flag that preceded it", () => {
		expect(ORG_SCOPABLE_FLAG_KEYS[0]).toBe("PUBLISHING_SUITE");
		expect(
			ORG_SCOPABLE_FLAG_KEYS.indexOf("CAPABILITY_GATING"),
		).toBeGreaterThan(
			ORG_SCOPABLE_FLAG_KEYS.indexOf("AI_ANSWER_RECOMMENDATIONS"),
		);
	});
});

describe("TODO_LIST (#2340)", () => {
	// Default OFF is what makes this a rollout gate rather than a kill switch:
	// off means the page, its reads and writes, and the owner matcher are all
	// absent, so a deployment that has never heard of this entry behaves
	// exactly as it did before the entry existed.
	it("is registered off by default, on its own env var, and org-scopable", () => {
		expect(isFeatureFlagKey("TODO_LIST")).toBe(true);
		expect(FEATURE_FLAG_REGISTRY.TODO_LIST.default).toBe(false);
		expect(FEATURE_FLAG_REGISTRY.TODO_LIST.envVar).toBe(
			"FABRIC_FEATURE_TODO_LIST",
		);
		expect(FEATURE_FLAG_REGISTRY.TODO_LIST.orgScopable).toBe(true);
	});

	// Stated as relative order rather than as the tail, for the reason the
	// #1930 block above records: #2628's LINEAR_INTEGRATION has since been
	// appended after this entry, so a block pinning the tail by name would fail
	// for its neighbour rather than for itself.
	it("is appended after every org-scopable flag that preceded it", () => {
		expect(ORG_SCOPABLE_FLAG_KEYS[0]).toBe("PUBLISHING_SUITE");
		expect(ORG_SCOPABLE_FLAG_KEYS.indexOf("TODO_LIST")).toBeGreaterThan(
			ORG_SCOPABLE_FLAG_KEYS.indexOf("AI_RECOMMENDED_LIFECYCLE"),
		);
	});
});

describe("LINEAR_INTEGRATION (#2628)", () => {
	it("is registered off by default, on its own env var, and org-scopable", () => {
		expect(isFeatureFlagKey("LINEAR_INTEGRATION")).toBe(true);
		expect(FEATURE_FLAG_REGISTRY.LINEAR_INTEGRATION.default).toBe(false);
		expect(FEATURE_FLAG_REGISTRY.LINEAR_INTEGRATION.envVar).toBe(
			"FABRIC_FEATURE_LINEAR_INTEGRATION",
		);
		expect(FEATURE_FLAG_REGISTRY.LINEAR_INTEGRATION.orgScopable).toBe(true);
	});

	// Stated as relative order rather than as the tail, for the reason the
	// #1930 block above records: #2589's GLOSSY_EDITION has since been
	// appended after this entry, so a block pinning the tail by name would
	// fail for its neighbour rather than for itself.
	it("is appended after every org-scopable flag that preceded it", () => {
		expect(ORG_SCOPABLE_FLAG_KEYS[0]).toBe("PUBLISHING_SUITE");
		expect(
			ORG_SCOPABLE_FLAG_KEYS.indexOf("LINEAR_INTEGRATION"),
		).toBeGreaterThan(ORG_SCOPABLE_FLAG_KEYS.indexOf("TODO_LIST"));
	});
});

describe("GLOSSY_EDITION (#2589)", () => {
	// Default OFF, and there is no companion kill switch (KTD20): a build
	// writes only Glossy-owned rows and never the document or retrieval, and
	// the prepare step re-reads this gate before every build, so this one
	// entry is the whole rollback lever.
	it("is registered off by default, on its own env var, and org-scopable", () => {
		expect(isFeatureFlagKey("GLOSSY_EDITION")).toBe(true);
		expect(FEATURE_FLAG_REGISTRY.GLOSSY_EDITION.default).toBe(false);
		expect(FEATURE_FLAG_REGISTRY.GLOSSY_EDITION.envVar).toBe(
			"FABRIC_FEATURE_GLOSSY_EDITION",
		);
		expect(FEATURE_FLAG_REGISTRY.GLOSSY_EDITION.orgScopable).toBe(true);
	});

	// PUBLISHING_SUITE stays the head that two API tests use as their fixture.
	it("is appended after the org-scopable flags that preceded it", () => {
		expect(ORG_SCOPABLE_FLAG_KEYS[0]).toBe("PUBLISHING_SUITE");
		expect(
			ORG_SCOPABLE_FLAG_KEYS.indexOf("GLOSSY_EDITION"),
		).toBeGreaterThan(ORG_SCOPABLE_FLAG_KEYS.indexOf("LINEAR_INTEGRATION"));
	});

	it("resolves off when neither an override nor the env var is set", () => {
		expect(resolveFlag("GLOSSY_EDITION", {}, {})).toEqual({
			enabled: false,
			source: "default",
		});
	});

	// An org override of true beats a global false, per the resolver's
	// documented precedence — this is how one organization is enabled ahead
	// of the rest.
	it("lets an org override of true beat a global override of false", () => {
		expect(
			resolveFlag("GLOSSY_EDITION", { org: true, global: false }, {}),
		).toEqual({ enabled: true, source: "org-override" });
	});

	it("is seeded by its env var when no override row exists", () => {
		expect(
			resolveFlag(
				"GLOSSY_EDITION",
				{},
				{ FABRIC_FEATURE_GLOSSY_EDITION: "true" },
			),
		).toEqual({ enabled: true, source: "env" });
	});
});

describe("PARLUME_MEETINGS", () => {
	it("is a default-off organization-scopable flag", () => {
		expect(FEATURE_FLAG_REGISTRY.PARLUME_MEETINGS).toMatchObject({
			envVar: "FABRIC_FEATURE_PARLUME_MEETINGS",
			default: false,
			orgScopable: true,
		});
		expect(ORG_SCOPABLE_FLAG_KEYS[0]).toBe("PUBLISHING_SUITE");
		expect(
			ORG_SCOPABLE_FLAG_KEYS.indexOf("PARLUME_MEETINGS"),
		).toBeGreaterThan(ORG_SCOPABLE_FLAG_KEYS.indexOf("GLOSSY_EDITION"));
	});

	it("accepts an instance-wide override while preserving organization precedence", () => {
		expect(resolveFlag("PARLUME_MEETINGS", {}, {})).toEqual({
			enabled: false,
			source: "default",
		});
		expect(resolveFlag("PARLUME_MEETINGS", { global: true }, {})).toEqual({
			enabled: true,
			source: "override",
		});
		expect(
			resolveFlag("PARLUME_MEETINGS", { global: true, org: false }, {}),
		).toEqual({ enabled: false, source: "org-override" });
	});
});

describe("COMPANY_CONTEXT (#2719)", () => {
	// Default OFF and per organization: one gate for the company context
	// page, retrieval and the empty-context notice, rolled out through the
	// per-organization override so the web tier and the worker agree.
	it("is registered off by default, on its own env var, and org-scopable", () => {
		expect(isFeatureFlagKey("COMPANY_CONTEXT")).toBe(true);
		expect(FEATURE_FLAG_REGISTRY.COMPANY_CONTEXT).toMatchObject({
			envVar: "FABRIC_FEATURE_COMPANY_CONTEXT",
			default: false,
			orgScopable: true,
		});
	});

	it("is appended after every org-scopable flag that preceded it", () => {
		expect(ORG_SCOPABLE_FLAG_KEYS[0]).toBe("PUBLISHING_SUITE");
		expect(
			ORG_SCOPABLE_FLAG_KEYS.indexOf("COMPANY_CONTEXT"),
		).toBeGreaterThan(ORG_SCOPABLE_FLAG_KEYS.indexOf("PARLUME_MEETINGS"));
	});

	it("resolves off when neither an override nor the env var is set", () => {
		expect(resolveFlag("COMPANY_CONTEXT", {}, {})).toEqual({
			enabled: false,
			source: "default",
		});
	});

	it("lets one organization be enabled while the deployment stays off", () => {
		expect(
			resolveFlag("COMPANY_CONTEXT", { org: true, global: false }, {}),
		).toEqual({ enabled: true, source: "org-override" });
	});

	it("lets an org override of false beat a truthy env var", () => {
		expect(
			resolveFlag(
				"COMPANY_CONTEXT",
				{ org: false },
				{ FABRIC_FEATURE_COMPANY_CONTEXT: "true" },
			),
		).toEqual({ enabled: false, source: "org-override" });
	});

	it("does not share its env var with any other entry", () => {
		const owners = Object.entries(FEATURE_FLAG_REGISTRY).filter(
			([, definition]) =>
				definition.envVar === "FABRIC_FEATURE_COMPANY_CONTEXT",
		);
		expect(owners.map(([key]) => key)).toEqual(["COMPANY_CONTEXT"]);
	});
});

describe("CHATGPT_PLAN (#2939)", () => {
	// Default OFF: on, a connected member's interactive calls leave the
	// organization's provider for their own plan, so merging this entry must
	// route nothing anywhere.
	it("is registered off by default, on its own env var, and org-scopable", () => {
		expect(isFeatureFlagKey("CHATGPT_PLAN")).toBe(true);
		expect(FEATURE_FLAG_REGISTRY.CHATGPT_PLAN).toMatchObject({
			envVar: "FABRIC_FEATURE_CHATGPT_PLAN",
			default: false,
			orgScopable: true,
		});
	});

	it("is appended after every org-scopable flag that preceded it", () => {
		expect(ORG_SCOPABLE_FLAG_KEYS[0]).toBe("PUBLISHING_SUITE");
		expect(ORG_SCOPABLE_FLAG_KEYS.indexOf("CHATGPT_PLAN")).toBeGreaterThan(
			ORG_SCOPABLE_FLAG_KEYS.indexOf("COMPANY_CONTEXT"),
		);
	});

	it("resolves off when neither an override nor the env var is set", () => {
		expect(resolveFlag("CHATGPT_PLAN", {}, {})).toEqual({
			enabled: false,
			source: "default",
		});
	});

	it("lets one organization be enabled while the deployment stays off", () => {
		expect(
			resolveFlag("CHATGPT_PLAN", { org: true, global: false }, {}),
		).toEqual({ enabled: true, source: "org-override" });
	});

	it("does not share its env var with any other entry", () => {
		const owners = Object.entries(FEATURE_FLAG_REGISTRY).filter(
			([, definition]) =>
				definition.envVar === "FABRIC_FEATURE_CHATGPT_PLAN",
		);
		expect(owners.map(([key]) => key)).toEqual(["CHATGPT_PLAN"]);
	});
});

describe("CHATGPT_PLAN_POOLING (#2770)", () => {
	// Folded into CHATGPT_PLAN: sharing without plans meant nothing, and the
	// second switch only added a combination to test. Stored override rows
	// for the old key are ignored on read.
	it("is no longer a flag", () => {
		expect(isFeatureFlagKey("CHATGPT_PLAN_POOLING")).toBe(false);
	});
});

describe("PROPOSAL_ARTIFACT (#2801)", () => {
	// Default OFF and per organization: off, Proposals keep today's Draft and
	// Glossy flow, so merging this entry must change nothing for anyone.
	it("is registered off by default, on its own env var, and org-scopable", () => {
		expect(isFeatureFlagKey("PROPOSAL_ARTIFACT")).toBe(true);
		expect(FEATURE_FLAG_REGISTRY.PROPOSAL_ARTIFACT).toMatchObject({
			envVar: "FABRIC_FEATURE_PROPOSAL_ARTIFACT",
			default: false,
			orgScopable: true,
		});
	});

	// The per-organization admin panel renders exactly this list, so being in
	// it is what makes the gate switchable for one organization.
	it("is listed among the org-scopable flags, after every one that preceded it", () => {
		expect(ORG_SCOPABLE_FLAG_KEYS).toContain("PROPOSAL_ARTIFACT");
		expect(ORG_SCOPABLE_FLAG_KEYS[0]).toBe("PUBLISHING_SUITE");
		expect(
			ORG_SCOPABLE_FLAG_KEYS.indexOf("PROPOSAL_ARTIFACT"),
		).toBeGreaterThan(ORG_SCOPABLE_FLAG_KEYS.indexOf("CHATGPT_PLAN"));
	});

	it("resolves off when neither an override nor the env var is set", () => {
		expect(resolveFlag("PROPOSAL_ARTIFACT", {}, {})).toEqual({
			enabled: false,
			source: "default",
		});
	});

	it("lets one organization be enabled while the deployment stays off", () => {
		expect(
			resolveFlag("PROPOSAL_ARTIFACT", { org: true, global: false }, {}),
		).toEqual({ enabled: true, source: "org-override" });
	});

	it("lets an org override of false beat a global override of true", () => {
		expect(
			resolveFlag("PROPOSAL_ARTIFACT", { org: false, global: true }, {}),
		).toEqual({ enabled: false, source: "org-override" });
	});

	it("lets a global override beat the env var", () => {
		expect(
			resolveFlag(
				"PROPOSAL_ARTIFACT",
				{ global: false },
				{ FABRIC_FEATURE_PROPOSAL_ARTIFACT: "true" },
			),
		).toEqual({ enabled: false, source: "override" });
	});

	it("is seeded by its env var when no override row exists", () => {
		expect(
			resolveFlag(
				"PROPOSAL_ARTIFACT",
				{},
				{ FABRIC_FEATURE_PROPOSAL_ARTIFACT: "true" },
			),
		).toEqual({ enabled: true, source: "env" });
	});

	it("does not share its env var with any other entry", () => {
		const owners = Object.entries(FEATURE_FLAG_REGISTRY).filter(
			([, definition]) =>
				definition.envVar === "FABRIC_FEATURE_PROPOSAL_ARTIFACT",
		);
		expect(owners.map(([key]) => key)).toEqual(["PROPOSAL_ARTIFACT"]);
	});
});

describe("DOCUMENT_ROOM_CONVERGENCE (#2946)", () => {
	// Default ON: it is a rollback lever for stale-room convergence and
	// guarded room saves, not a phased rollout, so merging this entry turns
	// them on everywhere and the switch exists to take them off without a
	// redeploy.
	it("is registered ON by default, on its own env var, and org-scopable", () => {
		expect(isFeatureFlagKey("DOCUMENT_ROOM_CONVERGENCE")).toBe(true);
		expect(FEATURE_FLAG_REGISTRY.DOCUMENT_ROOM_CONVERGENCE).toMatchObject({
			envVar: "FABRIC_FEATURE_DOCUMENT_ROOM_CONVERGENCE",
			default: true,
			orgScopable: true,
		});
	});

	it("is listed among the org-scopable flags, after every one that preceded it", () => {
		expect(ORG_SCOPABLE_FLAG_KEYS[0]).toBe("PUBLISHING_SUITE");
		expect(
			ORG_SCOPABLE_FLAG_KEYS.indexOf("DOCUMENT_ROOM_CONVERGENCE"),
		).toBeGreaterThan(ORG_SCOPABLE_FLAG_KEYS.indexOf("PROPOSAL_ARTIFACT"));
	});

	it("resolves ON when neither an override nor the env var is set", () => {
		expect(resolveFlag("DOCUMENT_ROOM_CONVERGENCE", {}, {})).toEqual({
			enabled: true,
			source: "default",
		});
	});

	it("rolls back from the env var, so a deploy can disable it with no database write", () => {
		expect(
			resolveFlag(
				"DOCUMENT_ROOM_CONVERGENCE",
				{},
				{ FABRIC_FEATURE_DOCUMENT_ROOM_CONVERGENCE: "false" },
			),
		).toEqual({ enabled: false, source: "env" });
	});

	it("lets an admin off-override beat a truthy env var", () => {
		expect(
			resolveFlag(
				"DOCUMENT_ROOM_CONVERGENCE",
				{ global: false },
				{ FABRIC_FEATURE_DOCUMENT_ROOM_CONVERGENCE: "true" },
			),
		).toEqual({ enabled: false, source: "override" });
	});

	it("lets one organization be switched off while the deployment stays on", () => {
		expect(
			resolveFlag(
				"DOCUMENT_ROOM_CONVERGENCE",
				{ org: false, global: true },
				{},
			),
		).toEqual({ enabled: false, source: "org-override" });
	});

	it("does not share its env var with any other entry", () => {
		const owners = Object.entries(FEATURE_FLAG_REGISTRY).filter(
			([, definition]) =>
				definition.envVar ===
				"FABRIC_FEATURE_DOCUMENT_ROOM_CONVERGENCE",
		);
		expect(owners.map(([key]) => key)).toEqual([
			"DOCUMENT_ROOM_CONVERGENCE",
		]);
	});
});

describe("Decision Replay override-only resolution", () => {
	it("registers an organization-scopable flag without an environment fallback", () => {
		expect(FEATURE_FLAG_REGISTRY.DECISION_REPLAY).toMatchObject({
			envVar: null,
			default: false,
			orgScopable: true,
		});
		expect(ORG_SCOPABLE_FLAG_KEYS).toContain("DECISION_REPLAY");
	});
	it.each(
		[true, false, undefined].flatMap((org) =>
			[true, false, undefined].map((global) => ({ org, global })),
		),
	)(
		"resolves org=$org global=$global using only overrides",
		({ org, global }) => {
			expect(
				resolveFlag(
					"DECISION_REPLAY",
					{ org, global },
					{ FABRIC_FEATURE_DECISION_REPLAY: "true", null: "true" },
				).enabled,
			).toBe(org ?? global ?? false);
		},
	);
});

describe("CLOUD_DRIVE_FOLDERS (#2808)", () => {
	// Default OFF and per organization: one gate for the document folder UI,
	// procedures and sync, enabled for an organization once the worker that
	// runs the sync is live.
	it("is registered off by default, on its own env var, and org-scopable", () => {
		expect(isFeatureFlagKey("CLOUD_DRIVE_FOLDERS")).toBe(true);
		expect(FEATURE_FLAG_REGISTRY.CLOUD_DRIVE_FOLDERS).toMatchObject({
			envVar: "FABRIC_FEATURE_CLOUD_DRIVE_FOLDERS",
			default: false,
			orgScopable: true,
		});
		expect(ORG_SCOPABLE_FLAG_KEYS).toContain("CLOUD_DRIVE_FOLDERS");
	});

	it("carries the worker-first rollout rule in its note", () => {
		expect(FEATURE_FLAG_REGISTRY.CLOUD_DRIVE_FOLDERS.note).toContain(
			"Enable an organization only after the Temporal worker that registers documentFolderSyncWorkflow is live.",
		);
	});

	it("lets one organization be enabled while the deployment stays off", () => {
		expect(resolveFlag("CLOUD_DRIVE_FOLDERS", {}, {})).toEqual({
			enabled: false,
			source: "default",
		});
		expect(
			resolveFlag(
				"CLOUD_DRIVE_FOLDERS",
				{ org: true, global: false },
				{},
			),
		).toEqual({ enabled: true, source: "org-override" });
	});
});

describe("FABRIC_SELF_KNOWLEDGE", () => {
	// Default ON: a rollback lever for the product hint, the intake rule and
	// the Orchestrator's pre-registered docs search, not a phased rollout.
	it("is registered ON by default, on its own env var, and org-scopable", () => {
		expect(isFeatureFlagKey("FABRIC_SELF_KNOWLEDGE")).toBe(true);
		expect(FEATURE_FLAG_REGISTRY.FABRIC_SELF_KNOWLEDGE).toMatchObject({
			label: "Fabric self-knowledge",
			envVar: "FABRIC_FEATURE_FABRIC_SELF_KNOWLEDGE",
			default: true,
			orgScopable: true,
		});
		expect(ORG_SCOPABLE_FLAG_KEYS).toContain("FABRIC_SELF_KNOWLEDGE");
	});

	it("says what off restores and where it is resolved", () => {
		const { note } = FEATURE_FLAG_REGISTRY.FABRIC_SELF_KNOWLEDGE;
		expect(note).toContain(
			"Off restores the prior behavior at every entry point",
		);
		expect(note).toContain(
			"Resolved in activities and in the gateway's fabric_search_docs handler, never in workflow code",
		);
		expect(note).toContain("It also gates the source code index");
		expect(note).toContain(
			"It also gates fabric_search_docs's docs scope and routing",
		);
		expect(note).not.toContain("It does not gate");
	});

	it("resolves ON by default and lets one organization be switched off", () => {
		expect(resolveFlag("FABRIC_SELF_KNOWLEDGE", {}, {})).toEqual({
			enabled: true,
			source: "default",
		});
		expect(
			resolveFlag(
				"FABRIC_SELF_KNOWLEDGE",
				{ org: false, global: true },
				{},
			),
		).toEqual({ enabled: false, source: "org-override" });
	});

	it("does not share its env var with any other entry", () => {
		const owners = Object.entries(FEATURE_FLAG_REGISTRY).filter(
			([, definition]) =>
				definition.envVar === "FABRIC_FEATURE_FABRIC_SELF_KNOWLEDGE",
		);
		expect(owners.map(([key]) => key)).toEqual(["FABRIC_SELF_KNOWLEDGE"]);
	});
});

describe("CROSS_PROJECT_AI_CONTEXT (#2405)", () => {
	it("defaults off and can enable one organization without a deployment setting", () => {
		const key = "CROSS_PROJECT_AI_CONTEXT";
		expect(FEATURE_FLAG_REGISTRY[key]).toMatchObject({
			default: false,
			envVar: null,
			orgScopable: true,
		});
		expect(ORG_SCOPABLE_FLAG_KEYS).toContain(key);
		const env = { FEATURE_CROSS_PROJECT_AI_CONTEXT: "true" };
		expect(resolveFlag(key, { global: false, org: true }, env)).toEqual({
			enabled: true,
			source: "org-override",
		});
		expect(resolveFlag(key, {}, env)).toEqual({
			enabled: false,
			source: "default",
		});
	});
});
