// Run before the container's database clients start. Keep URLs out of errors.
function checkUrl(name, options, valid) {
	const value = process.env[name];
	if (!value) {
		console.error(
			`Fabric database: ${name} is not set. Populate it in the database Secret.`,
		);
		process.exit(1);
	}
	// Require a URL that pg-connection-string's parse does not have to re-encode.
	const url =
		URL.canParse(value) && !/\s|%(?![\da-f]{2})/i.test(value)
			? new URL(value)
			: null;
	if (
		!url ||
		!["postgres:", "postgresql:"].includes(url.protocol) ||
		!valid(url.searchParams)
	) {
		console.error(
			`Fabric database TLS: update ${name} in the database Secret to use ${options}.`,
		);
		process.exit(1);
	}
}

checkUrl(
	"DATABASE_URL",
	"an explicit verifying TLS mode, for RDS sslmode=verify-full&sslrootcert=/etc/fabric/rds/global-bundle.pem",
	(params) => {
		const modes = params.getAll("sslmode");
		return (
			modes.length === 1 &&
			["require", "verify-ca", "verify-full"].includes(modes[0]) &&
			!(
				modes[0] === "require" &&
				params.getAll("uselibpqcompat").includes("true")
			)
		);
	},
);

if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
	console.error(
		"Fabric database TLS: unset NODE_TLS_REJECT_UNAUTHORIZED or set it to 1 to enable certificate verification.",
	);
	process.exit(1);
}

if (process.argv[2] === "--migrate") {
	checkUrl(
		"DIRECT_URL",
		"sslmode=require&sslaccept=strict (for RDS also add sslcert=/etc/fabric/rds/global-bundle.pem)",
		(params) => {
			const modes = params.getAll("sslmode");
			const acceptance = params.getAll("sslaccept");
			return (
				modes.length === 1 &&
				modes[0] === "require" &&
				acceptance.length === 1 &&
				acceptance[0] === "strict"
			);
		},
	);
}
