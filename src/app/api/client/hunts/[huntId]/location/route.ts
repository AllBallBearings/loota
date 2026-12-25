import { NextRequest } from 'next/server';
import { POST as heartbeat } from '@/app/api/hunts/[huntId]/location/route';
import { withServerApiKey } from '@/lib/internalProxy';

export async function POST(request: NextRequest, context: { params: Promise<{ huntId: string }> }) {
  return heartbeat(withServerApiKey(request, await request.text()), context);
}
