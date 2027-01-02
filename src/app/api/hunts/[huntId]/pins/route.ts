import { randomUUID } from 'crypto';
import { NextResponse, NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { canManageHunt } from '@/lib/adminAuth';
import { isAwaitingStart } from '@/lib/huntStart';
import { cardPayload, CARD_BRANDS, findCardBrand } from '@/lib/cardBrands';
import { encryptPrizePayload, hasPrizeKey } from '@/lib/prize-crypto';
import { HttpError } from '@/lib/prizes/rules';
import type { Prisma } from '@prisma/client';

type Context = { params: Promise<{ huntId: string }> };
type PinInput = Record<string, unknown>;

async function refuseNonHost(request: NextRequest, huntId: string) {
  const hunt = await prisma.hunt.findUnique({ where: { id: huntId }, select: { id: true, creatorId: true } });
  if (!hunt) return NextResponse.json({ error: 'Hunt not found' }, { status: 404 });
  if (canManageHunt(request, hunt)) return null;
  return NextResponse.json({ error: 'Only the host can edit these pins' }, { status: 403 });
}

const toNumber = (value: unknown) => (value === null || value === undefined ? undefined : Number(value));

function position(type: string, pin: PinInput) {
  const required = type === 'geolocation' ? ['lat', 'lng'] : ['distanceFt', 'x', 'y'];
  if (!required.every((key) => Number.isFinite(toNumber(pin[key])))) {
    throw new HttpError(400, 'Every pin needs a position');
  }
  if (type === 'geolocation') return { lat: Number(pin.lat), lng: Number(pin.lng) };
  if (typeof pin.directionStr !== 'string' || !pin.directionStr) throw new HttpError(400, 'Every pin needs a direction');
  return { distanceFt: Number(pin.distanceFt), directionStr: pin.directionStr, x: Number(pin.x), y: Number(pin.y) };
}

interface PrizeEdit {
  title?: string;
  codes: string[];
}

function prizeEdit(raw: Record<string, unknown>): PrizeEdit {
  const title = typeof raw.prizeTitle === 'string' ? raw.prizeTitle.trim().slice(0, 120) : undefined;
  const codes = Array.isArray(raw.codes)
    ? raw.codes.map((code) => (typeof code === 'string' ? code.trim() : '')).filter(Boolean)
    : [];
  if (codes.some((code) => code.length > (/^https:\/\//i.test(code) ? 1000 : 200))) {
    throw new HttpError(400, 'A gift card code or link is too long');
  }
  return { title: title || undefined, codes };
}

/**
 * Renames, rebrands or replaces the codes of one gift card slot (a pin, or the
 * grand prize when `pinId` is null). Stored codes are never sent back to anyone,
 * so leaving `codes` empty keeps them.
 */
async function savePrizes(
  tx: Prisma.TransactionClient,
  hunt: { id: string; prizeTier: string },
  pinId: string | null,
  brandName: string | null,
  { title, codes }: PrizeEdit
) {
  const where = { huntId: hunt.id, pinId, status: 'AVAILABLE' as const };
  const current = await tx.prize.findMany({ where, orderBy: { createdAt: 'asc' } });
  const nextTitle = title ?? current[0]?.title ?? `${brandName ? `${brandName} ` : ''}Gift Card`;

  if (!codes.length) {
    if (current.length) await tx.prize.updateMany({ where, data: { title: nextTitle, brand: brandName } });
    return;
  }
  if (hunt.prizeTier === 'FOR_FUN') throw new HttpError(400, 'For Fun hunts cannot carry prizes');
  if (!hasPrizeKey()) throw new HttpError(503, 'Gift card prizes are not configured on this server');

  await tx.prize.deleteMany({ where });
  const rewardGroupId = current[0]?.rewardGroupId ?? randomUUID();
  await tx.prize.createMany({
    data: codes.map((code) => ({
      huntId: hunt.id,
      pinId,
      title: nextTitle,
      brand: brandName,
      rewardGroupId,
      fulfillmentType: 'CREATOR_CODE' as const,
      encryptedPayload: encryptPrizePayload(cardPayload(code)),
      verificationLevel: hunt.prizeTier === 'VERIFIED' ? ('ADMIN_VERIFIED' as const) : ('UNVERIFIED' as const),
    })),
  });
}

/**
 * @swagger
 * /api/hunts/{huntId}/pins:
 *   get:
 *     summary: List pin positions for the host, including before the hunt starts
 *     responses:
 *       200:
 *         description: Pins.
 *       403:
 *         description: Host token or admin key required.
 */
export async function GET(request: NextRequest, { params }: Context) {
  const { huntId } = await params;
  const denied = await refuseNonHost(request, huntId);
  if (denied) return denied;

  try {
    const hunt = await prisma.hunt.findUnique({
      where: { id: huntId },
      include: {
        pins: { orderBy: { order: 'asc' }, include: { prizes: { select: { title: true } } } },
        prizes: { where: { pinId: null }, select: { title: true, brand: true } },
      },
    });
    if (!hunt) return NextResponse.json({ error: 'Hunt not found' }, { status: 404 });
    return NextResponse.json(
      {
        type: hunt.type,
        prizeTier: hunt.prizeTier,
        proximityRadiusFt: hunt.proximityRadiusFt,
        hideCardBrands: hunt.hideCardBrands,
        pins: hunt.pins.map((pin) => ({
          id: pin.id,
          lat: toNumber(pin.lat),
          lng: toNumber(pin.lng),
          distanceFt: toNumber(pin.distanceFt),
          directionStr: pin.directionStr ?? undefined,
          x: toNumber(pin.x),
          y: toNumber(pin.y),
          objectType: pin.objectType,
          cardBrand: pin.cardBrand,
          maxCollections: pin.maxCollections,
          hasPrize: pin.prizes.length > 0,
          prizeTitle: pin.prizes[0]?.title ?? '',
          codeCount: pin.prizes.length,
        })),
        grandPrize: hunt.prizes.length
          ? {
              title: hunt.prizes[0].title,
              cardBrand: CARD_BRANDS.find((brand) => brand.name === hunt.prizes[0].brand)?.id ?? null,
              codeCount: hunt.prizes.length,
            }
          : null,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    console.error('Error listing pins:', error);
    return NextResponse.json({ error: 'Failed to load pins' }, { status: 500 });
  }
}

/**
 * @swagger
 * /api/hunts/{huntId}/pins:
 *   put:
 *     summary: Move, add or remove pins and edit gift cards before the hunt starts
 *     description: >
 *       Send the full pin list. Pins with an id are moved, others are added, missing ones are removed.
 *       Gift card pins accept cardBrand, prizeTitle and codes (codes replace the stored ones; omit to keep them).
 *       grandPrize accepts the same three fields. hideCardBrands shows players a generic "Gift Card".
 *     responses:
 *       200:
 *         description: Saved.
 *       403:
 *         description: Host token or admin key required.
 *       409:
 *         description: The hunt has started, or a pin holding a prize would be removed.
 */
export async function PUT(request: NextRequest, { params }: Context) {
  const { huntId } = await params;
  const denied = await refuseNonHost(request, huntId);
  if (denied) return denied;
  const body = await request.json().catch(() => null);
  const input: PinInput[] = Array.isArray(body?.pins) ? body.pins : [];
  if (!input.length) return NextResponse.json({ error: 'A hunt needs at least one pin' }, { status: 400 });

  try {
    await prisma.$transaction(
      async (tx) => {
        // Same lock as collect, so an edit cannot overlap looting.
        await tx.$queryRaw`SELECT "id" FROM "Hunt" WHERE "id" = ${huntId}::uuid FOR UPDATE`;
        const hunt = await tx.hunt.findUnique({
          where: { id: huntId },
          include: { pins: { include: { prizes: { select: { id: true } } } } },
        });
        if (!hunt) throw new HttpError(404, 'Hunt not found');
        if (hunt.isCompleted || !isAwaitingStart(hunt)) {
          throw new HttpError(409, 'Pins cannot change once looting has started', { code: 'HUNT_STARTED' });
        }

        const existing = new Map(hunt.pins.map((pin) => [pin.id, pin]));
        const kept = new Set<string>();
        for (const pin of input) {
          if (pin.id === undefined) continue;
          if (typeof pin.id !== 'string' || !existing.has(pin.id) || kept.has(pin.id)) {
            throw new HttpError(400, 'Unknown pin');
          }
          kept.add(pin.id);
        }

        const removed = hunt.pins.filter((pin) => !kept.has(pin.id));
        if (removed.some((pin) => pin.prizes.length)) {
          throw new HttpError(409, 'A pin holding a prize code cannot be removed. Move it instead.', {
            code: 'PIN_HAS_PRIZE',
          });
        }
        await tx.pin.deleteMany({ where: { id: { in: removed.map((pin) => pin.id) } } });

        for (const [order, pin] of input.entries()) {
          const data = { ...position(hunt.type, pin), order };
          if (typeof pin.id === 'string') {
            const stored = existing.get(pin.id)!;
            const isGift = stored.objectType === 'giftCard';
            const brand = isGift && pin.cardBrand !== undefined ? findCardBrand(pin.cardBrand) : undefined;
            await tx.pin.update({
              where: { id: pin.id },
              data: { ...data, ...(isGift && pin.cardBrand !== undefined && { cardBrand: brand?.id ?? null }) },
            });
            if (!isGift) continue;
            const edit = prizeEdit(pin);
            if (stored.maxCollections !== null && edit.codes.length > stored.maxCollections) {
              throw new HttpError(400, `Pin ${order + 1} has more codes than collectors`);
            }
            const brandId = pin.cardBrand !== undefined ? brand?.id : stored.cardBrand;
            await savePrizes(tx, hunt, pin.id, findCardBrand(brandId)?.name ?? null, edit);
          } else {
            // Prize hunts can only gain coins here: a new gift card pin would have no code.
            const objectType = hunt.prizeTier === 'FOR_FUN' && pin.objectType === 'giftCard' ? 'giftCard' : 'coin';
            const cardBrand = objectType === 'giftCard' ? findCardBrand(pin.cardBrand)?.id ?? null : null;
            await tx.pin.create({ data: { ...data, huntId, objectType, cardBrand } });
          }
        }

        if (typeof body.hideCardBrands === 'boolean') {
          await tx.hunt.update({ where: { id: huntId }, data: { hideCardBrands: body.hideCardBrands } });
        }

        if (body.grandPrize && typeof body.grandPrize === 'object') {
          const grand = body.grandPrize as Record<string, unknown>;
          await savePrizes(tx, hunt, null, findCardBrand(grand.cardBrand)?.name ?? null, prizeEdit(grand));
        }
      },
      { maxWait: 10000, timeout: 30000 }
    );
    return NextResponse.json({ saved: input.length });
  } catch (error) {
    if (error instanceof HttpError) {
      return NextResponse.json({ error: error.message, ...error.extra }, { status: error.status });
    }
    console.error('Error saving pins:', error);
    return NextResponse.json({ error: 'Failed to save pins' }, { status: 500 });
  }
}
