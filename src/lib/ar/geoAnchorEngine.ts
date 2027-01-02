/**
 * GeoAnchorEngine: places every pin in the AR world and keeps it there.
 *
 * All pins hang off ONE rigid frame (an origin and a rotation), so their arrangement
 * can never distort. `WorldFit` works out where that frame belongs from GPS, compass
 * and the walked path. This class decides when it is acceptable to move it:
 *
 *  - Ordinary GPS and compass noise stays inside a deadband and moves nothing.
 *  - Loot the player is standing next to does not move while they can see it.
 *  - Corrections run slowly while loot is on screen and faster while it is not.
 *  - A correction that starts runs to completion, so loot settles in the right
 *    place instead of parking at the edge of the deadband.
 */

import * as THREE from 'three';
import type { HuntData, PinData } from '@/types/hunt';
import { AR_GAMEPLAY_CONFIG } from './experienceConfig';
import {
  degreesToRadians,
  eastNorthToSlamXZ,
  gpsDeltaToEastNorthMeters,
  normalizeAngleRad,
  proximityPinToEastNorthMeters,
  radiansToDegrees,
  shortestAngleDeltaRad,
  slamXZToEastNorth,
} from './geoMath';
import type { ARPinAnchorState, GpsFix, LootObjectType } from './types';
import { WorldFit } from './worldFit';

/** Seconds after placement during which north is still followed closely. */
const SETTLE_SEC = 5;
/** Loot closer than this, and in view, is never moved. */
const HANDS_OFF_METERS = 7;
/** Half the horizontal view, with margin, for deciding what the player can see. */
const IN_VIEW_COS = Math.cos(degreesToRadians(38));
/** Loot the player has been next to keeps its place until they are this far away. */
const NEAR_RELEASE_METERS = 30;
/** How long GPS must insist before loot within the lock radius is moved. */
const NEAR_CORRECTION_HOLD_SEC = 10;
/** Loot floats this far below the phone. */
const HOVER_BELOW_PHONE = 0.12;
/** Phone-height changes smaller than this while standing still are the player's arm, not a hill. */
const ARM_RANGE_METERS = 0.6;
/** Heading learned from walking is trusted once it is this certain. */
const WALK_CALIBRATED_RAD = degreesToRadians(12);
const MAX_GPS_LAG_MS = 4000;

function resolveObjectType(pin: PinData): LootObjectType {
  if (pin.objectType === 'giftCard') return 'giftCard';
  if (pin.objectType === 'dollarSign') return 'dollarSign';
  return 'coin';
}

function cameraYaw(forward: THREE.Vector3): number {
  return forward.x * forward.x + forward.z * forward.z > 1e-4
    ? Math.atan2(forward.x, -forward.z)
    : 0;
}

/** What a restarted camera session needs to put loot back where it was. */
export interface PlacementSnapshot {
  originGps: GpsFix | null;
  /** Player position from the origin, in metres. */
  east: number;
  north: number;
  /** True azimuth the camera faces. */
  headingRad: number;
  headingSigmaRad: number;
  /** The player lined the map up by hand. */
  manual: boolean;
}

export class GeoAnchorEngine {
  private readonly huntType: 'geolocation' | 'proximity';
  private readonly pins: PinData[];
  private readonly anchors = new Map<string, ARPinAnchorState>();
  /** Pin offsets from the frame origin, in metres. */
  private readonly offsets = new Map<string, { east: number; north: number }>();
  private collectedIds = new Set<string>();

  // The frame: where the map origin sits in the AR world, and which way it is turned
  private originGps: GpsFix | null = null;
  private originX = 0;
  private originZ = 0;
  /** Clockwise azimuth of SLAM -Z from true north. */
  private yawRad = 0;
  private manualYawOffsetRad = 0;
  private manualYawLocked = false;
  private placed = false;
  private placementAge = 0;

  private readonly fit = new WorldFit();
  private hasHeading = false;
  private yawCorrecting = false;
  private moveCorrecting = false;
  private nearErrorSec = 0;
  private walkCalibrated = false;
  private yawSigmaRad = Math.PI;

  private latestGps: GpsFix | null = null;
  private lastFixTimestamp = 0;
  private poseHistory: Array<{ t: number; x: number; z: number }> = [];

  private lastCompassTimestamp = 0;
  private lastCameraYaw: number | null = null;
  private turnCooldownSec = 0;

  private hoverY = 0;
  private besideLoot = false;
  private lastCameraXZ: { x: number; z: number } | null = null;

  constructor(hunt: Pick<HuntData, 'type' | 'pins'>) {
    this.huntType = hunt.type === 'proximity' ? 'proximity' : 'geolocation';
    this.pins = [...hunt.pins].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }

  /** Footstep counting drifts far sooner than camera tracking, so GPS has to count for more. */
  public setPositionSource(source: 'camera' | 'steps'): void {
    this.fit.setMemoryMeters(source === 'camera' ? 120 : 25);
  }

  private effectiveYaw(): number {
    // A positive manual offset turns loot clockwise (rightward on screen)
    return normalizeAngleRad(this.yawRad - this.manualYawOffsetRad);
  }

  // ---------------------------------------------------------------- collections

  public syncExternalCollections(collectedPinIds: Set<string>): void {
    this.collectedIds = new Set(collectedPinIds);
    for (const anchor of this.anchors.values()) {
      anchor.collected =
        this.collectedIds.has(anchor.pinId) || Boolean(anchor.rawPin.collectedByUserId);
    }
  }

  public markCollected(pinId: string): void {
    this.collectedIds.add(pinId);
    const anchor = this.anchors.get(pinId);
    if (anchor) anchor.collected = true;
  }

  // ------------------------------------------------------------ manual alignment

  /** Turns the map clockwise around the player and stops automatic north from fighting it. */
  public nudgeYawDeg(deltaDeg: number, cameraPosition: THREE.Vector3): void {
    this.setManualOffset(this.manualYawOffsetRad + degreesToRadians(deltaDeg), true, cameraPosition);
  }

  public setManualYawOffsetDeg(offsetDeg: number, cameraPosition: THREE.Vector3): void {
    const offset = degreesToRadians(offsetDeg);
    this.setManualOffset(offset, Math.abs(offset) > 1e-4, cameraPosition);
  }

  public resetManualYawOffset(cameraPosition: THREE.Vector3): void {
    this.setManualOffset(0, false, cameraPosition);
  }

  private setManualOffset(offsetRad: number, locked: boolean, cameraPosition: THREE.Vector3): void {
    const before = this.effectiveYaw();
    this.manualYawOffsetRad = normalizeAngleRad(offsetRad);
    this.manualYawLocked = locked;
    this.yawCorrecting = false;
    this.turnOriginAround(cameraPosition, shortestAngleDeltaRad(before, this.effectiveYaw()));
    this.writeAnchors(cameraPosition);
  }

  /** Throws away the current placement and lines up again from this exact pose. */
  public realignToMap(params: {
    cameraPosition: THREE.Vector3;
    cameraForward: THREE.Vector3;
    gpsFix: GpsFix | null;
    headingDeg: number | null;
    resetManualOffset?: boolean;
  }): void {
    const { cameraPosition, cameraForward, gpsFix, headingDeg, resetManualOffset = true } = params;
    if (resetManualOffset) {
      this.manualYawOffsetRad = 0;
      this.manualYawLocked = false;
    }

    this.fit.clearGps();
    this.fit.clearHeading();
    this.resetCorrections();
    if (headingDeg !== null) {
      const heading = degreesToRadians(headingDeg);
      this.yawRad = normalizeAngleRad(heading - cameraYaw(cameraForward));
      this.fit.addCompass(this.yawRad, heading, 18, 0.5);
      this.hasHeading = true;
    }

    this.anchors.clear();
    this.placed = false;
    const fix = gpsFix ?? this.latestGps ?? this.originGps;
    if (this.huntType === 'proximity' || fix) this.place(cameraPosition, fix);
  }

  /** Forgets everything and places again on the next update. */
  public recenter(): void {
    this.anchors.clear();
    this.fit.clearGps();
    this.fit.clearHeading();
    this.resetCorrections();
    this.originGps = this.latestGps = null;
    this.placed = this.hasHeading = this.manualYawLocked = false;
    this.manualYawOffsetRad = this.yawRad = 0;
  }

  private resetCorrections(): void {
    this.placementAge = this.nearErrorSec = 0;
    this.yawCorrecting = this.moveCorrecting = this.walkCalibrated = false;
    this.yawSigmaRad = Math.PI;
    this.lastCompassTimestamp = 0;
    this.lastCameraYaw = null;
    this.turnCooldownSec = 0;
    this.poseHistory = [];
    this.lastCameraXZ = null;
  }

  // ------------------------------------------------------- tracking interruptions

  /**
   * Call with the first pose after a tracking loss when the camera pose itself is
   * not stabilised. An implausible jump moves the map along with the camera.
   */
  public resumeTracking(previous: THREE.Vector3, current: THREE.Vector3, gapSec: number): void {
    if (!this.placed) return;
    const dx = current.x - previous.x;
    const dz = current.z - previous.z;
    if (Math.hypot(dx, dz) <= 1.5 + 1.5 * gapSec) return;
    this.originX += dx;
    this.originZ += dz;
    this.fit.shift(dx, dz);
    this.noteTrackingSlip();
    this.writeAnchors(current);
  }

  /** The tracker jumped and was held in place: what was learned before is now less certain. */
  public noteTrackingSlip(): void {
    this.fit.loosen();
    this.poseHistory = [];
    this.lastCameraXZ = null;
  }

  public snapshot(
    cameraPosition: THREE.Vector3,
    cameraForward: THREE.Vector3
  ): PlacementSnapshot | null {
    if (!this.placed) return null;
    const yaw = this.effectiveYaw();
    const en = slamXZToEastNorth(
      cameraPosition.x - this.originX,
      cameraPosition.z - this.originZ,
      yaw
    );
    return {
      originGps: this.originGps,
      ...en,
      headingRad: normalizeAngleRad(yaw + cameraYaw(cameraForward)),
      headingSigmaRad: this.manualYawLocked ? degreesToRadians(5) : this.yawSigmaRad,
      manual: this.manualYawLocked,
    };
  }

  /** Starts from a heading learned earlier, e.g. before the camera was reloaded. */
  public seedHeading(headingRad: number, sigmaRad: number, cameraForward: THREE.Vector3): void {
    if (this.placed) return;
    this.yawRad = normalizeAngleRad(headingRad - cameraYaw(cameraForward));
    this.fit.setHeadingPrior(this.yawRad, sigmaRad);
    this.hasHeading = true;
  }

  /** Puts everything back where a previous camera session had it. */
  public restorePlacement(
    saved: PlacementSnapshot,
    headingRad: number,
    cameraPosition: THREE.Vector3,
    cameraForward: THREE.Vector3
  ): void {
    if (this.placed || (this.huntType === 'geolocation' && !saved.originGps)) return;
    this.seedHeading(headingRad, saved.headingSigmaRad, cameraForward);
    this.manualYawLocked = saved.manual;
    this.place(cameraPosition, saved.originGps);
    const walked = eastNorthToSlamXZ(saved.east, saved.north, this.yawRad);
    this.originX = cameraPosition.x - walked.x;
    this.originZ = cameraPosition.z - walked.z;
    this.fit.clearGps();
    this.fit.addGps(cameraPosition, saved, 6);
    this.placementAge = SETTLE_SEC;
    this.writeAnchors(cameraPosition);
  }

  // ------------------------------------------------------------------ per frame

  /** Called every frame with the camera pose and the newest sensor readings. */
  public update(params: {
    cameraPosition: THREE.Vector3;
    cameraForward: THREE.Vector3;
    gpsFix: GpsFix | null;
    rawGpsFix?: GpsFix | null;
    headingDeg: number | null;
    headingAccuracyDeg?: number;
    headingTimestamp?: number;
    dtSec?: number;
    /** False while the pose is estimated, so nothing is learned from it. */
    learn?: boolean;
  }): ARPinAnchorState[] {
    const {
      cameraPosition,
      cameraForward,
      gpsFix,
      rawGpsFix,
      headingDeg,
      headingAccuracyDeg = 18,
      headingTimestamp = 0,
      learn = true,
    } = params;
    const dt = Math.min(1, Math.max(0.001, params.dtSec ?? 1 / 60));

    if (learn && headingDeg !== null && Math.hypot(cameraForward.x, cameraForward.z) > 0.25) {
      this.learnCompass(
        headingDeg,
        headingAccuracyDeg,
        headingTimestamp,
        cameraYaw(cameraForward),
        cameraPosition,
        dt
      );
    }

    if (!this.placed) {
      if (this.huntType === 'proximity' || gpsFix) this.place(cameraPosition, gpsFix);
      return Array.from(this.anchors.values());
    }

    this.placementAge += dt;
    this.followPhoneHeight(cameraPosition, dt);

    if (learn) {
      this.fit.trackCamera(cameraPosition.x, cameraPosition.z);
      this.rememberPose(cameraPosition);
    }
    if (gpsFix) this.latestGps = gpsFix;
    const fix = rawGpsFix ?? gpsFix;
    if (learn && this.huntType === 'geolocation' && fix && fix.timestamp !== this.lastFixTimestamp) {
      this.lastFixTimestamp = fix.timestamp;
      this.learnGps(fix, cameraPosition);
    }

    this.steerFrame(cameraPosition, cameraForward, dt);
    this.writeAnchors(cameraPosition);
    return Array.from(this.anchors.values());
  }

  private place(cameraPosition: THREE.Vector3, fix: GpsFix | null): void {
    this.originX = cameraPosition.x;
    this.originZ = cameraPosition.z;
    this.hoverY = cameraPosition.y - HOVER_BELOW_PHONE;
    this.placementAge = 0;
    this.offsets.clear();

    if (this.huntType === 'geolocation' && fix) {
      this.originGps = this.latestGps = fix;
      this.lastFixTimestamp = fix.timestamp;
      this.fit.addGps(cameraPosition, { east: 0, north: 0 }, fix.accuracy);
    }

    this.pins.forEach((pin, idx) => {
      const order = pin.order ?? idx;
      let en: { east: number; north: number; distance: number };
      let label = `#${order + 1}`;
      if (this.huntType === 'proximity') {
        const distFt = Number(pin.distanceFt ?? 0);
        const direction = pin.directionStr || 'N';
        const ahead = Math.max(2.5, distFt * 0.3048);
        en = proximityPinToEastNorthMeters(distFt, direction) ?? { east: 0, north: ahead, distance: ahead };
        label += ` · ${direction}`;
      } else {
        const lat = Number(pin.lat);
        const lng = Number(pin.lng);
        if (pin.lat == null || pin.lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
        en = gpsDeltaToEastNorthMeters(this.originGps!, { lat, lng });
      }
      this.offsets.set(pin.id, en);
      this.anchors.set(pin.id, {
        pinId: pin.id,
        order,
        objectType: resolveObjectType(pin),
        worldPos: { x: 0, y: this.hoverY, z: 0 },
        phase: this.huntType === 'proximity' ? 'locked' : 'far',
        realDistanceMeters: en.distance,
        collected: this.collectedIds.has(pin.id) || Boolean(pin.collectedByUserId),
        label,
        rawPin: pin,
      });
    });
    this.placed = true;
    this.writeAnchors(cameraPosition);
    this.besideLoot = this.getAnchors().some((a) => a.phase === 'locked');
  }

  private writeAnchors(cameraPosition: THREE.Vector3): void {
    const yaw = this.effectiveYaw();
    for (const anchor of this.anchors.values()) {
      const en = this.offsets.get(anchor.pinId)!;
      const xz = eastNorthToSlamXZ(en.east, en.north, yaw);
      const pos = anchor.worldPos;
      pos.x = this.originX + xz.x;
      pos.y = this.hoverY;
      pos.z = this.originZ + xz.z;
      anchor.realDistanceMeters = cameraPosition.distanceTo(pos);
      if (
        Math.hypot(pos.x - cameraPosition.x, pos.z - cameraPosition.z) <=
        AR_GAMEPLAY_CONFIG.tracking.localLockRadiusMeters
      ) {
        anchor.phase = 'locked';
      }
    }
  }

  /**
   * Hills change the phone's height as the player walks; raising an arm or crouching
   * changes it on the spot. Loot follows the first and ignores the second.
   */
  private followPhoneHeight(cameraPosition: THREE.Vector3, dt: number): void {
    const last = this.lastCameraXZ;
    const walked = last ? Math.hypot(cameraPosition.x - last.x, cameraPosition.z - last.z) : 0;
    this.lastCameraXZ = { x: cameraPosition.x, z: cameraPosition.z };
    const gap = cameraPosition.y - HOVER_BELOW_PHONE - this.hoverY;
    // Tiny sway is not walking.
    let follow = walked / dt > 0.25 ? 1 - Math.exp(-walked / 2) : 0;
    // With nothing close by, height only decides where the horizon sits.
    if (!this.besideLoot) follow = Math.max(follow, 1 - Math.exp(-dt / 0.8));
    else if (Math.abs(gap) > ARM_RANGE_METERS) follow = Math.max(follow, 1 - Math.exp(-dt / 2));
    this.hoverY += gap * follow;
  }

  private learnCompass(
    headingDeg: number,
    accuracyDeg: number,
    timestamp: number,
    cameraYawRad: number,
    cameraPosition: THREE.Vector3,
    dt: number
  ): void {
    let sampleDt = Math.min(0.1, dt);
    // A reading belongs to the pose it arrived with. Reusing it after a turn would
    // look like a lasting error in north.
    if (timestamp > 0) {
      if (timestamp <= this.lastCompassTimestamp || Date.now() - timestamp > 1500) return;
      if (this.lastCompassTimestamp > 0) {
        sampleDt = Math.min(0.1, (timestamp - this.lastCompassTimestamp) / 1000);
      }
      this.lastCompassTimestamp = timestamp;
    }

    const turned =
      this.lastCameraYaw === null
        ? 0
        : Math.abs(shortestAngleDeltaRad(this.lastCameraYaw, cameraYawRad)) / sampleDt;
    this.lastCameraYaw = cameraYawRad;

    const heading = degreesToRadians(headingDeg);
    const implied = normalizeAngleRad(heading - cameraYawRad);
    if (!this.hasHeading) {
      this.hasHeading = true;
      this.fit.addCompass(implied, heading, accuracyDeg, sampleDt);
      if (!this.manualYawLocked) this.turnFrame(shortestAngleDeltaRad(this.yawRad, implied), cameraPosition);
      return;
    }
    // The magnetometer lags behind a turning phone; wait until it catches up.
    if (turned > degreesToRadians(18)) this.turnCooldownSec = 0.25;
    else this.turnCooldownSec = Math.max(0, this.turnCooldownSec - sampleDt);
    if (this.turnCooldownSec > 0) return;
    this.fit.addCompass(implied, heading, accuracyDeg, sampleDt);
  }

  private rememberPose(cameraPosition: THREE.Vector3): void {
    const t = Date.now();
    const last = this.poseHistory.at(-1);
    if (last && t - last.t < 100) return;
    this.poseHistory.push({ t, x: cameraPosition.x, z: cameraPosition.z });
    if (this.poseHistory.length > 50) this.poseHistory.shift();
  }

  private learnGps(fix: GpsFix, cameraPosition: THREE.Vector3): void {
    if (!this.originGps) return;
    // Phones deliver a fix up to a second or two late. Pair it with where the
    // player was when it was measured, not where they have walked to since.
    let at: { x: number; z: number } = cameraPosition;
    if (Math.abs(Date.now() - fix.timestamp) < MAX_GPS_LAG_MS) {
      let best = Infinity;
      for (const pose of this.poseHistory) {
        const gap = Math.abs(pose.t - fix.timestamp);
        if (gap < best) {
          best = gap;
          at = pose;
        }
      }
    }
    this.fit.addGps(at, gpsDeltaToEastNorthMeters(this.originGps, fix), fix.accuracy);
  }

  /** Moves the frame toward the best estimate, as far as the player will not mind. */
  private steerFrame(cameraPosition: THREE.Vector3, cameraForward: THREE.Vector3, dt: number): void {
    const target = this.fit.solve(this.yawRad);
    this.yawSigmaRad = target.yawSigmaRad;
    if (target.trackSigmaRad < WALK_CALIBRATED_RAD) this.walkCalibrated = true;

    this.besideLoot = false;
    let nearestInView = Infinity;
    const flat = Math.hypot(cameraForward.x, cameraForward.z) || 1;
    for (const anchor of this.anchors.values()) {
      if (anchor.collected) continue;
      const dx = anchor.worldPos.x - cameraPosition.x;
      const dz = anchor.worldPos.z - cameraPosition.z;
      const d = Math.hypot(dx, dz);
      if (anchor.phase === 'locked' && d <= NEAR_RELEASE_METERS) this.besideLoot = true;
      const facing = (dx * cameraForward.x + dz * cameraForward.z) / (flat * Math.max(d, 1e-6));
      if (facing > IN_VIEW_COS) nearestInView = Math.min(nearestInView, d);
    }
    const settling = this.placementAge < SETTLE_SEC;
    const handsOff = nearestInView < HANDS_OFF_METERS && !settling;

    if (!this.manualYawLocked && (this.hasHeading || this.walkCalibrated)) {
      const error = shortestAngleDeltaRad(this.yawRad, target.yawRad);
      const size = Math.abs(radiansToDegrees(error));
      const start = settling
        ? 2
        : Math.max(4, Math.min(10, radiansToDegrees(target.yawSigmaRad) * 0.6));
      if (size > start) this.yawCorrecting = true;
      else if (size < 0.5) this.yawCorrecting = false;
      if (this.yawCorrecting && !handsOff) {
        const degPerSec = settling
          ? Math.min(140, size * 3.6)
          : nearestInView === Infinity
            ? 8
            : this.walkCalibrated && size > 15
              ? 5
              : 2;
        const step = Math.min(Math.abs(error), degreesToRadians(degPerSec) * dt);
        this.turnFrame(Math.sign(error) * step, cameraPosition);
      }
    }

    if (this.huntType !== 'geolocation') return;
    const goal = target.originFor(this.effectiveYaw());
    const dx = goal.x - this.originX;
    const dz = goal.z - this.originZ;
    const miss = Math.hypot(dx, dz);
    const accuracy = this.latestGps?.accuracy ?? 10;
    if (this.besideLoot) {
      // Next to loot, a small offset matters less than the loot holding still.
      this.nearErrorSec = miss > Math.max(6, accuracy) ? this.nearErrorSec + dt : 0;
      this.moveCorrecting = this.nearErrorSec >= NEAR_CORRECTION_HOLD_SEC;
    } else {
      this.nearErrorSec = 0;
      if (miss > Math.max(3, accuracy * 0.4)) this.moveCorrecting = true;
      else if (miss < 0.5) this.moveCorrecting = false;
    }
    if (!this.moveCorrecting || handsOff || miss < 1e-6) return;
    const speed =
      nearestInView === Infinity ? 4 : Math.max(0.3, Math.min(2, nearestInView * 0.04));
    const step = Math.min(1, (speed * dt) / miss);
    this.originX += dx * step;
    this.originZ += dz * step;
  }

  /** Turns the map. GPS maps turn around the player; proximity maps around the start point. */
  private turnFrame(deltaRad: number, cameraPosition: THREE.Vector3): void {
    this.yawRad = normalizeAngleRad(this.yawRad + deltaRad);
    if (this.huntType === 'geolocation') this.turnOriginAround(cameraPosition, deltaRad);
  }

  private turnOriginAround(pivot: THREE.Vector3, deltaRad: number): void {
    if (!this.placed) return;
    const rx = this.originX - pivot.x;
    const rz = this.originZ - pivot.z;
    const c = Math.cos(deltaRad);
    const s = Math.sin(deltaRad);
    this.originX = pivot.x + rx * c + rz * s;
    this.originZ = pivot.z - rx * s + rz * c;
  }

  // -------------------------------------------------------------------- getters

  public getSlamToNorthYawDeg(): number {
    return radiansToDegrees(this.effectiveYaw());
  }

  public getManualYawOffsetDeg(): number {
    return radiansToDegrees(this.manualYawOffsetRad);
  }

  public isManualYawLocked(): boolean {
    return this.manualYawLocked;
  }

  public isPlaced(): boolean {
    return this.placed;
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
