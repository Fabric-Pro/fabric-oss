import { expect, it } from "vitest";
import { chunkOpenApiSpec } from "../../chunking/openapi-chunker";
import { currentChatPassages } from "../chat-passages";

const p = (content: string) => ({ content, score: 1 });
it("retains normalized paragraphs and joined sentences but drops old claims", async () => {
	const match = p("Heading\n\nCurrent. Approved.");
	expect(
		await currentChatPassages(
			"Intro\r\n Heading\r\n \r\n   Current.   Approved.",
			[match, p("Outdated.")],
			"TEXT",
			"notes.md",
		),
	).toEqual([match]);
});
it("matches repeated headers to current CSV rows", async () => {
	const match = p("id,team\n2,Orders");
	expect(
		await currentChatPassages(
			"id,team\r\n1,Billing\r\n2,Orders\r\n",
			[match, p("id,team\n2,Other")],
			"FILE",
			"list.csv",
		),
	).toEqual([match]);
});
it("regenerates the OpenAPI endpoint summary from the current spec", async () => {
	const body = JSON.stringify({
		openapi: "3.0.0",
		info: { title: "Orders", version: "1.0.0" },
		paths: {
			"/orders": {
				get: {
					summary: "List orders",
					responses: { "200": { description: "OK" } },
				},
			},
		},
	});
	const match = p(chunkOpenApiSpec(body, "api.json").at(-1)?.content ?? "");
	expect(match.content.length).toBeGreaterThan(0);
	expect(
		await currentChatPassages(
			body,
			[match, p("removed endpoint")],
			"API_SPEC",
			"api.json",
		),
	).toEqual([match]);
});
