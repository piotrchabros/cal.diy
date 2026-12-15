-- AlterEnum
ALTER TYPE "public"."AccessScope" ADD VALUE 'WRITE_BOOKING';
ALTER TYPE "public"."AccessScope" ADD VALUE 'READ_NOTETAKER';
ALTER TYPE "public"."AccessScope" ADD VALUE 'WRITE_NOTETAKER';
ALTER TYPE "public"."AccessScope" ADD VALUE 'READ_RECORDING';

-- AlterTable
ALTER TABLE "public"."OAuthClient" ADD COLUMN     "isDynamicallyRegistered" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "redirectUris" TEXT[] DEFAULT ARRAY[]::TEXT[];
