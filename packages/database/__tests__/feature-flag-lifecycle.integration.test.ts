import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../prisma/client";
import {
	FEATURE_FLAG_RETENTION_DAYS,
	getFeatureFlagLifecycleStates,
	linkFeatureFlagCleanupProposal,
	listFeatureFlagCleanupsAwaitingProposal,
	markDueFeatureFlagCleanupPrompts,
	setFeatureFlagCleanupExemption,
} from "../prisma/queries/feature-flag-lifecycle";
import {
	adoptInheritedFlag,
	clearFlagOverride,
	clearOrgFlagOverride,
	setFlagOverride,
	setOrgFlagOverride,
} from "../prisma/queries/feature-flags";
import {
	getFeatureFlagRetentionPolicy,
	setFeatureFlagRetentionPolicy,
} from "../prisma/queries/feature-flag-retention-policy";

const key = "PERSONAL_MEETINGS";
const updatedBy = "example_admin";
const retentionMs = FEATURE_FLAG_RETENTION_DAYS * 86_400_000;
const readState = () =>
	db.featureFlagLifecycle.findUniqueOrThrow({ where: { key } });
const writeValue = (enabled: boolean) =>
	setFlagOverride({ key, enabled, updatedBy });

describe.skipIf(process.env.RUN_DB_INTEGRATION !== "1")(
	"deployment-wide flag retention (real Postgres)",
	() => {
		let fixtureOwned: boolean;
		let operatorId: string | undefined;
		let initialPolicy: Awaited<
			ReturnType<typeof getFeatureFlagRetentionPolicy>
		>;

		async function createOperator(): Promise<string> {
			const id = randomUUID();
			await db.user.create({
				data: {
					id,
					email: id + "@example.test",
					emailVerified: true,
					name: "Example operator",
					createdAt: new Date(),
					updatedAt: new Date(),
				},
			});
			operatorId = id;
			return id;
		}

		beforeEach(async () => {
			initialPolicy = await getFeatureFlagRetentionPolicy();
			fixtureOwned = false;
			operatorId = undefined;
			vi.stubEnv("FABRIC_FEATURE_PERSONAL_MEETINGS", "false");
			expect(
				await db.featureFlagOverride.findUnique({ where: { key } }),
			).toBeNull();
			expect(
				await db.featureFlagLifecycle.findUnique({ where: { key } }),
			).toBeNull();
			fixtureOwned = true;
		});

		afterEach(async () => {
			await db.$executeRaw`
				UPDATE "feature_flag_retention_policy"
				SET "retentionDays" = ${initialPolicy.retentionDays}, "revision" = ${initialPolicy.revision}
				WHERE "id" = 'deployment'
			`;
			vi.unstubAllEnvs();
			if (fixtureOwned) {
				await clearFlagOverride(key);
				await db.featureFlagLifecycle.deleteMany({ where: { key } });
			}
			if (operatorId) {
				const id = operatorId;
				await db.$transaction(async (tx) => {
					await tx.$executeRaw`SET LOCAL app.audit_allow_delete = 'on'`;
					await tx.auditLog.deleteMany({
						where: {
							action: {
								in: [
									"featureFlag.cleanupExemptionUpdated",
									"featureFlag.retentionPolicyUpdated",
									"featureFlag.updated",
								],
							},
							userId: id,
						},
					});
					await tx.user.delete({ where: { id } });
				});
			}
		});

		it("starts new observation, preserves repeat saves, and clears the age on off", async () => {
			await writeValue(true);
			const first = (await readState()).enabledSince;
			expect(first).toBeInstanceOf(Date);
			expect(first?.getTime()).toBeGreaterThan(Date.now() - 60_000);

			const observed = new Date("2000-01-01T00:00:00Z");
			await db.featureFlagLifecycle.update({
				where: { key },
				data: { enabledSince: observed },
			});
			await writeValue(true);
			expect((await readState()).enabledSince).toEqual(observed);

			await writeValue(false);
			expect((await readState()).enabledSince).toBeNull();

			await writeValue(true);
			expect((await readState()).enabledSince?.getTime()).toBeGreaterThan(
				observed.getTime(),
			);
		});

		it("uses one persisted policy for prompts and warnings and rejects an old policy confirmation", async () => {
			await expect(
				setFeatureFlagRetentionPolicy(30, randomUUID()),
			).rejects.toThrow();
			expect(await getFeatureFlagRetentionPolicy()).toEqual(
				initialPolicy,
			);
			const actor = await createOperator();
			await writeValue(true);
			const enabledSince = new Date(Date.now() - 31 * 86_400_000);
			await db.featureFlagLifecycle.update({
				where: { key },
				data: { enabledSince },
			});
			expect(await markDueFeatureFlagCleanupPrompts()).toEqual({
				count: 0,
				marked: [],
			});
			const policy = await setFeatureFlagRetentionPolicy(30, actor);
			expect(await setFeatureFlagRetentionPolicy(30, actor)).toEqual(
				policy,
			);
			expect(await markDueFeatureFlagCleanupPrompts()).toEqual({
				count: 1,
				marked: [{ key, enabledSince }],
			});
			expect(await listFeatureFlagCleanupsAwaitingProposal(10)).toEqual([
				{ key, enabledSince },
			]);
			expect(
				await linkFeatureFlagCleanupProposal(
					{ key, enabledSince },
					"example_proposal",
				),
			).toBe(true);
			expect(
				await linkFeatureFlagCleanupProposal(
					{ key, enabledSince },
					"example_duplicate",
				),
			).toBe(false);
			expect(await listFeatureFlagCleanupsAwaitingProposal(10)).toEqual(
				[],
			);
			expect((await readState()).cleanupProposalId).toBe(
				"example_proposal",
			);
			const prompted = (await readState()).cleanupPromptedAt;
			const challenge = await setFlagOverride({
				key,
				enabled: false,
				updatedBy,
				confirmation: {},
			});
			expect(challenge).toMatchObject({
				kind: "confirm",
				retentionDays: 30,
				policyRevision: policy.revision,
			});
			await setFeatureFlagRetentionPolicy(45, actor);
			expect(
				await setFlagOverride({
					key,
					enabled: false,
					updatedBy,
					confirmation: { enabledSince: enabledSince.toISOString() },
					confirmedPolicyRevision: policy.revision,
				}),
			).toEqual({ kind: "stale" });
			expect((await readState()).cleanupPromptedAt).toEqual(prompted);
			expect(
				await db.featureFlagOverride.findUnique({ where: { key } }),
			).toMatchObject({ enabled: true });
			expect(
				await db.auditLog.count({
					where: {
						action: "featureFlag.retentionPolicyUpdated",
						userId: actor,
					},
				}),
			).toBe(2);
			await expect(
				setFeatureFlagRetentionPolicy(0, actor),
			).rejects.toThrow("between 1 and 3650");
			await expect(
				setFeatureFlagRetentionPolicy(1.5, actor),
			).rejects.toThrow("between 1 and 3650");
		});

		it("adopts an inherited value once and never replaces an existing operator override", async () => {
			const actor = await createOperator();
			vi.stubEnv("FABRIC_FEATURE_PERSONAL_MEETINGS", "true");
			expect(await adoptInheritedFlag(key, false, actor, false)).toBe(
				false,
			);
			expect(await adoptInheritedFlag(key, true, actor, false)).toBe(
				false,
			);
			await expect(
				adoptInheritedFlag(key, true, randomUUID(), true),
			).rejects.toThrow();
			expect(
				await db.featureFlagOverride.findUnique({ where: { key } }),
			).toBeNull();
			const outcomes = await Promise.all([
				adoptInheritedFlag(key, true, actor, true),
				adoptInheritedFlag(key, true, actor, true),
			]);
			expect(outcomes.sort()).toEqual([false, true]);
			expect((await readState()).enabledSince?.getTime()).toBeGreaterThan(
				Date.now() - 60_000,
			);
			const audit = await db.auditLog.findMany({
				where: { action: "featureFlag.updated", userId: actor },
			});
			expect(audit).toHaveLength(1);
			expect(audit[0].metadata).toMatchObject({
				workerValueAttestation: true,
				verificationSource: "operator-attestation",
			});
			expect(
				await adoptInheritedFlag(
					"FEATURE_FLAG_RETENTION",
					false,
					actor,
					false,
				),
			).toBe(false);
			expect(
				await adoptInheritedFlag(
					"LIVING_DOCS_REFRESH_SWEEP",
					false,
					actor,
					false,
				),
			).toBe(false);
		});

		it("creates one prompt at day 60 and restarts the cleanup window on unexempt", async () => {
			await writeValue(true);
			const start = (await readState()).enabledSince?.getTime();
			if (start === undefined) {
				throw new Error("Expected an observed enable time");
			}
			await markDueFeatureFlagCleanupPrompts(
				new Date(start + retentionMs - 1),
			);
			expect((await readState()).cleanupPromptedAt).toBeNull();

			const dueAt = new Date(start + retentionMs);
			await markDueFeatureFlagCleanupPrompts(dueAt);
			await markDueFeatureFlagCleanupPrompts(
				new Date(dueAt.getTime() + 1000),
			);
			expect((await readState()).cleanupPromptedAt).toEqual(dueAt);

			await expect(
				setFeatureFlagCleanupExemption(key, true, randomUUID()),
			).rejects.toThrow();
			expect(await readState()).toMatchObject({
				doNotAutoRemove: false,
				cleanupPromptedAt: dueAt,
			});

			await db.featureFlagLifecycle.update({
				where: { key },
				data: { cleanupProposalId: "example_proposal" },
			});
			const actorId = await createOperator();
			await setFeatureFlagCleanupExemption(key, true, actorId);
			expect((await readState()).cleanupProposalId).toBeNull();
			const events = await db.auditLog.findMany({
				where: {
					action: "featureFlag.cleanupExemptionUpdated",
					resourceId: key,
					userId: actorId,
				},
			});
			expect(events).toHaveLength(1);
			expect(events[0]).toMatchObject({
				organizationId: null,
				resourceType: "featureFlag",
				metadata: { doNotAutoRemove: true },
			});
			await markDueFeatureFlagCleanupPrompts(dueAt);
			expect((await readState()).cleanupPromptedAt).toBeNull();

			await setFeatureFlagCleanupExemption(key, false, actorId);
			const resumed = (await readState()).exemptionClearedAt?.getTime();
			if (resumed === undefined) {
				throw new Error(
					"Expected a fresh cleanup window after unexempting",
				);
			}
			await setFeatureFlagCleanupExemption(key, false, actorId);
			expect((await readState()).exemptionClearedAt?.getTime()).toBe(
				resumed,
			);
			await markDueFeatureFlagCleanupPrompts(
				new Date(resumed + retentionMs - 1),
			);
			expect((await readState()).cleanupPromptedAt).toBeNull();
			await markDueFeatureFlagCleanupPrompts(
				new Date(resumed + retentionMs),
			);
			expect((await readState()).cleanupPromptedAt).not.toBeNull();
		});

		it.each([
			"PROJECT_READINESS",
			"AI_RECOMMENDED_LIFECYCLE",
			"ROADMAP_RECOMMENDATIONS",
		] as const)(
			"makes %s eligible when its observed enable interval reaches day 60",
			async (recentKey) => {
				const where = { key: recentKey };
				const observedAt = new Date("2000-01-01T00:00:00Z");
				expect(await db.featureFlagOverride.count({ where })).toBe(0);
				expect(await db.featureFlagLifecycle.count({ where })).toBe(0);
				expect(
					await db.organizationFeatureFlagOverride.count({ where }),
				).toBe(0);
				// The sweep scans every flag, so keep the cutoff before other fixtures.
				expect(
					await db.featureFlagLifecycle.count({
						where: { enabledSince: { lte: observedAt } },
					}),
				).toBe(0);

				await db.featureFlagOverride.create({
					data: { key: recentKey, enabled: true, updatedBy },
				});
				try {
					await db.featureFlagLifecycle.update({
						where,
						data: { enabledSince: observedAt },
					});
					const readPromptTime = async () => {
						const { cleanupPromptedAt } =
							await db.featureFlagLifecycle.findUniqueOrThrow({
								where,
								select: { cleanupPromptedAt: true },
							});
						return cleanupPromptedAt;
					};
					const dueAt = new Date(observedAt.getTime() + retentionMs);
					await markDueFeatureFlagCleanupPrompts(
						new Date(dueAt.getTime() - 1),
					);
					expect(await readPromptTime()).toBeNull();

					await markDueFeatureFlagCleanupPrompts(dueAt);
					expect(await readPromptTime()).toEqual(dueAt);
				} finally {
					await clearFlagOverride(recentKey);
					await db.featureFlagLifecycle.deleteMany({ where });
				}
			},
		);

		it("prompts for an aged global override after its organization settings are cleared", async () => {
			const globalKey = "CLI_CONNECTION_NUDGE";
			const keys = [
				globalKey,
				"FEATURE_FLAG_RETENTION",
				"PUBLISHING_SUITE",
				"PUBLISHING_SUITE_BETA_LABEL",
			] as const;
			const where = { key: { in: [...keys] } };
			expect(await db.featureFlagOverride.count({ where })).toBe(0);
			expect(await db.featureFlagLifecycle.count({ where })).toBe(0);
			expect(
				await db.organizationFeatureFlagOverride.count({
					where: { key: globalKey },
				}),
			).toBe(0);

			const organizationId = randomUUID();
			await db.organization.create({
				data: {
					id: organizationId,
					slug: organizationId,
					name: "Example retirement test organization",
					createdAt: new Date(),
				},
			});
			try {
				for (const flag of keys) {
					await setFlagOverride({
						key: flag,
						enabled: true,
						updatedBy,
					});
				}
				const orgOverride = {
					key: globalKey,
					organizationId,
				} satisfies Parameters<typeof clearOrgFlagOverride>[0];
				const due = new Date(Date.now() + retentionMs + 86_400_000);
				const readPrompts = () =>
					db.featureFlagLifecycle.findMany({
						where: { ...where, cleanupPromptedAt: { not: null } },
						select: { key: true, cleanupPromptedAt: true },
					});
				for (const enabled of [false, true]) {
					await setOrgFlagOverride({
						...orgOverride,
						enabled,
						updatedBy,
					});
					await markDueFeatureFlagCleanupPrompts(due);
					expect(await readPrompts()).toEqual([]);
				}

				await clearOrgFlagOverride(orgOverride);
				await markDueFeatureFlagCleanupPrompts(due);
				expect(await readPrompts()).toEqual([
					{ key: globalKey, cleanupPromptedAt: due },
				]);

				await setOrgFlagOverride({
					...orgOverride,
					enabled: true,
					updatedBy,
				});
				expect(await getFeatureFlagLifecycleStates()).toContainEqual(
					expect.objectContaining({
						key: globalKey,
						cleanupPromptedAt: due,
						hasOrganizationOverrides: true,
					}),
				);
			} finally {
				for (const flag of keys) {
					await clearFlagOverride(flag);
				}
				await db.featureFlagLifecycle.deleteMany({ where });
				await db.organization.delete({ where: { id: organizationId } });
			}
		});

		it("checks disable confirmation and preserves exemptions on reset", async () => {
			await writeValue(true);
			const disable = {
				key,
				enabled: false,
				updatedBy,
				confirmation: {},
			} satisfies Parameters<typeof setFlagOverride>[0];
			expect(await setFlagOverride(disable)).toBeUndefined();
			await writeValue(true);
			const enabledSince = new Date(Date.now() - retentionMs - 1000);
			await db.featureFlagLifecycle.update({
				where: { key },
				data: { enabledSince },
			});
			await setFeatureFlagCleanupExemption(
				key,
				true,
				await createOperator(),
			);

			expect(await setFlagOverride(disable)).toEqual({
				kind: "confirm",
				enabledSince: enabledSince.toISOString(),
				retentionDays: 60,
				policyRevision: initialPolicy.revision,
			});
			expect(
				await clearFlagOverride(key, {
					enabledSince: new Date(0).toISOString(),
				}),
			).toEqual({ kind: "stale" });
			expect(await clearFlagOverride(key, {})).toEqual({
				kind: "confirm",
				enabledSince: enabledSince.toISOString(),
				retentionDays: 60,
				policyRevision: initialPolicy.revision,
			});
			expect(
				await db.featureFlagOverride.findUnique({ where: { key } }),
			).toMatchObject({
				enabled: true,
			});

			const confirmation = { enabledSince: enabledSince.toISOString() };
			expect(await clearFlagOverride(key, confirmation)).toBeUndefined();
			expect(
				await db.featureFlagOverride.findUnique({ where: { key } }),
			).toBeNull();
			expect(await readState()).toMatchObject({
				doNotAutoRemove: true,
				enabledSince: null,
				cleanupPromptedAt: null,
			});

			await writeValue(true);
			expect(await clearFlagOverride(key, confirmation)).toEqual({
				kind: "stale",
			});
			expect(
				await db.featureFlagOverride.findUnique({ where: { key } }),
			).toMatchObject({
				enabled: true,
			});
		});

		it("tracks organization intervals across direct writes, repeat saves, off/on and deletion", async () => {
			const orgKey = "CLI_CONNECTION_NUDGE";
			const organizationId = randomUUID();
			await db.organization.create({
				data: {
					id: organizationId,
					slug: organizationId,
					name: "Example organization retention fixture",
					createdAt: new Date(),
				},
			});
			const input = { key: orgKey, organizationId, updatedBy } as const;
			const where = {
				key_organizationId: { key: orgKey, organizationId },
			};
			const read = () =>
				db.organizationFeatureFlagOverride.findUniqueOrThrow({ where });
			try {
				await db.organizationFeatureFlagOverride.create({
					data: { ...input, enabled: true },
				});
				expect((await read()).enabledSince?.getTime()).toBeGreaterThan(
					Date.now() - 60_000,
				);
				const observed = new Date("2000-01-01T00:00:00Z");
				await db.organizationFeatureFlagOverride.update({
					where,
					data: { enabledSince: observed },
				});
				await setOrgFlagOverride({ ...input, enabled: true });
				expect((await read()).enabledSince).toEqual(observed);
				await db.$executeRaw`
					UPDATE "organization_feature_flag_override" SET "enabled" = false
					WHERE "key" = ${orgKey} AND "organizationId" = ${organizationId}
				`;
				expect((await read()).enabledSince).toBeNull();
				await setOrgFlagOverride({ ...input, enabled: true });
				expect((await read()).enabledSince?.getTime()).toBeGreaterThan(
					observed.getTime(),
				);
				await clearOrgFlagOverride(input);
				expect(
					await db.organizationFeatureFlagOverride.findUnique({
						where,
					}),
				).toBeNull();
				await setOrgFlagOverride({ ...input, enabled: false });
				expect((await read()).enabledSince).toBeNull();
			} finally {
				await db.organization.delete({ where: { id: organizationId } });
			}
		});

		it("invalidates an organization warning when the deployment policy changes", async () => {
			const organizationId = randomUUID();
			const actor = await createOperator();
			const orgKey = "CLI_CONNECTION_NUDGE";
			await db.organization.create({
				data: {
					id: organizationId,
					slug: organizationId,
					name: "Example policy fixture",
					createdAt: new Date(),
				},
			});
			try {
				await setFeatureFlagRetentionPolicy(30, actor);
				const input = {
					key: orgKey,
					organizationId,
					updatedBy: actor,
				} as const;
				await setOrgFlagOverride({ ...input, enabled: true });
				const where = {
					key_organizationId: { key: orgKey, organizationId },
				};
				await db.organizationFeatureFlagOverride.update({
					where,
					data: {
						enabledSince: new Date(Date.now() - 31 * 86_400_000),
					},
				});
				const challenge = await setOrgFlagOverride({
					...input,
					enabled: false,
					confirmation: {},
				});
				if (challenge?.kind !== "confirm") {
					throw new Error("Expected an organization policy warning");
				}
				expect(challenge.retentionDays).toBe(30);
				await setFeatureFlagRetentionPolicy(45, actor);
				expect(
					await setOrgFlagOverride({
						...input,
						enabled: false,
						confirmation: { enabledSince: challenge.enabledSince },
					}),
				).toEqual({ kind: "stale" });
				expect(
					await db.organizationFeatureFlagOverride.findUnique({
						where,
					}),
				).toMatchObject({ enabled: true });
			} finally {
				await db.organization.delete({ where: { id: organizationId } });
			}
		});

		it("checks organization disable age and confirmation within the exact organization", async () => {
			const orgKey = "CLI_CONNECTION_NUDGE";
			vi.stubEnv("FABRIC_FEATURE_CLI_CONNECTION_NUDGE", "false");
			expect(
				await db.featureFlagOverride.count({ where: { key: orgKey } }),
			).toBe(0);
			const organizationIds = [randomUUID(), randomUUID()];
			await db.organization.createMany({
				data: organizationIds.map((id) => ({
					id,
					slug: id,
					name: "Example scoped warning fixture",
					createdAt: new Date(),
				})),
			});
			const organizationId = organizationIds[0];
			const input = { key: orgKey, organizationId, updatedBy } as const;
			const where = {
				key_organizationId: { key: orgKey, organizationId },
			};
			const read = () =>
				db.organizationFeatureFlagOverride.findUniqueOrThrow({ where });
			const since = new Date(Date.now() - retentionMs - 1000);
			const disable = { ...input, enabled: false, confirmation: {} };
			try {
				for (const id of organizationIds) {
					await setOrgFlagOverride({
						...input,
						organizationId: id,
						enabled: true,
					});
				}
				await db.organizationFeatureFlagOverride.updateMany({
					where: {
						key: orgKey,
						organizationId: { in: organizationIds },
					},
					data: { enabledSince: since },
				});
				const challenge = await setOrgFlagOverride(disable);
				if (challenge?.kind !== "confirm") {
					throw new Error(
						"Expected an organization disable confirmation",
					);
				}
				const token = challenge.enabledSince;
				expect(token).toMatch(/^[a-f0-9]{64}$/);
				expect((await read()).enabled).toBe(true);
				const clearChallenge = await clearOrgFlagOverride({
					...input,
					confirmation: {},
				});
				if (clearChallenge?.kind !== "confirm") {
					throw new Error(
						"Expected an organization clear confirmation",
					);
				}
				expect(clearChallenge.enabledSince).not.toBe(token);
				expect(
					await clearOrgFlagOverride({
						...input,
						confirmation: { enabledSince: token },
					}),
				).toEqual({ kind: "stale" });
				expect(
					await setOrgFlagOverride({
						...disable,
						organizationId: organizationIds[1],
						confirmation: { enabledSince: token },
					}),
				).toEqual({ kind: "stale" });
				const otherKey = "PUBLISHING_SUITE";
				await setOrgFlagOverride({
					...input,
					key: otherKey,
					enabled: true,
				});
				await db.organizationFeatureFlagOverride.update({
					where: {
						key_organizationId: { key: otherKey, organizationId },
					},
					data: { enabledSince: since },
				});
				expect(
					await setOrgFlagOverride({
						...disable,
						key: otherKey,
						confirmation: { enabledSince: token },
					}),
				).toEqual({ kind: "stale" });
				expect(
					await setOrgFlagOverride({
						...disable,
						confirmation: { enabledSince: token },
					}),
				).toBeUndefined();
				expect((await read()).enabled).toBe(false);
				await db.organizationFeatureFlagOverride.update({
					where: {
						key_organizationId: {
							key: orgKey,
							organizationId: organizationIds[1],
						},
					},
					data: { enabledSince: new Date() },
				});
				expect(
					await setOrgFlagOverride({
						...disable,
						organizationId: organizationIds[1],
					}),
				).toBeUndefined();
				await setOrgFlagOverride({ ...input, enabled: true });
				expect(
					await clearOrgFlagOverride({
						...input,
						confirmation: {
							enabledSince: clearChallenge.enabledSince,
						},
					}),
				).toEqual({ kind: "stale" });
				await db.organizationFeatureFlagOverride.update({
					where,
					data: { enabledSince: null },
				});
				expect(await setOrgFlagOverride(disable)).toBeUndefined();
				await setOrgFlagOverride({ ...input, enabled: true });
				await db.organizationFeatureFlagOverride.update({
					where,
					data: { enabledSince: since },
				});
				vi.stubEnv("FABRIC_FEATURE_CLI_CONNECTION_NUDGE", "true");
				expect(
					await clearOrgFlagOverride({ ...input, confirmation: {} }),
				).toBeUndefined();
				await setOrgFlagOverride({ ...input, enabled: true });
				await db.organizationFeatureFlagOverride.update({
					where,
					data: { enabledSince: since },
				});
				vi.stubEnv("FABRIC_FEATURE_CLI_CONNECTION_NUDGE", "false");
				expect(
					await clearOrgFlagOverride({
						...input,
						confirmation: {
							enabledSince: clearChallenge.enabledSince,
						},
					}),
				).toBeUndefined();
				expect(
					await db.organizationFeatureFlagOverride.findUnique({
						where,
					}),
				).toBeNull();
			} finally {
				await db.organization.deleteMany({
					where: { id: { in: organizationIds } },
				});
			}
		});
	},
);
