BEGIN;

CREATE TABLE "feature_defaults_installation" (
    "id" TEXT NOT NULL DEFAULT 'deployment',
    "generation" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "feature_defaults_installation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "feature_defaults_installation_singleton" CHECK ("id" = 'deployment'),
    CONSTRAINT "feature_defaults_installation_generation" CHECK ("generation" >= 0)
);

-- A deployment that already has users predates mature defaults: pin it to
-- generation 0 so this upgrade changes no flag. A fresh database has no users
-- here and is stamped with the release's generation on first flag read.
INSERT INTO "feature_defaults_installation" ("generation")
SELECT 0 WHERE EXISTS (SELECT 1 FROM "user");

COMMIT;
