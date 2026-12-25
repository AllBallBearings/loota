import { NextResponse, NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { isAdminRequest } from '@/lib/adminAuth';
import { resetHuntProgress } from '@/lib/prizes/reset';
import { HttpError } from '@/lib/prizes/rules';

/**
 * @swagger
 * /api/hunts/{huntId}/reset:
 *   post:
 *     summary: Reset a hunt
 *     description: Resets a specific hunt by its ID. Can clear participants, reset pins, or both.
 *     parameters:
 *       - in: path
 *         name: huntId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *         description: The ID of the hunt to reset.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               userId:
 *                 type: string
 *                 format: uuid
 *                 description: The ID of the user requesting the reset (must be the hunt creator).
 *               resetPins:
 *                 type: boolean
 *                 description: Whether to reset all collected pins for the hunt.
 *               clearParticipants:
 *                 type: boolean
 *                 description: Whether to clear all participants from the hunt.
 *     responses:
 *       200:
 *         description: Hunt reset successfully.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: Hunt reset successfully
 *       400:
 *         description: Bad request, hunt ID is missing or invalid parameters.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: Hunt ID is required
 *       403:
 *         description: Forbidden - Only the hunt creator can reset the hunt.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: Only the hunt creator can reset this hunt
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
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ huntId: string }> }
) {
  try {
    const { huntId } = await params;
    const { resetPins, clearParticipants, userId } = await request.json();

    if (!huntId) {
      return NextResponse.json({ message: 'Hunt ID is required' }, { status: 400 });
    }

    if (!userId) {
      return NextResponse.json({ message: 'User ID is required' }, { status: 400 });
    }

    if (typeof resetPins !== 'boolean' || typeof clearParticipants !== 'boolean') {
      return NextResponse.json({ message: 'Invalid parameters: resetPins and clearParticipants must be booleans.' }, { status: 400 });
    }

    const existingHunt = await prisma.hunt.findUnique({
      where: { id: huntId },
      include: { creator: true },
    });

    if (!existingHunt) {
      return NextResponse.json({ message: 'Hunt not found' }, { status: 404 });
    }

    // Only allow the hunt creator to reset the hunt
    if (existingHunt.creatorId !== userId) {
      return NextResponse.json({ message: 'Only the hunt creator can reset this hunt' }, { status: 403 });
    }

    // Every web visitor shares the creator ID, so prize hunts also need the admin key.
    if (!isAdminRequest(request) && (await prisma.prize.count({ where: { huntId } }))) {
      return NextResponse.json({ message: 'Admin key required to reset a prize hunt' }, { status: 403 });
    }

    await prisma.$transaction(async (tx) => {
      if (resetPins) await resetHuntProgress(tx, huntId);
      if (clearParticipants) await tx.huntParticipation.deleteMany({ where: { huntId } });
    });

    let message = 'Hunt reset successfully';
    if (resetPins && clearParticipants) {
      message = 'Hunt reset successfully - loot and looters cleared';
    } else if (resetPins) {
      message = 'Loot reset successfully';
    } else if (clearParticipants) {
      message = 'Looters cleared successfully';
    }

    return NextResponse.json({ message }, { status: 200 });
  } catch (error) {
    if (error instanceof HttpError) {
      return NextResponse.json(error.body, { status: error.status });
    }
    console.error('Error resetting hunt:', error);
    return NextResponse.json({ message: 'Internal Server Error' }, { status: 500 });
  }
}
