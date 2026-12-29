"use client";

import { OllamaServers } from "@saas/agents/components/FabricChat/shared/OllamaServers";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { AnthropicCapabilityNotice } from "@saas/settings/components/AnthropicCapabilityNotice";
import { LocalModelsNotice } from "@saas/settings/components/LocalModelsNotice";
import { ProviderRow } from "@saas/settings/components/ProviderRow";
import { aiProviderSiteUrl } from "@saas/settings/lib/provider-sites";
import { SiteFavicon } from "@saas/shared/components/SiteFavicon";
import { orpcClient } from "@shared/lib/orpc-client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@ui/components/badge";
import { Button } from "@ui/components/button";
import { Checkbox } from "@ui/components/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@ui/components/dialog";
import { Input } from "@ui/components/input";
import { Label } from "@ui/components/label";
import { RadioGroup, RadioGroupItem } from "@ui/components/radio-group";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@ui/components/tooltip";
import {
	AlertCircleIcon,
	CheckCircleIcon,
	DatabaseIcon,
	EyeIcon,
	EyeOffIcon,
	LoaderIcon,
	PlayIcon,
	StarIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import {
	type AuthMode,
	canProviderSupportEmbeddings,
	embeddingsOnlyTakenBy,
	GATEWAY_SUB_PROVIDERS,
	getConfiguredProviderLabel,
	getCustomRemoteProvider,
	getDirectProviders,
	hasCompleteCredentials,
	isEmbeddingCapableProvider,
	isProviderEmbeddingsOnly,
	isServicePrincipalMode,
	type ProviderWithIcon,
} from "../lib/ai-providers";
import { useEmbeddingsChangeConfirmation } from "./EmbeddingsChangeConfirmDialog";
import {
	EmbeddingsBadge,
	EmbeddingsOnlyOption,
	EmbeddingsOnlyToggle,
} from "./EmbeddingsOnlyControls";
import { DefaultApiProviderSwitchDialog } from "./org-ai-model-preferences/DefaultApiProviderPanel";
import { ProviderCatalog } from "./ProviderCatalog";

interface OrgAiProvidersSettingsFormProps {
	readOnly?: boolean;
	quickSetup?: boolean;
}

export function OrgAiProvidersSettingsForm({
	readOnly = false,
	quickSetup = false,
}: OrgAiProvidersSettingsFormProps) {
	const queryClient = useQueryClient();
	const setupTrigger = useRef<HTMLButtonElement | null>(null);
	const { organizationId, isOrgContext } = useOrganizationContext();
	const [selectedProvider, setSelectedProvider] =
		useState<ProviderWithIcon | null>(null);
	const [showApiKey, setShowApiKey] = useState(false);
	const [apiKey, setApiKey] = useState("");
	// Providers flagged `supportsServicePrincipal` (Databricks) can authenticate
	// with an OAuth M2M service principal instead of a static key. The two modes
	// are exclusive — the server rejects a payload carrying both.
	const [authMode, setAuthMode] = useState<AuthMode | "federated">("apiKey");
	const [clientId, setClientId] = useState("");
	const [clientSecret, setClientSecret] = useState("");
	const [showClientSecret, setShowClientSecret] = useState(false);
	const [ollama, setOllama] = useState(false);
	const [modelTags, setModelTags] = useState<string[]>([]);
	const [customBaseUrl, setCustomBaseUrl] = useState("");
	const [deploymentName, setDeploymentName] = useState("");
	// Saved with the key (Fizzy #2770): an embeddings-only key is never the
	// default, not even before the card's toggle could be reached.
	const [embeddingsOnly, setEmbeddingsOnly] = useState(false);
	const [isTesting, setIsTesting] = useState(false);
	const [testResult, setTestResult] = useState<{
		success: boolean;
		message: string;
		latencyMs?: number;
	} | null>(null);
	// Monotonic revision of the dialog's credential state, bumped by every edit.
	// `testedRevision` records the revision a passing test actually exercised.
	const [formRevision, setFormRevision] = useState(0);
	const [testedRevision, setTestedRevision] = useState<number | null>(null);
	const [enabledProvidersDialogOpen, setEnabledProvidersDialogOpen] =
		useState(false);
	const [selectedGatewayForProviders, setSelectedGatewayForProviders] =
		useState<string | null>(null);
	const [enabledProviders, setEnabledProviders] = useState<string[]>([]);
	const embeddingChange = useEmbeddingsChangeConfirmation(organizationId);
	const tModels = useTranslations("settings.aiModelsRouting.models");
	const saveProviderButtonId = useId();
	const [testingProviderId, setTestingProviderId] = useState<string | null>(
		null,
	);

	// Query AI configuration status for organization
	const { data: configStatus, isLoading: isLoadingStatus } = useQuery({
		queryKey: ["aiConfigStatus", organizationId],
		queryFn: async () => {
			return await orpcClient.aiConfig.resolution.getStatus({
				organizationId: organizationId,
			});
		},
		enabled: !!isOrgContext,
	});

	const validDefaultTargets = useQuery({
		queryKey: ["aiDefaultProviderSwitch", organizationId, ""],
		queryFn: () =>
			orpcClient.aiConfig.providers.previewSetDefault({
				organizationId: organizationId as string,
			}),
		enabled:
			!!isOrgContext &&
			!!organizationId &&
			!readOnly &&
			!!configStatus?.configuredProviders.some(
				(p) => !p.isDefault && p.purpose !== "EMBEDDINGS_ONLY",
			),
	});
	const canSetDefault = (provider: string) =>
		validDefaultTargets.data?.validProviders.some(
			(row) => row.provider === provider,
		) ?? false;

	// Test connection mutation (for new configurations)
	const testConnectionMutation = useMutation({
		mutationFn: async (data: {
			provider: string;
			authMode?: "federated";
			apiKey?: string;
			clientId?: string;
			clientSecret?: string;
			baseUrl?: string;
			deploymentName?: string;
		}) => {
			// Cast to never to satisfy API type (API validates on server)
			return await orpcClient.aiConfig.providers.testConnection({
				provider: data.provider as never,
				...(data.authMode && { authMode: data.authMode }),
				apiKey: data.apiKey,
				clientId: data.clientId,
				clientSecret: data.clientSecret,
				baseUrl: data.baseUrl,
				deploymentName: data.deploymentName,
				organizationId: organizationId ?? undefined,
			});
		},
	});

	// Test saved connection mutation (for existing configurations)
	const testSavedConnectionMutation = useMutation({
		mutationFn: async (provider: string) => {
			return await orpcClient.aiConfig.providers.testSavedConnection({
				provider: provider as never,
				organizationId: organizationId ?? undefined,
			});
		},
		onSuccess: (result) => {
			setTestingProviderId(null);
			if (result.success) {
				toast.success("Connection verified", {
					description: `${result.message}${result.latencyMs ? ` (${result.latencyMs}ms)` : ""}`,
				});
			} else {
				toast.error("Connection failed", {
					description: result.message,
				});
			}
		},
		onError: (error) => {
			setTestingProviderId(null);
			toast.error("Test failed", {
				description:
					error instanceof Error ? error.message : "Unknown error",
			});
		},
	});

	const handleTestSavedConnection = (providerId: string) => {
		setTestingProviderId(providerId);
		testSavedConnectionMutation.mutate(providerId);
	};

	// Save provider mutation
	const saveProviderMutation = useMutation({
		mutationFn: async (data: {
			provider: string;
			authMode?: "federated";
			apiKey?: string;
			clientId?: string;
			clientSecret?: string;
			baseUrl?: string;
			deploymentName?: string;
			isDefault?: boolean;
			purpose?: "ALL" | "EMBEDDINGS_ONLY";
			displayName?: string;
		}) => {
			// Cast to never to satisfy API type (API validates on server)
			return await orpcClient.aiConfig.providers.upsert({
				provider: data.provider as never,
				...(data.authMode && { authMode: data.authMode }),
				apiKey: data.apiKey,
				clientId: data.clientId,
				clientSecret: data.clientSecret,
				baseUrl: data.baseUrl,
				deploymentName: data.deploymentName,
				isDefault: data.isDefault ?? true,
				...(data.purpose && { purpose: data.purpose }),
				displayName: data.displayName,
				organizationId: organizationId ?? undefined, // Save to organization-level config
			});
		},
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: ["aiConfigStatus"] });
			queryClient.invalidateQueries({
				queryKey: ["aiDefaultProviderSwitch", organizationId],
			});
			for (const key of [
				"aiTaskDefaults",
				"aiAvailableModels",
				"ai-models-available",
				"aiOrgPreferences",
			]) {
				queryClient.invalidateQueries({
					queryKey: [key, organizationId],
				});
			}

			toast.success("Provider configured", {
				description: `${selectedProvider?.name} has been configured successfully`,
			});
			setSelectedProvider(null);
			resetCredentialFields();
		},
		onError: (error) => {
			toast.error("Failed to save provider", {
				description:
					error instanceof Error ? error.message : "Unknown error",
			});
		},
	});

	const [defaultSwitchTarget, setDefaultSwitchTarget] = useState<
		string | null
	>(null);
	// Set embedding provider mutation
	const setEmbeddingMutation = useMutation({
		mutationFn: async (provider: string) => {
			// Cast to never to satisfy API type (API validates on server)
			return await orpcClient.aiConfig.providers.setEmbedding({
				provider: provider as never,
				organizationId: organizationId ?? undefined, // Set for organization
			});
		},
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: ["aiConfigStatus"] });
			queryClient.invalidateQueries({
				queryKey: ["aiDefaultProviderSwitch", organizationId],
			});
			for (const key of [
				"aiTaskDefaults",
				"aiAvailableModels",
				"ai-models-available",
				"aiOrgPreferences",
			]) {
				queryClient.invalidateQueries({
					queryKey: [key, organizationId],
				});
			}
			toast.success("Embedding provider updated");
		},
	});

	// Query gateway config for enabled providers
	const { data: gatewayConfig } = useQuery({
		queryKey: [
			"gatewayConfig",
			selectedGatewayForProviders,
			organizationId,
		],
		queryFn: async () => {
			if (!selectedGatewayForProviders) {
				return null;
			}
			// Cast to never to satisfy API type (API validates on server)
			return await orpcClient.aiConfig.providers.getConfig({
				provider: selectedGatewayForProviders as never,
				organizationId: organizationId ?? undefined, // Get org-level config
			});
		},
		enabled: !!selectedGatewayForProviders && !!isOrgContext,
	});

	// Update enabled providers when dialog opens
	useEffect(() => {
		if (gatewayConfig?.enabledProviders) {
			setEnabledProviders(gatewayConfig.enabledProviders);
		}
	}, [gatewayConfig]);

	// Update enabled providers mutation
	const updateEnabledMutation = useMutation({
		mutationFn: async (data: {
			provider: string;
			enabledProviders: string[];
		}) => {
			return await orpcClient.aiConfig.providers.updateEnabled({
				provider: data.provider,
				enabledProviders: data.enabledProviders,
				organizationId: organizationId ?? undefined, // Update org-level config
			});
		},
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: ["aiConfigStatus"] });
			queryClient.invalidateQueries({
				queryKey: ["aiDefaultProviderSwitch", organizationId],
			});
			for (const key of [
				"aiTaskDefaults",
				"aiAvailableModels",
				"ai-models-available",
				"aiOrgPreferences",
			]) {
				queryClient.invalidateQueries({
					queryKey: [key, organizationId],
				});
			}
			queryClient.invalidateQueries({
				queryKey: ["ai-config", "gateway-models"],
			});
			toast.success("Enabled providers updated");
		},
	});

	const handleOpenEnabledProviders = (provider: string) => {
		setSelectedGatewayForProviders(provider);
		setEnabledProvidersDialogOpen(true);
	};

	const handleSaveEnabledProviders = async () => {
		if (!selectedGatewayForProviders) {
			return;
		}
		try {
			await updateEnabledMutation.mutateAsync({
				provider: selectedGatewayForProviders,
				enabledProviders,
			});
			setEnabledProvidersDialogOpen(false);
			setSelectedGatewayForProviders(null);
		} catch (error) {
			toast.error("Failed to update enabled providers", {
				description:
					error instanceof Error ? error.message : "Unknown error",
			});
		}
	};

	const toggleProvider = (providerId: string) => {
		setEnabledProviders((prev) =>
			prev.includes(providerId)
				? prev.filter((p) => p !== providerId)
				: [...prev, providerId],
		);
	};

	/**
	 * Monotonic id for the "prefill the dialog from the saved config" request.
	 * Bumped by every reset (open, close, cancel, save, provider switch), so a
	 * slow in-flight response can be recognised as superseded and dropped
	 * instead of overwriting whatever the user has since typed — or mutating a
	 * dialog that has already closed or moved to a different provider.
	 */
	const prefillRequestRef = useRef(0);

	/**
	 * Mark any in-flight prefill as superseded.
	 *
	 * Called by EVERY deliberate edit in the dialog, not just the lifecycle
	 * resets: once the user has typed, they own the form, and a late
	 * `getConfig` response must not overwrite their input or flip the auth mode
	 * under them.
	 */
	// Authoritative counter lives in a ref so an in-flight test can compare
	// against the CURRENT revision when it resolves; the state mirror exists
	// only to re-render the Save button.
	const formRevisionRef = useRef(0);
	const supersedePrefill = () => {
		setTestResult(null);
		prefillRequestRef.current += 1;
		formRevisionRef.current += 1;
		setFormRevision(formRevisionRef.current);
	};

	// Field handlers that supersede the prefill before updating state. Used by
	// every input in the configure dialog so no edit path can forget to.
	const handleApiKeyChange = (value: string) => {
		supersedePrefill();
		setApiKey(value);
	};
	const handleClientIdChange = (value: string) => {
		supersedePrefill();
		setClientId(value);
	};
	const handleClientSecretChange = (value: string) => {
		supersedePrefill();
		setClientSecret(value);
	};
	const handleBaseUrlChange = (value: string) => {
		setModelTags([]);
		if (ollama) {
			setDeploymentName("");
		}
		supersedePrefill();
		setCustomBaseUrl(value);
	};
	const handleDeploymentNameChange = (value: string) => {
		supersedePrefill();
		setDeploymentName(value);
	};

	/**
	 * Clear every credential field in the configure dialog. Called from all
	 * open/close/save paths so a secret typed for one provider can never leak
	 * into the next provider's dialog.
	 */
	const resetCredentialFields = () => {
		setOllama(false);
		setModelTags([]);
		embeddingChange.cancel();
		// Bumps BOTH counters: supersedes an in-flight prefill and invalidates
		// any passing test, so a reset can never leave a stale green check.
		supersedePrefill();
		setApiKey("");
		setAuthMode("apiKey");
		setClientId("");
		setClientSecret("");
		setShowApiKey(false);
		setShowClientSecret(false);
		setCustomBaseUrl("");
		setDeploymentName("");
		setTestResult(null);
		setTestedRevision(null);
	};

	// Whether the dialog is currently collecting a service principal rather than
	// an API key. Derived (not stored) so it can never disagree with the
	// provider's capability flag.
	const canUseFederation = Boolean(
		selectedProvider?.supportsFederation &&
			configStatus?.anthropicFederationAvailable,
	);
	const usingFederation = canUseFederation && authMode === "federated";
	const keyAuthMode = authMode === "federated" ? "apiKey" : authMode;
	const usingServicePrincipal = isServicePrincipalMode(
		selectedProvider,
		keyAuthMode,
	);
	const localOllama = selectedProvider?.id === "CUSTOM" && ollama;
	const discovering = localOllama && !deploymentName.trim();
	const credentialsComplete =
		localOllama ||
		usingFederation ||
		hasCompleteCredentials({
			provider: selectedProvider,
			authMode: keyAuthMode,
			apiKey,
			clientId,
			clientSecret,
		});

	/** The credential payload for the current mode — exactly one is populated. */
	const credentialPayload = usingFederation
		? { authMode: "federated" as const }
		: usingServicePrincipal
			? { clientId, clientSecret }
			: { apiKey: localOllama ? "ollama" : apiKey };

	/**
	 * Azure AI Foundry's deployment name or the CUSTOM endpoint's optional
	 * default model / deployment ID. Test Connection and Save both send this
	 * value, so a passing test exercised the deployment that is saved.
	 * For CUSTOM, an empty string on Save explicitly clears a previously saved
	 * model override.
	 */
	const deploymentNamePayload =
		selectedProvider?.id === "AZURE_AI_FOUNDRY"
			? deploymentName.trim() || undefined
			: selectedProvider?.id === "CUSTOM"
				? deploymentName.trim()
				: undefined;

	/**
	 * True only when the passing test covered the values currently in the form.
	 *
	 * Identity is tracked as a monotonic REVISION rather than a hash or
	 * serialization of the credentials: an earlier version fingerprinted the
	 * field values, which meant the plaintext PAT or client secret sat in a
	 * memo AND in the "last tested" state, the latter outliving the credential
	 * it described. A counter has identical semantics — any edit invalidates a
	 * prior pass — while retaining nothing.
	 *
	 * Without this you could test a valid credential, edit it to garbage, and
	 * still Save; that was already true for the API key and base URL before
	 * service principals existed, and is fixed here for every field at once.
	 */
	const testPassedForCurrentInput =
		testResult?.success === true && testedRevision === formRevision;

	const handleTestConnection = async () => {
		if (!selectedProvider || !credentialsComplete) {
			return;
		}
		// For providers requiring base URL, validate it's provided
		if (selectedProvider.requiresBaseUrl && !customBaseUrl) {
			toast.error("Base URL required", {
				description: `${selectedProvider.name} requires a custom base URL to be configured.`,
			});
			return;
		}
		if (selectedProvider.id === "AZURE_AI_FOUNDRY" && !deploymentName) {
			toast.error("Deployment name required", {
				description: `${selectedProvider.name} needs the deployment name to test the connection.`,
			});
			return;
		}

		// Snapshot which revision of the form this test exercises.
		const revisionUnderTest = formRevisionRef.current;

		setIsTesting(true);
		setTestResult(null);
		setTestedRevision(null);
		try {
			const result = await testConnectionMutation.mutateAsync({
				provider: selectedProvider.id,
				...credentialPayload,
				baseUrl: selectedProvider.requiresBaseUrl
					? customBaseUrl
					: undefined,
				deploymentName: deploymentNamePayload || undefined,
			});

			// The user may have edited a field while the request was in flight;
			// a result for superseded input says nothing about what is on screen
			// now, so drop it rather than show a stale green check.
			if (formRevisionRef.current !== revisionUnderTest) {
				return;
			}

			if (discovering) {
				const tags = [
					...new Set(
						(result.models ?? []).filter(
							(tag: string) =>
								tag.trim() && !/embed|rerank/i.test(tag),
						),
					),
				];
				setModelTags(tags);
				if (!result.success || !tags.length) {
					setTestResult({
						success: false,
						message: result.success
							? "No chat models were listed. Check the server or enter a model tag."
							: result.message,
					});
				}
				return;
			}
			setTestResult(result);
			setTestedRevision(result.success ? revisionUnderTest : null);
			if (result.success) {
				toast.success("Connection successful", {
					description: `${result.message}${result.latencyMs ? ` (${result.latencyMs}ms)` : ""}`,
				});
			} else {
				toast.error("Connection failed", {
					description: result.message,
				});
			}
		} catch (error) {
			toast.error("Connection test failed", {
				description:
					error instanceof Error ? error.message : "Unknown error",
			});
		} finally {
			setIsTesting(false);
		}
	};

	const embeddingsOnlyPayload =
		selectedProvider && isEmbeddingCapableProvider(selectedProvider.id)
			? embeddingsOnly
				? { purpose: "EMBEDDINGS_ONLY" as const, isDefault: false }
				: {
						purpose: "ALL" as const,
						isDefault: !configStatus?.isConfigured,
					}
			: { isDefault: !configStatus?.isConfigured };

	const handleSaveProvider = () => {
		// Belt-and-braces alongside the disabled Save button: never persist a
		// credential that the passing test did not actually exercise.
		if (
			!selectedProvider ||
			!credentialsComplete ||
			discovering ||
			!testPassedForCurrentInput ||
			!isOrgContext
		) {
			return;
		}

		const payload = {
			provider: selectedProvider.id,
			...credentialPayload,
			baseUrl: selectedProvider.requiresBaseUrl
				? customBaseUrl
				: undefined,
			deploymentName: deploymentNamePayload,
			...embeddingsOnlyPayload,
		};
		const revision = formRevisionRef.current;
		const save = () => {
			if (formRevisionRef.current === revision) {
				// The mutation's onError reports save failures.
				void saveProviderMutation.mutateAsync(payload).catch(() => {});
			}
		};
		// These provider-only actions keep the saved embedding choice. Changing
		// provider changes its qualified identity even for the same canonical model.
		const currentEmbeddingIdentity =
			configStatus?.organizationEmbedding?.identity;
		// Upsert makes an unrestricted key default when no usable default exists,
		// even if isConfigured counts another enabled row. A platform identity is
		// redacted, so replacing it requires the impact check rather than guessing.
		if (
			(embeddingsOnly ||
				configStatus?.organizationEmbedding?.source === "platform") &&
			!currentEmbeddingIdentity?.startsWith(`${selectedProvider.id}:`)
		) {
			void embeddingChange.requestChange(save);
		} else {
			save();
		}
	};

	const handleConfigureProvider = (provider: ProviderWithIcon) => {
		if (readOnly || embeddingChange.isChecking || embeddingChange.open) {
			return;
		}
		setSelectedProvider(provider);
		resetCredentialFields();
		setEmbeddingsOnly(isProviderEmbeddingsOnly(provider.id, configStatus));

		// Reconfiguring an existing provider: restore the saved auth mode and
		// prefill the non-secret fields, so a service-principal config doesn't
		// silently reopen in API-key mode and get overwritten with a PAT. The
		// secret is never returned by the API and stays blank — the user must
		// re-enter it, matching how the API key field already behaves.
		if (!isProviderConfigured(provider.id)) {
			return;
		}

		// `resetCredentialFields` above bumped the generation, so read it AFTER
		// the reset — this request owns the dialog until something else resets.
		const requestId = prefillRequestRef.current;
		void (async () => {
			try {
				const saved = await orpcClient.aiConfig.providers.getConfig({
					provider: provider.id as never,
					organizationId: organizationId ?? undefined,
				});

				// Drop a superseded response: the dialog may have closed,
				// switched provider, or the user may already be typing. Applying
				// it here would silently overwrite their input.
				if (prefillRequestRef.current !== requestId) {
					return;
				}

				if (saved.baseUrl) {
					setCustomBaseUrl(saved.baseUrl);
				}
				if (saved.deploymentName) {
					setDeploymentName(saved.deploymentName);
				}
				if (saved.hasFederation) {
					setAuthMode("federated");
				}
				if (saved.hasServicePrincipal) {
					setAuthMode("servicePrincipal");
					setClientId(saved.clientId ?? "");
				}
			} catch {
				// Prefill is a convenience — fall back to the blank form rather
				// than blocking reconfiguration on a failed lookup.
			}
		})();
	};

	const isProviderConfigured = (providerId: string) => {
		return (
			configStatus?.configuredProviders.some(
				(p) => p.provider === providerId,
			) ?? false
		);
	};

	const isProviderDefault = (providerId: string) => {
		return (
			configStatus?.configuredProviders.some(
				(p) => p.provider === providerId && p.isDefault,
			) ?? false
		);
	};

	// Stored designation gates edits; resolution only describes current routing.
	const isStoredDocumentsProvider = (providerId: string) =>
		configStatus?.configuredProviders.some(
			(p) => p.provider === providerId && p.isEmbeddingProvider,
		) ?? false;
	const isResolvedEmbeddingProvider = (providerId: string) =>
		configStatus?.organizationEmbedding?.provider === providerId;

	const handleSetDefault = (providerId: string) => {
		if (
			!readOnly &&
			!embeddingChange.isChecking &&
			!embeddingChange.open &&
			canSetDefault(providerId)
		) {
			setDefaultSwitchTarget(providerId);
		}
	};

	const handleSetEmbedding = async (
		providerId: string,
		invoker: HTMLElement,
	) => {
		if (readOnly || embeddingChange.isChecking || embeddingChange.open) {
			return;
		}

		// These provider-only actions keep the saved embedding choice. Changing
		// provider changes its qualified identity even for the same canonical model.
		const currentEmbeddingIdentity =
			configStatus?.organizationEmbedding?.identity;
		if (!currentEmbeddingIdentity?.startsWith(`${providerId}:`)) {
			void embeddingChange.requestChange(() => {
				void confirmSetEmbedding(providerId);
			}, invoker);
			return;
		}
		await confirmSetEmbedding(providerId);
	};

	const confirmSetEmbedding = async (providerId: string) => {
		try {
			await setEmbeddingMutation.mutateAsync(providerId);
		} catch (error) {
			toast.error("Failed to set embedding provider", {
				description:
					error instanceof Error ? error.message : "Unknown error",
			});
		}
	};

	const endpoint = configStatus?.configuredProviders.find(
		(p) => p.provider === "CUSTOM",
	);
	if (!isOrgContext) {
		return (
			<div className="flex items-center justify-center py-8">
				<LoaderIcon className="size-5 animate-spin text-muted-foreground" />
			</div>
		);
	}

	const startOllama =
		readOnly ||
		isLoadingStatus ||
		!configStatus ||
		embeddingChange.isChecking ||
		embeddingChange.open
			? undefined
			: () => {
					resetCredentialFields();
					setSelectedProvider(getCustomRemoteProvider());
					setEmbeddingsOnly(
						isProviderEmbeddingsOnly("CUSTOM", configStatus),
					);
					setOllama(true);
					setCustomBaseUrl("http://127.0.0.1:11434/v1");
				};
	const directory = (
		<div className="space-y-6">
			{readOnly && (
				<p className="text-sm text-muted-foreground">
					Only administrators can change shared providers. Use
					Personal to connect your own.
				</p>
			)}
			{/* Status Overview */}
			{isLoadingStatus ? (
				<div className="flex items-center justify-center py-4">
					<LoaderIcon className="size-5 animate-spin text-muted-foreground" />
				</div>
			) : configStatus?.isConfigured ? (
				<div className="space-y-1 text-sm">
					<p className="flex items-center gap-2">
						<CheckCircleIcon
							aria-hidden
							className="size-4 shrink-0 text-success"
						/>
						{endpoint?.isDefault ? (
							<>
								Default for text ·{" "}
								{endpoint.displayName ||
									"OpenAI-compatible endpoint"}
							</>
						) : (
							configStatus.message || "AI Providers Configured"
						)}
					</p>
					{!configStatus.localModels?.embedding && (
						<p className="text-muted-foreground">
							<span>Document Search:</span>{" "}
							{configStatus.organizationEmbedding?.source ===
							"platform"
								? tModels("embeddingsPlatform")
								: !configStatus.organizationEmbedding
									? tModels("embeddingsResolutionUnavailable")
									: configStatus.organizationEmbedding
												?.provider
										? [
												getConfiguredProviderLabel(
													configStatus
														.organizationEmbedding
														?.provider,
													configStatus.configuredProviders.find(
														(p) =>
															p.provider ===
															configStatus
																.organizationEmbedding
																?.provider,
													)?.displayName,
												),
												configStatus
													.organizationEmbedding
													?.model?.subProvider,
												configStatus
													.organizationEmbedding
													?.model?.displayName,
											]
												.filter(Boolean)
												.join(" · ")
										: "No provider selected"}
						</p>
					)}
				</div>
			) : (
				<p className="flex items-center gap-2 text-[13px] text-muted-foreground">
					<AlertCircleIcon className="size-4 shrink-0 text-highlight" />
					{readOnly
						? "No shared provider yet. Ask an administrator to configure one."
						: "Choose a provider to enable AI drafting and agents."}
				</p>
			)}

			{organizationId && (
				<OllamaServers
					organizationId={organizationId}
					onSetup={startOllama}
				/>
			)}
			{configStatus?.localModels && (
				<LocalModelsNotice models={configStatus.localModels} />
			)}

			{!configStatus?.isConfigured &&
				!configStatus?.localModels?.embedding &&
				configStatus?.organizationEmbedding?.source === "platform" && (
					<p className="text-sm text-muted-foreground">
						Document Search: {tModels("embeddingsPlatform")}
					</p>
				)}

			{configStatus?.isConfigured &&
				configStatus?.organizationEmbedding?.source === null &&
				!configStatus.localModels?.embedding &&
				!readOnly && (
					<p className="text-sm text-muted-foreground">
						Choose <strong>Use for Documents</strong> on a connected
						provider to enable document search.
					</p>
				)}
			<ProviderCatalog
				saved={configStatus?.configuredProviders}
				onSwitch={handleSetDefault}
				canSwitch={(id) => !readOnly && canSetDefault(id)}
				switchPending={defaultSwitchTarget !== null}
				renderProvider={(provider) => {
					const isConfigured = isProviderConfigured(provider.id);
					const isDefault = isProviderDefault(provider.id);
					const resolvesEmbeddings = isResolvedEmbeddingProvider(
						provider.id,
					);
					const isDocumentsProvider = isStoredDocumentsProvider(
						provider.id,
					);
					const isEmbeddingsOnly = isProviderEmbeddingsOnly(
						provider.id,
						configStatus,
					);
					const description =
						provider.id === "CUSTOM" && endpoint
							? endpoint.hasFixedModel
								? readOnly
									? "One model handles all text tasks on this endpoint."
									: "One model handles all text tasks on this endpoint. Choose Reconfigure to view or change its ID."
								: "This server receives the model IDs you select in Fabric. Its installed models aren’t detected automatically."
							: provider.description;
					const Icon = provider.icon;

					return (
						<ProviderRow key={provider.id} name={provider.name}>
							<div className="flex min-w-0 flex-[1_1_18rem] items-start gap-3">
								<SiteFavicon
									url={aiProviderSiteUrl(
										provider.id,
										provider.docsUrl,
									)}
									name={provider.name}
									size={28}
									fallback={<Icon className="size-4" />}
								/>
								<div className="min-w-0 flex-1">
									<div className="flex min-w-0 flex-wrap items-center gap-1.5">
										<h4
											className="truncate font-medium text-sm"
											title={provider.name}
										>
											{provider.name}
										</h4>
										{isDefault && (
											<Badge
												variant="success"
												className="shrink-0 text-xs"
											>
												<StarIcon className="mr-1 size-3" />
												Default
											</Badge>
										)}
										{isConfigured && (
											<Badge
												variant="outline"
												className="shrink-0 border-success/40 text-xs text-success"
											>
												<CheckCircleIcon className="mr-1 size-3" />
												Active
											</Badge>
										)}
										{resolvesEmbeddings && (
											<EmbeddingsBadge
												onlyForDocuments={!isDefault}
												embeddingsOnly={
													isEmbeddingsOnly
												}
											/>
										)}
									</div>
									<p
										className="mt-0.5 max-w-prose text-muted-foreground text-xs leading-5"
										title={description}
									>
										{description}
										{provider.id === "CUSTOM" && (
											<>
												{" "}
												<a
													className="text-portal-focus underline underline-offset-2"
													href="/docs/features/ai-providers#openai-compatible-endpoint"
													target="_blank"
													rel="noopener noreferrer"
													aria-label="OpenAI-compatible endpoint documentation"
												>
													Setup guide
												</a>
											</>
										)}
									</p>
								</div>
							</div>

							{provider.category === "direct" && (
								<AnthropicCapabilityNotice
									providerId={provider.id}
								/>
							)}
							<div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-1.5">
								{!readOnly && (
									<Button
										variant="outline"
										size="sm"
										onClick={() =>
											handleConfigureProvider(provider)
										}
									>
										{isConfigured
											? "Reconfigure"
											: "Configure"}
									</Button>
								)}
								{provider.category === "gateway" &&
									isConfigured &&
									!readOnly && (
										<Button
											variant="secondary"
											size="sm"
											type="button"
											autoLoading={false}
											onClick={() =>
												handleOpenEnabledProviders(
													provider.id,
												)
											}
										>
											Providers
										</Button>
									)}
								{isConfigured && (
									<Tooltip>
										<TooltipTrigger asChild>
											<Button
												variant="outline"
												size="sm"
												type="button"
												autoLoading={false}
												onClick={() =>
													handleTestSavedConnection(
														provider.id,
													)
												}
												disabled={
													testingProviderId ===
													provider.id
												}
											>
												{testingProviderId ===
												provider.id ? (
													<LoaderIcon className="mr-1 size-3 animate-spin" />
												) : (
													<PlayIcon className="mr-1 size-3" />
												)}
												Test
											</Button>
										</TooltipTrigger>
										<TooltipContent side="bottom">
											<p>
												Verify the connection is working
											</p>
										</TooltipContent>
									</Tooltip>
								)}
								{isConfigured &&
									!isDefault &&
									canSetDefault(provider.id) &&
									!isEmbeddingsOnly &&
									!readOnly && (
										<Button
											variant="outline"
											size="sm"
											onClick={() =>
												handleSetDefault(provider.id)
											}
											disabled={
												defaultSwitchTarget !== null
											}
										>
											<StarIcon className="mr-1 size-3" />
											Set Default
										</Button>
									)}
								{isConfigured &&
									!isDocumentsProvider &&
									!readOnly &&
									canProviderSupportEmbeddings(
										provider.id,
										configStatus,
									) && (
										<Tooltip>
											<TooltipTrigger asChild>
												<Button
													variant="outline"
													size="sm"
													onClick={(event) =>
														handleSetEmbedding(
															provider.id,
															event.currentTarget,
														)
													}
													disabled={
														setEmbeddingMutation.isPending ||
														embeddingChange.isChecking
													}
												>
													<DatabaseIcon className="mr-1 size-3" />
													Use for Documents
												</Button>
											</TooltipTrigger>
											<TooltipContent
												side="bottom"
												className="max-w-xs"
											>
												<p>
													Use this provider to index
													and search your documents.
													Documents are converted to
													vectors for semantic search.
												</p>
											</TooltipContent>
										</Tooltip>
									)}
								{isConfigured &&
									isDocumentsProvider &&
									!readOnly && (
										<EmbeddingsOnlyToggle
											provider={provider.id}
											organizationId={
												organizationId ?? undefined
											}
											checked={isEmbeddingsOnly}
										/>
									)}
							</div>
						</ProviderRow>
					);
				}}
			/>
		</div>
	);

	return (
		<>
			{defaultSwitchTarget && !readOnly && (
				<DefaultApiProviderSwitchDialog
					key={defaultSwitchTarget}
					organizationId={organizationId}
					currentProvider={configStatus?.defaultProvider ?? null}
					configuredProviders={
						configStatus?.configuredProviders ?? []
					}
					open
					initialProvider={defaultSwitchTarget}
					onOpenChange={(value) => {
						if (!value) {
							setDefaultSwitchTarget(null);
						}
					}}
				/>
			)}
			{quickSetup && !readOnly ? (
				<div className="grid gap-2 sm:grid-cols-2">
					{[
						...getDirectProviders().filter(
							(p) =>
								p.id === "ANTHROPIC_DIRECT" ||
								p.id === "OPENAI_DIRECT",
						),
						getCustomRemoteProvider(),
					].map((provider) => (
						<Button
							key={provider.id}
							variant="outline"
							disabled={
								!configStatus ||
								isProviderConfigured(provider.id)
							}
							onClick={(event) => {
								setupTrigger.current = event.currentTarget;
								handleConfigureProvider(provider);
							}}
						>
							<provider.icon className="size-4" aria-hidden />
							{provider.id === "CUSTOM"
								? "OpenAI compatible"
								: provider.name}
						</Button>
					))}
					<Button
						variant="outline"
						disabled={!startOllama || !!endpoint}
						onClick={(event) => {
							setupTrigger.current = event.currentTarget;
							startOllama?.();
						}}
					>
						Ollama
					</Button>
				</div>
			) : (
				directory
			)}
			{/* Configuration Dialog */}
			<Dialog
				open={!!selectedProvider && !readOnly && !embeddingChange.open}
				onOpenChange={(open) => {
					if (!open) {
						setSelectedProvider(null);
						resetCredentialFields();
					}
				}}
			>
				<DialogContent
					className="max-w-md"
					onCloseAutoFocus={(event) => {
						if (
							quickSetup &&
							setupTrigger.current?.isConnected &&
							!setupTrigger.current.disabled
						) {
							event.preventDefault();
							setupTrigger.current.focus();
						}
					}}
				>
					<DialogHeader>
						<DialogTitle>
							{localOllama
								? "Set up Ollama"
								: `Configure ${selectedProvider?.name}`}
						</DialogTitle>
						<DialogDescription>
							{localOllama
								? "Find a chat model, then test it before saving."
								: selectedProvider?.description}
						</DialogDescription>
					</DialogHeader>

					<div className="space-y-4">
						{/* Authentication mode — only for providers that support
						    an OAuth M2M service principal (Databricks). Others
						    keep the single API-key field unchanged. */}
						{(selectedProvider?.supportsServicePrincipal ||
							canUseFederation) && (
							<div className="space-y-2">
								<Label className="text-[11px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
									Authentication
								</Label>
								<RadioGroup
									value={authMode}
									onValueChange={(value) => {
										supersedePrefill();
										setAuthMode(
											value as AuthMode | "federated",
										);
										// Clear the other mode's fields so a
										// half-filled credential can't be sent.
										setApiKey("");
										setClientId("");
										setClientSecret("");
										setTestResult(null);
									}}
									className="grid gap-2"
								>
									<div
										className={`flex items-start gap-3 rounded-lg border p-3 transition-colors ${
											authMode === "apiKey"
												? "border-primary bg-primary/5"
												: "border-border hover:bg-muted/50"
										}`}
									>
										<RadioGroupItem
											value="apiKey"
											id="org-auth-mode-api-key"
											className="mt-0.5"
										/>
										<Label
											htmlFor="org-auth-mode-api-key"
											className="flex-1 cursor-pointer"
										>
											<div className="font-medium">
												{canUseFederation
													? "API key"
													: "Personal access token"}
											</div>
											<div className="text-muted-foreground text-xs">
												{canUseFederation
													? "An Anthropic API key."
													: "A long-lived workspace token."}
											</div>
										</Label>
									</div>
									{selectedProvider?.supportsServicePrincipal && (
										<div
											className={`flex items-start gap-3 rounded-lg border p-3 transition-colors ${
												authMode === "servicePrincipal"
													? "border-primary bg-primary/5"
													: "border-border hover:bg-muted/50"
											}`}
										>
											<RadioGroupItem
												value="servicePrincipal"
												id="org-auth-mode-service-principal"
												className="mt-0.5"
											/>
											<Label
												htmlFor="org-auth-mode-service-principal"
												className="flex-1 cursor-pointer"
											>
												<div className="font-medium">
													Service principal
												</div>
												<div className="text-muted-foreground text-xs">
													OAuth client credentials.
													Tokens are minted on demand
													and rotate automatically.
												</div>
											</Label>
										</div>
									)}
									{canUseFederation && (
										<div className="flex items-start gap-3 rounded-lg border p-3">
											<RadioGroupItem
												value="federated"
												id="org-auth-mode-federated"
											/>
											<Label htmlFor="org-auth-mode-federated">
												Workload identity federation
											</Label>
										</div>
									)}
								</RadioGroup>
							</div>
						)}

						{selectedProvider?.id === "CUSTOM" && (
							<div className="space-y-2">
								<Label
									className="flex items-center gap-2"
									htmlFor="ollama-server"
								>
									<Checkbox
										id="ollama-server"
										checked={ollama}
										onCheckedChange={(value) => {
											supersedePrefill();
											setOllama(value === true);
											setApiKey("");
											setShowApiKey(false);
											setModelTags([]);
											setDeploymentName("");
											setCustomBaseUrl(
												value === true
													? "http://127.0.0.1:11434/v1"
													: "",
											);
										}}
									/>
									Use Ollama without an API key
								</Label>
								{localOllama && (
									<p className="text-xs text-muted-foreground">
										{endpoint
											? "Saving replaces the organization’s current OpenAI-compatible endpoint. To change just one chat, choose a model in Stella."
											: "Use a server that Fabric and its workers can reach. The first shared provider becomes the default."}
									</p>
								)}
							</div>
						)}
						{/* API Key Input */}
						{!localOllama &&
							!usingServicePrincipal &&
							!usingFederation && (
								<div className="space-y-2">
									<Label htmlFor="apiKey">API Key</Label>
									<div className="relative">
										<Input
											id="apiKey"
											autoComplete="new-password"
											data-1p-ignore
											data-lpignore="true"
											type={
												showApiKey ? "text" : "password"
											}
											value={apiKey}
											onChange={(e) =>
												handleApiKeyChange(
													e.target.value,
												)
											}
											placeholder={
												selectedProvider?.keyPlaceholder ||
												"Enter API key"
											}
											className="pr-10"
										/>
										<button
											type="button"
											onClick={() =>
												setShowApiKey(!showApiKey)
											}
											aria-label={
												showApiKey
													? "Hide API key"
													: "Show API key"
											}
											className="absolute top-1/2 right-3 -translate-y-1/2 text-muted-foreground hover:text-foreground"
										>
											{showApiKey ? (
												<EyeOffIcon className="size-4" />
											) : (
												<EyeIcon className="size-4" />
											)}
										</button>
									</div>
									{selectedProvider?.docsUrl && (
										<p className="text-muted-foreground text-xs">
											Get your API key from{" "}
											<a
												href={selectedProvider.docsUrl}
												target="_blank"
												rel="noopener noreferrer"
												className="text-primary hover:underline"
											>
												{selectedProvider.name}{" "}
												dashboard
											</a>
										</p>
									)}
								</div>
							)}

						{/* Service Principal Inputs */}
						{usingServicePrincipal && (
							<>
								<div className="space-y-2">
									<Label htmlFor="clientId">
										Service Principal Client ID
									</Label>
									<Input
										id="clientId"
										type="text"
										value={clientId}
										onChange={(e) =>
											handleClientIdChange(e.target.value)
										}
										placeholder={
											selectedProvider?.clientIdPlaceholder ||
											"Enter client ID"
										}
									/>
									<p className="text-muted-foreground text-xs">
										The service principal's application ID.
									</p>
								</div>
								<div className="space-y-2">
									<Label htmlFor="clientSecret">
										Service Principal Client Secret
									</Label>
									<div className="relative">
										<Input
											id="clientSecret"
											type={
												showClientSecret
													? "text"
													: "password"
											}
											value={clientSecret}
											onChange={(e) =>
												handleClientSecretChange(
													e.target.value,
												)
											}
											placeholder={
												selectedProvider?.clientSecretPlaceholder ||
												"Enter client secret"
											}
											className="pr-10"
										/>
										<button
											type="button"
											onClick={() =>
												setShowClientSecret(
													!showClientSecret,
												)
											}
											aria-label={
												showClientSecret
													? "Hide client secret"
													: "Show client secret"
											}
											className="absolute top-1/2 right-3 -translate-y-1/2 text-muted-foreground hover:text-foreground"
										>
											{showClientSecret ? (
												<EyeOffIcon className="size-4" />
											) : (
												<EyeIcon className="size-4" />
											)}
										</button>
									</div>
									<p className="text-muted-foreground text-xs">
										Stored encrypted and never shown again
										after saving.
									</p>
								</div>
							</>
						)}

						{/* Base URL Input (for providers that require custom base URL) */}
						{selectedProvider?.requiresBaseUrl && (
							<div className="space-y-2">
								<Label htmlFor="baseUrl">
									{selectedProvider.baseUrlLabel ??
										"Gateway URL"}
								</Label>
								<Input
									id="baseUrl"
									type="text"
									value={customBaseUrl}
									onChange={(e) =>
										handleBaseUrlChange(e.target.value)
									}
									placeholder={
										selectedProvider.baseUrlPlaceholder ||
										"Enter gateway URL"
									}
								/>
								{localOllama ? (
									<p className="text-muted-foreground text-xs">
										Use the OpenAI-compatible address ending
										in /v1. Loopback refers to the machine
										running Fabric.
									</p>
								) : (
									selectedProvider.baseUrlHelp && (
										<p className="text-muted-foreground text-xs">
											{selectedProvider.baseUrlHelp}
										</p>
									)
								)}
							</div>
						)}

						{/* Deployment Name Input (for Azure AI Foundry) */}
						{selectedProvider?.id === "AZURE_AI_FOUNDRY" && (
							<div className="space-y-2">
								<Label htmlFor="deploymentName">
									Deployment Name{" "}
									<span className="text-destructive">*</span>
								</Label>
								<Input
									id="deploymentName"
									type="text"
									value={deploymentName}
									onChange={(e) =>
										handleDeploymentNameChange(
											e.target.value,
										)
									}
									placeholder="e.g., gpt-4o, my-gpt4-deployment"
									required
								/>
								<p className="text-muted-foreground text-xs">
									<strong>Required.</strong> The name of your
									Azure OpenAI deployment. This is the name
									you gave when deploying a model in Azure AI
									Foundry (e.g., "gpt-4o" or
									"my-custom-deployment").
								</p>
							</div>
						)}

						{/* Default Model / Deployment ID Input (Optional for CUSTOM) */}
						{selectedProvider?.id === "CUSTOM" && !localOllama && (
							<div className="space-y-2">
								<Label htmlFor="deploymentName">
									Fixed model ID (optional)
								</Label>
								<Input
									id="deploymentName"
									type="text"
									value={deploymentName}
									onChange={(e) =>
										handleDeploymentNameChange(
											e.target.value,
										)
									}
									placeholder="e.g., gpt-4o, llama3.3, qwen2.5-coder"
								/>
								<p className="text-muted-foreground text-xs">
									Enter the model ID your server accepts.
									Leave blank only if it supports Fabric’s
									catalog IDs. Testing a model sends a short
									sample message.
								</p>
							</div>
						)}

						{localOllama && (
							<div className="space-y-2">
								<Label htmlFor="ollama-tag">Chat model</Label>
								{modelTags.length > 0 ? (
									<select
										id="ollama-tag"
										className="block w-full rounded-md border bg-background px-3 py-2 text-sm"
										value={deploymentName}
										onChange={(e) =>
											handleDeploymentNameChange(
												e.target.value,
											)
										}
									>
										<option value="">Choose a model</option>
										{modelTags.map((tag) => (
											<option key={tag} value={tag}>
												{tag}
											</option>
										))}
									</select>
								) : (
									<Input
										id="ollama-tag"
										value={deploymentName}
										onChange={(e) =>
											handleDeploymentNameChange(
												e.target.value,
											)
										}
										placeholder="Find models or enter an installed tag"
									/>
								)}
								<p className="text-xs text-muted-foreground">
									{discovering
										? modelTags.length
											? "Choose an installed model to test it."
											: "Find models to see what this server offers."
										: "Test sends a short sample message. Saving pins text tasks to this model."}
								</p>
							</div>
						)}
						{/* Test Result */}
						{testResult && (
							<div
								className={`rounded-lg border p-3 ${
									testResult.success
										? "border-success/20 bg-success/5"
										: "border-destructive/20 bg-destructive/5"
								}`}
							>
								<div className="flex items-center gap-2">
									{testResult.success ? (
										<CheckCircleIcon className="size-4 text-success" />
									) : (
										<AlertCircleIcon className="size-4 text-destructive" />
									)}
									<span
										className={`text-sm ${
											testResult.success
												? "text-foreground"
												: "text-foreground"
										}`}
									>
										{testResult.message}
									</span>
								</div>
								{testResult.latencyMs && (
									<p className="mt-1 text-muted-foreground text-xs">
										Latency: {testResult.latencyMs}ms
									</p>
								)}
							</div>
						)}

						{selectedProvider &&
							isEmbeddingCapableProvider(selectedProvider.id) && (
								<EmbeddingsOnlyOption
									checked={embeddingsOnly}
									onCheckedChange={setEmbeddingsOnly}
									takenBy={embeddingsOnlyTakenBy(
										configStatus,
										selectedProvider.id,
									)}
								/>
							)}

						{/* Test Connection Button */}
						<Button
							variant="outline"
							className="w-full"
							type="button"
							autoLoading={false}
							onClick={handleTestConnection}
							disabled={
								!credentialsComplete ||
								isTesting ||
								(localOllama && !customBaseUrl.trim())
							}
						>
							{isTesting ? (
								<>
									<LoaderIcon className="mr-2 size-4 animate-spin" />
									Testing Connection...
								</>
							) : discovering ? (
								"Find models"
							) : localOllama ? (
								"Test model"
							) : (
								"Test Connection"
							)}
						</Button>
					</div>

					<DialogFooter>
						<Button
							variant="outline"
							type="button"
							autoLoading={false}
							onClick={() => {
								setSelectedProvider(null);
								resetCredentialFields();
							}}
							disabled={saveProviderMutation.isPending}
						>
							Cancel
						</Button>
						<Button
							id={saveProviderButtonId}
							type="button"
							autoLoading={false}
							onClick={handleSaveProvider}
							disabled={
								!credentialsComplete ||
								// Not merely "a test passed" — it must have passed
								// for the values currently in the form.
								discovering ||
								!testPassedForCurrentInput ||
								saveProviderMutation.isPending ||
								embeddingChange.isChecking ||
								(selectedProvider?.requiresBaseUrl &&
									!customBaseUrl) ||
								// Azure AI Foundry requires deployment name
								(selectedProvider?.id === "AZURE_AI_FOUNDRY" &&
									!deploymentName)
							}
						>
							{saveProviderMutation.isPending ? (
								<>
									<LoaderIcon className="mr-2 size-4 animate-spin" />
									Saving...
								</>
							) : (
								"Save Configuration"
							)}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			{/* Enabled Providers Dialog */}
			<Dialog
				open={enabledProvidersDialogOpen && !readOnly}
				onOpenChange={(open) => {
					if (!open) {
						setEnabledProvidersDialogOpen(false);
						setSelectedGatewayForProviders(null);
						setEnabledProviders([]);
					}
				}}
			>
				<DialogContent className="max-w-md">
					<DialogHeader>
						<DialogTitle>Configure Enabled Providers</DialogTitle>
						<DialogDescription>
							Select which AI providers you have configured in
							your gateway. Only models from enabled providers
							will be shown in the model selector.
						</DialogDescription>
					</DialogHeader>

					<div className="space-y-4 max-h-[400px] overflow-y-auto">
						{GATEWAY_SUB_PROVIDERS.map((provider) => (
							// biome-ignore lint/a11y/noStaticElementInteractions: contains nested Checkbox; cannot use <button>
							// biome-ignore lint/a11y/useKeyWithClickEvents: contains nested Checkbox; cannot use <button>
							<div
								key={provider.id}
								className="flex items-start space-x-3 p-3 rounded-lg border hover:bg-muted/50 transition-colors cursor-pointer"
								onClick={() => toggleProvider(provider.id)}
							>
								<Checkbox
									id={`provider-${provider.id}`}
									checked={enabledProviders.includes(
										provider.id,
									)}
									onClick={(e) => e.stopPropagation()}
									onCheckedChange={() =>
										toggleProvider(provider.id)
									}
								/>
								<div className="flex-1">
									<Label
										htmlFor={`provider-${provider.id}`}
										className="font-medium cursor-pointer"
									>
										{provider.name}
									</Label>
									<p className="text-muted-foreground text-xs mt-0.5">
										{provider.description}
									</p>
								</div>
							</div>
						))}
					</div>

					{enabledProviders.length === 0 && (
						<div className="rounded-md border border-highlight/20 bg-highlight/5 p-3">
							<p className="text-highlight text-sm">
								Select at least one provider to see models in
								the model selector.
							</p>
						</div>
					)}

					<DialogFooter>
						<Button
							variant="outline"
							type="button"
							autoLoading={false}
							onClick={() => {
								setEnabledProvidersDialogOpen(false);
								setSelectedGatewayForProviders(null);
								setEnabledProviders([]);
							}}
						>
							Cancel
						</Button>
						<Button
							type="button"
							autoLoading={false}
							onClick={handleSaveEnabledProviders}
							disabled={updateEnabledMutation.isPending}
						>
							{updateEnabledMutation.isPending ? (
								<>
									<LoaderIcon className="mr-2 size-4 animate-spin" />
									Saving...
								</>
							) : (
								"Save Changes"
							)}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			{embeddingChange.dialog}
		</>
	);
}
