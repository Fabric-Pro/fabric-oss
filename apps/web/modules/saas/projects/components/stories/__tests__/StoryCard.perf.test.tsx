/**
 * Roadmap row-cost benchmark (Fizzy #3303 follow-up).
 *
 * Opt-in: `ROADMAP_PERF=1 pnpm vitest run StoryCard.perf` from `apps/web`.
 * Skipped in normal runs because wall-clock numbers depend on the machine.
 *
 * A Layout or Group-by switch on the roadmap remounts every row, so the cost
 * of one switch is roughly "mount N rows". This renders N synthetic rows in a
 * StoryList (jsdom), remounts them with new keys the way a switch does, and
 * reports:
 *  - React Profiler commit time (actualDuration) for the mount and remount;
 *  - forced layouts: layout reads that follow a style write in the same task
 *    (what makes a real browser recalculate layout synchronously);
 *  - layout reads (getBoundingClientRect / clientWidth) and ResizeObserver
 *    targets;
 *  - mutation observers created (TanStack `useMutation` instances);
 *  - DOM nodes per row.
 *
 * jsdom has no layout engine: the times are not browser times, and the
 * layout counts are counted, not timed. Compare before/after on one machine.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import {
	type CSSProperties,
	Profiler,
	type ProfilerOnRenderCallback,
} from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { UserStory } from "../../../lib/stories/types";
import { StoryCard } from "../StoryCard";
import { StoryList } from "../StoryList";
import { RowFitScheduler } from "../secondary-fit";
import { VirtualRows } from "../VirtualRows";

const ROWS = Number(process.env.ROADMAP_PERF_ROWS ?? 1450);
const enabled = process.env.ROADMAP_PERF === "1";

const mutationObservers = vi.hoisted(() => ({ created: 0 }));

vi.mock("@tanstack/react-query", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@tanstack/react-query")>();
	const { useRef } = await import("react");
	return {
		...actual,
		// Count mounted `useMutation` instances (one per call site per mount).
		useMutation: ((...args: Parameters<typeof actual.useMutation>) => {
			const counted = useRef(false);
			if (!counted.current) {
				counted.current = true;
				mutationObservers.created += 1;
			}
			return actual.useMutation(...args);
		}) as typeof actual.useMutation,
	};
});

vi.mock("@dnd-kit/sortable", () => ({
	useSortable: () => ({
		attributes: {},
		listeners: {},
		setNodeRef: () => undefined,
		transform: null,
		transition: undefined,
		isDragging: false,
	}),
}));

vi.mock("next-intl", () => ({
	useLocale: () => "en",
	useTranslations: () => {
		const t = (key: string) => key;
		t.rich = (key: string) => key;
		t.has = () => true;
		return t;
	},
}));

vi.mock("next/navigation", () => ({
	useRouter: () => ({ push: vi.fn(), prefetch: vi.fn(), replace: vi.fn() }),
	usePathname: () => "/app/example-org/projects/project_1",
	useSearchParams: () => new URLSearchParams(),
}));

// Any oRPC path resolves to inert query/mutation options.
vi.mock("@shared/lib/orpc-query-utils", () => {
	const node = (path: string[]): unknown =>
		new Proxy(() => undefined, {
			get(_t, prop: string) {
				if (prop === "queryOptions") {
					return (o?: { input?: unknown }) => ({
						queryKey: [...path, o?.input ?? null],
						queryFn: async () => ({
							statuses: [],
							stories: [],
							status: "idle",
						}),
						enabled: false,
					});
				}
				if (prop === "mutationOptions") {
					return () => ({ mutationFn: async () => ({}) });
				}
				if (prop === "queryKey") {
					return (o?: { input?: unknown }) => [
						...path,
						o?.input ?? null,
					];
				}
				return node([...path, prop]);
			},
		});
	return { orpc: node([]) };
});

vi.mock("../../../../../shared/lib/orpc-client", () => {
	const node = (): unknown =>
		new Proxy(async () => ({}), { get: () => node() });
	return { orpcClient: node() };
});

vi.mock("@saas/auth/hooks/use-session", () => ({
	useSession: () => ({
		user: { id: "user_1", name: "Example User" },
		session: { id: "session_1" },
		loaded: true,
		reloadSession: vi.fn(),
	}),
}));

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({
		organizationId: "org_1",
		organizationSlug: "example-org",
		organizationName: "Example Org",
		basePath: "/app/example-org",
		isOrgContext: true,
		isPersonalContext: false,
		isOrganizationAdmin: false,
		userRole: "member",
		loaded: true,
		organization: null,
	}),
}));

vi.mock("sonner", () => ({
	toast: Object.assign(vi.fn(), {
		success: vi.fn(),
		error: vi.fn(),
		info: vi.fn(),
		warning: vi.fn(),
	}),
}));

const TRACKS = [
	"SPIKE",
	"DISCOVERY",
	"SPECIFY",
	"DEFER",
	"UNCLASSIFIED",
] as const;
const PRIORITIES = ["P0_CRITICAL", "P1_HIGH", "P2_MEDIUM", "P3_LOW"] as const;
const SIZES = ["S", "M", "L", null] as const;
const SOURCES = ["manual", "approved_proposal", "ai_update"] as const;
const STAGES = ["DRAFT", "SANITY_CHECK", "PUBLISHED"] as const;

function buildStory(i: number): UserStory {
	const at = new Date(Date.UTC(2026, 9, 1 + (i % 28)));
	return {
		id: `story_${i}`,
		identifier: `F-${String(i).padStart(4, "0")}`,
		title: `Example work item ${i} with a realistic title length for the row`,
		description: null,
		acceptanceCriteria: null,
		statusId: "status_1",
		kind: i % 5 === 0 ? "BUG" : "FEATURE",
		priority: PRIORITIES[i % PRIORITIES.length],
		size: SIZES[i % SIZES.length],
		storyPoints: null,
		order: i,
		roadmapOrder: i,
		tags:
			i % 3 === 0
				? [
						{
							id: `tag_${i}_a`,
							value: "area:example",
							createdById: null,
						},
						{
							id: `tag_${i}_b`,
							value: "customer",
							createdById: null,
						},
					]
				: [],
		tasks: [],
		assigneeId: null,
		createdById: "user_1",
		createdAt: at,
		updatedAt: at,
		lastEditedAt: at,
		externalId: i % 2 === 0 ? `EX-${i}` : null,
		externalUrl: i % 2 === 0 ? `https://pm.example.com/items/${i}` : null,
		pmAutoSyncEnabled: i % 2 === 0,
		pmTicketStatus: i % 2 === 0 ? "In Progress" : null,
		source: SOURCES[i % SOURCES.length],
		version: 1,
		draftingStage: STAGES[i % STAGES.length],
		draftingStageUpdatedAt: null,
		needsMoreInfo: i % 5 === 0 && i % 10 === 0,
		blocked: i % 17 === 0,
		deliveryTrack: TRACKS[i % TRACKS.length],
		dependsOnRefs: [],
		dependsOnPhases: [],
		estimateConfidence: i % 4 === 1 ? "LOW" : null,
	} as UserStory;
}

// ---- Layout instrumentation (jsdom has no layout engine) ----
const layout = { reads: 0, forced: 0, dirty: false, roTargets: 0 };
const restores: (() => void)[] = [];

function wrapGetter(
	proto: object,
	prop: string,
	value: (el: Element) => number,
) {
	const original = Object.getOwnPropertyDescriptor(proto, prop);
	Object.defineProperty(proto, prop, {
		configurable: true,
		get(this: Element) {
			layout.reads += 1;
			if (layout.dirty) {
				layout.forced += 1;
				layout.dirty = false;
			}
			return value(this);
		},
	});
	restores.push(() => {
		if (original) {
			Object.defineProperty(proto, prop, original);
		}
	});
}

const pendingRo: (() => void)[] = [];

beforeAll(() => {
	if (!enabled) {
		return;
	}
	wrapGetter(HTMLElement.prototype, "clientWidth", () => 640);
	const originalRect = Element.prototype.getBoundingClientRect;
	Element.prototype.getBoundingClientRect = function (this: Element) {
		layout.reads += 1;
		if (layout.dirty) {
			layout.forced += 1;
			layout.dirty = false;
		}
		const width = Math.min(640, (this.textContent?.length ?? 0) * 7);
		const height = this.hasAttribute("data-story-id") ? 64 : 20;
		return {
			x: 0,
			y: 0,
			top: 0,
			left: 0,
			bottom: height,
			right: width,
			width,
			height,
			toJSON: () => ({}),
		} as DOMRect;
	};
	restores.push(() => {
		Element.prototype.getBoundingClientRect = originalRect;
	});
	// Inline style writes dirty layout.
	const styleProto = Object.getPrototypeOf(
		document.createElement("div").style,
	);
	for (const prop of ["display", "maxWidth", "visibility"]) {
		let proto: object | null = styleProto;
		let desc: PropertyDescriptor | undefined;
		while (proto && !desc) {
			desc = Object.getOwnPropertyDescriptor(proto, prop);
			proto = desc ? proto : Object.getPrototypeOf(proto);
		}
		if (!desc?.set || !proto) {
			continue;
		}
		const owner = proto;
		const original = desc;
		Object.defineProperty(owner, prop, {
			...original,
			set(this: CSSStyleDeclaration, v: string) {
				layout.dirty = true;
				original.set?.call(this, v);
			},
		});
		restores.push(() => Object.defineProperty(owner, prop, original));
	}
	// ResizeObserver delivers an initial observation for every target on the
	// next frame; queue it so the benchmark can flush it like a browser would.
	const OriginalRO = globalThis.ResizeObserver;
	class CountingRO {
		private readonly cb: ResizeObserverCallback;
		private targets: Element[] = [];
		constructor(cb: ResizeObserverCallback) {
			this.cb = cb;
		}
		observe(target: Element) {
			layout.roTargets += 1;
			if (this.targets.length === 0) {
				pendingRo.push(() => {
					const entries = this.targets.map(
						(t) => ({ target: t }) as ResizeObserverEntry,
					);
					this.targets = [];
					this.cb(entries, this as unknown as ResizeObserver);
				});
			}
			this.targets.push(target);
		}
		unobserve() {}
		disconnect() {}
	}
	globalThis.ResizeObserver = CountingRO as unknown as typeof ResizeObserver;
	restores.push(() => {
		globalThis.ResizeObserver = OriginalRO;
	});
});

afterAll(() => {
	for (const restore of restores.reverse()) {
		restore();
	}
});

function resetCounters() {
	layout.reads = 0;
	layout.forced = 0;
	layout.dirty = false;
	layout.roTargets = 0;
	mutationObservers.created = 0;
}

function flushResizeObservers() {
	const callbacks = pendingRo.splice(0);
	act(() => {
		for (const cb of callbacks) {
			cb();
		}
	});
	// A frame boundary: the browser lays out before the next task.
	layout.dirty = false;
	return callbacks.length;
}

const stories = Array.from({ length: ROWS }, (_, i) => buildStory(i));
const noop = () => undefined;
const columns = {
	stage: true,
	sync: true,
	size: true,
	source: true,
	tags: true,
	flags: true,
};

// The roadmap batches row fitting across the list (StoriesRoadmap).
// ROADMAP_PERF_BATCH=0 renders the rows without it (as before the change).
const batch = process.env.ROADMAP_PERF_BATCH !== "0";
const scheduler = new RowFitScheduler();

// The roadmap renders only rows near the viewport (VirtualRows).
// ROADMAP_PERF_VIRTUAL=0 renders every row (as before virtualization).
const virtual = process.env.ROADMAP_PERF_VIRTUAL !== "0";
const storyKey = (story: UserStory) => story.id;

function Rows({ keyPrefix }: { keyPrefix: string }) {
	const row = (
		story: UserStory,
		index: number,
		measureRef?: (node: Element | null) => void,
		positionStyle?: CSSProperties,
	) => (
		<StoryCard
			key={`${keyPrefix}:${story.id}`}
			story={story}
			projectId="project_1"
			organizationId="org_1"
			basePath="/app/example-org"
			onSelect={noop}
			onDelete={noop}
			hasPMIntegration
			pmToolName="Example PM"
			showProvenance
			disableInlineRename
			zebra={index % 2 === 1}
			columns={columns}
			fitScheduler={batch ? scheduler : undefined}
			virtualIndex={index}
			measureRef={measureRef}
			positionStyle={positionStyle}
		/>
	);
	return (
		<StoryList columns={columns}>
			{virtual ? (
				<VirtualRows
					key={keyPrefix}
					items={stories}
					getKey={storyKey}
					estimateSize={64}
					renderItem={row}
				/>
			) : (
				stories.map((story, index) => row(story, index))
			)}
		</StoryList>
	);
}

const SWITCHES = Number(process.env.ROADMAP_PERF_SWITCHES ?? 5);

function median(values: number[]): number {
	const sorted = [...values].sort((x, y) => x - y);
	return Math.round(sorted[Math.floor(sorted.length / 2)]);
}

describe.skipIf(!enabled)("roadmap row cost benchmark", () => {
	it(`mounts and remounts ${ROWS} rows`, async () => {
		const client = new QueryClient({
			defaultOptions: { queries: { retry: false, enabled: false } },
		});
		const commits: { phase: string; ms: number }[] = [];
		const onRender: ProfilerOnRenderCallback = (
			_id,
			phase,
			actualDuration,
		) => {
			commits.push({ phase, ms: actualDuration });
		};
		const tree = (keyPrefix: string) => (
			<QueryClientProvider client={client}>
				<Profiler id="rows" onRender={onRender}>
					<Rows keyPrefix={keyPrefix} />
				</Profiler>
			</QueryClientProvider>
		);

		// First mount (includes module warm-up; reported, not compared).
		resetCounters();
		let t0 = performance.now();
		const view = render(tree("a"));
		// Drain microtasks (batched work scheduled by the commit).
		await act(async () => {});
		const mountWallMs = performance.now() - t0;
		const roCallbacks = flushResizeObservers();
		const mount = {
			wallMs: Math.round(mountWallMs),
			commitMs: Math.round(commits.reduce((sum, c) => sum + c.ms, 0)),
			resizeObserverTargets: layout.roTargets,
			resizeObserverCallbacks: roCallbacks,
			mutationObservers: mutationObservers.created,
			mountedRows:
				view.container.querySelectorAll("[data-story-id]").length,
			domNodes: view.container.querySelectorAll("*").length,
		};

		// Layout / Group-by switches: every row gets a new parent, so React
		// unmounts and mounts all of them. Median of several.
		const runs: {
			wallMs: number;
			commitMs: number;
			forcedLayouts: number;
			forcedLayoutsAfterFirstFrame: number;
			layoutReads: number;
			mutationObservers: number;
			mountedRows: number;
		}[] = [];
		for (let i = 0; i < SWITCHES; i++) {
			commits.length = 0;
			resetCounters();
			t0 = performance.now();
			act(() => {
				view.rerender(tree(`switch-${i}`));
			});
			await act(async () => {});
			const wallMs = performance.now() - t0;
			const forcedLayouts = layout.forced;
			flushResizeObservers();
			runs.push({
				wallMs,
				commitMs: commits.reduce((sum, c) => sum + c.ms, 0),
				forcedLayouts,
				forcedLayoutsAfterFirstFrame: layout.forced,
				layoutReads: layout.reads,
				mutationObservers: mutationObservers.created,
				mountedRows:
					view.container.querySelectorAll("[data-story-id]").length,
			});
		}
		const pick = (key: keyof (typeof runs)[number]) =>
			median(runs.map((run) => run[key]));
		const remount = {
			switches: SWITCHES,
			wallMsMedian: pick("wallMs"),
			commitMsMedian: pick("commitMs"),
			commitMsAll: runs.map((run) => Math.round(run.commitMs)),
			forcedLayouts: pick("forcedLayouts"),
			forcedLayoutsAfterFirstFrame: pick("forcedLayoutsAfterFirstFrame"),
			layoutReads: pick("layoutReads"),
			mutationObservers: pick("mutationObservers"),
			mountedRows: pick("mountedRows"),
		};

		const report = JSON.stringify(
			{ rows: ROWS, batch, virtual, mount, remount },
			null,
			2,
		);
		if (process.env.ROADMAP_PERF_OUT) {
			const { writeFileSync } = await import("node:fs");
			writeFileSync(process.env.ROADMAP_PERF_OUT, report);
		}
		console.info(`[roadmap-perf] ${report}`);
		expect(view.container.querySelectorAll("[data-story-id]").length).toBe(
			mount.mountedRows,
		);
		view.unmount();
	}, 600_000);
});
