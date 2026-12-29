export function isMermaidBlock(language: string, code: string): boolean {
	if (language.toLowerCase() === "mermaid") {
		return true;
	}

	if (language !== "plaintext") {
		return false;
	}
	const trimmed = code.trimStart();
	return /^(graph|flowchart|sequenceDiagram|classDiagram|stateDiagram|erDiagram|journey|gantt|pie|mindmap|timeline|gitGraph|quadrantChart|xychart-beta)\b/.test(
		trimmed,
	);
}

// Preserve fenced payloads verbatim. Normalizing punctuation inside JSON,
// source code or Mermaid can change values or invalidate the entire block.
export function fencedMarkdown(
	text: string,
	prose: (value: string) => string,
	streaming = false,
	hideVisuals = false,
) {
	if (!text.includes("```") && !text.includes("~~~")) {
		return prose(text);
	}
	let from = 0;
	let result = "";
	let fence = "";
	let visual = "";
	let sniff = false;
	function placeholder() {
		return (
			visual ||
			(sniff &&
			isMermaidBlock("plaintext", text.slice(from).replace(/^[^\n]*/, ""))
				? "diagram"
				: "")
		);
	}
	for (const match of text.matchAll(/^ {0,3}(`{3,}|~{3,})([^\n]*)/gm)) {
		const [line, marker, info] = match;
		if (!fence) {
			if (marker[0] === "`" && info.includes("`")) {
				continue;
			}
			result += prose(text.slice(from, match.index));
			from = match.index;
			fence = marker;
			const lang = info.trim().split(/\s/, 1)[0].toLowerCase();
			sniff = lang === "" || lang === "plaintext";
			visual =
				lang === "stella-chart"
					? "chart"
					: lang === "mermaid"
						? "diagram"
						: "";
		} else if (marker.startsWith(fence) && !info.trim()) {
			const resultEnd = from;
			const hidden = hideVisuals && placeholder();
			from = match.index + line.length;
			result += hidden
				? `Preparing ${hidden}…`
				: text.slice(resultEnd, from);
			fence = "";
		}
	}
	if (!fence) {
		return result + prose(text.slice(from));
	}
	const pending = (streaming || hideVisuals) && placeholder();
	return result + (pending ? `_Preparing ${pending}…_` : text.slice(from));
}
