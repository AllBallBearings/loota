/**
 * Cross-platform mobile browser sensor hub for Loota Web AR.
 * Handles:
 *  - iOS Safari explicit gesture permission prompts (DeviceOrientation / DeviceMotion)
 *  - High-accuracy GPS watch with inverse-variance weighted smoothing & outlier rejection
 *  - True-North compass extraction (webkitCompassHeading on iOS, deviceorientationabsolute on Android,
 *    both corrected for the angle between magnetic and true north)
 *  - Gyroscope & accelerometer stream + lightweight step detection for PDR fallback
 *  - Restricted in-app browser detection (Instagram, Facebook, TikTok, etc.)
 */

import { AR_GAMEPLAY_CONFIG } from './experienceConfig';
import {
  circularMeanRad,
  gpsDeltaToEastNorthMeters,
  degreesToRadians,
  normalizeCompassDeg,
  radiansToDegrees,
} from './geoMath';
import type { PlacementSnapshot } from './geoAnchorEngine';
import { magneticDeclinationDeg } from './magneticDeclination';
import type { GpsFix, GpsStatus, HeadingSample } from './types';

export interface EnvironmentCapabilities {
  isMobile: boolean;
  isIOS: boolean;
  isIOSChrome: boolean;
  isAndroid: boolean;
  isSecureContext: boolean;
  inAppBrowserName: string | null;
  requiresOrientationPermission: boolean;
  hasWebXRAR: boolean;
  hasCameraAPI: boolean;
}

/** Where the loot was, kept so a reloaded camera can put it back. */
export interface PlacementHandoff {
  huntId: string;
  snapshot: PlacementSnapshot;
  /** True heading minus gyro azimuth. The gyro keeps running while the camera restarts. */
  gyroToNorthDeg: number | null;
  at: number;
}

export function isIOSChromeBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return isIOS && /CriOS/i.test(ua);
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
      isIOSChrome: false,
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
  const isIOSChrome = isIOS && /CriOS/i.test(ua);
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
    isIOSChrome,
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
  private latestGpsFix: GpsFix | null = null;
  private weightedGpsFix: GpsFix | null = null;
  private gpsStatus: GpsStatus = 'idle';
  private gpsErrorMessage: string | null = null;
  private lastCoarseGpsAccuracyMeters: number | null = null;

  private headingBuffer: HeadingSample[] = [];
  private latestHeading: HeadingSample | null = null;
  private latestOrientation: {
    alpha: number;
    beta: number;
    gamma: number;
    absolute: boolean;
    timestamp: number;
  } | null = null;
  private declination: { lat: number; lng: number; deg: number } | null = null;
  /** iOS: how far alpha is turned from the compass, learned while the phone is not near vertical. */
  private iosAlphaOffsetDeg: number | null = null;
  public placementHandoff: PlacementHandoff | null = null;
  private latestMotion: MotionSample | null = null;

  private orientationListener: ((e: Event) => void) | null = null;
  private motionListener: ((e: DeviceMotionEvent) => void) | null = null;

  private stepCount = 0;
  private lastStepTime = 0;
  private accelMagAvg = 9.81;

  private gpsListeners = new Set<(fix: GpsFix) => void>();
  private headingListeners = new Set<(sample: HeadingSample) => void>();
  private stepListeners = new Set<(stepLengthMeters: number) => void>();

  /**
   * Must be invoked directly inside a user tap handler!
   * IMPORTANT (iOS Safari): Kick off Geolocation, DeviceOrientation.requestPermission(),
   * and DeviceMotion.requestPermission() SYNCHRONOUSLY in the same synchronous turn of the
   * click handler BEFORE any `await` — awaiting one permission dialog consumes Safari's
   * transient user activation and silently suppresses subsequent permission prompts.
   */
  public async requestPermissions(): Promise<{
    orientationGranted: boolean;
    motionGranted: boolean;
    gpsStarted: boolean;
  }> {
    // 1. Trigger Geolocation inside the live user gesture (re-creates watch if a non-gesture warmup failed)
    // On Chrome for iOS (CriOS / WKWebView), firing watchPosition and getCurrentPosition simultaneously
    // on the same tick alongside Motion/Orientation prompts can race native permission modals, so rely
    // on watchPosition alone on CriOS until a fix arrives.
    const gpsStarted = this.startGpsWatch(!this.latestGpsFix);
    if (!this.latestGpsFix && !isIOSChromeBrowser()) {
      this.triggerImmediateGpsSeed();
    }

    // 2. Kick off both iOS motion & orientation permission requests synchronously in the same turn
    let orientPromise: Promise<'granted' | 'denied'> | null = null;
    let motionPromise: Promise<'granted' | 'denied'> | null = null;

    if (typeof DeviceOrientationEvent !== 'undefined') {
      const doe = DeviceOrientationEvent as DeviceOrientationEventWithPermission;
      if (typeof doe.requestPermission === 'function') {
        try {
          orientPromise = doe.requestPermission();
        } catch (err) {
          console.warn('[SensorHub] DeviceOrientation permission error:', err);
          orientPromise = Promise.resolve('denied');
        }
      }
    }

    if (typeof DeviceMotionEvent !== 'undefined') {
      const dme = DeviceMotionEvent as DeviceMotionEventWithPermission;
      if (typeof dme.requestPermission === 'function') {
        try {
          motionPromise = dme.requestPermission();
        } catch (err) {
          console.warn('[SensorHub] DeviceMotion permission error:', err);
          motionPromise = Promise.resolve('denied');
        }
      }
    }

    let orientationGranted = true;
    let motionGranted = true;

    if (orientPromise) {
      try {
        orientationGranted = (await orientPromise) === 'granted';
      } catch {
        orientationGranted = false;
      }
    }

    if (motionPromise) {
      try {
        motionGranted = (await motionPromise) === 'granted';
      } catch {
        motionGranted = false;
      }
    }

    this.startOrientationAndMotion();

    return { orientationGranted, motionGranted, gpsStarted };
  }

  private handleGeolocationError(err: GeolocationPositionError): void {
    console.warn('[SensorHub] Geolocation error:', err.code, err.message);
    if (err.code === 1) {
      // PERMISSION_DENIED
      this.gpsStatus = 'denied';
      this.gpsErrorMessage = isIOSChromeBrowser()
        ? 'Location is blocked in Chrome. Go to iPhone Settings → Location Services → Chrome → While Using + Precise Location ON (or open in Safari).'
        : 'Location access is blocked. Tap Enable Location or allow Location for Safari/Chrome in Settings.';
      if (this.gpsWatchId !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
        navigator.geolocation.clearWatch(this.gpsWatchId);
        this.gpsWatchId = null;
      }
      return;
    }

    if (!this.latestGpsFix) {
      this.gpsStatus = err.code === 3 ? 'timeout' : 'unavailable';
      this.gpsErrorMessage =
        err.code === 3
          ? 'Indoor GPS signal is weak — trying Wi-Fi / cellular location…'
          : 'Waiting for device location signal…';
      // Indoor fallback: if high-accuracy satellite lock times out indoors, request a fast Wi-Fi/cell fix
      this.requestCoarseFallbackFix();
    }
  }

  private requestCoarseFallbackFix(): void {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const fix: GpsFix = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : 65,
          timestamp: pos.timestamp || Date.now(),
          speed: pos.coords.speed,
          heading: pos.coords.heading,
        };
        this.ingestGpsFix(fix);
      },
      () => {
        // Keep status as timeout/unavailable so HUD can offer a one-tap retry
      },
      {
        enableHighAccuracy: false,
        maximumAge: 30000,
        timeout: 6000,
      }
    );
  }

  /** Fires a fast initial getCurrentPosition alongside watchPosition inside user gesture */
  private triggerImmediateGpsSeed(): void {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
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
        this.handleGeolocationError(err);
      },
      {
        enableHighAccuracy: true,
        maximumAge: 10000,
        timeout: 6000,
      }
    );
  }

  public startGpsWatch(forceRestart = false): boolean {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      this.gpsStatus = 'unavailable';
      this.gpsErrorMessage = 'Geolocation is not supported by this browser.';
      return false;
    }

    if (this.gpsWatchId !== null) {
      if (!forceRestart) return true;
      navigator.geolocation.clearWatch(this.gpsWatchId);
      this.gpsWatchId = null;
    }

    if (!this.latestGpsFix) {
      this.gpsStatus = 'requesting';
      this.gpsErrorMessage = null;
    }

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
        this.handleGeolocationError(err);
      },
      {
        enableHighAccuracy: true,
        maximumAge: 1000,
        timeout: 10000,
      }
    );
    return true;
  }

  /** Replay sensor traces through the same filters as live GPS. */
  public injectVirtualGpsFix(fix: GpsFix): void {
    this.ingestGpsFix(fix);
  }

  public setSimulatorPose(fix: GpsFix): void {
    this.latestGpsFix = fix;
    this.gpsStatus = 'active';
    // Synthetic poses are exact, including the jump back to the start on Align.
    this.weightedGpsFix = fix;
    for (const listener of this.gpsListeners) listener(fix);
  }

  private ingestGpsFix(fix: GpsFix): void {
    const previous = this.gpsBuffer.at(-1);
    if (
      !Number.isFinite(fix.lat) ||
      !Number.isFinite(fix.lng) ||
      !Number.isFinite(fix.accuracy) ||
      fix.accuracy < 0
    ) {
      return;
    }

    if (fix.accuracy > 65) {
      const roundedAcc = Math.round(fix.accuracy);
      this.lastCoarseGpsAccuracyMeters = roundedAcc;
      if (!this.latestGpsFix) {
        this.gpsStatus = 'coarse';
        this.gpsErrorMessage =
          roundedAcc >= 250
            ? isIOSChromeBrowser()
              ? `Approximate Chrome location (±${roundedAcc}m). Enable iPhone Settings → Location Services → Chrome → Precise Location ON (or open in Safari).`
              : `Approximate location (±${roundedAcc}m). Enable Precise Location for this browser in phone Settings.`
            : `Weak GPS signal (±${roundedAcc}m) — waiting for a sharper lock…`;
      }
      return;
    }

    if (
      (fix.accuracy > AR_GAMEPLAY_CONFIG.tracking.gpsMaxAcceptableAccuracyMeters &&
        previous &&
        previous.accuracy <= AR_GAMEPLAY_CONFIG.tracking.gpsMaxAcceptableAccuracyMeters &&
        fix.timestamp - previous.timestamp < 8000) ||
      (previous && fix.timestamp <= previous.timestamp)
    ) {
      return;
    }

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
    this.latestGpsFix = fix;
    this.lastCoarseGpsAccuracyMeters = null;
    this.gpsStatus = 'active';
    this.gpsErrorMessage = null;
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

  /**
   * Computes a gimbal-lock-free compass azimuth (0 = North, 90 = East) from
   * W3C DeviceOrientation Euler angles (alpha, beta, gamma) by projecting the
   * rear-camera look axis (-Z) onto the horizontal East-North plane.
   */
  private extract3DCompassHeadingDeg(alphaDeg: number, betaDeg: number, gammaDeg: number): number {
    const a = degreesToRadians(alphaDeg);
    const b = degreesToRadians(betaDeg);
    const g = degreesToRadians(gammaDeg);

    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const cb = Math.cos(b);
    const sb = Math.sin(b);
    const cg = Math.cos(g);
    const sg = Math.sin(g);

    // Rear camera looks along device -Z in Earth ENU frame
    const camEast = -(ca * sg + sa * sb * cg);
    const camNorth = -(sa * sg - ca * sb * cg);
    const horizLen = Math.hypot(camEast, camNorth);

    if (horizLen >= 0.2) {
      return normalizeCompassDeg(radiansToDegrees(Math.atan2(camEast, camNorth)));
    }

    // Fallback when phone is held nearly flat: project device +Y (top edge) onto East-North
    const topEast = -sa * cb;
    const topNorth = ca * cb;
    if (Math.hypot(topEast, topNorth) >= 0.05) {
      return normalizeCompassDeg(radiansToDegrees(Math.atan2(topEast, topNorth)));
    }

    return normalizeCompassDeg(360 - alphaDeg);
  }

  private startOrientationAndMotion(): void {
    if (typeof window === 'undefined') return;

    if (!this.orientationListener) {
      const handler = (rawEvent: Event) => {
        const e = rawEvent as WebkitDeviceOrientationEvent;
        if (e.alpha == null || e.beta == null || e.gamma == null ||
            !Number.isFinite(e.alpha + e.beta + e.gamma)) return;

        const isAbsoluteEvent = Boolean(
          e.absolute || rawEvent.type === 'deviceorientationabsolute'
        );

        // Android can deliver both frames in alternation. Prefer relative
        // rotation for the gyro pose while still using absolute samples for north.
        if (!isAbsoluteEvent || !this.latestOrientation || this.latestOrientation.absolute) {
          this.latestOrientation = {
            alpha: e.alpha,
            beta: e.beta,
            gamma: e.gamma,
            absolute: isAbsoluteEvent,
            timestamp: Date.now(),
          };
        }

        let headingDeg: number | null = null;
        let accuracyDeg = 25;
        let isTrueNorth = false;

        if (typeof e.webkitCompassHeading === 'number' && !Number.isNaN(e.webkitCompassHeading)) {
          // On iOS, webkitCompassAccuracy < 0 (-1) indicates an uncalibrated/invalid reading
          if (
            typeof e.webkitCompassAccuracy === 'number' &&
            (e.webkitCompassAccuracy < 0 || e.webkitCompassAccuracy > 65)
          ) {
            return;
          }

          // IMPORTANT (iOS upright AR fix):
          // Safari's `webkitCompassHeading` measures the azimuth of the phone's TOP edge (+Y),
          // whereas in AR the user looks through the REAR CAMERA (-Z). When the phone is held
          // upright in portrait (beta ~ 75°-105°) with slight side roll (gamma != 0), the top
          // edge pitches toward the sky and `webkitCompassHeading` can swing wildly by 30°-90°!
          // Reconstruct the true compass-aligned alpha (`360 - webkitCompassHeading` when flat)
          // and project the rear-camera `-Z` axis onto East-North when held upright.
          const rawWebkitHeading = normalizeCompassDeg(e.webkitCompassHeading);
          if (Math.abs(e.beta) >= 45 && Math.abs(e.beta) <= 135) {
            // Compute what W3C alpha corresponds to this True-North top-edge azimuth, then
            // extract the 3D rear-camera (-Z) horizontal bearing so upright roll never skews North.
            const topEdgeBearingFromAlpha = this.extractTopEdgeHeadingFromEuler(
              e.alpha,
              e.beta,
              e.gamma
            );
            if (topEdgeBearingFromAlpha !== null) {
              const alphaOffset = this.resolveIosAlphaOffset(
                normalizeCompassDeg(rawWebkitHeading - topEdgeBearingFromAlpha),
                e.beta
              );
              const calibratedAlpha = normalizeCompassDeg(e.alpha - alphaOffset);
              headingDeg = this.extract3DCompassHeadingDeg(calibratedAlpha, e.beta, e.gamma);
            } else {
              headingDeg = rawWebkitHeading;
            }
          } else {
            headingDeg = rawWebkitHeading;
          }

          accuracyDeg =
            typeof e.webkitCompassAccuracy === 'number' && e.webkitCompassAccuracy > 0
              ? e.webkitCompassAccuracy
              : 15;
          isTrueNorth = true;
        } else if (isAbsoluteEvent) {
          headingDeg = this.extract3DCompassHeadingDeg(e.alpha, e.beta, e.gamma);
          accuracyDeg = 18;
          isTrueNorth = true;
        }
        // NOTE: Never ingest non-absolute `deviceorientation` events into compass heading!
        // Relative `e.alpha` starts at 0° in whatever direction the phone happened to face on
        // page load (e.g. facing West -> reports 0° "North") and pollutes True North!

        if (headingDeg !== null && isTrueNorth) {
          const sample: HeadingSample = {
            // Phone compasses point at magnetic north; the map is drawn to true north.
            headingDeg: normalizeCompassDeg(headingDeg + this.declinationDeg()),
            accuracyDeg,
            isTrueNorth,
            timestamp: Date.now(),
          };
          this.ingestHeading(sample);
        }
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

  private declinationDeg(): number {
    const fix = this.latestGpsFix;
    if (!fix) return this.declination?.deg ?? 0;
    const known = this.declination;
    if (!known || Math.abs(known.lat - fix.lat) > 0.5 || Math.abs(known.lng - fix.lng) > 0.5) {
      this.declination = { lat: fix.lat, lng: fix.lng, deg: magneticDeclinationDeg(fix.lat, fix.lng) };
    }
    return this.declination!.deg;
  }

  /**
   * As the phone tips past vertical its top edge points backwards, and iOS may or may
   * not have flipped its compass by then. That leaves two answers half a turn apart;
   * the offset learned at an unambiguous tilt says which one is right.
   */
  private resolveIosAlphaOffset(offsetDeg: number, betaDeg: number): number {
    const gap = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);
    if (Math.abs(betaDeg) < 78) {
      this.iosAlphaOffsetDeg = offsetDeg;
      return offsetDeg;
    }
    const known = this.iosAlphaOffsetDeg;
    if (known === null) return offsetDeg;
    const opposite = normalizeCompassDeg(offsetDeg + 180);
    return gap(opposite, known) < gap(offsetDeg, known) ? opposite : offsetDeg;
  }

  private extractTopEdgeHeadingFromEuler(
    alphaDeg: number,
    betaDeg: number,
    gammaDeg: number
  ): number | null {
    const a = degreesToRadians(alphaDeg);
    const b = degreesToRadians(betaDeg);
    const g = degreesToRadians(gammaDeg);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const cb = Math.cos(b);
    void g;
    const topEast = -sa * cb;
    const topNorth = ca * cb;
    if (Math.hypot(topEast, topNorth) < 0.12) return null;
    return normalizeCompassDeg(radiansToDegrees(Math.atan2(topEast, topNorth)));
  }

  private ingestHeading(sample: HeadingSample): void {
    const now = sample.timestamp;
    this.latestHeading = sample;
    // Short 350ms window (max 6 samples) so turning West/East updates heading immediately
    // with zero multi-second phase lag!
    this.headingBuffer = this.headingBuffer.filter((h) => now - h.timestamp < 350);

    // Only skip buffering during violent phone whip-pans (> 140 deg/s around vertical axis).
    // Note: in portrait AR, `rotationRate.alpha` is pitch/nodding and `rotationRate.beta` is pan!
    const panRate = Math.hypot(
      this.latestMotion?.alphaRateDeg ?? 0,
      this.latestMotion?.betaRateDeg ?? 0
    );
    if (panRate < 140) {
      this.headingBuffer.push(sample);
      if (this.headingBuffer.length > 6) {
        this.headingBuffer.shift();
      }
    }

    for (const listener of this.headingListeners) {
      listener(sample);
    }
  }

  /**
   * Flushes stale buffered GPS/compass samples and requests a fresh high-accuracy fix
   * for on-screen map realignment or location permission retry without refreshing the page.
   */
  public async requestFreshGpsFix(timeoutMs = 3000): Promise<GpsFix | null> {
    this.gpsBuffer = [];
    this.headingBuffer = [];

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      this.gpsStatus = 'unavailable';
      return this.latestGpsFix;
    }

    // Ensure continuous watch is running (or restarted inside this user gesture if previously denied/failed)
    this.startGpsWatch(this.gpsWatchId === null || this.gpsStatus === 'denied');

    return new Promise<GpsFix | null>((resolve) => {
      let settled = false;
      const acceptPosition = (pos: GeolocationPosition, defaultAcc: number) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        const fresh: GpsFix = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : defaultAcc,
          timestamp: pos.timestamp || Date.now(),
          speed: pos.coords.speed,
          heading: pos.coords.heading,
        };
        if (fresh.accuracy > 65) {
          const roundedAcc = Math.round(fresh.accuracy);
          this.lastCoarseGpsAccuracyMeters = roundedAcc;
          if (!this.latestGpsFix) {
            this.gpsStatus = 'coarse';
            this.gpsErrorMessage =
              roundedAcc >= 250
                ? isIOSChromeBrowser()
                  ? `Approximate Chrome location (±${roundedAcc}m). Enable iPhone Settings → Location Services → Chrome → Precise Location ON (or open in Safari).`
                  : `Approximate location (±${roundedAcc}m). Enable Precise Location for this browser in phone Settings.`
                : `Weak GPS signal (±${roundedAcc}m) — waiting for a sharper lock…`;
          }
          resolve(this.latestGpsFix);
          return;
        }
        // Bypass teleport rejection during explicit user-triggered map realignment
        this.gpsStatus = 'active';
        this.gpsErrorMessage = null;
        this.lastCoarseGpsAccuracyMeters = null;
        this.latestGpsFix = fresh;
        this.gpsBuffer = [fresh];
        this.weightedGpsFix = fresh;
        for (const listener of this.gpsListeners) {
          listener(fresh);
        }
        resolve(fresh);
      };

      const timer = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(this.latestGpsFix);
        }
      }, timeoutMs + 1500);

      navigator.geolocation.getCurrentPosition(
        (pos) => acceptPosition(pos, 25),
        (err) => {
          this.handleGeolocationError(err);
          if (err.code === 1 || settled) {
            if (!settled) {
              settled = true;
              window.clearTimeout(timer);
              resolve(this.latestGpsFix);
            }
            return;
          }
          // High-accuracy GPS timed out or was unavailable indoors — try fast Wi-Fi/cellular fix
          navigator.geolocation.getCurrentPosition(
            (coarsePos) => acceptPosition(coarsePos, 65),
            () => {
              if (!settled) {
                settled = true;
                window.clearTimeout(timer);
                resolve(this.latestGpsFix);
              }
            },
            {
              enableHighAccuracy: false,
              maximumAge: 15000,
              timeout: Math.max(1200, Math.round(timeoutMs * 0.6)),
            }
          );
        },
        {
          enableHighAccuracy: true,
          maximumAge: 0,
          timeout: timeoutMs,
        }
      );
    });
  }

  public getGpsStatus(): GpsStatus {
    return this.gpsStatus;
  }

  public getGpsError(): string | null {
    return this.gpsErrorMessage;
  }

  public getCoarseGpsAccuracy(): number | null {
    return this.lastCoarseGpsAccuracyMeters;
  }

  public getWeightedGpsFix(): GpsFix | null {
    return this.weightedGpsFix ?? this.latestGpsFix;
  }

  public getLatestRawGpsFix(): GpsFix | null {
    return this.latestGpsFix;
  }

  public getLatestHeading(): HeadingSample | null {
    return this.latestHeading && Date.now() - this.latestHeading.timestamp < 1500 ? this.latestHeading : null;
  }

  public getSmoothedHeadingDeg(): number | null {
    const now = Date.now();
    const fresh = this.headingBuffer.filter((h) => now - h.timestamp < 400);
    if (fresh.length === 0) {
      return this.getLatestHeading()?.headingDeg ?? null;
    }
    const meanRad = circularMeanRad(
      fresh.map((h) => ({
        rad: degreesToRadians(h.headingDeg),
        weight: 1 / Math.max(5, h.accuracyDeg),
      }))
    );
    if (meanRad === null) return this.getLatestHeading()?.headingDeg ?? null;
    return normalizeCompassDeg(radiansToDegrees(meanRad));
  }

  public getLatestOrientation() {
    return this.latestOrientation;
  }

  /**
   * Direction the camera faces in the gyro's own frame, whose zero is arbitrary but
   * fixed while the page is open. Null without a fresh relative reading.
   */
  public getGyroAzimuthDeg(): number | null {
    const o = this.latestOrientation;
    if (!o || o.absolute || Date.now() - o.timestamp > 500) return null;
    return this.extract3DCompassHeadingDeg(o.alpha, o.beta, o.gamma);
  }

  public getLatestMotion(): MotionSample | null {
    return this.latestMotion;
  }

  public getStepCount(): number {
    return this.stepCount;
  }

  public onGps(cb: (fix: GpsFix) => void): () => void {
    this.gpsListeners.add(cb);
    if (this.weightedGpsFix) cb(this.weightedGpsFix);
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
    this.latestGpsFix = null;
    this.headingBuffer = [];
    this.gpsStatus = 'idle';
    this.gpsErrorMessage = null;
    this.lastCoarseGpsAccuracyMeters = null;
    this.latestOrientation = null;
    this.iosAlphaOffsetDeg = null;
    this.placementHandoff = null;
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
