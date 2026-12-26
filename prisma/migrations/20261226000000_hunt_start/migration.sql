-- AlterTable
ALTER TABLE "public"."Hunt" ADD COLUMN     "manualStart" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "startsAt" TIMESTAMP(3);
