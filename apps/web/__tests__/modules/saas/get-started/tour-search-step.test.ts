import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	ONBOARDING_ANCHORS,
	ONBOARDING_REQUIRED_AREAS,
	ONBOARDING_STEPS,
	resolveTourSteps,
} from "../../../../modules/saas/get-started/lib/tour-steps";

/**
 * The guided tour introduces global search in a step of its own, separate
 * from Genie's (Fizzy #3740). Search matches names and document text; Genie
 * answers questions. Folding the two into one slide is what this file guards
 * against.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../../../..");
const read = (rel: string) => readFileSync(path.resolve(repoRoot, rel), "utf8");

const messages = JSON.parse(
	read("packages/i18n/translations/en.json"),
) as Record<string, unknown>;

function stringAt(dotted: string): string {
	const value = dotted
		.split(".")
		.reduce<unknown>(
			(acc, key) =>
				acc && typeof acc === "object"
					? (acc as Record<string, unknown>)[key]
					: undefined,
			messages,
		);
	if (typeof value !== "string") {
		throw new Error(
			`expected a string at "${dotted}", got ${typeof value}`,
		);
	}
	return value;
}

const stepById = (id: string) => {
	const step = ONBOARDING_STEPS.find((s) => s.id === id);
	if (!step) {
		throw new Error(`no tour step "${id}"`);
	}
	return step;
};

describe("guided tour — the search step", () => {
	it("spotlights the global search trigger", () => {
		expect(ONBOARDING_ANCHORS.navGlobalSearch).toBe("nav-global-search");
		expect(stepById("search").target).toEqual({
			kind: "anchor",
			anchorId: "nav-global-search",
			side: "bottom",
		});
	});

	it("does not fall back to the mobile menu: on small screens the trigger is in the top bar", () => {
		const { target } = stepById("search");

		expect(target.kind === "anchor" && target.inMobileNav).toBeFalsy();
	});

	it("sits right before the Genie step, which it does not replace", () => {
		const ids = ONBOARDING_STEPS.map((s) => s.id);

		expect(ids.indexOf("search")).toBe(ids.indexOf("assistant") - 1);
		expect(ids.indexOf("search")).toBeGreaterThan(ids.indexOf("aiKey"));
	});

	it("is a different slide from Genie's: its own area, anchor and copy", () => {
		const search = stepById("search");
		const genie = stepById("assistant");

		expect(search.area).not.toBe(genie.area);
		expect(search.target).not.toEqual(genie.target);
		expect(stringAt("onboarding.tour.steps.search.title")).not.toBe(
			stringAt("onboarding.tour.steps.assistant.title"),
		);
		expect(ONBOARDING_REQUIRED_AREAS).toContain("search");
	});

	it("names both keyboard shortcuts, as the Get Started guide does", () => {
		const body = stringAt("onboarding.tour.steps.search.body");

		expect(body).toContain("Command+K");
		expect(body).toContain("Ctrl+K");
	});

	it("reads its copy from the catalogue, with nothing inline to shadow it", () => {
		const step = stepById("search");

		expect(step.title).toBeUndefined();
		expect(step.body).toBeUndefined();
	});

	it("stays in the tour for a viewer with no project and every tab hidden", () => {
		const steps = resolveTourSteps({
			hasProject: false,
			isTabVisible: () => false,
		});

		expect(steps.map((s) => s.id)).toContain("search");
	});

	it("lands on a trigger that forwards the anchor to the DOM", () => {
		// `drift.test.ts` only proves NavBar mentions the anchor; the trigger
		// has to put it on the button for the spotlight to find anything.
		const trigger = read(
			"apps/web/modules/saas/shared/components/global-search/GlobalSearch.tsx",
		);

		expect(trigger).toContain("data-onboarding-target={onboardingTarget}");
	});

	it("is anchored on every search trigger: sidebar, top bar, and pages without navigation", () => {
		// `drift.test.ts` passes while NavBar mentions the anchor once, so the
		// desktop trigger could lose it unnoticed behind the mobile one.
		const anchored = 'onboardingTarget="nav-global-search"';
		const navBar = read(
			"apps/web/modules/saas/shared/components/NavBar.tsx",
		);
		const appWrapper = read(
			"apps/web/modules/saas/shared/components/AppWrapper.tsx",
		);

		expect(navBar.split(anchored)).toHaveLength(3);
		expect(appWrapper).toContain(anchored);
	});
});
