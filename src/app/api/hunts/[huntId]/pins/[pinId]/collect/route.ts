import { NextResponse, NextRequest } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { evaluateLocation, parseLocation, readIpGeo } from '@/lib/anti-spoof';
import { isAwaitingStart } from '@/lib/huntStart';
import { signPlayerToken } from '@/lib/prize-crypto';
import { finalizeHuntIfExhausted } from '@/lib/prizes/completion';
import { releasePrizeTo } from '@/lib/prizes/provider';
import { HttpError } from '@/lib/prizes/rules';

/**
 * @swagger
 * /api/hunts/{huntId}/pins/{pinId}/collect:
 *   post:
 *     summary: Mark a pin as collected by a user
 *     description: Updates a specific pin to mark it as collected by a given user at the current timestamp.
 *     parameters:
 *       - in: path
 *         name: huntId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *         description: The ID of the hunt the pin belongs to.
 *       - in: path
 *         name: pinId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *         description: The ID of the pin to mark as collected.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - collectedByUserId
 *             properties:
 *               collectedByUserId:
 *                 type: string
 *                 format: uuid
 *                 description: The ID of the user who collected the pin.
 *               lat:
 *                 type: number
 *               lng:
 *                 type: number
 *               accuracyMeters:
 *                 type: number
 *     responses:
 *       200:
 *         description: Pin successfully marked as collected.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: Pin collected successfully
 *                 pinId:
 *                   type: string
 *                   format: uuid
 *                   example: "a1b2c3d4-e5f6-7890-1234-567890abcdef"
 *       400:
 *         description: Bad request, missing required fields or invalid data.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: CollectedByUserId is required
 *       404:
 *         description: Hunt, Pin, or User not found.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: Pin not found
 *       409:
 *         description: Conflict, pin already collected.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: Pin already collected
 *       500:
 *         description: Internal Server Error.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: Failed to collect pin
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ huntId: string; pinId: string }> }
) {
  if (request.headers.get('X-API-Key') !== process.env.API_KEY_SECRET) {
    console.error('Unauthorized pin collection attempt:', { timestamp: new Date().toISOString() });
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { huntId, pinId } = await params;
  const body = await request.json().catch(() => null);
  const userId: unknown = body?.collectedByUserId;
  if (typeof userId !== 'string' || !userId) {
    return NextResponse.json({ error: 'collectedByUserId is required' }, { status: 400 });
  }
  const location = parseLocation(body);
  const ip = readIpGeo(request.headers);

  try {
    const outcome = await prisma.$transaction(
      async (tx) => {
        const found = await tx.hunt.findUnique({ where: { id: huntId }, select: { mode: true } });
        if (!found) throw new HttpError(404, 'Hunt not found');

        // Serialise collects per hunt (private) or per player (global) so capacity,
        // player limits and completion cannot race.
        if (found.mode === 'PRIVATE_RACE') {
          await tx.$queryRaw`SELECT "id" FROM "Hunt" WHERE "id" = ${huntId}::uuid FOR UPDATE`;
        }
        const hunt = await tx.hunt.findUniqueOrThrow({ where: { id: huntId } });
        if (hunt.mode === 'PRIVATE_RACE' && hunt.isCompleted) {
          throw new HttpError(409, 'This hunt is over', { code: 'HUNT_OVER' });
        }
        if (isAwaitingStart(hunt)) {
          throw new HttpError(409, 'This hunt has not started yet', { code: 'HUNT_NOT_STARTED' });
        }
        const user = await tx.user.findUnique({ where: { id: userId } });
        if (!user) throw new HttpError(404, 'User not found');
        const pin = await tx.pin.findFirst({
          where: { id: pinId, huntId },
          include: { prizes: { select: { id: true, verificationLevel: true } } },
        });
        if (!pin) throw new HttpError(404, 'Pin not found in this hunt');

        const pinVerified = pin.prizes.some((p) => p.verificationLevel !== 'UNVERIFIED');
        if (pinVerified && hunt.creatorId === userId) {
          throw new HttpError(403, 'Hosts cannot claim their own verified prizes', {
            code: 'CREATOR_CANNOT_CLAIM_VERIFIED',
          });
        }

        // Collecting implies joining, so the participant cap cannot be skipped.
        const participation = await tx.huntParticipation.findUnique({
          where: { userId_huntId: { userId, huntId } },
        });
        if (!participation) {
          if (
            hunt.maxParticipants !== null &&
            (await tx.huntParticipation.count({ where: { huntId } })) >= hunt.maxParticipants
          ) {
            throw new HttpError(409, 'This hunt is full', {
              code: 'HUNT_FULL',
              maxParticipants: hunt.maxParticipants,
            });
          }
          await tx.huntParticipation.create({ data: { userId, huntId } });
        }
        if (hunt.mode !== 'PRIVATE_RACE') {
          await tx.$queryRaw`SELECT "id" FROM "HuntParticipation" WHERE "userId" = ${userId}::uuid AND "huntId" = ${huntId}::uuid FOR UPDATE`;
        }

        if (await tx.pinCollection.findUnique({ where: { pinId_userId: { pinId, userId } } })) {
          throw new HttpError(409, 'You already collected this pin', { code: 'ALREADY_COLLECTED_BY_USER' });
        }

        const limits = await tx.huntCollectionLimit.findMany({
          where: { huntId, objectType: { in: [pin.objectType, '*'] } },
        });
        for (const limit of limits) {
          if (limit.maxPerPlayer === null) continue;
          const held = await tx.pinCollection.count({
            where: { huntId, userId, ...(limit.objectType === '*' ? {} : { pin: { objectType: limit.objectType } }) },
          });
          if (held >= limit.maxPerPlayer) {
            throw new HttpError(409, 'You have reached your limit for this loot', {
              code: 'PLAYER_TYPE_LIMIT_REACHED',
              objectType: limit.objectType,
              maxPerPlayer: limit.maxPerPlayer,
            });
          }
        }

        const now = new Date();
        const hardReasons: string[] = [];
        let evaluation: ReturnType<typeof evaluateLocation> | null = null;
        const pinPoint = pin.lat !== null && pin.lng !== null ? { lat: Number(pin.lat), lng: Number(pin.lng) } : null;
        if (location) {
          const history = await tx.playerLocationLog.findMany({
            where: { userId, huntId },
            orderBy: { recordedAt: 'desc' },
            take: 3,
          });
          evaluation = evaluateLocation({
            sample: location,
            pin: pinPoint,
            history: history.map((h) => ({
              lat: Number(h.lat),
              lng: Number(h.lng),
              accuracyMeters: h.accuracyMeters,
              recordedAt: h.recordedAt,
            })),
            ip,
            now,
          });
          if (evaluation.reject) {
            throw new HttpError(422, evaluation.reject.message, { code: evaluation.reject.code });
          }
          hardReasons.push(...evaluation.hardReasons);
        } else if (pinPoint && pin.prizes.length) {
          hardReasons.push('missing_location');
        }

        if (pin.maxCollections === null) {
          await tx.pin.update({ where: { id: pinId }, data: { collectedCount: { increment: 1 } } });
        } else {
          const claimed = await tx.pin.updateMany({
            where: { id: pinId, collectedCount: { lt: pin.maxCollections } },
            data: { collectedCount: { increment: 1 } },
          });
          if (!claimed.count) throw new HttpError(409, 'Pin already collected', { code: 'PIN_EXHAUSTED' });
        }
        // Legacy single-claim fields hold the first collector.
        await tx.pin.updateMany({
          where: { id: pinId, collectedByUserId: null },
          data: { collectedByUserId: userId, collectedAt: now },
        });

        const collection = await tx.pinCollection.create({
          data: {
            pinId,
            huntId,
            userId,
            collectedAt: now,
            lat: location?.lat,
            lng: location?.lng,
            accuracyMeters: location?.accuracyMeters,
            distanceToPinFt: evaluation?.distanceToPinFt,
            computedSpeedMph: evaluation?.speedMph,
            ipCountry: ip.country,
            ipDistanceMiles: evaluation?.ipDistanceMiles,
            flaggedReason: hardReasons.join(',') || null,
          },
        });
        if (location) {
          await tx.playerLocationLog.create({
            data: {
              userId,
              huntId,
              eventType: 'COLLECT',
              lat: location.lat,
              lng: location.lng,
              accuracyMeters: location.accuracyMeters,
              ipLat: ip.lat,
              ipLng: ip.lng,
              ipCountry: ip.country,
              recordedAt: now,
            },
          });
        }

        let prize = null;
        for (let attempt = 0; attempt < 5 && !prize; attempt++) {
          const candidate = await tx.prize.findFirst({
            where: {
              pinId,
              status: 'AVAILABLE',
              claimedByUserId: null,
              OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
            },
            orderBy: { createdAt: 'asc' },
          });
          if (!candidate) break;
          // A missing location always holds the prize; other signals only hold real-money prizes.
          const held =
            hardReasons.includes('missing_location') ||
            (hardReasons.length > 0 &&
              (candidate.verificationLevel !== 'UNVERIFIED' || hunt.mode === 'GLOBAL_PERSISTENT'));
          const updated = await tx.prize.updateMany({
            where: { id: candidate.id, status: 'AVAILABLE', claimedByUserId: null },
            data: {
              claimedByUserId: userId,
              pinCollectionId: collection.id,
              claimedAt: now,
              status: held ? 'PENDING_REVIEW' : 'FULFILLED',
              fulfilledAt: held ? null : now,
              reviewNote: held ? hardReasons.join(',') : null,
            },
          });
          if (updated.count) prize = await tx.prize.findUniqueOrThrow({ where: { id: candidate.id } });
        }

        const completion = await finalizeHuntIfExhausted(tx, hunt, now);
        const after = await tx.pin.findUniqueOrThrow({
          where: { id: pinId },
          select: { collectedCount: true, maxCollections: true },
        });
        return { user, prize, completion, pin: after };
      },
      { maxWait: 10000, timeout: 20000 }
    );

    const { user, prize, completion, pin } = outcome;
    let claimedPrize = null;
    if (prize) {
      claimedPrize = {
        ...(await releasePrizeTo(prize, user)),
        revealToken: signPlayerToken('prize', prize.id, user.id),
      };
    }

    return NextResponse.json(
      {
        message: 'Pin collected successfully',
        pinId,
        collectedCount: pin.collectedCount,
        maxCollections: pin.maxCollections,
        remainingOnPin: pin.maxCollections === null ? null : pin.maxCollections - pin.collectedCount,
        ...completion,
        claimedPrize,
      },
      { status: 200 }
    );
  } catch (error) {
    if (error instanceof HttpError) {
      return NextResponse.json(error.body, { status: error.status });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return NextResponse.json(
        { error: 'You already collected this pin', code: 'ALREADY_COLLECTED_BY_USER' },
        { status: 409 }
      );
    }
    console.error('Error collecting pin:', error);
    return NextResponse.json({ error: 'Failed to collect pin' }, { status: 500 });
  }
}
