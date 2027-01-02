import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'crypto';

/** Server-only. Never import from client components. */

export interface PrizePayload {
  code?: string;
  pin?: string;
  claimUrl?: string;
  notes?: string;
}

const VERSION = 'v1';

export function hasPrizeKey(): boolean {
  return readKey() !== null;
}

function readKey(): Buffer | null {
  const raw = process.env.PRIZE_ENCRYPTION_KEY?.trim();
  if (!raw) return null;
  const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  return key.length === 32 ? key : null;
}

function requireKey(): Buffer {
  const key = readKey();
  if (!key) throw new Error('PRIZE_ENCRYPTION_KEY must be set to 32 bytes (base64 or hex).');
  return key;
}

/** Format: v1:<iv>:<authTag>:<ciphertext>, all base64. */
export function encryptPrizePayload(payload: PrizePayload): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', requireKey(), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return [VERSION, iv, cipher.getAuthTag(), data]
    .map((part) => (typeof part === 'string' ? part : part.toString('base64')))
    .join(':');
}

export function decryptPrizePayload(encrypted: string): PrizePayload {
  const [version, iv, tag, data] = encrypted.split(':');
  if (version !== VERSION || !iv || !tag || !data) throw new Error('Unsupported prize payload format');
  const decipher = createDecipheriv('aes-256-gcm', requireKey(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  const plain = Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]);
  return JSON.parse(plain.toString('utf8')) as PrizePayload;
}

/** 'host' proves the browser that published a hunt; the other two belong to players. */
type TokenScope = 'hunt' | 'prize' | 'host';

/**
 * User IDs are visible in public hunt payloads, so they cannot authorise a reveal.
 * These signed tokens are only handed to the player at join / claim time.
 */
export function signPlayerToken(scope: TokenScope, id: string, userId: string): string | undefined {
  const key = readKey();
  if (!key) return undefined;
  return createHmac('sha256', key).update(`${scope}:${id}:${userId}`).digest('base64url');
}

export function verifyPlayerToken(
  token: string | null | undefined,
  scope: TokenScope,
  id: string,
  userId: string
): boolean {
  const expected = signPlayerToken(scope, id, userId);
  if (!token || !expected) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
