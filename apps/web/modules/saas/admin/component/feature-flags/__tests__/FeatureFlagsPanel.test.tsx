import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import {
	hashKey,
	QueryClient,
	QueryClientProvider,
} from "@tanstack/react-query";
import {
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FeatureFlagsPanel } from "../FeatureFlagsPanel";
import { OrgFeatureFlagsPanel } from "../OrgFeatureFlagsPanel";

const setMutate = vi.fn();
const resetMutate = vi.fn();
const policyMutate = vi.fn();

const flagRow = (over = {}) => ({
	key: "PERSONAL_MEETINGS",
	enabled: false,
	source: "default",
	label: "Personal meetings in Meeting Digest",
	description:
		"Adds the All Meetings filter. Personal transcripts are never stored.",
	envVar: "FABRIC_FEATURE_PERSONAL_MEETINGS",
	default: false,
	note: "Privacy-sensitive (#1899).",
	// The list procedure normalizes this to a boolean for every flag.
	orgScopable: false,
	...over,
});

const defaultListQueryFn = async () => ({ flags: [flagRow()] });

// A flag currently held ON by an explicit override — the only state in which
// the "Reset to default" control is offered.
const overriddenListQueryFn = async () => ({
	flags: [flagRow({ enabled: true, source: "override" })],
});

// `listQueryFn` is swapped per-test (success vs. rejection) so the error
// test doesn't need a second mock module — the query-error test overrides
// it before rendering, and `afterEach` restores the default so later tests
// aren't affected.
let listQueryFn = defaultListQueryFn;

const defaultOrgListQueryFn = async () => ({
	flags: [flagRow({ envVar: null, orgOverride: undefined })],
});

// Swapped per-test the same way as `listQueryFn`, for the organization panel.
let orgListQueryFn: () => Promise<{ flags: unknown[] }> = defaultOrgListQueryFn;

afterEach(() => {
	listQueryFn = defaultListQueryFn;
	orgListQueryFn = defaultOrgListQueryFn;
	toastErrorMock.mockClear();
	setMutate.mockReset();
	resetMutate.mockReset();
	policyMutate.mockReset();
});

const { confirmMock, toastErrorMock, LIST_PATH } = vi.hoisted(() => ({
	confirmMock: vi.fn(),
	toastErrorMock: vi.fn(),
	LIST_PATH: ["admin", "featureFlags", "list"],
}));

vi.mock("sonner", () => ({ toast: { error: toastErrorMock } }));

vi.mock("@saas/shared/components/ConfirmationAlertProvider", () => ({
	useConfirmationAlert: () => ({ confirm: confirmMock }),
}));

// Stubbed: the disclosure fetches its own enrolment data, and this file's orpc
// mock deliberately models only the three instance-wide procedures. What the
// panel owns is WHETHER the child is mounted, which the stub answers exactly;
// what the child renders has its own test file.
vi.mock("../NewDisabledFlagsSection", async (importOriginal) => ({
	...(await importOriginal<typeof import("../NewDisabledFlagsSection")>()),
	NewDisabledFlagsSection: () => null,
}));

vi.mock("../FlagEnrolmentDisclosure", () => ({
	FlagEnrolmentDisclosure: ({ flagKey }: { flagKey: string }) => (
		<span data-testid="flag-enrolment">{flagKey}</span>
	),
}));

// Mirrors @orpc/tanstack-query's REAL key semantics. The three builders are
// NOT interchangeable:
//
//   queryOptions({ input }).queryKey → [path, { input, type: "query" }]  (full)
//   queryKey({ input })              → [path, { input, type: "query" }]  (full)
//   key()                            → [path, {}]                       (partial)
//
// The partial form exists for `invalidateQueries`, which matches by prefix.
// `setQueryData` hashes EXACTLY, so patching with `key()` writes to a cache
// entry no component subscribes to — silently, since the updater just receives
// `undefined`.
//
// This mock previously returned the same array from `queryOptions().queryKey`
// and `key()`, making the two forms indistinguishable under test. That is what
// let the panel ship patching the wrong key: every assertion below passed while
// the real admin console never updated until a full page reload. Keep them
// distinct. #2138.
vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		admin: {
			featureFlags: {
				newDisabled: {
					key: () => [["admin", "featureFlags", "newDisabled"], {}],
				},
				setRetentionPolicy: {
					mutationOptions: () => ({ mutationFn: policyMutate }),
				},
				listForOrg: {
					queryKey: () => ["example-org-flags"],
					queryOptions: () => ({
						queryKey: ["example-org-flags"],
						queryFn: () => orgListQueryFn(),
					}),
				},
				setForOrg: {
					mutationOptions: () => ({ mutationFn: setMutate }),
				},
				clearForOrg: {
					mutationOptions: () => ({ mutationFn: resetMutate }),
				},
				list: {
					queryOptions: () => ({
						queryKey: [LIST_PATH, { input: {}, type: "query" }],
						queryFn: () => listQueryFn(),
					}),
					queryKey: (options?: { input?: unknown }) => [
						LIST_PATH,
						{ input: options?.input, type: "query" },
					],
					key: () => [LIST_PATH, {}],
				},
				set: {
					mutationOptions: () => ({ mutationFn: setMutate }),
				},
				reset: {
					mutationOptions: () => ({ mutationFn: resetMutate }),
				},
				setCleanupExemption: {
					mutationOptions: () => ({ mutationFn: vi.fn() }),
				},
				setCleanupProposalProject: {
					mutationOptions: () => ({ mutationFn: vi.fn() }),
				},
				searchCleanupProposalProjects: {
					queryOptions: () => ({
						queryKey: ["cleanup-proposal-projects"],
						queryFn: async () => ({ projects: [] }),
					}),
				},
			},
		},
	},
}));

function renderPanel(org = false) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(
		<QueryClientProvider client={client}>
			{org ? (
				<OrgFeatureFlagsPanel organizationId="example-org" />
			) : (
				<FeatureFlagsPanel />
			)}
		</QueryClientProvider>,
	);
}

describe("FeatureFlagsPanel", () => {
	it("offers cleanup but no global toggle for an organization-only flag", async () => {
		const key = "CROSS_PROJECT_AI_CONTEXT";
		listQueryFn = async () => ({
			flags: [
				flagRow({
					key,
					organizationOnly: true,
					orgScopable: true,
					hasIgnoredOverride: true,
				}),
			],
		});
		resetMutate.mockResolvedValue({
			success: true,
			enabled: false,
			source: "default",
		});
		renderPanel();
		expect(await screen.findByText("Per organization only")).toBeVisible();
		expect(
			screen.queryByRole("switch", { name: flagRow().label }),
		).toBeNull();
		expect(screen.getByTestId("flag-enrolment")).toHaveTextContent(key);
		await userEvent.click(
			screen.getByRole("button", { name: "Remove unused override" }),
		);
		await waitFor(() => expect(resetMutate).toHaveBeenCalled());
		await waitFor(() =>
			expect(screen.queryByText("Remove unused override")).toBeNull(),
		);
	});
	it("labels the unenrolled organization choice as off", async () => {
		orgListQueryFn = async () => ({
			flags: [
				flagRow({
					key: "CROSS_PROJECT_AI_CONTEXT",
					organizationOnly: true,
					orgOverride: null,
				}),
			],
		});
		renderPanel(true);
		expect(await screen.findByText("Off until enabled here")).toBeVisible();
		expect(screen.getByRole("combobox")).toHaveTextContent("Default (off)");
	});
	it("saves the deployment retention period while rollout is off", async () => {
		policyMutate.mockResolvedValue({ retentionDays: 90, revision: 1 });
		renderPanel();
		const input = await screen.findByRole("spinbutton", {
			name: "Retention period in days",
		});
		expect(input).toHaveValue(60);
		fireEvent.change(input, { target: { value: "90" } });
		await userEvent.click(
			screen.getByRole("button", { name: "Save retention period" }),
		);
		await waitFor(() =>
			expect(policyMutate).toHaveBeenCalledWith(
				{ retentionDays: 90 },
				expect.anything(),
			),
		);
	});

	it("requires a new worker-value attestation when adoption is reopened", async () => {
		listQueryFn = async () => ({
			flags: [
				flagRow({
					key: "NEWSLETTER_APPROVAL_CHAT",
					enabled: true,
					source: "default",
					canAdoptInherited: true,
				}),
			],
		});
		setMutate.mockResolvedValue({ success: true, enabled: true });
		renderPanel();
		await userEvent.click(
			await screen.findByRole("button", { name: "Adopt current value" }),
		);
		const dialog = await screen.findByRole("alertdialog");
		const action = within(dialog).getByRole("button", {
			name: "Adopt current value",
		});
		expect(action).toBeDisabled();
		expect(setMutate).not.toHaveBeenCalled();
		await userEvent.click(
			within(dialog).getByRole("checkbox", {
				name: /I checked the web app and every serving worker/,
			}),
		);
		expect(action).toBeEnabled();
		await userEvent.click(
			within(dialog).getByRole("button", { name: "Cancel" }),
		);
		await userEvent.click(
			screen.getByRole("button", { name: "Adopt current value" }),
		);
		const reopened = await screen.findByRole("alertdialog");
		expect(
			within(reopened).getByRole("button", {
				name: "Adopt current value",
			}),
		).toBeDisabled();
		await userEvent.click(
			within(reopened).getByRole("checkbox", {
				name: /I checked the web app and every serving worker/,
			}),
		);
		await userEvent.click(
			within(reopened).getByRole("button", {
				name: "Adopt current value",
			}),
		);
		await waitFor(() =>
			expect(setMutate.mock.calls[0][0]).toEqual({
				key: "NEWSLETTER_APPROVAL_CHAT",
				enabled: true,
				adoptInherited: true,
				verifiedWorkerEnabled: true,
			}),
		);
	});
	it("warns before retrying a disable and leaves the switch on while the operator decides", async () => {
		const since = "2026-01-01T00:00:00.000Z";
		listQueryFn = overriddenListQueryFn;
		confirmMock.mockClear();
		setMutate.mockResolvedValueOnce({
			success: false,
			enabled: true,
			confirmDisableSince: since,
			retentionDays: 90,
			policyRevision: 3,
		});
		setMutate.mockResolvedValueOnce({ success: true, enabled: false });
		renderPanel();
		const toggle = await screen.findByRole("switch", {
			name: "Personal meetings in Meeting Digest",
		});
		await userEvent.click(toggle);
		await waitFor(() => expect(confirmMock).toHaveBeenCalledOnce());
		expect(toggle).toBeChecked();
		expect(setMutate).toHaveBeenCalledOnce();
		const dialog = confirmMock.mock.calls[0][0];
		expect(dialog.message).toContain(
			"off state has not been tested recently",
		);
		expect(dialog.message).toContain("at least 90 days");
		dialog.onConfirm();
		await waitFor(() => expect(toggle).not.toBeChecked());
		expect(setMutate.mock.calls[1][0]).toEqual({
			key: "PERSONAL_MEETINGS",
			enabled: false,
			confirmedSince: since,
			confirmedPolicyRevision: 3,
		});
	});

	it("links a filed cleanup proposal in the configured project's inbox", async () => {
		listQueryFn = async () => ({
			cleanupProposalProject: {
				id: "project_example",
				name: "Example project",
				organizationName: "Example Org",
				organizationSlug: "example-org",
			},
			flags: [
				flagRow({
					key: "FEATURE_FLAG_RETENTION",
					label: "Feature flag retention",
					enabled: true,
				}),
				flagRow({
					lifecycle: {
						doNotAutoRemove: false,
						exemptByDesign: false,
						cleanupPrompted: true,
						cleanupDraft: null,
						cleanupProposalId: "proposal_example",
					},
				}),
			],
		});
		renderPanel();

		const link = await screen.findByRole("link", {
			name: /Cleanup proposal in review/,
		});
		expect(link).toHaveAttribute(
			"href",
			"/app/example-org/projects/project_example?tab=stories&proposal=proposal_example",
		);
		expect(
			screen.getByText("Example project (Example Org)"),
		).toBeInTheDocument();
		expect(
			screen.queryByText("Prepare cleanup ticket"),
		).not.toBeInTheDocument();
	});

	it("refreshes cleanup controls after changing the retention rollout flag", async () => {
		const cleanupDraft = "Review the flag and associated dead code.";
		let enabled = false;
		listQueryFn = async () => ({
			flags: [
				flagRow({
					key: "FEATURE_FLAG_RETENTION",
					label: "Feature flag retention",
					enabled,
				}),
				flagRow({
					lifecycle: enabled
						? {
								doNotAutoRemove: false,
								exemptByDesign: false,
								cleanupDraft,
							}
						: null,
				}),
			],
		});
		setMutate.mockImplementation(async (input: { enabled: boolean }) => {
			enabled = input.enabled;
			return { success: true, enabled };
		});
		renderPanel();

		const rollout = await screen.findByRole("switch", {
			name: "Feature flag retention",
		});
		expect(
			screen.queryByText("Prepare cleanup ticket"),
		).not.toBeInTheDocument();
		await userEvent.click(rollout);
		await userEvent.click(
			await screen.findByText("Prepare cleanup ticket"),
		);
		expect(
			screen.getByRole("textbox", {
				name: "Cleanup ticket for PERSONAL_MEETINGS",
			}),
		).toHaveValue(cleanupDraft);
		await userEvent.click(rollout);
		await waitFor(() =>
			expect(
				screen.queryByText("Prepare cleanup ticket"),
			).not.toBeInTheDocument(),
		);
	});

	it("lists each registered flag with its label and resolution source", async () => {
		renderPanel();
		expect(
			await screen.findByText("Personal meetings in Meeting Digest"),
		).toBeInTheDocument();
		expect(screen.getByText(/default/i)).toBeInTheDocument();
		expect(
			screen.getByText(/FABRIC_FEATURE_PERSONAL_MEETINGS/),
		).toBeInTheDocument();
	});

	// The disclosure below is what makes the allowlist readable, and it is
	// offered ONLY for a flag the resolver honours per organization —
	// rendering it elsewhere would imply an override level that does not
	// exist there. Both directions, because the interesting failure is it
	// appearing where it should not.
	it("offers no per-organization enrolment for a flag that is not org-scopable", async () => {
		renderPanel();
		await screen.findByText("Personal meetings in Meeting Digest");

		expect(screen.queryByTestId("flag-enrolment")).toBeNull();
	});

	it("offers per-organization enrolment for an org-scopable flag", async () => {
		listQueryFn = async () => ({
			flags: [flagRow({ orgScopable: true })],
		});
		renderPanel();
		await screen.findByText("Personal meetings in Meeting Digest");

		expect(await screen.findByTestId("flag-enrolment")).toBeInTheDocument();
	});

	it("shows the risk note when the registry declares one", async () => {
		renderPanel();
		expect(
			await screen.findByText(/Privacy-sensitive/),
		).toBeInTheDocument();
	});

	it("calls the set mutation when the switch is toggled", async () => {
		setMutate.mockResolvedValue({ success: true, enabled: true });
		renderPanel();

		const toggle = await screen.findByRole("switch", {
			name: /Personal meetings in Meeting Digest/i,
		});
		await userEvent.click(toggle);

		await waitFor(() => {
			// react-query v5's mutation runner invokes `mutationFn(variables,
			// mutationFnContext)` — the second arg is an internal context
			// object (client/meta/mutationKey), not something callers pass.
			// Assert on the first call's first argument rather than
			// `toHaveBeenCalledWith`, which requires an exact argument-list
			// match and would fail here regardless of what the component does.
			expect(setMutate).toHaveBeenCalled();
			expect(setMutate.mock.calls[0][0]).toEqual({
				key: "PERSONAL_MEETINGS",
				enabled: true,
			});
		});
	});

	it("shows an error message and no flag rows when the list query fails", async () => {
		listQueryFn = async () => {
			throw new Error("network down");
		};
		renderPanel();

		expect(
			await screen.findByText(/failed to load feature flags/i),
		).toBeInTheDocument();
		expect(
			screen.queryByText("Personal meetings in Meeting Digest"),
		).not.toBeInTheDocument();
	});

	it("shows an empty-state message when there are no registered flags", async () => {
		listQueryFn = async () => ({ flags: [] });
		renderPanel();

		expect(
			await screen.findByText(/no feature flags registered/i),
		).toBeInTheDocument();
	});

	it("patches the toggled flag from the mutation response without refetching, so the switch does not flap back on a stale-replica read (regression: multi-replica read-after-write)", async () => {
		// A real refetch would re-invoke the list query function. Spying on
		// it lets this test prove no refetch happens — the whole point of
		// patching the cache from the mutation result instead of
		// invalidating. See the `onSuccess` comment in FeatureFlagsPanel.tsx
		// for why: each web replica has an independent 10s flag cache
		// (values-prod.yaml `replicas: 2`), so a refetch right after a write
		// can land on a replica whose cache still has the OLD value, and the
		// switch visibly snaps back with no further refetch scheduled.
		const listQueryFnSpy = vi.fn(defaultListQueryFn);
		listQueryFn = listQueryFnSpy;
		setMutate.mockResolvedValue({ success: true, enabled: true });
		renderPanel();

		const toggle = await screen.findByRole("switch", {
			name: /Personal meetings in Meeting Digest/i,
		});
		expect(toggle).not.toBeChecked();
		expect(screen.getByText(/default/i)).toBeInTheDocument();

		await userEvent.click(toggle);

		await waitFor(() => {
			expect(toggle).toBeChecked();
		});
		expect(await screen.findByText(/Set here/)).toBeInTheDocument();

		// The list query function must have run exactly once — the initial
		// mount fetch. If `onSuccess` invalidated the query instead of
		// patching it, this would be 2.
		expect(listQueryFnSpy).toHaveBeenCalledTimes(1);
	});

	it("surfaces an error toast when the set mutation fails", async () => {
		setMutate.mockRejectedValue(new Error("could not persist flag"));
		renderPanel();

		const toggle = await screen.findByRole("switch", {
			name: /Personal meetings in Meeting Digest/i,
		});
		await userEvent.click(toggle);

		await waitFor(() => {
			expect(toastErrorMock).toHaveBeenCalledWith(
				"Failed to update feature flag",
				expect.objectContaining({
					description: "could not persist flag",
				}),
			);
		});
	});

	it("does NOT offer Reset to default for a flag resolved from env/default", async () => {
		renderPanel(); // default fixture → source "default"
		await screen.findByText("Personal meetings in Meeting Digest");
		expect(
			screen.queryByRole("button", { name: /reset to default/i }),
		).not.toBeInTheDocument();
	});

	it("offers Reset to default only when the source is an explicit override", async () => {
		listQueryFn = overriddenListQueryFn;
		renderPanel();
		expect(
			await screen.findByRole("button", { name: /reset to default/i }),
		).toBeInTheDocument();
	});

	it("calls the reset mutation and patches the row back to its default without refetching", async () => {
		const listQueryFnSpy = vi.fn(overriddenListQueryFn);
		listQueryFn = listQueryFnSpy;
		// Server's authoritative post-clear resolution: back to default/off.
		resetMutate.mockResolvedValue({
			success: true,
			enabled: false,
			source: "default",
		});
		renderPanel();

		const resetBtn = await screen.findByRole("button", {
			name: /reset to default/i,
		});
		// starts as an override that is ON
		expect(screen.getByText(/Set here/)).toBeInTheDocument();
		expect(
			screen.getByRole("switch", {
				name: /Personal meetings in Meeting Digest/i,
			}),
		).toBeChecked();

		await userEvent.click(resetBtn);

		await waitFor(() => {
			expect(resetMutate).toHaveBeenCalled();
			expect(resetMutate.mock.calls[0][0]).toEqual({
				key: "PERSONAL_MEETINGS",
			});
		});

		// Row patched from the mutation result: source back to Default, switch
		// off, and the Reset control gone — all without a refetch.
		expect(await screen.findByText(/default/i)).toBeInTheDocument();
		await waitFor(() => {
			expect(
				screen.queryByRole("button", { name: /reset to default/i }),
			).not.toBeInTheDocument();
		});
		expect(listQueryFnSpy).toHaveBeenCalledTimes(1);
	});

	describe("search", () => {
		const twoFlagsQueryFn = async () => ({
			flags: [
				flagRow(),
				flagRow({
					key: "EXAMPLE_REPORTS",
					label: "Scheduled reports",
					description: "Emails a weekly summary.",
					envVar: "FABRIC_FEATURE_EXAMPLE_REPORTS",
					note: null,
				}),
			],
		});

		async function search(term: string) {
			await userEvent.type(
				await screen.findByRole("searchbox", {
					name: /search feature flags/i,
				}),
				term,
			);
		}

		it("narrows the list to flags whose label matches, ignoring case", async () => {
			listQueryFn = twoFlagsQueryFn;
			renderPanel();
			await search("SCHEDULED");

			expect(screen.getByText("Scheduled reports")).toBeInTheDocument();
			expect(
				screen.queryByText("Personal meetings in Meeting Digest"),
			).not.toBeInTheDocument();
		});

		it("matches on the flag key and its environment variable", async () => {
			listQueryFn = twoFlagsQueryFn;
			renderPanel();
			await search("personal_meetings");

			expect(
				screen.getByText("Personal meetings in Meeting Digest"),
			).toBeInTheDocument();
			expect(
				screen.queryByText("Scheduled reports"),
			).not.toBeInTheDocument();

			await userEvent.clear(
				screen.getByRole("searchbox", {
					name: /search feature flags/i,
				}),
			);
			await search("FEATURE_EXAMPLE_REPORTS");

			expect(screen.getByText("Scheduled reports")).toBeInTheDocument();
			expect(
				screen.queryByText("Personal meetings in Meeting Digest"),
			).not.toBeInTheDocument();
		});

		it("says so when no flag matches", async () => {
			listQueryFn = twoFlagsQueryFn;
			renderPanel();
			await search("nothing-like-this");

			expect(
				screen.getByText(/no feature flags match “nothing-like-this”/i),
			).toBeInTheDocument();
			expect(screen.queryAllByRole("switch")).toHaveLength(0);
		});
	});

	it("surfaces an error toast when the reset mutation fails", async () => {
		listQueryFn = overriddenListQueryFn;
		resetMutate.mockRejectedValue(new Error("could not clear override"));
		renderPanel();

		const resetBtn = await screen.findByRole("button", {
			name: /reset to default/i,
		});
		await userEvent.click(resetBtn);

		await waitFor(() => {
			expect(toastErrorMock).toHaveBeenCalledWith(
				"Failed to reset feature flag",
				expect.objectContaining({
					description: "could not clear override",
				}),
			);
		});
	});
});

/**
 * Characterization test for @orpc/tanstack-query itself, not for our panel.
 *
 * Every assertion above runs against the module mock, so the mock's idea of how
 * oRPC builds keys is load-bearing: when it wrongly returned one array from
 * both `queryOptions().queryKey` and `key()`, the suite stayed green while the
 * real admin console silently refused to update. These tests pin that
 * assumption to the actual library, so an oRPC upgrade that changes key shape
 * fails here rather than in production. #2138.
 */
describe("@orpc/tanstack-query key semantics (mock fidelity guard)", () => {
	const realOrpc = createTanstackQueryUtils({
		admin: { featureFlags: { list: async () => ({ flags: [] }) } },
	});

	it("builds the same exact key from queryOptions() and queryKey()", () => {
		expect(
			hashKey(realOrpc.admin.featureFlags.list.queryKey({ input: {} })),
		).toBe(
			hashKey(
				realOrpc.admin.featureFlags.list.queryOptions({ input: {} })
					.queryKey,
			),
		);
	});

	it("builds a DIFFERENT, prefix-only key from key() — unusable with setQueryData", () => {
		const exact = realOrpc.admin.featureFlags.list.queryOptions({
			input: {},
		}).queryKey;
		const partial = realOrpc.admin.featureFlags.list.key();

		expect(hashKey(partial)).not.toBe(hashKey(exact));

		// Demonstrates the actual production failure: a setQueryData patch
		// keyed by key() never reaches the entry the component reads, and
		// reports no error while doing nothing.
		const client = new QueryClient();
		client.setQueryData(exact, { flags: [flagRow({ enabled: false })] });

		let updaterSawPrev: unknown = "not called";
		client.setQueryData(partial, (prev: unknown) => {
			updaterSawPrev = prev;
			return prev;
		});

		expect(updaterSawPrev).toBeUndefined();
		expect(client.getQueryData(exact)).toEqual({
			flags: [flagRow({ enabled: false })],
		});
	});
});

describe("override-only flag explanation", () => {
	it.each([false, true])(
		"shows no environment fallback in the organization panel=%s",
		async (org) => {
			listQueryFn = async () => ({ flags: [flagRow({ envVar: null })] });
			renderPanel(org);
			expect(
				await screen.findByText(/no environment fallback/i),
			).toBeInTheDocument();
		},
	);
});

describe("OrgFeatureFlagsPanel search", () => {
	it.each(["Disabled", "Inherit"])(
		"confirms %s before changing an aged organization override",
		async (choice) => {
			Element.prototype.scrollIntoView ??= () => undefined;
			confirmMock.mockClear();
			const since = "a".repeat(64);
			orgListQueryFn = async () => ({
				flags: [
					flagRow({
						enabled: true,
						source: "org-override",
						orgOverride: true,
					}),
				],
			});
			const mutate = choice === "Disabled" ? setMutate : resetMutate;
			mutate.mockResolvedValueOnce({
				success: false,
				confirmDisableSince: since,
				retentionDays: 90,
			});
			mutate.mockResolvedValueOnce({
				success: true,
				enabled: false,
				source: choice === "Disabled" ? "org-override" : "default",
				orgOverride: choice === "Disabled" ? false : null,
			});
			renderPanel(true);
			const control = await screen.findByRole("combobox", {
				name: "Personal meetings in Meeting Digest for this organization",
			});
			fireEvent.keyDown(control, { key: "Enter" });
			fireEvent.keyDown(
				await screen.findByRole("option", { name: choice }),
				{
					key: "Enter",
				},
			);
			await waitFor(() => expect(confirmMock).toHaveBeenCalledOnce());
			expect(control).toHaveTextContent("Enabled");
			expect(mutate).toHaveBeenCalledOnce();
			const dialog = confirmMock.mock.calls[0][0];
			expect(dialog.message).toContain(
				"off state has not been tested recently",
			);
			expect(dialog.message).toContain("at least 90 days");
			dialog.onConfirm();
			await waitFor(() => expect(control).toHaveTextContent(choice));
			expect(mutate.mock.calls[1][0]).toMatchObject({
				organizationId: "example-org",
				key: "PERSONAL_MEETINGS",
				confirmedSince: since,
			});
		},
	);

	it("narrows the organization's flags to those matching the search", async () => {
		orgListQueryFn = async () => ({
			flags: [
				flagRow({ orgOverride: null }),
				flagRow({
					key: "EXAMPLE_REPORTS",
					label: "Scheduled reports",
					description: "Emails a weekly summary.",
					envVar: null,
					note: null,
					orgOverride: null,
				}),
			],
		});
		renderPanel(true);

		const searchbox = await screen.findByRole("searchbox", {
			name: /search this organization's feature flags/i,
		});
		await userEvent.type(searchbox, "weekly");

		expect(screen.getByText("Scheduled reports")).toBeInTheDocument();
		expect(
			screen.queryByText("Personal meetings in Meeting Digest"),
		).not.toBeInTheDocument();

		await userEvent.clear(searchbox);
		await userEvent.type(searchbox, "nothing-like-this");

		expect(
			screen.getByText(/no feature flags match “nothing-like-this”/i),
		).toBeInTheDocument();
	});
});

it("drops the cached global cleanup draft after an organization override", async () => {
	Element.prototype.scrollIntoView ??= () => undefined;
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
	});
	const globalKey = [LIST_PATH, { input: {}, type: "query" }];
	const flag = flagRow({
		key: "CLI_CONNECTION_NUDGE",
		label: "CLI connection nudge",
		enabled: true,
		source: "override",
		orgScopable: true,
	});
	orgListQueryFn = async () => ({ flags: [{ ...flag, orgOverride: null }] });
	client.setQueryData(globalKey, {
		flags: [{ ...flag, lifecycle: { cleanupDraft: "Review cleanup" } }],
	});
	setMutate.mockResolvedValue({
		success: true,
		enabled: false,
		source: "org-override",
		orgOverride: false,
	});
	render(
		<QueryClientProvider client={client}>
			<OrgFeatureFlagsPanel organizationId="example-org" />
		</QueryClientProvider>,
	);

	const control = await screen.findByRole("combobox", {
		name: "CLI connection nudge for this organization",
	});
	fireEvent.keyDown(control, { key: "Enter" });
	fireEvent.keyDown(await screen.findByRole("option", { name: "Disabled" }), {
		key: "Enter",
	});

	await waitFor(() => {
		expect(client.getQueryData(globalKey)).toBeUndefined();
		expect(control).toHaveTextContent("Disabled");
	});
	expect(setMutate.mock.calls[0]?.[0]).toEqual({
		organizationId: "example-org",
		key: "CLI_CONNECTION_NUDGE",
		enabled: false,
	});
});
