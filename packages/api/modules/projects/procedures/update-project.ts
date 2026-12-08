import { ORPCError } from "@orpc/client";
import { isAiImpersonatedRequest } from "@repo/ai/lib/chatgpt-plan/interactive-context";
import {
	buildUpdateProjectOperation,
	cleanupCodeSearchOnRepoUnlink,
	db,
	engagementProfileSchema,
	fieldMappingConfigSchema,
	isPmServerIdKeySentinel,
	moveWizardTempContextsToProject,
	type PmSelectionSnapshot,
	Prisma,
	type ProjectDocumentType,
	pmSelectionUnchangedWhere,
	readPmServerIdKeySentinel,
	seedTerminalStatusesIfEmpty,
	setProjectLogSourceBinding,
	syncLegacyProjectRepoOnDisconnect,
	updateProject,
} from "@repo/database";
import {
	ClarifyingQuestionFrequencySchema,
	MaturationStatusSchema,
	ProjectStatusSchema,
	QaStrategyLevelSchema,
} from "@repo/database/prisma/zod";
import { readLabelStatusMap } from "@repo/integrations/pm";
import { getTemporalClient } from "@repo/temporal";
import {
	MAX_ATTACHMENT_RETENTION_DAYS,
	MIN_ATTACHMENT_RETENTION_DAYS,
} from "@repo/utils/attachment";
import { countDocumentWords } from "@repo/utils/document-word-count";
import { isPmAttachmentSyncEnabled } from "@repo/utils/feature-flag";
import { z } from "zod";
import { recordAuditFromRequest } from "../../../lib/audit";
import { canEditProjectAdminSettings } from "../../../lib/project-admin-settings";
import { withCorrelationMemo } from "../../../lib/temporal-correlation";
import { INPUT_BOUNDS, labelArray } from "../../..//lib/zod-bounds";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";
import {
	cancelCodeIndexingForRepo,
	startCodeIndexingForProject,
} from "../lib/code-indexing-trigger";
import {
	pmSelectionOf,
	readProjectPmSelection,
	saveWithGitLabPmBinding,
} from "../lib/gitlab-pm-origin";
import {
	activityUserName,
	buildGovernanceActivityCreate,
	diffGovernanceFields,
	GOVERNANCE_FIELDS,
	userHasProjectPermissionStrict,
} from "../lib/governance";
import {
	assertLogSourceIsUsable,
	projectLogSourceInputSchema,
	toProjectLogSourceBinding,
} from "../lib/log-source-input";
import { cancelPausedSetupsOfProject } from "../lib/paused-setup";
import { requireProjectOrganization } from "../lib/project-organization";

/**
 * PM server keys that mean "GitLab" — the same set `enableGitLabPMForProject`
 * treats as GitLab. Status sync refuses GitLab over MCP (Fizzy #2304, spec
 * D1.4): the MCP poll normalizer drops labels, so a label map could never
 * resolve and every story would read as unmapped.
 */
const GITLAB_PM_SERVER_KEYS = new Set(["gitlab", "gitlab-official"]);

/** The catalog key behind a stored PM server id, or its `key:` sentinel. */
async function readPmServerKey(serverId: string): Promise<string | null> {
	if (isPmServerIdKeySentinel(serverId)) {
		return readPmServerIdKeySentinel(serverId);
	}
	const server = await db.mCPServer.findUnique({
		where: { id: serverId },
		select: { key: true },
	});
	return server?.key ?? null;
}

/**
 * Order-independent form of a PM context's `labelStatusMap`, read the same
 * way the sync reads it — so a round-tripped identical map compares equal.
 */
function normalizedLabelStatusMap(additionalContext: unknown): string {
	const map = readLabelStatusMap(additionalContext);
	return JSON.stringify(
		Object.keys(map)
			.sort()
			.map((label) => [label, map[label]]),
	);
}

export const updateProjectProcedure = tenantProtectedProcedure
	.use(
		requireProjectPermission(Permissions.PROJECT_UPDATE, {
			projectIdKey: "id",
		}),
	)
	.route({
		method: "PATCH",
		path: "/projects/:id",
		tags: ["Projects"],
		summary: "Update project",
		description: "Update a project",
	})
	.input(
		z.object({
			id: z.string(),
			// Accepted for client compatibility and ignored: the tenant is the
			// project's own organization (see the handler).
			organizationId: z.string().nullable().optional(),
			name: z.string().min(1).max(255).optional(),
			description: z.string().max(INPUT_BOUNDS.description).optional(),
			/**
			 * Which readiness checklist grades this project (Fizzy #2165).
			 *
			 * Settable here as well as at creation, because every project that
			 * predates readiness has no phase — without an update path they would
			 * stay unjudged forever, and the checklist's own "Project phase
			 * selected" row points at Project Settings.
			 *
			 * `null` is a real value, not "leave alone": it clears the phase and
			 * returns the project to unjudged.
			 */
			projectPhase: z
				.enum(["DISCOVERY_PLANNING", "DEVELOPMENT_EXECUTION"])
				.nullable()
				.optional(),
			/** Cleared automatically when the phase leaves Discovery. */
			expectedDevelopmentStartDate: z.coerce.date().nullable().optional(),
			goals: z.string().max(INPUT_BOUNDS.description).optional(),
			techStack: labelArray().optional(),
			features: labelArray().optional(),
			projectTypes: labelArray().optional(),
			status: ProjectStatusSchema.optional(),
			tags: labelArray().optional(),
			color: z.string().optional(),
			icon: z.string().optional(),
			// Project Management settings
			// mcpServerId identifies the server type; mcpConfigId pins the exact user config
			projectManagementMcpServerId: z.string().nullable().optional(),
			projectManagementMcpConfigId: z.string().nullable().optional(),
			projectManagementContainerId: z.string().nullable().optional(),
			projectManagementContainerName: z.string().nullable().optional(),
			projectManagementAdditionalContext: z.any().nullable().optional(),
			// Auto-push PM sync toggle
			autoPushPmSync: z.boolean().optional(),
			// Per-project PM → Fabric status-sync opt-in (Fizzy #2304)
			pmStatusSyncEnabled: z.boolean().optional(),
			// Project-level Read-only mode — blocks outbound
			// writes to connected sources. Admin/owner only (checked in handler).
			readOnlyMode: z.boolean().optional(),
			initiativesEnabled: z.boolean().optional(),
			// Pre-investigation: an item whose AI-assessed need reaches this is
			// investigated automatically; 101 investigates nothing.
			preInvestigateThreshold: z
				.number()
				.int()
				.min(0)
				.max(101)
				.optional(),
			// Pre-investigation: false turns the automatic run off; the
			// threshold is kept for when it is turned on again.
			preInvestigateAuto: z.boolean().optional(),
			// Per-project attachment-sync opt-in (Fizzy #1746)
			syncAttachments: z.boolean().optional(),
			// Attachment retention window in days (Fizzy #1749). null clears the
			// override so the project inherits its organization, then the server
			// default. Admin/owner only (checked in the handler).
			attachmentRetentionDays: z
				.number()
				.int()
				.min(MIN_ATTACHMENT_RETENTION_DAYS)
				.max(MAX_ATTACHMENT_RETENTION_DAYS)
				.nullable()
				.optional(),
			// AI Assistant clarifying-question frequency (admin-configurable)
			clarifyingQuestionFrequency:
				ClarifyingQuestionFrequencySchema.optional(),
			// QA Strategy depth level (admin-configurable, Fizzy #1535)
			qaStrategyLevel: QaStrategyLevelSchema.optional(),
			// QA test-case generation settings
			generateManualTestCases: z.boolean().optional(),
			applyTddApproach: z.boolean().optional(),
			// QA RCA→BUG opt-in: auto-open bugs for failing test cases
			autoCreateBugsFromFailures: z.boolean().optional(),
			// Recurring-error detection opt-in: a scheduled scan reads the
			// project's logs and files BUG proposals. Admin/owner only (checked
			// in the handler).
			autoDetectRecurringErrors: z.boolean().optional(),
			// Its tunables: how often an error must recur, within how many
			// hours, and how confident the judge must be that two errors are
			// the same problem. Admin/owner only (checked in the handler).
			recurringErrorThreshold: z
				.number()
				.int()
				.min(2)
				.max(1000)
				.optional(),
			recurringErrorWindowHours: z
				.number()
				.int()
				.min(1)
				.max(168)
				.optional(),
			recurringErrorSimilarityThreshold: z
				.number()
				.min(0.5)
				.max(1)
				.optional(),
			// Which application-log source the scan and bug analysis read.
			// `null` clears it, returning the project to the deployment
			// default. Admin/owner only (checked in the handler).
			logSource: projectLogSourceInputSchema.optional(),
			// PM terminal-status auto-close (card #1360 Phase A)
			pmAutoCloseEnabled: z.boolean().optional(),
			// PM custom field read-mapping feature flag
			pmFieldMappingEnabled: z.boolean().optional(),
			pmTerminalStatuses: z
				.array(z.string().trim().min(1).max(100))
				.max(50)
				.optional(),
			// PRD Source settings
			prdSourceTitle: z.string().nullable().optional(),
			prdSourceUrl: z.string().nullable().optional(),
			// GitHub Repository settings (default for code tasks)
			repositoryUrl: z.string().nullable().optional(),
			repositoryOwner: z.string().nullable().optional(),
			repositoryName: z.string().nullable().optional(),
			defaultBranch: z.string().nullable().optional(),
			implementationDefaultChannel: z
				.enum(["BACKGROUND_AGENTS", "LOCAL_AGENTS"])
				.nullable()
				.optional(),
			implementationDefaultProvider: z
				.enum(["BACKGROUND_AGENTS", "KANBAN_LOCAL"])
				.nullable()
				.optional(),
			implementationDefaultWorkingDirectory: z
				.string()
				.nullable()
				.optional(),
			// Website URLs (project-level context for AI)
			primaryWebsiteUrl: z.string().nullable().optional(),
			additionalWebsiteUrls: z.array(z.string()).nullable().optional(),
			// Feature Maturation V2 — Project-level hidden stages configuration
			hiddenMaturationStatuses: z
				.array(z.enum(MaturationStatusSchema.options))
				.transform((val) => Array.from(new Set(val)))
				.refine(
					(val) => val.length < MaturationStatusSchema.options.length,
					{
						message: "At least one stage must remain visible.",
					},
				)
				.optional(),
			// Optional: wizard session ID for migrating temp contexts when editing project
			tempSessionId: z.string().optional(),
			// Governance — changing any of these requires PROJECT_GOVERNANCE_MANAGE
			// (checked in the handler; the middleware above only proves PROJECT_UPDATE).
			engagementProfile: engagementProfileSchema.optional(),
			enforceSpecifyGate: z.boolean().optional(),
			enforceSpikeGate: z.boolean().optional(),
			enforceDiscoveryGate: z.boolean().optional(),
			documentTiersAdvisory: z.boolean().optional(),
			quotedPhases: z
				.array(z.string().trim().min(1).max(50))
				.max(50)
				.optional(),
			// Vision (advisory; editable with PROJECT_UPDATE)
			visionPurpose: z.string().max(5000).nullable().optional(),
			visionCoreActions: z
				.array(z.string().trim().min(1).max(200))
				.max(20)
				.optional(),
			visionCycle: z.string().max(1000).nullable().optional(),
		}),
	)
	.handler(async ({ input, context }) => {
		const user = context.user;

		// Authorization for PROJECT_UPDATE is enforced by `requireProjectPermission`
		// above. Governance fields need the stricter PROJECT_GOVERNANCE_MANAGE.

		// Fetch current repo URL to detect link/unlink transitions, the current
		// terminal-status list to decide whether to force a re-snapshot, the
		// stored retention window so a no-op save can be told from a real change,
		// and the stored PM connection and status-sync state (Fizzy #2304): the
		// disconnect rule, the switch's force-off, poll enrolment and the
		// label-map permission all compare the request with what is stored. Read
		// before the permission check because the label-map rule needs the
		// stored map.
		const existingProject = await db.project.findUnique({
			where: { id: input.id },
			select: {
				name: true,
				repositoryUrl: true,
				pmTerminalStatuses: true,
				attachmentRetentionDays: true,
				engagementProfile: true,
				enforceSpecifyGate: true,
				enforceSpikeGate: true,
				enforceDiscoveryGate: true,
				documentTiersAdvisory: true,
				quotedPhases: true,
				status: true,
				projectManagementMcpServerId: true,
				projectManagementMcpConfigId: true,
				projectManagementContainerId: true,
				projectManagementAdditionalContext: true,
				adoStatePollActive: true,
				pmStatusSyncEnabled: true,
				organizationId: true,
			},
		});
		// Every tenant use below (the update's tenant filter, the activity and
		// audit rows, the code-analysis AI token and its workflow) runs in the
		// organization that owns the project `requireProjectPermission`
		// authorized. `input.organizationId` is the caller's own string; the AI
		// token is exchanged for the named organization's provider key, so it
		// must never pick the tenant. A missing project is NOT_FOUND and one with
		// no organization is refused, both before any write.
		const organizationId = requireProjectOrganization(existingProject);
		const previousRepoUrl = existingProject?.repositoryUrl ?? null;
		const storedServerId =
			existingProject?.projectManagementMcpServerId ?? null;
		const storedConfigId =
			existingProject?.projectManagementMcpConfigId ?? null;
		const storedContainerId =
			existingProject?.projectManagementContainerId ?? null;
		const storedStatusSyncOn =
			existingProject?.pmStatusSyncEnabled === true;

		// D1.1 — a REST re-save is not a disconnect. A GitLab REST connection
		// has no MCP config, so every save of the settings card sends
		// `projectManagementMcpConfigId: null`. When the stored row is REST too
		// and the save names the same server and container, nothing was
		// disconnected. `{ projectManagementMcpConfigId: null }` on its own (no
		// server or container in the request) still disconnects, as do a
		// container change, a first REST connect and an MCP → REST switch.
		const isRestResave =
			input.projectManagementMcpConfigId === null &&
			existingProject?.projectManagementMcpConfigId === null &&
			typeof input.projectManagementMcpServerId === "string" &&
			typeof input.projectManagementContainerId === "string" &&
			input.projectManagementMcpServerId === storedServerId &&
			input.projectManagementContainerId === storedContainerId;
		const isDisconnect =
			(input.projectManagementMcpConfigId === null && !isRestResave) ||
			input.projectManagementContainerId === null ||
			input.projectManagementMcpServerId === null;
		// Deactivate ADO state polling when PM is disconnected or project is archived
		const shouldDeactivatePoll =
			isDisconnect || input.status === "ARCHIVED";

		// D1.4 — status sync is scoped to one PM source. A request that names a
		// different server, config or container than the stored one switches
		// it off: stories linked through the old source are not the new
		// source's tickets. A config change counts, because it can change the
		// transport or the instance.
		const pmSourceChanged =
			(input.projectManagementMcpServerId !== undefined &&
				input.projectManagementMcpServerId !== storedServerId) ||
			(input.projectManagementMcpConfigId !== undefined &&
				input.projectManagementMcpConfigId !== storedConfigId) ||
			(input.projectManagementContainerId !== undefined &&
				input.projectManagementContainerId !== storedContainerId);
		// The cheap half of D1.4's force-off, known before the permission check.
		// The GitLab-over-MCP half needs a server-key read and is added below.
		const statusSyncForcedOffBySource =
			shouldDeactivatePoll || pmSourceChanged;
		let forceStatusSyncOff = statusSyncForcedOffBySource;

		// D1.6 — while status sync is EFFECTIVELY on, the label → status map
		// decides where the hourly sync moves every linked story, so changing
		// it is a settings-level act. Compared normalized: a round-tripped
		// identical map (every connection save re-sends it) is not a change.
		// "Effectively on" = stored on and not switched off by this same
		// request's disconnect, archive or PM-source change: such a save turns
		// status sync off, so the map it carries (typically a cleared one)
		// moves nothing and needs no more than PROJECT_UPDATE. Turning the
		// switch on in the same request always counts.
		const labelStatusMapChanged =
			input.projectManagementAdditionalContext !== undefined &&
			normalizedLabelStatusMap(
				input.projectManagementAdditionalContext,
			) !==
				normalizedLabelStatusMap(
					existingProject?.projectManagementAdditionalContext ?? null,
				);
		const labelStatusMapNeedsAdmin =
			labelStatusMapChanged &&
			((storedStatusSyncOn && !statusSyncForcedOffBySource) ||
				input.pmStatusSyncEnabled === true);

		// A few fields are stricter than the general PROJECT_UPDATE gate: only
		// project admins/owners (org admin/owner or project
		// OWNER/PROJECT_ADMIN — the PROJECT_SETTINGS_EDIT grant) may change
		// them. Field-level because the rest of this procedure stays editable
		// by regular members/editors. Resolved AT MOST ONCE — and only when at
		// least one such field is actually present in the input, or the label
		// map changes while status sync is on — so a PATCH carrying more than
		// one of these doesn't resolve permissions twice on top of the
		// resolution `requireProjectPermission` already did in middleware.
		const ADMIN_ONLY_FIELD_MESSAGE: Partial<
			Record<keyof typeof input, string>
		> = {
			readOnlyMode:
				"Only project admins or owners can change Read-only mode.",
			initiativesEnabled:
				"Only project admins or owners can turn Initiatives on or off.",
			// Enabling this starts pushing every story's attachments to the
			// linked PM tool (Fizzy #1746).
			syncAttachments:
				"Only project admins or owners can change attachment sync.",
			// Shortening this permanently deletes hidden attachments after a
			// 7-day grace period, with no restore surface (Fizzy #1749).
			attachmentRetentionDays:
				"Only project admins or owners can change the attachment retention period.",
			// Turning this on lets the hourly sync move every linked story to
			// its PM ticket's mapped status (Fizzy #2304).
			pmStatusSyncEnabled:
				"Only project admins or owners can change status sync with the PM tool.",
			// Turning this on lets a scheduled scan read the project's
			// application logs — the same project-settings permission reading
			// logs for a bug analysis requires.
			autoDetectRecurringErrors:
				"Only project admins or owners can change recurring-error detection.",
			recurringErrorThreshold:
				"Only project admins or owners can change recurring-error detection.",
			recurringErrorWindowHours:
				"Only project admins or owners can change recurring-error detection.",
			recurringErrorSimilarityThreshold:
				"Only project admins or owners can change recurring-error detection.",
			// Names the log workspace the worker's identity reads for this
			// project, so it carries the same permission as reading the logs.
			logSource:
				"Only project admins or owners can change the project's log source.",
		};
		const presentAdminOnlyFields = (
			Object.keys(ADMIN_ONLY_FIELD_MESSAGE) as Array<keyof typeof input>
		).filter((key) => input[key] !== undefined);
		const adminOnlyMessages = presentAdminOnlyFields.map(
			(key) => ADMIN_ONLY_FIELD_MESSAGE[key],
		);
		if (labelStatusMapNeedsAdmin) {
			adminOnlyMessages.push(
				"Only project admins or owners can change the label → status map while status sync is on.",
			);
		}
		if (
			adminOnlyMessages.length > 0 &&
			!(await canEditProjectAdminSettings(input.id, user.id))
		) {
			throw new ORPCError("FORBIDDEN", { message: adminOnlyMessages[0] });
		}

		// After the permission check, so an unauthorized caller still gets
		// FORBIDDEN, and before any write.
		if (input.logSource !== undefined) {
			assertLogSourceIsUsable(input.logSource);
		}

		// The reconcile engine now reads `Project.syncAttachments` (the GitLab
		// push path in `reconcileStoryAttachments`), but only when the server
		// flag FABRIC_FEATURE_PM_ATTACHMENT_SYNC is on — see
		// isPmAttachmentSyncEnabled() below. While that flag is off, nothing
		// reads the column, so a `true` written through this endpoint — which
		// is routed and OpenAPI-tagged, reachable by any caller holding
		// PROJECT_SETTINGS_EDIT — would sit invisible and later be read as
		// standing consent to push a project's attachments once the flag (or
		// the settings toggle it also gates) is switched on. So the guard
		// below stays for exactly as long as the flag can be off: remove it
		// only when the flag itself is removed, not when the engine ships.
		//
		// Refuse only `true`. Clearing stays legal: `false` is the value every
		// project now holds after the reset migration, so a client PATCHing a
		// whole object round-tripped from `projects.get` keeps working, and
		// turning off something inert is never the request worth blocking. The
		// disconnect/archive path forces `false` from outside the input and is
		// deliberately unaffected.
		//
		// Ordered AFTER the permission check so an unauthorized caller still
		// gets FORBIDDEN — the feature's availability is not a reason to skip
		// telling them they had no right to the field either way.
		// Narrowed to the case where the opt-in would actually be persisted
		// (D1.2). A disconnect or archive in the same request already forces
		// `false` (`shouldDeactivatePoll` above), so rejecting there would fail
		// the disconnect over a value that was never going to be written. A
		// REST re-save is not a disconnect, so its opt-in IS persisted and is
		// gated like any other.
		const wouldPersistOptIn =
			input.syncAttachments === true && !shouldDeactivatePoll;
		if (wouldPersistOptIn && !isPmAttachmentSyncEnabled()) {
			throw new ORPCError("BAD_REQUEST", {
				message:
					"Attachment sync is not available on this deployment. The setting cannot be enabled.",
			});
		}

		// Validate the field read-mapping config when the caller
		// includes a `fieldMapping` key in the PM additional-context blob. The
		// client sends the full merged context (preserving sibling keys), so we
		// only validate the sub-key's shape here — malformed → typed rejection.
		const additionalContext = input.projectManagementAdditionalContext;
		if (
			additionalContext &&
			typeof additionalContext === "object" &&
			!Array.isArray(additionalContext) &&
			"fieldMapping" in additionalContext &&
			(additionalContext as Record<string, unknown>).fieldMapping != null
		) {
			const parsed = fieldMappingConfigSchema.safeParse(
				(additionalContext as Record<string, unknown>).fieldMapping,
			);
			if (!parsed.success) {
				throw new ORPCError("BAD_REQUEST", {
					message: "Invalid field mapping configuration.",
				});
			}
			// Soft cap is client-enforced; log server-side if exceeded
			// so a runaway aggregation config is visible without hard-rejecting.
			const FIELD_MAPPING_SOFT_CAP = 15;
			if (parsed.data.fields.length > FIELD_MAPPING_SOFT_CAP) {
				console.warn(
					`[update-project] fieldMapping exceeds soft cap (${parsed.data.fields.length} > ${FIELD_MAPPING_SOFT_CAP}) for project ${input.id}`,
				);
			}
		}

		// D1.4 — GitLab over MCP is refused. Checked when the request turns
		// status sync on, or re-saves the PM source while it stays on.
		// Enabling there is a BAD_REQUEST; a re-save only switches it off.
		const effectiveServerId =
			input.projectManagementMcpServerId !== undefined
				? input.projectManagementMcpServerId
				: storedServerId;
		const effectiveConfigId =
			input.projectManagementMcpConfigId !== undefined
				? input.projectManagementMcpConfigId
				: storedConfigId;
		const effectiveContainerId =
			input.projectManagementContainerId !== undefined
				? input.projectManagementContainerId
				: storedContainerId;
		const touchesPmSource =
			input.projectManagementMcpServerId !== undefined ||
			input.projectManagementMcpConfigId !== undefined ||
			input.projectManagementContainerId !== undefined;
		const statusSyncStaysOn =
			!forceStatusSyncOff &&
			(input.pmStatusSyncEnabled ?? storedStatusSyncOn);
		if (
			(input.pmStatusSyncEnabled === true ||
				(statusSyncStaysOn && touchesPmSource)) &&
			effectiveConfigId !== null &&
			typeof effectiveServerId === "string" &&
			effectiveServerId.length > 0 &&
			GITLAB_PM_SERVER_KEYS.has(
				(await readPmServerKey(effectiveServerId)) ?? "",
			)
		) {
			if (input.pmStatusSyncEnabled === true) {
				throw new ORPCError("BAD_REQUEST", {
					message:
						"Status sync is not available for GitLab connected over MCP. Connect GitLab through its REST integration to use it.",
				});
			}
			forceStatusSyncOff = true;
		}
		const statusSyncOnAfter =
			!forceStatusSyncOff &&
			(input.pmStatusSyncEnabled ?? storedStatusSyncOn);
		// D1.5 — off → on starts a fresh session (written below).
		const startsStatusSyncSession =
			statusSyncOnAfter && !storedStatusSyncOn;

		// D1.3 — enrol in the hourly state poll, which is what runs status
		// sync, when the switch is turned on or a PM connection is saved while
		// it stays on. Only a bulk sync enrolled a project before, so a REST
		// project could sit unpolled forever. Turning the switch off never
		// de-enrols: the poll also runs terminal handling and drift checks.
		const isPmConnectionSave =
			typeof input.projectManagementContainerId === "string" &&
			input.projectManagementContainerId.length > 0;
		const shouldEnrolInStatePoll =
			statusSyncOnAfter &&
			(input.pmStatusSyncEnabled === true || isPmConnectionSave) &&
			!shouldDeactivatePoll &&
			typeof effectiveServerId === "string" &&
			effectiveServerId.length > 0 &&
			typeof effectiveContainerId === "string" &&
			effectiveContainerId.length > 0 &&
			(input.status ?? existingProject?.status) !== "ARCHIVED" &&
			existingProject?.adoStatePollActive === false;

		const governanceTouched = GOVERNANCE_FIELDS.some(
			(field) => input[field] !== undefined,
		);
		if (governanceTouched) {
			// Spike and discovery gates are enforceable now that both run types
			// exist (Slices 3 and 4). Turning a gate on is a governance change
			// and is audited below like the profile itself.

			const canManageGovernance = await userHasProjectPermissionStrict(
				input.id,
				user.id,
				Permissions.PROJECT_GOVERNANCE_MANAGE,
			);
			if (!canManageGovernance) {
				throw new ORPCError("FORBIDDEN", {
					message: `Missing required permission: ${Permissions.PROJECT_GOVERNANCE_MANAGE}`,
				});
			}
		}
		const governanceChanged = governanceTouched
			? diffGovernanceFields(
					existingProject ?? {},
					input,
					GOVERNANCE_FIELDS,
				)
			: {};
		const profileChanged = "engagementProfile" in governanceChanged;

		// If repo URL is being cleared, clean up code search artifacts first
		const repoChanged =
			previousRepoUrl &&
			input.repositoryUrl !== undefined &&
			input.repositoryUrl !== previousRepoUrl;
		const repoCleared = input.repositoryUrl === null && previousRepoUrl;

		if (repoCleared || repoChanged) {
			// The Phase 2 code index is per-repo; connected integrations own their
			// own rows and are torn down by the disconnect flow. Changing or
			// clearing the project's default `repositoryUrl` therefore only affects
			// the legacy null-integration row (a project that indexed via personal
			// OAuth without a ProjectRepositoryIntegration). Integration-backed
			// indexes are left intact, so switching the primary repo — or removing
			// one connected repo — never wipes another repo's index.

			// Step 1: Cancel the legacy row's in-flight indexing BEFORE cleanup.
			await cancelCodeIndexingForRepo({
				projectId: input.id,
				repositoryIntegrationId: null,
			});

			// Step 2: Delete DB rows (safe now — no in-flight upserts)
			const { deletedContextQdrantIds, organizationId: contextOrgId } =
				await cleanupCodeSearchOnRepoUnlink(input.id, previousRepoUrl, {
					preserveCodeSearchSetting: !!repoChanged,
				});

			// Step 3: Delete Qdrant vectors
			try {
				const client = await getTemporalClient();
				for (const ctx of deletedContextQdrantIds) {
					await client.workflow.start(
						"contextDeletionWorkflow" as any,
						withCorrelationMemo({
							taskQueue: "project-documents",
							workflowId: `ctx-delete-${ctx.id}`,
							args: [
								{
									contextId: ctx.id,
									projectId: input.id,
									userId: user.id,
									organizationId: contextOrgId ?? undefined,
									qdrantId: ctx.qdrantId,
								},
							],
						}),
					);
				}
			} catch (error) {
				console.error(
					"[update-project] Failed to start cleanup workflow:",
					error,
				);
			}

			try {
				const { deleteProjectCodeIndexVectors } = await import(
					"@repo/rag"
				);
				const { deleteProjectCodeIndex } = await import(
					"@repo/database"
				);
				// Scope to the legacy null-integration row only.
				await deleteProjectCodeIndexVectors(
					input.id,
					contextOrgId,
					null,
				);
				await deleteProjectCodeIndex(input.id, null);
			} catch (error) {
				console.error(
					"[update-project] Failed to delete code index vectors:",
					error,
				);
			}
		}

		// Update project
		const updateData: Parameters<typeof updateProject>[2] = {
			name: input.name,
			description: input.description,
			projectPhase: input.projectPhase,
			// Leaving Discovery makes the start date meaningless, so clear it
			// rather than leave a stale date behind the phase that used it.
			expectedDevelopmentStartDate:
				input.projectPhase === "DEVELOPMENT_EXECUTION"
					? null
					: input.expectedDevelopmentStartDate,
			goals: input.goals,
			techStack: input.techStack,
			features: input.features,
			projectTypes: input.projectTypes,
			status: input.status,
			tags: input.tags,
			color: input.color,
			icon: input.icon,
			projectManagementMcpServerId: input.projectManagementMcpServerId,
			projectManagementMcpConfigId: input.projectManagementMcpConfigId,
			projectManagementContainerId: input.projectManagementContainerId,
			projectManagementContainerName:
				input.projectManagementContainerName,
			// Bound per write attempt below (`saveWithGitLabPmBinding`).
			projectManagementAdditionalContext: undefined,
			prdSourceTitle: input.prdSourceTitle,
			prdSourceUrl: input.prdSourceUrl,
			repositoryUrl: input.repositoryUrl,
			repositoryOwner: input.repositoryOwner,
			repositoryName: input.repositoryName,
			defaultBranch: input.defaultBranch,
			implementationDefaultChannel: input.implementationDefaultChannel,
			implementationDefaultProvider: input.implementationDefaultProvider,
			implementationDefaultWorkingDirectory:
				input.implementationDefaultWorkingDirectory,
			primaryWebsiteUrl: input.primaryWebsiteUrl,
			additionalWebsiteUrls: input.additionalWebsiteUrls ?? undefined,
			// Drop wizard-only ephemera once the project is promoted to ACTIVE
			...(input.status === "ACTIVE"
				? { wizardState: Prisma.JsonNull }
				: {}),
			// Deactivate ADO state polling on disconnect or archive
			...(shouldDeactivatePoll ? { adoStatePollActive: false } : {}),
			// Enrol in the state poll (D1.3, computed above). Never true
			// together with the deactivation just above.
			...(shouldEnrolInStatePoll ? { adoStatePollActive: true } : {}),
			// Auto-push PM sync toggle (pass through when provided)
			...(input.autoPushPmSync !== undefined
				? { autoPushPmSync: input.autoPushPmSync }
				: {}),
			// PM → Fabric status sync (Fizzy #2304). A disconnect, an archive,
			// a change of PM source or GitLab over MCP always forces it off
			// (D1.4); otherwise the input passes through when provided.
			...(forceStatusSyncOff
				? { pmStatusSyncEnabled: false }
				: input.pmStatusSyncEnabled !== undefined
					? { pmStatusSyncEnabled: input.pmStatusSyncEnabled }
					: {}),
			// D1.5 — a fresh session: its start time conditions every
			// last-run write, and the previous session's summary is cleared
			// (SQL NULL, so the jsonb merge starts from an empty object).
			...(startsStatusSyncSession
				? {
						pmStatusSyncSessionAt: new Date(),
						pmStatusSyncLastRun: Prisma.DbNull,
					}
				: {}),
			// Read-only mode (Fizzy #2007, pass through when provided —
			// admin/owner enforcement happened above)
			...(input.readOnlyMode !== undefined
				? { readOnlyMode: input.readOnlyMode }
				: {}),
			...(input.initiativesEnabled !== undefined
				? { initiativesEnabled: input.initiativesEnabled }
				: {}),
			...(input.preInvestigateThreshold !== undefined
				? { preInvestigateThreshold: input.preInvestigateThreshold }
				: {}),
			...(input.preInvestigateAuto !== undefined
				? { preInvestigateAuto: input.preInvestigateAuto }
				: {}),
			// Attachment-sync opt-in (Fizzy #1746, pass through when provided).
			// A disconnect/archive (shouldDeactivatePoll) always wins over the
			// input value: the UI hides this toggle once no PM tool is
			// configured, so a flag left ON would have no affordance to clear,
			// and a later connect to a DIFFERENT PM tool must not inherit an
			// opt-in nobody made for it.
			...(shouldDeactivatePoll
				? { syncAttachments: false }
				: input.syncAttachments !== undefined
					? { syncAttachments: input.syncAttachments }
					: {}),
			// Attachment retention window (Fizzy #1749). The timestamp arms
			// the grace floor and is stamped ONLY on a real change: a no-op
			// save must not postpone every pending purge.
			//
			// The `?? null` is load-bearing beyond null-safety. `findUnique`
			// is nullable, so without it a missing row reads as `undefined`
			// and `null !== undefined` would stamp on a request that changed
			// nothing, needlessly re-arming the grace floor.
			...(input.attachmentRetentionDays !== undefined &&
			input.attachmentRetentionDays !==
				(existingProject?.attachmentRetentionDays ?? null)
				? {
						attachmentRetentionDays: input.attachmentRetentionDays,
						attachmentRetentionDaysUpdatedAt: new Date(),
					}
				: {}),
			// Clarifying-question frequency (pass through when provided)
			...(input.clarifyingQuestionFrequency !== undefined
				? {
						clarifyingQuestionFrequency:
							input.clarifyingQuestionFrequency,
					}
				: {}),
			// QA Strategy depth level (pass through when provided)
			...(input.qaStrategyLevel !== undefined
				? { qaStrategyLevel: input.qaStrategyLevel }
				: {}),
			// QA test-case generation settings — passed through when provided
			...(input.generateManualTestCases !== undefined
				? { generateManualTestCases: input.generateManualTestCases }
				: {}),
			...(input.applyTddApproach !== undefined
				? { applyTddApproach: input.applyTddApproach }
				: {}),
			...(input.autoCreateBugsFromFailures !== undefined
				? {
						autoCreateBugsFromFailures:
							input.autoCreateBugsFromFailures,
					}
				: {}),
			...(input.autoDetectRecurringErrors !== undefined
				? { autoDetectRecurringErrors: input.autoDetectRecurringErrors }
				: {}),
			...(input.recurringErrorThreshold !== undefined
				? { recurringErrorThreshold: input.recurringErrorThreshold }
				: {}),
			...(input.recurringErrorWindowHours !== undefined
				? { recurringErrorWindowHours: input.recurringErrorWindowHours }
				: {}),
			...(input.recurringErrorSimilarityThreshold !== undefined
				? {
						recurringErrorSimilarityThreshold:
							input.recurringErrorSimilarityThreshold,
					}
				: {}),
			// Auto-close toggle (pass through when provided)
			...(input.pmAutoCloseEnabled !== undefined
				? { pmAutoCloseEnabled: input.pmAutoCloseEnabled }
				: {}),
			// PM field read-mapping flag
			...(input.pmFieldMappingEnabled !== undefined
				? { pmFieldMappingEnabled: input.pmFieldMappingEnabled }
				: {}),
			...(input.hiddenMaturationStatuses !== undefined
				? {
						hiddenMaturationStatuses:
							input.hiddenMaturationStatuses,
					}
				: {}),
			// Editing the terminal list forces a full re-snapshot on the next
			// poll (the poller skips tickets whose ChangedDate <= lastAdoStatePollAt),
			// so null the timestamp to trigger a backfill (spec D1) — but ONLY
			// when the normalized list actually changed. A no-op write (same set)
			// must not wipe the timestamp and re-scan every ticket.
			...(input.pmTerminalStatuses !== undefined
				? (() => {
						const normalize = (list: string[]) =>
							Array.from(
								new Set(
									list
										.map((s) => s.trim())
										.filter((s) => s.length > 0),
								),
							);
						const normalizedNext = normalize(
							input.pmTerminalStatuses,
						);
						const normalizedCurrent = normalize(
							existingProject?.pmTerminalStatuses ?? [],
						);
						const changed =
							normalizedNext.length !==
								normalizedCurrent.length ||
							normalizedNext.some(
								(s) => !normalizedCurrent.includes(s),
							);
						return {
							pmTerminalStatuses: normalizedNext,
							...(changed ? { lastAdoStatePollAt: null } : {}),
						};
					})()
				: {}),
			// Governance (permission-checked above)
			engagementProfile: input.engagementProfile,
			...(profileChanged
				? { engagementProfileUpdatedAt: new Date() }
				: {}),
			enforceSpecifyGate: input.enforceSpecifyGate,
			enforceSpikeGate: input.enforceSpikeGate,
			enforceDiscoveryGate: input.enforceDiscoveryGate,
			documentTiersAdvisory: input.documentTiersAdvisory,
			quotedPhases: input.quotedPhases,
			// Vision
			visionPurpose: input.visionPurpose,
			visionCoreActions: input.visionCoreActions,
			visionCycle: input.visionCycle,
		};

		const governanceActivity =
			Object.keys(governanceChanged).length > 0
				? {
						projectId: input.id,
						organizationId: organizationId ?? null,
						userId: user.id,
						userName: activityUserName(user),
						projectName: input.name ?? existingProject?.name ?? "",
						changed: governanceChanged,
					}
				: null;
		// The GitLab container's instance is the server's to record, never
		// the client's, and is bound from the row as it is when the write
		// applies: a write that changes any PM field only lands while the row
		// still has the selection it was bound from (`saveWithGitLabPmBinding`).
		const writeProject = async (
			data: typeof updateData,
			expected: PmSelectionSnapshot | undefined,
		): Promise<Awaited<ReturnType<typeof updateProject>>> => {
			if (startsStatusSyncSession) {
				// D1.5 — status sync went from off to on. One transaction saves
				// the switch and the new session (in `updateData`) and clears
				// every story's sync base, so the session's first poll treats each
				// linked item as a first observation. The org-filtered project
				// update runs FIRST: for a project outside the caller's tenant it
				// fails (record not found) and the story reset rolls back with it.
				const [updated] = await db.$transaction([
					buildUpdateProjectOperation(
						input.id,
						data,
						organizationId,
						expected,
					),
					db.userStory.updateMany({
						where: { projectId: input.id },
						data: {
							pmStatusSyncBaseId: null,
							pmStatusSyncBaseAt: null,
							pmStatusSyncBaseLink: null,
							pmStatusSyncBaseFabricId: null,
						},
					}),
					...(governanceActivity
						? [buildGovernanceActivityCreate(governanceActivity)]
						: []),
				]);
				return updated;
			}
			if (governanceActivity) {
				// Governance change: the update and its audit row commit together.
				// Tenant isolation mirrors `updateProject` (XOR org filter).
				const orgFilter = organizationId
					? { organizationId }
					: { organizationId: null };
				const [updated] = await db.$transaction([
					db.project.update({
						where: {
							id: input.id,
							...orgFilter,
							...(expected
								? pmSelectionUnchangedWhere(expected)
								: {}),
						},
						data,
					}),
					buildGovernanceActivityCreate(governanceActivity),
				]);
				return updated;
			}
			return updateProject(
				input.id,
				user.id,
				data,
				organizationId,
				expected,
			);
		};
		const project = await saveWithGitLabPmBinding({
			// The project's own organization: the tenant
			// `requireProjectPermission` authorized this caller in. The
			// input-resolved organization can name another one, and the
			// binding reads (and can classify) the caller's GitLab connection
			// there.
			actor: {
				userId: user.id,
				organizationId: existingProject?.organizationId ?? null,
			},
			stored: existingProject ? pmSelectionOf(existingProject) : null,
			next: {
				serverId: input.projectManagementMcpServerId,
				configId: input.projectManagementMcpConfigId,
				containerId: input.projectManagementContainerId,
				additionalContext: input.projectManagementAdditionalContext,
			},
			reread: () => readProjectPmSelection(input.id),
			write: (pmAdditionalContext, expected) =>
				writeProject(
					{
						...updateData,
						projectManagementAdditionalContext:
							pmAdditionalContext as typeof updateData.projectManagementAdditionalContext,
					},
					// A row that was not there has no selection to require.
					expected ?? undefined,
				),
		});

		// After the tenant-filtered write above, so a project outside the
		// caller's organization has already failed before its binding changes.
		if (input.logSource !== undefined) {
			await setProjectLogSourceBinding(
				input.id,
				toProjectLogSourceBinding(input.logSource),
			);
		}

		// Seed terminal statuses on first PM connect (best-effort, non-blocking).
		// A PM connection is identified by EITHER the pinned config id OR the
		// server-type id being set.
		if (
			input.projectManagementMcpConfigId ||
			input.projectManagementMcpServerId
		) {
			await seedTerminalStatusesIfEmpty(input.id);
		}

		// If legacy repo was cleared, promote the next active integration (if any)
		if (repoCleared && previousRepoUrl) {
			await syncLegacyProjectRepoOnDisconnect(input.id, previousRepoUrl);
		}

		// If tempSessionId provided, migrate temp contexts to project (for edit mode)
		let migratedContexts: {
			movedCount: number;
			contextIds: string[];
		} | null = null;

		if (input.tempSessionId) {
			try {
				const migrationResult = await moveWizardTempContextsToProject(
					input.tempSessionId,
					input.id,
					user.id,
					organizationId,
				);

				migratedContexts = {
					movedCount: migrationResult.movedCount,
					contextIds: migrationResult.contextIds,
				};

				// If contexts were migrated and have embeddings, bind them to the project
				if (
					migrationResult.movedCount > 0 &&
					Object.keys(migrationResult.contextIdMapping).length > 0
				) {
					try {
						const temporalClient = await getTemporalClient();

						// Start the binding workflow asynchronously (fire-and-forget)
						// Don't await completion to avoid blocking the API response
						await temporalClient.workflow.start(
							"wizardToProjectBindingWorkflow" as any,
							withCorrelationMemo({
								taskQueue: "project-documents",
								workflowId: `wizard-binding-${input.id}-${Date.now()}`,
								args: [
									{
										sessionId: migrationResult.sessionId,
										projectId: input.id,
										contextIdMapping:
											migrationResult.contextIdMapping,
										userId: user.id,
										organizationId,
									},
								],
							}),
						);
					} catch {
						// Don't fail project update if binding fails
						// The embeddings can still be queried by sessionId until binding completes
					}
				}

				// Create documents from tagged contexts after migration
				if (migrationResult.movedCount > 0) {
					try {
						const taggedContexts = await db.projectContext.findMany(
							{
								where: {
									id: { in: migrationResult.contextIds },
								},
								select: {
									id: true,
									content: true,
									metadata: true,
									originalFilename: true,
									extractionStatus: true,
								},
							},
						);

						for (const ctx of taggedContexts) {
							const metadata = ctx.metadata as Record<
								string,
								unknown
							> | null;
							const documentTag = metadata?.documentTag as
								| string
								| undefined;
							if (!documentTag) {
								continue;
							}

							// Skip contexts without content — still being extracted.
							// Temporal projectContextProcessingWorkflow will handle it.
							if (
								!ctx.content ||
								ctx.content.trim().length === 0
							) {
								continue;
							}

							const docType = documentTag as ProjectDocumentType;
							const title =
								(metadata?.documentTitle as string) ||
								ctx.originalFilename?.replace(
									/\.[^/.]+$/,
									"",
								) ||
								`${documentTag} Document`;

							const existingActive =
								await db.projectDocument.findFirst({
									where: {
										projectId: input.id,
										type: docType,
										isActive: true,
									},
								});

							const importedDoc = await db.projectDocument.create(
								{
									data: {
										projectId: input.id,
										type: docType,
										title,
										content: ctx.content,
										status: "COMPLETE",
										source: "IMPORTED",
										sourceContextId: ctx.id,
										isActive: !existingActive,
										wordCount: countDocumentWords(
											ctx.content,
										),
										version: 1,
										userId: user.id,
										organizationId: organizationId ?? null,
									},
								},
							);

							// Create initial document version for version history
							await db.documentVersion.create({
								data: {
									documentId: importedDoc.id,
									version: 1,
									content: ctx.content,
									changeDescription:
										"Imported from uploaded context",
									changedBy: user.id,
								},
							});
						}
					} catch (tagError) {
						console.error(
							"[UpdateProject] Failed to create documents from tagged contexts:",
							tagError,
						);
					}
				}
			} catch {
				// Don't fail project update if context migration fails
			}
		}

		// Auto-start code analysis when a repo is newly linked or changed
		const repoJustLinked =
			input.repositoryUrl &&
			input.repositoryOwner &&
			input.repositoryName &&
			(!previousRepoUrl || repoChanged);

		// A setup paused for a ChatGPT plan reset reads SCANNING but runs
		// nothing: the newly linked repository's setup replaces it (Fizzy
		// #2770).
		const replacedPausedSetups =
			repoJustLinked && project.codeAnalysisStatus === "SCANNING"
				? await cancelPausedSetupsOfProject({
						projectId: input.id,
						organizationId,
						userId: user.id,
					}).catch((error: unknown) => {
						console.error(
							"[update-project] Failed to cancel a paused setup:",
							error,
						);
						return 0;
					})
				: 0;

		if (
			repoJustLinked &&
			(project.codeAnalysisStatus !== "SCANNING" ||
				replacedPausedSetups > 0)
		) {
			try {
				const { issueAIToken } = await import("@repo/ai-token");
				const aiToken = await issueAIToken({
					userId: user.id,
					organizationId,
					impersonated: isAiImpersonatedRequest(),
					source: "auto-code-analysis",
					expirySeconds: 3600,
					// Bulk work: its AI steps run on the organization's shared
					// ChatGPT plans, never the clicker's own (Fizzy #2770).
					jobType: "project-setup",
				});

				const client = await getTemporalClient();
				// Use existingProjectSetupWorkflow with empty selectedDocumentTypes
				// to run only code analysis (Phase 1) without generating documents
				await client.workflow.start(
					"existingProjectSetupWorkflow" as any,
					withCorrelationMemo({
						taskQueue: "project-documents",
						workflowId: `existing-setup-${input.id}-${Date.now()}`,
						args: [
							{
								projectId: input.id,
								userId: user.id,
								// Bulk work on the shared ChatGPT plans
								// (Fizzy #2770), as every setup start is.
								jobType: "project-setup",
								organizationId,
								aiToken,
								repoUrls: [input.repositoryUrl],
								selectedDocumentTypes: [],
								projectTypes:
									(project.projectTypes as string[]) || [],
								projectName: project.name,
							},
						],
						workflowExecutionTimeout: "45m",
					}),
				);
			} catch (error) {
				// Don't fail the update if auto-analysis fails
				console.error(
					"[update-project] Failed to auto-start code analysis:",
					error,
				);
			}

			// Auto-start Phase 2 code indexing for every connected repo. Gated by
			// the project's code search mode (RAG) and each repository's
			// inclusion inside the helper, which starts one per-repo workflow.
			try {
				const result = await startCodeIndexingForProject({
					projectId: input.id,
					userId: user.id,
					organizationId,
				});
				if (result.started > 0) {
					console.log(
						`[update-project] Started code indexing for ${result.started} repo(s) in`,
						input.id,
					);
				} else if (result.skipped.length > 0) {
					console.warn(
						"[update-project] No credentials found for code indexing",
					);
				}
			} catch (error) {
				console.error(
					"[update-project] Failed to auto-start code indexing:",
					error,
				);
			}
		}

		// Audit-log emission. Archive flips status to ARCHIVED so
		// it gets its own action key per the spec. All other field changes —
		// including a normal status edit back to ACTIVE — emit `project.updated`.
		const isArchive = input.status === "ARCHIVED";
		const changedFields = Object.entries(input)
			.filter(
				([key, value]) =>
					value !== undefined &&
					key !== "id" &&
					key !== "organizationId" &&
					key !== "tempSessionId",
			)
			.map(([key]) => key);
		recordAuditFromRequest(context, {
			action: isArchive ? "project.archived" : "project.updated",
			category: "project",
			organizationId,
			projectId: project.id,
			resource: {
				type: "project",
				id: project.id,
				name: project.name,
			},
			metadata: {
				changedFields,
				...(isArchive ? { previousStatus: "ACTIVE" } : {}),
				...(input.hiddenMaturationStatuses !== undefined
					? {
							hiddenMaturationStatuses:
								input.hiddenMaturationStatuses,
						}
					: {}),
				// The binding names a workspace, never a credential.
				...(input.logSource !== undefined
					? { logSource: input.logSource }
					: {}),
			},
		});

		return { project, migratedContexts };
	});
