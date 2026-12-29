import type { RetrievedContext } from "./retrieval";

// Vector payloads can outlive their indexed revision. Verify their text
// against the authorized row, allowing only known chunk transformations.
export async function currentChatPassages(
	body: string,
	passages: NonNullable<RetrievedContext["matchedPassages"]>,
	type: string,
	filename: string,
) {
	if (!passages.length) {
		return passages;
	}
	if (type === "API_SPEC") {
		try {
			const { chunkOpenApiSpec } = await import(
				"../chunking/openapi-chunker"
			);
			const rendered = new Set(
				chunkOpenApiSpec(body, filename).map((c) => c.content),
			);
			return passages.filter((p) => rendered.has(p.content));
		} catch {
			return [];
		}
	}
	const normalize = (s: string) => s.trim().replace(/\s+/gu, " ");
	let prose: string | undefined;
	let table: string | undefined;
	return passages.filter(({ content }) => {
		if (body.includes(content)) {
			return true;
		}
		if (/\.csv$/i.test(filename) || type === "CSV") {
			// Match whole records after the repeated table header.
			table ??= body.replace(/\r\n/g, "\n");
			const [header, ...lines] = content
				.replace(/\r\n/g, "\n")
				.split("\n");
			return (
				!!header &&
				table.startsWith(`${header}\n`) &&
				lines.length > 0 &&
				`\n${table}\n`.includes(`\n${lines.join("\n")}\n`)
			);
		}
		prose ??= normalize(body);
		return prose.includes(normalize(content));
	});
}
