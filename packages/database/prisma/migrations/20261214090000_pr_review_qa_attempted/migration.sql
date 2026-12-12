-- When the automatic pull-request review last TRIED the QA lens on a head
-- commit, whether it analysed or came back unavailable (no AI provider, a model
-- error). A redelivery for the same commit (a vote, a title edit) then knows the
-- lens was already tried and does not bill it again; the next commit is a new
-- row and tries again. Nullable, no default: every existing row reads as "never
-- tried", which is how they behave today.
--
-- Generated with `prisma migrate diff` between the previous and the new schema
-- (no database), so only this change is in it.
--
-- Tenancy: same table as qaAnalysedAt, already covered by its user_owned
-- policy; nothing to register.

-- AlterTable
ALTER TABLE "pull_request_review" ADD COLUMN     "qaAttemptedAt" TIMESTAMP(3);
