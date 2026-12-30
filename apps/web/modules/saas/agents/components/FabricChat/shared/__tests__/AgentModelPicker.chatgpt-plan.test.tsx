/**
 * The model picker when a ChatGPT plan runs the member's work (Fizzy #2770):
 * the work never reaches an API provider, so the picker lists the models the
 * serving plan serves instead (F13). The organization's model is marked
 * "Default"; picking another applies to this chat only — it is kept in the
 * chat, never saved — and picking the default again clears it.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { createRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AgentModelPicker } from "../AgentModelPicker";
import type { SelectedAgent } from "../agent-selection";
import {
	chatPlanModel,
	isModelSelectionId,
	planModelPick,
	selectionForConversation,
	selectionToPersist,
	shouldPersistAgentSelection,
} from "../agent-selection";

const api = vi.hoisted(() => ({
	models: vi.fn(),
	status: vi.fn(),
	agents: vi.fn(),
	instances: vi.fn(),
	role: "admin" as string,
	isAdmin: true,
}));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		agents: { registry: { list: api.agents } },
		aiConfig: {
			models: { listAvailable: api.models },
			resolution: { getStatus: api.status },
		},
		agentTemplates: { instances: { list: api.instances, get: vi.fn() } },
	},
}));
vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useEffectiveOrganizationId: (id: string) => id,
}));
vi.mock("../AgentIdentity", () => ({
	AgentAvatar: () => null,
	VendorLogo: () => null,
}));

vi.mock("@saas/organizations/hooks/use-active-organization", () => ({
	useActiveOrganization: () => ({
		activeOrganization: { id: "example-org", slug: "example-org" },
		isOrganizationAdmin: api.isAdmin,
		activeOrganizationUserRole: api.role,
	}),
}));

const PLAN_MODELS = [
	{
		canonicalName: "gpt-6-astra",
		slug: "gpt-6-astra",
		displayName: "GPT-6 Astra (ChatGPT plan)",
		isDefault: false,
		newest: true,
	},
	{
		canonicalName: "gpt-6.1-sol",
		slug: "gpt-6.1-sol",
		displayName: "GPT-6.1 Sol (ChatGPT plan)",
		isDefault: true,
		newest: false,
	},
];

function openModelPicker(
	selectedAgents: SelectedAgent[] = [],
	onToggleAgent = vi.fn(),
	catalog: "all" | "models" = "models",
	options: Pick<
		React.ComponentProps<typeof AgentModelPicker>,
		"sendGuard" | "onLocalDefault"
	> = {},
) {
	render(
		<QueryClientProvider
			client={
				new QueryClient({
					defaultOptions: { queries: { retry: false } },
				})
			}
		>
			<AgentModelPicker
				{...options}
				catalog={catalog}
				onToggleAgent={onToggleAgent}
				organizationId="example-org"
				selectedAgents={selectedAgents}
			/>
		</QueryClientProvider>,
	);
	fireEvent.click(
		screen.getByRole("button", {
			name:
				catalog === "models"
					? /^Model(?:,|$)/
					: /^Model & agents(?:,|$)/,
		}),
	);
	return onToggleAgent;
}

beforeEach(() => {
	vi.clearAllMocks();
	api.role = "admin";
	api.status.mockResolvedValue({ canResolveProvider: false });
	api.isAdmin = true;
});

describe("AgentModelPicker — work on a ChatGPT plan", () => {
	it.each([false, true])(
		"asks a shared-plan member to contact an admin and omits the link (platform admin: %s)",
		async (isPlatformAdmin) => {
			api.role = "member";
			api.isAdmin = isPlatformAdmin;
			api.models.mockResolvedValue({
				models: [],
				chatgptPlan: { source: "shared", models: PLAN_MODELS },
			});
			const toggle = openModelPicker([
				{ agentId: "model:claude-sonnet-5", name: "Claude Sonnet 5" },
			]);
			const row = await screen.findByTestId("inactive-provider-pick");
			expect(row).toHaveTextContent(
				"Your organization's shared ChatGPT plan is on — ask an organization admin to turn it off to use Claude Sonnet 5.",
			);
			expect(within(row).queryByRole("link")).toBeNull();
			expect(toggle).not.toHaveBeenCalled();
		},
	);

	it("keeps an own-plan remedy available to an ordinary member", async () => {
		api.role = "member";
		api.isAdmin = false;
		api.models.mockResolvedValue({
			models: [],
			chatgptPlan: { source: "own", models: PLAN_MODELS },
		});
		openModelPicker([
			{ agentId: "model:claude-sonnet-5", name: "Claude Sonnet 5" },
		]);
		const row = await screen.findByTestId("inactive-provider-pick");
		expect(row).toHaveTextContent(
			"Your ChatGPT plan is on — turn it off to use Claude Sonnet 5.",
		);
		expect(
			within(row).getByRole("link", { name: "Plan settings" }),
		).toHaveAttribute(
			"href",
			"/app/example-org/settings/ai-providers?tab=personal",
		);
	});

	it.each([
		["own", "admin"],
		["shared", "admin"],
		["shared", "owner"],
	])(
		"keeps a provider pick inactive under a %s plan for an %s",
		async (source, role) => {
			api.role = role;
			api.models.mockResolvedValue({
				models: [],
				chatgptPlan: { source, models: PLAN_MODELS },
			});
			const toggle = openModelPicker([
				{ agentId: "model:claude-sonnet-5", name: "Claude Sonnet 5" },
			]);
			const row = await screen.findByTestId("inactive-provider-pick");
			expect(row).toHaveTextContent("Claude Sonnet 5");
			expect(row).toHaveTextContent("not applied");
			expect(row).toHaveTextContent(
				/ChatGPT plan is on — turn it off to use Claude Sonnet 5/,
			);
			expect(row).not.toHaveAttribute("aria-pressed");
			expect(row.querySelector("svg.lucide-circle-check")).toBeNull();
			const link = within(row).getByRole("link", {
				name: "Plan settings",
			});
			expect(link).toHaveAttribute(
				"href",
				source === "own"
					? "/app/example-org/settings/ai-providers?tab=personal"
					: "/app/example-org/settings/ai-providers#shared-chatgpt-plans",
			);
			expect(link).toHaveAttribute("target", "_blank");
			expect(link).toHaveAttribute("rel", "noopener noreferrer");
			expect(toggle).not.toHaveBeenCalled();
		},
	);

	it("keeps a provider selected when the server returns no serving plan", async () => {
		api.models.mockResolvedValue({
			models: [
				{
					canonicalName: "claude-sonnet-5",
					displayName: "Claude Sonnet 5",
					vendor: "Anthropic",
				},
			],
			chatgptPlan: null,
		});
		const toggle = openModelPicker([
			{ agentId: "model:claude-sonnet-5", name: "Claude Sonnet 5" },
		]);
		expect(
			await screen.findByRole("button", { name: "Claude Sonnet 5" }),
		).toHaveAttribute("aria-pressed", "true");
		expect(screen.queryByText("not applied")).toBeNull();
		expect(toggle).not.toHaveBeenCalled();
	});

	it("lists the serving plan's models, the default and the newest marked, and no provider models", async () => {
		api.models.mockResolvedValue({
			models: [
				{
					canonicalName: "claude-sonnet-5",
					displayName: "Claude Sonnet 5",
					vendor: "Anthropic",
				},
			],
			chatgptPlan: {
				model: "gpt-6.1-sol",
				source: "shared",
				models: PLAN_MODELS,
			},
		});
		openModelPicker();
		const plan = await screen.findByTestId("agent-picker-chatgpt-plan");
		expect(plan).toHaveTextContent(
			"Runs on your organization's shared ChatGPT plan",
		);
		const sol = within(plan).getByRole("button", {
			name: /GPT-6.1 Sol \(ChatGPT plan\)/,
		});
		expect(sol).toHaveTextContent("Default");
		expect(sol).toHaveAttribute("aria-pressed", "true");
		expect(
			within(plan).getByRole("button", { name: /GPT-6 Astra/ }),
		).toHaveTextContent("Newest");
		expect(screen.queryByText("Claude Sonnet 5")).toBeNull();
		expect(
			screen.getByText(/A model picked here applies to this chat only/),
		).toBeInTheDocument();
	});

	// Fizzy #2770: a spent plan still runs the member's work once it resets;
	// the menu says so instead of "No models configured".
	it("says until when a spent plan serves nothing, without provider models", async () => {
		const until = new Date();
		until.setHours(17, 50, 0, 0);
		api.models.mockResolvedValue({
			models: [
				{
					canonicalName: "claude-sonnet-5",
					displayName: "Claude Sonnet 5",
					vendor: "Anthropic",
				},
			],
			chatgptPlan: {
				model: "",
				source: "shared",
				models: [],
				spent: { until },
			},
		});
		openModelPicker();
		const notice = await screen.findByTestId(
			"agent-picker-chatgpt-plan-spent",
		);
		expect(notice).toHaveTextContent(/^Spent until \d{2}:\d{2}/);
		expect(notice.textContent).toContain(
			new Intl.DateTimeFormat(undefined, {
				hour: "2-digit",
				minute: "2-digit",
			}).format(until),
		);
		expect(screen.queryByText("No models configured")).toBeNull();
		expect(screen.queryByText("Claude Sonnet 5")).toBeNull();
		expect(
			screen.getByText(/A model picked here applies to this chat only/),
		).toBeInTheDocument();
	});

	it("keeps the chat's plan pick while the plan is spent", async () => {
		api.models.mockResolvedValue({
			models: [],
			chatgptPlan: {
				model: "",
				source: "own",
				models: [],
				spent: { until: null },
			},
		});
		const onToggle = openModelPicker([
			{
				agentId: "plan-model:gpt-6-astra",
				name: "GPT-6 Astra (ChatGPT plan)",
				modelOverride: "chatgpt-plan:gpt-6-astra",
				chatOnly: true,
			},
		]);
		await screen.findByText("Spent until its usage resets");
		expect(onToggle).not.toHaveBeenCalled();
	});

	it("asks for the plan's model of the work Advisor runs: tool calling", async () => {
		api.models.mockResolvedValue({ models: [], chatgptPlan: null });
		openModelPicker();
		await screen.findByText("No models configured");
		expect(api.models).toHaveBeenCalledWith(
			expect.objectContaining({
				taskType: "CHAT",
				planTaskType: "TOOL_CALLING",
			}),
		);
	});

	it("picks a model for this chat only", async () => {
		api.models.mockResolvedValue({
			models: [],
			chatgptPlan: {
				model: "gpt-6.1-sol",
				source: "own",
				models: PLAN_MODELS,
			},
		});
		const onToggleAgent = openModelPicker();
		fireEvent.click(
			await screen.findByRole("button", { name: /GPT-6 Astra/ }),
		);
		const picked = onToggleAgent.mock.calls[0]?.[0] as SelectedAgent;
		// The plan marker keeps it off every non-plan path.
		expect(picked).toMatchObject({
			agentId: "plan-model:gpt-6-astra",
			modelOverride: "chatgpt-plan:gpt-6-astra",
			chatOnly: true,
		});
		// Never saved as the member's selection, nor is clearing it.
		expect(shouldPersistAgentSelection(null, picked)).toBe(false);
		expect(shouldPersistAgentSelection(picked, null)).toBe(false);
	});

	it("clears the chat's choice when the default is picked again", async () => {
		api.models.mockResolvedValue({
			models: [],
			chatgptPlan: {
				model: "gpt-6.1-sol",
				source: "own",
				models: PLAN_MODELS,
			},
		});
		const picked: SelectedAgent = {
			agentId: "plan-model:gpt-6-astra",
			name: "GPT-6 Astra (ChatGPT plan)",
			modelOverride: "chatgpt-plan:gpt-6-astra",
			chatOnly: true,
		};
		const onToggleAgent = openModelPicker([picked]);
		expect(
			await screen.findByRole("button", {
				name: /GPT-6 Astra/,
				pressed: true,
			}),
		).toHaveAttribute("aria-pressed", "true");
		fireEvent.click(screen.getByRole("button", { name: /GPT-6.1 Sol/ }));
		expect(onToggleAgent).toHaveBeenCalledWith(picked);
	});

	// A provider model saved before the plan is not the plan's choice: the
	// menu ticks the default, and picking that model makes a chat-only pick
	// instead of switching the saved selection off.
	it("treats a saved provider model as no plan pick", async () => {
		api.models.mockResolvedValue({
			models: [],
			chatgptPlan: {
				model: "gpt-6.1-sol",
				source: "own",
				models: PLAN_MODELS,
			},
		});
		const saved: SelectedAgent = {
			agentId: "model:gpt-6-astra",
			name: "GPT-6 Astra",
			modelOverride: "gpt-6-astra",
		};
		const onToggleAgent = openModelPicker([saved]);
		expect(
			await screen.findByRole("button", {
				name: /GPT-6.1 Sol/,
				pressed: true,
			}),
		).toHaveAttribute("aria-pressed", "true");
		fireEvent.click(screen.getByRole("button", { name: /GPT-6 Astra/ }));
		const picked = onToggleAgent.mock.calls[0]?.[0] as SelectedAgent;
		expect(picked).toMatchObject({
			agentId: "plan-model:gpt-6-astra",
			chatOnly: true,
		});
		expect(shouldPersistAgentSelection(saved, picked)).toBe(false);
	});

	it("drops a pick the serving plan no longer lists, unsaved", async () => {
		api.models.mockResolvedValue({
			models: [],
			chatgptPlan: {
				model: "gpt-6.1-sol",
				source: "own",
				models: [PLAN_MODELS[1]],
			},
		});
		const stale: SelectedAgent = {
			agentId: "plan-model:gpt-6-astra",
			name: "GPT-6 Astra (ChatGPT plan)",
			modelOverride: "chatgpt-plan:gpt-6-astra",
			chatOnly: true,
		};
		const onToggleAgent = openModelPicker([stale]);
		await waitFor(() => expect(onToggleAgent).toHaveBeenCalledWith(stale));
		expect(shouldPersistAgentSelection(stale, null)).toBe(false);
	});

	it.each([
		["admin", "settings/ai-providers"],
		["member", "settings/ai-providers?tab=personal"],
		["", null],
		["viewer", null],
	])("directs only members to their AI setup (%s)", async (role, path) => {
		api.role = role;
		api.isAdmin = role === "admin";
		api.models.mockResolvedValue({
			models: [],
			chatgptPlan: null,
			defaultProvider: null,
		});
		openModelPicker();
		expect(
			await screen.findByText(path ? "Set up AI" : "No model"),
		).toBeTruthy();
		const setup = screen.queryByRole("link", {
			name: /Connect an AI provider/,
		});
		if (path) {
			expect(setup?.getAttribute("href")).toBe(
				`/app/example-org/${path}`,
			);
		} else {
			expect(setup).toBeNull();
		}
	});
	it("recognizes a personal default even when the organization catalog is empty", async () => {
		api.models.mockResolvedValue({
			models: [],
			chatgptPlan: null,
			defaultProvider: null,
		});
		api.status.mockResolvedValue({
			canResolveProvider: true,
			resolvedProviderSource: "user",
		});
		openModelPicker();
		await screen.findByText("Personal model");
		expect(screen.queryByText(/Connect an AI provider/)).toBeNull();
		expect(screen.queryByText("No models configured")).toBeNull();
	});
	it.each([true, false])(
		"requires a choice for a local-only server, online=%s",
		async (online) => {
			api.models.mockResolvedValue({
				models: [],
				chatgptPlan: null,
				defaultProvider: null,
				ollamaServers: [
					{
						name: "Example",
						online,
						models: [{ id: "model", tag: "example" }],
					},
				],
			});
			openModelPicker();
			await screen.findByRole("button", {
				name: online
					? "Model, Choose a model"
					: "Model, Ollama unavailable",
			});
		},
	);
	it("keeps the empty state when no plan and no model is available", async () => {
		api.models.mockResolvedValue({ models: [], chatgptPlan: null });
		openModelPicker();
		expect(await screen.findByText("No models configured")).toBeTruthy();
	});
});

// Nexus renders the same picker with a multi-agent selection.
describe("a plan pick in a multi-agent selection (Nexus)", () => {
	const planPick: SelectedAgent = {
		agentId: "plan-model:gpt-6-astra",
		name: "GPT-6 Astra (ChatGPT plan)",
		modelOverride: "chatgpt-plan:gpt-6-astra",
		chatOnly: true,
	};
	const saved: SelectedAgent = { agentId: "data_analyst", name: "Analyst" };

	it("is a model, not an agent to enable", () => {
		expect(isModelSelectionId(planPick.agentId)).toBe(true);
		expect(isModelSelectionId("model:claude-sonnet-5")).toBe(true);
		expect(isModelSelectionId(saved.agentId)).toBe(false);
	});

	it("is never saved, and picking or clearing it saves nothing", () => {
		expect(selectionToPersist(planPick, [saved, planPick])).toBeNull();
		expect(selectionToPersist(planPick, [saved])).toBeNull();
		expect(selectionToPersist(saved, [saved, planPick])).toEqual([saved]);
	});
});

// The note says how long a pick lasts, and must match what is saved.
describe("the picker's scope note", () => {
	it("says a plan pick applies to this chat only, and it is never saved", async () => {
		api.models.mockResolvedValue({
			models: [],
			chatgptPlan: {
				model: "gpt-6.1-sol",
				source: "own",
				models: PLAN_MODELS,
			},
		});
		const onToggleAgent = openModelPicker();
		fireEvent.click(
			await screen.findByRole("button", { name: /GPT-6 Astra/ }),
		);
		expect(
			screen.getByText(/A model picked here applies to this chat only/),
		).toBeInTheDocument();
		expect(screen.queryByText(/Kept for your next chats/)).toBeNull();
		const picked = onToggleAgent.mock.calls[0]?.[0] as SelectedAgent;
		expect(shouldPersistAgentSelection(null, picked)).toBe(false);
	});

	it("says an agent picked beside a plan's models is kept for the next chats, and it is saved", async () => {
		api.agents.mockResolvedValue({
			agents: [
				{
					agentId: "example_agent",
					name: "Example agent",
					displayName: "Example agent",
				},
			],
		});
		api.instances.mockResolvedValue({ instances: [] });
		api.models.mockResolvedValue({
			models: [],
			chatgptPlan: {
				model: "gpt-6.1-sol",
				source: "own",
				models: PLAN_MODELS,
			},
		});
		const onToggleAgent = openModelPicker([], vi.fn(), "all");
		fireEvent.click(
			await screen.findByRole("button", { name: /Example agent/ }),
		);
		expect(
			screen.getByText(
				/A model picked here applies to this chat only; an agent is kept for your next chats\./,
			),
		).toBeInTheDocument();
		const picked = onToggleAgent.mock.calls[0]?.[0] as SelectedAgent;
		expect(picked).toMatchObject({ agentId: "example_agent" });
		expect(shouldPersistAgentSelection(null, picked)).toBe(true);
	});

	it("says a provider model pick is kept for the next chats, and it is saved", async () => {
		api.models.mockResolvedValue({
			models: [
				{
					canonicalName: "claude-sonnet-5",
					displayName: "Claude Sonnet 5",
					vendor: "Anthropic",
				},
			],
			chatgptPlan: null,
		});
		const onToggleAgent = openModelPicker();
		fireEvent.click(
			await screen.findByRole("button", { name: "Claude Sonnet 5" }),
		);
		expect(
			screen.getByText(/Kept for your next chats\. Everywhere else uses/),
		).toBeInTheDocument();
		expect(screen.queryByText(/this chat only/)).toBeNull();
		const picked = onToggleAgent.mock.calls[0]?.[0] as SelectedAgent;
		expect(picked).toMatchObject({ agentId: "model:claude-sonnet-5" });
		expect(picked.chatOnly).toBeUndefined();
		expect(shouldPersistAgentSelection(null, picked)).toBe(true);
	});
});

it("shows an unavailable saved pick without changing it or linking plan settings", async () => {
	api.models.mockResolvedValue({ models: [], chatgptPlan: null });
	const toggle = openModelPicker([
		{ agentId: "model:gpt-6.1-sol", name: "GPT 6.1 Sol" },
	]);
	const row = await screen.findByTestId("inactive-provider-pick");
	expect(row.textContent).toContain(
		"isn't available from your organization's AI provider",
	);
	expect(within(row).queryByRole("link")).toBeNull();
	expect(toggle).not.toHaveBeenCalled();
});

describe("a plan model kept in its conversation", () => {
	const kept = { canonicalName: "gpt-6-luna", name: "GPT-6 Luna" };
	const saved: SelectedAgent = {
		agentId: "model:claude-sonnet-5",
		name: "Claude Sonnet 5",
	};

	it("round-trips between the pick and what the conversation keeps", () => {
		const pick = planModelPick(kept);

		expect(pick).toMatchObject({
			agentId: "plan-model:gpt-6-luna",
			modelOverride: "chatgpt-plan:gpt-6-luna",
			chatOnly: true,
		});
		expect(chatPlanModel(pick)).toEqual(kept);
		expect(chatPlanModel(saved)).toBeNull();
		expect(chatPlanModel(null)).toBeNull();
	});

	it("is picked again when its conversation opens", () => {
		expect(
			selectionForConversation({ kept, current: saved, saved }),
		).toEqual(planModelPick(kept));
	});

	it("gives way to the saved selection in a conversation that keeps none", () => {
		expect(
			selectionForConversation({
				kept: null,
				current: planModelPick(kept),
				saved,
			}),
		).toBe(saved);
	});

	it("leaves any other selection as it is", () => {
		const current: SelectedAgent = {
			agentId: "template-instance:example-agent",
			name: "Example Agent",
		};

		expect(selectionForConversation({ kept: null, current, saved })).toBe(
			current,
		);
	});
});

describe("OpenAI-compatible chat endpoints", () => {
	const custom = {
		defaultProvider: "CUSTOM",
		configuredProviders: [{ provider: "CUSTOM", hasFixedModel: true }],
		models: [
			{
				canonicalName: "catalog-model",
				displayName: "Catalog model",
				vendor: "OpenAI",
			},
		],
	};
	it("names the recognized default without offering incompatible catalog choices", async () => {
		api.models.mockResolvedValue({
			...custom,
			configuredProviders: [
				{
					...custom.configuredProviders[0],
					fixedModelLabel: "Qwen3 0.6B",
				},
			],
		});
		openModelPicker([]);
		expect(
			await screen.findByRole("button", { name: /Model.*Qwen3 0.6B/ }),
		).toBeVisible();
		expect(screen.getAllByText("Qwen3 0.6B")).toHaveLength(2);
		expect(screen.queryByText(/endpoint|Catalog model/)).toBeNull();
	});
	it("hides catalog aliases, marks an old pick inactive and keeps it saved", async () => {
		api.models.mockResolvedValue(custom);
		const toggle = openModelPicker([
			{ agentId: "model:catalog-model", name: "Catalog model" },
		]);
		expect(await screen.findByText(/one fixed model/)).toBeVisible();
		expect(screen.getByTestId("inactive-provider-pick")).toHaveTextContent(
			"not applied",
		);
		expect(
			screen.queryByRole("button", { name: "Catalog model" }),
		).toBeNull();
		expect(screen.queryByText("No models configured")).toBeNull();
		expect(screen.queryByRole("searchbox")).toBeNull();
		expect(toggle).not.toHaveBeenCalled();
	});
	it("leaves passthrough IDs selectable with a compatibility note", async () => {
		api.models.mockResolvedValue({
			...custom,
			configuredProviders: [{ provider: "CUSTOM", hasFixedModel: false }],
		});
		openModelPicker();
		expect(await screen.findByText(/catalog IDs/)).toBeVisible();
		expect(
			screen.getByRole("button", { name: "Catalog model" }),
		).toBeVisible();
	});
	it("shows the serving subscription instead of a fixed API endpoint", async () => {
		api.models.mockResolvedValue({
			...custom,
			chatgptPlan: { source: "own", models: PLAN_MODELS },
		});
		openModelPicker();
		expect(
			await screen.findByTestId("agent-picker-chatgpt-plan"),
		).toBeVisible();
		expect(screen.queryByText(/one fixed model/)).toBeNull();
	});
});

it("offers reachable Ollama models beside a fixed default, with a chat-only choice that survives reload", async () => {
	const id = `ollama:${"a".repeat(64)}`;
	api.models.mockResolvedValue({
		defaultProvider: "CUSTOM",
		configuredProviders: [{ provider: "CUSTOM", hasFixedModel: true }],
		models: [],
		ollamaServers: [
			{ name: "Desk", online: true, models: [{ tag: "chat:1", id }] },
			{ name: "Studio", online: false, models: [] },
		],
	});
	const toggle = openModelPicker();
	const option = await screen.findByRole("button", { name: "Desk · chat:1" });
	expect(screen.getByText("Unavailable")).toBeVisible();
	fireEvent.click(option);
	const pick = toggle.mock.calls[0][0];
	expect(pick).toMatchObject({
		agentId: id,
		modelOverride: id,
		chatOnly: true,
	});
	expect(shouldPersistAgentSelection(null, pick)).toBe(false);
	expect(
		selectionForConversation({
			kept: chatPlanModel(pick),
			current: null,
			saved: null,
		}),
	).toEqual(pick);
	expect(
		selectionForConversation({ kept: null, current: pick, saved: null }),
	).toBeNull();
});

it.each([
	{ selection: [], expected: "Qwen3 0.6B" },
	{
		selection: [
			planModelPick({
				canonicalName: `ollama:${"b".repeat(64)}`,
				name: "Desk · chat:1",
			}),
		],
		expected: "Desk · chat:1",
	},
])(
	"shows $expected before the first click, with no agent catalog calls",
	async ({ selection, expected }) => {
		api.models.mockResolvedValue({
			models: [],
			defaultProvider: "CUSTOM",
			configuredProviders: [
				{
					provider: "CUSTOM",
					hasFixedModel: true,
					fixedModelLabel: "Qwen3 0.6B",
				},
			],
		});
		const toggle = vi.fn();
		render(
			<QueryClientProvider client={new QueryClient()}>
				<AgentModelPicker
					selectedAgents={selection}
					organizationId="example-org"
					onToggleAgent={toggle}
				/>
			</QueryClientProvider>,
		);
		const button = await screen.findByRole("button", {
			name: `Model & agents, ${expected}`,
		});
		expect(button).toHaveTextContent(expected);
		if (selection.length) {
			expect(button).toHaveAttribute("title", expected);
			expect(within(button).getByText("Desk ·")).toHaveClass(
				"hidden",
				"sm:inline",
			);
			expect(within(button).getByText("chat:1")).toBeVisible();
		}
		expect(api.models).toHaveBeenCalledTimes(1);
		expect(api.agents).not.toHaveBeenCalled();
		expect(api.instances).not.toHaveBeenCalled();
		expect(toggle).not.toHaveBeenCalled();
		if (selection.length) {
			fireEvent.click(button);
			fireEvent.click(
				screen.getByRole("button", { name: "Use default model" }),
			);
			expect(toggle).not.toHaveBeenCalled();
			fireEvent.click(
				screen.getByRole("button", { name: "Switch model" }),
			);
			expect(toggle).toHaveBeenCalledWith(selection[0]);
		}
	},
);

const fastModel = {
	canonicalName: "example-quick",
	displayName: "Quick",
	vendor: "Example",
	speedTier: "FAST",
	capabilities: ["TOOL_CALLING"],
	providerMappings: [{ provider: "OPENAI_DIRECT", isAvailable: true }],
};
const hostedCatalog = {
	defaultProvider: "OPENAI_DIRECT",
	modelsByGatewayAndProvider: {
		OPENAI_DIRECT: { gatewayDisplayName: "Example provider" },
	},
	models: [
		{
			...fastModel,
			canonicalName: "basic",
			displayName: "Basic",
			capabilities: ["TEXT"],
		},
		{
			...fastModel,
			canonicalName: "other",
			displayName: "Other",
			providerMappings: [],
		},
		fastModel,
	],
};
it("promotes fast hosted chat models that can use tools without changing the default", async () => {
	api.models.mockResolvedValue(hostedCatalog);
	const toggle = openModelPicker();
	await screen.findByText("Example provider");
	expect(screen.getByText(/provider can receive chat history/)).toBeVisible();
	expect(screen.getAllByText("Fast")).toHaveLength(1);
	const rows = screen.getAllByRole("button", { name: /Quick|Basic|Other/ });
	expect(rows[0]).toHaveAccessibleName("Quick Fast");
	expect(toggle).not.toHaveBeenCalled();
	fireEvent.change(screen.getByRole("searchbox"), {
		target: { value: "fast" },
	});
	expect(screen.queryByText("Basic")).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Quick Fast" }));
	expect(toggle).toHaveBeenCalledWith(
		expect.objectContaining({ modelOverride: "example-quick" }),
	);
});
it("lets a user cancel before sharing an Ollama chat with a hosted model", async () => {
	api.models.mockResolvedValue(hostedCatalog);
	const toggle = openModelPicker([
		planModelPick({
			canonicalName: `ollama:${"b".repeat(64)}`,
			name: "Desk",
		}),
	]);
	const model = await screen.findByRole("button", { name: "Quick Fast" });
	fireEvent.click(model);
	expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
		"Switch from Ollama?",
	);
	fireEvent.click(screen.getByRole("button", { name: "Keep Ollama" }));
	expect(toggle).not.toHaveBeenCalled();
	fireEvent.click(model);
	fireEvent.click(screen.getByRole("button", { name: "Switch model" }));
	expect(toggle).toHaveBeenCalledWith(
		expect.objectContaining({ modelOverride: "example-quick" }),
	);
});

it("confirms clearing a reopened Ollama chat when choosing the new plan default", async () => {
	api.models.mockResolvedValue({
		models: [],
		chatgptPlan: {
			model: "gpt-6.1-sol",
			source: "own",
			models: PLAN_MODELS,
		},
	});
	const local = planModelPick({
		canonicalName: `ollama:${"b".repeat(64)}`,
		name: "Desk",
	});
	const toggle = openModelPicker([local]);
	const button = await screen.findByRole("button", {
		name: /GPT-6.1 Sol.*Default/,
	});
	expect(button).toHaveAttribute("aria-pressed", "false");
	fireEvent.click(button);
	expect(toggle).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: "Switch model" }));
	expect(toggle).toHaveBeenCalledWith(local);
});

describe("Stella composer without a default provider", () => {
	const model = { id: `ollama:${"a".repeat(64)}`, tag: "example" };
	const server = { name: "Local", online: true, models: [model] };
	const catalog = {
		defaultProvider: null,
		models: [],
		ollamaServers: [server],
	};
	it("preselects the only approved local model for a new thread, without saving a preference", async () => {
		api.models.mockResolvedValue(catalog);
		const onLocalDefault = vi.fn();
		const toggle = openModelPicker([], vi.fn(), "models", {
			onLocalDefault,
		});
		await waitFor(() => expect(onLocalDefault).toHaveBeenCalledOnce());
		expect(onLocalDefault).toHaveBeenCalledWith(
			expect.objectContaining({
				chatOnly: true,
				name: "Local · example",
				modelOverride: model.id,
			}),
		);
		expect(toggle).not.toHaveBeenCalled();
	});
	it.each([
		["offline", [{ ...server, online: false, models: [] }]],
		[
			"two servers",
			[server, { ...server, name: "Backup", online: false, models: [] }],
		],
		[
			"two models",
			[
				{
					...server,
					models: [
						model,
						{ id: `ollama:${"b".repeat(64)}`, tag: "other" },
					],
				},
			],
		],
	] as const)(
		"preserves the draft and asks for a choice with %s",
		async (_, servers) => {
			api.models.mockResolvedValue({
				...catalog,
				ollamaServers: servers,
			});
			const sendGuard = createRef<() => boolean>();
			const onLocalDefault = vi.fn();
			openModelPicker([], vi.fn(), "models", {
				sendGuard,
				onLocalDefault,
			});
			await screen.findByText(
				/Choose a model for this chat|Stella needs a model/,
			);
			expect(onLocalDefault).not.toHaveBeenCalled();
			expect(sendGuard.current?.()).toBe(false);
		},
	);
	it("allows a personal default and never overrides it", async () => {
		api.models.mockResolvedValue(catalog);
		api.status.mockResolvedValue({
			canResolveProvider: true,
			resolvedProviderSource: "user",
		});
		const sendGuard = createRef<() => boolean>();
		const onLocalDefault = vi.fn();
		openModelPicker([], vi.fn(), "models", { sendGuard, onLocalDefault });
		await screen.findByText("Personal model");
		expect(onLocalDefault).not.toHaveBeenCalled();
		expect(sendGuard.current?.()).toBe(true);
	});
	it("keeps the current chat model when a single local model is listed", async () => {
		api.models.mockResolvedValue(catalog);
		const sendGuard = createRef<() => boolean>();
		const onLocalDefault = vi.fn();
		openModelPicker(
			[
				planModelPick({
					canonicalName: model.id,
					name: "Local · example",
				}),
			],
			vi.fn(),
			"models",
			{ sendGuard, onLocalDefault },
		);
		await screen.findByRole("link", { name: /Connect an AI provider/ });
		expect(onLocalDefault).not.toHaveBeenCalled();
		expect(sendGuard.current?.()).toBe(true);
	});
});
