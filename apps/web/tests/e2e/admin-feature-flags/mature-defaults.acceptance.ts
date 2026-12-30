import { randomBytes } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import { DEFAULT_ONBOARDING_TOUR_STATE, db } from "@repo/database";
import {
	FEATURE_DEFAULTS_GENERATION,
	FEATURE_FLAG_KEYS,
	FEATURE_FLAG_REGISTRY,
	type FeatureFlagDefinition,
	type FeatureFlagKey,
} from "@repo/utils/feature-flag-registry";
import { hashPassword } from "better-auth/crypto";

const email = "mature-defaults-acceptance@example.test";
const slug = "mature-defaults-acceptance";
const unpromoted: FeatureFlagKey[] = ["PERSONAL_MEETINGS", "PUBLISHING_SUITE"];
const explicitOff: FeatureFlagKey = "PROJECT_FAVORITES";

const promoted = FEATURE_FLAG_KEYS.filter((key) => {
	const definition: FeatureFlagDefinition = FEATURE_FLAG_REGISTRY[key];
	return definition.matureSince !== undefined && key !== explicitOff;
});

async function seedAdmin(password: string) {
	const now = new Date();
	const hash = await hashPassword(password);
	return db.$transaction(async (tx) => {
		const organization = await tx.organization.create({
			data: { slug, name: "Mature defaults acceptance", createdAt: now },
		});
		const user = await tx.user.create({
			data: {
				name: "Mature Defaults Operator",
				email,
				emailVerified: true,
				onboardingComplete: true,
				onboardingTourState: {
					...DEFAULT_ONBOARDING_TOUR_STATE,
					status: "completed",
					autoLaunched: true,
					completedAt: now.toISOString(),
					pageToursOptedOut: true,
					functionTagsPromptOptOut: true,
					pointerDismissed: true,
				},
				mfaPromptDismissedAt: now,
				role: "admin",
				createdAt: now,
				updatedAt: now,
				lastActiveOrganizationId: organization.id,
			},
		});
		await tx.account.create({
			data: {
				accountId: user.id,
				providerId: "credential",
				userId: user.id,
				password: hash,
				createdAt: now,
				updatedAt: now,
			},
		});
		await tx.member.create({
			data: {
				organizationId: organization.id,
				userId: user.id,
				role: "owner",
				createdAt: now,
			},
		});
		return user.id;
	});
}

async function readTodoOverride() {
	const row = await db.featureFlagOverride.findUnique({
		where: { key: "TODO_LIST" },
	});
	return row?.enabled;
}

function flagSwitch(page: Page, key: FeatureFlagKey) {
	return page.getByRole("switch", {
		name: FEATURE_FLAG_REGISTRY[key].label,
		exact: true,
	});
}

async function showFlag(page: Page, key: FeatureFlagKey) {
	await page
		.getByRole("searchbox", { name: "Search feature flags" })
		.fill(key);
	const toggle = flagSwitch(page, key);
	await expect(toggle).toBeVisible();
	return toggle;
}

test.afterAll(async () => {
	await db.$disconnect();
});

test("a fresh installation starts with mature features on", async ({
	baseURL,
	page,
}, testInfo) => {
	expect(await db.featureDefaultsInstallation.count()).toBe(0);
	expect(promoted.length).toBeGreaterThan(0);
	const password = randomBytes(24).toString("hex");
	await seedAdmin(password);
	const login = await page.request.post("/api/auth/sign-in/email", {
		data: { email, password },
		headers: { origin: baseURL ?? "" },
	});
	await expect(login).toBeOK();
	await page.goto(`/app/${slug}/admin/feature-flags`);

	await test.step("stamp the release generation on first start", async () => {
		const installation =
			await db.featureDefaultsInstallation.findUniqueOrThrow({
				where: { id: "deployment" },
			});
		expect(installation.generation).toBe(FEATURE_DEFAULTS_GENERATION);
		expect(await db.featureFlagOverride.count()).toBe(0);
	});

	await test.step("turn every promoted flag on with no explicit value", async () => {
		for (const key of promoted) {
			await expect(await showFlag(page, key)).toBeChecked();
		}
		await showFlag(page, "TODO_LIST");
		await page.screenshot({
			path: testInfo.outputPath("01-promoted-flag-on.png"),
			animations: "disabled",
		});
	});

	await test.step("keep unpromoted flags off", async () => {
		for (const key of unpromoted) {
			await expect(await showFlag(page, key)).not.toBeChecked();
		}
		await page.screenshot({
			path: testInfo.outputPath("02-unpromoted-flag-off.png"),
			animations: "disabled",
		});
	});

	await test.step("keep a promoted flag off when the environment says off", async () => {
		await expect(await showFlag(page, explicitOff)).not.toBeChecked();
		await page.screenshot({
			path: testInfo.outputPath("03-explicit-env-off.png"),
			animations: "disabled",
		});
	});

	const todos = page.locator(`nav a[href$="/app/${slug}/todos"]`).first();

	await test.step("make the promoted capability available", async () => {
		await page.goto(`/app/${slug}`);
		const workbench = page.getByRole("button", {
			name: "Workbench",
			exact: true,
		});
		await expect(workbench).toHaveAttribute("aria-expanded", "false");
		await workbench.click();
		await expect(workbench).toHaveAttribute("aria-expanded", "true");
		await expect(todos).toBeVisible();
		await todos.click();
		await expect(page).toHaveURL(new RegExp(`/app/${slug}/todos`));
		await page.screenshot({
			path: testInfo.outputPath("04-capability-available.png"),
			animations: "disabled",
		});
	});

	await test.step("keep the promoted flag configurable", async () => {
		await page.goto(`/app/${slug}/admin/feature-flags`);
		const toggle = await showFlag(page, "TODO_LIST");
		await toggle.click();
		await expect(toggle).not.toBeChecked();
		await expect.poll(readTodoOverride).toBe(false);
		// Flag reads are cached for about 10 seconds per server process.
		await expect(async () => {
			await page.goto(`/app/${slug}`);
			await expect(page.locator("nav").first()).toBeVisible();
			await expect(todos).toHaveCount(0, { timeout: 2_000 });
		}).toPass({ timeout: 60_000, intervals: [3_000] });
		await page.screenshot({
			path: testInfo.outputPath("05-admin-turned-off.png"),
			animations: "disabled",
		});
		const installation =
			await db.featureDefaultsInstallation.findUniqueOrThrow({
				where: { id: "deployment" },
			});
		expect(installation.generation).toBe(FEATURE_DEFAULTS_GENERATION);
	});
});
