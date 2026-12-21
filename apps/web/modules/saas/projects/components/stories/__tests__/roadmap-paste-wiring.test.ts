import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const roadmap = readFileSync(
	"modules/saas/projects/components/stories/StoriesRoadmap.tsx",
	"utf8",
).replace(/\s/g, "");

// The create dialog the app mounts lives inside StoriesRoadmap.tsx and has no
// render test of its own; AttachmentsField.test.tsx covers the paste behaviour.
describe("roadmap create dialog paste wiring", () => {
	it("listens for pastes on the dialog and holds Create while images shrink", () => {
		expect(roadmap).toContain("pasteTargetRef={dialogContentRef}");
		expect(roadmap).toContain("onBusyChange={setAttachmentsBusy}");
		expect(roadmap).toContain(
			"if(!description.trim()||isAiNotConfigured||attachmentsBusy)",
		);
		expect(roadmap).toContain("isCheckingDuplicate||attachmentsBusy||");
	});

	it("stops accepting pastes while the duplicate warning hides the form", () => {
		expect(roadmap).toContain(
			"isCheckingDuplicate||duplicateResult!==null}",
		);
		expect(roadmap).toContain(
			"onCreateAnyway={()=>{if(attachmentsBusy)return;",
		);
	});
});
