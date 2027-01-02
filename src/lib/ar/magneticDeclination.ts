/**
 * Magnetic declination (magnetic north -> true north) from the World Magnetic
 * Model 2025 (NOAA/NCEI, public domain, valid 2025.0 to 2030.0).
 *
 * Phone compasses in the browser report magnetic north, but pins are placed by
 * latitude and longitude. Without this, loot is rotated around the player by the
 * local declination: about -9 degrees in North Carolina and +15 in Seattle.
 */

const EPOCH = 2025;
const N_MAX = 12;
const DEG = Math.PI / 180;

// Gauss coefficients, indexed by n * (n + 1) / 2 + m. Secular variation is per year.
const G = [
  0, -29351.8, -1410.8, -2556.6, 2951.1, 1649.3, 1361, -2404.1, 1243.8, 453.6, 895, 799.5, 55.7,
  -281.1, 12.1, -233.2, 368.9, 187.2, -138.7, -142, 20.9, 64.4, 63.8, 76.9, -115.7, -40.9, 14.9,
  -60.7, 79.5, -77, -8.8, 59.3, 15.8, 2.5, -11.1, 14.2, 23.2, 10.8, -17.5, 2, -21.7, 16.9, 15,
  -16.8, 0.9, 4.6, 7.8, 3, -0.2, -2.5, -13.1, 2.4, 8.6, -8.7, -12.9, -1.3, -6.4, 0.2, 2, -1,
  -0.6, -0.9, 1.5, 0.9, -2.7, -3.9, 2.9, -1.5, -2.5, 2.4, -0.6, -0.1, -0.6, -0.1, 1.1, -1, -0.2,
  2.6, -2, -0.2, 0.3, 1.2, -1.3, 0.6, 0.6, 0.5, -0.1, -0.4, -0.2, -1.3, -0.7,
];
const H = [
  0, 0, 4545.4, 0, -3133.6, -815.1, 0, -56.6, 237.5, -549.5, 0, 278.6, -133.9, 212, -375.6, 0,
  45.4, 220.2, -122.9, 43, 106.1, 0, -18.4, 16.8, 48.8, -59.8, 10.9, 72.7, 0, -48.9, -14.4, -1,
  23.4, -7.4, -25.1, -2.3, 0, 7.1, -12.6, 11.4, -9.7, 12.7, 0.7, -5.2, 3.9, 0, -24.8, 12.2, 8.3,
  -3.3, -5.2, 7.2, -0.6, 0.8, 10, 0, 3.3, 0, 2.4, 5.3, -9.1, 0.4, -4.2, -3.8, 0.9, -9.1, 0, 0,
  2.9, -0.6, 0.2, 0.5, -0.3, -1.2, -1.7, -2.9, -1.8, -2.3, 0, -1.3, 0.7, 1, -1.4, 0, 0.6, -0.1,
  0.8, 0.1, -1, 0.1, 0.2,
];
const G_DOT = [
  0, 12, 9.7, -11.6, -5.2, -8, -1.3, -4.2, 0.4, -15.6, -1.6, -2.4, -6, 5.6, -7, 0.6, 1.4, 0, 0.6,
  2.2, 0.9, -0.2, -0.4, 0.9, 1.2, -0.9, 0.3, 0.9, 0, -0.1, -0.1, 0.5, -0.1, -0.8, -0.8, 0.8,
  -0.1, 0.2, 0, 0.5, -0.1, 0.3, 0.2, 0, 0.2, 0, -0.1, 0.1, 0.3, -0.3, 0, 0.3, -0.1, 0.1, -0.1,
  0.1, 0, 0.1, 0.1, 0, -0.3, 0, -0.1, -0.1, 0, 0, 0, 0, 0, 0, 0, -0.1, 0, 0, -0.1, -0.1, -0.1,
  -0.1, 0, 0, 0, 0, 0, 0, 0.1, 0, 0, 0, -0.1, 0, -0.1,
];
const H_DOT = [
  0, 0, -21.5, 0, -27.7, -12.1, 0, 4, -0.3, -4.1, 0, -1.1, 4.1, 1.6, -4.4, 0, -0.5, 2.2, 0.4,
  1.7, 1.9, 0, 0.3, -1.6, -0.4, 0.9, 0.7, 0.9, 0, 0.6, 0.5, -0.8, 0, -1, 0.6, -0.2, 0, -0.2, 0.5,
  -0.4, 0.4, -0.5, -0.6, 0.3, 0.2, 0, -0.3, 0.3, -0.3, 0.3, 0.2, -0.1, -0.2, 0.4, 0.1, 0, 0, 0,
  -0.2, 0.1, -0.1, 0.1, 0, -0.1, 0.2, 0, 0, 0, 0.1, 0, 0.1, 0, 0, 0.1, 0, 0, 0, 0, 0, 0, 0, -0.1,
  0.1, 0, 0, 0, 0, 0, 0, 0, -0.1,
];

/** Schmidt semi-normalised associated Legendre functions and their latitude derivatives. */
function legendre(x: number): { p: number[]; dp: number[] } {
  const z = Math.sqrt((1 - x) * (1 + x));
  const p = [1];
  const dp = [0];
  const at = (n: number, m: number) => (n * (n + 1)) / 2 + m;

  for (let n = 1; n <= N_MAX; n++) {
    for (let m = 0; m <= n; m++) {
      const i = at(n, m);
      if (n === m) {
        const a = at(n - 1, m - 1);
        p[i] = z * p[a];
        dp[i] = z * dp[a] + x * p[a];
      } else {
        const a = at(n - 1, m);
        const k = n > 1 && m <= n - 2 ? ((n - 1) ** 2 - m * m) / ((2 * n - 1) * (2 * n - 3)) : 0;
        const b = k ? at(n - 2, m) : 0;
        p[i] = x * p[a] - (k ? k * p[b] : 0);
        dp[i] = x * dp[a] - z * p[a] - (k ? k * dp[b] : 0);
      }
    }
  }

  const norm = [1];
  for (let n = 1; n <= N_MAX; n++) {
    norm[at(n, 0)] = (norm[at(n - 1, 0)] * (2 * n - 1)) / n;
    for (let m = 1; m <= n; m++) {
      norm[at(n, m)] =
        norm[at(n, m - 1)] * Math.sqrt(((n - m + 1) * (m === 1 ? 2 : 1)) / (n + m));
    }
  }
  for (let i = 1; i < p.length; i++) {
    p[i] *= norm[i];
    dp[i] *= -norm[i];
  }
  return { p, dp };
}

/**
 * Degrees to add to a magnetic bearing to get a true one (east positive).
 * Returns 0 at the poles, where a compass is meaningless anyway.
 */
export function magneticDeclinationDeg(lat: number, lng: number, date = new Date()): number {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 85) return 0;

  const year =
    date.getUTCFullYear() +
    (date.getTime() - Date.UTC(date.getUTCFullYear(), 0, 1)) / (365.25 * 86400000);
  // The model drifts slowly, so a stale one still beats no correction at all.
  const dt = Math.max(0, Math.min(10, year - EPOCH));

  // Geodetic -> geocentric at sea level (WGS84)
  const a = 6378.137;
  const e2 = 0.00669437999014;
  const sinLat = Math.sin(lat * DEG);
  const rc = a / Math.sqrt(1 - e2 * sinLat * sinLat);
  const xp = rc * Math.cos(lat * DEG);
  const zp = rc * (1 - e2) * sinLat;
  const r = Math.hypot(xp, zp);
  const geocentric = Math.asin(zp / r);

  const { p, dp } = legendre(Math.sin(geocentric));
  const ratio = 6371.2 / r;
  let scale = ratio * ratio;
  let bx = 0;
  let by = 0;
  let bz = 0;
  for (let n = 1; n <= N_MAX; n++) {
    scale *= ratio;
    for (let m = 0; m <= n; m++) {
      const i = (n * (n + 1)) / 2 + m;
      const g = G[i] + dt * G_DOT[i];
      const h = H[i] + dt * H_DOT[i];
      const c = Math.cos(m * lng * DEG);
      const s = Math.sin(m * lng * DEG);
      bx -= scale * (g * c + h * s) * dp[i];
      by += scale * (g * s - h * c) * m * p[i];
      bz -= scale * (g * c + h * s) * (n + 1) * p[i];
    }
  }
  by /= Math.cos(geocentric);
  const psi = geocentric - lat * DEG;
  const north = bx * Math.cos(psi) - bz * Math.sin(psi);
  return Math.atan2(by, north) / DEG;
}
