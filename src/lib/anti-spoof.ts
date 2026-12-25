/**
 * Baseline server-side GPS/IP sanity checks.
 * "reject" = honest-player problem, told to the player.
 * "hardReasons" = cheat signals, recorded silently.
 */

export interface LocationSample {
  lat: number;
  lng: number;
  accuracyMeters?: number | null;
}

export interface Breadcrumb extends LocationSample {
  recordedAt: Date;
}

export interface IpGeo {
  lat: number | null;
  lng: number | null;
  country: string | null;
}

export interface SpoofEvaluation {
  distanceToPinFt: number | null;
  speedMph: number | null;
  ipDistanceMiles: number | null;
  reject: { code: 'TOO_FAR' | 'MOVING_TOO_FAST'; message: string } | null;
  hardReasons: string[];
}

export const COLLECT_RADIUS_FT = 100;
const MAX_ACCURACY_BUFFER_M = 100;
const SOFT_SPEED_MPH = 25;
const SOFT_WINDOW_SEC = 120;
const HARD_SPEED_MPH = 700;
const IP_MISMATCH_MILES = 300;
const FT_PER_M = 3.28084;
const M_PER_MILE = 1609.344;

const rad = (deg: number) => (deg * Math.PI) / 180;

export function distanceMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function bearingDeg(a: LocationSample, b: LocationSample): number {
  const y = Math.sin(rad(b.lng - a.lng)) * Math.cos(rad(b.lat));
  const x =
    Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) -
    Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lng - a.lng));
  return (Math.atan2(y, x) * 180) / Math.PI;
}

const buffer = (s: LocationSample) => Math.min(Math.max(s.accuracyMeters ?? 0, 0), MAX_ACCURACY_BUFFER_M);

/** Validates untrusted client coordinates; returns null when absent or malformed. */
export function parseLocation(body: unknown): LocationSample | null {
  const b = (body ?? {}) as Record<string, unknown>;
  const { lat, lng, accuracyMeters } = b;
  if (typeof lat !== 'number' || typeof lng !== 'number') return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const accuracy = typeof accuracyMeters === 'number' && Number.isFinite(accuracyMeters) ? accuracyMeters : null;
  return { lat, lng, accuracyMeters: accuracy };
}

export function readIpGeo(headers: Headers): IpGeo {
  const num = (name: string) => {
    const value = headers.get(name);
    return value && Number.isFinite(Number(value)) ? Number(value) : null;
  };
  return {
    lat: num('x-vercel-ip-latitude'),
    lng: num('x-vercel-ip-longitude'),
    country: headers.get('x-vercel-ip-country'),
  };
}

/** Real GPS jitters; identical speed and bearing over several legs does not happen outdoors. */
function isRobotPath(points: Breadcrumb[]): boolean {
  if (points.length < 4) return false;
  const legs = points.slice(1).map((p, i) => {
    const meters = distanceMeters(points[i], p);
    const sec = (p.recordedAt.getTime() - points[i].recordedAt.getTime()) / 1000;
    return { meters, speed: meters / Math.max(sec, 0.001), bearing: bearingDeg(points[i], p) };
  });
  return legs.every(
    (leg) =>
      leg.meters > 5 &&
      Math.abs(leg.speed - legs[0].speed) <= legs[0].speed * 0.001 &&
      Math.abs(leg.bearing - legs[0].bearing) <= 0.05
  );
}

export function evaluateLocation(input: {
  sample: LocationSample;
  pin: { lat: number; lng: number } | null;
  /** Most recent first. */
  history: Breadcrumb[];
  ip: IpGeo;
  now: Date;
}): SpoofEvaluation {
  const { sample, pin, history, ip, now } = input;
  const result: SpoofEvaluation = {
    distanceToPinFt: null,
    speedMph: null,
    ipDistanceMiles: null,
    reject: null,
    hardReasons: [],
  };

  if (sample.accuracyMeters === 0) result.hardReasons.push('zero_accuracy');

  if (pin) {
    const meters = distanceMeters(sample, pin);
    result.distanceToPinFt = meters * FT_PER_M;
    if (result.distanceToPinFt > COLLECT_RADIUS_FT + buffer(sample) * FT_PER_M) {
      result.reject = { code: 'TOO_FAR', message: 'Get closer to collect this loot!' };
    }
    if (sample.lat.toFixed(6) === pin.lat.toFixed(6) && sample.lng.toFixed(6) === pin.lng.toFixed(6)) {
      result.hardReasons.push('exact_pin_match');
    }
  }

  const last = history[0];
  if (last) {
    const seconds = Math.max((now.getTime() - last.recordedAt.getTime()) / 1000, 1);
    const meters = Math.max(0, distanceMeters(last, sample) - buffer(last) - buffer(sample));
    result.speedMph = (meters / M_PER_MILE) * (3600 / seconds);
    if (result.speedMph > HARD_SPEED_MPH && meters > 1000) {
      result.hardReasons.push('teleport');
    } else if (result.speedMph > SOFT_SPEED_MPH && seconds <= SOFT_WINDOW_SEC && meters > 150) {
      result.reject ??= { code: 'MOVING_TOO_FAST', message: 'Slow down to collect loot!' };
    }
  }

  if (isRobotPath([...history.slice(0, 3).reverse(), { ...sample, recordedAt: now }])) {
    result.hardReasons.push('constant_path');
  }

  if (ip.lat !== null && ip.lng !== null) {
    result.ipDistanceMiles = distanceMeters(sample, { lat: ip.lat, lng: ip.lng }) / M_PER_MILE;
    if (result.ipDistanceMiles > IP_MISMATCH_MILES) result.hardReasons.push('ip_mismatch');
  }

  return result;
}
