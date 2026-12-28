import type { Prize, PrizeFulfillmentType, User } from '@prisma/client';
import { decryptPrizePayload, type PrizePayload } from '@/lib/prize-crypto';
import { prisma } from '@/lib/prisma';

export interface PrizeReleaseResult {
  status: 'FULFILLED' | 'PENDING_REVIEW' | 'FAILED';
  externalOrderId?: string;
  revealPayload?: PrizePayload;
  errorMessage?: string;
}

export interface PrizeProvider {
  readonly type: PrizeFulfillmentType;
  release(prize: Prize, winner: User): Promise<PrizeReleaseResult>;
}

export class CreatorCodeProvider implements PrizeProvider {
  readonly type = 'CREATOR_CODE' as const;

  async release(prize: Prize): Promise<PrizeReleaseResult> {
    if (!prize.encryptedPayload) return { status: 'FAILED', errorMessage: 'Prize has no code attached' };
    try {
      return { status: 'FULFILLED', revealPayload: decryptPrizePayload(prize.encryptedPayload) };
    } catch (error) {
      console.error('Prize decryption failed:', { prizeId: prize.id, error: (error as Error).message });
      return { status: 'FAILED', errorMessage: 'Prize could not be unlocked. Contact the host.' };
    }
  }
}

export class ManualHandoffProvider implements PrizeProvider {
  readonly type = 'MANUAL_HANDOFF' as const;

  async release(prize: Prize): Promise<PrizeReleaseResult> {
    const hunt = await prisma.hunt.findUnique({ where: { id: prize.huntId } });
    const contact = hunt?.preferredContactMethod === 'email' ? hunt.creatorEmail : hunt?.creatorPhone;
    return {
      status: 'FULFILLED',
      revealPayload: { notes: contact ? `Contact the host to collect: ${contact}` : 'Contact the host to collect.' },
    };
  }
}

const providers: Partial<Record<PrizeFulfillmentType, PrizeProvider>> = {
  CREATOR_CODE: new CreatorCodeProvider(),
  MANUAL_HANDOFF: new ManualHandoffProvider(),
};

/** Safe prize view; includes the secret only when the prize is released to its claimant. */
export async function releasePrizeTo(prize: Prize, winner: User) {
  const view = {
    id: prize.id,
    huntId: prize.huntId,
    pinId: prize.pinId,
    title: prize.title,
    brand: prize.brand,
    verificationLevel: prize.verificationLevel,
    status: prize.status,
  };
  if (prize.claimedByUserId !== winner.id || (prize.status !== 'FULFILLED' && prize.status !== 'CLAIMED')) {
    return view;
  }
  // Private hunts hand out codes only once the hunt is over.
  const hunt = await prisma.hunt.findUniqueOrThrow({
    where: { id: prize.huntId },
    select: { mode: true, isCompleted: true, hideCardBrands: true },
  });
  if (hunt.mode === 'PRIVATE_RACE' && !hunt.isCompleted) {
    // In a surprise hunt the card type stays hidden until the code unlocks.
    return { ...view, ...(hunt.hideCardBrands && { title: 'Gift Card', brand: null }), locked: true };
  }
  const result = (await providers[prize.fulfillmentType]?.release(prize, winner)) ?? {
    status: 'FAILED' as const,
    errorMessage: 'Unsupported fulfillment type',
  };
  return { ...view, revealPayload: result.revealPayload, errorMessage: result.errorMessage };
}
