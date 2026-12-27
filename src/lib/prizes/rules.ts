import { randomUUID } from 'crypto';
import type { HuntMode, HuntPrizeTier, Prisma } from '@prisma/client';
import { encryptPrizePayload, hasPrizeKey, type PrizePayload } from '@/lib/prize-crypto';

export const HOST_SUPPLIED_MAX_PARTICIPANTS = 50;
export const LIMITABLE_OBJECT_TYPES = ['coin', 'giftCard', '*'];

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public extra: Record<string, unknown> = {}
  ) {
    super(message);
  }

  get body() {
    return { error: this.message, message: this.message, ...this.extra };
  }
}

export interface PrizeConfig {
  mode: HuntMode;
  prizeTier: HuntPrizeTier;
  maxParticipants: number | null;
  limits: { objectType: string; maxPerPlayer: number | null }[];
  pinMax: (number | null)[];
  prizes: (Omit<Prisma.PrizeCreateManyInput, 'huntId' | 'pinId'> & { pinIndex: number | null })[];
}

const bad = (message: string) => new HttpError(400, message);

function positiveInt(value: unknown, label: string, max = 1000): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) {
    throw bad(`${label} must be a whole number between 1 and ${max}`);
  }
  return value;
}

export function text(value: unknown, label: string, max: number): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || value.length > max) throw bad(`${label} is invalid`);
  return value.trim() || undefined;
}

function parsePayload(raw: unknown): PrizePayload {
  const p = (raw ?? {}) as Record<string, unknown>;
  const payload: PrizePayload = {
    code: text(p.code, 'Gift card code', 200),
    pin: text(p.pin, 'Gift card PIN', 50),
    claimUrl: text(p.claimUrl, 'Claim link', 1000),
    notes: text(p.notes, 'Notes', 500),
  };
  if (payload.claimUrl && !/^https:\/\//i.test(payload.claimUrl)) throw bad('Claim link must start with https://');
  return payload;
}

/** Validates the prize-related part of a create-hunt request and encrypts secrets. */
export function parsePrizeConfig(
  body: Record<string, unknown>,
  pins: { maxCollections?: unknown }[],
  isAdmin: boolean
): PrizeConfig {
  const mode = (body.mode ?? 'PRIVATE_RACE') as HuntMode;
  const prizeTier = (body.prizeTier ?? 'FOR_FUN') as HuntPrizeTier;
  if (!['PRIVATE_RACE', 'GLOBAL_PERSISTENT'].includes(mode)) throw bad('Unknown hunt mode');
  if (!['FOR_FUN', 'HOST_SUPPLIED', 'VERIFIED'].includes(prizeTier)) throw bad('Unknown prize tier');
  if (!isAdmin && (prizeTier === 'VERIFIED' || mode === 'GLOBAL_PERSISTENT')) {
    throw new HttpError(403, 'Admin access is required for Verified or Global hunts');
  }

  const pinMax = pins.map((pin) => {
    if (pin.maxCollections === undefined) return 1;
    if (pin.maxCollections === null) return null;
    return positiveInt(pin.maxCollections, 'maxCollections');
  });

  const rawLimits = body.collectionLimits ?? [];
  if (!Array.isArray(rawLimits)) throw bad('collectionLimits must be an array');
  const limits = rawLimits.map((raw) => {
    const objectType = (raw as { objectType?: string })?.objectType ?? '';
    const max = (raw as { maxPerPlayer?: unknown })?.maxPerPlayer;
    if (!LIMITABLE_OBJECT_TYPES.includes(objectType)) throw bad('Unknown collection limit type');
    return { objectType, maxPerPlayer: max === null || max === undefined ? null : positiveInt(max, 'maxPerPlayer') };
  });
  if (new Set(limits.map((l) => l.objectType)).size !== limits.length) throw bad('Duplicate collection limit');

  const rawPrizes = body.prizes ?? [];
  if (!Array.isArray(rawPrizes) || rawPrizes.length > 500) throw bad('prizes must be an array');
  if (prizeTier === 'FOR_FUN' && rawPrizes.length) throw bad('For Fun hunts cannot carry prizes');
  if (prizeTier === 'HOST_SUPPLIED' && !rawPrizes.length) throw bad('Add at least one gift card code or link');

  const groups = new Map<string, string>();
  const perPin = new Map<number, number>();
  const prizes = rawPrizes.map((raw) => {
    const p = (raw ?? {}) as Record<string, unknown>;
    const title = text(p.title, 'Prize title', 120);
    if (!title) throw bad('Every prize needs a title');
    const fulfillmentType: 'CREATOR_CODE' | 'MANUAL_HANDOFF' =
      p.fulfillmentType === 'MANUAL_HANDOFF' ? 'MANUAL_HANDOFF' : 'CREATOR_CODE';

    let pinIndex: number | null = null;
    if (p.pinIndex !== null && p.pinIndex !== undefined) {
      const i = p.pinIndex;
      if (typeof i !== 'number' || !Number.isInteger(i) || i < 0 || i >= pins.length) throw bad('Prize pinIndex is invalid');
      pinIndex = i;
      perPin.set(i, (perPin.get(i) ?? 0) + 1);
    }

    let encryptedPayload: string | undefined;
    if (fulfillmentType === 'CREATOR_CODE') {
      const payload = parsePayload(p.payload);
      if (!payload.code && !payload.claimUrl) throw bad('Every gift card needs a code or a claim link');
      if (!hasPrizeKey()) throw new HttpError(503, 'Gift card prizes are not configured on this server');
      encryptedPayload = encryptPrizePayload(payload);
    }

    const groupKey = `${pinIndex}:${title}`;
    if (!groups.has(groupKey)) groups.set(groupKey, randomUUID());

    return {
      pinIndex,
      title,
      brand: text(p.brand, 'Brand', 80),
      fulfillmentType,
      encryptedPayload,
      rewardGroupId: groups.get(groupKey),
      verificationLevel: prizeTier === 'VERIFIED' ? ('ADMIN_VERIFIED' as const) : ('UNVERIFIED' as const),
    };
  });

  for (const [index, count] of perPin) {
    const max = pinMax[index];
    if (max !== null && count > max) throw bad(`Pin ${index + 1} has more prizes than it allows collectors`);
  }

  let maxParticipants =
    body.maxParticipants === undefined || body.maxParticipants === null
      ? null
      : positiveInt(body.maxParticipants, 'maxParticipants', 100000);
  if (prizeTier === 'HOST_SUPPLIED') {
    maxParticipants = Math.min(maxParticipants ?? HOST_SUPPLIED_MAX_PARTICIPANTS, HOST_SUPPLIED_MAX_PARTICIPANTS);
  }

  return { mode, prizeTier, maxParticipants, limits, pinMax, prizes };
}
