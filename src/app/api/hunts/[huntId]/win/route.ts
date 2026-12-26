import { NextResponse, NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { finalizeHuntIfExhausted } from '@/lib/prizes/completion';

/**
 * @swagger
 * /api/hunts/{huntId}/win:
 *   post:
 *     summary: Notify the server of a hunt win
 *     description: Records a user as the winner of a specific hunt.
 *     parameters:
 *       - in: path
 *         name: huntId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *         description: The ID of the hunt that was won.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - userId
 *               - timestamp
 *               - proofOfWin
 *             properties:
 *               userId:
 *                 type: string
 *                 format: uuid
 *                 description: The ID of the user who won the hunt.
 *               timestamp:
 *                 type: string
 *                 format: date-time
 *                 description: The timestamp when the win occurred.
 *               proofOfWin:
 *                 type: object
 *                 description: Data to validate the win (e.g., coordinates, collected items).
 *                 example:
 *                   latitude: 34.052235
 *                   longitude: -118.243683
 *     responses:
 *       200:
 *         description: Win recorded successfully.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: Win recorded successfully
 *                 hunt:
 *                   type: object
 *                   description: The updated hunt object.
 *       400:
 *         description: Bad request, missing required fields.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: Missing required fields
 *       403:
 *         description: Forbidden, invalid win proof.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: Invalid win proof
 *       500:
 *         description: 'Internal server error.'
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: Failed to record win
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ huntId: string }> }
) {
  if (request.headers.get('X-API-Key') !== process.env.API_KEY_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { huntId } = await params;
  const { userId } = await request.json().catch(() => ({ userId: null }));
  if (!userId) {
    return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
  }

  try {
    // The winner is derived only from recorded collections; client claims are ignored.
    const state = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Hunt" WHERE "id" = ${huntId}::uuid FOR UPDATE`;
      const hunt = await tx.hunt.findUnique({ where: { id: huntId } });
      return hunt ? finalizeHuntIfExhausted(tx, hunt, new Date()) : null;
    });
    if (!state) return NextResponse.json({ error: 'Hunt not found' }, { status: 404 });
    if (!state.huntCompleted || state.winnerId !== userId) {
      return NextResponse.json({ error: 'This player has not won the hunt' }, { status: 403 });
    }

    const hunt = await prisma.hunt.findUniqueOrThrow({
      where: { id: huntId },
      include: { participants: { where: { userId }, include: { user: true } } },
    });
    await prisma.huntParticipation.updateMany({ where: { huntId }, data: { notifiedOfCompletion: true } });

    return NextResponse.json(
      {
        message: 'Hunt completed successfully',
        winnerId: state.winnerId,
        hunt,
        creatorContactInfo: {
          preferred: hunt.preferredContactMethod,
          phone: hunt.creatorPhone,
          email: hunt.creatorEmail,
        },
        winnerContactInfo: {
          phone: hunt.participants[0]?.participantPhone,
          name: hunt.participants[0]?.user.name,
        },
      },
      { status: 200 }
    );
  } catch (error) {
    console.error('Error recording win:', error);
    return NextResponse.json({ error: 'Failed to record win' }, { status: 500 });
  }
}
