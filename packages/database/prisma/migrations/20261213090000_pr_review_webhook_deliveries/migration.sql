-- Automatic pull-request review for Azure DevOps, and a delivery log for every
-- pull-request webhook (GitHub and Azure DevOps):
--
--  - project_pr_review_webhook_delivery: one row per delivery and its outcome
--    (queued, reviewed, skipped, failed, rejected), newest 200 per project.
--  - project_qa_settings.prReviewAzureThreadStatus: whether the review thread is
--    posted active or closed on an Azure DevOps pull request. CLOSED keeps the
--    behaviour every project has today.
--  - pull_request_review.postedThreadStatus: the status the thread was posted
--    with, so a later push re-activates only a thread that was posted active.
--  - project_repository_integration.reviewPostingCredentialId: an optional
--    credential that only posts the review. No foreign key, like credentialId.
--
-- Generated with `prisma migrate diff` between the previous and the new schema
-- (no database), so only these changes are in it.
--
-- Tenancy: the delivery table carries the project's organizationId/userId and
-- takes the user_owned policy from apply:rls, like pull_request_review.

-- CreateEnum
CREATE TYPE "PrReviewThreadStatus" AS ENUM ('ACTIVE', 'CLOSED');

-- CreateEnum
CREATE TYPE "PrReviewWebhookOutcome" AS ENUM ('QUEUED', 'REVIEWED', 'SKIPPED', 'FAILED', 'REJECTED');

-- AlterTable
ALTER TABLE "project_qa_settings" ADD COLUMN     "prReviewAzureThreadStatus" "PrReviewThreadStatus" NOT NULL DEFAULT 'CLOSED';

-- AlterTable
ALTER TABLE "pull_request_review" ADD COLUMN     "postedThreadStatus" "PrReviewThreadStatus";

-- AlterTable
ALTER TABLE "project_repository_integration" ADD COLUMN     "reviewPostingCredentialId" TEXT;

-- CreateTable
CREATE TABLE "project_pr_review_webhook_delivery" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "deliveryId" TEXT,
    "repoLabel" TEXT,
    "prNumber" INTEGER,
    "headSha" TEXT,
    "outcome" "PrReviewWebhookOutcome" NOT NULL,
    "reason" TEXT NOT NULL,
    "detail" VARCHAR(500),
    "reviewId" TEXT,
    "httpStatus" INTEGER NOT NULL,
    "userId" TEXT,
    "organizationId" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "project_pr_review_webhook_delivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "project_pr_review_webhook_delivery_projectId_receivedAt_idx" ON "project_pr_review_webhook_delivery"("projectId", "receivedAt");

-- CreateIndex
CREATE INDEX "project_pr_review_webhook_delivery_userId_idx" ON "project_pr_review_webhook_delivery"("userId");

-- CreateIndex
CREATE INDEX "project_pr_review_webhook_delivery_organizationId_idx" ON "project_pr_review_webhook_delivery"("organizationId");

-- AddForeignKey
ALTER TABLE "project_pr_review_webhook_delivery" ADD CONSTRAINT "project_pr_review_webhook_delivery_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_pr_review_webhook_delivery" ADD CONSTRAINT "project_pr_review_webhook_delivery_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_pr_review_webhook_delivery" ADD CONSTRAINT "project_pr_review_webhook_delivery_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
