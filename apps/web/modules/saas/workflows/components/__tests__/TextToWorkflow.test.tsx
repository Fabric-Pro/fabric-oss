import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TextToWorkflow } from "../TextToWorkflow";

afterEach(() => vi.unstubAllGlobals());

it.each(["Cancel", "Apply changes"])(
	"keeps settings private and waits for %s before applying edits",
	async (choice) => {
		const edit = {
			action: "update",
			updates: [{ nodeId: "send", newConfig: { channel: "new" } }],
		};
		const request = vi
			.fn()
			.mockResolvedValue({ ok: true, json: async () => edit });
		vi.stubGlobal("fetch", request);
		const apply = vi.fn();
		render(
			<TextToWorkflow
				inline
				organizationId="example-org"
				onWorkflowGenerated={apply}
				currentNodes={[
					{
						id: "send",
						type: "message",
						position: { x: 1, y: 2 },
						data: {
							label: "Notify",
							config: {
								channel: "old",
								secret: "private-setting",
							},
						},
					},
				]}
			/>,
		);
		fireEvent.change(screen.getByRole("textbox"), {
			target: { value: "Change the channel to new" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Generate" }));
		await screen.findByRole("alertdialog");
		expect(request.mock.calls[0][1].body).not.toContain("private-setting");
		expect(screen.getByText(/· channel/)).toBeTruthy();
		expect(apply).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: choice }));
		expect(apply).toHaveBeenCalledTimes(choice === "Cancel" ? 0 : 1);
		if (choice !== "Cancel") {
			expect(apply).toHaveBeenCalledWith(edit);
		}
	},
);
