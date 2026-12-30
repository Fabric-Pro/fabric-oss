import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { ProjectSourceReader } from "../ProjectSourceReader";

const { manifest, inspect, getQueryData } = vi.hoisted(() => ({
	manifest: vi.fn(),
	getQueryData: vi.fn(),
	inspect: vi.fn(),
}));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: { contexts: { manifest } },
		contextQuality: { inspect },
	},
}));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
const scope = { organizationId: "org", projectId: "project" };
const reference = {
	citation: 1,
	title: "Review",
	revision: "a".repeat(64),
	excerpt: "<img src='example'>",
	offset: 2,
	truncated: true,
};
const source = {
	sourceId: "source",
	title: reference.title,
	revision: reference.revision,
	indexingExcluded: false,
};
const page = {
	...scope,
	total: 1,
	sources: [source],
	pagination: { offset: 0, nextOffset: null, hasMore: false },
};
const row = { ...source, ...scope, content: `😀 ${reference.excerpt} later` };
vi.mock("@tanstack/react-query", () => ({
	useQueryClient: () => ({ getQueryData }),
}));
vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		projects: {
			contexts: {
				list: {
					queryOptions: ({ input }: { input: typeof scope }) => ({
						queryKey: ["list", input],
					}),
				},
			},
		},
	},
}));
beforeEach(() => {
	getQueryData.mockReset();
	manifest.mockReset().mockResolvedValue(page);
	inspect.mockReset().mockResolvedValue(row);
	render(<ProjectSourceReader {...scope} reference={reference} />);
});
async function openSource() {
	const button = screen.getByRole("button", { name: "openSource" });
	button.focus();
	await userEvent.keyboard("{Enter}");
}
it("opens a verified passage only on request, counting Unicode code points", async () => {
	expect(manifest).not.toHaveBeenCalled();
	manifest
		.mockResolvedValueOnce({
			...page,
			total: 2,
			sources: [
				{ ...source, sourceId: "other", revision: "b".repeat(64) },
			],
			pagination: { offset: 0, nextOffset: 1, hasMore: true },
		})
		.mockResolvedValueOnce({
			...page,
			total: 2,
			pagination: { ...page.pagination, offset: 1 },
		});
	await openSource();
	await screen.findByRole("button", { name: "showExcerpt" });
	expect(manifest).toHaveBeenLastCalledWith(
		expect.objectContaining({
			...scope,
			offset: 1,
			includeCodeContexts: false,
		}),
		expect.objectContaining({ signal: expect.any(AbortSignal) }),
	);
	expect(inspect).toHaveBeenCalledWith(
		{
			...scope,
			sourceId: source.sourceId,
		},
		expect.objectContaining({ signal: expect.any(AbortSignal) }),
	);
	expect(document.querySelector("mark")?.textContent).toBe(reference.excerpt);
	expect(document.querySelector("img")).toBeNull();
	expect(document.body.textContent).toContain("later");
	await userEvent.click(screen.getByRole("button", { name: "showExcerpt" }));
	expect(document.body.textContent).not.toContain("later");
});
it.each([
	{ organizationId: "other" },
	{ projectId: "other" },
	{ revision: "b".repeat(64) },
	{ indexingExcluded: true },
	{ sourceId: "other" },
	{ content: "different text later" },
	{ title: "changed" },
])("withholds a changed source %o", async (change) => {
	inspect.mockResolvedValueOnce({ ...row, ...change });
	await openSource();
	expect(await screen.findByRole("status")).toHaveTextContent(
		"sourceUnavailable",
	);
	expect(document.body.textContent).not.toContain("later");
	expect(document.body.textContent).toContain(reference.excerpt);
});
it("stops before loading any body on duplicate matches", async () => {
	manifest.mockResolvedValueOnce({
		...page,
		total: 2,
		sources: [source, { ...source, sourceId: "other" }],
	});
	await openSource();
	await screen.findByRole("status");
	expect(inspect).not.toHaveBeenCalled();
});
it("keeps the excerpt and permits a retry when access is denied", async () => {
	inspect.mockRejectedValueOnce(new Error("private diagnostic"));
	await openSource();
	await screen.findByRole("status");
	expect(document.body.textContent).not.toContain("private diagnostic");
	await openSource();
	await screen.findByRole("button", { name: "showExcerpt" });
});

it("locates a source among cached indexed files with just one fresh body read", async () => {
	const contexts = Array.from({ length: 601 }, (_, i) => ({
		...scope,
		type: "CODE_FILE",
		id: `file-${i}`,
		sourceTitle: `sample-${i}`,
	}));
	contexts.push({
		...scope,
		type: "TEXT",
		id: source.sourceId,
		sourceTitle: source.title,
	});
	getQueryData.mockReturnValue({
		contexts,
		total: contexts.length,
		hasMore: false,
	});
	await openSource();
	await screen.findByRole("button", { name: "showExcerpt" });
	expect(getQueryData).toHaveBeenCalledWith(["list", scope]);
	expect(manifest).not.toHaveBeenCalled();
	expect(inspect).toHaveBeenCalledTimes(1);
});
it("bounds replay work and ignores cached rows from another project", async () => {
	getQueryData.mockReturnValue({
		contexts: [
			{
				...scope,
				projectId: "other",
				id: "foreign",
				sourceTitle: source.title,
			},
		],
		total: 1,
		hasMore: false,
	});
	manifest.mockResolvedValueOnce({ ...page, total: 501 });
	await openSource();
	await screen.findByRole("status");
	expect(inspect).not.toHaveBeenCalled();
});
it("keeps keyboard focus while loading and aborts the read on close", async () => {
	manifest.mockImplementationOnce(() => new Promise(() => {}));
	await openSource();
	const pending = await screen.findByRole("button", {
		name: "openingSource",
	});
	expect(pending).toHaveFocus();
	await userEvent.keyboard("{Enter}");
	expect(manifest).toHaveBeenCalledTimes(1);
	cleanup();
	expect(manifest.mock.calls[0][1].signal.aborted).toBe(true);
});
