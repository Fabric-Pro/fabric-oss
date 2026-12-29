// Exercise the shipped components without authentication or a network service.
// Run from apps/web with Playwright Chromium installed.
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import tailwind from "@tailwindcss/postcss";
import { build } from "esbuild";
import postcss from "postcss";

const out = "test-results/workbench";
await mkdir(out, { recursive: true });
const from = resolve("app/globals.css");
const { css } = await postcss([tailwind()]).process(
	await readFile(from, "utf8"),
	{ from },
);
const bundle = await build({
	entryPoints: ["scripts/workbench-fixture.jsx"],
	bundle: true,
	write: false,
	jsx: "automatic",
	define: { "process.env.NODE_ENV": '"production"' },
	alias: {
		"@shared": resolve("modules/shared"),
		"@ui": resolve("modules/ui"),
		"@saas": resolve("modules/saas"),
	},
	plugins: [
		{
			name: "synthetic-project",
			setup(api) {
				api.onResolve(
					{
						filter: /orpc-client$|^next-intl$|use-organization-context$|organization-guest-context$/,
					},
					() => ({
						path: resolve("scripts/workbench-sample.js"),
					}),
				);
			},
		},
	],
});
const browser = await chromium.launch({
	executablePath: process.env.CHROMIUM_PATH,
});
try {
	for (const scheme of ["light", "dark"]) {
		for (const width of [390, 768, 1024, 1256, 1280, 1440]) {
			// A short laptop viewport with the project sidebar and browser chrome.
			const laptop = width === 1256;
			const bottomInset = 80;
			const height = laptop ? 573 : 850;
			const page = await browser.newPage({
				viewport: { width, height },
				colorScheme: scheme,
				timezoneId: "UTC",
			});
			page.setDefaultTimeout(5000);
			const errors = [];
			page.on("pageerror", (e) => errors.push(e.message));
			await page.route("**/*", (route) =>
				route.fulfill({
					contentType: "text/html",
					body: `<!doctype html><html lang="en" class="${scheme}"><body><div id="app"></div></body></html>`,
				}),
			);
			for (const view of ["activity", "changed", "settings"]) {
				await page.goto(
					`http://example.invalid/${view}${laptop ? "?longTitle" : ""}#${view}`,
				);
				await page.addStyleTag({ content: css });
				if (laptop) {
					await page.addStyleTag({
						content: `#app { margin: 32px 32px ${bottomInset}px 256px }`,
					});
				}
				await page.addScriptTag({
					content: bundle.outputFiles[0].text,
				});
				const capture = async (name) => {
					await page.screenshot({
						path: `${out}/${name}-${scheme}-${width}.png`,
						animations: "disabled",
					});
					const overflow = await page.evaluate(() =>
						[
							document.documentElement,
							...document.querySelectorAll(
								"section[aria-label],nav[aria-label]",
							),
						]
							.filter(
								(el) =>
									el.offsetWidth &&
									el.scrollWidth > el.clientWidth + 1,
							)
							.map((el) => el.ariaLabel || el.nodeName),
					);
					assert.deepEqual(
						overflow,
						[],
						`${name} overflows at ${width}`,
					);
					assert.deepEqual(errors, []);
				};
				if (view === "settings") {
					await page
						.getByText("Ready", { exact: true })
						.first()
						.waitFor();
					await capture(view);
					await page
						.getByRole("button", { name: "Change machine" })
						.click();
					await page
						.getByRole("button", { name: "Cancel", exact: true })
						.first()
						.click();
					continue;
				}
				if (view === "changed") {
					await page.getByText("New commits since review").waitFor();
					assert.equal(
						await page.getByText("85 ready · 35 short").count(),
						0,
					);
					await capture(view);
					continue;
				}
				await page.getByText("85 ready · 35 short").waitFor();
				const pr = await page
					.getByRole("link", { name: /Review PR/ })
					.boundingBox();
				assert(
					pr && pr.y + pr.height < 350 && pr.x + pr.width <= width,
				);
				const runs = page.locator('[aria-label="Story runs"]');
				assert.equal(await runs.isVisible(), false);
				await capture(view);
				const overview = page.getByRole("tab", { name: "Overview" });
				await overview.waitFor();
				if (laptop) {
					const result = await page
						.getByText("85 ready · 35 short")
						.boundingBox();
					assert(
						result &&
							result.y + result.height <= height - bottomInset,
						"Outcome must be readable without scrolling",
					);
				}
				const nested = await page
					.locator("article")
					.evaluate((el) =>
						[...el.querySelectorAll("*")]
							.filter(
								(node) =>
									node.clientHeight &&
									node.scrollHeight > node.clientHeight + 1 &&
									/^(auto|scroll)$/.test(
										getComputedStyle(node).overflowY,
									),
							)
							.map((node) => node.tagName),
					);
				assert.deepEqual(
					nested,
					[],
					"Overview has competing scroll areas",
				);
				const commands = page.getByRole("button", {
					name: "Run commands",
				});
				await overview.focus();
				await page.keyboard.press("/");
				const input = page.getByPlaceholder("Find a run action…");
				await input.waitFor();
				await capture("commands");
				await page.keyboard.press("Escape");
				await input.waitFor({ state: "hidden" });
				const returned = async () =>
					page.waitForFunction(
						() =>
							document.activeElement?.getAttribute("role") ===
								"tab" &&
							document.activeElement.textContent === "Overview",
						null,
						{ timeout: 3000 },
					);
				await returned();
				await page.keyboard.press("/");
				await input.fill("Copy run link");
				await page.keyboard.press("Enter");
				await input.waitFor({ state: "hidden" });
				await returned();
				await commands.click();
				await input.fill("acceptance");
				await page.keyboard.press("Enter");
				await page
					.getByRole("tab", { name: "Checks", selected: true })
					.waitFor();
				await page
					.locator("summary")
					.filter({ hasText: "120 bundles" })
					.click();
				await page
					.locator("summary")
					.filter({ hasText: "Check passed" })
					.first()
					.click();
				await page.evaluate(() => window.scrollTo(0, 240));
				const top = await page
					.getByRole("tablist")
					.evaluate((el) => el.getBoundingClientRect().top);
				assert(top >= -1, "Review tabs were clipped");
				await capture("evidence");
				await page
					.getByRole("tab", { name: "Diff", exact: true })
					.click();
				const wrap = page.getByRole("checkbox", { name: "Wrap lines" });
				await wrap.waitFor();
				await wrap.scrollIntoViewIfNeeded();
				assert(await wrap.isChecked());
				await capture("diff");
				await page.getByRole("button", { name: "Next change" }).click();
				assert(
					await page
						.getByRole("button", { name: "Select old line 1" })
						.evaluate((el) => document.activeElement === el),
				);
				await wrap.click();
				assert(!(await wrap.isChecked()));
				const compact = page.getByRole("combobox", {
					name: "Changed file",
				});
				const wide = page.getByRole("navigation", {
					name: "Changed files",
				});
				assert.notEqual(
					await compact.isVisible(),
					await wide.isVisible(),
				);
				if (width === 390) {
					assert(await compact.isVisible());
				}
				if (width === 1440) {
					assert(await wide.isVisible());
				}
				if (await compact.isVisible()) {
					await compact.selectOption("icon.png");
				} else {
					await wide
						.getByRole("button", { name: /icon.png/ })
						.click();
				}
				await page.getByText(/No text patch/).waitFor();
				await page.getByRole("tab", { name: "Activity" }).click();
				await page.getByText("Plan approved").waitFor();
				await page
					.getByRole("button", { name: "Runs", exact: true })
					.click();
				await runs.waitFor();
				await page
					.getByRole("button", { name: "Return to run" })
					.click();
				await page
					.getByRole("tab", { name: "Activity", selected: true })
					.waitFor();
			}
			await page.close();
			console.log(scheme, width, "passed");
		}
	}
} finally {
	await browser.close();
}
