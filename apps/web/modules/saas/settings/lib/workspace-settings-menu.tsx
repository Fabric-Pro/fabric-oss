import {
	isOrganizationAdmin,
	isOrganizationOwner,
} from "@repo/auth/lib/helper";
import { config } from "@repo/config";
import {
	hasPermission,
	Permissions,
	resolveOrgPermissions,
} from "@repo/permissions";
import type { getActiveOrganization, getSession } from "@saas/auth/lib/server";
import type { SettingsMenuSection } from "@saas/settings/components/SettingsMenu";
import { isDeploymentAdminEmail } from "@saas/settings/lib/deployment-admin";
import { isUserActivityDashboardEnabled } from "@saas/settings/lib/user-activity-flag";
import type { SearchDestination } from "@saas/shared/components/global-search/search-destination";
import { RobotIcon } from "@saas/shared/components/icons/RobotIcon";
import {
	ActivityIcon,
	BarChart3Icon,
	BellIcon,
	BotIcon,
	BrainCircuitIcon,
	Building2Icon,
	ClipboardListIcon,
	ClockIcon,
	ContrastIcon,
	CreditCardIcon,
	FileTextIcon,
	GitBranchIcon,
	HistoryIcon,
	KeyIcon,
	LinkIcon,
	LockKeyholeIcon,
	MessageCircleIcon,
	MicIcon,
	ScrollTextIcon,
	SearchIcon,
	ServerIcon,
	Settings2Icon,
	SettingsIcon,
	SparklesIcon,
	TimerIcon,
	TriangleAlertIcon,
	Users2Icon,
} from "lucide-react";
import { getTranslations } from "next-intl/server";
import { PERSONAL_AI_PROVIDERS_PATH } from "./personal-ai-providers-path";

type Organization = NonNullable<
	Awaited<ReturnType<typeof getActiveOrganization>>
>;
type User = NonNullable<Awaited<ReturnType<typeof getSession>>>["user"];
type WorkspaceSettingsSection = SettingsMenuSection & { scope?: "account" };

function accountSettingsMenu(
	organizationSettingsBasePath: string,
	t: Awaited<ReturnType<typeof getTranslations>>,
): WorkspaceSettingsSection {
	return {
		scope: "account",
		title: t("settings.menu.account.title"),
		secondary: true,
		items: [
			{
				title: t("settings.menu.account.general"),
				href: `${organizationSettingsBasePath}/account/profile`,
				icon: <SettingsIcon className="size-4" />,
			},
			{
				title: t("settings.menu.account.appearance"),
				href: `${organizationSettingsBasePath}/account/appearance`,
				icon: <ContrastIcon className="size-4" />,
			},
			{
				title: t("settings.menu.account.security"),
				href: `${organizationSettingsBasePath}/account/security`,
				icon: <LockKeyholeIcon className="size-4" />,
			},
			{
				title: "Notifications",
				href: `${organizationSettingsBasePath}/account/notifications`,
				icon: <BellIcon className="size-4" />,
			},
			{
				title: t("settings.menu.account.connectedAgents"),
				href: `${organizationSettingsBasePath}/account/connected-agents`,
				icon: <BotIcon className="size-4" />,
			},
			{
				title: t("settings.menu.account.dangerZone"),
				href: `${organizationSettingsBasePath}/account/danger-zone`,
				icon: <TriangleAlertIcon className="size-4" />,
			},
		],
	};
}

export async function getWorkspaceSettingsMenu({
	organization,
	user,
	companyContextEnabled,
	parlumeEnabled,
	chatgptPlanEnabled,
}: {
	organization: Organization;
	user: User | undefined;
	companyContextEnabled: boolean;
	parlumeEnabled: boolean;
	chatgptPlanEnabled?: boolean;
}): Promise<WorkspaceSettingsSection[]> {
	const t = await getTranslations();
	const organizationSettingsBasePath = `/app/${organization.slug}/settings`;

	const userIsOrganizationAdmin = isOrganizationAdmin(organization, user);
	// Deleting an organization is owner-only, and always has been: the
	// organization plugin's default access statement grants
	// `organization: ["delete"]` to `owner` alone, and `ORG_DELETE` in
	// packages/permissions agrees (roles.test.ts pins "admin does NOT have
	// ORG_DELETE"). The nav entry below used `isOrganizationAdmin`, which is
	// owner OR admin — so an admin saw Danger Zone, opened it, pressed the
	// button and got a hard refusal from the server. Gate the entry on the
	// same predicate the server enforces (Fizzy #2462).
	const userIsOrganizationOwner = isOrganizationOwner(organization, user);
	// Deployment admins (emails in FABRIC_DEPLOYMENT_ADMIN_EMAILS) see
	// the Audit Log entry regardless of membership so a Fabric SRE can
	// diagnose any tenant on a deployed instance. The raw env value
	// never leaves the server.
	const isDeploymentAdmin = isDeploymentAdminEmail(user?.email ?? null);

	// All menu items are visible to all members
	// Individual pages handle read-only mode for non-admins
	const menuItems = [
		{
			title: organization.name,
			items: [
				{
					title: t("settings.menu.organization.general"),
					keywords:
						"name slug branding logo attachment retention instructions two-factor",
					href: `${organizationSettingsBasePath}/general`,
					icon: <Settings2Icon className="size-4" />,
				},
				{
					title: t("settings.menu.organization.members"),
					href: `${organizationSettingsBasePath}/members`,
					icon: <Users2Icon className="size-4" />,
				},
				{
					title: "API Keys",
					href: `${organizationSettingsBasePath}/api-keys`,
					icon: <KeyIcon className="size-4" />,
				},
			],
		},
		{
			title: t("settings.menu.contextAI"),
			items: [
				...(chatgptPlanEnabled
					? [
							{
								title: t("settings.chatgptPlan.title"),
								keywords: t(
									"settings.menu.subscriptionKeywords",
								),
								href: `/app/${organization.slug}/${PERSONAL_AI_PROVIDERS_PATH}`,
								icon: <MessageCircleIcon />,
							},
						]
					: []),
				{
					title: "AI Providers",
					keywords: "openai anthropic claude keys",
					href: `${organizationSettingsBasePath}/ai-providers`,
					icon: <BrainCircuitIcon className="size-4" />,
				},
				{
					title: "AI Models",
					keywords:
						"routing model preferences task defaults embeddings",
					href: `${organizationSettingsBasePath}/ai-models`,
					icon: <SparklesIcon className="size-4" />,
				},
				...(companyContextEnabled
					? [
							{
								title: t(
									"settings.menu.organization.companyContext",
								),
								href: `${organizationSettingsBasePath}/company-context`,
								icon: <Building2Icon className="size-4" />,
							},
						]
					: []),
				...(parlumeEnabled
					? [
							{
								title: t(
									"settings.menu.organization.meetingAssistant",
								),
								href: `${organizationSettingsBasePath}/meeting-assistant`,
								icon: <MicIcon className="size-4" />,
							},
						]
					: []),
			],
		},
		{
			title: t("settings.menu.connections"),
			items: [
				{
					title: "GitHub",
					keywords: "git repositories issues pull requests sync",
					href: `${organizationSettingsBasePath}/integrations/actions/GITHUB`,
					icon: <GitBranchIcon />,
				},
				{
					title: t("settings.menu.mcpServers"),
					keywords: "model context protocol factories tools",
					href: `/app/${organization.slug}/connections?tab=mcp`,
					icon: <ServerIcon />,
				},
				{
					title: t("settings.menu.allConnections"),
					href: `/app/${organization.slug}/connections`,
					keywords: "integrations connectors jira linear slack teams",
					icon: <LinkIcon />,
				},
			],
		},
		{
			title: t("settings.menu.advanced"),
			secondary: true,
			items: [
				{
					title: "AI Memory",
					href: `${organizationSettingsBasePath}/ai-memory`,
					icon: <HistoryIcon className="size-4" />,
				},
				{
					title: t("settings.menu.documents"),
					keywords: "rag providers ocr extraction",
					href: `${organizationSettingsBasePath}/rag-providers`,
					icon: <FileTextIcon className="size-4" />,
				},
				{
					title: "Search Providers",
					href: `${organizationSettingsBasePath}/search-providers`,
					icon: <SearchIcon className="size-4" />,
				},
				// Every member sees the organization's time policy; the page is
				// read-only for those who cannot update the organization.
				{
					title: t("settings.menu.organization.timeTracking"),
					href: `${organizationSettingsBasePath}/time-tracking`,
					icon: <ClockIcon className="size-4" />,
				},
				{
					title: "OpenAPI Services",
					href: `${organizationSettingsBasePath}/openapi`,
					icon: <LinkIcon className="size-4" />,
				},
				{
					title: "Agent Registry",
					href: `${organizationSettingsBasePath}/agents`,
					icon: <RobotIcon className="size-4" />,
				},
				{
					title: "Prompts",
					href: `${organizationSettingsBasePath}/prompts`,
					icon: <ScrollTextIcon className="size-4" />,
				},
				...(userIsOrganizationOwner
					? [
							{
								title: t(
									"settings.menu.organization.dangerZone",
								),
								href: `${organizationSettingsBasePath}/danger-zone`,
								icon: <TriangleAlertIcon className="size-4" />,
								keywords: "delete organization",
							},
						]
					: []),
			],
		},
		{
			title: "Activity",
			secondary: true,
			items: [
				// AI Usage is read-only visibility (not billing), so it's
				// available even when org billing is disabled. The page
				// itself enforces admin permission.
				{
					title: "AI Usage",
					href: `${organizationSettingsBasePath}/usage`,
					icon: <BarChart3Icon className="size-4" />,
				},
				// Audit Log is visible to owners, admins, and deployment
				// admins (the env-list SRE bypass). Members and viewers
				// don't see the entry; direct URL access is blocked by
				// the procedure middleware.
				...(userIsOrganizationAdmin || isDeploymentAdmin
					? [
							{
								title: t("settings.auditLog.menu.organization"),
								href: `${organizationSettingsBasePath}/audit-log`,
								icon: <ClipboardListIcon className="size-4" />,
							},
						]
					: []),
				// Time reports show everyone's time, which only owners and
				// admins may read (the report procedures enforce it), so the
				// entry is theirs alone.
				...(userIsOrganizationAdmin
					? [
							{
								title: t(
									"settings.menu.organization.timeReports",
								),
								href: `${organizationSettingsBasePath}/time-reports`,
								icon: <TimerIcon className="size-4" />,
							},
						]
					: []),
				// User Activity dashboard — same visibility rule
				// as Audit Log (owners/admins + deployment admins), plus the
				// FABRIC_FEATURE_USER_ACTIVITY_DASHBOARD kill switch.
				...((userIsOrganizationAdmin || isDeploymentAdmin) &&
				isUserActivityDashboardEnabled()
					? [
							{
								title: "User Activity",
								href: `${organizationSettingsBasePath}/user-activity`,
								icon: <ActivityIcon className="size-4" />,
							},
						]
					: []),
				...(config.organizations.enable &&
				config.organizations.enableBilling
					? [
							{
								title: t("settings.menu.organization.billing"),
								href: `${organizationSettingsBasePath}/billing`,
								icon: <CreditCardIcon className="size-4" />,
							},
						]
					: []),
			],
		},
		accountSettingsMenu(organizationSettingsBasePath, t),
	];
	return menuItems;
}

export async function getSettingsSearchDestinations(
	workspace?: Parameters<typeof getWorkspaceSettingsMenu>[0],
): Promise<SearchDestination[]> {
	const sections = workspace
		? await getWorkspaceSettingsMenu(workspace)
		: [accountSettingsMenu("/app/settings", await getTranslations())];
	const role = workspace?.organization.members.find(
		(member) => member.userId === workspace?.user?.id,
	)?.role;
	const orgPermissions = resolveOrgPermissions(role);
	const canViewOrgActivity = role === "owner" || role === "admin";
	const canViewAudit =
		canViewOrgActivity || isDeploymentAdminEmail(workspace?.user?.email);
	const canViewTimeReports = hasPermission(
		orgPermissions,
		Permissions.TIME_REPORT_VIEW,
	);
	const canViewBilling = hasPermission(
		orgPermissions,
		Permissions.ORG_BILLING_READ,
	);

	return sections.flatMap(({ items, scope }) =>
		items.flatMap<SearchDestination>(({ title, href, keywords }) => {
			// Connections and MCP servers have their own search destinations.
			if (
				href.endsWith("/connections") ||
				href.endsWith("/connections?tab=mcp")
			) {
				return [];
			}
			if (
				(href.endsWith("/settings/usage") && !canViewOrgActivity) ||
				((href.endsWith("/settings/audit-log") ||
					href.endsWith("/settings/user-activity")) &&
					!canViewAudit) ||
				(href.endsWith("/settings/time-reports") &&
					!canViewTimeReports) ||
				(href.endsWith("/settings/billing") && !canViewBilling)
			) {
				return [];
			}
			return [
				{
					title,
					href,
					keywords,
					scope: scope ?? "organization",
					scopeName:
						scope === "account"
							? undefined
							: workspace?.organization.name,
				},
			];
		}),
	);
}
