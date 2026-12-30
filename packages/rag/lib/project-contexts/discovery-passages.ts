// Same default as project RAG settings. Adjacency alone doesn't establish overlap.
export const DEFAULT_CHUNK_OVERLAP = 500;
export const MIN_MERGE_OVERLAP = 50;
export function sharedBoundary(
	left: string,
	right: string,
	max = DEFAULT_CHUNK_OVERLAP,
) {
	for (
		let n = Math.min(max, left.length, right.length);
		n >= MIN_MERGE_OVERLAP;
		n--
	) {
		if (left.endsWith(right.slice(0, n))) {
			return n;
		}
	}
	return 0;
}

interface Passage {
	content: string;
	chunkIndex?: number;
	score: number;
}

/**
 * Join confirmed overlapping neighbors within a single authorized document
 * and page. Keep the best rank, without promoting repeated evidence to a
 * second citation. Never infer adjacency from vector result order.
 */
export function discoveryPassages<T extends Passage>(
	passages: readonly T[],
	scope: (p: T) => string,
	maxChars: number,
): T[] {
	const groups = new Map<string, { row: T; rank: number }[]>();
	passages.forEach((row, rank) => {
		const key = scope(row);
		let group = groups.get(key);
		if (!group) {
			group = [];
			groups.set(key, group);
		}
		group.push({ row, rank });
	});
	const output: { row: T; rank: number }[] = [];
	for (const group of groups.values()) {
		group.sort(
			(a, b) =>
				(a.row.chunkIndex ?? Number.POSITIVE_INFINITY) -
				(b.row.chunkIndex ?? Number.POSITIVE_INFINITY),
		);
		let last: (typeof group)[number] | undefined;
		let previous: T | undefined;
		for (const item of group) {
			const { row } = item;
			if (
				last &&
				previous &&
				row.chunkIndex !== undefined &&
				previous.chunkIndex !== undefined
			) {
				if (
					row.chunkIndex === previous.chunkIndex &&
					row.content === previous.content
				) {
					last.rank = Math.min(last.rank, item.rank);
					last.row = {
						...last.row,
						score: Math.max(last.row.score, row.score),
					};
					continue;
				}
				if (row.chunkIndex === previous.chunkIndex + 1) {
					const overlap = sharedBoundary(
						last.row.content,
						row.content,
						4096,
					);
					if (
						overlap &&
						last.row.content.length +
							row.content.length -
							overlap <=
							maxChars
					) {
						last.row = {
							...last.row,
							content:
								last.row.content + row.content.slice(overlap),
							score: Math.max(last.row.score, row.score),
						};
						last.rank = Math.min(last.rank, item.rank);
						previous = row;
						continue;
					}
					// Two full chunks often exceed a single prompt share. Retain
					// both windows, keeping the common text on the stronger hit.
					if (
						overlap &&
						overlap <
							Math.min(
								last.row.content.length,
								row.content.length,
							)
					) {
						if (row.score > last.row.score) {
							last.row = {
								...last.row,
								content: last.row.content.slice(0, -overlap),
							};
						} else {
							item.row = {
								...row,
								content: row.content.slice(overlap),
							};
						}
					}
				}
			}
			output.push(item);
			last = item;
			previous = row;
		}
	}
	return output.sort((a, b) => a.rank - b.rank).map(({ row }) => row);
}
