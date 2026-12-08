-- Work item category instructions: how to choose a category's values, a
-- description per value, and switches for AI auto-fill. A story_tag row
-- records whether the classifier set it, so a person's value is never
-- replaced. Additive only; nullable columns and constant defaults.

-- AlterTable
ALTER TABLE "story_category" ADD COLUMN "instruction" TEXT,
ADD COLUMN "autoFill" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "allowNewValues" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "story_category_value" ADD COLUMN "description" TEXT;

-- AlterTable
ALTER TABLE "story_tag" ADD COLUMN "assignedByAi" BOOLEAN NOT NULL DEFAULT false;
