/**
 * After a Fabric Agent turn that wrote project data, the page's project
 * queries are refreshed; a turn of reads, or of failed writes, leaves them.
 */

import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import {
	isWritingToolName,
	refreshAfterAgentWrites,
} from "../refresh-after-agent-writes";

describe("refreshAfterAgentWrites", () => {
	it("tells writing tools from reading ones by name", () => {
		expect(isWritingToolName("fabric_update_category")).toBe(true);
		expect(isWritingToolName("fabric_create_story")).toBe(true);
		expect(isWritingToolName("fabric_list_categories")).toBe(false);
		expect(isWritingToolName("advisor_result_read")).toBe(false);
		expect(isWritingToolName("search_tools")).toBe(false);
	});

	it("invalidates the project queries after a finished write", () => {
		const client = new QueryClient();
		const invalidate = vi.spyOn(client, "invalidateQueries");

		expect(
			refreshAfterAgentWrites(client, [
				{ name: "fabric_list_categories", status: "complete" },
				{ name: "fabric_update_category", status: "complete" },
			]),
		).toBe(true);
		expect(invalidate).toHaveBeenCalledTimes(1);
		expect(invalidate.mock.calls[0]?.[0]?.queryKey?.[0]).toEqual([
			"projects",
		]);
	});

	it("leaves the page alone after reads or a failed write", () => {
		const client = new QueryClient();
		const invalidate = vi.spyOn(client, "invalidateQueries");

		expect(
			refreshAfterAgentWrites(client, [
				{ name: "fabric_list_categories", status: "complete" },
				{ name: "fabric_update_category", status: "error" },
			]),
		).toBe(false);
		expect(refreshAfterAgentWrites(client, undefined)).toBe(false);
		expect(invalidate).not.toHaveBeenCalled();
	});
});
