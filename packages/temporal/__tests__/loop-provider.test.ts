import { beforeEach, expect, it, vi } from "vitest";

const f = vi.hoisted(() => ({
	cancel: vi.fn(),
	read: vi.fn(),
	status: vi.fn(),
}));
vi.mock("../src/lib/coding-execution/loop-client", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("../src/lib/coding-execution/loop-client")
		>();
	return {
		...actual,
		LoopClient: { forTarget: vi.fn(async () => f) },
	};
});

const { getCodingExecutionProvider } = await import(
	"../src/lib/coding-execution/registry"
);
const { LoopItemFinished, LoopItemUnavailable } = await import(
	"../src/lib/coding-execution/loop-client"
);

const metadata = {
	executionTarget: {
		kind: "FABRIC_LOOP",
		connectionId: "c",
		projectId: "p",
		organizationId: "example-org",
		userId: "u",
		url: "https://loop.example.com",
	},
};

beforeEach(() => {
	for (const fn of Object.values(f)) {
		fn.mockReset();
	}
	vi.stubEnv("FABRIC_LOOP_PROVIDER_ENABLED", "false");
});

it("cancels through the pinned Loop server, even with the flag off", async () => {
	f.cancel.mockResolvedValue({
		outcome: "cancelled",
		stopped: true,
		item: null,
	});
	const provider = getCodingExecutionProvider("LOOP", metadata);
	await expect(provider.cancelSession("item-1")).resolves.toBeUndefined();
	expect(f.cancel).toHaveBeenCalledWith("item-1");
});

it("reports a finished item as LoopItemFinished, with the item", async () => {
	f.cancel.mockResolvedValue({ outcome: "refused" });
	f.read.mockResolvedValue({ id: "item-1", state: "done" });
	const error = await getCodingExecutionProvider("LOOP", metadata)
		.cancelSession("item-1")
		.catch((e) => e);
	expect(error).toBeInstanceOf(LoopItemFinished);
	expect(error.item).toMatchObject({ state: "done" });
});

it("never takes a 404 as a confirmed cancel", async () => {
	f.cancel.mockRejectedValue(new LoopItemUnavailable());
	await expect(
		getCodingExecutionProvider("LOOP", metadata).cancelSession("item-1"),
	).rejects.toBeInstanceOf(LoopItemUnavailable);
});

it("refuses session calls and a run without a pinned Loop server", async () => {
	const provider = getCodingExecutionProvider("LOOP", metadata);
	expect(() => provider.sendPrompt("s", "x", "u")).toThrow("not a session");
	await expect(
		getCodingExecutionProvider("LOOP", {
			executionTarget: { kind: "OTHER" },
		}).cancelSession("item-1"),
	).rejects.toThrow("no pinned Loop server");
});

it("is not rate limited like a local provider", () => {
	for (let i = 0; i < 50; i++) {
		expect(() =>
			getCodingExecutionProvider("LOOP", metadata),
		).not.toThrow();
	}
});
