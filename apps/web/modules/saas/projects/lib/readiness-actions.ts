import { CLI_ITEM_KEY } from "@repo/api/modules/projects/lib/readiness/thresholds";
import {
	DOCUMENT_TYPE_OPTIONS,
	type ProjectDocumentTypeName,
} from "@repo/utils/document-type-catalog";
import type { EditSection } from "../components/ProjectSectionEditDialog";
import type { SettingsTab } from "../components/ProjectSettingsNav";
import {
	navigateToProjectSettingsTab,
	PM_SETTINGS_ANCHOR_ID,
	REPOSITORY_SETTINGS_ANCHOR_ID,
} from "../components/settings-tab-navigation";

export const PROJECT_READINESS_ACTION_EVENT = "fabric:project-readiness-action";

const EDIT_PARAM = "edit";
const CREATE_DOC_PARAM = "createDoc";
const ADD_CONTEXT_PARAM = "addContext";
/** The one-time instructions a checklist link carries to the page it opens. */
export const READINESS_ACTION_PARAMS = [
	EDIT_PARAM,
	CREATE_DOC_PARAM,
	ADD_CONTEXT_PARAM,
] as const;

const PENDING_ACTION_STORAGE_PREFIX = "fabric-project-readiness-action-";
const PENDING_ACTION_TTL_MS = 30_000;

export type ReadinessTarget =
	| { kind: "tab"; tab: string }
	| { kind: "settings"; subTab: string };

export type ReadinessDirectAction =
	| { kind: "edit-overview"; section: EditSection }
	| { kind: "create-document"; documentType: ProjectDocumentTypeName }
	| { kind: "open-context-uploader" }
	/** The Connect CLI window, which lives in the readiness panel itself. */
	| { kind: "connect-cli" };

export type ProjectReadinessActionEventDetail = {
	projectId: string;
	action: ReadinessDirectAction;
};

const VALID_EDIT_SECTIONS: ReadonlySet<EditSection> = new Set([
	"description",
	"goals",
	"types",
	"techStack",
	"features",
]);

const VALID_DOCUMENT_TYPES: ReadonlySet<string> = new Set(
	DOCUMENT_TYPE_OPTIONS.map((option) => option.value),
);

const OVERVIEW_EDIT_SECTIONS_BY_ITEM_KEY: Partial<Record<string, EditSection>> =
	{
		"feature-snapshot": "features",
		"tech-stack": "techStack",
	};

const DOCUMENT_TYPE_BY_ITEM_KEY: Partial<
	Record<string, ProjectDocumentTypeName>
> = {
	prd: "PRD",
	"business-case": "BUSINESS_CASE",
	proposal: "PROPOSAL",
	architecture: "ARCHITECTURE",
	"design-document": "DESIGN_SYSTEM",
	"api-spec": "API_SPEC",
	"technical-spec": "TECHNICAL_SPEC",
	"qa-strategy": "QA_STRATEGY",
};

const CONTEXT_UPLOADER_ITEM_KEYS: ReadonlySet<string> = new Set([
	"context-source",
	"additional-context-sources",
	"wiki-connected",
	"knowledge-base",
]);

const SETTINGS_ANCHOR_BY_ITEM_KEY: Partial<Record<string, string>> = {
	"pm-system-connected": PM_SETTINGS_ANCHOR_ID,
	"pm-sync-enabled": PM_SETTINGS_ANCHOR_ID,
	"terminal-statuses": PM_SETTINGS_ANCHOR_ID,
	"codebase-connected": REPOSITORY_SETTINGS_ANCHOR_ID,
	"chat-app-connected": "settings-chat-monitors",
	"work-capture-chat": "settings-chat-monitors",
	"meeting-transcripts": "settings-meeting-transcripts",
	"work-capture-transcripts": "settings-meeting-transcripts",
};

/**
 * Who is offered the "Connect CLI" action (Fizzy #2457, R21).
 *
 * `viewerCanCreateKey` is the SERVER's answer to an organization-role
 * question, resolved in the readiness payload right beside `canAct`. It is
 * read, not re-derived: this codebase has no client-side permission hook, so
 * a second comparison here would only be a second chance to disagree with
 * the procedure that will actually authorise the key.
 *
 * The organization id is required as well, because the key is minted against
 * the organization hosting this project, named explicitly and never taken
 * from the session's active organization. With none resolved there is
 * nothing to mint against, so the row keeps the panel's ordinary behaviour
 * rather than offering an action that could only fail.
 *
 * The optional access is a RUNTIME guard, not a type one. `cliConnection` is
 * non-optional on the payload the provider infers straight from the
 * procedure's output, so dropping the `?.` would type-check today and still
 * be wrong: a browser holding this bundle can be answered by a server
 * running the previous release — both versions serve traffic during a
 * rollout — and that response carries no `cliConnection` at all. Reading a
 * field off it then throws inside render and takes the whole panel down,
 * for a block whose absence should read as "not eligible". Readiness
 * fixtures written before the block existed are the same shape.
 */
export function isCliActionAvailable(
	readiness: { cliConnection?: { viewerCanCreateKey: boolean } } | undefined,
	organizationId: string | null | undefined,
): boolean {
	return (
		readiness?.cliConnection?.viewerCanCreateKey === true &&
		Boolean(organizationId)
	);
}

/**
 * Rule keys are kebab-case so they read as stable identifiers; translation keys
 * are camelCase to match the rest of the message catalogue.
 */
export function readinessMessageKey(key: string): string {
	return key.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
}

export function isOverviewEditSection(
	value: string | null,
): value is EditSection {
	return (
		typeof value === "string" &&
		VALID_EDIT_SECTIONS.has(value as EditSection)
	);
}

export function isCreatableDocumentType(
	value: string | null,
): value is ProjectDocumentTypeName {
	return typeof value === "string" && VALID_DOCUMENT_TYPES.has(value);
}

/**
 * Whether a checklist item still has work to point at. A snooze quiets a
 * reminder without taking the work away, so a snoozed item keeps its call to
 * action; one marked Not applicable, or already satisfied, has none.
 */
export function isReadinessCtaOpen(item: {
	manualState?: string | null;
	isComplete: boolean;
}): boolean {
	return (
		item.manualState === "SNOOZED" ||
		(item.manualState !== "NOT_APPLICABLE" && !item.isComplete)
	);
}

/** The window an item's call to action opens in place, if it opens one. */
export function readinessDirectAction(
	itemKey: string,
): ReadinessDirectAction | null {
	if (itemKey === CLI_ITEM_KEY) {
		return { kind: "connect-cli" };
	}
	const editSection = OVERVIEW_EDIT_SECTIONS_BY_ITEM_KEY[itemKey];
	if (editSection) {
		return { kind: "edit-overview", section: editSection };
	}
	const documentType = DOCUMENT_TYPE_BY_ITEM_KEY[itemKey];
	if (documentType) {
		return { kind: "create-document", documentType };
	}
	if (CONTEXT_UPLOADER_ITEM_KEYS.has(itemKey)) {
		return { kind: "open-context-uploader" };
	}
	return null;
}

/**
 * Build the addressable href for a readiness checklist CTA so both direct clicks
 * and new-tab navigations open the exact editor or settings section rather than
 * dropping the user onto a generic tab or launching an explanatory spotlight.
 */
export function buildReadinessActionHref(
	projectBasePath: string,
	target: ReadinessTarget,
	itemKey?: string,
): string {
	const params = new URLSearchParams();
	if (target.kind === "tab") {
		params.set("tab", target.tab);
		if (itemKey) {
			const action = readinessDirectAction(itemKey);
			if (action?.kind === "edit-overview") {
				params.set(EDIT_PARAM, action.section);
			} else if (action?.kind === "create-document") {
				params.set(CREATE_DOC_PARAM, action.documentType);
			} else if (action?.kind === "open-context-uploader") {
				params.set(ADD_CONTEXT_PARAM, "1");
			}
		}
	} else {
		const anchorId = itemKey
			? SETTINGS_ANCHOR_BY_ITEM_KEY[itemKey]
			: undefined;
		const settingsTab =
			target.subTab === "development" &&
			anchorId === PM_SETTINGS_ANCHOR_ID
				? "project-management"
				: target.subTab;
		params.set("tab", "settings");
		params.set("settingsTab", settingsTab);
		if (anchorId) {
			params.set("settingsAnchor", anchorId);
		}
	}
	return `${projectBasePath}?${params.toString()}`;
}

export function dispatchReadinessItemAction(
	projectId: string,
	target: ReadinessTarget,
	itemKey: string,
) {
	if (target.kind === "settings") {
		const anchorId = SETTINGS_ANCHOR_BY_ITEM_KEY[itemKey];
		const settingsTab = (
			target.subTab === "development" &&
			anchorId === PM_SETTINGS_ANCHOR_ID
				? "project-management"
				: target.subTab
		) as SettingsTab;
		navigateToProjectSettingsTab(
			projectId,
			settingsTab,
			anchorId ? { anchorId } : undefined,
		);
		return;
	}

	const action = readinessDirectAction(itemKey);
	if (action) {
		requestReadinessAction(projectId, action);
	}
}

/**
 * Asks the project page to open an action's window. The request is kept for
 * a moment as well, so a page that mounts after it (the user was elsewhere)
 * still opens it.
 */
export function requestReadinessAction(
	projectId: string,
	action: ReadinessDirectAction,
) {
	if (typeof window === "undefined") {
		return;
	}

	try {
		sessionStorage.setItem(
			`${PENDING_ACTION_STORAGE_PREFIX}${projectId}`,
			JSON.stringify({
				action,
				expiresAt: Date.now() + PENDING_ACTION_TTL_MS,
			}),
		);
	} catch {
		// Ignore storage quota / private mode failures; the event and URL still run.
	}

	window.dispatchEvent(
		new CustomEvent<ProjectReadinessActionEventDetail>(
			PROJECT_READINESS_ACTION_EVENT,
			{ detail: { projectId, action } },
		),
	);
}

export function consumePendingReadinessAction<
	K extends ReadinessDirectAction["kind"],
>(
	projectId: string,
	kind: K,
): Extract<ReadinessDirectAction, { kind: K }> | null {
	if (typeof window === "undefined") {
		return null;
	}
	const key = `${PENDING_ACTION_STORAGE_PREFIX}${projectId}`;
	try {
		const raw = sessionStorage.getItem(key);
		if (!raw) {
			return null;
		}
		const parsed = JSON.parse(raw) as {
			action?: ReadinessDirectAction;
			expiresAt?: number;
		};
		if (!parsed?.action || (parsed.expiresAt ?? 0) < Date.now()) {
			sessionStorage.removeItem(key);
			return null;
		}
		if (parsed.action.kind !== kind) {
			return null;
		}
		sessionStorage.removeItem(key);
		return parsed.action as Extract<ReadinessDirectAction, { kind: K }>;
	} catch {
		return null;
	}
}

/**
 * Calls `onRequest` for a request of `kind` on this project made before the
 * caller mounted, then for each one made while it stays mounted. Returns the
 * cleanup, for an effect to return.
 */
export function listenForReadinessAction(
	projectId: string,
	kind: ReadinessDirectAction["kind"],
	onRequest: () => void,
): () => void {
	if (consumePendingReadinessAction(projectId, kind)) {
		onRequest();
	}
	const handle = (event: Event) => {
		const { detail } =
			event as CustomEvent<ProjectReadinessActionEventDetail>;
		if (detail?.projectId === projectId && detail.action.kind === kind) {
			consumePendingReadinessAction(projectId, kind);
			onRequest();
		}
	};
	window.addEventListener(PROJECT_READINESS_ACTION_EVENT, handle);
	return () =>
		window.removeEventListener(PROJECT_READINESS_ACTION_EVENT, handle);
}

function stripSearchParamsFromHistory(paramNames: readonly string[]) {
	if (typeof window === "undefined") {
		return;
	}
	try {
		const next = new URLSearchParams(window.location.search);
		let changed = false;
		for (const name of paramNames) {
			if (next.has(name)) {
				next.delete(name);
				changed = true;
			}
		}
		if (!changed) {
			return;
		}
		const query = next.toString();
		const nextUrl = `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`;
		window.history.replaceState(window.history.state, "", nextUrl);
	} catch {
		// Ignore in non-standard test/history environments.
	}
}

/**
 * Read a one-shot query parameter from `window.location.search` and strip it
 * without requiring extra `next/navigation` hook imports in leaf tab components
 * (which many unit suites partially mock).
 */
export function consumeLocationSearchParam(paramName: string): string | null {
	if (typeof window === "undefined") {
		return null;
	}
	try {
		const params = new URLSearchParams(window.location.search);
		const value = params.get(paramName);
		if (value === null) {
			return null;
		}
		const hadTabParam = params.has("tab");
		stripSearchParamsFromHistory([paramName]);
		if (hadTabParam && typeof window.requestAnimationFrame === "function") {
			window.requestAnimationFrame(() => {
				stripSearchParamsFromHistory([paramName]);
			});
		}
		return value;
	} catch {
		return null;
	}
}
