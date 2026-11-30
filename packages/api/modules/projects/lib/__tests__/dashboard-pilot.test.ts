import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
	access: vi.fn(),
	project: vi.fn(),
	membership: vi.fn(),
	credential: vi.fn(),
	resolve: vi.fn(),
	fetch: vi.fn(),
	model: vi.fn(),
	generate: vi.fn(),
	usage: vi.fn(),
	aggregate: vi.fn(),
	rateLimit: vi.fn(),
}));

vi.mock("@repo/ai", () => ({
	generateText: m.generate,
	getAIModelWithMetadata: m.model,
}));
vi.mock("@repo/database", () => ({
	db: { project: { findFirst: m.project } },
	getCredentialMetadata: m.credential,
}));
vi.mock("@repo/integrations/credential-manager", () => ({
	normalizeOrigin: (value: string) => new URL(value).origin,
	resolveCredential: m.resolve,
}));
vi.mock("@repo/utils/url-security", () => ({
	PINNED_FETCH_ANY_CONTENT_TYPE: "*/*",
	safeFetchOutboundPinned: m.fetch,
}));
vi.mock("../../../../lib/effective-project-permissions", () => ({
	resolveEffectiveProjectPermissions: m.access,
}));
vi.mock("../../../../orpc/procedures", () => ({
	Permissions: { CONTEXT_READ: "context:read" },
	enforceAiRateLimit: m.rateLimit,
}));
vi.mock("../../../organizations/lib/membership", () => ({
	verifyOrganizationMembership: m.membership,
}));

import {
	type DashboardDraftKind,
	dashboardPilotDraftInputSchema,
	generateDashboardPilotDraft,
	getDashboardPilotStatus,
} from "../dashboard-pilot";

const input = { projectId: "example-project", organizationId: "example-org" };
const userId = "example-user";
const privateDraftKinds = [
	"report",
	"requirements",
] satisfies DashboardDraftKind[];
const binding = {
	...input,
	userId,
	credentialId: "example-credential",
	endpoint: "https://metrics.example.com/v1/metrics",
	datasetId: "example-dataset",
};
const credential = {
	id: binding.credentialId,
	organizationId: input.organizationId,
	userId,
	sharing: "PRIVATE",
	provider: "CUSTOM",
	scopes: ["metrics:read"],
	principal: "USER",
	kind: "API_KEY",
	status: "ACTIVE",
	expiresAt: null,
	origin: "https://metrics.example.com",
	generation: 1,
};

beforeEach(() => {
	vi.resetAllMocks();
	vi.stubEnv("FABRIC_PROTECTED_DASHBOARD_PILOT", JSON.stringify(binding));
	m.access.mockResolvedValue({
		permissions: ["context:read"],
		source: "project-member",
		organizationId: input.organizationId,
		isVisible: true,
	});
	m.project.mockResolvedValue({ id: input.projectId });
	m.membership.mockResolvedValue({ organization: { deletedAt: null } });
	m.credential.mockResolvedValue(credential);
	m.resolve.mockResolvedValue({
		ok: true,
		value: { credential, token: "example-token" },
	});
	m.model.mockResolvedValue({
		model: "example-model",
		trackUsage: m.usage,
		recordAggregateUsage: m.aggregate,
	});
	m.generate.mockResolvedValue({
		text: "The dashboard recorded 42 views in the last 24 hours.",
		usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
	});
	m.fetch.mockImplementation(async (url: URL) => {
		return Response.json({
			datasetId: url.searchParams.get("datasetId"),
			windowStart: url.searchParams.get("windowStart"),
			windowEnd: url.searchParams.get("windowEnd"),
			asOf: url.searchParams.get("windowEnd"),
			metrics: [
				{ datasetId: binding.datasetId, metric: "views", value: 42 },
			],
		});
	});
});

afterEach(() => vi.unstubAllEnvs());

describe("Private protected dashboard draft", () => {
	it("defaults signed-in draft input to summary and validates private kinds", () => {
		expect(dashboardPilotDraftInputSchema.parse(input)).toEqual({
			...input,
			kind: "summary",
		});
		for (const kind of privateDraftKinds) {
			expect(
				dashboardPilotDraftInputSchema.parse({ ...input, kind }).kind,
			).toBe(kind);
		}
		expect(
			dashboardPilotDraftInputSchema.safeParse({
				...input,
				kind: "export",
			}).success,
		).toBe(false);
	});

	it.each(privateDraftKinds)(
		"uses the public API model route for a private %s draft",
		async (kind) => {
			expect(
				await generateDashboardPilotDraft(
					input,
					userId,
					"public-api",
					kind,
				),
			).toMatchObject({ status: "ready" });
			expect(m.model).toHaveBeenCalledWith(
				{ taskType: "SIMPLE", usageLogging: "aggregate" },
				{
					...input,
					userId,
					planEligible: false,
					jobType: "public-api",
				},
			);
		},
	);

	it("refuses client destinations and unresolved organization contexts", async () => {
		const destinationInput = {
			...input,
			endpoint: "https://another.example.com",
		};
		await expect(
			generateDashboardPilotDraft(destinationInput, userId),
		).rejects.toThrow();
		await expect(
			generateDashboardPilotDraft(
				{ ...input, organizationId: "" },
				userId,
			),
		).rejects.toThrow();
		expect(m.access).not.toHaveBeenCalled();
		expect(m.fetch).not.toHaveBeenCalled();
	});

	it("keeps an unconfigured or differently bound source hidden", async () => {
		vi.stubEnv("FABRIC_PROTECTED_DASHBOARD_PILOT", "");
		expect(await getDashboardPilotStatus(input, userId)).toEqual({
			status: "disabled",
		});
		vi.stubEnv(
			"FABRIC_PROTECTED_DASHBOARD_PILOT",
			JSON.stringify({ ...binding, userId: "another-user" }),
		);
		expect(await generateDashboardPilotDraft(input, userId)).toEqual({
			status: "disabled",
		});
		expect(m.credential).not.toHaveBeenCalled();
		expect(m.fetch).not.toHaveBeenCalled();
	});

	it.each([
		{ organizationId: "another-org" },
		{ isVisible: false },
		{ organizationDeleted: true },
		{ source: "none" },
	])(
		"refuses current project access %j before credentials or provider calls",
		async (patch) => {
			m.access.mockResolvedValue({
				permissions: ["context:read"],
				source: "project-member",
				organizationId: input.organizationId,
				...patch,
			});
			await expect(
				generateDashboardPilotDraft(input, userId),
			).rejects.toMatchObject({
				code: "NOT_FOUND",
			});
			expect(m.credential).not.toHaveBeenCalled();
			expect(m.fetch).not.toHaveBeenCalled();
		},
	);

	it("requires the current effective context permission and active membership", async () => {
		m.access.mockResolvedValue({
			permissions: [],
			source: "project-member",
			organizationId: input.organizationId,
		});
		await expect(
			generateDashboardPilotDraft(input, userId),
		).rejects.toMatchObject({
			code: "FORBIDDEN",
		});
		m.access.mockResolvedValue({
			permissions: ["context:read"],
			source: "project-member",
			organizationId: input.organizationId,
		});
		m.membership.mockResolvedValue(null);
		await expect(
			generateDashboardPilotDraft(input, userId),
		).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		expect(m.resolve).not.toHaveBeenCalled();
	});

	it.each([
		{ userId: "another-user" },
		{ organizationId: "another-org" },
		{ sharing: "ORGANIZATION" },
		{ status: "REVOKED" },
		{ status: "NEEDS_REAUTH" },
		{ scopes: [] },
		{ expiresAt: new Date(0) },
		{ origin: "https://another.example.com" },
	])("requires reconnect for ineligible credential %j", async (patch) => {
		m.credential.mockResolvedValue({ ...credential, ...patch });
		expect(await generateDashboardPilotDraft(input, userId)).toEqual({
			status: "reconnect",
		});
		expect(m.resolve).not.toHaveBeenCalled();
		expect(m.fetch).not.toHaveBeenCalled();
	});

	it("feeds only validated current metrics to the configured public API model route", async () => {
		const result = await generateDashboardPilotDraft(input, userId);
		expect(result).toMatchObject({
			status: "ready",
			draft: "The dashboard recorded 42 views in the last 24 hours.",
		});
		expect(m.fetch).toHaveBeenCalledWith(
			expect.any(URL),
			expect.objectContaining({
				cache: "no-store",
				headers: {
					Authorization: "Bearer example-token",
					Accept: "application/json",
				},
			}),
			{
				allowedContentTypes: ["*/*"],
				maxBytes: 16 * 1024,
				timeoutMs: 8_000,
				followRedirects: false,
			},
		);
		expect(m.model).toHaveBeenCalledWith(
			{ taskType: "SIMPLE", usageLogging: "aggregate" },
			{ ...input, userId, planEligible: false, jobType: "public-api" },
		);
		expect(m.generate).toHaveBeenCalledWith(
			expect.objectContaining({
				prompt: expect.stringContaining('"value":42'),
				maxOutputTokens: 700,
				maxRetries: 0,
			}),
		);
		expect(m.aggregate).toHaveBeenCalledOnce();
		expect(m.aggregate).toHaveBeenCalledWith({
			usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
			latencyMs: expect.any(Number),
			success: true,
		});
		expect(JSON.stringify(result)).not.toContain("example-token");
		expect(m.usage).toHaveBeenCalledOnce();
	});

	it("qualifies the Azure request count as the sum of reported samples", async () => {
		m.fetch.mockImplementationOnce(async (url: URL) =>
			Response.json({
				datasetId: binding.datasetId,
				windowStart: url.searchParams.get("windowStart"),
				windowEnd: url.searchParams.get("windowEnd"),
				asOf: url.searchParams.get("windowEnd"),
				metrics: [
					{
						datasetId: binding.datasetId,
						metric: "requestCount",
						value: 12,
					},
				],
			}),
		);
		expect(await generateDashboardPilotDraft(input, userId)).toMatchObject({
			status: "ready",
		});
		expect(m.generate).toHaveBeenCalledWith(
			expect.objectContaining({
				instructions: expect.stringContaining(
					"sum of reported Azure Monitor minute buckets",
				),
				prompt: expect.stringContaining(
					'"window":"Azure Monitor minute buckets reported within the last 24 hours"',
				),
			}),
		);
	});

	it("uses the signed-in request's model routing for interactive drafts", async () => {
		expect(
			await generateDashboardPilotDraft(input, userId, "interactive"),
		).toMatchObject({ status: "ready" });
		expect(m.model).toHaveBeenCalledWith(
			{ taskType: "SIMPLE", usageLogging: "aggregate" },
			{ ...input, userId },
		);
	});

	it.each(privateDraftKinds)(
		"drafts a distinct private %s from current source observations",
		async (kind) => {
			m.generate.mockResolvedValue({
				text:
					kind === "report"
						? "Observed dashboard metrics and limitations."
						: "Proposed requirements for review.",
				usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
			});
			const result = await generateDashboardPilotDraft(
				input,
				userId,
				"interactive",
				kind,
			);
			expect(result).toMatchObject({ status: "ready" });
			expect(m.generate).toHaveBeenCalledWith(
				expect.objectContaining({
					instructions: expect.stringContaining(
						kind === "report"
							? "private dashboard report for review"
							: "proposed requirements for review",
					),
					prompt: expect.stringContaining('"value":42'),
					maxOutputTokens: 1_100,
					maxRetries: 0,
				}),
			);
			const instructions = m.generate.mock.calls[0][0].instructions;
			expect(m.generate.mock.calls[0][0].prompt).not.toContain(
				binding.datasetId,
			);
			expect(instructions).toContain("Return plain text");
			expect(instructions).toContain(
				"Do not infer missing values or make causal claims",
			);
			if (kind === "requirements") {
				expect(instructions).toContain(
					"Mark every requirement as a proposal",
				);
				expect(instructions).toContain(
					"Do not invent targets, thresholds",
				);
			}
			expect(m.model).toHaveBeenCalledWith(
				{ taskType: "SIMPLE", usageLogging: "aggregate" },
				{ ...input, userId },
			);
			expect(m.fetch).toHaveBeenCalledOnce();
		},
	);

	it.each(privateDraftKinds)(
		"withholds the private %s when the provider grant is revoked",
		async (kind) => {
			m.fetch.mockResolvedValue(new Response(null, { status: 401 }));
			expect(
				await generateDashboardPilotDraft(
					input,
					userId,
					"interactive",
					kind,
				),
			).toEqual({
				status: "reconnect",
			});
			expect(m.generate).not.toHaveBeenCalled();
		},
	);

	it.each([
		{ status: 401, expected: "reconnect" },
		{ status: 403, expected: "access_removed" },
		{ status: 503, expected: "unavailable" },
	])(
		"withholds all dashboard context for upstream $status",
		async ({ status, expected }) => {
			m.fetch.mockResolvedValue(new Response(null, { status }));
			expect(await generateDashboardPilotDraft(input, userId)).toEqual({
				status: expected,
			});
			expect(m.model).not.toHaveBeenCalled();
		},
	);

	it("rejects a mixed-dataset response before model selection", async () => {
		m.fetch.mockImplementation(async (url: URL) =>
			Response.json({
				datasetId: binding.datasetId,
				windowStart: url.searchParams.get("windowStart"),
				windowEnd: url.searchParams.get("windowEnd"),
				asOf: url.searchParams.get("windowEnd"),
				metrics: [
					{
						datasetId: "another-dataset",
						metric: "views",
						value: 42,
					},
				],
			}),
		);
		expect(await generateDashboardPilotDraft(input, userId)).toEqual({
			status: "unavailable",
		});
		expect(m.model).not.toHaveBeenCalled();
	});

	it("checks credential generation again after model selection", async () => {
		m.model.mockImplementation(async () => {
			m.credential.mockResolvedValue({ ...credential, generation: 2 });
			return {
				model: "example-model",
				trackUsage: m.usage,
				recordAggregateUsage: m.aggregate,
			};
		});
		expect(await generateDashboardPilotDraft(input, userId)).toEqual({
			status: "reconnect",
		});
		expect(m.generate).not.toHaveBeenCalled();
	});

	it("drops a late response after a credential reconnect", async () => {
		m.credential.mockResolvedValueOnce(credential).mockResolvedValue({
			...credential,
			generation: 2,
		});
		expect(await generateDashboardPilotDraft(input, userId)).toEqual({
			status: "reconnect",
		});
		expect(m.generate).not.toHaveBeenCalled();
	});

	it.each(["summary", ...privateDraftKinds] satisfies DashboardDraftKind[])(
		"withholds generated %s text after binding changes during AI generation",
		async (kind) => {
			m.generate.mockImplementation(async () => {
				vi.stubEnv(
					"FABRIC_PROTECTED_DASHBOARD_PILOT",
					JSON.stringify({
						...binding,
						datasetId: "another-dataset",
					}),
				);
				return {
					text: "Private generated text",
					usage: {
						inputTokens: 100,
						outputTokens: 20,
						totalTokens: 120,
					},
				};
			});
			expect(
				await generateDashboardPilotDraft(
					input,
					userId,
					"interactive",
					kind,
				),
			).toEqual({
				status: "reconnect",
			});
		},
	);

	it("sanitizes provider and model errors", async () => {
		m.generate.mockRejectedValue(
			new Error("example-token and private source text"),
		);
		expect(await generateDashboardPilotDraft(input, userId)).toEqual({
			status: "unavailable",
		});
		expect(m.aggregate).toHaveBeenCalledOnce();
		expect(m.aggregate).toHaveBeenCalledWith({
			usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
			latencyMs: expect.any(Number),
			success: false,
			errorMessage: "Dashboard summary generation failed.",
		});
		expect(JSON.stringify(m.aggregate.mock.calls)).not.toContain(
			"example-token",
		);
		expect(JSON.stringify(m.aggregate.mock.calls)).not.toContain(
			"private source text",
		);
		m.fetch.mockRejectedValue(new Error("secret-bearing upstream error"));
		expect(await generateDashboardPilotDraft(input, userId)).toEqual({
			status: "unavailable",
		});
		expect(m.aggregate).toHaveBeenCalledOnce();
	});
});
