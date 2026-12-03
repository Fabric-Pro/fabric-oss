import { getAiAdoptionMetricsProcedure } from "./procedures/ai-adoption";
import {
	adminAuditLogStatsViaApiKeyProcedure,
	adminAuditLogViaApiKeyProcedure,
} from "./procedures/audit-log-via-api-key";
import { listChatGptPlanHealthProcedure } from "./procedures/chatgpt-plan-health";
import { adminDeleteOrganizationProcedure } from "./procedures/delete-organization";
import {
	listFeatureFlagsProcedure,
	listNewDisabledFeatureFlagsProcedure,
	markNewFeatureFlagsReviewedProcedure,
	resetFeatureFlagProcedure,
	searchFeatureFlagCleanupProjectsProcedure,
	setFeatureFlagCleanupExemptionProcedure,
	setFeatureFlagCleanupProposalProjectProcedure,
	setFeatureFlagProcedure,
	setFeatureFlagRetentionPolicyProcedure,
} from "./procedures/feature-flags";
import { findOrganization } from "./procedures/find-organization";
import { getHostedAdoptionCountsProcedure } from "./procedures/hosted-adoption";
import { listOrganizations } from "./procedures/list-organizations";
import { listUsers } from "./procedures/list-users";
import {
	clearOrgFeatureFlagProcedure,
	listFlagEnrolmentProcedure,
	listOrgFeatureFlagsProcedure,
	setOrgFeatureFlagProcedure,
} from "./procedures/org-feature-flags";

export const adminRouter = {
	hostedAdoption: { counts: getHostedAdoptionCountsProcedure },
	aiAdoption: {
		metrics: getAiAdoptionMetricsProcedure,
	},
	users: {
		list: listUsers,
	},
	chatgptPlanHealth: {
		list: listChatGptPlanHealthProcedure,
	},
	organizations: {
		list: listOrganizations,
		find: findOrganization,
		// Deactivates with the standard retention window rather than hard
		// deleting — the auth library's delete endpoint is refused now so the
		// window cannot be skipped (Fizzy #2462).
		delete: adminDeleteOrganizationProcedure,
	},
	auditLog: {
		viaApiKey: adminAuditLogViaApiKeyProcedure,
		statsViaApiKey: adminAuditLogStatsViaApiKeyProcedure,
	},
	featureFlags: {
		list: listFeatureFlagsProcedure,
		set: setFeatureFlagProcedure,
		reset: resetFeatureFlagProcedure,
		setCleanupExemption: setFeatureFlagCleanupExemptionProcedure,
		setRetentionPolicy: setFeatureFlagRetentionPolicyProcedure,
		newDisabled: listNewDisabledFeatureFlagsProcedure,
		markReviewed: markNewFeatureFlagsReviewedProcedure,
		setCleanupProposalProject:
			setFeatureFlagCleanupProposalProjectProcedure,
		searchCleanupProposalProjects:
			searchFeatureFlagCleanupProjectsProcedure,
		// Per-organization overrides. Grouped under the same namespace as the
		// instance-wide trio because they are two levels of one mechanism —
		// an operator reasoning about "who has this flag" needs both.
		listForOrg: listOrgFeatureFlagsProcedure,
		setForOrg: setOrgFeatureFlagProcedure,
		clearForOrg: clearOrgFeatureFlagProcedure,
		// The other direction of the same question: `listForOrg` reads one
		// organization's row, this reads every organization that has one.
		organizations: listFlagEnrolmentProcedure,
	},
};
