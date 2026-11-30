-- AlterEnum
ALTER TYPE "RepositoryProvider" ADD VALUE IF NOT EXISTS 'BITBUCKET';

-- AlterEnum
ALTER TYPE "CredentialProvider" ADD VALUE IF NOT EXISTS 'BITBUCKET';
