/**
 * The orchestrator queue name is shared between the worker and every
 * starter. API-side tests mock `@repo/temporal` and therefore cannot see the
 * real value, so this is where the literal the worker actually polls is
 * pinned.
 *
 * Run with: pnpm --filter @repo/temporal test -- task-queues
 */

import { describe, expect, it } from "vitest";
import {
	CODE_INDEX_REPOSITORY_ACTIVITY_TASK_QUEUE,
	COMPANY_CONTEXT_TASK_QUEUE,
	COMPANY_URL_SOURCE_SCRAPER_ACTIVITY_TASK_QUEUE,
	CONNECTOR_SYNC_ACTIVITY_TASK_QUEUE,
	CONTEXT_QUALITY_TASK_QUEUE,
	CONTEXT_SYNC_ACTIVITY_TASK_QUEUE,
	GLOSSY_EDITION_TASK_QUEUE,
	ORCHESTRATOR_TASK_QUEUE,
	PROPOSAL_EXPORT_TASK_QUEUE,
	TRANSCRIPT_RECORDINGS_ACTIVITY_TASK_QUEUE,
	URL_SOURCE_SCRAPER_ACTIVITY_TASK_QUEUE,
} from "../src/task-queues";

it("names the activity-only code-indexing checkout queue", () => {
	expect(CODE_INDEX_REPOSITORY_ACTIVITY_TASK_QUEUE).toBe(
		"code-indexing-repository",
	);
});

describe("ORCHESTRATOR_TASK_QUEUE", () => {
	it("names the queue the orchestrator worker polls", () => {
		expect(ORCHESTRATOR_TASK_QUEUE).toBe("fabric-orchestrator");
	});
});

describe("CONTEXT_SYNC_ACTIVITY_TASK_QUEUE", () => {
	it("names the general-purpose queue the fabric-worker worker polls", () => {
		// worker.ts creates that worker with the literal "fabric-worker".
		expect(CONTEXT_SYNC_ACTIVITY_TASK_QUEUE).toBe("fabric-worker");
	});
});

describe("GLOSSY_EDITION_TASK_QUEUE", () => {
	it("names the queue the Glossy edition worker polls", () => {
		// worker.ts creates that worker with this constant, and the build
		// procedure starts glossyEditionBuildWorkflow on it; API tests mock
		// @repo/temporal, so the literal is pinned here.
		expect(GLOSSY_EDITION_TASK_QUEUE).toBe("glossy-edition");
	});
});

describe("COMPANY_CONTEXT_TASK_QUEUE", () => {
	it("names the queue the company context worker polls, apart from every project queue", () => {
		// worker.ts creates that worker with this constant, and every company
		// context start goes there (`contextOwnerTaskQueue`); API tests mock
		// @repo/temporal, so the literal is pinned here.
		expect(COMPANY_CONTEXT_TASK_QUEUE).toBe("company-context");
		for (const projectQueue of [
			"project-documents",
			"document-processing",
			"fabric-worker",
		]) {
			expect(COMPANY_CONTEXT_TASK_QUEUE).not.toBe(projectQueue);
		}
	});
});

describe("CONNECTOR_SYNC_ACTIVITY_TASK_QUEUE", () => {
	it("names the activity-only connector sync queue", () => {
		expect(CONNECTOR_SYNC_ACTIVITY_TASK_QUEUE).toBe("connector-sync");
	});
});

describe("URL source scraper activity queues", () => {
	it("keeps the project and company scraper queue names distinct", () => {
		expect(URL_SOURCE_SCRAPER_ACTIVITY_TASK_QUEUE).toBe(
			"url-source-scraper",
		);
		expect(COMPANY_URL_SOURCE_SCRAPER_ACTIVITY_TASK_QUEUE).toBe(
			"company-url-source-scraper",
		);
	});
});

describe("PROPOSAL_EXPORT_TASK_QUEUE", () => {
	it("names the queue the Proposal export worker polls, apart from the generation queues", () => {
		// worker.ts creates that worker with this constant, and the export
		// procedure starts proposalExportWorkflow there; API tests mock
		// @repo/temporal, so the literal is pinned here.
		expect(PROPOSAL_EXPORT_TASK_QUEUE).toBe("proposal-export");
		for (const otherQueue of [
			"project-documents",
			"project-document-generation",
			"glossy-edition",
			"fabric-worker",
		]) {
			expect(PROPOSAL_EXPORT_TASK_QUEUE).not.toBe(otherQueue);
		}
	});
});

describe("CONTEXT_QUALITY_TASK_QUEUE", () => {
	it("isolates long remote-job polling from project foreground work", () => {
		expect(CONTEXT_QUALITY_TASK_QUEUE).toBe("context-quality");
		expect(CONTEXT_QUALITY_TASK_QUEUE).not.toBe("project-operations");
	});
});

describe("TRANSCRIPT_RECORDINGS_ACTIVITY_TASK_QUEUE (Fizzy #3634)", () => {
	it("names the queue meeting recordings are transcribed on, apart from the operations queue", () => {
		expect(TRANSCRIPT_RECORDINGS_ACTIVITY_TASK_QUEUE).toBe(
			"transcript-recordings",
		);
		for (const otherQueue of [
			"project-documents",
			"project-operations",
			"fabric-worker",
		]) {
			expect(TRANSCRIPT_RECORDINGS_ACTIVITY_TASK_QUEUE).not.toBe(
				otherQueue,
			);
		}
	});
});
