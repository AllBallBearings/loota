import type { Hunt, Prisma } from '@prisma/client';

export interface CompletionState {
  huntCompleted: boolean;
  winnerId: string | null;
  remainingPins: number;
}

/**
 * Completes a PRIVATE_RACE hunt once every finite-capacity pin is exhausted (or
 * the host ends it) and assigns grand prizes. Winner: most coins (all loot if the
 * hunt has no coins), then whoever reached that count first. Grand prizes skip
 * players already at the gift card limit.
 */
export async function finalizeHuntIfExhausted(
  tx: Prisma.TransactionClient,
  hunt: Hunt,
  now: Date,
  { force = false } = {}
): Promise<CompletionState> {
  const pins = await tx.pin.findMany({
    where: { huntId: hunt.id },
    select: { maxCollections: true, collectedCount: true, objectType: true },
  });
  const isExhausted = (p: (typeof pins)[number]) => p.maxCollections !== null && p.collectedCount >= p.maxCollections;
  const state: CompletionState = {
    huntCompleted: hunt.isCompleted,
    winnerId: hunt.winnerId,
    remainingPins: pins.filter((p) => !isExhausted(p)).length,
  };

  const finite = pins.filter((p) => p.maxCollections !== null);
  const exhausted = finite.length > 0 && finite.every(isExhausted);
  if (hunt.mode !== 'PRIVATE_RACE' || hunt.isCompleted || !(force || exhausted)) {
    return state;
  }

  const collections = await tx.pinCollection.findMany({
    where: { huntId: hunt.id },
    select: { userId: true, collectedAt: true, flaggedReason: true, pin: { select: { objectType: true } } },
  });
  const coinsOnly = pins.some((p) => p.objectType === 'coin');
  const tally = new Map<string, { count: number; last: number; flagged: boolean; giftCards: number }>();
  for (const c of collections) {
    const entry = tally.get(c.userId) ?? { count: 0, last: 0, flagged: false, giftCards: 0 };
    if (!coinsOnly || c.pin.objectType === 'coin') {
      entry.count += 1;
      entry.last = Math.max(entry.last, c.collectedAt.getTime());
    }
    if (c.pin.objectType === 'giftCard') entry.giftCards += 1;
    entry.flagged ||= Boolean(c.flaggedReason);
    tally.set(c.userId, entry);
  }
  const ranked = [...tally.entries()].sort((a, b) => b[1].count - a[1].count || a[1].last - b[1].last);
  const winnerId = ranked[0]?.[0] ?? null;
  if (!winnerId && !force) return state;

  await tx.hunt.update({ where: { id: hunt.id }, data: { isCompleted: true, completedAt: now, winnerId } });

  // Host-supplied prizes held for a missing GPS fix are released once the hunt is over.
  await tx.prize.updateMany({
    where: { huntId: hunt.id, status: 'PENDING_REVIEW', verificationLevel: 'UNVERIFIED' },
    data: { status: 'FULFILLED', fulfilledAt: now },
  });

  const cardLimit = await tx.huntCollectionLimit.findFirst({
    where: { huntId: hunt.id, objectType: 'giftCard', maxPerPlayer: { not: null } },
  });
  const grandPrizes = await tx.prize.findMany({ where: { huntId: hunt.id, pinId: null, status: 'AVAILABLE' } });
  for (const prize of grandPrizes) {
    const verified = prize.verificationLevel !== 'UNVERIFIED';
    // Hosts cannot win their own verified prize.
    const claimant = ranked.find(
      ([userId, entry]) =>
        (!verified || userId !== hunt.creatorId) &&
        (!cardLimit?.maxPerPlayer || entry.giftCards < cardLimit.maxPerPlayer)
    );
    if (!claimant) continue;
    claimant[1].giftCards += 1;
    const held = verified && claimant[1].flagged;
    await tx.prize.update({
      where: { id: prize.id },
      data: {
        claimedByUserId: claimant[0],
        claimedAt: now,
        status: held ? 'PENDING_REVIEW' : 'FULFILLED',
        fulfilledAt: held ? null : now,
      },
    });
  }

  return { ...state, huntCompleted: true, winnerId };
}
