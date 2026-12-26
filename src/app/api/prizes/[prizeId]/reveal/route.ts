import { NextResponse, NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { verifyPlayerToken } from '@/lib/prize-crypto';
import { releasePrizeTo } from '@/lib/prizes/provider';

/**
 * @swagger
 * /api/prizes/{prizeId}/reveal:
 *   get:
 *     summary: Re-open a claimed prize
 *     description: Requires userId plus an X-Player-Token header (the hunt playerToken from joining, or the prize revealToken from collecting).
 *     responses:
 *       200:
 *         description: Prize details, including the code or claim link when fulfilled.
 *       403:
 *         description: Not the claimant.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ prizeId: string }> }
) {
  const { prizeId } = await params;
  const userId = request.nextUrl.searchParams.get('userId');
  const token = request.headers.get('X-Player-Token');
  const forbidden = () => NextResponse.json({ error: 'Not authorised to view this prize' }, { status: 403 });
  if (!userId || !token) return forbidden();

  try {
    const prize = await prisma.prize.findUnique({ where: { id: prizeId }, include: { claimedByUser: true } });
    if (!prize?.claimedByUser || prize.claimedByUserId !== userId) return forbidden();
    if (
      !verifyPlayerToken(token, 'prize', prize.id, userId) &&
      !verifyPlayerToken(token, 'hunt', prize.huntId, userId)
    ) {
      return forbidden();
    }
    return NextResponse.json(await releasePrizeTo(prize, prize.claimedByUser), {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    console.error('Error revealing prize:', error);
    return NextResponse.json({ error: 'Failed to load prize' }, { status: 500 });
  }
}
