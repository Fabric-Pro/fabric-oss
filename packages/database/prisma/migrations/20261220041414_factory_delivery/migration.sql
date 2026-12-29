-- CreateTable
CREATE TABLE "factory_delivery" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "storyId" TEXT NOT NULL,
    "server" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "workspace" TEXT NOT NULL,
    "task" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "factory_delivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "factory_delivery_storyId_key" ON "factory_delivery"("storyId");

-- CreateIndex
CREATE INDEX "factory_delivery_projectId_idx" ON "factory_delivery"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "factory_delivery_storyId_projectId_key" ON "factory_delivery"("storyId", "projectId");

-- AddForeignKey
ALTER TABLE "factory_delivery" ADD CONSTRAINT "factory_delivery_storyId_projectId_fkey" FOREIGN KEY ("storyId", "projectId") REFERENCES "user_story"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;
