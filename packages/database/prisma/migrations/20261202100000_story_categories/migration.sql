-- Work item categories: a per-project catalog of named groupings (the
-- built-in "Area" first) and their values. A work item carries a value as a
-- Fabric-internal `<key>:<slug>` StoryTag, so no change to user_story or
-- story_tag is needed. Additive only; RLS is applied by apply-rls-direct.ts
-- (project_scoped, both tables carry projectId).

-- CreateTable
CREATE TABLE "story_category" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "story_category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "story_category_value" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "aliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "story_category_value_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "story_category_projectId_idx" ON "story_category"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "story_category_projectId_key_key" ON "story_category"("projectId", "key");

-- CreateIndex
CREATE INDEX "story_category_value_projectId_idx" ON "story_category_value"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "story_category_value_categoryId_slug_key" ON "story_category_value"("categoryId", "slug");

-- AddForeignKey
ALTER TABLE "story_category" ADD CONSTRAINT "story_category_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "story_category" ADD CONSTRAINT "story_category_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "story_category_value" ADD CONSTRAINT "story_category_value_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "story_category"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "story_category_value" ADD CONSTRAINT "story_category_value_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "story_category_value" ADD CONSTRAINT "story_category_value_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

