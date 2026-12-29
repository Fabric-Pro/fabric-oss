// Some factories return a wider grant than requested and list hand_off_task
// for every user. Keep Fabric's draft-only choice across discovery and calls.
export function isDraftOnlyFactory(config: {
	authType?: string;
	scopes?: string[];
}) {
	return (
		config.authType === "OAUTH2" &&
		!!config.scopes?.some((scope) => scope.startsWith("work_orders:")) &&
		!config.scopes.includes("work_orders:update")
	);
}
