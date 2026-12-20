/**
 * Cross-platform mobile browser sensor hub for Loota Web AR.
 * Handles:
 *  - iOS Safari explicit gesture permission prompts (DeviceOrientation / DeviceMotion)
 *  - High-accuracy GPS watch with inverse-variance weighted smoothing & outlier rejection
 *  - True-North compass extraction (webkitCompassHeading on iOS, deviceorientationabsolute on Android)
 *  - Gyroscope & accelerometer stream + lightweight step detection for PDR fallback
 *  - Restricted in-app browser detection (Instagram, Facebook, TikTok, etc.)
 */

import { AR_GAMEPLAY_CONFIG } from './experienceConfig';
import {
  gpsDeltaToEastNorthMeters,
  degreesToRadians,
  normalizeCompassDeg,
  radiansToDegrees,
} from './geoMath';
import type { GpsFix, HeadingSample } from './types';

export interface EnvironmentCapabilities {
  isMobile: boolean;
  isIOS: boolean;
  isAndroid: boolean;
  isSecureContext: boolean;
  inAppBrowserName: string | null;
  requiresOrientationPermission: boolean;
  hasWebXRAR: boolean;
  hasCameraAPI: boolean;
}

export interface MotionSample {
  alphaRateDeg: number; // yaw rate deg/s
  betaRateDeg: number; // pitch rate deg/s
  gammaRateDeg: number; // roll rate deg/s
  accelX: number;
  accelY: number;
  accelZ: number;
  gravityX: number;
  gravityY: number;
  gravityZ: number;
  timestamp: number;
}

type DeviceOrientationEventWithPermission = typeof DeviceOrientationEvent & {
  requestPermission?: () => Promise<'granted' | 'denied'>;
};

type DeviceMotionEventWithPermission = typeof DeviceMotionEvent & {
  requestPermission?: () => Promise<'granted' | 'denied'>;
};

interface WebkitDeviceOrientationEvent extends DeviceOrientationEvent {
  webkitCompassHeading?: number;
  webkitCompassAccuracy?: number;
}

export async function detectEnvironmentCapabilities(): Promise<EnvironmentCapabilities> {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      isMobile: false,
      isIOS: false,
      isAndroid: false,
      isSecureContext: false,
      inAppBrowserName: null,
      requiresOrientationPermission: false,
      hasWebXRAR: false,
      hasCameraAPI: false,
    };
  }

  const ua = navigator.userAgent || '';
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/i.test(ua);
  const isMobile = isIOS || isAndroid || /Mobile/i.test(ua);

  let inAppBrowserName: string | null = null;
  if (/Instagram/i.test(ua)) inAppBrowserName = 'Instagram';
  else if (/FBAN|FBAV/i.test(ua)) inAppBrowserName = 'Facebook';
  else if (/BytedanceWebview|TikTok|musical_ly/i.test(ua)) inAppBrowserName = 'TikTok';
  else if (/Snapchat/i.test(ua)) inAppBrowserName = 'Snapchat';
  else if (/Line\//i.test(ua)) inAppBrowserName = 'LINE';

  const requiresOrientationPermission =
    typeof DeviceOrientationEvent !== 'undefined' &&
    typeof (DeviceOrientationEvent as DeviceOrientationEventWithPermission)
      .requestPermission === 'function';

  let hasWebXRAR = false;
  if ('xr' in navigator && navigator.xr && typeof navigator.xr.isSessionSupported === 'function') {
    try {
      hasWebXRAR = await navigator.xr.isSessionSupported('immersive-ar');
    } catch {
      hasWebXRAR = false;
    }
  }

  return {
    isMobile,
    isIOS,
    isAndroid,
    isSecureContext: window.isSecureContext,
    inAppBrowserName,
    requiresOrientationPermission,
    hasWebXRAR,
    hasCameraAPI: Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia),
  };
}

export class SensorHub {
  private gpsWatchId: number | null = null;
  private gpsBuffer: GpsFix[] = [];
  private pendingJump: GpsFix | null = null;
  private weightedGpsFix: GpsFix | null = null;

  private latestHeading: HeadingSample | null = null;
  private latestOrientation: {
    alpha: number;
    beta: number;
    gamma: number;
    absolute: boolean;
  } | null = null;
  private latestMotion: MotionSample | null = null;

  private orientationListener: ((e: Event) => void) | null = null;
  private motionListener: ((e: DeviceMotionEvent) => void) | null = null;

  private stepCount = 0;
  private lastStepTime = 0;
  private accelMagAvg = 9.81;

  private gpsListeners = new Set<(fix: GpsFix) => void>();
  private headingListeners = new Set<(sample: HeadingSample) => void>();
  private stepListeners = new Set<(stepLengthMeters: number) => void>();

  public async requestPermissions(): Promise<{
    orientationGranted: boolean;
    motionGranted: boolean;
    gpsStarted: boolean;
  }> {
    // Both permission calls need the original tap on Safari.
    const request = async (api: DeviceOrientationEventWithPermission | DeviceMotionEventWithPermission | undefined) => {
      if (!api?.requestPermission) return true;
      try {
        return (await api.requestPermission()) === 'granted';
      } catch {
        return false;
      }
    };
    const [orientationGranted, motionGranted] = await Promise.all([
      request(window.DeviceOrientationEvent),
      request(window.DeviceMotionEvent),
    ]);

    this.startOrientationAndMotion();
    const gpsStarted = this.startGpsWatch();

    return { orientationGranted, motionGranted, gpsStarted };
  }

  public startGpsWatch(): boolean {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return false;
    if (this.gpsWatchId !== null) return true;

    this.gpsWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        const fix: GpsFix = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : 50,
          timestamp: pos.timestamp || Date.now(),
          speed: pos.coords.speed,
          heading: pos.coords.heading,
        };
        this.ingestGpsFix(fix);
      },
      (err) => {
        console.warn('[SensorHub] Geolocation error:', err.code, err.message);
      },
      {
        enableHighAccuracy: true,
        maximumAge: 1000,
        timeout: 12000,
      }
    );
    return true;
  }

  /** Allows Simulator mode to inject virtual GPS positions cleanly */
  public injectVirtualGpsFix(fix: GpsFix): void {
    // Synthetic poses are exact, including the jump back to the start on Align.
    this.weightedGpsFix = fix;
    for (const listener of this.gpsListeners) listener(fix);
  }

  private ingestGpsFix(fix: GpsFix): void {
    const previous = this.gpsBuffer.at(-1);
    if (!Number.isFinite(fix.lat) || !Number.isFinite(fix.lng) ||
        !Number.isFinite(fix.accuracy) || fix.accuracy < 0 ||
        fix.accuracy > AR_GAMEPLAY_CONFIG.tracking.gpsMaxAcceptableAccuracyMeters ||
        (previous && fix.timestamp <= previous.timestamp)) return;

    // A single implausible jump must not move the origin. Two consistent
    // samples can recover from a bad initial fix or a suspended browser tab.
    if (previous) {
      const seconds = (fix.timestamp - previous.timestamp) / 1000;
      const tolerance = Math.max(6, previous.accuracy + fix.accuracy) + 5 * seconds;
      if (gpsDeltaToEastNorthMeters(previous, fix).distance > tolerance) {
        if (!this.pendingJump || fix.timestamp - this.pendingJump.timestamp > 4000 ||
            gpsDeltaToEastNorthMeters(this.pendingJump, fix).distance > Math.max(6, fix.accuracy * 2)) {
          this.pendingJump = fix;
          return;
        }
        this.gpsBuffer = [];
      }
    }
    this.pendingJump = null;
    this.gpsBuffer = this.gpsBuffer.filter((s) => fix.timestamp - s.timestamp < 4000);
    this.gpsBuffer.push(fix);
    if (this.gpsBuffer.length > 10) this.gpsBuffer.shift();

    // Compute inverse-variance weighted average
    let weightSum = 0;
    let latSum = 0;
    let lngSum = 0;

    for (const sample of this.gpsBuffer) {
      const sigma = Math.max(2, sample.accuracy);
      const w = Math.exp((sample.timestamp - fix.timestamp) / 900) / (sigma * sigma);
      weightSum += w;
      latSum += sample.lat * w;
      lngSum += sample.lng * w;
    }

    this.weightedGpsFix = {
      ...fix,
      lat: latSum / weightSum,
      lng: lngSum / weightSum,
    };

    for (const listener of this.gpsListeners) {
      listener(this.weightedGpsFix);
    }
  }

  private startOrientationAndMotion(): void {
    if (typeof window === 'undefined') return;

    if (!this.orientationListener) {
      const handler = (rawEvent: Event) => {
        const e = rawEvent as WebkitDeviceOrientationEvent;
        if (e.alpha == null || e.beta == null || e.gamma == null ||
            !Number.isFinite(e.alpha + e.beta + e.gamma)) return;

        const absolute = Boolean(e.absolute || rawEvent.type === 'deviceorientationabsolute');
        // Android may send two unrelated alpha reference frames in alternation.
        // Prefer relative gyro for the pose. Use absolute samples only for north.
        if (!absolute || !this.latestOrientation || this.latestOrientation.absolute) {
          this.latestOrientation = { alpha: e.alpha, beta: e.beta, gamma: e.gamma, absolute };
        }

        let headingDeg: number;
        let accuracyDeg = 18;
        if (typeof e.webkitCompassHeading === 'number' && Number.isFinite(e.webkitCompassHeading)) {
          if (e.webkitCompassHeading < 0 || (e.webkitCompassAccuracy ?? 0) < 0) return;
          headingDeg = e.webkitCompassHeading;
          accuracyDeg = e.webkitCompassAccuracy ?? 15;
        } else if (absolute) {
          // Project the rear camera (-Z) onto the horizontal plane. Alpha
          // alone can flip 180 degrees as an upright phone passes vertical.
          const beta = degreesToRadians(e.beta);
          const gamma = degreesToRadians(e.gamma);
          const x = -Math.sin(gamma);
          const y = Math.sin(beta) * Math.cos(gamma);
          if (Math.hypot(x, y) < 0.25) return;
          headingDeg = radiansToDegrees(Math.atan2(x, y)) - e.alpha;
        } else {
          return;
        }
        const sample = {
          headingDeg: normalizeCompassDeg(headingDeg),
          accuracyDeg,
          isTrueNorth: true,
          timestamp: Date.now(),
        };
        this.latestHeading = sample;
        for (const listener of this.headingListeners) listener(sample);
      };

      this.orientationListener = handler;
      window.addEventListener('deviceorientationabsolute', handler, true);
      window.addEventListener('deviceorientation', handler, true);
    }

    if (!this.motionListener) {
      const motionHandler = (e: DeviceMotionEvent) => {
        const rot = e.rotationRate;
        const acc = e.acceleration;
        const accG = e.accelerationIncludingGravity;

        const sample: MotionSample = {
          alphaRateDeg: rot?.alpha ?? 0,
          betaRateDeg: rot?.beta ?? 0,
          gammaRateDeg: rot?.gamma ?? 0,
          accelX: acc?.x ?? 0,
          accelY: acc?.y ?? 0,
          accelZ: acc?.z ?? 0,
          gravityX: accG?.x ?? 0,
          gravityY: accG?.y ?? -9.81,
          gravityZ: accG?.z ?? 0,
          timestamp: Date.now(),
        };
        this.latestMotion = sample;

        // Lightweight Pedestrian Dead Reckoning (PDR) step detector
        const mag = Math.hypot(sample.gravityX, sample.gravityY, sample.gravityZ);
        this.accelMagAvg = this.accelMagAvg * 0.9 + mag * 0.1;
        const dynamicPeak = mag - this.accelMagAvg;
        const now = sample.timestamp;
        // Reject handling shocks and turns. Require a walking cadence before
        // translating the camera, so raising a phone isn't counted as walking.
        const turning = Math.hypot(sample.alphaRateDeg, sample.betaRateDeg, sample.gammaRateDeg);
        if (dynamicPeak > 1.35 && dynamicPeak < 6 && turning < 85 && now - this.lastStepTime > 360) {
          const interval = now - this.lastStepTime;
          this.lastStepTime = now;
          if (interval > 1100) return;
          this.stepCount += 1;
          const estimatedStepLengthMeters = 0.68;
          for (const listener of this.stepListeners) {
            listener(estimatedStepLengthMeters);
          }
        }
      };

      this.motionListener = motionHandler;
      window.addEventListener('devicemotion', motionHandler, true);
    }
  }

  public getWeightedGpsFix(): GpsFix | null {
    const fix = this.weightedGpsFix;
    return fix && Date.now() - fix.timestamp < 8000 ? fix : null;
  }

  public getLatestHeading(): HeadingSample | null {
    const sample = this.latestHeading;
    return sample && Date.now() - sample.timestamp < 1000 ? sample : null;
  }

  public getLatestOrientation() {
    return this.latestOrientation;
  }

  public getLatestMotion(): MotionSample | null {
    return this.latestMotion;
  }

  public getStepCount(): number {
    return this.stepCount;
  }

  public onGps(cb: (fix: GpsFix) => void): () => void {
    this.gpsListeners.add(cb);
    const fix = this.getWeightedGpsFix();
    if (fix) cb(fix);
    return () => this.gpsListeners.delete(cb);
  }

  public onHeading(cb: (sample: HeadingSample) => void): () => void {
    this.headingListeners.add(cb);
    if (this.latestHeading) cb(this.latestHeading);
    return () => this.headingListeners.delete(cb);
  }

  public onStep(cb: (stepMeters: number) => void): () => void {
    this.stepListeners.add(cb);
    return () => this.stepListeners.delete(cb);
  }

  public dispose(): void {
    if (this.gpsWatchId !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.clearWatch(this.gpsWatchId);
      this.gpsWatchId = null;
    }
    if (this.orientationListener && typeof window !== 'undefined') {
      window.removeEventListener('deviceorientationabsolute', this.orientationListener, true);
      window.removeEventListener('deviceorientation', this.orientationListener, true);
      this.orientationListener = null;
    }
    if (this.motionListener && typeof window !== 'undefined') {
      window.removeEventListener('devicemotion', this.motionListener, true);
      this.motionListener = null;
    }
    this.latestOrientation = null;
    this.latestHeading = null;
    this.latestMotion = null;
    this.lastStepTime = 0;
    this.accelMagAvg = 9.81;
    this.gpsBuffer = [];
    this.pendingJump = null;
    this.weightedGpsFix = null;
    this.gpsListeners.clear();
    this.headingListeners.clear();
    this.stepListeners.clear();
  }
}
