// Run from the repository root. This inventory measures references, never deletion safety.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(path, "utf8");
const files = execFileSync(
	"git",
	["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
	{ encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
)
	.split("\0")
	.filter(Boolean);
const removed = new Set(
	execFileSync("git", ["ls-files", "-d", "-z"], { encoding: "utf8" }).split(
		"\0",
	),
);
const live = files.filter(
	(path) =>
		!removed.has(path) &&
		!/(^|\/)(__tests__|generated|zod|fixtures|tests|e2e)\/|\.(test|spec|generated)\./.test(
			path,
		),
);
const schema = read("packages/database/prisma/schema.prisma");
const models = Array.from(
	schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm),
	([, name, body]) => ({
		name,
		table: body.match(/@@map\("([^"]+)"\)/)?.[1] ?? name,
	}),
);
const registry = read("packages/utils/lib/feature-flag-registry.ts");
const flags = Array.from(
	registry.matchAll(/^\s*([A-Z][A-Z0-9_]+): \{/gm),
	(m) => m[1],
);
const packages = live
	.filter((p) => /(^|\/)package.json$/.test(p))
	.map((p) => {
		const {
			name,
			dependencies = {},
			peerDependencies = {},
			devDependencies = {},
			optionalDependencies = {},
		} = JSON.parse(read(p));
		return {
			name,
			path: p,
			dependencies: Object.keys({
				...dependencies,
				...peerDependencies,
				...devDependencies,
				...optionalDependencies,
			}).sort(),
		};
	});
const routes = live.filter((p) =>
	/^apps\/web\/app\/.*\/(page|route)\.tsx?$/.test(p),
);
const modules = {};
const targets = [
	"FabricDirectChat",
	"FabricTemporalOrchestratorChat",
	"FabricAIClient",
	"cuga-generalist-engine",
	"CugaAuthenticatedChat",
	"ProjectContextsList",
	"ContextUploaderDialog",
];
const consumers = Object.fromEntries(
	targets.map((name) => [
		name,
		{
			files: live.filter(
				(path) =>
					path.endsWith(`/${name}.tsx`) ||
					path.endsWith(`/${name}.ts`),
			),
			production: [],
			tests: [],
		},
	]),
);
const sourcePaths = new Set(live);
const procedureFiles = live.filter(
	(path) =>
		path.startsWith("packages/api/modules/") &&
		path.includes("/procedures/") &&
		path.endsWith(".ts"),
);
for (const path of files) {
	if (
		!path.startsWith("apps/web/") ||
		!path.match(/\.tsx?$/) ||
		removed.has(path) ||
		path.includes(".generated.")
	) {
		continue;
	}
	const code = read(path);
	const area = path.match(/^apps\/web\/modules\/saas\/([^/]+)\//)?.[1];
	if (area && sourcePaths.has(path)) {
		modules[area] ??= { files: 0, lines: 0 };
		modules[area].files++;
		modules[area].lines += code.split("\n").length - 1;
	}
	for (const [, name] of code.matchAll(
		/(?:from\s+|(?:import|vi\.mock)\(\s*)["'](?:[^"']*\/)?([\w-]+)["']/g,
	)) {
		if (Object.hasOwn(consumers, name)) {
			const list =
				consumers[name][sourcePaths.has(path) ? "production" : "tests"];
			if (!list.includes(path)) {
				list.push(path);
			}
		}
	}
}
console.log(
	JSON.stringify(
		{ routes, procedureFiles, models, flags, packages, modules, consumers },
		null,
		2,
	),
);
