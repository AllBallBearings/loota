/**
 * Estimates how the AR world lines up with the map: one rotation and one offset.
 *
 * Every GPS fix is paired with the SLAM position at the same moment. Because SLAM
 * knows the player's path to within centimetres, fitting the whole noisy GPS trail
 * to that path averages the GPS error away instead of trusting the first fix, and
 * walking in any shape reveals true north without relying on the compass.
 */

import { circularMeanRad, normalizeAngleRad, shortestAngleDeltaRad } from './geoMath';

interface FitNode {
  x: number; // SLAM X
  y: number; // SLAM -Z, so that (x, y) turns the same way as (east, north)
  east: number;
  north: number;
  /** One-axis standard deviation in metres. */
  sigma: number;
  count: number;
  path: number;
}

export interface WorldFitResult {
  /** Clockwise azimuth of SLAM -Z from true north. */
  yawRad: number;
  yawSigmaRad: number;
  /** Uncertainty of the heading learned from walking alone. */
  trackSigmaRad: number;
  /** SLAM position of the GPS origin for a given yaw. */
  originFor: (yawRad: number) => { x: number; z: number };
}

const MERGE_RADIUS_METERS = 1.5;
const MAX_NODES = 80;
const MAX_MERGED = 12;
const SECTORS = 8;
/** GPS error wanders over tens of seconds, so neighbouring fixes agree with each other more than with the truth. */
const INDEPENDENT_SHARE = 0.2;
/** Receivers are at their worst in the first seconds; those fixes count for less. */
const WARMUP_FIXES = 12;
const WARMUP_SIGMA = 2;
/** Magnetometer error indoors or near cars does not average out below this. */
const COMPASS_FLOOR_RAD = (10 * Math.PI) / 180;
const SECTOR_WINDOW_SEC = 20;
const COMPASS_MEMORY_SEC = 120;

export class WorldFit {
  private nodes: FitNode[] = [];
  private fixCount = 0;
  private pathLength = 0;
  private lastPos: { x: number; z: number } | null = null;
  private sectors = Array.from({ length: SECTORS }, () => ({ sin: 0, cos: 0, w: 0, acc: 0 }));
  private prior: { yawRad: number; sigmaRad: number } | null = null;

  /** `memoryMeters`: how far the player can walk before the tracker's own drift matters. */
  constructor(private memoryMeters = 120) {}

  public setMemoryMeters(meters: number): void {
    this.memoryMeters = meters;
  }

  public trackCamera(x: number, z: number): void {
    if (this.lastPos) this.pathLength += Math.hypot(x - this.lastPos.x, z - this.lastPos.z);
    this.lastPos = { x, z };
  }

  /** After the tracker slipped: earlier pairs still help, but count for less. */
  public loosen(): void {
    this.lastPos = null;
    this.pathLength += this.memoryMeters;
  }

  /** The tracker's origin moved: carry the recorded path along. */
  public shift(dx: number, dz: number): void {
    for (const n of this.nodes) {
      n.x += dx;
      n.y -= dz;
    }
    if (this.lastPos) this.lastPos = { x: this.lastPos.x + dx, z: this.lastPos.z + dz };
  }

  public clearGps(): void {
    this.nodes = [];
    this.pathLength = 0;
    this.lastPos = null;
  }

  public clearHeading(): void {
    for (const s of this.sectors) s.sin = s.cos = s.w = s.acc = 0;
    this.prior = null;
  }

  public setHeadingPrior(yawRad: number, sigmaRad: number): void {
    this.prior = { yawRad, sigmaRad };
  }

  public addGps(slam: { x: number; z: number }, en: { east: number; north: number }, accuracyMeters: number): void {
    // Reported accuracy is a 68% radius; per axis it is smaller.
    const warmup = WARMUP_SIGMA * Math.max(0, 1 - this.fixCount++ / WARMUP_FIXES);
    const sigma = Math.max(1.2, accuracyMeters * 0.5) * (1 + warmup);
    const x = slam.x;
    const y = -slam.z;
    const last = this.nodes.at(-1);
    if (last && Math.hypot(last.x - x, last.y - y) < MERGE_RADIUS_METERS) {
      const wOld = Math.min(last.count, MAX_MERGED) / (last.sigma * last.sigma);
      const wNew = 1 / (sigma * sigma);
      const k = wNew / (wOld + wNew);
      last.x += (x - last.x) * k;
      last.y += (y - last.y) * k;
      last.east += (en.east - last.east) * k;
      last.north += (en.north - last.north) * k;
      last.sigma += (sigma - last.sigma) * k;
      last.count += 1;
      last.path = this.pathLength;
      return;
    }
    this.nodes.push({ x, y, east: en.east, north: en.north, sigma, count: 1, path: this.pathLength });
    if (this.nodes.length > MAX_NODES) this.nodes.shift();
  }

  /**
   * Adds one compass reading as the SLAM yaw it implies. Readings are averaged per
   * direction faced, then across directions, because the error a phone case, car
   * or the phone itself adds mostly cancels over a turn.
   */
  public addCompass(slamYawRad: number, cameraHeadingRad: number, accuracyDeg: number, dtSec: number): void {
    const sector =
      this.sectors[Math.floor(((normalizeAngleRad(cameraHeadingRad) + Math.PI) / (2 * Math.PI)) * SECTORS) % SECTORS];
    const fade = Math.exp(-dtSec / COMPASS_MEMORY_SEC);
    for (const s of this.sectors) s.w *= fade;
    const quality = 15 / Math.max(8, accuracyDeg);
    const w = dtSec * quality * quality;
    const total = sector.w + w;
    const k = w / Math.max(total, 1e-9);
    sector.sin += (Math.sin(slamYawRad) - sector.sin) * k;
    sector.cos += (Math.cos(slamYawRad) - sector.cos) * k;
    sector.acc += (accuracyDeg - sector.acc) * k;
    sector.w = Math.min(SECTOR_WINDOW_SEC, total);
  }

  public hasHeading(): boolean {
    return this.prior !== null || this.sectors.some((s) => s.w > 0);
  }

  private compass(): { yawRad: number; sigmaRad: number } | null {
    const used = this.sectors.filter((s) => s.w > 1e-6);
    const mean = circularMeanRad(
      // A few seconds facing one way is enough; more must not drown out other directions.
      used.map((s) => ({ rad: Math.atan2(s.sin, s.cos), weight: Math.min(s.w, 6) }))
    );
    if (mean === null) return null;
    const acc = used.reduce((a, s) => a + s.acc, 0) / used.length;
    const spread = Math.sqrt(Math.min(4, used.length));
    return { yawRad: mean, sigmaRad: Math.max(COMPASS_FLOOR_RAD, (acc * Math.PI) / 180) / spread };
  }

  public solve(fallbackYawRad: number): WorldFitResult {
    let weights = this.nodes.map((n) => this.weight(n));
    let c = this.centroid(weights);
    let track = this.trackYaw(weights, c);

    // One robust pass: a multipath fix far from the fitted path barely counts.
    if (this.nodes.length >= 4 && track.info > 0) {
      const cos = Math.cos(track.yaw);
      const sin = Math.sin(track.yaw);
      weights = this.nodes.map((n, i) => {
        const e = n.east - c.east;
        const r = n.north - c.north;
        const miss = Math.hypot(n.x - c.x - (e * cos - r * sin), n.y - c.y - (e * sin + r * cos));
        return weights[i] * Math.min(1, (2 * n.sigma) / Math.max(1e-6, miss));
      });
      c = this.centroid(weights);
      track = this.trackYaw(weights, c);
    }
    // A GPS trail that does not have the shape of the walk (a jump, a canyon) says
    // little about direction, however long it is.
    if (track.info > 1e-6) {
      track.info *= INDEPENDENT_SHARE / Math.max(1, this.misfit(weights, c, track.yaw));
    }

    const trackSigma = track.info > 1e-6 ? 1 / Math.sqrt(track.info) : Math.PI;
    let yaw = fallbackYawRad;
    let info = 0;
    const compass = this.compass();
    for (const source of [this.prior, compass]) {
      if (!source) continue;
      const w = 1 / (source.sigmaRad * source.sigmaRad);
      yaw = info ? yaw + shortestAngleDeltaRad(yaw, source.yawRad) * (w / (info + w)) : source.yawRad;
      info += w;
    }
    if (track.info > 1e-6) {
      const gap = Math.abs(shortestAngleDeltaRad(yaw, track.yaw));
      const expected = Math.sqrt((info ? 1 / info : 0) + trackSigma * trackSigma);
      // When a confident walk contradicts the compass, the compass is the one being disturbed.
      if (info && gap > 2 * expected && trackSigma < 0.35) info *= (expected / gap) ** 2;
      const w = track.info;
      yaw = info ? yaw + shortestAngleDeltaRad(yaw, track.yaw) * (w / (info + w)) : yaw;
      // Without any heading at all, believe the walk only once it is clear.
      if (!info && trackSigma < 0.5) yaw = track.yaw;
      info += w;
    }

    return {
      yawRad: normalizeAngleRad(yaw),
      yawSigmaRad: info ? 1 / Math.sqrt(info) : Math.PI,
      trackSigmaRad: trackSigma,
      originFor: (yawRad) => {
        const cos = Math.cos(yawRad);
        const sin = Math.sin(yawRad);
        return {
          x: c.x - (c.east * cos - c.north * sin),
          z: -(c.y - (c.east * sin + c.north * cos)),
        };
      },
    };
  }

  /** Mean squared residual of the fit, in units of the variance GPS claims. */
  private misfit(
    weights: number[],
    c: { x: number; y: number; east: number; north: number },
    yaw: number
  ): number {
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    let sum = 0;
    this.nodes.forEach((n, i) => {
      const e = n.east - c.east;
      const r = n.north - c.north;
      const dx = n.x - c.x - (e * cos - r * sin);
      const dy = n.y - c.y - (e * sin + r * cos);
      sum += weights[i] * (dx * dx + dy * dy);
    });
    return sum / Math.max(1, 2 * this.nodes.length - 3);
  }

  private weight(n: FitNode): number {
    const samples = Math.min(n.count, 4); // neighbouring fixes share most of their error
    return (samples / (n.sigma * n.sigma)) * Math.exp(-(this.pathLength - n.path) / this.memoryMeters);
  }

  private centroid(weights: number[]) {
    const c = { x: 0, y: 0, east: 0, north: 0 };
    let sum = 0;
    this.nodes.forEach((n, i) => {
      const w = weights[i];
      sum += w;
      c.x += n.x * w;
      c.y += n.y * w;
      c.east += n.east * w;
      c.north += n.north * w;
    });
    if (sum > 0) {
      c.x /= sum;
      c.y /= sum;
      c.east /= sum;
      c.north /= sum;
    }
    return c;
  }

  private trackYaw(weights: number[], c: { x: number; y: number; east: number; north: number }) {
    let dot = 0;
    let cross = 0;
    let info = 0;
    this.nodes.forEach((n, i) => {
      const x = n.x - c.x;
      const y = n.y - c.y;
      const e = n.east - c.east;
      const r = n.north - c.north;
      dot += weights[i] * (e * x + r * y);
      cross += weights[i] * (e * y - r * x);
      info += weights[i] * (x * x + y * y);
    });
    return { yaw: Math.atan2(cross, dot), info };
  }
}
