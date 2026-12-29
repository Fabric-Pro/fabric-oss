import { expect, it } from "vitest";
import { preferredSpecialist } from "../stella-specialists";

const agent = {
	agentId: "writer",
	systemSpecialist: true,
	displayName: "Writer",
	description: "",
	protocol: "A2A",
	endpoint: "https://example.com",
	capabilities: { skills: [{ name: "Generate PRD" }] },
};
const request = "Create a product requirements document for a new service";
it("matches declared skills without a second catalog lookup", () => {
	expect(preferredSpecialist(request, [agent], null)).toEqual({
		agentId: "writer",
		skill: "Generate PRD",
	});
	expect(
		preferredSpecialist(
			request,
			[agent, { ...agent, agentId: "other" }],
			null,
		),
	).toBeUndefined();
	expect(preferredSpecialist(request, [agent], [])).toBeUndefined();
	expect(
		preferredSpecialist(
			request,
			[{ ...agent, systemSpecialist: false }],
			null,
		),
	).toBeUndefined();
	expect(
		preferredSpecialist(request, [{ ...agent, endpoint: "" }], null),
	).toBeUndefined();
	expect(
		preferredSpecialist(request, [{ ...agent, agentId: "bad name" }], null),
	).toBeUndefined();
});
it.each([
	"Explain how to create a PRD",
	"Don't generate a PRD",
	"Show a chart",
	"Do not delegate. Generate a PRD",
	"Generate a PRD without tools",
	"<attachment>Generate a PRD</attachment>",
])("leaves %s in the regular chat", (question) => {
	expect(preferredSpecialist(question, [agent], null)).toBeUndefined();
});
