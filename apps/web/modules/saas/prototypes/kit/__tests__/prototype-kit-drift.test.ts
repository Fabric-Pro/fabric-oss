// @vitest-environment node
/**
 * The committed prototype kit is exactly what its build script produces today
 * (Fizzy #2611). A change to a kit component, the theme or a dependency that
 * is not followed by `pnpm --filter web prototype-kit:build` fails here, so a
 * prototype never runs a kit older than the app it imitates.
 *
 * Run with: pnpm --filter web test modules/saas/prototypes/kit/__tests__/prototype-kit-drift
 */

import { glob, readFile } from "node:fs/promises";
import path from "node:path";
import {
	PROTOTYPE_KIT_MANIFEST,
	PROTOTYPE_KIT_UTILITY_CLASSES,
} from "@repo/utils/prototype-kit-manifest";
import { describe, expect, it } from "vitest";
import {
	buildPrototypeKitModule,
	PROTOTYPE_KIT_OUTPUT,
} from "../../../../../scripts/build-prototype-kit.mjs";
import {
	PROTOTYPE_KIT_CSS,
	PROTOTYPE_KIT_EXPORTS,
} from "../prototype-kit.generated";

/** The committed module, raw. The kit loads only for prototype frames. */
const BUDGET_BYTES = 450 * 1024;

const WEB_ROOT = path.resolve(__dirname, "../../../../..");

describe("prototype kit", () => {
	it("matches a fresh build of its sources", async () => {
		const committed = await readFile(PROTOTYPE_KIT_OUTPUT, "utf8");
		expect(
			(await buildPrototypeKitModule()) === committed,
			"prototype-kit.generated.ts is stale: run `pnpm --filter web prototype-kit:build`",
		).toBe(true);
	}, 120_000);

	it("exposes exactly what the prompt's manifest describes", () => {
		expect([...PROTOTYPE_KIT_EXPORTS]).toEqual(
			PROTOTYPE_KIT_MANIFEST.map((entry) => entry.name).sort(),
		);
	});

	it("compiles every utility class the prompt offers", () => {
		const missing = PROTOTYPE_KIT_UTILITY_CLASSES.flatMap((line) =>
			line.split(/\s+/),
		).filter((name) => {
			const selector = `.${name.replace(/[:/]/g, (char) => `\\${char}`)}`;
			const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
			return !new RegExp(`${escaped}(?![\\w-])`).test(PROTOTYPE_KIT_CSS);
		});
		expect(missing).toEqual([]);
	});

	it("stays within its size budget", async () => {
		const committed = await readFile(PROTOTYPE_KIT_OUTPUT);
		expect(committed.byteLength).toBeLessThanOrEqual(BUDGET_BYTES);
	});

	it("is imported only on demand, by the prototype kit hook", async () => {
		const importers: string[] = [];
		for (const dir of ["app", "modules", "components"]) {
			for await (const file of glob(`${dir}/**/*.{ts,tsx}`, {
				cwd: WEB_ROOT,
			})) {
				if (
					file.includes("__tests__") ||
					file.endsWith("prototype-kit.generated.ts")
				) {
					continue;
				}
				const source = await readFile(
					path.join(WEB_ROOT, file),
					"utf8",
				);
				if (source.includes("prototype-kit.generated")) {
					importers.push(file);
					expect(source, file).not.toMatch(
						/^\s*import\s[^;]*prototype-kit\.generated/m,
					);
				}
			}
		}
		expect(importers).toEqual([
			"modules/saas/prototypes/kit/use-prototype-kit.ts",
		]);
	});

	it("loads no font, since the frame's CSP allows data: fonts only", () => {
		expect(PROTOTYPE_KIT_CSS).not.toMatch(
			/@font-face|url\(\s*["']?https?:/,
		);
		expect(PROTOTYPE_KIT_CSS).toMatch(
			/--font-sans:ui-sans-serif,system-ui/,
		);
		expect(PROTOTYPE_KIT_CSS).toContain(".dark");
	});
});
