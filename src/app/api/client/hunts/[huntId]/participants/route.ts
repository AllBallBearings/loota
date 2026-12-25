import { NextResponse, NextRequest } from 'next/server';
import { POST as join } from '@/app/api/hunts/[huntId]/participants/route';
import { withServerApiKey } from '@/lib/internalProxy';

export async function POST(request: NextRequest, context: { params: Promise<{ huntId: string }> }) {
  return join(withServerApiKey(request, await request.text()), context);
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ huntId: string }> }
) {
  try {
    const { huntId } = await params;
    const userId = request.nextUrl.searchParams.get('userId');

    const targetUrl = request.nextUrl.clone();
    targetUrl.pathname = `/api/hunts/${huntId}/participants`;
    targetUrl.search = userId ? `?userId=${encodeURIComponent(userId)}` : '';

    const response = await fetch(targetUrl.toString(), {
      method: 'DELETE',
      headers: {
        'X-API-Key': process.env.API_KEY_SECRET || '',
      },
    });

    const data = await response.json();
    return NextResponse.json(data, { status: response.status });
  } catch (error) {
    console.error('Error in client participants DELETE proxy:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
