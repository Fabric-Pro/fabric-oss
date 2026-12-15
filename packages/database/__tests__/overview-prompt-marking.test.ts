/**
 * `markPlannedOverviewFieldsForPrompt` (Fizzy #2188): accepted To Be Overview
 * entries reach prompts marked as planned only when PROJECT_OVERVIEW_REFRESH
 * is on for the organization that owns the project. With the flag off, items
 * are never read and the input comes back as the same object.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const isFeatureEnabledOrDefault = vi.fn();
const isFeatureEnabled = vi.fn();
const projectFindUnique = vi.fn();
const itemFindMany = vi.fn();
const loggerWarn = vi.fn();

vi.mock("@repo/logs", () => ({
	logger: {
		warn: (...args: unknown[]) => loggerWarn(...args),
		error: vi.fn(),
		info: vi.fn(),
		debug: vi.fn(),
	},
}));

vi.mock("../prisma/queries/feature-flags", () => ({
	isFeatureEnabledOrDefault: (...args: unknown[]) =>
		isFeatureEnabledOrDefault(...args),
	isFeatureEnabled: (...args: unknown[]) => isFeatureEnabled(...args),
}));

vi.mock("../prisma/client", () => ({
	db: {
		project: {
			findUnique: (...args: unknown[]) => projectFindUnique(...args),
		},
		projectOverviewItem: {
			findMany: (...args: unknown[]) => itemFindMany(...args),
		},
	},
	Prisma: {},
}));

import { markPlannedOverviewFieldsForPrompt } from "../prisma/queries/projects/overview-prompt-marking";
import { OVERVIEW_PLANNED_MARKER } from "../src/project-overview-prompt-marking";

const PROJECT_ID = "project-1";
const ORG_ID = "org-1";

const toBeKubernetes = {
	id: "item-1",
	section: "techStack",
	label: "Kubernetes",
	classification: "TO_BE",
	horizon: null,
	position: 1,
	revision: 1,
};
const asIsReact = {
	...toBeKubernetes,
	id: "item-0",
	label: "React",
	classification: "AS_IS",
	position: 0,
};

beforeEach(() => {
	isFeatureEnabledOrDefault.mockReset();
	isFeatureEnabled.mockReset();
	projectFindUnique.mockReset();
	itemFindMany.mockReset();
	loggerWarn.mockReset();
});

describe("markPlannedOverviewFieldsForPrompt", () => {
	it("flag off: returns the same object and never reads items", async () => {
		isFeatureEnabledOrDefault.mockResolvedValue(false);
		const fields = { techStack: ["React", "Kubernetes"] };
		const result = await markPlannedOverviewFieldsForPrompt(fields, {
			projectId: PROJECT_ID,
			organizationId: ORG_ID,
		});
		expect(result).toBe(fields);
		expect(isFeatureEnabledOrDefault).toHaveBeenCalledWith(
			"PROJECT_OVERVIEW_REFRESH",
			ORG_ID,
		);
		expect(itemFindMany).not.toHaveBeenCalled();
	});

	it("null organization: untouched, neither the flag nor items are read", async () => {
		const fields = { techStack: ["Kubernetes"] };
		const result = await markPlannedOverviewFieldsForPrompt(fields, {
			projectId: PROJECT_ID,
			organizationId: null,
		});
		expect(result).toBe(fields);
		expect(isFeatureEnabledOrDefault).not.toHaveBeenCalled();
		expect(itemFindMany).not.toHaveBeenCalled();
	});

	it("resolves the owning organization from the project row when not given", async () => {
		projectFindUnique.mockResolvedValue({ organizationId: ORG_ID });
		isFeatureEnabledOrDefault.mockResolvedValue(false);
		await markPlannedOverviewFieldsForPrompt(
			{ techStack: ["Kubernetes"] },
			{ projectId: PROJECT_ID },
		);
		expect(projectFindUnique).toHaveBeenCalledWith({
			where: { id: PROJECT_ID },
			select: { organizationId: true },
		});
		expect(isFeatureEnabledOrDefault).toHaveBeenCalledWith(
			"PROJECT_OVERVIEW_REFRESH",
			ORG_ID,
		);
	});

	it("empty fields: nothing is read", async () => {
		const fields = { goals: "", techStack: [] };
		const result = await markPlannedOverviewFieldsForPrompt(fields, {
			projectId: PROJECT_ID,
			organizationId: ORG_ID,
		});
		expect(result).toBe(fields);
		expect(isFeatureEnabledOrDefault).not.toHaveBeenCalled();
	});

	it("flag on, no items: untouched", async () => {
		isFeatureEnabledOrDefault.mockResolvedValue(true);
		itemFindMany.mockResolvedValue([]);
		const fields = { techStack: ["Kubernetes"] };
		expect(
			await markPlannedOverviewFieldsForPrompt(fields, {
				projectId: PROJECT_ID,
				organizationId: ORG_ID,
			}),
		).toBe(fields);
	});

	it("flag on: reads items scoped to project and owning organization and marks To Be", async () => {
		isFeatureEnabledOrDefault.mockResolvedValue(true);
		itemFindMany.mockResolvedValue([asIsReact, toBeKubernetes]);
		const result = await markPlannedOverviewFieldsForPrompt(
			{ techStack: ["React", "Kubernetes"] },
			{ projectId: PROJECT_ID, organizationId: ORG_ID },
		);
		expect(result.techStack).toEqual([
			"React",
			`Kubernetes ${OVERVIEW_PLANNED_MARKER}`,
		]);
		expect(itemFindMany.mock.calls[0]?.[0]).toMatchObject({
			where: { projectId: PROJECT_ID, organizationId: ORG_ID },
		});
	});

	it("an item read failure leaves the prompt unmarked and logs without throwing", async () => {
		isFeatureEnabledOrDefault.mockResolvedValue(true);
		itemFindMany.mockRejectedValue(new Error("connection reset"));
		const fields = { techStack: ["Kubernetes"] };
		const result = await markPlannedOverviewFieldsForPrompt(fields, {
			projectId: PROJECT_ID,
			organizationId: ORG_ID,
		});
		expect(result).toBe(fields);
		expect(loggerWarn).toHaveBeenCalledTimes(1);
	});

	it("strict: a flag-store fault throws instead of returning unmarked values", async () => {
		isFeatureEnabled.mockRejectedValue(new Error("flag store unavailable"));
		await expect(
			markPlannedOverviewFieldsForPrompt(
				{ techStack: ["Kubernetes"] },
				{ projectId: PROJECT_ID, organizationId: ORG_ID, strict: true },
			),
		).rejects.toThrow("flag store unavailable");
		expect(isFeatureEnabledOrDefault).not.toHaveBeenCalled();
	});

	it("strict: an item read failure throws and logs nothing", async () => {
		isFeatureEnabled.mockResolvedValue(true);
		itemFindMany.mockRejectedValue(new Error("connection reset"));
		await expect(
			markPlannedOverviewFieldsForPrompt(
				{ techStack: ["Kubernetes"] },
				{ projectId: PROJECT_ID, organizationId: ORG_ID, strict: true },
			),
		).rejects.toThrow("connection reset");
		expect(loggerWarn).not.toHaveBeenCalled();
	});

	it("strict: flag on marks exactly as the default mode does", async () => {
		isFeatureEnabled.mockResolvedValue(true);
		itemFindMany.mockResolvedValue([asIsReact, toBeKubernetes]);
		const result = await markPlannedOverviewFieldsForPrompt(
			{ techStack: ["React", "Kubernetes"] },
			{ projectId: PROJECT_ID, organizationId: ORG_ID, strict: true },
		);
		expect(result.techStack).toEqual([
			"React",
			`Kubernetes ${OVERVIEW_PLANNED_MARKER}`,
		]);
	});
});
