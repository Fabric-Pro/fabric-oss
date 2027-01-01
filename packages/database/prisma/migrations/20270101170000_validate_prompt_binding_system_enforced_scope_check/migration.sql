-- A separate migration from the one that added the constraint NOT VALID, so
-- the validation does not run under that migration's ACCESS EXCLUSIVE lock.
-- VALIDATE CONSTRAINT takes SHARE UPDATE EXCLUSIVE and scans the existing
-- "prompt_binding" rows. New and updated rows have been checked since the
-- constraint was added.
ALTER TABLE "prompt_binding" VALIDATE CONSTRAINT "prompt_binding_system_enforced_scope_check";
