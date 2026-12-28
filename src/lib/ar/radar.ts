/**
 * Mini radar model that stays populated while camera tracking is lost.
 *
 * While tracking is healthy, blips come from the live world anchors. When it is
 * not, the last known east/north offsets (or raw GPS before the first lock) are
 * turned by the compass, which keeps working when SLAM does not.
 */

import type { PinData } from '@/types/hunt';
import {
  degreesToRadians,
  gpsDeltaToEastNorthMeters,
  slamXZToEastNorth,
} from './geoMath';
import type { ARPinAnchorState, ARRadarBlip, ARRadarState, GpsFix } from './types';

interface LastLock {
  headingRad: number;
  compassDeg: number | null;
  gps: GpsFix | null;
  offsets: Map<string, { east: number; north: number }>;
}

export class RadarTracker {
  private last: LastLock | null = null;

  public reset(): void {
    this.last = null;
  }

  public update(params: {
    live: boolean;
    anchors: ARPinAnchorState[];
    pins: PinData[];
    collectedIds: Set<string>;
    cameraPosition: { x: number; z: number };
    cameraYawRad: number;
    yawOffsetRad: number;
    compassDeg: number | null;
    gpsFix: GpsFix | null;
  }): ARRadarState {
    const { live, anchors, compassDeg, gpsFix } = params;

    if (live) {
      const offsets = new Map<string, { east: number; north: number }>();
      for (const a of anchors) {
        offsets.set(
          a.pinId,
          slamXZToEastNorth(
            a.worldPos.x - params.cameraPosition.x,
            a.worldPos.z - params.cameraPosition.z,
            params.yawOffsetRad
          )
        );
      }
      const headingRad = params.yawOffsetRad + params.cameraYawRad;
      this.last = { headingRad, compassDeg, gps: gpsFix, offsets };
    }

    const last = this.last;
    let headingRad = last?.headingRad ?? 0;
    if (!live && compassDeg !== null) {
      // Apply only the compass *change* since the last lock so dots do not jump.
      headingRad =
        last && last.compassDeg !== null
          ? last.headingRad + degreesToRadians(compassDeg - last.compassDeg)
          : degreesToRadians(compassDeg);
    }

    // Follow real walking during a tracking loss, but ignore ordinary GPS jitter.
    let moved = { east: 0, north: 0 };
    if (!live && last?.gps && gpsFix) {
      const delta = gpsDeltaToEastNorthMeters(last.gps, gpsFix);
      if (delta.distance > Math.max(5, gpsFix.accuracy)) moved = delta;
    }

    const collected = new Set(params.collectedIds);
    for (const a of anchors) if (a.collected) collected.add(a.pinId);

    const cos = Math.cos(headingRad);
    const sin = Math.sin(headingRad);
    const blips: ARRadarBlip[] = [];
    for (const pin of params.pins) {
      if (collected.has(pin.id) || pin.collectedByUserId) continue;

      let east: number;
      let north: number;
      const known = last?.offsets.get(pin.id);
      if (known) {
        east = known.east - moved.east;
        north = known.north - moved.north;
      } else if (gpsFix && pin.lat != null && pin.lng != null) {
        const delta = gpsDeltaToEastNorthMeters(gpsFix, {
          lat: Number(pin.lat),
          lng: Number(pin.lng),
        });
        east = delta.east;
        north = delta.north;
      } else {
        continue;
      }

      blips.push({
        pinId: pin.id,
        objectType: pin.objectType ?? 'coin',
        right: east * cos - north * sin,
        forward: east * sin + north * cos,
      });
    }

    return { live, headingRad, blips };
  }
}
