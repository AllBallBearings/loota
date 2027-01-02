import { NextRequest } from 'next/server';
import { verifyPlayerToken } from './prize-crypto';

/**
 * Server-side admin key gate: requests must pass an X-Admin-Key header matching
 * ADMIN_ACCESS_KEY. Without a configured key, admin routes are open in local
 * development and closed in production, where they expose phone numbers and emails.
 */
export function verifyAdminAccess(request: NextRequest): {
  authorized: boolean;
  protectedMode: boolean;
} {
  const configuredKey = process.env.ADMIN_ACCESS_KEY?.trim();
  if (!configuredKey) {
    return { authorized: process.env.NODE_ENV !== 'production', protectedMode: false };
  }

  const providedKey = request.headers.get('x-admin-key')?.trim() ?? '';
  return {
    authorized: providedKey.length > 0 && providedKey === configuredKey,
    protectedMode: true,
  };
}

export function isAdminRequest(request: NextRequest): boolean {
  return verifyAdminAccess(request).authorized;
}

/**
 * True for the platform owner and for whoever published the hunt. Creator IDs are public,
 * so a host proves themselves with the X-Host-Token they received when publishing.
 */
export function canManageHunt(request: NextRequest, hunt: { id: string; creatorId: string | null }): boolean {
  return (
    isAdminRequest(request) ||
    (hunt.creatorId !== null &&
      verifyPlayerToken(request.headers.get('x-host-token'), 'host', hunt.id, hunt.creatorId))
  );
}
