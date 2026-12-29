import { render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LivingMemorySection } from "../LivingMemorySection";

vi.mock("../ContextRepositorySyncStatus", () => ({
	ContextRepositorySyncStatus: () => null,
}));
vi.mock("../ResetLivingMemory", () => ({ ResetLivingMemory: () => null }));

const original = window.location.href;
afterEach(() => window.history.replaceState(null, "", original));

it.each(["#repository-sync", "#other"])(
	"focuses only the requested sync section for %s",
	(hash) => {
		window.history.replaceState(
			{ tab: "context" },
			"",
			`?tab=context${hash}`,
		);
		render(
			<LivingMemorySection
				projectId="project"
				organizationId="org"
				syncedFileCount={0}
				state={undefined}
				readFailed={false}
				onRetry={vi.fn()}
				onChanged={vi.fn()}
			/>,
		);
		const section = screen.getByTestId("context-living-memory");
		expect(section.id).toBe("repository-sync");
		if (hash === "#repository-sync") {
			expect(section).toHaveFocus();
			expect(window.location.hash).toBe("");
		} else {
			expect(section).not.toHaveFocus();
			expect(window.location.hash).toBe(hash);
		}
		expect(window.location.search).toBe("?tab=context");
		expect(window.history.state).toEqual({ tab: "context" });
	},
);
