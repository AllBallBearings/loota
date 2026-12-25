-- CreateEnum
CREATE TYPE "public"."HuntMode" AS ENUM ('PRIVATE_RACE', 'GLOBAL_PERSISTENT');

-- CreateEnum
CREATE TYPE "public"."HuntPrizeTier" AS ENUM ('FOR_FUN', 'HOST_SUPPLIED', 'VERIFIED');

-- CreateEnum
CREATE TYPE "public"."PrizeFulfillmentType" AS ENUM ('CREATOR_CODE', 'AGGREGATOR_PAYOUT', 'MERCHANT_VOUCHER', 'MANUAL_HANDOFF');

-- CreateEnum
CREATE TYPE "public"."PrizeVerificationLevel" AS ENUM ('UNVERIFIED', 'ADMIN_VERIFIED', 'ESCROW_FUNDED', 'MERCHANT_VERIFIED');

-- CreateEnum
CREATE TYPE "public"."PrizeStatus" AS ENUM ('DRAFT', 'AVAILABLE', 'CLAIMED', 'PENDING_REVIEW', 'FULFILLED', 'EXPIRED', 'REFUNDED');

-- AlterTable
ALTER TABLE "public"."Hunt" ADD COLUMN     "maxParticipants" INTEGER,
ADD COLUMN     "mode" "public"."HuntMode" NOT NULL DEFAULT 'PRIVATE_RACE',
ADD COLUMN     "prizeTier" "public"."HuntPrizeTier" NOT NULL DEFAULT 'FOR_FUN';

-- AlterTable
ALTER TABLE "public"."Pin" ADD COLUMN     "collectedCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "maxCollections" INTEGER DEFAULT 1;

-- CreateTable
CREATE TABLE "public"."PinCollection" (
    "id" UUID NOT NULL,
    "pinId" UUID NOT NULL,
    "huntId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "collectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lat" DECIMAL(65,30),
    "lng" DECIMAL(65,30),
    "accuracyMeters" DOUBLE PRECISION,
    "distanceToPinFt" DOUBLE PRECISION,
    "computedSpeedMph" DOUBLE PRECISION,
    "ipCountry" TEXT,
    "ipDistanceMiles" DOUBLE PRECISION,
    "flaggedReason" TEXT,

    CONSTRAINT "PinCollection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."HuntCollectionLimit" (
    "id" UUID NOT NULL,
    "huntId" UUID NOT NULL,
    "objectType" TEXT NOT NULL,
    "maxPerPlayer" INTEGER,

    CONSTRAINT "HuntCollectionLimit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."Prize" (
    "id" UUID NOT NULL,
    "huntId" UUID NOT NULL,
    "pinId" UUID,
    "rewardGroupId" UUID,
    "title" TEXT NOT NULL,
    "brand" TEXT,
    "fulfillmentType" "public"."PrizeFulfillmentType" NOT NULL DEFAULT 'CREATOR_CODE',
    "verificationLevel" "public"."PrizeVerificationLevel" NOT NULL DEFAULT 'UNVERIFIED',
    "status" "public"."PrizeStatus" NOT NULL DEFAULT 'AVAILABLE',
    "encryptedPayload" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "faceValueCents" INTEGER,
    "platformFeeCents" INTEGER,
    "totalChargedCents" INTEGER,
    "stripePaymentIntentId" TEXT,
    "externalOrderId" TEXT,
    "claimedByUserId" UUID,
    "pinCollectionId" UUID,
    "claimedAt" TIMESTAMP(3),
    "fulfilledAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "reviewNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Prize_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."PlayerLocationLog" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "huntId" UUID NOT NULL,
    "eventType" TEXT NOT NULL,
    "lat" DECIMAL(65,30) NOT NULL,
    "lng" DECIMAL(65,30) NOT NULL,
    "accuracyMeters" DOUBLE PRECISION,
    "ipLat" DOUBLE PRECISION,
    "ipLng" DOUBLE PRECISION,
    "ipCountry" TEXT,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlayerLocationLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PinCollection_huntId_userId_idx" ON "public"."PinCollection"("huntId", "userId");

-- CreateIndex
CREATE INDEX "PinCollection_pinId_idx" ON "public"."PinCollection"("pinId");

-- CreateIndex
CREATE UNIQUE INDEX "PinCollection_pinId_userId_key" ON "public"."PinCollection"("pinId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "HuntCollectionLimit_huntId_objectType_key" ON "public"."HuntCollectionLimit"("huntId", "objectType");

-- CreateIndex
CREATE UNIQUE INDEX "Prize_stripePaymentIntentId_key" ON "public"."Prize"("stripePaymentIntentId");

-- CreateIndex
CREATE UNIQUE INDEX "Prize_externalOrderId_key" ON "public"."Prize"("externalOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "Prize_pinCollectionId_key" ON "public"."Prize"("pinCollectionId");

-- CreateIndex
CREATE INDEX "Prize_huntId_status_idx" ON "public"."Prize"("huntId", "status");

-- CreateIndex
CREATE INDEX "Prize_pinId_status_idx" ON "public"."Prize"("pinId", "status");

-- CreateIndex
CREATE INDEX "Prize_claimedByUserId_idx" ON "public"."Prize"("claimedByUserId");

-- CreateIndex
CREATE INDEX "PlayerLocationLog_userId_huntId_recordedAt_idx" ON "public"."PlayerLocationLog"("userId", "huntId", "recordedAt");

-- AddForeignKey
ALTER TABLE "public"."PinCollection" ADD CONSTRAINT "PinCollection_pinId_fkey" FOREIGN KEY ("pinId") REFERENCES "public"."Pin"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."PinCollection" ADD CONSTRAINT "PinCollection_huntId_fkey" FOREIGN KEY ("huntId") REFERENCES "public"."Hunt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."PinCollection" ADD CONSTRAINT "PinCollection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."HuntCollectionLimit" ADD CONSTRAINT "HuntCollectionLimit_huntId_fkey" FOREIGN KEY ("huntId") REFERENCES "public"."Hunt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."Prize" ADD CONSTRAINT "Prize_huntId_fkey" FOREIGN KEY ("huntId") REFERENCES "public"."Hunt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."Prize" ADD CONSTRAINT "Prize_pinId_fkey" FOREIGN KEY ("pinId") REFERENCES "public"."Pin"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."Prize" ADD CONSTRAINT "Prize_claimedByUserId_fkey" FOREIGN KEY ("claimedByUserId") REFERENCES "public"."User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."Prize" ADD CONSTRAINT "Prize_pinCollectionId_fkey" FOREIGN KEY ("pinCollectionId") REFERENCES "public"."PinCollection"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."PlayerLocationLog" ADD CONSTRAINT "PlayerLocationLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."PlayerLocationLog" ADD CONSTRAINT "PlayerLocationLog_huntId_fkey" FOREIGN KEY ("huntId") REFERENCES "public"."Hunt"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Backfill: existing single-claim pins become one PinCollection each
INSERT INTO "PinCollection" ("id", "pinId", "huntId", "userId", "collectedAt")
SELECT gen_random_uuid(), "id", "huntId", "collectedByUserId", COALESCE("collectedAt", CURRENT_TIMESTAMP)
FROM "Pin"
WHERE "collectedByUserId" IS NOT NULL;

UPDATE "Pin" SET "collectedCount" = 1 WHERE "collectedByUserId" IS NOT NULL;
