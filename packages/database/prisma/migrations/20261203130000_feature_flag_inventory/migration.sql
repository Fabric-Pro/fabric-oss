CREATE TABLE "feature_flag_inventory" (
  "key" TEXT NOT NULL,
  "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "introducedAfterBaseline" BOOLEAN NOT NULL DEFAULT false,
  "reviewedAt" TIMESTAMP(3),
  "reviewedBy" TEXT,
  CONSTRAINT "feature_flag_inventory_pkey" PRIMARY KEY ("key")
);
