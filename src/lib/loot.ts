import type { HuntData, PinData, PrizeTier } from '@/types/hunt';

export const HOST_NOTE_MAX_LENGTH = 500;

export const PRIZE_TIER_LABELS: Record<PrizeTier, string> = {
  FOR_FUN: 'No Loota-verified prize',
  HOST_SUPPLIED: 'Host-Supplied (Unverified)',
  VERIFIED: 'Verified Prize',
};

export const isPinExhausted = (pin: PinData) => pin.isExhausted ?? Boolean(pin.collectedByUserId);

export const pinCollectors = (pin: PinData) =>
  pin.collections ??
  (pin.collectedByUserId
    ? [{ userId: pin.collectedByUserId, name: pin.collectedByUser?.name ?? '', collectedAt: pin.collectedAt ?? '' }]
    : []);

/** "2 of 3 left" for multi-collect pins, otherwise null. */
export function remainingLabel(pin: PinData): string | null {
  if (!pin.maxCollections || pin.maxCollections < 2) return null;
  const left = Math.max(0, pin.maxCollections - (pin.collectedCount ?? 0));
  return `${left} of ${pin.maxCollections} left`;
}

/** Pins this player can no longer collect: taken, already theirs, or over their limit. */
export function unavailablePinIds(hunt: HuntData, userId: string | null): Set<string> {
  const mine = userId ? hunt.pins.filter((p) => pinCollectors(p).some((c) => c.userId === userId)) : [];
  const capped = new Set(
    (hunt.collectionLimits ?? [])
      .filter((l) => l.maxPerPlayer !== null)
      .filter(
        (l) => mine.filter((p) => l.objectType === '*' || p.objectType === l.objectType).length >= l.maxPerPlayer!
      )
      .map((l) => l.objectType)
  );
  return new Set(
    hunt.pins
      .filter(
        (p) => isPinExhausted(p) || mine.includes(p) || capped.has('*') || capped.has(p.objectType ?? 'coin')
      )
      .map((p) => p.id)
  );
}

/**
 * Map and AR layers treat collectedByUserId as "gone". Rewrite it so it means
 * exactly the pins in `hidden`.
 */
export function withPinsHidden(hunt: HuntData, hidden: Set<string>, fallbackUserId: string): HuntData {
  return {
    ...hunt,
    pins: hunt.pins.map((pin) =>
      hidden.has(pin.id)
        ? { ...pin, collectedByUserId: pin.collectedByUserId ?? fallbackUserId }
        : { ...pin, collectedByUserId: undefined, collectedByUser: undefined }
    ),
  };
}
