BEGIN;

CREATE TABLE "feature_flag_retention_policy" (
    "id" TEXT NOT NULL DEFAULT 'deployment',
    "retentionDays" INTEGER NOT NULL DEFAULT 60,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "feature_flag_retention_policy_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "feature_flag_retention_policy_singleton" CHECK ("id" = 'deployment'),
    CONSTRAINT "feature_flag_retention_policy_days" CHECK ("retentionDays" BETWEEN 1 AND 3650)
);

INSERT INTO "feature_flag_retention_policy" ("updatedAt") VALUES (CURRENT_TIMESTAMP);

COMMIT;
