/**
 * Who this browser is when it hosts. There are no accounts yet, so the host's details and the
 * keys to the hunts they published live on their own device and are never read back from the server.
 */

import { generateUUID } from './webIdentity';

const PROFILE_KEY = 'loota_host_profile';
const HUNTS_KEY = 'loota_host_hunts';
const MAX_HUNTS = 30;

/** Shared with the admin dashboard, so unlocking it also unlocks host controls in that tab. */
export const ADMIN_KEY_STORAGE = 'loota_admin_access_key';

export interface HostProfile {
  id: string;
  name: string;
  phone: string;
  email: string;
}

export interface HostedHunt {
  id: string;
  name: string;
  createdAt: string;
  /** Missing when the server has no signing key; host actions then need the admin key. */
  token?: string;
}

function read<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(window.localStorage.getItem(key) ?? 'null') as T) ?? fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private browsing can refuse storage; the hunt still publishes.
  }
}

export function getHostProfile(): HostProfile {
  const saved = read<Partial<HostProfile>>(PROFILE_KEY, {});
  const profile = { id: saved.id || generateUUID(), name: saved.name ?? '', phone: saved.phone ?? '', email: saved.email ?? '' };
  if (!saved.id) write(PROFILE_KEY, profile);
  return profile;
}

export function saveHostProfile(update: Partial<Omit<HostProfile, 'id'>>) {
  write(PROFILE_KEY, { ...getHostProfile(), ...update });
}

export function getHostedHunts(): HostedHunt[] {
  const hunts = read<HostedHunt[]>(HUNTS_KEY, []);
  return Array.isArray(hunts) ? hunts : [];
}

export function rememberHostedHunt(hunt: HostedHunt) {
  write(HUNTS_KEY, [hunt, ...getHostedHunts().filter((h) => h.id !== hunt.id)].slice(0, MAX_HUNTS));
}

export function saveAdminKey(key: string) {
  try {
    if (key) window.sessionStorage.setItem(ADMIN_KEY_STORAGE, key);
    else window.sessionStorage.removeItem(ADMIN_KEY_STORAGE);
  } catch {
    // Without storage the key has to be typed again.
  }
}

export function getSavedAdminKey(): string {
  try {
    return window.sessionStorage.getItem(ADMIN_KEY_STORAGE) ?? '';
  } catch {
    return '';
  }
}

/** Proof sent with every host action. */
export function hostHeaders(huntId: string): Record<string, string> {
  const token = getHostedHunts().find((h) => h.id === huntId)?.token;
  const adminKey = getSavedAdminKey();
  return { ...(token && { 'X-Host-Token': token }), ...(adminKey && { 'X-Admin-Key': adminKey }) };
}

const OWNER_KEY = 'loota_owner_device';

export function isOwnerDevice(): boolean {
  return read<boolean>(OWNER_KEY, false);
}

export function markOwnerDevice() {
  write(OWNER_KEY, true);
}
