import { ensurePrototypeDesignDocument } from "@repo/database";
import { documentTypeLabel } from "@repo/utils/document-type-catalog";
import { loadPrototypeRunAccess } from "./run-access";

export interface PreparePrototypeDesignDocumentInput {
	runId: string;
	/** The run's workflow id; a retried attempt finds the row it created. */
	workflowId: string;
}

export interface PreparedPrototypeDesignDocument {
	documentId: string;
	projectId: string;
	userId: string;
	organizationId: string;
}

/**
 * The DESIGN_SYSTEM document row a run generates before its page (Fizzy
 * #2611), created or reused after the run's placement is re-checked. Returns
 * null when the run is no longer RUNNING. The tenant comes from the run row,
 * so the child generation acts for the requester in the run's organization.
 */
export async function preparePrototypeDesignDocument(
	input: PreparePrototypeDesignDocumentInput,
): Promise<PreparedPrototypeDesignDocument | null> {
	const access = await loadPrototypeRunAccess(input.runId);
	if (access.status !== "RUNNING") {
		return null;
	}
	const document = await ensurePrototypeDesignDocument({
		runId: access.runId,
		projectId: access.projectId,
		userId: access.userId,
		organizationId: access.organizationId,
		workflowId: input.workflowId,
		title: documentTypeLabel("DESIGN_SYSTEM"),
	});
	return {
		documentId: document.id,
		projectId: access.projectId,
		userId: access.userId,
		organizationId: access.organizationId,
	};
}
