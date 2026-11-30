import { createHash } from "node:crypto";

export interface ImplementationScope {
	title: string;
	description: string | null;
	acceptanceCriteria: string | null;
	kind: string;
}

export function implementationScopeHash(scope: ImplementationScope): string {
	return createHash("sha256")
		.update(
			JSON.stringify([
				scope.title,
				scope.description,
				scope.acceptanceCriteria,
				scope.kind,
			]),
		)
		.digest("hex");
}
