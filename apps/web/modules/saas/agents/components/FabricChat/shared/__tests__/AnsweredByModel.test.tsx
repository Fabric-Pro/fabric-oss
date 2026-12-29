vi.unmock("next-intl");

import {
	answerModelInfo,
	chatAnswerModelInfo,
} from "@repo/ai/lib/answer-model-info";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@ui/components/tooltip";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import { AnsweredByModel } from "../AnsweredByModel";

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationId: () => "example-org",
}));
const fetchModels = vi.hoisted(() => vi.fn());
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: { aiConfig: { models: { listAvailable: fetchModels } } },
}));
function show(
	model?: {
		id: string;
		canonicalName?: string;
		provider?: string;
		viaPlan?: boolean;
	},
	emptyCache = false,
	client = new QueryClient(),
	assistantName?: string,
) {
	if (!emptyCache) {
		client.setQueryData(
			["ai-models-available", "example-org", "compose-picker"],
			{
				models: [
					{
						id: "example-served",
						canonicalName: "example-served",
						displayName: "Example Served",
					},
					{
						id: "example-picked",
						canonicalName: "example-picked",
						displayName: "Example Picked",
					},
				],
			},
		);
	}
	return render(
		<QueryClientProvider client={client}>
			<NextIntlClientProvider
				locale="en"
				messages={{
					tooltips: {
						agents: {
							answeredByAssistant:
								"Answered by your AI assistant",
							answeredByModel: "Answered by {model}",
						},
					},
				}}
			>
				<TooltipProvider delayDuration={0}>
					<AnsweredByModel
						assistantName={assistantName}
						model={model}
					/>
				</TooltipProvider>
			</NextIntlClientProvider>
		</QueryClientProvider>,
	);
}
describe("AnsweredByModel", () => {
	it("labels the served model rather than another picker option and exposes provider on keyboard focus", async () => {
		show({
			id: "example-served",
			provider: "ANTHROPIC_DIRECT",
			viaPlan: false,
		});
		const label = screen.getByRole("button", {
			name: "Answered by Example Served",
		});
		fireEvent.focus(label);
		expect(await screen.findByRole("tooltip")).toHaveTextContent(
			"Example Served · Anthropic",
		);
		expect(screen.queryByText("Answered by Example Picked")).toBeNull();
	});
	it("shows ChatGPT plan and strips vendor prefixes for unknown models", async () => {
		show({
			id: "vendor/example-unknown",
			provider: "OPENAI_DIRECT",
			viaPlan: true,
		});
		fireEvent.focus(
			screen.getByRole("button", { name: "Answered by Example Unknown" }),
		);
		expect(await screen.findByRole("tooltip")).toHaveTextContent(
			"Example Unknown · ChatGPT plan",
		);
	});
	it.each([
		["the catalog has no entry for it", false],
		["the catalog has not loaded yet", true],
	])(
		"names a saved turn's model readably, never by its raw id, when %s",
		(_case, loading) => {
			if (loading) {
				fetchModels.mockReturnValue(new Promise(() => {}));
			}
			show(
				{
					id: "gpt-6.1-terra",
					canonicalName: "gpt-6.1-terra",
					provider: "OPENAI_CHATGPT_PLAN",
					viaPlan: true,
				},
				loading,
			);
			expect(
				screen.getByRole("button", {
					name: "Answered by GPT-6.1 Terra",
				}),
			).toBeInTheDocument();
		},
	);
	it("reads a version split across words as one", () => {
		show({ id: "vendor/example-model-5-5", viaPlan: false });
		expect(
			screen.getByRole("button", {
				name: "Answered by Example Model 5.5",
			}),
		).toBeInTheDocument();
	});
	it("fetches the display name with an empty cache and shares fresh data across labels", async () => {
		fetchModels.mockClear();
		fetchModels.mockResolvedValue({
			models: [
				{
					id: "example-dated-id",
					canonicalName: "example-canonical",
					displayName: "Example Catalog Name",
				},
			],
		});
		const client = new QueryClient();
		const model = {
			id: "example-dated-id",
			canonicalName: "example-canonical",
			viaPlan: false,
		};
		const view = show(model, true, client);
		expect(
			await screen.findByRole("button", {
				name: "Answered by Example Catalog Name",
			}),
		).toBeInTheDocument();
		show(model, true, client);
		expect(
			screen.getAllByRole("button", {
				name: "Answered by Example Catalog Name",
			}),
		).toHaveLength(2);
		expect(fetchModels).toHaveBeenCalledTimes(1);
		view.unmount();
	});
	it("prefers canonical names when the catalog has no matching entry", () => {
		show({
			id: "vendor/example-dated-id",
			canonicalName: "vendor/example-canonical",
			viaPlan: false,
		});
		expect(
			screen.getByRole("button", {
				name: "Answered by Example Canonical",
			}),
		).toBeInTheDocument();
	});
	it("renders nothing for a legacy first-resolved model without provenance", () => {
		expect(
			show({
				id: "example-served",
				canonicalName: "example-served",
				provider: "OPENAI_CHATGPT_PLAN",
			}).container.textContent,
		).toBe("");
	});

	it("renders no label for old answers without model data", () => {
		expect(show().container.textContent).toBe("");
	});
});

const privateModel = answerModelInfo({
	provider: "CUSTOM",
	modelString: "example-model",
	deploymentName: "qwen3:4b",
});
it("credits the assistant without assuming a custom agent is Stella", () => {
	fetchModels.mockClear();
	show(privateModel, true);
	expect(screen.getByText("Answered by your AI assistant")).toBeVisible();
	expect(fetchModels).not.toHaveBeenCalled();
});

it("credits Stella without exposing a private endpoint or fetching a catalog", () => {
	fetchModels.mockClear();
	show(privateModel, true, new QueryClient(), "Stella");
	expect(screen.getByText("Answered by Stella")).toBeVisible();
	expect(screen.queryByText(/endpoint/i)).toBeNull();
	expect(fetchModels).not.toHaveBeenCalled();
});

it.each([
	["qwen3:0.6b", "Qwen3 0.6B"],
	["gemma4:12b", "Gemma 4 12B"],
])(
	"labels a verified served tag even when the catalog lists another model (%s)",
	(tag, name) => {
		fetchModels.mockClear();
		show(
			chatAnswerModelInfo({
				provider: "CUSTOM",
				modelString: "example-picked",
				deploymentName: tag,
			}),
			true,
			new QueryClient(),
			"Stella",
		);
		expect(screen.getByText(`Answered by ${name}`)).toBeVisible();
		expect(fetchModels).not.toHaveBeenCalled();
	},
);
