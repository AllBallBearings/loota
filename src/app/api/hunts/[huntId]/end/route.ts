import { NextResponse, NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { canManageHunt } from '@/lib/adminAuth';
import { finalizeHuntIfExhausted } from '@/lib/prizes/completion';

/**
 * @swagger
 * /api/hunts/{huntId}/end:
 *   post:
 *     summary: End a private hunt early
 *     description: Completes the hunt, awards grand prizes and unlocks codes, even with loot left over. Needs X-Admin-Key.
 *     responses:
 *       200:
 *         description: Hunt ended (or was already over).
 *       403:
 *         description: Host token or admin key required.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ huntId: string }> }
) {
  const { huntId } = await params;

  try {
    const target = await prisma.hunt.findUnique({ where: { id: huntId }, select: { id: true, creatorId: true } });
    if (!target) return NextResponse.json({ error: 'Hunt not found' }, { status: 404 });
    if (!canManageHunt(request, target)) {
      return NextResponse.json({ error: 'Only the host can end this hunt' }, { status: 403 });
    }
    const result = await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Hunt" WHERE "id" = ${huntId}::uuid FOR UPDATE`;
        const hunt = await tx.hunt.findUnique({ where: { id: huntId } });
        if (!hunt || hunt.mode !== 'PRIVATE_RACE') return null;
        return finalizeHuntIfExhausted(tx, hunt, new Date(), { force: true });
      },
      { maxWait: 10000, timeout: 20000 }
    );
    if (!result) return NextResponse.json({ error: 'Private hunt not found' }, { status: 404 });
    return NextResponse.json(result);
  } catch (error) {
    console.error('Error ending hunt:', error);
    return NextResponse.json({ error: 'Failed to end hunt' }, { status: 500 });
  }
}
