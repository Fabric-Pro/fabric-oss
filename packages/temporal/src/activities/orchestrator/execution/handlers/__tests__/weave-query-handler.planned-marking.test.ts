/**
 * The A2A `projectContext.techStack` the Weave reader receives marks accepted
 * To Be Overview entries as planned (Fizzy #2188).
 */
import { OVERVIEW_PLANNED_MARKER } from "@repo/database/src/project-overview-prompt-marking";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WeaveQueryHandler } from "../weave-query-handler";
import { buildContext, buildInput } from "./integration-handler-fixtures";

const m = vi.hoisted(() => ({
	sendMessageSecure: vi.fn(),
	findUnique: vi.fn(),
	markPlanned: vi.fn(),
}));

vi.mock("@repo/agent-core", () => ({
	SecureA2AClient: class {
		sendMessageSecure = m.sendMessageSecure;
	},
}));
vi.mock("@repo/database", () => ({
	db: { project: { findUnique: m.findUnique } },
	markPlannedOverviewFieldsForPrompt: m.markPlanned,
}));

beforeEach(() => {
	vi.stubEnv("WEAVE_READERS_URL", "https://readers.example.com");
	m.sendMessageSecure.mockResolvedValue({ text: '{"entities":[]}' });
	m.findUnique.mockResolvedValue({
		name: "Example Project",
		description: "Example description",
		techStack: ["React", "Kubernetes"],
		organizationId: "row-org",
	});
	m.markPlanned.mockImplementation(async (fields: unknown) => fields);
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.clearAllMocks();
});

async function sentProjectContext() {
	const input = buildInput("weave", { inputs: { query: "Example query" } });
	input.projectId = "example-project";
	input.organizationId = "input-org";
	input.step.app = "weave_query";
	await new WeaveQueryHandler().execute(buildContext(input));
	return m.sendMessageSecure.mock.calls[0]?.[1].metadata.projectContext;
}

it("sends today's project context with planned marking off (Fizzy #2188)", async () => {
	expect(await sentProjectContext()).toEqual({
		projectId: "example-project",
		projectName: "Example Project",
		description: "Example description",
		techStack: "React, Kubernetes",
	});
});

it("marks only the To Be tech, with the project row's organization (Fizzy #2188)", async () => {
	m.markPlanned.mockImplementation(
		async (fields: { techStack: string[] }) => ({
			...fields,
			techStack: fields.techStack.map((tech) =>
				tech === "Kubernetes"
					? `${tech} ${OVERVIEW_PLANNED_MARKER}`
					: tech,
			),
		}),
	);
	expect((await sentProjectContext()).techStack).toBe(
		`React, Kubernetes ${OVERVIEW_PLANNED_MARKER}`,
	);
	expect(m.markPlanned).toHaveBeenCalledWith(
		expect.objectContaining({ techStack: ["React", "Kubernetes"] }),
		{ projectId: "example-project", organizationId: "row-org" },
	);
});
