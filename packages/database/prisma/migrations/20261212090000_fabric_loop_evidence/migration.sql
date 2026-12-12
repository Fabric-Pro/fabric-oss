-- A Fabric Loop run's evidence: what its change was shown to do (each
-- acceptance criterion verified, unmet, claimed or pending; the checks that
-- ran; review findings open, fixed after review or advisory; the models that
-- built and checked it), as the Loop server's item read returned it. The
-- server bounds it to 48 KB and redacts credentials; only the run's workflow
-- writes it.
--
-- Hand-written rather than generated, so unrelated drift between the migration
-- history and schema.prisma does not ride along.
--
-- Tenancy: a column of "coding_run", whose existing RLS policies cover it.
-- Reads that show another member's private-server run clear it, as they clear
-- the run's other server details (publicCodingRuns, stripRemoteCodingRunSummary).

-- AlterTable
ALTER TABLE "coding_run" ADD COLUMN "loopEvidence" JSONB;
