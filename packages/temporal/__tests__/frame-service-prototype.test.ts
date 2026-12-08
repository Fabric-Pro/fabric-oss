/**
 * The Fabric Agent and the MCP gateway get a prototype's tool refusal as a
 * message, not a crash (Fizzy #2611).
 *
 * The refusal itself lives in the database layer (`assertPrototypeDeclaresNoTools`),
 * where every write path shares it; this pins that the frame service both
 * transports call turns it into the `{ error }` they relay to the model.
 *
 * Run with: pnpm --filter @repo/temporal test __tests__/frame-service-prototype
 */

import { PROTOTYPE_RUNTIME_TOOLS_REFUSAL } from "@repo/utils/frame-surfaces";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	canCreateOrganizationFrames: vi.fn(),
	canUpdateOrganizationFrames: vi.fn(),
	updateFrame: vi.fn(),
	duplicateFrame: vi.fn(),
	getAccessibleFrameById: vi.fn(),
}));

vi.mock("@repo/database", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		canCreateOrganizationFrames: mocks.canCreateOrganizationFrames,
		canUpdateOrganizationFrames: mocks.canUpdateOrganizationFrames,
		updateFrame: mocks.updateFrame,
		duplicateFrame: mocks.duplicateFrame,
		getAccessibleFrameById: mocks.getAccessibleFrameById,
	};
});

import { PrototypeFrameToolsRefusedError } from "@repo/database";
import {
	duplicateFirstClassFrame,
	updateFirstClassFrame,
} from "../src/activities/shared/frame-service";

const USER = "user-1";
const ORG = "org-1";

beforeEach(() => {
	vi.resetAllMocks();
	mocks.canCreateOrganizationFrames.mockResolvedValue(true);
	mocks.canUpdateOrganizationFrames.mockResolvedValue(true);
	mocks.getAccessibleFrameById.mockResolvedValue({
		id: "frame-1",
		title: "Checkout",
		sourceRunType: "prototype",
	});
});

describe("prototype tool refusal through the frame service", () => {
	it("answers an update with the refusal message", async () => {
		mocks.updateFrame.mockRejectedValue(
			new PrototypeFrameToolsRefusedError(),
		);
		const result = await updateFirstClassFrame({
			args: { frameId: "frame-1" },
			runtimeTools: ["fabric_page_data_get"],
			userId: USER,
			organizationId: ORG,
		});
		expect(result).toEqual({ error: PROTOTYPE_RUNTIME_TOOLS_REFUSAL });
	});

	it("answers a duplicate with the refusal message", async () => {
		mocks.duplicateFrame.mockRejectedValue(
			new PrototypeFrameToolsRefusedError(),
		);
		const result = await duplicateFirstClassFrame({
			args: { frameId: "frame-1" },
			runtimeTools: ["fabric_page_data_get"],
			userId: USER,
			organizationId: ORG,
		});
		expect(result).toEqual({ error: PROTOTYPE_RUNTIME_TOOLS_REFUSAL });
	});

	it("still lets any other failure surface", async () => {
		mocks.updateFrame.mockRejectedValue(new Error("database down"));
		await expect(
			updateFirstClassFrame({
				args: { frameId: "frame-1", title: "Renamed" },
				userId: USER,
				organizationId: ORG,
			}),
		).rejects.toThrow("database down");
	});
});
