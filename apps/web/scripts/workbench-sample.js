import en from "../../../packages/i18n/translations/en.json";

// Synthetic transport and project data for the visual check.
const head = "b".repeat(40);
const base = "a".repeat(40);
const criteria = [
	"When a contractor requests 120 bundles and the branch has 85, return 85 available and a shortfall of 35.",
	"Cap the pickup quantity at the amount requested.",
	"Handle a request for zero bundles without changing inventory.",
	"Reject negative amounts and preserve the existing tests.",
	"Only the availability function and its tests changed.",
].map((text, i) => ({
	id: `AC-${i + 1}`,
	text,
	checks:
		i === 4
			? []
			: [
					{
						command:
							i === 0
								? "check FABRIC_OUTCOME_V1 sample"
								: "python -m unittest",
						timeoutSeconds: 60,
						cwd: ".",
					},
				],
}));
const row = {
	id: "first",
	organizationId: "org",
	projectId: "project",
	storyId: "story",
	provider: "LOOP",
	status: "COMPLETED",
	createdAt: new Date(1700000000000),
	updatedAt: new Date(1700000620000),
	events: [
		{ eventType: "loop_submitted", createdAt: new Date(1700000016000) },
		{
			eventType: "loop_decision",
			payloadJson: { state: "sent", decision: "approve" },
			createdAt: new Date(1700000231000),
		},
	],
	pullRequestNumber: 15,
	repositoryOwner: "example",
	repositoryName: "stock",
	pullRequestUrl: "https://github.com/example/stock/pull/15",
	providerMetadata: {
		executionTarget: {
			kind: "FABRIC_LOOP",
			connectionId: "runner",
			name: "Office laptop",
		},
		loop: {
			state: "done",
			revision: 1,
			attempts: ["planner", "builder", "reviewer"].map((role, i) => ({
				role,
				number: 1,
				state: "succeeded",
				durationMs: [84000, 215000, 70000][i],
			})),
			head,
			base,
			criteria,
		},
	},
	loopEvidence: {
		head,
		summary: { total: 5, verified: 4 },
		criteria: criteria.map((c, i) => ({
			id: c.id,
			status: i === 4 ? "judged" : "verified",
			checks: c.checks.map(() => ({
				ok: true,
				tail:
					i === 0
						? `FABRIC_OUTCOME_V1 ${JSON.stringify({ caption: "120 bundles requested", first: 85, second: 35, firstLabel: "ready", secondLabel: "short", description: "The remaining 35 need sourcing." })}`
						: "",
			})),
		})),
		checks: [],
		findings: [],
	},
};
export const orpcClient = {
	codingRuns: {
		list: async () => [row],
		get: async ({ comparison }) =>
			comparison
				? {
						...row,
						loopComparison:
							!comparison.headOnly && location.hash !== "#changed"
								? {
										state: "ready",
										head,
										base,
										files: [
											{
												path: "src/availability.ts",
												status: "modified",
												additions: 1,
												deletions: 1,
												patch: `@@ -1 +1 @@\n-return requested;\n+return Math.min(requested, available); // ${"Long line ".repeat(12)}`,
											},
											{
												path: "icon.png",
												status: "added",
												additions: 0,
												deletions: 0,
												patch: null,
											},
										],
									}
								: {
										state:
											location.hash === "#changed"
												? "changed"
												: "current",
										head,
									},
					}
				: row,
		remoteServers: {
			list: async () => ({
				enabled: true,
				guidedPairing: true,
				bridgeEnabled: false,
				loopEnabled: true,
				servers: [
					{
						id: "runner",
						scope: "PRIVATE",
						kind: "FABRIC_LOOP",
						ownedByCaller: true,
						name: "Office laptop",
						url: "https://loop-relay.invalid",
						lastContactAt: new Date(1700000620000).toISOString(),
					},
				],
			}),
			readiness: async () => ({
				available: true,
				ready: true,
				canDispatch: true,
				checks: [],
				capacity: { available: 2, limit: 4 },
			}),
		},
	},
};
export const useOrganizationContext = () => ({
	organizationId: "org",
	basePath: "/app/example",
	isOrgContext: true,
});
export const useSeededGuestFlag = () => false;
export const useTranslations = (namespace) => (key) =>
	namespace === "workItemActions" ? en.workItemActions[key] : key;
