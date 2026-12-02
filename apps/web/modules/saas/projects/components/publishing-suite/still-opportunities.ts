import {
	fencedCodeLines,
	stripInlineDecoration,
} from "@repo/utils/markdown-heading";

export function readWalkthroughStillLabels(body: string): string[] {
	const lines = body.split(/\r?\n/);
	const code = fencedCodeLines(lines, () => false);
	const labels: string[] = [];
	let checklist = false;
	let assetList = false;
	let scene = false;

	for (const [index, raw] of lines.entries()) {
		if (code[index]) {
			continue;
		}
		const line = raw.trim();
		const heading = /^(#{1,6})\s+(.+)$/.exec(stripInlineDecoration(line));
		if (heading) {
			const depth = heading[1]?.length;
			const title = heading[2]?.toLowerCase();
			if (depth === 1 || depth === 2) {
				checklist = title === "visual asset checklist";
			}
			assetList =
				title === "visual asset needs" ||
				(checklist &&
					depth === 3 &&
					(title === "needs confirmation" ||
						title === "missing / tbd"));
			scene = /^scene \d+\b/.test(title ?? "");
			continue;
		}

		const item = /^[-*+]\s+(?:\[ \]\s+)?(.+)$/.exec(line)?.[1];
		const cue = scene
			? /^(?:[-*+]\s+)?\*{0,2}(?:asset needed|what to show(?: or describe)?):\*{0,2}\s+(.+)$/i.exec(
					line,
				)?.[1]
			: undefined;
		const label = (assetList ? item : cue)?.trim();
		if (
			label &&
			label.length <= 180 &&
			!/[[\]<>]/.test(label) &&
			!/^(?:no\b|none\b|not\b|do not\b|avoid\b|tbd\b)/i.test(label)
		) {
			labels.push(label);
		}
	}
	return labels;
}
