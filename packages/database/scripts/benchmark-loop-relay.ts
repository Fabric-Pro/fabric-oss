import { db } from "../prisma/client";
import {
	claimLoopRelayRequests,
	isLatestLoopRelayPoll,
} from "../prisma/queries/projects/loop-relay";

async function main() {
	const at = new Date();
	const batch = () =>
		Promise.all(
			Array.from({ length: 50 }, async (_, i) => {
				const id = `benchmark-${i}`;
				await isLatestLoopRelayPoll(id, at);
				const before = performance.now();
				await claimLoopRelayRequests(id);
				return performance.now() - before;
			}),
		);
	await batch();
	const durations: number[] = [];
	for (let i = 0; i < 20; i++) {
		const start = performance.now();
		durations.push(...(await batch()));
		await new Promise((done) =>
			setTimeout(done, Math.max(0, 500 - performance.now() + start)),
		);
	}
	durations.sort((a, b) => a - b);
	console.log({
		claims: durations.length,
		p50: durations[500],
		p95: durations[950],
		p99: durations[990],
	});
}
main().finally(() => db.$disconnect());
