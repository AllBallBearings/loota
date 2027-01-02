/**
 * Persistent browser-side player identity for Loota Mobile Web AR.
 * Mirrors loota-mobile's UIDevice.vendorId + @AppStorage identity lifecycle
 * so web players seamlessly share the same User / HuntParticipation / Pin models.
 */

export interface StoredWebPlayer {
  deviceId: string;
  userId: string | null;
  name: string;
  phone: string;
}

import type { ClaimedPrize } from '@/types/hunt';

const STORAGE_KEYS = {
  deviceId: 'loota_web_device_id',
  userId: 'loota_web_user_id',
  name: 'loota_web_user_name',
  phone: 'loota_web_user_phone',
  collectedPins: 'loota_web_collected_pins',
} as const;

export function generateUUID(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function cleanPhoneDigits(input: string): string {
  return input.replace(/\D/g, '').slice(0, 10);
}

export function isValidUSPhone(input: string): boolean {
  return cleanPhoneDigits(input).length === 10;
}

export function formatUSPhone(input: string): string {
  const digits = cleanPhoneDigits(input);
  if (digits.length === 0) return '';
  if (digits.length <= 3) return `(${digits}`;
  if (digits.length <= 6) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6, 10)}`;
}

export function getOrCreateWebPlayer(): StoredWebPlayer {
  if (typeof window === 'undefined') {
    return { deviceId: '', userId: null, name: '', phone: '' };
  }

  let deviceId = window.localStorage.getItem(STORAGE_KEYS.deviceId);
  if (!deviceId) {
    deviceId = `web-${generateUUID()}`;
    window.localStorage.setItem(STORAGE_KEYS.deviceId, deviceId);
  }

  return {
    deviceId,
    userId: window.localStorage.getItem(STORAGE_KEYS.userId),
    name: window.localStorage.getItem(STORAGE_KEYS.name) || '',
    phone: window.localStorage.getItem(STORAGE_KEYS.phone) || '',
  };
}

export function saveWebPlayer(update: Partial<StoredWebPlayer>): StoredWebPlayer {
  const current = getOrCreateWebPlayer();
  const next: StoredWebPlayer = {
    deviceId: update.deviceId ?? current.deviceId,
    userId: update.userId !== undefined ? update.userId : current.userId,
    name: update.name !== undefined ? update.name : current.name,
    phone: update.phone !== undefined ? update.phone : current.phone,
  };

  if (typeof window !== 'undefined') {
    window.localStorage.setItem(STORAGE_KEYS.deviceId, next.deviceId);
    if (next.userId) {
      window.localStorage.setItem(STORAGE_KEYS.userId, next.userId);
    }
    window.localStorage.setItem(STORAGE_KEYS.name, next.name);
    window.localStorage.setItem(STORAGE_KEYS.phone, next.phone);
  }
  return next;
}

/**
 * Looks up an existing backend user by browser deviceId, or registers / updates them.
 */
export async function syncWebPlayerWithBackend(params: {
  name: string;
  phone: string;
}): Promise<StoredWebPlayer> {
  const stored = getOrCreateWebPlayer();
  const trimmedName = params.name.trim() || 'Anonymous';
  const cleanedPhone = cleanPhoneDigits(params.phone);

  // 1. If we don't have a cached userId, check if deviceId already exists in DB
  let userId = stored.userId;
  if (!userId) {
    try {
      const lookupRes = await fetch(
        `/api/users?deviceId=${encodeURIComponent(stored.deviceId)}`
      );
      if (lookupRes.ok) {
        const lookupData = await lookupRes.json();
        const users = Array.isArray(lookupData) ? lookupData : lookupData?.users;
        if (Array.isArray(users) && users.length > 0 && users[0]?.id) {
          userId = users[0].id;
        }
      }
    } catch (err) {
      console.warn('[webIdentity] Device lookup failed, continuing to register:', err);
    }
  }

  // 2. Register if still no userId
  if (!userId) {
    const regRes = await fetch('/api/users/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: trimmedName,
        phone: cleanedPhone || undefined,
        deviceId: stored.deviceId,
      }),
    });

    const regData = await regRes.json();
    if (!regRes.ok) {
      // Handle phone uniqueness conflict gracefully by retrying without phone on user record
      // (phone is still stored on HuntParticipation.participantPhone)
      if (regRes.status === 409) {
        const fallbackRes = await fetch('/api/users/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: trimmedName,
            deviceId: stored.deviceId,
          }),
        });
        const fallbackData = await fallbackRes.json();
        if (!fallbackRes.ok) {
          throw new Error(fallbackData.error || fallbackData.message || 'Registration failed');
        }
        userId = fallbackData.userId || fallbackData.existingUser?.id;
      } else {
        throw new Error(regData.error || regData.message || 'Registration failed');
      }
    } else {
      userId = regData.userId || regData.existingUser?.id;
    }
  } else {
    // 3. Update name/phone on existing user record (best-effort)
    try {
      await fetch('/api/users', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId: stored.deviceId,
          name: trimmedName,
          phone: cleanedPhone || undefined,
        }),
      });
    } catch (err) {
      console.warn('[webIdentity] User update failed (non-fatal):', err);
    }
  }

  if (!userId) {
    throw new Error('Could not establish player user ID.');
  }

  return saveWebPlayer({
    userId,
    name: trimmedName,
    phone: cleanedPhone,
  });
}

const tokenKey = (huntId: string) => `loota_web_player_token_${huntId}`;

export interface WebLocation {
  lat: number;
  lng: number;
  accuracyMeters?: number;
}

export async function joinHuntAsWebPlayer(params: {
  huntId: string;
  userId: string;
  phone?: string;
  location?: WebLocation;
}): Promise<{ joined: boolean; rejoined: boolean }> {
  const res = await fetch(`/api/client/hunts/${params.huntId}/participants`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      userId: params.userId,
      participantPhone: params.phone ? cleanPhoneDigits(params.phone) : undefined,
      ...params.location,
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (res.status === 409) {
    if (data.code === 'HUNT_FULL') throw new Error(`This hunt is full (${data.maxParticipants} players).`);
    return { joined: true, rejoined: true };
  }

  if (!res.ok) {
    throw new Error(data.error || data.message || 'Failed to join hunt');
  }

  if (data.playerToken) window.localStorage.setItem(tokenKey(params.huntId), data.playerToken);
  return { joined: true, rejoined: false };
}

export async function collectPinAsWebPlayer(params: {
  huntId: string;
  pinId: string;
  userId: string;
  location?: WebLocation;
}): Promise<{
  collected: boolean;
  alreadyCollected: boolean;
  /** Set when the server refused for a reason the player should read. */
  refusal?: string;
  huntCompleted?: boolean;
  winnerId?: string | null;
  remainingPins?: number;
  claimedPrize?: ClaimedPrize | null;
}> {
  const res = await fetch(
    `/api/client/hunts/${params.huntId}/pins/${params.pinId}/collect`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ collectedByUserId: params.userId, ...params.location }),
    }
  );

  const data = await res.json().catch(() => ({}));
  if (res.status === 409 && (!data.code || data.code === 'PIN_EXHAUSTED' || data.code === 'ALREADY_COLLECTED_BY_USER')) {
    return { collected: false, alreadyCollected: true };
  }
  if (res.status === 409 || res.status === 422 || res.status === 403) {
    return { collected: false, alreadyCollected: false, refusal: data.error || 'Could not collect that loot' };
  }
  if (!res.ok) {
    throw new Error(data.error || data.message || 'Failed to collect loot');
  }

  return {
    collected: true,
    alreadyCollected: false,
    huntCompleted: data.huntCompleted,
    winnerId: data.winnerId,
    remainingPins: data.remainingPins,
    claimedPrize: data.claimedPrize,
  };
}

export async function fetchMyPrizes(huntId: string, userId: string): Promise<ClaimedPrize[]> {
  const token = window.localStorage.getItem(tokenKey(huntId));
  if (!token) return [];
  const res = await fetch(`/api/hunts/${huntId}/my-prizes?userId=${encodeURIComponent(userId)}`, {
    headers: { 'X-Player-Token': token },
  });
  return res.ok ? res.json() : [];
}

export async function sendHeartbeat(huntId: string, userId: string, location: WebLocation): Promise<void> {
  await fetch(`/api/client/hunts/${huntId}/location`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId, ...location }),
  });
}
