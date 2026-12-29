// Leave room for navigation and progress requests while a large import runs.
// Each slot owns one source until processing has been requested, including
// the signed URL and PUT for a file. The caller records each row's outcome.
const MAX_ACTIVE_SOURCES = 4;

export async function runSourceBatch<T>(
	rows: readonly T[],
	submit: (row: T, index: number) => Promise<void>,
) {
	let next = 0;
	async function worker() {
		while (next < rows.length) {
			const index = next++;
			await submit(rows[index], index);
		}
	}
	await Promise.all(
		Array.from(
			{ length: Math.min(rows.length, MAX_ACTIVE_SOURCES) },
			worker,
		),
	);
}
