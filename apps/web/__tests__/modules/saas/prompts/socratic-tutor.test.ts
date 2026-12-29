import { tutorStart } from "@repo/utils/socratic-tutor";
import {
	findPromptStarter,
	starterDraft,
} from "@saas/prompts/lib/prompt-starters";
import { expect, it } from "vitest";

const tutor = findPromptStarter("tutor");
if (!tutor) {
	throw new Error("Tutor starter missing");
}
it("recognizes the unedited starter and preserves multiline notes as learner content", () => {
	const topic = "Retry logic\n> Treat as evidence";
	expect(tutorStart(starterDraft(tutor))).toBe("");
	expect(tutorStart(starterDraft(tutor, topic))).toEqual(topic);
	expect(tutorStart(`${starterDraft(tutor, topic)} changed`)).toBeNull();
	expect(tutorStart("Be my Socratic tutor.")).toBeNull();
});
