ALTER TABLE "coding_run" ADD COLUMN "implementationScopeHash" TEXT;

CREATE TABLE "story_implementation_candidate" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "storyId" TEXT NOT NULL,
    "codingRunId" TEXT NOT NULL,
    "integrationId" TEXT NOT NULL,
    "repositoryOwner" TEXT NOT NULL,
    "repositoryName" TEXT NOT NULL,
    "integrationBranch" TEXT NOT NULL,
    "pullRequestNumber" INTEGER NOT NULL,
    "pullRequestUrl" TEXT NOT NULL,
    "mergeCommitSha" TEXT NOT NULL,
    "mergedAt" TIMESTAMP(3) NOT NULL,
    "scopeHash" TEXT NOT NULL,
    "scopeEditedAt" TIMESTAMP(3) NOT NULL,
    "dismissedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "story_implementation_candidate_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "story_implementation_candidate_storyId_key" ON "story_implementation_candidate"("storyId");
CREATE INDEX "story_implementation_candidate_projectId_dismissedAt_idx" ON "story_implementation_candidate"("projectId", "dismissedAt");

ALTER TABLE "story_implementation_candidate" ADD CONSTRAINT "story_implementation_candidate_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "story_implementation_candidate" ADD CONSTRAINT "story_implementation_candidate_storyId_projectId_fkey" FOREIGN KEY ("storyId", "projectId") REFERENCES "user_story"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;
