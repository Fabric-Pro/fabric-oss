import { Prisma } from "../client";
import { CONVERSATION_TURN_TERMINAL_STATUSES } from "./conversation-turns";

/**
 * Match the message text kept by the shared detail view after
 * hydrateConversationTurnResults. The first stored assistant message for
 * each terminal turn can be replaced or a reply can be inserted. Execution
 * metadata and superseded alternatives are not part of the shared transcript.
 * Correlates against the already scoped agent_conversation alias c.
 * Length ordering counts UTF-16 units to match the transcript projection.
 */
export function sharedOrchestratorTextMatches(term: string): Prisma.Sql {
	return Prisma.sql`EXISTS (
		WITH messages AS (
			SELECT message.ordinality, message.value->>'role' AS role,
				CASE WHEN jsonb_typeof(message.value#>'{metadata,executionId}') = 'string'
					THEN message.value#>>'{metadata,executionId}' END AS execution_id,
				CASE WHEN jsonb_typeof(message.value->'content') = 'string'
					THEN message.value->>'content' END AS content,
				jsonb_typeof(message.value->'id') = 'string'
					AND jsonb_typeof(message.value->'timestamp') = 'string' AS renderable
			FROM jsonb_array_elements(
				CASE WHEN jsonb_typeof(c.messages) = 'array'
					THEN c.messages ELSE '[]'::jsonb END
			) WITH ORDINALITY AS message(value, ordinality)
		),
		replies AS (
			SELECT stored.ordinality,
				CASE
					WHEN stored.ordinality IS NULL AND saved.value IS NOT NULL
						AND kept.content IS NOT NULL THEN NULL
					WHEN stored.ordinality IS NOT NULL AND stored.renderable IS NOT TRUE THEN NULL
					WHEN COALESCE(turn."responseText", '') = '' AND stored.content <> ''
						THEN stored.content
					ELSE COALESCE(kept.content, turn."responseText")
				END AS content
			FROM conversation_turn AS turn
			LEFT JOIN LATERAL (
				SELECT message.ordinality, message.content,
					message.renderable AND message.content IS NOT NULL AS renderable
				FROM messages AS message
				WHERE message.role = 'assistant' AND message.execution_id = turn."executionId"
				ORDER BY message.ordinality
				LIMIT 1
			) AS stored ON true
			LEFT JOIN LATERAL (
				SELECT execution.value
				FROM jsonb_array_elements(
					CASE WHEN jsonb_typeof(c.metadata->'executions') = 'array'
						THEN c.metadata->'executions' ELSE '[]'::jsonb END
				) WITH ORDINALITY AS execution(value, ordinality)
				WHERE execution.value->'id' = to_jsonb(turn."executionId")
				ORDER BY execution.ordinality
				LIMIT 1
			) AS saved ON true
			LEFT JOIN LATERAL (
				SELECT candidate.content
				FROM (
					SELECT saved.value->'finalResponse' AS value, 0 AS source, 0 AS ordinality
					UNION ALL
					SELECT extra.value, 1, extra.ordinality
					FROM jsonb_array_elements(
						CASE WHEN jsonb_typeof(saved.value->'additionalResponses') = 'array'
							THEN saved.value->'additionalResponses' ELSE '[]'::jsonb END
					) WITH ORDINALITY AS extra(value, ordinality)
					UNION ALL
					SELECT to_jsonb(message.content), 2, message.ordinality
					FROM messages AS message
					WHERE message.role = 'assistant' AND message.execution_id = turn."executionId"
				) AS browser
				CROSS JOIN LATERAL (SELECT browser.value#>>'{}' AS content) AS candidate
				WHERE jsonb_typeof(browser.value) = 'string' AND candidate.content <> ''
					AND starts_with(candidate.content, COALESCE(turn."responseText", ''))
				ORDER BY CASE WHEN COALESCE(turn."responseText", '') <> '' THEN
					char_length(candidate.content) +
					regexp_count(candidate.content COLLATE "C", U&'[\\+010000-\\+10FFFF]')
				END DESC, browser.source, browser.ordinality
				LIMIT 1
			) AS kept ON true
			WHERE turn."conversationId" = c.id
				AND turn."organizationId" = c."organizationId"
				AND turn."userId" = c."userId"
				AND turn."executionId" <> ''
				AND turn."terminalAt" IS NOT NULL
				AND turn.status::text IN (${Prisma.join(CONVERSATION_TURN_TERMINAL_STATUSES)})
		)
		SELECT 1
		FROM messages AS message
		WHERE message.role IN ('user', 'assistant') AND message.renderable
			AND strpos(lower(message.content), lower(${term})) > 0
			AND NOT EXISTS (SELECT 1 FROM replies WHERE replies.ordinality = message.ordinality)
		UNION ALL
		SELECT 1 FROM replies WHERE strpos(lower(replies.content), lower(${term})) > 0
	)`;
}
