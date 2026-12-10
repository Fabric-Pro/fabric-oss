-- The index of Fabric's own public repository, one row per chunk of a
-- release's `fabric-knowledge.ndjson.gz` (tooling/fabric-knowledge/README.md).
-- Public product data shared by every organization: no tenant column and no
-- RLS policy, like feature_flag_override.
--
-- The CREATE TABLE is the output of `prisma migrate diff` against the
-- replayed migration chain. The GIN index is hand-written: Prisma cannot
-- declare an expression index and does not read one, so schema.prisma
-- documents it on the model instead. The table is new and empty, so a plain
-- CREATE INDEX takes no lock on existing data.
--
-- Rollback: drop the table. Nothing else reads or references it.

-- CreateTable
CREATE TABLE "fabric_knowledge_chunk" (
    "id" TEXT NOT NULL,
    "releaseTag" TEXT NOT NULL,
    "releaseCommit" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "startLine" INTEGER NOT NULL,
    "endLine" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "searchText" TEXT NOT NULL,

    CONSTRAINT "fabric_knowledge_chunk_pkey" PRIMARY KEY ("id")
);

-- Full-text search over the identifier-split text. Queries must use the same
-- expression, `to_tsvector('simple', "searchText")`, to reach this index.
CREATE INDEX "fabric_knowledge_chunk_search_idx" ON "fabric_knowledge_chunk"
    USING GIN (to_tsvector('simple', "searchText"));
