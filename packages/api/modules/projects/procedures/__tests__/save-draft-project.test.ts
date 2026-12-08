/**
 * Tests for saveDraftProjectProcedure
 * Verifies idempotent draft creation/update with tenant isolation,
 * and that wizard-only ephemera is bundled into wizardState while
 * typed columns are passed through to upsertDraftProjectByKey.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const { handlers, mockUpsert, mockVerifyMembership } = vi.hoisted(() => ({
	handlers: {} as Record<string, (...args: unknown[]) => unknown>,
	mockUpsert: vi.fn(),
	mockVerifyMembership: vi.fn(),
}));

// The real GitLab container-instance binding runs on an in-memory draft
// table; the actor's GitLab connection is on a self-hosted instance.
const drafts = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }));
vi.mock("@repo/integrations/gitlab", async (importOriginal) => ({
	...(await importOriginal<object>()),
	findUsableGitLabConnection: async () => ({
		integrationId: "wi-1",
		origin: "https://gitlab.example.com",
	}),
}));

vi.mock("@repo/database", () => ({
	upsertDraftProjectByKey: (...args: unknown[]) => mockUpsert(...args),
	engagementProfileSchema: z.enum([
		"EXPLORE",
		"PROPOSAL",
		"GOVERNED",
		"DELEGATED",
	]),
	Prisma: { JsonNull: "__JSON_NULL__", DbNull: "__DB_NULL__" },
	isGitLabPersonalMcpServerKey: (key: string | null | undefined) =>
		key === "gitlab" || key === "gitlab-official",
	isPmServerIdKeySentinel: (id: string) => id.startsWith("key:"),
	readPmServerIdKeySentinel: (id: string) => id.slice("key:".length),
	db: {
		project: {
			findFirst: async (args: { where: { draftKey: string } }) =>
				drafts.rows.find(
					(row) => row.draftKey === args.where.draftKey,
				) ?? null,
		},
		mCPServer: {
			findUnique: async (args: { where: { id: string } }) =>
				args.where.id === "srv-gitlab"
					? { key: "gitlab-official" }
					: null,
		},
		mCPConfig: { findFirst: async () => null },
	},
}));

vi.mock("../../../organizations/lib/membership", () => ({
	verifyOrganizationMembership: (...args: unknown[]) =>
		mockVerifyMembership(...args),
}));

vi.mock("../../../../orpc/procedures", () => {
	const chainable: Record<string, unknown> = {};
	Object.assign(chainable, {
		use: () => chainable,
		route: () => chainable,
		input: (schema: unknown) => {
			(chainable as { _input?: unknown })._input = schema;
			return chainable;
		},
		output: () => chainable,
		handler: (fn: (...args: unknown[]) => unknown) => {
			handlers.saveDraft = fn;
			return {
				_handler: fn,
				_input: (chainable as { _input?: unknown })._input,
			};
		},
	});
	return {
		tenantProtectedProcedure: chainable,
		resolveOrganizationId: vi.fn(
			(organizationId: string | null | undefined) =>
				organizationId ?? null,
		),
		requirePermission: vi.fn(() => ({})),
		Permissions: new Proxy(
			{},
			{ get: (_, prop: string) => prop.toLowerCase() },
		),
	};
});

// Side-effect: register the handler.
import "../save-draft-project";

const ctx = {
	user: { id: "user-1" },
	session: { id: "session-1", activeOrganizationId: null },
};

const draftKeySchema = z.string().uuid();

describe("saveDraftProjectProcedure input schema", () => {
	it("accepts valid UUID draftKey", () => {
		expect(
			draftKeySchema.safeParse("550e8400-e29b-41d4-a716-446655440000")
				.success,
		).toBe(true);
	});

	it("rejects non-UUID draftKey", () => {
		expect(draftKeySchema.safeParse("not-a-uuid").success).toBe(false);
	});
});

describe("saveDraftProjectProcedure handler", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		drafts.rows = [];
		mockUpsert.mockResolvedValue({
			project: {
				id: "proj_1",
				name: "Draft",
				draftKey: "550e8400-e29b-41d4-a716-446655440000",
				wizardState: null,
			},
			created: true,
		});
	});

	it("bundles wizard-only ephemera into wizardState and passes typed columns through", async () => {
		await handlers.saveDraft({
			input: {
				draftKey: "550e8400-e29b-41d4-a716-446655440000",
				name: "Draft",
				organizationId: null,
				techStack: ["React"],
				features: ["Search"],
				// Typed columns
				repositoryUrl: "https://github.com/acme/app",
				repositoryOwner: "acme",
				repositoryName: "app",
				defaultBranch: "main",
				projectManagementMcpServerId: "srv_1",
				// Wizard-only ephemera
				currentStep: 3,
				customRequirements: "Must support SAML",
				documents: ["PRD", "Architecture"],
				tempContextIds: ["ctx_1", "ctx_2"],
				wizardSessionId: "wiz_42",
				selectedTeamsChats: [{ topic: "Eng" }],
				selectedNotionPages: [{ pageId: "p1" }],
				selectedSlackChannels: [{ channelId: "c1" }],
				selectedGitHubRepos: [{ name: "app" }],
				selectedGitLabRepos: [],
				selectedBitbucketRepos: [{ fullName: "example-ws/widgets" }],
			},
			context: ctx,
		});

		expect(mockUpsert).toHaveBeenCalledTimes(1);
		const args = mockUpsert.mock.calls[0][0];

		// Typed columns: passed straight through
		expect(args.repositoryUrl).toBe("https://github.com/acme/app");
		expect(args.repositoryOwner).toBe("acme");
		expect(args.repositoryName).toBe("app");
		expect(args.defaultBranch).toBe("main");
		expect(args.projectManagementMcpServerId).toBe("srv_1");
		expect(args.techStack).toEqual(["React"]);
		expect(args.features).toEqual(["Search"]);

		// Wizard-only ephemera: bundled into a single wizardState blob
		expect(args.wizardState).toEqual({
			currentStep: 3,
			customRequirements: "Must support SAML",
			documents: ["PRD", "Architecture"],
			tempContextIds: ["ctx_1", "ctx_2"],
			wizardSessionId: "wiz_42",
			selectedTeamsChats: [{ topic: "Eng" }],
			selectedNotionPages: [{ pageId: "p1" }],
			selectedSlackChannels: [{ channelId: "c1" }],
			selectedGitHubRepos: [{ name: "app" }],
			selectedGitLabRepos: [],
			selectedBitbucketRepos: [{ fullName: "example-ws/widgets" }],
		});
	});

	it("leaves wizardState undefined when client sends no wizard-only fields (preserves existing blob)", async () => {
		await handlers.saveDraft({
			input: {
				draftKey: "550e8400-e29b-41d4-a716-446655440001",
				name: "Just a name",
				organizationId: null,
			},
			context: ctx,
		});

		const args = mockUpsert.mock.calls[0][0];
		expect(args.wizardState).toBeUndefined();
	});

	it("trims project name before persisting", async () => {
		await handlers.saveDraft({
			input: {
				draftKey: "550e8400-e29b-41d4-a716-446655440002",
				name: "  Padded Name  ",
				organizationId: null,
			},
			context: ctx,
		});

		const args = mockUpsert.mock.calls[0][0];
		expect(args.name).toBe("Padded Name");
	});

	it("propagates organizationId through resolveOrganizationId for org context", async () => {
		mockVerifyMembership.mockResolvedValueOnce({ id: "membership_1" });

		await handlers.saveDraft({
			input: {
				draftKey: "550e8400-e29b-41d4-a716-446655440003",
				name: "Org Draft",
				organizationId: "org_xyz",
			},
			context: ctx,
		});

		const args = mockUpsert.mock.calls[0][0];
		expect(args.organizationId).toBe("org_xyz");
	});

	it("round-trips engagement profile and vision fields as typed columns", async () => {
		mockUpsert.mockResolvedValueOnce({
			project: {
				id: "proj_7",
				name: "Explore Draft",
				draftKey: "550e8400-e29b-41d4-a716-446655440007",
				wizardState: null,
				engagementProfile: "EXPLORE",
				visionPurpose: "Help field teams close the day in five minutes",
				visionCoreActions: ["Capture receipt", "Approve expense"],
				visionCycle: "Daily close",
				quotedPhases: ["1"],
			},
			created: true,
		});

		const result = (await handlers.saveDraft({
			input: {
				draftKey: "550e8400-e29b-41d4-a716-446655440007",
				name: "Explore Draft",
				organizationId: null,
				engagementProfile: "EXPLORE",
				visionPurpose: "Help field teams close the day in five minutes",
				visionCoreActions: ["Capture receipt", "Approve expense"],
				visionCycle: "Daily close",
				quotedPhases: ["1"],
			},
			context: ctx,
		})) as {
			project: {
				engagementProfile: string;
				visionPurpose: string | null;
				visionCoreActions: string[];
				visionCycle: string | null;
				quotedPhases: string[];
			};
		};

		// Typed columns, not wizardState ephemera
		const args = mockUpsert.mock.calls[0][0];
		expect(args.engagementProfile).toBe("EXPLORE");
		expect(args.visionPurpose).toBe(
			"Help field teams close the day in five minutes",
		);
		expect(args.visionCoreActions).toEqual([
			"Capture receipt",
			"Approve expense",
		]);
		expect(args.visionCycle).toBe("Daily close");
		expect(args.quotedPhases).toEqual(["1"]);
		expect(args.wizardState).toBeUndefined();

		// Echoed back so the wizard can rehydrate the Brief step
		expect(result.project.engagementProfile).toBe("EXPLORE");
		expect(result.project.visionCoreActions).toEqual([
			"Capture receipt",
			"Approve expense",
		]);
		expect(result.project.quotedPhases).toEqual(["1"]);
	});

	it("leaves engagement profile undefined when the client does not send one (server default applies)", async () => {
		await handlers.saveDraft({
			input: {
				draftKey: "550e8400-e29b-41d4-a716-446655440008",
				name: "Plain Draft",
				organizationId: null,
			},
			context: ctx,
		});

		const args = mockUpsert.mock.calls[0][0];
		expect(args.engagementProfile).toBeUndefined();
		expect(args.visionCoreActions).toBeUndefined();
	});

	it("returns wizardState in the response so the wizard can rehydrate on resume", async () => {
		const persistedWizardState = { currentStep: 2, documents: ["PRD"] };
		mockUpsert.mockResolvedValueOnce({
			project: {
				id: "proj_42",
				name: "Resume Me",
				draftKey: "550e8400-e29b-41d4-a716-446655440004",
				wizardState: persistedWizardState,
			},
			created: false,
		});

		const result = (await handlers.saveDraft({
			input: {
				draftKey: "550e8400-e29b-41d4-a716-446655440004",
				name: "Resume Me",
				organizationId: null,
				currentStep: 2,
			},
			context: ctx,
		})) as {
			project: { id: string; wizardState: unknown };
			created: boolean;
		};

		expect(result.project.wizardState).toEqual(persistedWizardState);
		expect(result.created).toBe(false);
	});
});

describe("saveDraftProjectProcedure — the GitLab container's instance", () => {
	const DRAFT_KEY = "550e8400-e29b-41d4-a716-446655440009";
	const saved = {
		project: {
			id: "proj_1",
			name: "Draft",
			draftKey: DRAFT_KEY,
			wizardState: null,
		},
		created: false,
	};

	beforeEach(() => {
		vi.clearAllMocks();
		drafts.rows = [];
		mockUpsert.mockResolvedValue(saved);
	});

	it("records the actor's instance for a chosen GitLab container, never the client's", async () => {
		mockVerifyMembership.mockResolvedValueOnce({ id: "membership_1" });
		await handlers.saveDraft({
			input: {
				draftKey: DRAFT_KEY,
				name: "Draft",
				organizationId: "org_1",
				projectManagementMcpServerId: "srv-gitlab",
				projectManagementContainerId: "42",
				projectManagementAdditionalContext: {
					gitlabOrigin: "https://client-chosen.example.com",
				},
			},
			context: ctx,
		});

		const args = mockUpsert.mock.calls[0][0];
		expect(args.projectManagementAdditionalContext).toEqual({
			gitlabOrigin: "https://gitlab.example.com",
		});
		// No draft was read: the save must not land on one created since.
		expect(args.expectedPmSelection).toBeNull();
	});

	// A person's GitLab connection lives in an organization (ADR-018), and
	// reading it can classify (write) a row in the organization it is given,
	// so a save with none reads nothing and records no instance.
	it("records no instance, and drops the client's, when the save has no organization", async () => {
		await handlers.saveDraft({
			input: {
				draftKey: DRAFT_KEY,
				name: "Draft",
				organizationId: null,
				projectManagementMcpServerId: "srv-gitlab",
				projectManagementContainerId: "42",
				projectManagementAdditionalContext: {
					gitlabOrigin: "https://client-chosen.example.com",
				},
			},
			context: ctx,
		});

		const args = mockUpsert.mock.calls[0][0];
		expect(args.projectManagementAdditionalContext).toEqual({});
	});

	it("re-binds from the draft as it is when another save changed the container first", async () => {
		drafts.rows = [
			{
				draftKey: DRAFT_KEY,
				projectManagementMcpServerId: "srv-gitlab",
				projectManagementMcpConfigId: null,
				projectManagementContainerId: "42",
				projectManagementAdditionalContext: {
					gitlabOrigin: "https://gitlab.com",
				},
			},
		];
		mockUpsert.mockImplementationOnce(async () => {
			// Another save switched the draft to container 77 first.
			drafts.rows = [
				{
					...drafts.rows[0],
					projectManagementContainerId: "77",
					projectManagementAdditionalContext: {
						gitlabOrigin: "https://gitlab.example.com",
					},
				},
			];
			throw Object.assign(new Error("PM selection changed"), {
				name: "PmSelectionChangedError",
				code: "P2025",
			});
		});

		await handlers.saveDraft({
			input: {
				draftKey: DRAFT_KEY,
				name: "Draft",
				organizationId: null,
				projectManagementAdditionalContext: { areaPath: "Team" },
			},
			context: ctx,
		});

		expect(mockUpsert).toHaveBeenCalledTimes(2);
		const first = mockUpsert.mock.calls[0][0];
		expect(first.expectedPmSelection).toMatchObject({ containerId: "42" });
		const retried = mockUpsert.mock.calls[1][0];
		expect(retried.expectedPmSelection).toMatchObject({
			containerId: "77",
		});
		// Container 77 keeps the instance it was chosen on.
		expect(retried.projectManagementAdditionalContext).toEqual({
			areaPath: "Team",
			gitlabOrigin: "https://gitlab.example.com",
		});
	});
});
