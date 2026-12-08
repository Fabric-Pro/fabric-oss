#!/usr/bin/env node
/**
 * Builds the Fabric prototype kit (Fizzy #2611): a curated subset of the real
 * `modules/ui` components bundled as one IIFE that sets `window.FabricKit`,
 * `window.React` and `window.ReactDOM`, plus the Tailwind CSS those components
 * and a fixed set of layout utilities need. Both are written as strings to
 * `modules/saas/prototypes/kit/prototype-kit.generated.ts`, which is committed,
 * so no build step depends on this script.
 *
 * Usage: pnpm --filter web prototype-kit:build
 *
 * The output must be deterministic: `__tests__/prototype-kit-drift.test.ts`
 * rebuilds it and fails when the committed file differs.
 */

import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/postcss";
import { build } from "esbuild";
import postcss from "postcss";

const WEB_ROOT = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
);
const KIT_DIR = path.join(WEB_ROOT, "modules/saas/prototypes/kit");

export const PROTOTYPE_KIT_OUTPUT = path.join(
	KIT_DIR,
	"prototype-kit.generated.ts",
);

/** `modules/ui/components/<file>` → the exports the kit exposes from it. */
const KIT_COMPONENTS = {
	avatar: ["Avatar", "AvatarImage", "AvatarFallback"],
	badge: ["Badge"],
	button: ["Button"],
	card: [
		"Card",
		"CardHeader",
		"CardTitle",
		"CardDescription",
		"CardContent",
		"CardFooter",
	],
	checkbox: ["Checkbox"],
	dialog: [
		"Dialog",
		"DialogTrigger",
		"DialogContent",
		"DialogHeader",
		"DialogFooter",
		"DialogTitle",
		"DialogDescription",
		"DialogClose",
	],
	"dropdown-menu": [
		"DropdownMenu",
		"DropdownMenuTrigger",
		"DropdownMenuContent",
		"DropdownMenuItem",
		"DropdownMenuLabel",
		"DropdownMenuSeparator",
		"DropdownMenuGroup",
	],
	input: ["Input"],
	select: [
		"Select",
		"SelectTrigger",
		"SelectValue",
		"SelectContent",
		"SelectItem",
		"SelectGroup",
		"SelectLabel",
	],
	separator: ["Separator"],
	skeleton: ["Skeleton"],
	switch: ["Switch"],
	table: [
		"Table",
		"TableHeader",
		"TableBody",
		"TableRow",
		"TableHead",
		"TableCell",
	],
	tabs: ["Tabs", "TabsList", "TabsTrigger", "TabsContent"],
	textarea: ["Textarea"],
	tooltip: ["TooltipProvider", "Tooltip", "TooltipTrigger", "TooltipContent"],
};

export const PROTOTYPE_KIT_EXPORTS = [
	"cn",
	...Object.values(KIT_COMPONENTS).flat(),
].sort();

/**
 * Layout utilities a generated screen may use around the kit components. The
 * kit's own classes are scanned from its sources; these are the extra ones,
 * since generated code is never scanned.
 */
const LAYOUT_UTILITIES = [
	"{block,inline-block,inline,flex,inline-flex,grid,hidden,contents}",
	"md:{block,flex,hidden,grid,flex-row,grid-cols-2,grid-cols-3,grid-cols-4,col-span-2,w-1/2,w-1/3,w-2/3}",
	"flex-{row,col,wrap,1,none,auto} items-{start,center,end,stretch,baseline} justify-{start,center,end,between,around} self-{start,center,end} grow shrink-0",
	"grid-cols-{1,2,3,4,5,6,12} col-span-{1,2,3,4,5,6,full}",
	"{gap,space-x,space-y}-{0,1,2,3,4,6,8}",
	"{p,px,py,m,mx,my,mt,mb}-{0,1,2,3,4,6,8,12}",
	"mx-auto ml-auto mr-auto",
	"w-{full,auto,screen,fit,1/2,1/3,2/3,1/4,3/4} h-{full,auto,screen,fit} min-h-screen min-h-0 min-w-0 max-w-{sm,md,lg,xl,2xl,3xl,4xl,5xl,6xl,7xl,full,prose}",
	"size-{4,6,8,10,12} h-{8,10,12,16,32,64} w-{8,10,12,16,32,64}",
	"text-{xs,sm,base,lg,xl,2xl,3xl,4xl} font-{normal,medium,semibold,bold} text-{left,center,right}",
	"leading-{tight,snug,normal,relaxed} tracking-{tight,wide} truncate uppercase capitalize whitespace-nowrap break-words line-clamp-{1,2,3} tabular-nums",
	"{,hover:}text-{foreground,muted-foreground,primary,primary-foreground,secondary,destructive,highlight,success,card-foreground}",
	"{,hover:}bg-{background,card,muted,primary,secondary,accent,destructive,highlight,success,popover,transparent}",
	"border border-{t,b,l,r,0,2} border-{border,input,primary,destructive} divide-y divide-x divide-border",
	"rounded rounded-{none,sm,md,lg,xl,2xl,full} shadow shadow-{sm,md,lg,none} ring-1 ring-border",
	"overflow-{hidden,auto,x-auto,y-auto} {relative,absolute,fixed,sticky} inset-0 {top,right,bottom,left}-0 z-{10,20,50}",
	"opacity-{50,70} cursor-pointer select-none underline hover:underline transition-colors",
];

const FONT_FALLBACKS = `@theme {
	--font-sans: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
	--font-display: var(--font-sans);
	--font-serif: ui-serif, Georgia, Cambria, "Times New Roman", serif;
	--font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}`;

function kitEntrySource() {
	const imports = Object.entries(KIT_COMPONENTS).map(
		([file, names]) =>
			`import { ${names.join(", ")} } from "@ui/components/${file}";`,
	);
	return [
		'import * as React from "react";',
		'import * as ReactDOM from "react-dom";',
		'import * as ReactDOMClient from "react-dom/client";',
		'import { cn } from "@ui/lib";',
		...imports,
		"window.React = React;",
		"window.ReactDOM = Object.assign({}, ReactDOM, ReactDOMClient);",
		`window.FabricKit = Object.freeze({ ${PROTOTYPE_KIT_EXPORTS.join(", ")} });`,
	].join("\n");
}

async function buildKitJs() {
	const result = await build({
		stdin: {
			contents: kitEntrySource(),
			resolveDir: WEB_ROOT,
			sourcefile: "prototype-kit-entry.tsx",
			loader: "tsx",
		},
		tsconfig: path.join(WEB_ROOT, "tsconfig.json"),
		bundle: true,
		format: "iife",
		platform: "browser",
		target: "es2022",
		jsx: "automatic",
		minify: true,
		legalComments: "none",
		define: { "process.env.NODE_ENV": '"production"' },
		logLevel: "error",
		write: false,
	});
	return result.outputFiles[0].text.trimEnd();
}

async function buildKitCss() {
	const componentGlob = `{${Object.keys(KIT_COMPONENTS).join(",")}}`;
	const input = [
		'@import "tailwindcss" source(none);',
		'@import "@repo/tailwind-config/theme.css";',
		'@import "@repo/tailwind-config/tailwind-animate.css";',
		`@source "../../../ui/components/${componentGlob}.tsx";`,
		...LAYOUT_UTILITIES.map((line) => `@source inline("${line}");`),
		"@variant dark (&:where(.dark, .dark *));",
		FONT_FALLBACKS,
	].join("\n");
	const result = await postcss([
		tailwindcss({ base: KIT_DIR, optimize: { minify: true } }),
	]).process(input, { from: path.join(KIT_DIR, "prototype-kit.css") });
	return result.css.trim();
}

/** The complete source of the generated module. */
export async function buildPrototypeKitModule() {
	const [js, css] = await Promise.all([buildKitJs(), buildKitCss()]);
	const hash = createHash("sha256")
		.update(js)
		.update("\0")
		.update(css)
		.digest("hex")
		.slice(0, 16);
	return [
		"/*",
		" * GENERATED by apps/web/scripts/build-prototype-kit.mjs: do not edit.",
		" * Rebuild with `pnpm --filter web prototype-kit:build`.",
		" */",
		`export const PROTOTYPE_KIT_HASH = ${JSON.stringify(hash)};`,
		`export const PROTOTYPE_KIT_EXPORTS = ${JSON.stringify(PROTOTYPE_KIT_EXPORTS)} as const;`,
		`export const PROTOTYPE_KIT_CSS = ${JSON.stringify(css)};`,
		`export const PROTOTYPE_KIT_JS = ${JSON.stringify(js)};`,
		"",
	].join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const source = await buildPrototypeKitModule();
	await writeFile(PROTOTYPE_KIT_OUTPUT, source);
	console.log(
		`Wrote ${path.relative(WEB_ROOT, PROTOTYPE_KIT_OUTPUT)} (${(Buffer.byteLength(source) / 1024).toFixed(1)} KB)`,
	);
}
