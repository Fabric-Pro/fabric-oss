/**
 * Generate the Prisma client + zod schemas, then compile the generated client to
 * .js + .d.ts so consumers type-check against declarations instead of ~47MB of
 * source. See prisma/tsconfig.generated.json for the full rationale.
 *
 * Pipeline (each step must succeed; execSync throws on non-zero exit):
 *   1. clean prisma/generated  (Prisma refuses to write into a non-empty dir that
 *      no longer "looks like" a generated client — e.g. a prior run's .js/.d.ts)
 *   2. prisma generate         (emits the client + zod .ts via schema.prisma generators)
 *   3. fix-zod-imports         (existing zod post-processing)
 *   4. tsc                     (generated/**.ts -> .js + .d.ts, in place)
 *   5. strip .ts source        (keep .js runtime + .d.ts types)
 *   6. clear the web app's Turbopack dev cache (a stale one reload-loops pages)
 *
 * prisma/zod is intentionally left as committed .ts source: it is a single ~8k-line
 * file (negligible for type-check) and is tracked in git, not gitignored like
 * prisma/generated.
 */
import { execSync } from "node:child_process";
import { readdirSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const tsc = require.resolve("typescript/lib/tsc.js");
const GENERATED_HEAP_MB = 6144;
const run = (cmd: string, env = process.env) =>
	execSync(cmd, { stdio: "inherit", env });

// 1. Start from a clean generated dir.
rmSync("prisma/generated", { recursive: true, force: true });

// 2. Generate the Prisma client (.ts) and zod schemas.
// Prisma passes its full DMMF to child generators. Share the heap ceiling with
// those processes as well as the CLI that builds the client.
run("prisma generate --no-hints --schema=./prisma/schema.prisma", {
	...process.env,
	NODE_OPTIONS: [
		process.env.NODE_OPTIONS,
		`--max-old-space-size=${GENERATED_HEAP_MB}`,
	]
		.filter(Boolean)
		.join(" "),
});

// 3. Existing zod import fixups.
run("tsx ./scripts/fix-zod-imports.ts");

// 4. Compile the self-contained generated client to .js + .d.ts (the memory fix).
// Its own heap ceiling: the generated types grow with every model and relation,
// and Node's default heap (about 2 GB on CI runners and in the image builds) ran
// out at 350 models. A ceiling, not a reservation.
run(
	`node --max-old-space-size=${GENERATED_HEAP_MB} "${tsc}" -p prisma/tsconfig.generated.json`,
);

// 5. Drop the now-redundant .ts source; keep the compiled .js and .d.ts.
const stripTsSource = (dir: string): void => {
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		if (statSync(full).isDirectory()) {
			stripTsSource(full);
		} else if (full.endsWith(".ts") && !full.endsWith(".d.ts")) {
			rmSync(full);
		}
	}
};
stripTsSource("prisma/generated");

// 6. Drop the web app's persisted Turbopack dev cache. Step 1 removes and
// rebuilds prisma/generated wholesale, and a dev server started on the old
// cache afterwards can keep sending full-reload updates, reloading every open
// page about twice a second. The cache only speeds up the next dev start; it
// is rebuilt on that start. Absent in CI and production builds (no-op there).
const turbopackDevCache = join(
	"..",
	"..",
	"apps",
	"web",
	".next",
	"dev",
	"cache",
	"turbopack",
);
try {
	rmSync(turbopackDevCache, { recursive: true, force: true });
	console.log(
		"Cleared the web app's Turbopack dev cache; restart the web dev server to load the new client.",
	);
} catch (error) {
	// A running dev server can hold the cache files open (Windows). The client
	// is generated either way; say what is left to do instead of failing.
	console.warn(
		`Could not clear ${turbopackDevCache} (${error instanceof Error ? error.message : String(error)}). Stop the web dev server, delete that folder, then start it again.`,
	);
}
