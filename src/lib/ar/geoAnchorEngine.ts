/**
 * One local coordinate frame per session. Pair GPS with the camera at fix time,
 * refine distant targets only, and keep nearby loot fixed until explicit Align.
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
} from './geoMath';
import type { ARPinAnchorState, GpsFix, LootObjectType } from './types';

function resolveObjectType(pin: PinData): LootObjectType {
  if (pin.objectType === 'giftCard') return 'giftCard';
  if (pin.objectType === 'dollarSign') return 'dollarSign';
  return 'coin';
}

export class GeoAnchorEngine {
  private huntType: 'geolocation' | 'proximity';
  private pins: PinData[];
  private anchors = new Map<string, ARPinAnchorState>();

  private originGps: GpsFix | null = null;
  private lastFixTime = -Infinity;
  private farTargets = new Map<string, { x: number; z: number }>();
  private collectedIds = new Set<string>();
  private originCameraPos = new THREE.Vector3(0, 0, 0);
  private baseHoverY = 0;
  private hasInitializedOrigin = false;

  // Clockwise azimuth of SLAM -Z relative to True North (radians)
  private slamToNorthYawRad = 0;

  private walkCalibrated = false;

  // Anchors for walking-trajectory calibration
  private walkStartGps: GpsFix | null = null;
  private walkStartSlam = new THREE.Vector3();

  constructor(hunt: Pick<HuntData, 'type' | 'pins'>) {
    this.huntType = hunt.type === 'proximity' ? 'proximity' : 'geolocation';
    this.pins = [...hunt.pins].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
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

  // Rebuild from the next valid pose. The provider may change coordinate frames
  // on recenter, so the previous frame's position and yaw cannot be reused.
  public recenter(): void {
    this.originGps = null;
    this.lastFixTime = -Infinity;
    this.walkCalibrated = false;
    this.walkStartGps = null;
    this.farTargets.clear();
    this.anchors.clear();
    this.hasInitializedOrigin = false;
  }

  public update(params: {
    cameraPosition: THREE.Vector3;
    cameraForward: THREE.Vector3;
    gpsFix: GpsFix | null;
    headingDeg: number | null;
    dt: number;
  }): ARPinAnchorState[] {
    const { cameraPosition, cameraForward, gpsFix, headingDeg, dt } = params;
    if (!this.hasInitializedOrigin) {
      if (this.huntType === 'geolocation' && !gpsFix) return [];
      const cameraYaw = Math.atan2(cameraForward.x, -cameraForward.z);
      this.slamToNorthYawRad = headingDeg === null
        ? 0
        : normalizeAngleRad(degreesToRadians(headingDeg) - cameraYaw);
      this.originCameraPos.copy(cameraPosition);
      this.baseHoverY = cameraPosition.y - 0.12;
      if (this.huntType === 'proximity') {
        this.initializeProximityAnchors();
      } else if (gpsFix) {
        this.originGps = gpsFix;
        this.walkStartGps = gpsFix;
        this.walkStartSlam.copy(cameraPosition);
        this.lastFixTime = gpsFix.timestamp;
        this.initializeGeolocationAnchors(gpsFix);
      }
      this.hasInitializedOrigin = true;
    }

    if (this.huntType === 'geolocation' && gpsFix && gpsFix.timestamp > this.lastFixTime) {
      this.lastFixTime = gpsFix.timestamp;
      this.tryWalkTrajectoryCalibration(cameraPosition, gpsFix);
      this.updateFarTargets(cameraPosition, gpsFix);
    }

    const blend = 1 - Math.exp(-dt / 1.5);
    for (const anchor of this.anchors.values()) {
      if (anchor.collected) continue;
      const pos = anchor.worldPos;
      if (anchor.phase === 'far') {
        const target = this.farTargets.get(anchor.pinId);
        if (target) {
          const dx = target.x - pos.x;
          const dz = target.z - pos.z;
          // Bound corrections even after a large GPS or north calibration change.
          const gain = Math.min(blend, 2 * dt / Math.max(0.001, Math.hypot(dx, dz)));
          pos.x += dx * gain;
          pos.z += dz * gain;
        }
        if (Math.hypot(pos.x - cameraPosition.x, pos.z - cameraPosition.z)
            <= AR_GAMEPLAY_CONFIG.tracking.localLockRadiusMeters) {
          anchor.phase = 'locked';
          this.farTargets.delete(anchor.pinId);
        }
      }
      anchor.realDistanceMeters = cameraPosition.distanceTo(pos);
    }
    return this.getAnchors();
  }

  private initializeProximityAnchors(): void {
    this.pins.forEach((pin, idx) => {
      const distFt = Number(pin.distanceFt ?? 0);
      const dirStr = pin.directionStr || 'N';
      const en = proximityPinToEastNorthMeters(distFt, dirStr) ?? {
        east: 0,
        north: Math.max(2.5, distFt * 0.3048),
        distance: Math.max(2.5, distFt * 0.3048),
      };

      const xz = eastNorthToSlamXZ(en.east, en.north, this.slamToNorthYawRad);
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
        phase: 'locked', // Proximity pins start locked in local 6DoF SLAM space
        realDistanceMeters: en.distance,
        collected: this.collectedIds.has(pin.id) || Boolean(pin.collectedByUserId),
        label: `#${(pin.order ?? idx) + 1} · ${dirStr}`,
        rawPin: pin,
      });
    });
  }

  private initializeGeolocationAnchors(gpsFix: GpsFix): void {
    const lockRadius = AR_GAMEPLAY_CONFIG.tracking.localLockRadiusMeters;

    this.pins.forEach((pin, idx) => {
      if (pin.lat == null || pin.lng == null) return;
      const lat = Number(pin.lat);
      const lng = Number(pin.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

      const en = gpsDeltaToEastNorthMeters(gpsFix, { lat, lng });
      const xz = eastNorthToSlamXZ(en.east, en.north, this.slamToNorthYawRad);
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

  private tryWalkTrajectoryCalibration(cameraPosition: THREE.Vector3, gpsFix: GpsFix): void {
    if (gpsFix.accuracy > 10) return;
    if (!this.walkStartGps || this.walkStartGps.accuracy > 10) {
      this.walkStartGps = gpsFix;
      this.walkStartSlam.copy(cameraPosition);
      return;
    }

    const minWalk = AR_GAMEPLAY_CONFIG.tracking.walkCalibrationMinDistanceMeters;
    const slamDx = cameraPosition.x - this.walkStartSlam.x;
    const slamDz = cameraPosition.z - this.walkStartSlam.z;
    const slamDist = Math.hypot(slamDx, slamDz);

    if (slamDist < minWalk) return;

    const gpsDelta = gpsDeltaToEastNorthMeters(this.walkStartGps, gpsFix);
    const uncertainty = Math.hypot(this.walkStartGps.accuracy, gpsFix.accuracy);
    if (gpsDelta.distance < Math.max(uncertainty, slamDist * 0.7) ||
        gpsDelta.distance > slamDist * 1.3) return;

    const estimatedYaw = estimateSlamToNorthYawFromMotion(
      { dx: slamDx, dz: slamDz },
      { east: gpsDelta.east, north: gpsDelta.north }
    );

    if (estimatedYaw !== null) {
      this.slamToNorthYawRad = this.walkCalibrated
        ? lerpAngleRad(this.slamToNorthYawRad, estimatedYaw, 0.25)
        : lerpAngleRad(this.slamToNorthYawRad, estimatedYaw, 0.65);
      this.walkCalibrated = true;

      // Slide the calibration window forward
      this.walkStartGps = gpsFix;
      this.walkStartSlam.copy(cameraPosition);
    }
  }

  private updateFarTargets(cameraPosition: THREE.Vector3, gpsFix: GpsFix): void {
    for (const anchor of this.anchors.values()) {
      if (anchor.phase === 'locked' || anchor.collected) continue;
      const en = gpsDeltaToEastNorthMeters(gpsFix, {
        lat: Number(anchor.rawPin.lat),
        lng: Number(anchor.rawPin.lng),
      });
      const offset = eastNorthToSlamXZ(en.east, en.north, this.slamToNorthYawRad);
      const x = cameraPosition.x + offset.x;
      const z = cameraPosition.z + offset.z;
      // Ignore movement within the uncertainty of the fix.
      if (Math.hypot(x - anchor.worldPos.x, z - anchor.worldPos.z) <= gpsFix.accuracy) {
        this.farTargets.delete(anchor.pinId);
      } else {
        this.farTargets.set(anchor.pinId, { x, z });
      }
    }
  }

  public getSlamToNorthYawDeg(): number {
    return (this.slamToNorthYawRad * 180) / Math.PI;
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
