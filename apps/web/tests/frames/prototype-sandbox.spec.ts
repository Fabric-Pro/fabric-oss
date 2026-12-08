import { expect, test } from "@playwright/test";
import { PROJECT_FRAME_CSP } from "../../modules/saas/frames/lib/project-frame-srcdoc";

/**
 * Browser-level proof of the prototype sandbox (Fizzy #2611): a prototype runs
 * its script with the Fabric kit and React defined, without the Fabric page
 * runtime, under the same CSP and opaque origin as any project frame. Uses the
 * internal fixture at `/app/frames/prototype-check` (dev/test builds only).
 * Skipped unless a dev server is reachable through `E2E_BASE_URL`.
 */

const baseUrl = process.env.E2E_BASE_URL;

test.describe("prototype sandbox", () => {
	test.skip(
		!baseUrl,
		"Set E2E_BASE_URL to a running web dev server to exercise the prototype fixture",
	);

	test("a prototype gets the kit and React, never the Fabric runtime", async ({
		page,
	}) => {
		await page.goto(`${baseUrl}/app/frames/prototype-check`);
		await expect(page.getByTestId("prototype-check-page")).toBeVisible();

		const iframe = page.locator('iframe[data-frame-scope="project"]');
		await expect(iframe).toHaveCount(1);
		await expect(iframe).toHaveAttribute(
			"sandbox",
			"allow-scripts allow-forms",
		);

		const frame = page.frameLocator('iframe[data-frame-scope="project"]');
		await expect(frame.locator("#kit")).toHaveText("object");
		await expect(frame.locator("#react")).toHaveText("object");
		await expect(frame.locator("#runtime")).toHaveText("undefined");
		await expect(frame.locator("#kit-button")).toHaveText("Continue");

		const probes = await frame.locator("body").evaluate(() => ({
			kit: typeof (window as unknown as { FabricKit?: unknown })
				.FabricKit,
			runtime: typeof (window as unknown as { fabric?: unknown }).fabric,
			csp:
				document
					.querySelector('meta[http-equiv="Content-Security-Policy"]')
					?.getAttribute("content") ?? "",
			cspIsFirst:
				document.head.firstElementChild?.getAttribute("http-equiv") ===
				"Content-Security-Policy",
			origin: window.origin,
		}));

		expect(probes.kit).toBe("object");
		expect(probes.runtime).toBe("undefined");
		expect(probes.csp).toBe(PROJECT_FRAME_CSP);
		expect(probes.cspIsFirst).toBe(true);
		expect(probes.origin).toBe("null");
	});
});
