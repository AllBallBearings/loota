import type { Prisma } from '@prisma/client';
import { HttpError } from './rules';

/** Returns every pin and prize in a hunt to uncollected. */
export async function resetHuntProgress(tx: Prisma.TransactionClient, huntId: string) {
  const paidOut = await tx.prize.count({
    where: { huntId, verificationLevel: { not: 'UNVERIFIED' }, claimedByUserId: { not: null } },
  });
  if (paidOut) {
    throw new HttpError(409, 'A verified prize has already been claimed; this hunt cannot be reset');
  }
  await tx.prize.updateMany({
    where: { huntId, claimedByUserId: { not: null } },
    data: {
      status: 'AVAILABLE',
      claimedByUserId: null,
      pinCollectionId: null,
      claimedAt: null,
      fulfilledAt: null,
      reviewNote: null,
    },
  });
  await tx.pinCollection.deleteMany({ where: { huntId } });
  await tx.playerLocationLog.deleteMany({ where: { huntId } });
  await tx.pin.updateMany({
    where: { huntId },
    data: { collectedByUserId: null, collectedAt: null, collectedCount: 0 },
  });
  await tx.hunt.update({ where: { id: huntId }, data: { isCompleted: false, completedAt: null, winnerId: null } });
}
