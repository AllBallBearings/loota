import { NextRequest } from 'next/server';

/**
 * Runs an API-key protected handler in-process for a browser request. A network
 * self-fetch would replace the player's IP geolocation headers with the server's.
 */
export function withServerApiKey(request: NextRequest, body?: string): NextRequest {
  const headers = new Headers(request.headers);
  headers.set('X-API-Key', process.env.API_KEY_SECRET || '');
  headers.delete('content-length');
  return new NextRequest(request.url, { method: request.method, headers, body });
}
