import { NextResponse, NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { isAdminRequest } from '@/lib/adminAuth';
import { isAwaitingStart } from '@/lib/huntStart';

/**
 * @swagger
 * /api/hunts/{huntId}/start:
 *   post:
 *     summary: Start a waiting hunt now
 *     description: Reveals the loot for a manual or scheduled hunt. Needs X-Admin-Key.
 *     responses:
 *       200:
 *         description: Hunt started (or was already live).
 *       403:
 *         description: Admin key required.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ huntId: string }> }
) {
  if (!isAdminRequest(request)) {
    return NextResponse.json({ error: 'Admin key required' }, { status: 403 });
  }
  const { huntId } = await params;

  try {
    const hunt = await prisma.hunt.findUnique({ where: { id: huntId } });
    if (!hunt) return NextResponse.json({ error: 'Hunt not found' }, { status: 404 });
    if (isAwaitingStart(hunt)) {
      await prisma.hunt.update({ where: { id: huntId }, data: { startsAt: new Date() } });
    }
    return NextResponse.json({ started: true });
  } catch (error) {
    console.error('Error starting hunt:', error);
    return NextResponse.json({ error: 'Failed to start hunt' }, { status: 500 });
  }
}
