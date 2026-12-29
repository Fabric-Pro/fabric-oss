/** Creating a project requires only its title. Keep the draft and its sources together. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

// These tests cover interactions between hydration, debounce and saves.
vi.unmock("usehooks-ts");

const {
	createProjectMock,
	updateProjectMock,
	saveDraftMock,
	projectGetMock,
	listDraftsMock,
	checkNameMock,
	pushMock,
} = vi.hoisted(() => ({
	createProjectMock: vi.fn(),
	updateProjectMock: vi.fn(),
	saveDraftMock: vi.fn(),
	projectGetMock: vi.fn(),
	listDraftsMock: vi.fn(),
	checkNameMock: vi.fn(),
	pushMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
	useRouter: () => ({
		push: pushMock,
		replace: vi.fn(),
		prefetch: vi.fn(),
		back: vi.fn(),
	}),
	usePathname: () => "/app/projects/new",
	useSearchParams: () => new URLSearchParams(""),
}));

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({
		organizationId: "org_1",
		organizationSlug: "example-org",
		basePath: "/app/example-org",
	}),
}));

vi.mock("sonner", () => ({
	toast: {
		success: vi.fn(),
		error: vi.fn(),
		warning: vi.fn(),
	},
}));

vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		reports: {
			organizationProjects: {
				key: ({ input }: { input: unknown }) => [
					"reports.organizationProjects",
					input,
				],
			},
		},
		projects: {
			contexts: {
				list: {
					queryOptions: ({ input }: { input: unknown }) => ({
						queryKey: ["projects.contexts.list", input],
					}),
				},
			},
			list: {
				key: ({ input }: { input: unknown }) => [
					"projects.list",
					input,
				],
			},
			create: {
				mutationOptions: (opts: Record<string, unknown>) => ({
					mutationFn: async (input: unknown) =>
						createProjectMock(input),
					...opts,
				}),
			},
			update: {
				mutationOptions: (opts: Record<string, unknown>) => ({
					mutationFn: async (input: unknown) =>
						updateProjectMock(input),
					...opts,
				}),
			},
			saveDraft: {
				mutationOptions: (opts: Record<string, unknown>) => ({
					mutationFn: async (input: unknown) => saveDraftMock(input),
					...opts,
				}),
			},
			listDrafts: {
				queryOptions: ({ input }: { input: unknown }) => ({
					queryKey: ["projects.listDrafts", input] as const,
					queryFn: () => listDraftsMock(input),
				}),
			},
			get: {
				key: ({ input }: { input: unknown }) => ["projects.get", input],
				queryOptions: ({ input }: { input: unknown }) => ({
					queryKey: ["projects.get", input],
					queryFn: () => projectGetMock(input),
				}),
			},
			checkName: {
				queryOptions: ({ input }: { input: unknown }) => ({
					queryKey: ["projects.checkName", input] as const,
					queryFn: () => checkNameMock(input),
				}),
			},
		},
	},
}));

import { SimplifiedProjectForm } from "@saas/projects/components/SimplifiedProjectForm";

function renderForm(
	props: { projectId?: string; mode?: "create" | "edit" } = {},
) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	const invalidate = vi.spyOn(queryClient, "invalidateQueries");
	const view = render(
		<QueryClientProvider client={queryClient}>
			<SimplifiedProjectForm
				organizationId="org_1"
				projectId={props.projectId}
				mode={props.mode}
			/>
		</QueryClientProvider>,
	);
	return { invalidate, queryClient, view };
}

const BRIEF = "Simple brief";
vi.mock("@saas/projects/components/wizard/ContextPendingItemsList", () => ({
	ContextPendingItemsList: ({ projectId }: { projectId: string }) => (
		<p>Sources for {projectId}</p>
	),
}));
vi.mock("@saas/projects/components/ContextUploaderDialog", () => ({
	ContextUploaderDialog: ({
		projectId,
		initialSource,
		onOpenChange,
	}: {
		projectId: string;
		initialSource: string;
		onOpenChange: (value: boolean) => void;
	}) => (
		<button type="button" onClick={() => onOpenChange(false)}>
			Close {initialSource} for {projectId}
		</button>
	),
}));
vi.mock("@saas/projects/components/meeting-sources/AddMeetingMenu", () => ({
	UploadTranscriptDialog: ({
		projectId,
		onOpenChange,
	}: {
		projectId: string;
		onOpenChange: (value: boolean) => void;
	}) => (
		<button type="button" onClick={() => onOpenChange(false)}>
			Close transcript for {projectId}
		</button>
	),
}));
beforeEach(() => {
	vi.clearAllMocks();
	createProjectMock.mockResolvedValue({ project: { id: "proj_new" } });
	updateProjectMock.mockResolvedValue({ project: { id: "proj_draft" } });
	saveDraftMock.mockResolvedValue({
		created: true,
		project: { id: "proj_draft", draftKey: "key" },
	});
	listDraftsMock.mockResolvedValue({ drafts: [] });
	checkNameMock.mockResolvedValue({ available: true });
});

describe("SimplifiedProjectCreationForm — the fields it asks for", () => {
	it("needs only a nonblank name, with stale duplicate checks ignored", async () => {
		const user = userEvent.setup();
		checkNameMock.mockResolvedValue({ available: false });
		renderForm();
		const name = screen.getByLabelText("Project title");
		const submit = screen.getByRole("button", { name: "Create project" });
		expect(screen.queryByLabelText(/phase/i)).toBeNull();
		expect(screen.queryByLabelText(/development/i)).toBeNull();
		expect(
			screen.getByLabelText("Description (optional)"),
		).not.toBeRequired();
		await user.type(name, "  ");
		expect(submit).toBeDisabled();
		await user.type(name, "Portal");
		expect(submit).toBeEnabled();
		await screen.findByText("A project with this name already exists");
		expect(submit).toBeDisabled();
		await user.type(name, "s");
		expect(submit).toBeEnabled();
	});
	it.each([
		["Upload files", "file"],
		["Meeting transcript", "transcript"],
		["Connectors", "connectors"],
	])(
		"opens %s on the saved draft and preserves the source on activation",
		async (label, kind) => {
			const user = userEvent.setup();
			renderForm();
			const add = screen.getByRole("button", { name: label });
			expect(add).toBeDisabled();
			await user.type(screen.getByLabelText("Project title"), "Portal");
			await user.click(add);
			const close = await screen.findByRole("button", {
				name: `Close ${kind} for proj_draft`,
			});
			expect(
				screen.getByRole("button", { name: "Create project" }),
			).toBeDisabled();
			expect(screen.getByText("Sources for proj_draft")).toBeVisible();
			await user.click(close);
			await user.click(
				screen.getByRole("button", { name: "Create project" }),
			);
			await waitFor(() =>
				expect(pushMock).toHaveBeenCalledWith(
					"/app/example-org/projects/proj_new?tab=context",
				),
			);
			expect(saveDraftMock).toHaveBeenCalledTimes(1);
			expect(createProjectMock.mock.calls[0][0].draftKey).toBe(
				saveDraftMock.mock.calls[0][0].draftKey,
			);
		},
	);
	it("keeps creation available after a failed source draft and retries on demand", async () => {
		const user = userEvent.setup();
		saveDraftMock.mockRejectedValueOnce(new Error("Unavailable"));
		renderForm();
		await user.type(screen.getByLabelText("Project title"), "Portal");
		const add = screen.getByRole("button", { name: "Upload files" });
		await user.click(add);
		await screen.findByText(/Draft not saved/);
		expect(screen.getByTestId("simplified-create-project")).toBeEnabled();
		await user.click(add);
		await user.click(
			await screen.findByRole("button", {
				name: "Close file for proj_draft",
			}),
		);
		await waitFor(() => expect(add).toHaveFocus());
		expect(saveDraftMock).toHaveBeenCalledTimes(2);
	});
	it("starts with just a title without assigning a phase or generating anything", async () => {
		const user = userEvent.setup();
		renderForm();
		expect(screen.getByTestId("simplified-create-project")).toBeDisabled();
		await user.type(
			screen.getByTestId("simplified-project-name"),
			"Portal",
		);
		await user.click(
			screen.getByRole("button", { name: "Create project" }),
		);
		await waitFor(() =>
			expect(pushMock).toHaveBeenCalledWith(
				"/app/example-org/projects/proj_new",
			),
		);
		expect(createProjectMock).toHaveBeenCalledTimes(1);
		const input = createProjectMock.mock.calls[0][0];
		expect(input.name).toBe("Portal");
		expect(input).not.toHaveProperty("projectPhase");
		expect(input.expectedDevelopmentStartDate).toBeUndefined();
		expect(input.selectedDocumentTypes).toBeUndefined();
	});
});

describe("SimplifiedProjectCreationForm — creating a new project", () => {
	it("recovers draft saving after failed creation and offers retry for a failed save", async () => {
		const user = userEvent.setup();
		renderForm();
		await user.type(
			screen.getByTestId("simplified-project-name"),
			"Portal",
		);
		await user.type(
			screen.getByTestId("simplified-project-description"),
			BRIEF,
		);
		await screen.findByText("Draft saved", {}, { timeout: 3000 });
		createProjectMock.mockRejectedValueOnce(new Error("Unavailable"));
		await user.click(screen.getByTestId("simplified-create-project"));
		await waitFor(() =>
			expect(
				screen.getByTestId("simplified-create-project"),
			).toBeEnabled(),
		);
		saveDraftMock.mockRejectedValueOnce(new Error("Unavailable"));
		await user.type(screen.getByTestId("simplified-project-name"), "s");
		await user.click(
			await screen.findByRole(
				"button",
				{ name: "Retry" },
				{ timeout: 3000 },
			),
		);
		await screen.findByText("Draft saved");
		expect(saveDraftMock).toHaveBeenLastCalledWith(
			expect.objectContaining({ name: "Portals" }),
		);
	});

	it("creates the project and generates nothing", async () => {
		const user = userEvent.setup();
		const { invalidate } = renderForm();

		await user.type(
			screen.getByTestId("simplified-project-name"),
			"Portal",
		);
		await user.type(
			screen.getByTestId("simplified-project-description"),
			BRIEF,
		);
		await user.click(screen.getByTestId("simplified-create-project"));

		await waitFor(() => {
			expect(createProjectMock).toHaveBeenCalledTimes(1);
		});

		const payload = createProjectMock.mock.calls[0]?.[0];
		expect(payload).toMatchObject({
			name: "Portal",
			description: BRIEF,
			organizationId: "org_1",
		});
		expect(payload).not.toHaveProperty("projectPhase");
		expect(payload.expectedDevelopmentStartDate).toBeUndefined();
		// The two fields on the form and nothing that would start a job:
		// no repository, no backlog, no document selection or prompts.
		expect(payload).not.toHaveProperty("selectedDocumentTypes");
		expect(payload).not.toHaveProperty("documentPrompts");
		expect(payload).not.toHaveProperty("repositoryUrl");

		for (const key of [
			"projects.list",
			"reports.organizationProjects",
			"projects.listDrafts",
		]) {
			expect(invalidate).toHaveBeenCalledWith({
				queryKey: [key, { organizationId: "org_1" }],
			});
		}
		// Lands on the project, where the readiness checklist takes over.
		expect(pushMock).toHaveBeenCalledWith(
			"/app/example-org/projects/proj_new",
		);
	});

	// The form autosaves a DRAFT as the user types, so the create call must
	// activate that row rather than leaving it behind as a second project.
	it("submits the draftKey it has been autosaving under", async () => {
		const user = userEvent.setup();
		renderForm();

		await user.type(
			screen.getByTestId("simplified-project-name"),
			"Portal",
		);
		await user.type(
			screen.getByTestId("simplified-project-description"),
			BRIEF,
		);

		await waitFor(() => {
			expect(saveDraftMock).toHaveBeenCalled();
		});
		const autosavedKey = saveDraftMock.mock.calls[0]?.[0]?.draftKey;
		expect(autosavedKey).toBeTruthy();

		await user.click(screen.getByTestId("simplified-create-project"));

		await waitFor(() => {
			expect(createProjectMock).toHaveBeenCalledTimes(1);
		});
		expect(createProjectMock.mock.calls[0]?.[0]?.draftKey).toBe(
			autosavedKey,
		);
	});

	// The autosave must not skip a save because a previous one is still in
	// flight: the debounce fires only on a CHANGE, so a dropped save is never
	// retried and the edit is lost the moment the tab closes. Asserting that
	// saveDraft was called at all would not catch it — the assertion has to be
	// that the LAST call carries the final text.
	it("sends the last edit even when saves overlap", async () => {
		const user = userEvent.setup();
		// Never resolves, so every save after the first one overlaps it.
		saveDraftMock.mockImplementation(() => new Promise(() => {}));
		renderForm();

		await user.type(
			screen.getByTestId("simplified-project-name"),
			"Portal",
		);
		await waitFor(() => {
			expect(saveDraftMock).toHaveBeenCalled();
		});

		await user.type(
			screen.getByTestId("simplified-project-name"),
			" rewrite",
		);

		await waitFor(() => {
			const calls = saveDraftMock.mock.calls;
			expect(calls[calls.length - 1]?.[0]?.name).toBe("Portal rewrite");
		});
	});
});

describe("SimplifiedProjectCreationForm — resuming a draft", () => {
	const draft = {
		project: {
			id: "proj_draft",
			name: "Half-finished",
			description: BRIEF,
			status: "DRAFT",
			draftKey: "draft-key-from-server",
			projectPhase: "DEVELOPMENT_EXECUTION",
			expectedDevelopmentStartDate: null,
		},
	};

	it.each([true, false])(
		"returns to Context only when the resumed draft contains sources (%s)",
		async (hasSources) => {
			const user = userEvent.setup();
			projectGetMock.mockResolvedValue(draft);
			const { queryClient } = renderForm({ projectId: "proj_draft" });
			await screen.findByDisplayValue(draft.project.name);
			queryClient.setQueryData(
				[
					"projects.contexts.list",
					{ organizationId: "org_1", projectId: "proj_draft" },
				],
				{ contexts: hasSources ? [{ id: "source_a" }] : [] },
			);
			await user.click(screen.getByTestId("simplified-create-project"));
			await waitFor(() =>
				expect(pushMock).toHaveBeenCalledWith(
					`/app/example-org/projects/proj_draft${hasSources ? "?tab=context" : ""}`,
				),
			);
		},
	);
	it("does not write back a resumed draft until the user edits it", async () => {
		projectGetMock.mockResolvedValue(draft);
		renderForm({ projectId: "proj_draft" });
		const name = await screen.findByDisplayValue(draft.project.name);
		// Wait through the 500 ms autosave window before making a real edit.
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 600));
		});
		expect(saveDraftMock).not.toHaveBeenCalled();
		await userEvent.setup().type(name, "!");
		await waitFor(() =>
			expect(saveDraftMock).toHaveBeenCalledWith(
				expect.objectContaining({
					draftKey: draft.project.draftKey,
					name: `${draft.project.name}!`,
				}),
			),
		);
	});
	it("prepopulates from the saved draft", async () => {
		projectGetMock.mockResolvedValue(draft);
		renderForm({ projectId: "proj_draft" });

		await waitFor(() => {
			expect(screen.getByTestId("simplified-project-name")).toHaveValue(
				"Half-finished",
			);
		});
		expect(
			screen.getByTestId("simplified-project-description"),
		).toHaveValue(BRIEF);
	});

	// The load-bearing assertion. `projects.create({ draftKey })` would take
	// the activation branch, which writes `techStack: input.techStack || []`
	// and blanks the arrays a draft abandoned at the old step 2/3 had saved.
	it("activates through update, never through create", async () => {
		const user = userEvent.setup();
		projectGetMock.mockResolvedValue(draft);
		renderForm({ projectId: "proj_draft" });

		await waitFor(() => {
			expect(screen.getByTestId("simplified-project-name")).toHaveValue(
				"Half-finished",
			);
		});

		await user.click(screen.getByTestId("simplified-create-project"));

		await waitFor(() => {
			expect(updateProjectMock).toHaveBeenCalledTimes(1);
		});
		expect(createProjectMock).not.toHaveBeenCalled();
		expect(updateProjectMock.mock.calls[0]?.[0]).toMatchObject({
			id: "proj_draft",
			status: "ACTIVE",
		});
		// Absent, not empty — Prisma ignores `undefined`, so whatever the draft
		// had saved survives activation.
		const payload = updateProjectMock.mock.calls[0]?.[0];
		expect(payload).not.toHaveProperty("techStack");
		expect(payload).not.toHaveProperty("features");
		expect(payload).not.toHaveProperty("projectTypes");
	});

	it("autosaves under the draftKey already on the row", async () => {
		const user = userEvent.setup();
		projectGetMock.mockResolvedValue(draft);
		renderForm({ projectId: "proj_draft" });

		await waitFor(() => {
			expect(screen.getByTestId("simplified-project-name")).toHaveValue(
				"Half-finished",
			);
		});

		await user.type(screen.getByTestId("simplified-project-name"), " v2");

		await waitFor(() => {
			expect(saveDraftMock).toHaveBeenCalled();
		});
		for (const call of saveDraftMock.mock.calls) {
			expect(call[0].draftKey).toBe("draft-key-from-server");
		}
	});

	// A DRAFT written by the v1 API or the agent tool has no draftKey. Minting
	// one here would upsert a second draft beside the one being resumed; the
	// row still activates through `update`, so nothing is lost by not saving.
	it("does not autosave a draft that has no draftKey", async () => {
		const user = userEvent.setup();
		projectGetMock.mockResolvedValue({
			project: { ...draft.project, draftKey: null },
		});
		renderForm({ projectId: "proj_draft" });

		await waitFor(() => {
			expect(screen.getByTestId("simplified-project-name")).toHaveValue(
				"Half-finished",
			);
		});

		await user.type(screen.getByTestId("simplified-project-name"), " v2");
		await new Promise((resolve) => setTimeout(resolve, 700));

		expect(saveDraftMock).not.toHaveBeenCalled();

		await user.click(screen.getByTestId("simplified-create-project"));
		await waitFor(() => {
			expect(updateProjectMock).toHaveBeenCalledTimes(1);
		});
	});
});

describe("SimplifiedProjectForm — editing a live project", () => {
	const liveProject = {
		project: {
			id: "proj_live",
			name: "Customer portal",
			description: BRIEF,
			status: "ACTIVE",
			draftKey: null,
			projectPhase: "DEVELOPMENT_EXECUTION",
			expectedDevelopmentStartDate: null,
			canUpdateProject: true,
		},
	};

	beforeEach(() => {
		projectGetMock.mockResolvedValue(liveProject);
		updateProjectMock.mockResolvedValue({ project: { id: "proj_live" } });
	});

	async function renderEditor() {
		const form = renderForm({ projectId: "proj_live", mode: "edit" });
		await waitFor(() => {
			expect(screen.getByTestId("simplified-project-name")).toHaveValue(
				"Customer portal",
			);
		});
		return form;
	}

	it("does not present a blank edit form when the project read fails", async () => {
		projectGetMock.mockRejectedValueOnce(new Error("unavailable"));
		renderForm({ projectId: "proj_live", mode: "edit" });
		const retry = await screen.findByRole("button", { name: "Try again" });
		expect(screen.queryByTestId("simplified-project-name")).toBeNull();
		await userEvent.click(retry);
		await waitFor(() =>
			expect(screen.getByTestId("simplified-project-name")).toHaveValue(
				"Customer portal",
			),
		);
	});

	it("prefills the name and description from the live project", async () => {
		await renderEditor();

		expect(
			screen.getByTestId("simplified-project-description"),
		).toHaveValue(BRIEF);
		expect(
			screen.getByTestId("simplified-create-project"),
		).toHaveTextContent("Save changes");
	});

	// The whole difference between editing and activating a draft. Sending
	// `status` here would let an ordinary edit re-activate a project that had
	// been archived.
	it("saves without writing the project's status", async () => {
		const user = userEvent.setup();
		const { invalidate, queryClient, view } = await renderEditor();

		await user.clear(screen.getByTestId("simplified-project-name"));
		await user.type(
			screen.getByTestId("simplified-project-name"),
			"Partner portal",
		);
		await user.click(screen.getByTestId("simplified-create-project"));

		await waitFor(() => {
			expect(updateProjectMock).toHaveBeenCalledTimes(1);
		});
		const payload = updateProjectMock.mock.calls[0]?.[0];
		expect(payload).toMatchObject({
			id: "proj_live",
			name: "Partner portal",
		});
		expect(payload).not.toHaveProperty("status");
		expect(payload).not.toHaveProperty("projectPhase");
		expect(payload).not.toHaveProperty("expectedDevelopmentStartDate");
		expect(createProjectMock).not.toHaveBeenCalled();
		for (const key of ["projects.list", "reports.organizationProjects"]) {
			expect(invalidate).toHaveBeenCalledWith({
				queryKey: [key, { organizationId: "org_1" }],
			});
		}
		expect(invalidate).toHaveBeenCalledWith({
			queryKey: [
				"projects.get",
				{ id: "proj_live", organizationId: "org_1" },
			],
			refetchType: "none",
		});
		expect(pushMock).toHaveBeenCalledWith(
			"/app/example-org/projects/proj_live",
		);
		// A stale refetch is too late if the previous name already seeded
		// the new editor. Reopen against the very same client.
		view.unmount();
		projectGetMock.mockResolvedValue({
			project: { ...liveProject.project, name: "Partner portal" },
		});
		render(
			<QueryClientProvider client={queryClient}>
				<SimplifiedProjectForm
					organizationId="org_1"
					projectId="proj_live"
					mode="edit"
				/>
			</QueryClientProvider>,
		);
		await waitFor(() =>
			expect(screen.getByTestId("simplified-project-name")).toHaveValue(
				"Partner portal",
			),
		);
	});

	// A live project is not a draft. Autosaving one would write a DRAFT row
	// beside it and surface the project in the "unfinished draft" banner.
	it("never autosaves a draft while editing", async () => {
		const user = userEvent.setup();
		await renderEditor();

		await user.type(
			screen.getByTestId("simplified-project-name"),
			" rebuilt",
		);
		await new Promise((resolve) => setTimeout(resolve, 700));

		expect(saveDraftMock).not.toHaveBeenCalled();
	});

	// `checkName` has no notion of "except this one", so leaving the name
	// untouched would report the project as a duplicate of itself and disable
	// the save button.
	it("does not flag the project's own name as taken", async () => {
		checkNameMock.mockResolvedValue({ available: false });
		await renderEditor();

		await waitFor(() => {
			expect(
				screen.getByTestId("simplified-create-project"),
			).toBeEnabled();
		});
		expect(checkNameMock).not.toHaveBeenCalled();
	});
});
