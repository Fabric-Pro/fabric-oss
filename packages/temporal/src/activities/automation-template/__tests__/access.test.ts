import { describe, expect, it, vi } from "vitest";
import {
	createTemplateFromTask,
	deleteTemplate,
	getTemplate,
	updateTemplate,
} from "../activities";

const mocks = vi.hoisted(() => ({
	findFirst: vi.fn().mockResolvedValue(null),
	deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
	findTask: vi.fn().mockResolvedValue(null),
}));
vi.mock("@repo/database", () => ({
	db: {
		automationTemplate: {
			findFirst: mocks.findFirst,
			deleteMany: mocks.deleteMany,
		},
		browserTask: { findFirst: mocks.findTask },
	},
}));

const actor = { userId: "member", organizationId: "example-org" };
const input = { ...actor, templateId: "template" };
const tenant = {
	organizationId: actor.organizationId,
	organization: { members: { some: { userId: actor.userId } } },
};
const owned = { ...tenant, userId: actor.userId, id: input.templateId };

describe("automation template activities", () => {
	it("checks current membership and visibility on a resumed run", async () => {
		expect(await getTemplate(input)).toBeNull();
		expect(mocks.findFirst).toHaveBeenLastCalledWith({
			where: {
				id: input.templateId,
				...tenant,
				OR: [{ userId: actor.userId }, { isPublic: true }],
			},
		});
	});
	it("cannot use sharing to change another member's template", async () => {
		await expect(
			updateTemplate({ ...input, name: "Edited" }),
		).rejects.toThrow("access denied");
		expect(mocks.findFirst).toHaveBeenLastCalledWith({ where: owned });
		expect(await deleteTemplate(input)).toEqual({ deleted: false });
		expect(mocks.deleteMany).toHaveBeenCalledWith({ where: owned });
	});
	it("requires the recorded task to belong to this member", async () => {
		await expect(
			createTemplateFromTask({ ...actor, taskId: "task", name: "Copy" }),
		).rejects.toThrow("access denied");
		expect(mocks.findTask).toHaveBeenCalledWith({
			where: { ...owned, id: "task" },
		});
	});
});
