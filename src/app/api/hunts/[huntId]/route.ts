import { isAwaitingStart } from '@/lib/huntStart';
import { isAdminRequest } from '@/lib/adminAuth';
import { NextResponse, NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';

type PrizeRow = {
  pinId: string | null;
  title: string;
  brand: string | null;
  verificationLevel: string;
  status: string;
};

function summarizePrizes(rows: PrizeRow[]) {
  const groups = new Map<string, Omit<PrizeRow, 'status'> & { totalCount: number; availableCount: number }>();
  for (const { status, ...row } of rows) {
    const key = JSON.stringify(row);
    const group = groups.get(key) ?? { ...row, totalCount: 0, availableCount: 0 };
    group.totalCount += 1;
    if (status === 'AVAILABLE') group.availableCount += 1;
    groups.set(key, group);
  }
  return [...groups.values()];
}

/**
 * @swagger
 * /api/hunts/{huntId}:
 *   get:
 *     summary: Retrieve a specific hunt
 *     description: Returns details of a single hunt by its ID, including its pins and participants.
 *     parameters:
 *       - in: path
 *         name: huntId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *         description: The ID of the hunt to retrieve.
 *     responses:
 *       200:
 *         description: Details of the hunt.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 id:
 *                   type: string
 *                   format: uuid
 *                 name:
 *                   type: string
 *                   description: Optional name for the hunt
 *                 type:
 *                   type: string
 *                 proximityRadiusFt:
 *                   type: number
 *                   format: float
 *                 createdAt:
 *                   type: string
 *                   format: date-time
 *                 updatedAt:
 *                   type: string
 *                   format: date-time
 *                 pins:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       id:
 *                         type: string
 *                         format: uuid
 *                       huntId:
 *                         type: string
 *                         format: uuid
 *                       lat:
 *                         type: number
 *                         format: float
 *                       lng:
 *                         type: number
 *                         format: float
 *                       distanceFt:
 *                         type: number
 *                         format: float
 *                       directionStr:
 *                         type: string
 *                       x:
 *                         type: number
 *                         format: float
 *                       y:
 *                         type: number
 *                         format: float
 *                       objectType:
 *                         type: string
 *                         description: Type of loot object (coin, giftCard, etc.)
 *                       collectedByUserId:
 *                         type: string
 *                         format: uuid
 *                       collectedByUser:
 *                         type: object
 *                         properties:
 *                           id:
 *                             type: string
 *                             format: uuid
 *                           name:
 *                             type: string
 *                       collectedAt:
 *                         type: string
 *                         format: date-time
 *                       createdAt:
 *                         type: string
 *                         format: date-time
 *                 participants:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       id:
 *                         type: string
 *                         format: uuid
 *                       userId:
 *                         type: string
 *                         format: uuid
 *                       huntId:
 *                         type: string
 *                         format: uuid
 *                       joinedAt:
 *                         type: string
 *                         format: date-time
 *                       user:
 *                         type: object
 *                         properties:
 *                           id:
 *                             type: string
 *                             format: uuid
 *                           name:
 *                             type: string
 *       400:
 *         description: Bad request, hunt ID is missing.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: Hunt ID is required
 *       404:
 *         description: Hunt not found.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: Hunt not found
 *       500:
 *         description: Internal Server Error.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: Internal Server Error
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ huntId: string }> }
) {
  try {
    const apiKey = request.headers.get('X-API-Key');
    if (apiKey !== process.env.API_KEY_SECRET) {
      return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    const { huntId } = await params;
    const requesterId = request.nextUrl.searchParams.get('userId');

    if (!huntId) {
      return NextResponse.json({ message: 'Hunt ID is required' }, { status: 400 });
    }

    const hunt = await prisma.hunt.findUnique({
      where: {
        id: huntId,
      },
      select: {
        id: true,
        name: true,
        type: true,
        proximityRadiusFt: true,
        createdAt: true,
        updatedAt: true,
        creatorId: true,
        winnerId: true,
        isCompleted: true,
        completedAt: true,
        creatorPhone: true,
        creatorEmail: true,
        preferredContactMethod: true,
        mode: true,
        prizeTier: true,
        maxParticipants: true,
        manualStart: true,
        startsAt: true,
        hostNote: true,
        hideCardBrands: true,
        collectionLimits: { select: { objectType: true, maxPerPlayer: true } },
        // Explicit select: encryptedPayload must never leave the server here.
        prizes: {
          select: { pinId: true, title: true, brand: true, verificationLevel: true, status: true },
        },
        pins: {
          select: {
            id: true,
            huntId: true,
            lat: true,
            lng: true,
            distanceFt: true,
            directionStr: true,
            x: true,
            y: true,
            objectType: true,
            cardBrand: true,
            order: true,
            collectedByUserId: true,
            collectedAt: true,
            createdAt: true,
            maxCollections: true,
            collectedCount: true,
            collections: {
              select: { userId: true, collectedAt: true, user: { select: { name: true } } },
              orderBy: { collectedAt: 'asc' },
            },
            collectedByUser: {
              select: {
                id: true,
                name: true,
              },
            },
          },
          orderBy: {
            order: 'asc',
          },
        },
        participants: {
          select: {
            id: true,
            userId: true,
            huntId: true,
            joinedAt: true,
            user: {
              select: {
                id: true,
                name: true,
                phone: true,
                email: true,
              },
            },
          },
        },
        creator: {
          select: {
            id: true,
            name: true,
          },
        },
        winner: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });

    if (!hunt) {
      return NextResponse.json({ message: 'Hunt not found' }, { status: 404 });
    }

    // Determine if requester should see contact information
    const isCreator = requesterId === hunt.creatorId;
    const isWinner = requesterId === hunt.winnerId;
    const isCompleted = hunt.isCompleted;

    // Loot locations are not sent to anyone until the hunt starts.
    const now = new Date();
    const awaitingStart = !hunt.isCompleted && isAwaitingStart(hunt, now);

    // Manually convert Decimal fields to numbers for frontend compatibility
    const processedHunt = {
      ...hunt,
      awaitingStart,
      startsInMs: awaitingStart && hunt.startsAt ? hunt.startsAt.getTime() - now.getTime() : null,
      pinCount: hunt.pins.length,
      pins: (awaitingStart ? [] : hunt.pins).map(pin => ({
        ...pin,
        // A surprise hunt never sends the card type to anyone's browser.
        cardBrand: hunt.hideCardBrands ? null : pin.cardBrand,
        lat: pin.lat ? Number(pin.lat) : undefined,
        lng: pin.lng ? Number(pin.lng) : undefined,
        distanceFt: pin.distanceFt ? Number(pin.distanceFt) : undefined,
        x: pin.x ? Number(pin.x) : undefined,
        y: pin.y ? Number(pin.y) : undefined,
        objectType: pin.objectType || 'coin',
        isExhausted: pin.maxCollections !== null && pin.collectedCount >= pin.maxCollections,
        collectedByCurrentUser: pin.collections.some((c) => c.userId === requesterId),
        collections: pin.collections.map((c) => ({
          userId: c.userId,
          name: c.user.name,
          collectedAt: c.collectedAt,
        })),
      })),
      prizes: summarizePrizes(
        // Titles often name the retailer or amount, so they are masked too.
        hunt.hideCardBrands
          ? hunt.prizes.map((prize) => ({
              ...prize,
              brand: null,
              title: prize.pinId ? 'Gift Card' : 'Grand Prize Gift Card',
            }))
          : hunt.prizes
      ),
      winnerContact: undefined as { name?: string; phone?: string; email?: string } | undefined,
      creatorContact: undefined as { name?: string; preferred?: string; phone?: string; email?: string } | undefined,
    };

    // Add contact information based on authorization and hunt completion
    if (isCompleted && isCreator && hunt.winnerId) {
      // Creator can see winner's contact info for completed hunts
      const winnerUser = hunt.participants.find(p => p.userId === hunt.winnerId)?.user;
      processedHunt.winnerContact = {
        name: winnerUser?.name,
        phone: winnerUser?.phone || undefined,
        email: winnerUser?.email || undefined,
      };
    }

    if (isCompleted && isWinner) {
      // Winner can see creator's preferred contact info for completed hunts
      processedHunt.creatorContact = {
        name: hunt.creator?.name,
        preferred: hunt.preferredContactMethod || undefined,
        phone: hunt.preferredContactMethod === 'phone' ? (hunt.creatorPhone || undefined) : undefined,
        email: hunt.preferredContactMethod === 'email' ? (hunt.creatorEmail || undefined) : undefined,
      };
    }

    // Remove sensitive contact fields from the main response
    delete (processedHunt as Record<string, unknown>).creatorPhone;
    delete (processedHunt as Record<string, unknown>).creatorEmail;
    delete (processedHunt as Record<string, unknown>).preferredContactMethod;

    // Remove participant contact info unless authorized
    if (!isCreator || !isCompleted) {
      processedHunt.participants = hunt.participants.map(p => ({
        ...p,
        user: {
          ...p.user,
          phone: null,
          email: null,
        },
      }));
    }

    return NextResponse.json(processedHunt, { status: 200 });
  } catch (error) {
    console.error('Error retrieving hunt:', error);
    return NextResponse.json({ message: 'Internal Server Error' }, { status: 500 });
  }
}

/**
 * @swagger
 * /api/hunts/{huntId}:
 *   delete:
 *     summary: Delete a hunt
 *     description: Deletes a specific hunt by its ID. This operation is irreversible.
 *     parameters:
 *       - in: path
 *         name: huntId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *         description: The ID of the hunt to delete.
 *     responses:
 *       200:
 *         description: Hunt deleted successfully.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: Hunt deleted successfully
 *       400:
 *         description: Bad request, hunt ID is missing.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: Hunt ID is required
 *       404:
 *         description: Hunt not found.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: Hunt not found
 *       500:
 *         description: Internal Server Error.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: Internal Server Error
 */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ huntId: string }> }
) {
  try {
    const { huntId } = await params;

    if (!huntId) {
      return NextResponse.json({ message: 'Hunt ID is required' }, { status: 400 });
    }

    const existingHunt = await prisma.hunt.findUnique({
      where: { id: huntId },
    });

    if (!existingHunt) {
      return NextResponse.json({ message: 'Hunt not found' }, { status: 404 });
    }

    if (!isAdminRequest(request) && (await prisma.prize.count({ where: { huntId } }))) {
      return NextResponse.json({ message: 'Admin key required to delete a prize hunt' }, { status: 403 });
    }

    await prisma.hunt.delete({
      where: { id: huntId },
    });

    return NextResponse.json({ message: 'Hunt deleted successfully' }, { status: 200 });
  } catch (error) {
    console.error('Error deleting hunt:', error);
    return NextResponse.json({ message: 'Internal Server Error' }, { status: 500 });
  }
}
