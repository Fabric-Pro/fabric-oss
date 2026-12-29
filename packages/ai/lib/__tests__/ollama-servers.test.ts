import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { answerRouteHash } from "../answer-model-snapshot";
import {
	listOllamaServers,
	ollamaOverride,
	resolveOllamaPick,
} from "../ollama-servers";

const mock = vi.hoisted(() => ({
	file: vi.fn(),
	member: vi.fn(),
	fetch: vi.fn(),
}));
vi.mock("@repo/database", () => ({ isOrganizationMember: mock.member }));
vi.mock("node:fs/promises", () => ({ readFile: mock.file }));
vi.mock("@repo/utils/agent-endpoint", async (original) => ({
	...(await original<typeof import("@repo/utils/agent-endpoint")>()),
	fetchAgentEndpoint: mock.fetch,
}));
const actor = "user";
const org = "example-org";
const host = {
	organizationId: org,
	name: "Studio",
	baseUrl: "http://127.0.0.1:11434/v1",
};
const other = { ...host, name: "Desk", baseUrl: "http://127.0.0.1:11435/v1" };
const install = (...list: unknown[]) =>
	mock.file.mockResolvedValue(JSON.stringify(list));
const success = () =>
	Response.json({
		data: [
			{ id: "chat:1" },
			{ id: "embed:1" },
			{ id: "chat:1" },
			{ id: "chat:2" },
		],
	});
beforeEach(() => {
	vi.stubEnv("FABRIC_OLLAMA_CONFIG_FILE", "/config/example.json");
	vi.stubEnv("AGENT_DISCOVERY_ALLOWED_HOSTS", "127.0.0.1");
	vi.resetAllMocks();
	mock.member.mockResolvedValue(true);
	mock.fetch.mockImplementation(success);
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(vi.getRealSystemTime() + ++tick * 60000);
});
let tick = 0;
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
});
it("keeps equal model tags distinct, filters discovery, coalesces probes and pins the exact route", async () => {
	install(host, { ...other, models: ["chat:1"] });
	const [list] = await Promise.all([
		listOllamaServers(actor, org),
		listOllamaServers(actor, org),
	]);
	expect(mock.fetch).toHaveBeenCalledTimes(2);
	expect(JSON.stringify(list)).not.toContain("127.0.0.1");
	expect(list.map((s) => s.models.length)).toEqual([2, 1]);
	const id = list[1].models[0].id;
	expect(id).not.toEqual(list[0].models[0].id);
	const selected = await resolveOllamaPick(id, actor, org);
	expect(selected).toMatchObject({
		baseUrl: other.baseUrl,
		deploymentName: "chat:1",
	});
	const snapshot = { ...selected, routeHash: answerRouteHash(selected) };
	expect(ollamaOverride(undefined, snapshot)).toBe(id);
	expect(ollamaOverride("regular")).toBeUndefined();
	await expect(resolveOllamaPick(id, actor, org, snapshot)).resolves.toEqual(
		selected,
	);
	await expect(
		resolveOllamaPick(id, actor, org, { ...snapshot, routeHash: "stale" }),
	).rejects.toThrow(/unavailable/);
	install(host, { ...other, baseUrl: "http://127.0.0.1:11436/v1" });
	await expect(resolveOllamaPick(id, actor, org)).rejects.toThrow(
		/unavailable/,
	);
});
it("checks current membership again, rejects cross-tenant and forged selections", async () => {
	install(host, { ...host, organizationId: "second" });
	const [{ models }] = await listOllamaServers(actor, org);
	await expect(
		resolveOllamaPick(models[0].id, actor, "second"),
	).rejects.toThrow(/unavailable/);
	mock.member.mockResolvedValue(false);
	await expect(resolveOllamaPick(models[0].id, actor, org)).rejects.toThrow(
		/unavailable/,
	);
	expect(await listOllamaServers(actor, org)).toEqual([]);
	await expect(
		resolveOllamaPick("ollama:http://example.com", actor, org),
	).rejects.toThrow(/unavailable/);
	expect(mock.fetch).toHaveBeenCalledTimes(1);
});
it("does not contact undeclared hosts, credential URLs, or ambiguous profiles", async () => {
	for (const url of [
		"http://example.com/v1",
		"http://127.0.0.1/v1?x=x",
		"http://127.0.0.1/admin",
	]) {
		install({ ...host, baseUrl: url });
		expect(await listOllamaServers(actor, org)).toEqual([]);
	}
	install(host, host);
	expect(await listOllamaServers(actor, org)).toEqual([]);
	expect(mock.fetch).not.toHaveBeenCalled();
});
it("isolates unavailable servers and bounds discovery responses", async () => {
	install(host, other);
	mock.fetch.mockRejectedValueOnce(new Error("slow"));
	const list = await listOllamaServers(actor, org);
	expect(list.map((s) => s.online)).toEqual([false, true]);
	vi.setSystemTime(Date.now() + 16000);
	mock.fetch.mockResolvedValueOnce(new Response(" ".repeat(262145)));
	expect((await listOllamaServers(actor, org))[0].online).toBe(false);
});
it("dispatch checks just the requested host and refuses a missing tag", async () => {
	install(host, other);
	const [{ models }] = await listOllamaServers(actor, org);
	vi.setSystemTime(Date.now() + 16000);
	mock.fetch.mockClear();
	await resolveOllamaPick(models[0].id, actor, org);
	expect(mock.fetch).toHaveBeenCalledTimes(1);
	expect(mock.fetch).toHaveBeenCalledWith(
		`${host.baseUrl}/models`,
		expect.objectContaining({ redirect: "error" }),
	);
	vi.setSystemTime(Date.now() + 16000);
	mock.fetch.mockResolvedValueOnce(Response.json({ data: [] }));
	await expect(resolveOllamaPick(models[0].id, actor, org)).rejects.toThrow(
		/unavailable/,
	);
});
