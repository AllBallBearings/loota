import { NextRequest } from 'next/server';
import { POST as collect } from '@/app/api/hunts/[huntId]/pins/[pinId]/collect/route';
import { withServerApiKey } from '@/lib/internalProxy';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ huntId: string; pinId: string }> }
) {
  return collect(withServerApiKey(request, await request.text()), context);
}
