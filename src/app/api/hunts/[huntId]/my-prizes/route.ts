import { NextResponse, NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { verifyPlayerToken } from '@/lib/prize-crypto';
import { releasePrizeTo } from '@/lib/prizes/provider';

/**
 * @swagger
 * /api/hunts/{huntId}/my-prizes:
 *   get:
 *     summary: List the prizes a player has claimed in a hunt
 *     description: Requires userId plus the X-Player-Token issued when joining.
 *     responses:
 *       200:
 *         description: The player's prizes.
 *       403:
 *         description: Invalid token.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ huntId: string }> }
) {
  const { huntId } = await params;
  const userId = request.nextUrl.searchParams.get('userId');
  if (!userId || !verifyPlayerToken(request.headers.get('X-Player-Token'), 'hunt', huntId, userId)) {
    return NextResponse.json({ error: 'Not authorised to view these prizes' }, { status: 403 });
  }

  try {
    const prizes = await prisma.prize.findMany({
      where: { huntId, claimedByUserId: userId },
      include: { claimedByUser: true },
      orderBy: { claimedAt: 'asc' },
    });
    const released = await Promise.all(prizes.map((p) => releasePrizeTo(p, p.claimedByUser!)));
    return NextResponse.json(released, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Error listing prizes:', error);
    return NextResponse.json({ error: 'Failed to load prizes' }, { status: 500 });
  }
}
