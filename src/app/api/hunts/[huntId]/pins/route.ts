import { NextResponse, NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { isAdminRequest } from '@/lib/adminAuth';
import { isAwaitingStart } from '@/lib/huntStart';
import { HttpError } from '@/lib/prizes/rules';

type Context = { params: Promise<{ huntId: string }> };
type PinInput = Record<string, unknown>;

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

/**
 * @swagger
 * /api/hunts/{huntId}/pins:
 *   get:
 *     summary: List pin positions for the host, including before the hunt starts
 *     responses:
 *       200:
 *         description: Pins.
 *       403:
 *         description: Admin key required.
 */
export async function GET(request: NextRequest, { params }: Context) {
  if (!isAdminRequest(request)) return NextResponse.json({ error: 'Admin key required' }, { status: 403 });
  const { huntId } = await params;

  try {
    const hunt = await prisma.hunt.findUnique({
      where: { id: huntId },
      include: { pins: { orderBy: { order: 'asc' }, include: { prizes: { select: { id: true } } } } },
    });
    if (!hunt) return NextResponse.json({ error: 'Hunt not found' }, { status: 404 });
    return NextResponse.json(
      {
        type: hunt.type,
        prizeTier: hunt.prizeTier,
        proximityRadiusFt: hunt.proximityRadiusFt,
        pins: hunt.pins.map((pin) => ({
          id: pin.id,
          lat: toNumber(pin.lat),
          lng: toNumber(pin.lng),
          distanceFt: toNumber(pin.distanceFt),
          directionStr: pin.directionStr ?? undefined,
          x: toNumber(pin.x),
          y: toNumber(pin.y),
          objectType: pin.objectType,
          hasPrize: pin.prizes.length > 0,
        })),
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
 *     summary: Move, add or remove pins before the hunt starts
 *     description: Send the full pin list. Pins with an id are moved, others are added, missing ones are removed.
 *     responses:
 *       200:
 *         description: Saved.
 *       403:
 *         description: Admin key required.
 *       409:
 *         description: The hunt has started, or a pin holding a prize would be removed.
 */
export async function PUT(request: NextRequest, { params }: Context) {
  if (!isAdminRequest(request)) return NextResponse.json({ error: 'Admin key required' }, { status: 403 });
  const { huntId } = await params;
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
            await tx.pin.update({ where: { id: pin.id }, data });
          } else {
            // Prize hunts can only gain coins here: a new gift card pin would have no code.
            const objectType = hunt.prizeTier === 'FOR_FUN' && pin.objectType === 'giftCard' ? 'giftCard' : 'coin';
            await tx.pin.create({ data: { ...data, huntId, objectType } });
          }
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
