-- Parlume operating modes: what Parlume does in a meeting, fixed when it
-- joins. NOTES keeps notes only; LISTEN also answers requests in text; VOICE
-- also speaks. The server refuses whatever a session's mode leaves out.
--
-- `parlume_meeting_session."mode"`: the session's mode, chosen with the
-- invitation or taken from its series.
--
-- `project_linked_meeting."parlumeAutoJoinMode"`: the mode each automatic
-- join of the series uses.
--
-- Existing rows: VOICE, which is what every session and series did before
-- modes, so nothing changes for them. Each column is added with that default
-- and then defaults to NOTES, the cheapest, for new invitations and series.
--
-- Rolling deploy: the previous app version writes no mode, so a session it
-- creates during the deploy takes NOTES and answers nothing until it ends.
-- A start is a short window and Parlume can be invited again.
--
-- Hand-written rather than generated: `prisma migrate dev` carries unrelated
-- drift between the migration history and schema.prisma, which must not ride
-- along with this change.
--
-- Tenancy: unchanged. The columns are on `parlume_meeting_session` and
-- `project_linked_meeting`, which keep their policies
-- (scripts/apply-rls-direct.ts).

-- CreateEnum
CREATE TYPE "parlume_operating_mode" AS ENUM ('NOTES', 'LISTEN', 'VOICE');

-- AlterTable
ALTER TABLE "parlume_meeting_session"
  ADD COLUMN "mode" "parlume_operating_mode" NOT NULL DEFAULT 'VOICE';

ALTER TABLE "parlume_meeting_session"
  ALTER COLUMN "mode" SET DEFAULT 'NOTES';

-- AlterTable
ALTER TABLE "project_linked_meeting"
  ADD COLUMN "parlumeAutoJoinMode" "parlume_operating_mode" NOT NULL DEFAULT 'VOICE';

ALTER TABLE "project_linked_meeting"
  ALTER COLUMN "parlumeAutoJoinMode" SET DEFAULT 'NOTES';
