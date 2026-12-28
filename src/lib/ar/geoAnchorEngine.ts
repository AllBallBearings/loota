/**
 * GeoAnchorEngine — Rigid SE(2) World-Frame Spatial Locking & Anti-Swing North Calibration.
 *
 * Prevents GPS jitter and walking/turning from causing 180-degree swings or teleporting objects:
 *  - Proximity hunts: Converts surveyor bearings ("N32E", distanceFt) into local 6DoF SLAM anchors.
 *  - Geolocation hunts:
 *      1. Anchors all pins to ONE rigid 2D geo-to-SLAM world frame (originGps, originSlam, slamToNorthYawRad)
 *         so pins never drag with the camera between GPS updates or jitter on every 1 Hz GPS tick.
 *      2. Applies a deadband + 3-fix directional consistency gate before applying bounded translational
 *         drift correction — normal ±4–10m GPS noise produces zero object movement.
 *      3. Requires straight walking paths (straightness >= 0.82), scale agreement between SLAM & GPS,
 *         high GPS accuracy on both endpoints, and 2-segment confirmation for large (>35 deg) yaw changes
 *         so walking, turning 180 deg, or GPS multipath spikes can NEVER flip the world 180 degrees.
 *      4. Supports instant zero-refresh on-screen realignment (`realignToMap`, `nudgeYawDeg`,
 *         `setManualYawOffsetDeg`) rotating rigidly around the player's current position.
 */

import * as THREE from 'three';
import type { HuntData, PinData } from '@/types/hunt';
import { AR_GAMEPLAY_CONFIG } from './experienceConfig';
import {
  degreesToRadians,
  eastNorthToSlamXZ,
  estimateSlamToNorthYawFromMotion,
  gpsDeltaToEastNorthMeters,
  lerpAngleRad,
  normalizeAngleRad,
  proximityPinToEastNorthMeters,
  radiansToDegrees,
  shortestAngleDeltaRad,
  slamXZToEastNorth,
} from './geoMath';
import type { ARPinAnchorState, GpsFix, LootObjectType } from './types';

/** Seconds after placement during which the compass is followed closely. */
const COMPASS_SETTLE_SEC = 5;
/** Once settled: averaging window, ignored error and fastest map rotation. */
const COMPASS_AVERAGE_SEC = 20;
const SETTLED_DEADBAND_DEG = 10;
const SETTLED_MAX_DEG_PER_SEC = 2;

function resolveObjectType(pin: PinData): LootObjectType {
  if (pin.objectType === 'giftCard') return 'giftCard';
  if (pin.objectType === 'dollarSign') return 'dollarSign';
  return 'coin';
}

function extractCameraSlamYaw(cameraForward: THREE.Vector3): number {
  const lenSq = cameraForward.x * cameraForward.x + cameraForward.z * cameraForward.z;
  return lenSq > 1e-4 ? Math.atan2(cameraForward.x, -cameraForward.z) : 0;
}

export class GeoAnchorEngine {
  private huntType: 'geolocation' | 'proximity';
  private pins: PinData[];
  private anchors = new Map<string, ARPinAnchorState>();

  // Rigid SE(2) world frame mapping WGS84 (originGps) <-> SLAM (originSlam, slamToNorthYawRad)
  private originGps: GpsFix | null = null;
  private collectedIds = new Set<string>();
  private placementAge = 0;
  private latestGps: GpsFix | null = null;
  private originCameraPos = new THREE.Vector3(0, 0, 0);
  private smoothedPhoneY = 0;
  private baseHoverY = 0;
  private hasInitializedOrigin = false;

  // Long-memory average of (compass - camera yaw), used once placement settles
  private northSin = 0;
  private northCos = 0;

  // Clockwise azimuth of SLAM -Z relative to True North (radians)
  private baseSlamToNorthYawRad = 0;
  private manualYawOffsetRad = 0;
  private manualYawLocked = false;
  private hasHeadingSeed = false;
  private walkCalibrated = false;
  private lastCompassTimestamp = 0;
  private sustainedCompassMismatchSec = 0;
  private prevCameraSlamYaw: number | null = null;
  private turnSettleCooldownSec = 0;

  // GPS drift filter state (only runs when a NEW GPS timestamp arrives)
  private lastProcessedGpsTimestamp = 0;
  private consecutiveDriftCount = 0;
  private lastDriftDirX = 0;
  private lastDriftDirY = 0;

  // Straight-path walking-trajectory calibration state
  private walkStartGps: GpsFix | null = null;
  private walkStartSlam = new THREE.Vector3();
  private lastWalkSampleSlam = new THREE.Vector3();
  private hasWalkSampleSlam = false;
  private walkPathLengthMeters = 0;
  private pendingLargeYawRad: number | null = null;

  constructor(hunt: Pick<HuntData, 'type' | 'pins'>) {
    this.huntType = hunt.type === 'proximity' ? 'proximity' : 'geolocation';
    this.pins = [...hunt.pins].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }

  private getEffectiveYawRad(): number {
    // Positive manualYawOffsetRad rotates AR pins clockwise (rightward on screen)
    return normalizeAngleRad(this.baseSlamToNorthYawRad - this.manualYawOffsetRad);
  }

  public syncExternalCollections(collectedPinIds: Set<string>): void {
    this.collectedIds = new Set(collectedPinIds);
    for (const anchor of this.anchors.values()) {
      anchor.collected = this.collectedIds.has(anchor.pinId) || Boolean(anchor.rawPin.collectedByUserId);
    }
  }

  public markCollected(pinId: string): void {
    this.collectedIds.add(pinId);
    const anchor = this.anchors.get(pinId);
    if (anchor) anchor.collected = true;
  }

  public seedInitialHeading(
    headingDeg: number,
    cameraYawRad = 0,
    cameraPosition?: THREE.Vector3
  ): void {
    if (this.walkCalibrated || this.manualYawLocked) return;
    // Compass headingDeg is the clockwise azimuth of camera forward from True North.
    // cameraYawRad is passed as -cameraSlamYaw so SLAM -Z azimuth = headingRad - cameraSlamYaw.
    const estimatedSlamYaw = normalizeAngleRad(degreesToRadians(headingDeg) + cameraYawRad);
    const oldYaw = this.getEffectiveYawRad();
    if (!this.hasHeadingSeed) {
      this.baseSlamToNorthYawRad = estimatedSlamYaw;
      this.hasHeadingSeed = true;
    } else {
      // Gentle pre-lock refinement
      this.baseSlamToNorthYawRad = lerpAngleRad(this.baseSlamToNorthYawRad, estimatedSlamYaw, 0.15);
    }
    if (cameraPosition && this.hasInitializedOrigin) {
      const newYaw = this.getEffectiveYawRad();
      this.rotateWorldFrameAroundCamera(oldYaw, newYaw, cameraPosition, true);
    }
  }

  /**
   * Continuous complementary compass-to-SLAM fusion:
   *  - Before walk calibration, smoothly tracks True North from fresh magnetometer samples
   *    (deadband <= 3° prevents visual shimmer; sustained mismatches > 20° converge quickly
   *    in ~0.7s so an initial uncalibrated reading never leaves West labeled as North).
   *  - Also snaps existing anchors around the player when the VERY FIRST compass reading
   *    arrives after pins have already spawned at default 0°.
   */
  private applyContinuousCompassFusion(
    headingDeg: number,
    headingAccuracyDeg: number,
    headingTimestamp: number,
    cameraSlamYaw: number,
    cameraPosition: THREE.Vector3,
    dtSec: number
  ): void {
    if (this.manualYawLocked) return;

    // Each compass sample belongs to the camera pose at the time it arrived.
    // Reusing it after a turn would simulate a sustained error in north.
    if (headingTimestamp > 0) {
      if (headingTimestamp <= this.lastCompassTimestamp || Date.now() - headingTimestamp > 1500) return;
      if (this.lastCompassTimestamp > 0) {
        dtSec = Math.min(0.1, (headingTimestamp - this.lastCompassTimestamp) / 1000);
      }
      this.lastCompassTimestamp = headingTimestamp;
    }

    const targetSlamYaw = normalizeAngleRad(degreesToRadians(headingDeg) - cameraSlamYaw);

    const oldYawSnapshot = this.prevCameraSlamYaw;
    this.prevCameraSlamYaw = cameraSlamYaw;
    const slamTurnRateDegPerSec =
      oldYawSnapshot !== null && dtSec > 0
        ? Math.abs(radiansToDegrees(shortestAngleDeltaRad(oldYawSnapshot, cameraSlamYaw))) / dtSec
        : 0;

    if (slamTurnRateDegPerSec > 18) {
      this.turnSettleCooldownSec = 0.25;
      this.sustainedCompassMismatchSec = 0;
    } else if (this.turnSettleCooldownSec > 0) {
      this.turnSettleCooldownSec = Math.max(0, this.turnSettleCooldownSec - dtSec);
    }

    // First-ever compass reading: snap immediately (even if origin/pins already spawned at 0°!)
    if (!this.hasHeadingSeed) {
      const oldYaw = this.getEffectiveYawRad();
      this.baseSlamToNorthYawRad = targetSlamYaw;
      this.hasHeadingSeed = true;
      this.sustainedCompassMismatchSec = 0;
      const newYaw = this.getEffectiveYawRad();
      this.rotateWorldFrameAroundCamera(oldYaw, newYaw, cameraPosition, true);
      return;
    }

    // While actively panning/turning, 6DoF SLAM tracks rotation at 0ms latency — wait 250ms
    // after turning stops before fusing magnetometer so lagged compass samples never pull pins!
    if (this.turnSettleCooldownSec > 0) {
      return;
    }

    // Once outdoor straight-walk GPS trajectory has locked True North, trust 6DoF SLAM
    // (only apply ultra-gentle drift trim if high-accuracy compass agrees within 35°)
    const deltaRad = shortestAngleDeltaRad(this.baseSlamToNorthYawRad, targetSlamYaw);
    const absDeltaDeg = Math.abs(radiansToDegrees(deltaRad));

    const accuracyWeight = headingAccuracyDeg <= 22 ? 1.0 : headingAccuracyDeg <= 38 ? 0.7 : 0.4;

    // Once placed, never chase individual compass samples: indoors they swing by
    // tens of degrees. Follow a long average, slowly, so loot stays put.
    if (!this.walkCalibrated && this.placementAge >= COMPASS_SETTLE_SEC) {
      const alpha = Math.min(1, (dtSec / COMPASS_AVERAGE_SEC) * accuracyWeight);
      this.northSin += (Math.sin(targetSlamYaw) - this.northSin) * alpha;
      this.northCos += (Math.cos(targetSlamYaw) - this.northCos) * alpha;
      const error = shortestAngleDeltaRad(
        this.baseSlamToNorthYawRad,
        Math.atan2(this.northSin, this.northCos)
      );
      if (Math.abs(radiansToDegrees(error)) <= SETTLED_DEADBAND_DEG) return;
      const maxStep = degreesToRadians(SETTLED_MAX_DEG_PER_SEC) * dtSec;
      const oldYaw = this.getEffectiveYawRad();
      this.baseSlamToNorthYawRad = normalizeAngleRad(
        this.baseSlamToNorthYawRad + Math.max(-maxStep, Math.min(maxStep, error))
      );
      this.rotateWorldFrameAroundCamera(oldYaw, this.getEffectiveYawRad(), cameraPosition, true);
      return;
    }
    // Seed the average with the settled heading.
    this.northSin = Math.sin(this.baseSlamToNorthYawRad);
    this.northCos = Math.cos(this.baseSlamToNorthYawRad);

    // 3° deadband eliminates high-frequency magnetometer micro-jitter
    if (absDeltaDeg <= 3.0) {
      this.sustainedCompassMismatchSec = 0;
      return;
    }

    if (this.walkCalibrated) {
      if (headingAccuracyDeg <= 22 && absDeltaDeg <= 35) {
        const oldYaw = this.getEffectiveYawRad();
        const gentleGain = Math.min(0.15, 0.25 * dtSec);
        this.baseSlamToNorthYawRad = normalizeAngleRad(
          this.baseSlamToNorthYawRad + deltaRad * gentleGain
        );
        const newYaw = this.getEffectiveYawRad();
        this.rotateWorldFrameAroundCamera(oldYaw, newYaw, cameraPosition, false);
      }
      return;
    }

    // Pre-walk-calibration: continuous responsive True-North tracking!
    // Require 0.16s of sustained mismatch for large jumps (> 25°) to reject 1-sample glitches,
    // then converge briskly (~3.6 rad/s gain, capped at 140 deg/s) so loot locks onto True North
    // within < 1 second instead of lagging for several seconds.
    if (absDeltaDeg > 25) {
      this.sustainedCompassMismatchSec += dtSec;
      if (this.sustainedCompassMismatchSec < 0.16) {
        return;
      }
    } else {
      this.sustainedCompassMismatchSec = 0;
    }

    const gainPerSec = (absDeltaDeg > 20 ? 3.6 : 2.6) * accuracyWeight;
    const maxStepRad = degreesToRadians(140) * dtSec;
    const stepRad = Math.max(
      -maxStepRad,
      Math.min(maxStepRad, deltaRad * Math.min(1, gainPerSec * dtSec))
    );

    const oldYaw = this.getEffectiveYawRad();
    this.baseSlamToNorthYawRad = normalizeAngleRad(this.baseSlamToNorthYawRad + stepRad);
    const newYaw = this.getEffectiveYawRad();
    // Rotate near and far pins together so their arrangement never distorts.
    this.rotateWorldFrameAroundCamera(oldYaw, newYaw, cameraPosition, true);
  }

  /**
   * Rigidly rotates the geo-to-SLAM world frame around the player's current cameraPosition
   * so nudging or flipping heading rotates all pins smoothly around the user (not around origin).
   */
  private rotateWorldFrameAroundCamera(
    oldEffectiveYawRad: number,
    newEffectiveYawRad: number,
    cameraPosition: THREE.Vector3,
    snapLockedPins: boolean
  ): void {
    if (!this.hasInitializedOrigin) return;

    if (this.huntType === 'geolocation' && this.originGps) {
      const playerEN = slamXZToEastNorth(
        cameraPosition.x - this.originCameraPos.x,
        cameraPosition.z - this.originCameraPos.z,
        oldEffectiveYawRad
      );
      const newPlayerXZ = eastNorthToSlamXZ(playerEN.east, playerEN.north, newEffectiveYawRad);
      this.originCameraPos.x = cameraPosition.x - newPlayerXZ.x;
      this.originCameraPos.z = cameraPosition.z - newPlayerXZ.z;

      // Automatic adjustments use the bounded glide in updateGeolocationAnchors.
      if (!snapLockedPins) return;
      for (const anchor of this.anchors.values()) {
        if (anchor.collected) continue;
        const pinLat = Number(anchor.rawPin.lat);
        const pinLng = Number(anchor.rawPin.lng);
        if (!Number.isFinite(pinLat) || !Number.isFinite(pinLng)) continue;
        const en = gpsDeltaToEastNorthMeters(this.originGps, { lat: pinLat, lng: pinLng });
        const xz = eastNorthToSlamXZ(en.east, en.north, newEffectiveYawRad);
        anchor.worldPos.x = this.originCameraPos.x + xz.x;
        anchor.worldPos.z = this.originCameraPos.z + xz.z;
      }
    } else if (this.huntType === 'proximity' && snapLockedPins) {
      // Matches eastNorthToSlamXZ(slamXZToEastNorth(rx, rz, oldYaw), newYaw)
      const delta = shortestAngleDeltaRad(oldEffectiveYawRad, newEffectiveYawRad);
      const c = Math.cos(delta);
      const s = Math.sin(delta);
      for (const anchor of this.anchors.values()) {
        if (anchor.collected) continue;
        const rx = anchor.worldPos.x - cameraPosition.x;
        const rz = anchor.worldPos.z - cameraPosition.z;
        anchor.worldPos.x = cameraPosition.x + rx * c + rz * s;
        anchor.worldPos.z = cameraPosition.z - rx * s + rz * c;
      }
    }
  }

  /**
   * Manually nudges map alignment clockwise by `deltaDeg` around the player's current position.
   * Locks manual alignment so automatic compass/walk drift does not fight the user.
   */
  public nudgeYawDeg(deltaDeg: number, cameraPosition: THREE.Vector3): void {
    const oldYaw = this.getEffectiveYawRad();
    this.manualYawOffsetRad = normalizeAngleRad(
      this.manualYawOffsetRad + degreesToRadians(deltaDeg)
    );
    this.manualYawLocked = true;
    const newYaw = this.getEffectiveYawRad();
    this.rotateWorldFrameAroundCamera(oldYaw, newYaw, cameraPosition, true);
  }

  /**
   * Sets an explicit manual compass offset in degrees [-180, 180] and rotates rigidly around player.
   */
  public setManualYawOffsetDeg(offsetDeg: number, cameraPosition: THREE.Vector3): void {
    const oldYaw = this.getEffectiveYawRad();
    this.manualYawOffsetRad = normalizeAngleRad(degreesToRadians(offsetDeg));
    this.manualYawLocked = Math.abs(this.manualYawOffsetRad) > 1e-4;
    const newYaw = this.getEffectiveYawRad();
    this.rotateWorldFrameAroundCamera(oldYaw, newYaw, cameraPosition, true);
  }

  public resetManualYawOffset(cameraPosition: THREE.Vector3): void {
    const oldYaw = this.getEffectiveYawRad();
    this.manualYawOffsetRad = 0;
    this.manualYawLocked = false;
    const newYaw = this.getEffectiveYawRad();
    this.rotateWorldFrameAroundCamera(oldYaw, newYaw, cameraPosition, true);
  }

  /**
   * Instant zero-refresh map realignment: re-anchors the rigid world frame directly at the
   * player's live SLAM camera pose using a fresh GPS fix & current compass heading.
   */
  public realignToMap(params: {
    cameraPosition: THREE.Vector3;
    cameraForward: THREE.Vector3;
    gpsFix: GpsFix | null;
    headingDeg: number | null;
    resetManualOffset?: boolean;
  }): void {
    const { cameraPosition, cameraForward, gpsFix, headingDeg, resetManualOffset = true } = params;
    const cameraSlamYaw = extractCameraSlamYaw(cameraForward);

    this.originCameraPos.copy(cameraPosition);
    this.smoothedPhoneY = cameraPosition.y;
    this.baseHoverY = cameraPosition.y - 0.12;

    if (resetManualOffset) {
      this.manualYawOffsetRad = 0;
      this.manualYawLocked = false;
    }

    if (headingDeg !== null) {
      this.baseSlamToNorthYawRad = normalizeAngleRad(
        degreesToRadians(headingDeg) - cameraSlamYaw
      );
      this.hasHeadingSeed = true;
    }

    this.placementAge = 0;
    this.lastCompassTimestamp = 0;
    this.prevCameraSlamYaw = null;
    this.turnSettleCooldownSec = this.sustainedCompassMismatchSec = 0;
    this.walkCalibrated = false;
    this.pendingLargeYawRad = null;
    this.consecutiveDriftCount = 0;
    this.walkPathLengthMeters = 0;
    this.hasWalkSampleSlam = false;
    this.walkStartSlam.copy(cameraPosition);

    const effectiveGps = gpsFix ?? this.latestGps ?? this.originGps;
    if (this.huntType === 'geolocation' && effectiveGps) {
      this.originGps = effectiveGps;
      this.latestGps = effectiveGps;
      this.walkStartGps = effectiveGps;
      this.lastProcessedGpsTimestamp = effectiveGps.timestamp;

      // Preserve collected states while cleanly re-anchoring every remaining pin to the map
      this.anchors.clear();
      this.initializeGeolocationAnchors(effectiveGps);
      this.hasInitializedOrigin = true;
    } else if (this.huntType === 'proximity') {
      this.anchors.clear();
      this.initializeProximityAnchors();
      this.hasInitializedOrigin = true;
    } else {
      this.anchors.clear();
      this.hasInitializedOrigin = false;
    }
  }

  /** Backward-compatible recenter wrapper (now respects actual camera yaw cleanly). */
  public recenter(
    cameraPos?: THREE.Vector3,
    headingDeg: number | null = null,
    cameraYawRad = 0,
    gpsFix?: GpsFix | null
  ): void {
    if (!cameraPos) {
      this.anchors.clear();
      this.originGps = this.latestGps = this.walkStartGps = null;
      this.hasInitializedOrigin = this.hasHeadingSeed = this.walkCalibrated = false;
      this.manualYawLocked = this.hasWalkSampleSlam = false;
      this.lastCompassTimestamp = 0;
      this.smoothedPhoneY = this.baseHoverY = 0;
      this.placementAge = this.manualYawOffsetRad = this.baseSlamToNorthYawRad = 0;
      this.pendingLargeYawRad = this.prevCameraSlamYaw = null;
      this.consecutiveDriftCount = this.turnSettleCooldownSec = this.sustainedCompassMismatchSec = 0;
      return;
    }
    const fwd = new THREE.Vector3(Math.sin(cameraYawRad), 0, -Math.cos(cameraYawRad));
    this.realignToMap({
      cameraPosition: cameraPos,
      cameraForward: fwd,
      gpsFix: gpsFix ?? this.latestGps,
      headingDeg,
      resetManualOffset: true,
    });
  }

  /**
   * Call with the first pose after a tracking loss. SLAM may come back with a
   * shifted origin; an implausibly large jump moves the whole map along with the
   * camera so every pin keeps its place relative to the player.
   */
  public resumeTracking(
    previous: THREE.Vector3,
    current: THREE.Vector3,
    gapSec: number
  ): void {
    if (!this.hasInitializedOrigin) return;
    const dx = current.x - previous.x;
    const dz = current.z - previous.z;
    if (Math.hypot(dx, dz) <= 1.5 + 1.5 * gapSec) return;
    this.originCameraPos.x += dx;
    this.originCameraPos.z += dz;
    for (const anchor of this.anchors.values()) {
      anchor.worldPos.x += dx;
      anchor.worldPos.z += dz;
    }
    this.walkStartGps = null;
    this.walkPathLengthMeters = 0;
    this.hasWalkSampleSlam = false;
    this.pendingLargeYawRad = null;
  }

  /**
   * Called every frame with current camera pose & latest GPS fixes.
   */
  public update(params: {
    cameraPosition: THREE.Vector3;
    cameraForward: THREE.Vector3;
    gpsFix: GpsFix | null;
    rawGpsFix?: GpsFix | null;
    headingDeg: number | null;
    headingAccuracyDeg?: number;
    headingTimestamp?: number;
    dtSec?: number;
  }): ARPinAnchorState[] {
    const {
      cameraPosition,
      cameraForward,
      gpsFix,
      rawGpsFix,
      headingDeg,
      headingAccuracyDeg = 18,
      headingTimestamp = 0,
      dtSec = 1 / 60,
    } = params;
    const cameraSlamYaw = extractCameraSlamYaw(cameraForward);
    if (this.hasInitializedOrigin) this.placementAge += dtSec;

    if (headingDeg !== null && Math.hypot(cameraForward.x, cameraForward.z) > 0.25) {
      this.applyContinuousCompassFusion(
        headingDeg,
        headingAccuracyDeg,
        headingTimestamp,
        cameraSlamYaw,
        cameraPosition,
        Math.min(0.1, Math.max(0.004, dtSec))
      );
    }

    if (!this.hasInitializedOrigin) {
      this.originCameraPos.copy(cameraPosition);
      this.smoothedPhoneY = cameraPosition.y;
      // Place coins right at comfortable phone/horizon hover height relative to camera
      this.baseHoverY = cameraPosition.y - 0.12;
      if (this.huntType === 'proximity') {
        this.initializeProximityAnchors();
        this.hasInitializedOrigin = true;
      } else if (gpsFix) {
        this.originGps = gpsFix;
        this.latestGps = gpsFix;
        this.lastProcessedGpsTimestamp = gpsFix.timestamp;
        this.walkStartGps = rawGpsFix ?? gpsFix;
        this.walkStartSlam.copy(cameraPosition);
        this.lastWalkSampleSlam.copy(cameraPosition);
        this.hasWalkSampleSlam = true;
        this.walkPathLengthMeters = 0;
        this.initializeGeolocationAnchors(gpsFix);
        this.hasInitializedOrigin = true;
      }
    } else if (Math.abs(cameraPosition.y - this.smoothedPhoneY) > 1e-6) {
      // Smoothly adapt virtual horizon & object elevation to the user's phone height
      // so walking up/down hills or stairs never leaves loot 25 ft overhead or underground.
      const clampedDt = Math.min(0.5, Math.max(0.004, dtSec));
      const yAlpha = 1 - Math.exp(-clampedDt / 0.45);
      this.smoothedPhoneY += (cameraPosition.y - this.smoothedPhoneY) * yAlpha;
      if (Math.abs(cameraPosition.y - this.smoothedPhoneY) <= 1e-6) {
        this.smoothedPhoneY = cameraPosition.y;
      }
      this.baseHoverY = this.smoothedPhoneY - 0.12;
    }

    if (this.huntType === 'proximity') {
      for (const anchor of this.anchors.values()) {
        if (anchor.collected) continue;
        if (Math.abs(anchor.worldPos.y - this.baseHoverY) > 1e-6) {
          anchor.worldPos.y = this.baseHoverY;
        }
        anchor.realDistanceMeters = Math.hypot(
          anchor.worldPos.x - cameraPosition.x,
          anchor.worldPos.y - cameraPosition.y,
          anchor.worldPos.z - cameraPosition.z
        );
      }
      return Array.from(this.anchors.values());
    }

    // Track cumulative walked SLAM path length for straightness check
    if (this.hasWalkSampleSlam) {
      const stepDx = cameraPosition.x - this.lastWalkSampleSlam.x;
      const stepDz = cameraPosition.z - this.lastWalkSampleSlam.z;
      const stepLen = Math.hypot(stepDx, stepDz);
      if (stepLen >= 3.0) {
        // SLAM tracking discontinuity or app-resume jump: discard current calibration segment
        this.walkStartGps = null;
        this.walkPathLengthMeters = 0;
        this.pendingLargeYawRad = null;
      } else if (stepLen > 0.02) {
        this.walkPathLengthMeters += stepLen;
      }
      this.lastWalkSampleSlam.copy(cameraPosition);
    } else {
      this.lastWalkSampleSlam.copy(cameraPosition);
      this.hasWalkSampleSlam = true;
    }

    // Geolocation Hunt update: only process GPS drift/calibration when a NEW GPS fix arrives
    if (gpsFix) {
      this.latestGps = gpsFix;
      const isNewFix = gpsFix.timestamp !== this.lastProcessedGpsTimestamp;
      if (isNewFix) {
        this.lastProcessedGpsTimestamp = gpsFix.timestamp;
        this.tryWalkTrajectoryCalibration(cameraPosition, rawGpsFix ?? gpsFix);
        this.applyBoundedGpsDriftCorrection(cameraPosition, gpsFix);
      }
    }
    this.updateGeolocationAnchors(cameraPosition, dtSec);

    return Array.from(this.anchors.values());
  }

  private initializeProximityAnchors(): void {
    const yaw = this.getEffectiveYawRad();
    this.pins.forEach((pin, idx) => {
      const distFt = Number(pin.distanceFt ?? 0);
      const dirStr = pin.directionStr || 'N';
      const en = proximityPinToEastNorthMeters(distFt, dirStr) ?? {
        east: 0,
        north: Math.max(2.5, distFt * 0.3048),
        distance: Math.max(2.5, distFt * 0.3048),
      };

      const xz = eastNorthToSlamXZ(en.east, en.north, yaw);
      const worldPos = {
        x: this.originCameraPos.x + xz.x,
        y: this.baseHoverY,
        z: this.originCameraPos.z + xz.z,
      };

      this.anchors.set(pin.id, {
        pinId: pin.id,
        order: pin.order ?? idx,
        objectType: resolveObjectType(pin),
        worldPos,
        phase: 'locked',
        realDistanceMeters: en.distance,
        collected: this.collectedIds.has(pin.id) || Boolean(pin.collectedByUserId),
        label: `#${(pin.order ?? idx) + 1} · ${dirStr}`,
        rawPin: pin,
      });
    });
  }

  private initializeGeolocationAnchors(gpsFix: GpsFix): void {
    const lockRadius = AR_GAMEPLAY_CONFIG.tracking.localLockRadiusMeters;
    const yaw = this.getEffectiveYawRad();

    this.pins.forEach((pin, idx) => {
      if (pin.lat == null || pin.lng == null) return;
      const lat = Number(pin.lat);
      const lng = Number(pin.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

      const en = gpsDeltaToEastNorthMeters(gpsFix, { lat, lng });
      const xz = eastNorthToSlamXZ(en.east, en.north, yaw);
      const isNear = en.distance <= lockRadius;

      const worldPos = {
        x: this.originCameraPos.x + xz.x,
        y: this.baseHoverY,
        z: this.originCameraPos.z + xz.z,
      };

      this.anchors.set(pin.id, {
        pinId: pin.id,
        order: pin.order ?? idx,
        objectType: resolveObjectType(pin),
        worldPos,
        phase: isNear ? 'locked' : 'far',
        realDistanceMeters: en.distance,
        collected: this.collectedIds.has(pin.id) || Boolean(pin.collectedByUserId),
        label: `#${(pin.order ?? idx) + 1}`,
        rawPin: pin,
      });
    });
  }

  /**
   * Straight-path walking-trajectory North calibration with strict outlier & turn rejection.
   * Prevents turning around, walking in loops, or GPS spikes from ever swinging objects 180°.
   */
  private tryWalkTrajectoryCalibration(cameraPosition: THREE.Vector3, gpsFix: GpsFix): void {
    // Respect explicit user manual alignment
    if (this.manualYawLocked) return;

    // Require high accuracy on BOTH start and end fixes
    if (gpsFix.accuracy > 12) return;

    if (!this.walkStartGps || this.walkStartGps.accuracy > 12) {
      this.walkStartGps = gpsFix;
      this.walkStartSlam.copy(cameraPosition);
      this.walkPathLengthMeters = 0;
      return;
    }

    const slamDx = cameraPosition.x - this.walkStartSlam.x;
    const slamDz = cameraPosition.z - this.walkStartSlam.z;
    const netSlamDist = Math.hypot(slamDx, slamDz);

    // If the user turned sharply or walked in a curve/loop, reset the calibration window!
    if (this.walkPathLengthMeters > 4.0 && netSlamDist / this.walkPathLengthMeters < 0.82) {
      this.walkStartGps = gpsFix;
      this.walkStartSlam.copy(cameraPosition);
      this.walkPathLengthMeters = 0;
      this.pendingLargeYawRad = null;
      return;
    }

    const worstAccuracy = Math.max(gpsFix.accuracy, this.walkStartGps.accuracy);
    const minWalk = Math.max(
      12,
      AR_GAMEPLAY_CONFIG.tracking.walkCalibrationMinDistanceMeters,
      worstAccuracy * 1.8
    );
    if (netSlamDist < minWalk) return;

    const gpsDelta = gpsDeltaToEastNorthMeters(this.walkStartGps, gpsFix);
    // Require strong scale agreement between SLAM distance and GPS distance
    const scaleRatio = gpsDelta.distance / Math.max(0.01, netSlamDist);
    if (gpsDelta.distance < minWalk * 0.7 || scaleRatio < 0.65 || scaleRatio > 1.45) {
      // Slide window forward so stale noisy start fix doesn't linger
      this.walkStartGps = gpsFix;
      this.walkStartSlam.copy(cameraPosition);
      this.walkPathLengthMeters = 0;
      return;
    }

    const estimatedYaw = estimateSlamToNorthYawFromMotion(
      { dx: slamDx, dz: slamDz },
      { east: gpsDelta.east, north: gpsDelta.north }
    );

    if (estimatedYaw === null) return;

    const currentYaw = this.getEffectiveYawRad();
    const deltaYaw = shortestAngleDeltaRad(currentYaw, estimatedYaw);
    const absDeltaDeg = Math.abs(radiansToDegrees(deltaYaw));

    // Slide window forward after consuming this straight segment
    this.walkStartGps = gpsFix;
    this.walkStartSlam.copy(cameraPosition);
    this.walkPathLengthMeters = 0;

    // Innovation gate: large corrections (> 35°) require TWO consecutive consistent straight
    // walk segments before being accepted, completely eliminating single-spike 180° flips.
    if (absDeltaDeg > 35) {
      if (this.pendingLargeYawRad === null) {
        this.pendingLargeYawRad = estimatedYaw;
        return;
      }
      const agreementDeg = Math.abs(
        radiansToDegrees(shortestAngleDeltaRad(this.pendingLargeYawRad, estimatedYaw))
      );
      if (agreementDeg > 30) {
        this.pendingLargeYawRad = estimatedYaw;
        return;
      }
      this.pendingLargeYawRad = null;
    } else {
      this.pendingLargeYawRad = null;
    }

    const oldYaw = this.getEffectiveYawRad();
    const blend = this.walkCalibrated ? 0.2 : 0.45;
    // Clamp per-update yaw step to <= 25° so far pins glide calmly instead of snapping
    const maxStepRad = degreesToRadians(25);
    const appliedDelta = Math.max(-maxStepRad, Math.min(maxStepRad, deltaYaw * blend));
    this.baseSlamToNorthYawRad = normalizeAngleRad(this.baseSlamToNorthYawRad + appliedDelta);
    this.walkCalibrated = true;
    this.hasHeadingSeed = true;

    const newYaw = this.getEffectiveYawRad();
    this.rotateWorldFrameAroundCamera(oldYaw, newYaw, cameraPosition, false);
  }

  /**
   * Slow, deadband-gated translational drift correction on the rigid world origin.
   * Normal GPS jitter inside the deadband causes 0.0m of object movement.
   */
  private applyBoundedGpsDriftCorrection(cameraPosition: THREE.Vector3, gpsFix: GpsFix): void {
    if (!this.originGps || !this.hasInitializedOrigin) return;
    if (gpsFix.accuracy > 18) return;

    const yaw = this.getEffectiveYawRad();
    const predEN = slamXZToEastNorth(
      cameraPosition.x - this.originCameraPos.x,
      cameraPosition.z - this.originCameraPos.z,
      yaw
    );
    const measEN = gpsDeltaToEastNorthMeters(this.originGps, gpsFix);
    const errEast = measEN.east - predEN.east;
    const errNorth = measEN.north - predEN.north;
    const errDist = Math.hypot(errEast, errNorth);

    const deadband = Math.max(4.5, gpsFix.accuracy * 0.8);
    if (errDist <= deadband) {
      this.consecutiveDriftCount = 0;
      return;
    }

    const dirX = errEast / errDist;
    const dirY = errNorth / errDist;

    if (
      this.consecutiveDriftCount > 0 &&
      dirX * this.lastDriftDirX + dirY * this.lastDriftDirY >= 0.45
    ) {
      this.consecutiveDriftCount += 1;
    } else {
      this.consecutiveDriftCount = 1;
    }
    this.lastDriftDirX = dirX;
    this.lastDriftDirY = dirY;

    // Require 3 consecutive directionally-consistent fixes before shifting the rigid world frame
    if (this.consecutiveDriftCount < 3) return;

    // Apply a small, strictly rate-limited correction (max 1.2m per confirmed fix)
    const excessMeters = errDist - deadband;
    const shiftMeters = Math.min(1.2, excessMeters * 0.25);
    const shiftXZ = eastNorthToSlamXZ(dirX * shiftMeters, dirY * shiftMeters, yaw);
    this.originCameraPos.x -= shiftXZ.x;
    this.originCameraPos.z -= shiftXZ.z;
  }

  private updateGeolocationAnchors(cameraPosition: THREE.Vector3, dtSec: number): void {
    if (!this.originGps) return;
    const yaw = this.getEffectiveYawRad();
    const blend = 1 - Math.exp(-dtSec / 1.5);
    for (const anchor of this.anchors.values()) {
      if (anchor.collected) continue;
      const pos = anchor.worldPos;
      if (Math.abs(pos.y - this.baseHoverY) > 1e-6) {
        pos.y = this.baseHoverY;
      }
      if (anchor.phase === 'far') {
        const en = gpsDeltaToEastNorthMeters(this.originGps, {
          lat: Number(anchor.rawPin.lat),
          lng: Number(anchor.rawPin.lng),
        });
        const offset = eastNorthToSlamXZ(en.east, en.north, yaw);
        const dx = this.originCameraPos.x + offset.x - pos.x;
        const dz = this.originCameraPos.z + offset.z - pos.z;
        const gain = Math.min(blend, 2 * dtSec / Math.max(0.001, Math.hypot(dx, dz)));
        pos.x += dx * gain;
        pos.z += dz * gain;
        if (Math.hypot(pos.x - cameraPosition.x, pos.z - cameraPosition.z)
            <= AR_GAMEPLAY_CONFIG.tracking.localLockRadiusMeters) {
          anchor.phase = 'locked';
        }
      }
      anchor.realDistanceMeters = cameraPosition.distanceTo(pos);
    }
  }

  public getSlamToNorthYawDeg(): number {
    return radiansToDegrees(this.getEffectiveYawRad());
  }

  public getManualYawOffsetDeg(): number {
    return radiansToDegrees(this.manualYawOffsetRad);
  }

  public isManualYawLocked(): boolean {
    return this.manualYawLocked;
  }

  public isWalkCalibrated(): boolean {
    return this.walkCalibrated;
  }

  public getOriginGps(): GpsFix | null {
    return this.originGps;
  }

  public getAnchors(): ARPinAnchorState[] {
    return Array.from(this.anchors.values());
  }
}
