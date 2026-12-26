import { expect, test } from '@playwright/test';
import { evaluateLocation, parseLocation } from '../src/lib/anti-spoof';
import { decryptPrizePayload, encryptPrizePayload, signPlayerToken, verifyPlayerToken } from '../src/lib/prize-crypto';
import { HttpError, parsePrizeConfig } from '../src/lib/prizes/rules';
import { unavailablePinIds } from '../src/lib/loot';
import type { HuntData } from '../src/types/hunt';

test.beforeAll(() => {
  process.env.PRIZE_ENCRYPTION_KEY ||= Buffer.alloc(32, 7).toString('base64');
});

const noIp = { lat: null, lng: null, country: null };
const now = new Date('2026-01-01T12:00:00Z');
const pin = { lat: 35, lng: -78 };
const near = { lat: 35.00005, lng: -78.00004, accuracyMeters: 8 };
const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000);

test('prize payload round-trips and rejects tampering', () => {
  const encrypted = encryptPrizePayload({ code: 'SECRET-123' });
  expect(encrypted).not.toContain('SECRET-123');
  expect(decryptPrizePayload(encrypted)).toEqual({ code: 'SECRET-123' });
  const parts = encrypted.split(':');
  parts[3] = Buffer.from('tampered').toString('base64');
  expect(() => decryptPrizePayload(parts.join(':'))).toThrow();
});

test('player tokens are bound to scope, id and user', () => {
  const token = signPlayerToken('hunt', 'h1', 'u1');
  expect(verifyPlayerToken(token, 'hunt', 'h1', 'u1')).toBe(true);
  expect(verifyPlayerToken(token, 'hunt', 'h1', 'u2')).toBe(false);
  expect(verifyPlayerToken(token, 'prize', 'h1', 'u1')).toBe(false);
  expect(verifyPlayerToken(undefined, 'hunt', 'h1', 'u1')).toBe(false);
});

test('anti-spoof: distance, speed and silent cheat signals', () => {
  const evaluate = (over: Partial<Parameters<typeof evaluateLocation>[0]>) =>
    evaluateLocation({ sample: near, pin, history: [], ip: noIp, now, ...over });

  expect(evaluate({}).reject).toBeNull();
  expect(evaluate({ sample: { lat: 35.01, lng: -78 } }).reject?.code).toBe('TOO_FAR');
  expect(evaluate({ history: [{ lat: 35.004, lng: -78, recordedAt: ago(20) }] }).reject?.code).toBe('MOVING_TOO_FAST');
  // A drive that ended long ago is not penalised.
  expect(evaluate({ history: [{ lat: 35.1, lng: -78, recordedAt: ago(600) }] }).reject).toBeNull();
  const teleport = evaluate({ history: [{ lat: 51, lng: 0, recordedAt: ago(60) }] });
  expect(teleport.reject).toBeNull();
  expect(teleport.hardReasons).toContain('teleport');
  expect(evaluate({ sample: { ...pin, accuracyMeters: 0 } }).hardReasons).toEqual(['zero_accuracy', 'exact_pin_match']);
  expect(evaluate({ ip: { lat: 47, lng: -122, country: 'US' } }).hardReasons).toContain('ip_mismatch');
  expect(parseLocation({ lat: 'x', lng: 1 })).toBeNull();
  expect(parseLocation({ lat: 91, lng: 1 })).toBeNull();
});

test('prize config enforces tier rules', () => {
  const card = (pinIndex: number, code: string) => ({ pinIndex, title: '$5 Card', payload: { code } });
  const hostBody = { prizeTier: 'HOST_SUPPLIED', maxParticipants: 500, prizes: [card(0, 'A')] };
  const config = parsePrizeConfig(hostBody, [{}], false);
  expect(config.maxParticipants).toBe(50);
  expect(config.prizes[0].encryptedPayload).toMatch(/^v1:/);

  const status = (body: Record<string, unknown>, pins: object[] = [{}]) => {
    try {
      parsePrizeConfig(body, pins, false);
      return 200;
    } catch (error) {
      return (error as HttpError).status;
    }
  };
  expect(status({ prizeTier: 'VERIFIED' })).toBe(403);
  expect(status({ mode: 'GLOBAL_PERSISTENT' })).toBe(403);
  expect(status({ prizes: [card(0, 'A')] })).toBe(400);
  expect(status({ prizeTier: 'HOST_SUPPLIED', prizes: [card(0, 'A'), card(0, 'B')] })).toBe(400);
  expect(status({ ...hostBody, prizes: [{ pinIndex: 0, title: 't', payload: { claimUrl: 'javascript:alert(1)' } }] })).toBe(400);
});

test('per-type player limit hides the remaining pins of that type', () => {
  const hunt = {
    collectionLimits: [{ objectType: 'giftCard', maxPerPlayer: 1 }],
    pins: [
      { id: 'a', objectType: 'giftCard', isExhausted: false, collections: [{ userId: 'me', name: '', collectedAt: '' }] },
      { id: 'b', objectType: 'giftCard', isExhausted: false, collections: [] },
      { id: 'c', objectType: 'coin', isExhausted: false, collections: [] },
    ],
  } as unknown as HuntData;
  expect([...unavailablePinIds(hunt, 'me')]).toEqual(['a', 'b']);
  expect([...unavailablePinIds(hunt, 'other')]).toEqual([]);
});
