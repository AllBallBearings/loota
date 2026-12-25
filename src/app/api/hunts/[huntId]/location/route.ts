import { NextResponse, NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { parseLocation, readIpGeo } from '@/lib/anti-spoof';

const MIN_INTERVAL_MS = 10000;

/**
 * @swagger
 * /api/hunts/{huntId}/location:
 *   post:
 *     summary: Record a player location heartbeat
 *     description: Body is { userId, lat, lng, accuracyMeters }. The player must have joined the hunt.
 *     responses:
 *       204:
 *         description: Recorded (or ignored because one was recorded very recently).
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ huntId: string }> }
) {
  if (request.headers.get('X-API-Key') !== process.env.API_KEY_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const { huntId } = await params;
  const body = await request.json().catch(() => null);
  const location = parseLocation(body);
  const userId: unknown = body?.userId;
  if (!location || typeof userId !== 'string') {
    return NextResponse.json({ error: 'userId, lat and lng are required' }, { status: 400 });
  }

  try {
    const joined = await prisma.huntParticipation.findUnique({
      where: { userId_huntId: { userId, huntId } },
    });
    if (!joined) return NextResponse.json({ error: 'Player is not in this hunt' }, { status: 404 });

    const recent = await prisma.playerLocationLog.findFirst({
      where: { userId, huntId, recordedAt: { gt: new Date(Date.now() - MIN_INTERVAL_MS) } },
      select: { id: true },
    });
    if (!recent) {
      const ip = readIpGeo(request.headers);
      await prisma.playerLocationLog.create({
        data: {
          userId,
          huntId,
          eventType: 'HEARTBEAT',
          lat: location.lat,
          lng: location.lng,
          accuracyMeters: location.accuracyMeters,
          ipLat: ip.lat,
          ipLng: ip.lng,
          ipCountry: ip.country,
        },
      });
    }
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    console.error('Error recording heartbeat:', error);
    return NextResponse.json({ error: 'Failed to record location' }, { status: 500 });
  }
}
