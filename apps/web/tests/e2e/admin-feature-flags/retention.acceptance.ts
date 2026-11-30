import { randomBytes } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import { db, DEFAULT_ONBOARDING_TOUR_STATE } from "@repo/database";
import { FEATURE_FLAG_REGISTRY } from "@repo/utils/feature-flag-registry";
import { hashPassword } from "better-auth/crypto";
import { checkFeatureFlagRetention } from "../../../../../packages/temporal/src/activities/feature-flag-retention";

const aged = "PROJECT_READINESS";
const exempt = "AI_RECOMMENDED_LIFECYCLE";
const young = "ROADMAP_RECOMMENDATIONS";
const protectedKey = "PUBLISHING_SUITE";
const organizationKey = "CLI_CONNECTION_NUDGE";
const dayMs = 86_400_000;
const email = "retention-acceptance@example.test";
const slug = "retention-acceptance";

function readLifecycle(key: string) {
	return db.featureFlagLifecycle.findUniqueOrThrow({ where: { key } });
}

async function seedAdmin(password: string) {
	const now = new Date();
	const hash = await hashPassword(password);
	return db.$transaction(async (tx) => {
		const organization = await tx.organization.create({
			data: { slug, name: "Retention acceptance", createdAt: now },
		});
		const user = await tx.user.create({
			data: {
				name: "Retention Acceptance Operator",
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
		return { id: user.id, organizationId: organization.id };
	});
}

async function seedFlags(updatedBy: string) {
	const now = Date.now();
	const fixtures = [
		{ key: aged, days: 61 },
		{ key: exempt, days: 61 },
		{ key: young, days: 59 },
		{ key: protectedKey, days: 61 },
	];
	await db.$transaction(async (tx) => {
		await tx.featureFlagOverride.createMany({
			data: fixtures.map(({ key }) => ({
				key,
				enabled: true,
				updatedBy,
			})),
		});
		for (const { key, days } of fixtures) {
			await tx.featureFlagLifecycle.update({
				where: { key },
				data: { enabledSince: new Date(now - days * dayMs) },
			});
		}
	});
}

async function showFlag(
	page: Page,
	key: typeof aged | typeof exempt | typeof young | typeof protectedKey,
) {
	await page
		.getByRole("searchbox", { name: "Search feature flags" })
		.fill(key);
	const label = FEATURE_FLAG_REGISTRY[key].label;
	const toggle = page.getByRole("switch", { name: label, exact: true });
	await expect(toggle).toBeVisible();
	return {
		toggle,
		exemption: page.getByRole("switch", {
			name: `Do Not Auto-Remove ${label}`,
			exact: true,
		}),
		prepare: page.getByText("Prepare cleanup ticket", { exact: true }),
	};
}

test.afterAll(async () => {
	await db.$disconnect();
});

test("reviews aged flags in the signed-in admin console", async ({
	baseURL,
	page,
}, testInfo) => {
	const password = randomBytes(24).toString("hex");
	const actor = await seedAdmin(password);
	await seedFlags(actor.id);
	const version = await page.request.get("/api/version");
	await expect(version).toBeOK();
	expect(await version.json()).toEqual({
		version: process.env.NEXT_PUBLIC_APP_VERSION,
	});
	const login = await page.request.post("/api/auth/sign-in/email", {
		data: { email, password },
		headers: { origin: baseURL ?? "" },
	});
	await expect(login).toBeOK();
	await page.goto(`/app/${slug}/admin/feature-flags`);
	await page
		.getByRole("searchbox", { name: "Search feature flags" })
		.fill("FEATURE_FLAG_RETENTION");
	await expect(
		page.getByRole("switch", {
			name: "Feature flag retention",
			exact: true,
		}),
	).toBeChecked();

	await test.step("save and restore the deployment retention period", async () => {
		const period = page.getByRole("spinbutton", {
			name: "Retention period in days",
		});
		const save = page.getByRole("button", {
			name: "Save retention period",
		});
		const readDays = async () =>
			(
				await db.featureFlagRetentionPolicy.findUniqueOrThrow({
					where: { id: "deployment" },
				})
			).retentionDays;

		await expect(period).toHaveValue("60");
		await period.fill("62");
		await save.click();
		await expect.poll(readDays).toBe(62);
		expect(await checkFeatureFlagRetention()).toEqual({ count: 0 });
		await page.reload();
		await expect(period).toHaveValue("62");
		await page.screenshot({
			path: testInfo.outputPath("06-retention-policy.png"),
			animations: "disabled",
		});
		await period.fill("60");
		await save.click();
		await expect.poll(readDays).toBe(60);
		await page.reload();
		await expect(period).toHaveValue("60");
		expect(
			await db.auditLog.count({
				where: {
					action: "featureFlag.retentionPolicyUpdated",
					resourceId: "deployment",
					userId: actor.id,
				},
			}),
		).toBe(2);
		expect(
			await db.featureFlagOverride.findUnique({
				where: { key: "FEATURE_FLAG_RETENTION" },
			}),
		).toBeNull();
	});

	await test.step("adopt a default-on flag without changing its value", async () => {
		const key = "UNIFIED_AGENT_INTERFACE";
		const search = page.getByRole("searchbox", {
			name: "Search feature flags",
		});
		const flag = page.getByRole("switch", {
			name: FEATURE_FLAG_REGISTRY[key].label,
			exact: true,
		});
		const adopt = page.getByRole("button", {
			name: "Adopt current value",
			exact: true,
		});
		const dialog = page.getByRole("alertdialog", {
			name: "Adopt this flag's current value?",
		});

		await search.fill(key);
		await expect(flag).toBeChecked();
		await expect(adopt).toBeVisible();
		expect(
			await db.featureFlagOverride.findUnique({ where: { key } }),
		).toBeNull();
		const observedAfter = Date.now() - 1_000;
		await adopt.click();
		const confirmAdoption = dialog.getByRole("button", {
			name: "Adopt current value",
		});
		await expect(confirmAdoption).toBeDisabled();
		await dialog
			.getByRole("checkbox", {
				name: "I checked the web app and every serving worker. Each resolves this flag On.",
			})
			.check();
		await confirmAdoption.click();
		await expect(adopt).toHaveCount(0);
		await expect(flag).toBeChecked();
		expect(
			await db.featureFlagOverride.findUnique({ where: { key } }),
		).toMatchObject({
			enabled: true,
			updatedBy: actor.id,
		});
		const lifecycle = await readLifecycle(key);
		expect(lifecycle.enabledSince?.getTime()).toBeGreaterThan(
			observedAfter,
		);
		expect(lifecycle.cleanupPromptedAt).toBeNull();
		expect(
			await db.auditLog.count({
				where: {
					action: "featureFlag.updated",
					resourceId: key,
					userId: actor.id,
					metadata: { path: ["adoptedInherited"], equals: true },
				},
			}),
		).toBe(1);
		await page.screenshot({
			path: testInfo.outputPath("07-adopted-flag.png"),
			animations: "disabled",
		});
	});

	await test.step("exempt an aged flag through the console before the check", async () => {
		const flag = await showFlag(page, exempt);
		await flag.exemption.click();
		await expect(flag.exemption).toBeChecked();
		await expect
			.poll(async () => (await readLifecycle(exempt)).doNotAutoRemove)
			.toBe(true);
		await page.reload();
		await expect((await showFlag(page, exempt)).exemption).toBeChecked();
		expect(
			await db.auditLog.count({
				where: {
					action: "featureFlag.cleanupExemptionUpdated",
					resourceId: exempt,
					userId: actor.id,
				},
			}),
		).toBe(1);
	});

	await test.step("run the activity and copy the one cleanup draft", async () => {
		expect(await checkFeatureFlagRetention()).toEqual({ count: 1 });
		const promptedAt = (await readLifecycle(aged)).cleanupPromptedAt;
		expect(promptedAt).toBeInstanceOf(Date);
		expect(await checkFeatureFlagRetention()).toEqual({ count: 0 });
		expect((await readLifecycle(aged)).cleanupPromptedAt).toEqual(
			promptedAt,
		);
		await page.reload();
		const flag = await showFlag(page, aged);
		await expect(flag.prepare).toHaveCount(1);
		await flag.prepare.click();
		const draft = page.getByRole("textbox", {
			name: `Cleanup ticket for ${aged}`,
		});
		const body = await draft.inputValue();
		expect(body).toContain(aged);
		expect(body).toMatch(/remove or archive.*dead code/i);
		await page
			.getByRole("button", { name: "Copy draft", exact: true })
			.click();
		await expect
			.poll(() => page.evaluate(() => navigator.clipboard.readText()))
			.toBe(body);
		await expect(flag.toggle).toBeChecked();
		await expect(
			page.getByText("Cleanup ticket draft copied", { exact: true }),
		).toBeVisible();
		await page.screenshot({
			animations: "disabled",
			path: testInfo.outputPath("01-cleanup-draft.png"),
		});
	});

	await test.step("verify exemptions and the fresh window after clearing", async () => {
		for (const key of [exempt, protectedKey, young] as const) {
			await expect((await showFlag(page, key)).prepare).toHaveCount(0);
			expect((await readLifecycle(key)).cleanupPromptedAt).toBeNull();
		}
		const flag = await showFlag(page, exempt);
		await expect(flag.exemption).toBeChecked();
		await page.screenshot({
			animations: "disabled",
			path: testInfo.outputPath("02-exempt-flag.png"),
		});
		const beforeClearing = Date.now();
		await flag.exemption.click();
		await expect(flag.exemption).not.toBeChecked();
		const cleared = await readLifecycle(exempt);
		expect(cleared.doNotAutoRemove).toBe(false);
		expect(cleared.exemptionClearedAt?.getTime()).toBeGreaterThanOrEqual(
			beforeClearing,
		);
		expect(await checkFeatureFlagRetention()).toEqual({ count: 0 });
		expect((await readLifecycle(exempt)).cleanupPromptedAt).toBeNull();
	});

	await test.step("warn on an aged disable and reset age on re-enable", async () => {
		const flag = await showFlag(page, aged);
		const warning = page.getByRole("alertdialog", {
			name: "Turn off this feature flag?",
		});
		await flag.toggle.click();
		await expect(warning).toContainText(
			"Its off state has not been tested recently.",
		);
		await page.screenshot({
			animations: "disabled",
			path: testInfo.outputPath("03-aged-disable-warning.png"),
		});
		await warning
			.getByRole("button", { name: "Cancel", exact: true })
			.click();
		await expect(flag.toggle).toBeChecked();
		expect((await readLifecycle(aged)).enabledSince).not.toBeNull();
		await flag.toggle.click();
		await warning
			.getByRole("button", { name: "Turn off flag", exact: true })
			.click();
		await expect(flag.toggle).not.toBeChecked();
		expect((await readLifecycle(aged)).enabledSince).toBeNull();
		const beforeEnabling = Date.now();
		await flag.toggle.click();
		await expect(flag.toggle).toBeChecked();
		expect(
			(await readLifecycle(aged)).enabledSince?.getTime(),
		).toBeGreaterThanOrEqual(beforeEnabling);
		expect(await checkFeatureFlagRetention()).toEqual({ count: 0 });
		await expect(flag.prepare).toHaveCount(0);
	});

	await test.step("disable and re-enable a young flag without warning", async () => {
		const flag = await showFlag(page, young);
		await flag.toggle.click();
		await expect(flag.toggle).not.toBeChecked();
		await expect(page.getByRole("alertdialog")).toHaveCount(0);
		expect((await readLifecycle(young)).enabledSince).toBeNull();
		await page.screenshot({
			animations: "disabled",
			path: testInfo.outputPath("04-young-disable.png"),
		});
		const beforeEnabling = Date.now();
		await flag.toggle.click();
		await expect(flag.toggle).toBeChecked();
		expect(
			(await readLifecycle(young)).enabledSince?.getTime(),
		).toBeGreaterThanOrEqual(beforeEnabling);
		expect(await checkFeatureFlagRetention()).toEqual({ count: 0 });
		await expect(flag.prepare).toHaveCount(0);
	});

	await test.step("warn before an aged organization override inherits off", async () => {
		const scope = {
			key: organizationKey,
			organizationId: actor.organizationId,
		};
		const where = { key_organizationId: scope };
		await db.organizationFeatureFlagOverride.create({
			data: { ...scope, enabled: true, updatedBy: actor.id },
		});
		await db.organizationFeatureFlagOverride.update({
			where,
			data: { enabledSince: new Date(Date.now() - 61 * dayMs) },
		});
		await page.goto(
			`/app/${slug}/admin/organizations/${actor.organizationId}`,
		);
		await page
			.getByRole("searchbox", {
				name: "Search this organization's feature flags",
			})
			.fill(organizationKey);
		const choice = page.getByRole("combobox", {
			name: `${FEATURE_FLAG_REGISTRY[organizationKey].label} for this organization`,
		});
		await expect(choice).toHaveText("Enabled");
		await choice.click();
		await page
			.getByRole("option", { name: "Inherit", exact: true })
			.click();
		const warning = page.getByRole("alertdialog", {
			name: "Turn off this feature flag?",
		});
		await expect(warning).toContainText(
			"for this organization for at least 60 days",
		);
		await page.screenshot({
			animations: "disabled",
			path: testInfo.outputPath("05-organization-warning.png"),
		});
		await warning
			.getByRole("button", { name: "Turn off flag", exact: true })
			.click();
		await expect(choice).toHaveText("Inherit");
		expect(
			await db.organizationFeatureFlagOverride.findUnique({ where }),
		).toBeNull();
	});
});
